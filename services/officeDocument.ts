import { LocalizedError } from './i18n/errors.ts';
import JSZip from 'jszip';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
// The `latin` subset, not `latin-ext`. The extended subset carries only the
// accented additions — it has no A-Z, a-z or digits at all, so every ordinary
// English word embedded from it comes out as .notdef boxes.
import notoSansUrl from '@fontsource/noto-sans/files/noto-sans-latin-400-normal.woff?url';
import notoSansLatinExtUrl from '@fontsource/noto-sans/files/noto-sans-latin-ext-400-normal.woff?url';
import notoSansCyrillicUrl from '@fontsource/noto-sans/files/noto-sans-cyrillic-400-normal.woff?url';
import notoSansCyrillicExtUrl from '@fontsource/noto-sans/files/noto-sans-cyrillic-ext-400-normal.woff?url';
import notoSansGreekUrl from '@fontsource/noto-sans/files/noto-sans-greek-400-normal.woff?url';
import notoSansGreekExtUrl from '@fontsource/noto-sans/files/noto-sans-greek-ext-400-normal.woff?url';
import notoSansVietnameseUrl from '@fontsource/noto-sans/files/noto-sans-vietnamese-400-normal.woff?url';
import {
  DevanagariPdfWriter,
  firstUnshapedDevanagariCharacter,
  hasDevanagari,
  loadDevanagariFonts,
  measureDevanagariText,
} from './pdfDevanagari.ts';
import { createWordMeasurer, splitWordRuns, uncoveredCharacters, writeByWord, type WordFace } from './wordTextFaces.ts';
import { canDrawText, drawAhead, drawTextAsImage, measureDrawnText } from './pdfDrawnText.ts';
import { inOrder } from './mapWithConcurrency.ts';
import { canvasToBlob } from './pdfShared.ts';
import { pixelJobsAtOnce } from './pixelPool.ts';
import { nextFrame } from './yieldToBrowser.ts';
import type {
  PresentationData,
  PptxFiles,
  ZipParseLimits,
} from '@aiden0z/pptx-renderer';

export interface DocxBlock {
  text: string;
  breakAfter: boolean;
  breakBefore?: boolean;
}

export type PptxPageRotation = 'keep' | 'rotate_clockwise';

const WORD_NAMESPACE = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MARKUP_COMPATIBILITY_NAMESPACE = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const MAX_DOCX_BYTES = 64 * 1024 * 1024;
const MAX_DOCX_XML_BYTES = 16 * 1024 * 1024;
const MAX_DOCX_ENTRIES = 4000;
const MAX_PPTX_BYTES = 128 * 1024 * 1024;
const MAX_PPTX_SLIDES = 250;
const SLIDES_AT_ONCE = 6;
const EMPTY_RELATIONSHIPS_XML = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>';

const stripExternalRelationshipsFromXml = (xml: string): string => {
  if (!xml) return xml;
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  if (document.querySelector('parsererror')) return EMPTY_RELATIONSHIPS_XML;

  const relationships = Array.from(document.getElementsByTagNameNS('*', 'Relationship'));
  let changed = false;
  relationships.forEach((relationship) => {
    if (relationship.getAttribute('TargetMode')?.toLowerCase() !== 'external') return;
    relationship.parentNode?.removeChild(relationship);
    changed = true;
  });

  return changed ? new XMLSerializer().serializeToString(document) : xml;
};

const stripExternalPptxRelationships = (files: PptxFiles): PptxFiles => {
  const sanitizeMap = (entries: Map<string, string> | undefined) => entries
    ? new Map(Array.from(entries, ([path, xml]) => [path, stripExternalRelationshipsFromXml(xml)]))
    : undefined;

  return {
    ...files,
    presentationRels: stripExternalRelationshipsFromXml(files.presentationRels),
    slideRels: sanitizeMap(files.slideRels) ?? new Map(),
    slideLayoutRels: sanitizeMap(files.slideLayoutRels) ?? new Map(),
    slideMasterRels: sanitizeMap(files.slideMasterRels) ?? new Map(),
    chartRels: sanitizeMap(files.chartRels),
  };
};

interface ZipByteStream {
  on(event: 'data', callback: (chunk: Uint8Array) => void): ZipByteStream;
  on(event: 'end', callback: () => void): ZipByteStream;
  on(event: 'error', callback: (error: Error) => void): ZipByteStream;
  pause(): ZipByteStream;
  resume(): ZipByteStream;
}

type StreamableZipEntry = JSZip.JSZipObject & {
  internalStream(type: 'uint8array'): ZipByteStream;
  _data?: { uncompressedSize?: number };
};

const readZipEntryWithinLimit = (entry: JSZip.JSZipObject, maxBytes: number): Promise<Uint8Array> => {
  const streamable = entry as StreamableZipEntry;
  if ((streamable._data?.uncompressedSize ?? 0) > maxBytes) {
    return Promise.reject(new LocalizedError("office-document.this.word.document.is.too.large.to.725db2"));
  }

  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let byteLength = 0;
    let settled = false;
    const stream = streamable.internalStream('uint8array');

    stream
      .on('data', (chunk) => {
        if (settled) return;
        byteLength += chunk.byteLength;
        if (byteLength > maxBytes) {
          settled = true;
          chunks.length = 0;
          stream.pause();
          reject(new LocalizedError("office-document.this.word.document.is.too.large.to.725db2"));
          return;
        }
        chunks.push(chunk);
      })
      .on('error', (error) => {
        if (settled) return;
        settled = true;
        reject(error);
      })
      .on('end', () => {
        if (settled) return;
        settled = true;
        const bytes = new Uint8Array(byteLength);
        let offset = 0;
        chunks.forEach((chunk) => {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        });
        resolve(bytes);
      })
      .resume();
  });
};

const isPageBreak = (element: Element) => (
  element.getAttributeNS(WORD_NAMESPACE, 'type') === 'page' || element.getAttribute('w:type') === 'page'
);

const wordChild = (element: Element | undefined, name: string) =>
  Array.from(element?.children ?? []).find((child) => child.namespaceURI === WORD_NAMESPACE && child.localName === name);

const wordValue = (element: Element | undefined) => element?.getAttributeNS(WORD_NAMESPACE, 'val')
  ?? element?.getAttribute('w:val');

const readParagraph = (paragraph: Element): DocxBlock[] => {
  const blocks: DocxBlock[] = [];
  let text = '';

  const flush = (breakAfter: boolean) => {
    blocks.push({ text: text.replace(/[ \t]+$/gm, ''), breakAfter });
    text = '';
  };

  const visit = (node: Node) => {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const element = node as Element;
      // A text box is stored twice, as mc:Choice and as its mc:Fallback copy; reading both printed
      // its text twice (review N-21).
      if (element.namespaceURI === MARKUP_COMPATIBILITY_NAMESPACE && element.localName === 'Fallback') return;
      // Tracked moved text is stored at both places; only the new one (w:moveTo) shows. Tracked
      // deletions keep their tabs and page breaks, and a paragraph's settings its tab stops.
      if (element.namespaceURI === WORD_NAMESPACE && ['moveFrom', 'del', 'pPr'].includes(element.localName)) return;
      if (element.namespaceURI === WORD_NAMESPACE && element.localName === 't') {
        text += element.textContent || '';
        return;
      }
      if (element.namespaceURI === WORD_NAMESPACE && element.localName === 'tab') {
        text += '\t';
        return;
      }
      if (element.namespaceURI === WORD_NAMESPACE && element.localName === 'br') {
        if (isPageBreak(element)) flush(true);
        else text += '\n';
        return;
      }
      if (element !== paragraph && element.namespaceURI === WORD_NAMESPACE && element.localName === 'p') {
        if (text && !text.endsWith('\n')) text += '\n';
      }
    }
    node.childNodes.forEach(visit);
  };

  paragraph.childNodes.forEach(visit);
  if (text || blocks.length === 0) flush(false);
  const properties = wordChild(paragraph, 'pPr');
  const pageBreakBefore = wordChild(properties, 'pageBreakBefore');
  if (pageBreakBefore && !['0', 'false', 'off'].includes(wordValue(pageBreakBefore) ?? '')) {
    blocks[0].breakBefore = true;
  }
  const section = wordChild(properties, 'sectPr');
  // A paragraph-level section boundary starts the next page unless it is
  // explicitly continuous or column-only. Body-level sectPr ends the document.
  const sectionType = wordValue(wordChild(section, 'type'));
  if (section && sectionType !== 'continuous' && sectionType !== 'nextColumn') {
    blocks[blocks.length - 1].breakAfter = true;
  }
  // A paragraph moved away or deleted as a whole leaves no empty line behind.
  const mark = wordChild(properties, 'rPr');
  if ((wordChild(mark, 'moveFrom') || wordChild(mark, 'del'))
    && blocks.length === 1 && !blocks[0].text.trim() && !blocks[0].breakBefore && !blocks[0].breakAfter) return [];
  return blocks;
};

export const extractDocxBlocks = async (file: File): Promise<DocxBlock[]> => {
  if (!file.name.toLowerCase().endsWith('.docx')) {
    throw new LocalizedError("office-document.choose.a.docx.word.file.legacy.doc.13e79e");
  }
  if (file.size > MAX_DOCX_BYTES) {
    throw new LocalizedError("office-document.this.word.document.is.too.large.to.725db2");
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(await file.arrayBuffer());
  } catch {
    throw new LocalizedError("office-document.this.is.not.a.readable.word.file.c2c4ca");
  }
  if (Object.keys(zip.files).length > MAX_DOCX_ENTRIES) {
    throw new LocalizedError("office-document.this.word.document.contains.too.many.files.fbc137");
  }

  const documentPart = zip.file('word/document.xml');
  if (!documentPart) throw new LocalizedError("office-document.this.package.does.not.contain.a.word.4f3f48");

  const documentXmlBytes = await readZipEntryWithinLimit(documentPart, MAX_DOCX_XML_BYTES);
  const xml = new TextDecoder().decode(documentXmlBytes);

  const documentXml = new DOMParser().parseFromString(xml, 'application/xml');
  if (documentXml.querySelector('parsererror')) throw new LocalizedError("office-document.this.word.file.is.damaged.so.its.022ba7");

  const paragraphs = Array.from(documentXml.getElementsByTagNameNS(WORD_NAMESPACE, 'p'))
    .filter((paragraph) => {
      let parent = paragraph.parentElement;
      while (parent) {
        if (parent.namespaceURI === WORD_NAMESPACE && parent.localName === 'p') return false;
        parent = parent.parentElement;
      }
      return true;
    });

  const blocks = paragraphs.flatMap(readParagraph);
  if (!blocks.some((block) => block.text.trim())) {
    throw new LocalizedError("office-document.there.is.no.readable.text.in.this.65b5c1");
  }
  return blocks;
};

type MeasureText = (text: string) => number;

const splitLongWord = (word: string, measure: MeasureText, width: number): string[] => {
  const chunks: string[] = [];
  let current = '';
  for (const character of Array.from(word)) {
    const candidate = current + character;
    if (current && measure(candidate) > width) {
      chunks.push(current);
      current = character;
    } else {
      current = candidate;
    }
  }
  if (current) chunks.push(current);
  return chunks;
};

const wrapLine = (line: string, measure: MeasureText, width: number): string[] => {
  if (!line) return [''];
  const words = line.replace(/\t/g, ' ').split(/ +/).filter(Boolean);
  const lines: string[] = [];
  let current = '';

  words.forEach((word) => {
    const candidate = current ? `${current} ${word}` : word;
    if (measure(candidate) <= width) {
      current = candidate;
      return;
    }
    if (current) lines.push(current);
    const chunks = splitLongWord(word, measure, width);
    lines.push(...chunks.slice(0, -1));
    current = chunks[chunks.length - 1] || '';
  });
  if (current) lines.push(current);
  return lines.length ? lines : [''];
};

/**
 * Noto Sans in the subsets Word to PDF can embed, in the order a character looks for its glyph.
 * Only the subsets a document needs are fetched and embedded. With the Latin subset alone, Polish,
 * Turkish and Russian documents were refused (review N-21, part 2).
 */
const WORD_FONT_SUBSETS = [
  notoSansUrl,
  notoSansLatinExtUrl,
  notoSansCyrillicUrl,
  notoSansCyrillicExtUrl,
  notoSansGreekUrl,
  notoSansGreekExtUrl,
  notoSansVietnameseUrl,
];

const fetchFontBytes = (url: string) => fetch(url).then((response) => {
  if (!response.ok) throw new LocalizedError("office-document.the.font.needed.for.the.pdf.could.10b58d");
  return response.arrayBuffer();
});

/** Hindi and Marathi lines are shaped and drawn with the bundled Devanagari face (review N-21). */
const DOCX_DEVANAGARI_FONT = 'MuktaRegular';

export const convertDocxToPdf = async (
  file: File,
  onProgress?: (current: number, total: number) => void,
): Promise<Uint8Array> => {
  const blocks = await extractDocxBlocks(file);
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);

  const allLines = blocks.flatMap((block) => block.text.split('\n'));
  // A line no bundled face can write (Tamil, Bengali, Arabic, Chinese, or Devanagari mixed with
  // those) is drawn by the device's fonts instead of refusing the document (16 Dec 2026 review).
  const drawn = new Set<string>();
  const devanagariLines = allLines.filter(hasDevanagari);
  if (devanagariLines.length) {
    await loadDevanagariFonts();
    const unshaped = devanagariLines.filter((line) => firstUnshapedDevanagariCharacter(line, DOCX_DEVANAGARI_FONT));
    if (unshaped.length && !canDrawText()) {
      throw new LocalizedError("office-document.pdf.text.cannot.be.exported.exactly.unsupported.624412", { v0: [...new Set(unshaped.map((line) => firstUnshapedDevanagariCharacter(line, DOCX_DEVANAGARI_FONT)))].slice(0, 6).join(' ') });
    }
    unshaped.forEach((line) => drawn.add(line));
  }
  const devanagariWriter = devanagariLines.length > drawn.size ? new DevanagariPdfWriter(pdf) : null;

  // Every other line: each character in the first Noto subset that has it. A subset is embedded
  // only when it draws a character the ones before it could not.
  const otherLines = allLines.filter((line) => !hasDevanagari(line));
  const faces: WordFace[] = [];
  let remaining = otherLines;
  for (const [index, url] of WORD_FONT_SUBSETS.entries()) {
    if (index > 0 && uncoveredCharacters(remaining, () => false).length === 0) break;
    const bytes = await fetchFontBytes(url);
    const coverage = fontkit.create(new Uint8Array(bytes)) as unknown as { hasGlyphForCodePoint(codePoint: number): boolean };
    const has = (codePoint: number) => coverage.hasGlyphForCodePoint(codePoint);
    const covers = (character: string) => has(character.codePointAt(0)!);
    if (index === 0 || remaining.some((line) => Array.from(line).some(covers))) {
      faces.push({ font: writeByWord(await pdf.embedFont(bytes, { subset: true })), has });
    }
    remaining = remaining.map((line) => Array.from(line).filter((character) => !covers(character)).join(''));
  }
  const covered = (codePoint: number) => faces.some((face) => face.has(codePoint));
  const unsupported = uncoveredCharacters(otherLines, covered);
  if (unsupported.length && !canDrawText()) {
    throw new LocalizedError("office-document.pdf.text.cannot.be.exported.exactly.unsupported.624412", { v0: unsupported.join(' ') });
  }
  otherLines.filter((line) => uncoveredCharacters([line], covered).length > 0).forEach((line) => drawn.add(line));

  const pageWidth = 612;
  const pageHeight = 792;
  const margin = 50;
  const fontSize = 11;
  const lineHeight = 16;
  let page = pdf.addPage([pageWidth, pageHeight]);
  let y = pageHeight - margin;
  let pageBreakPending = false;

  const newPage = () => {
    page = pdf.addPage([pageWidth, pageHeight]);
    y = pageHeight - margin;
  };

  const textColor = rgb(0.08, 0.1, 0.14);
  // A source line with Devanagari wraps with the shaped face's widths; any other line with Noto's.
  const measureWords = createWordMeasurer(faces, fontSize);
  const measureFor = (source: string): MeasureText => (drawn.has(source)
    ? (text) => measureDrawnText(text, fontSize)
    : hasDevanagari(source)
    ? (text) => measureDevanagariText(text, DOCX_DEVANAGARI_FONT, fontSize)
    : measureWords);

  const laidOut = blocks.map((block) => block.text.split('\n')
    .flatMap((source) => wrapLine(source, measureFor(source), pageWidth - margin * 2)
      .map((text) => ({ text, isDrawn: drawn.has(source) }))));
  const drawings = laidOut.flat().filter(({ text, isDrawn }) => text && isDrawn);
  const ready = inOrder(drawings.length, pixelJobsAtOnce(), (index) => drawAhead(drawings[index].text, fontSize, textColor));

  for (const [index, block] of blocks.entries()) {
    if (pageBreakPending || (block.breakBefore && y !== pageHeight - margin)) {
      newPage();
      pageBreakPending = false;
    }

    for (const { text: line, isDrawn } of laidOut[index]) {
      if (y < margin) newPage();
      if (line && isDrawn) {
        await drawTextAsImage(page, line, { x: margin, y, size: fontSize, color: textColor }, {}, (await ready.next()).value);
      } else if (line && hasDevanagari(line)) {
        const width = measureDevanagariText(line, DOCX_DEVANAGARI_FONT, fontSize);
        await devanagariWriter!.drawLine(page, [{ text: line, fontId: DOCX_DEVANAGARI_FONT, x: margin, y, width }], fontSize, textColor, 0);
      } else if (line) {
        let x = margin;
        const runs = splitWordRuns(line, faces);
        for (const [nth, run] of runs.entries()) {
          page.drawText(run.text, { x, y, font: run.face.font, size: fontSize, color: textColor });
          // Most lines are one run, with nothing behind it to place.
          if (nth < runs.length - 1) x += run.face.font.widthOfTextAtSize(run.text, fontSize);
        }
      }
      y -= lineHeight;
    }
    if (block.breakAfter) pageBreakPending = true;
    onProgress?.(index + 1, blocks.length);
  }

  devanagariWriter?.finish();
  return pdf.save();
};

const settleLayout = async () => {
  if (document.fonts?.ready) await document.fonts.ready;
  await nextFrame();
  await nextFrame();
};

const renderPresentation = async (
  file: File,
  parseZip: (buffer: ArrayBuffer, limits?: ZipParseLimits) => Promise<PptxFiles>,
  buildPresentation: (files: PptxFiles) => PresentationData,
  zipLimits: Readonly<ZipParseLimits>,
): Promise<PresentationData> => {
  if (!file.name.toLowerCase().endsWith('.pptx')) throw new LocalizedError("office-document.choose.a.pptx.powerpoint.file.4f366c");
  if (file.size > MAX_PPTX_BYTES) throw new LocalizedError("office-document.this.presentation.is.too.large.to.convert.8fae01");
  const files = stripExternalPptxRelationships(await parseZip(await file.arrayBuffer(), {
    ...zipLimits,
    maxConcurrency: 2,
  }));
  const presentation = buildPresentation(files);
  if (!presentation.slides.length) throw new LocalizedError("office-document.this.presentation.does.not.contain.any.slides.53aa4d");
  if (presentation.slides.length > MAX_PPTX_SLIDES) throw new LocalizedError("office-document.this.presentation.has.too.many.slides.to.157f30");
  if (!(presentation.width > 0) || !(presentation.height > 0)) throw new LocalizedError("office-document.this.presentation.does.not.say.how.big.cbe9a6");
  return presentation;
};

/** An off-screen box at the slide's own size, for html2canvas to draw from. */
const slideRoot = (width: number, height: number) => {
  const root = document.createElement('div');
  root.setAttribute('aria-hidden', 'true');
  Object.assign(root.style, {
    position: 'fixed',
    left: '-20000px',
    top: '0',
    width: `${width}px`,
    height: `${height}px`,
    overflow: 'hidden',
    background: '#ffffff',
    pointerEvents: 'none',
  });
  document.body.appendChild(root);
  return root;
};

/** One slide drawn to a canvas, `scale` times its own size. */
const drawSlide = async (
  renderer: typeof import('@aiden0z/pptx-renderer'),
  html2canvas: typeof import('html2canvas')['default'],
  presentation: PresentationData,
  index: number,
  scale: number,
  root: HTMLDivElement,
): Promise<HTMLCanvasElement> => {
  const handle = renderer.renderSlide(presentation, presentation.slides[index], {
    pdfjs: undefined,
    onNavigate: () => undefined,
    onNodeError: (_nodeId, error) => console.warn('PowerPoint node render warning', error),
  });
  try {
    root.replaceChildren(handle.element);
    Object.assign(handle.element.style, {
      position: 'absolute',
      left: '0',
      top: '0',
    });
    await handle.ready;
    await settleLayout();
    return await html2canvas(root, {
      backgroundColor: '#ffffff',
      width: presentation.width,
      height: presentation.height,
      scale,
      logging: false,
      useCORS: false,
      // It copies the whole page for each slide; the app's screen and the slides beside this one stay out.
      ignoreElements: (element) => element.parentElement === document.body && element !== root,
    });
  } finally {
    handle.dispose();
    root.replaceChildren();
  }
};

/**
 * The first slide, drawn the way the converter draws it, for PowerPoint to PDF's preview
 * (research r2, H3-03). Returns an object URL the caller revokes.
 */
export const renderPptxFirstSlide = async (file: File, longEdge = 960): Promise<string> => {
  if (!file.name.toLowerCase().endsWith('.pptx')) throw new LocalizedError("office-document.choose.a.pptx.powerpoint.file.4f366c");
  if (file.size > MAX_PPTX_BYTES) throw new LocalizedError("office-document.this.presentation.is.too.large.to.convert.8fae01");
  const [html2canvasModule, renderer] = await Promise.all([
    import('html2canvas'),
    import('@aiden0z/pptx-renderer'),
  ]);
  const presentation = await renderPresentation(file, renderer.parseZip, renderer.buildPresentation, renderer.RECOMMENDED_ZIP_LIMITS);
  const root = slideRoot(presentation.width, presentation.height);
  try {
    const scale = longEdge / Math.max(presentation.width, presentation.height);
    const canvas = await drawSlide(renderer, html2canvasModule.default, presentation, 0, scale, root);
    const blob = await canvasToBlob(canvas, 'image/jpeg', 0.9);
    canvas.width = 0;
    canvas.height = 0;
    return URL.createObjectURL(blob);
  } finally {
    root.remove();
  }
};

export const convertPptxToPdf = async (
  file: File,
  rotation: PptxPageRotation,
  onProgress?: (current: number, total: number) => void,
): Promise<Uint8Array> => {
  if (!file.name.toLowerCase().endsWith('.pptx')) throw new LocalizedError("office-document.choose.a.pptx.powerpoint.file.4f366c");
  if (file.size > MAX_PPTX_BYTES) throw new LocalizedError("office-document.this.presentation.is.too.large.to.convert.8fae01");

  const [html2canvasModule, renderer, jsPdfModule] = await Promise.all([
    import('html2canvas'),
    import('@aiden0z/pptx-renderer'),
    import('jspdf'),
  ]);
  let presentation: PresentationData;
  try {
    presentation = await renderPresentation(
      file,
      renderer.parseZip,
      renderer.buildPresentation,
      renderer.RECOMMENDED_ZIP_LIMITS,
    );
  } catch (error) {
    if (error instanceof LocalizedError) throw error;
    // The reader's own words ("Corrupted zip…") are English and internal: a file it cannot open is
    // not a presentation, and one past its limits is too large.
    const tooLarge = error instanceof Error && error.message.startsWith('PPTX zip limit exceeded');
    const unreadable = new LocalizedError(tooLarge
      ? "office-document.this.presentation.is.too.large.to.convert.8fae01"
      : "office-document.choose.a.pptx.powerpoint.file.4f366c");
    unreadable.cause = error;
    throw unreadable;
  }

  const sourceWidth = presentation.width;
  const sourceHeight = presentation.height;
  const rotated = rotation === 'rotate_clockwise';
  const pageWidth = rotated ? sourceHeight : sourceWidth;
  const pageHeight = rotated ? sourceWidth : sourceHeight;
  const orientation = pageWidth >= pageHeight ? 'landscape' : 'portrait';
  const pdf = new jsPdfModule.jsPDF({ unit: 'pt', format: [pageWidth, pageHeight], orientation, compress: true });

  // The slide is laid out at its own size and html2canvas draws it scaled. Scaling the slide with
  // a CSS transform instead cut every 4:3 slide off at its unscaled size: html2canvas clipped the
  // shapes to the slide's 960 x 720 box while drawing them at 1280 x 960.
  const longEdge = 1280;
  const scale = longEdge / Math.max(sourceWidth, sourceHeight);
  const slidePicture = async (index: number) => {
    const root = slideRoot(sourceWidth, sourceHeight);
    try {
      const canvas = await drawSlide(renderer, html2canvasModule.default, presentation, index, scale, root);
      let imageCanvas = canvas;
      if (rotated) {
        const rotatedCanvas = document.createElement('canvas');
        rotatedCanvas.width = canvas.height;
        rotatedCanvas.height = canvas.width;
        const context = rotatedCanvas.getContext('2d');
        if (!context) throw new LocalizedError("office-document.a.slide.could.not.be.turned.the.d9c142");
        context.translate(rotatedCanvas.width, 0);
        context.rotate(Math.PI / 2);
        context.drawImage(canvas, 0, 0);
        imageCanvas = rotatedCanvas;
      }
      const picture = await canvasToBlob(imageCanvas, 'image/jpeg', 0.94);
      // Free each slide's pixels before the next one (review N-17 / F-18).
      for (const used of new Set([canvas, imageCanvas])) {
        used.width = 0;
        used.height = 0;
      }
      return new Uint8Array(await picture.arrayBuffer());
    } finally {
      root.remove();
    }
  };

  const added: Uint8Array[] = [];
  // Drawing a slide is mostly waiting for its layout and its copy, so a few are drawn at once.
  for await (const picture of inOrder(presentation.slides.length, SLIDES_AT_ONCE, slidePicture)) {
    if (added.length > 0) pdf.addPage([pageWidth, pageHeight], orientation);
    // jsPDF would name a picture after the first half of its bytes, and draw an earlier slide in place
    // of one that differs only lower down. A slide shown twice is still stored once.
    const same = added.findIndex((earlier) => earlier.length === picture.length && earlier.every((byte, index) => byte === picture[index]));
    pdf.addImage(picture, 'JPEG', 0, 0, pageWidth, pageHeight, `slide-${same === -1 ? added.length : same}`, 'FAST');
    added.push(picture);
    onProgress?.(added.length, presentation.slides.length);
  }

  return new Uint8Array(pdf.output('arraybuffer'));
};
