import JSZip from 'jszip';
import { PDFArray, PDFDict, PDFName, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream, type PDFDocument } from 'pdf-lib';
import { LocalizedError } from './i18n/errors.ts';
import { DOCX_MIME_TYPE } from './docxConstants';
import { escapeXml } from './xmlText.ts';
import { loadDisposablePDFDocument, loadPDFDocument } from './pdfBrowser';
import { loadPdfLib } from './pdfPageTree';
import { bytesOf, latin1, withoutShownText } from './pdfTextStrip';
import { OPS, Util } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { pageCanvasContext } from './pageCanvas';

/**
 * PDF to Word that keeps the look (review, 10 Nov 2026: "this app turned a formatted colored
 * graphics pdf into black and white text-only word document"). Each page becomes:
 *
 * - its picture with the text taken out (boxes, tables, colours, logos, photos and turned text
 *   stay), placed behind the text and filling the page; and
 * - every line of text as editable Word text at its place on the page, in its size, colour and
 *   weight.
 *
 * Everything happens on this device.
 */

const streamText = (stream: PDFStream) => latin1(stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : (stream as unknown as { getContents(): Uint8Array }).getContents());

/** Take the text out of every page and every form XObject the pages draw. Returns false if any could not be read. */
const stripText = (pdf: PDFDocument) => {
  const done = new Set<string>();
  let clean = true;
  const forms = (resources: PDFDict | undefined) => {
    const xobjects = resources?.lookup(PDFName.of('XObject'));
    if (!(xobjects instanceof PDFDict)) return;
    for (const [, value] of xobjects.entries()) {
      if (!(value instanceof PDFRef) || done.has(value.toString())) continue;
      done.add(value.toString());
      const object = pdf.context.lookup(value);
      if (!(object instanceof PDFStream) || object.dict.get(PDFName.of('Subtype'))?.toString() !== '/Form') continue;
      const stripped = withoutShownText(streamText(object));
      if (stripped === null) { clean = false; continue; }
      const dict = object.dict.clone();
      dict.delete(PDFName.of('Filter'));
      dict.delete(PDFName.of('DecodeParms'));
      dict.delete(PDFName.of('Length'));
      pdf.context.assign(value, pdf.context.flateStream(bytesOf(stripped), Object.fromEntries([...dict.entries()].map(([key, item]) => [key.asString().slice(1), item]))));
      forms(object.dict.lookup(PDFName.of('Resources')) as PDFDict | undefined);
    }
  };
  for (const page of pdf.getPages()) {
    const contents = page.node.Contents();
    const streams: PDFStream[] = [];
    if (contents instanceof PDFStream) streams.push(contents);
    else if (contents instanceof PDFArray) {
      for (let index = 0; index < contents.size(); index += 1) {
        const item = contents.lookup(index);
        if (item instanceof PDFStream) streams.push(item);
      }
    }
    const stripped = withoutShownText(streams.map(streamText).join('\n'));
    if (stripped === null) { clean = false; continue; }
    page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(bytesOf(stripped))));
    forms(page.node.Resources());
  }
  return clean;
};

interface Run { text: string; size: number; color: string; bold: boolean; italic: boolean; family: string; x: number; width: number; tab?: boolean }
interface Line { top: number; baseline: number; x: number; right: number; size: number; runs: Run[] }
interface LaidPage { width: number; height: number; image: Uint8Array | null; lines: Line[] }

const SHOW_TEXT = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);

/** Text that does not run level from left to right cannot be laid as Word text. `size` is the font's own, which can be negative. */
const isTurned = ([a, b]: number[], size = 1) => a * size <= 0 || Math.abs(b) > 0.01 * Math.abs(a);

/**
 * For a list of drawing steps: does this step stay when the level text is left out? PDF.js asks for
 * the steps in order, so the matrices are followed on the way. A form field's own text stays too.
 */
const keepsStep = (viewport: number[]) => {
  let page = viewport;
  let text = [1, 0, 0, 1, 0, 0];
  let size = 1;
  let field = false;
  let at = 0;
  const saved: number[][] = [];
  return ({ fnArray, argsArray }: { fnArray: number[]; argsArray: any[] }, index: number) => {
    for (; at <= index; at += 1) {
      const args = argsArray[at];
      switch (fnArray[at]) {
        case OPS.save: saved.push(page); break;
        case OPS.restore: case OPS.paintFormXObjectEnd: page = saved.pop() ?? page; break;
        case OPS.transform: page = Util.transform(page, args); break;
        case OPS.paintFormXObjectBegin: saved.push(page); if (args[0]) page = Util.transform(page, args[0]); break;
        case OPS.beginText: text = [1, 0, 0, 1, 0, 0]; break;
        case OPS.setTextMatrix: text = args[0]; break;
        case OPS.setFont: size = args[1]; break;
        case OPS.beginAnnotation: field = true; break;
        case OPS.endAnnotation: field = false; page = viewport; saved.length = 0; break;
      }
    }
    return field || !SHOW_TEXT.has(fnArray[index]) || isTurned(Util.transform(page, text), size);
  };
};

const renderCanvas = async (page: any, scale: number, skipText = false) => {
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const context = pageCanvasContext(canvas) ?? canvas.getContext('2d')!;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  const keeps = keepsStep(viewport.transform);
  const task = page.render({
    canvasContext: context,
    viewport,
    // The filter is given only a position in the list being drawn. `getOperatorList` can number its
    // own list differently (PDF.js joins small pictures when it draws), so the task's list is read.
    ...(skipText && { operationsFilter: (index: number) => keeps(task._internalRenderTask.operatorList, index) }),
  });
  await task.promise;
  return { canvas, context, viewport };
};

const hex = (value: number) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0').toUpperCase();

/** The colour of the ink that is on the page with text and not without it, inside a box. */
const inkColour = (withText: ImageData, withoutText: ImageData, width: number, box: { x: number; y: number; w: number; h: number }) => {
  let r = 0; let g = 0; let b = 0; let count = 0; let weight = 0;
  const x0 = Math.max(0, Math.floor(box.x)); const x1 = Math.min(width, Math.ceil(box.x + box.w));
  const y0 = Math.max(0, Math.floor(box.y)); const y1 = Math.min(withText.height, Math.ceil(box.y + box.h));
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const index = (y * width + x) * 4;
      const difference = Math.abs(withText.data[index] - withoutText.data[index]) + Math.abs(withText.data[index + 1] - withoutText.data[index + 1]) + Math.abs(withText.data[index + 2] - withoutText.data[index + 2]);
      if (difference < 90) continue;
      // The glyph's core counts most: edge pixels are blended with the paper.
      const strength = difference / 765;
      r += withText.data[index] * strength; g += withText.data[index + 1] * strength; b += withText.data[index + 2] * strength;
      weight += strength; count += 1;
    }
  }
  if (count === 0 || weight === 0) return '000000';
  const [cr, cg, cb] = [r / weight, g / weight, b / weight];
  // Near-black anti-aliased text reads as dark grey: call it black.
  return Math.max(cr, cg, cb) < 70 && Math.max(cr, cg, cb) - Math.min(cr, cg, cb) < 25 ? '000000' : `${hex(cr)}${hex(cg)}${hex(cb)}`;
};

const familyOf = (name: string, generic: string | undefined) => {
  const lower = name.toLowerCase();
  if (/courier|mono|consol/.test(lower) || generic === 'monospace') return 'Courier New';
  if (/times|georgia|garamond|cambria|serif|book|minion|palatino/.test(lower.replace(/sans-?serif/, '')) || generic === 'serif') return 'Times New Roman';
  if (/calibri/.test(lower)) return 'Calibri';
  return 'Arial';
};

const RENDER_SCALE = 2; // 144 dpi: sharp lines and logos, about 150–300 kB a page as JPEG.

/** `stripped` is the page without its text, or null when that could not be made: PDF.js then leaves the text out as it draws. */
const layPage = async (page: any, stripped: any | null): Promise<LaidPage> => {
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const place = (item: any) => Util.transform(viewport.transform, item.transform) as number[];
  // The page without its text has lost its turned text too: then PDF.js leaves out only the level text.
  const drawn = (content.items as any[]).some((item) => item.str?.trim() && item.transform && isTurned(place(item))) ? null : stripped;
  const original = await renderCanvas(page, RENDER_SCALE);
  const textless = await renderCanvas(drawn ?? page, RENDER_SCALE, drawn === null);
  const withText = original.context.getImageData(0, 0, original.canvas.width, original.canvas.height);
  const withoutText = textless.context.getImageData(0, 0, textless.canvas.width, textless.canvas.height);
  const lines: Line[] = [];
  for (const item of content.items as any[]) {
    if (!item.str || !item.str.trim() || !item.transform) continue;
    // The run's matrix on the page as it is shown (a turned page included), y downwards.
    const matrix = place(item);
    // Turned text stays in the picture rather than being laid flat.
    if (isTurned(matrix)) continue;
    const [, , slant, d, x, baseline] = matrix;
    const size = Math.max(1, Math.abs(d));
    const width = Math.max(item.width * viewport.scale, 1);
    const style = content.styles?.[item.fontName] ?? {};
    const ascent = typeof style.ascent === 'number' && style.ascent > 0 ? style.ascent : 0.8;
    let fontName = '';
    try { fontName = String(page.commonObjs.get(item.fontName)?.name ?? ''); } catch { fontName = ''; }
    const box = { x: x * RENDER_SCALE, y: (baseline - size * ascent) * RENDER_SCALE, w: width * RENDER_SCALE, h: size * 1.2 * RENDER_SCALE };
    const run: Run = {
      text: item.str, size, x, width,
      color: inkColour(withText, withoutText, original.canvas.width, box),
      bold: /bold|black|heavy|semibold|demi/i.test(fontName),
      italic: /italic|oblique/i.test(fontName) || Math.abs(slant) > 0.1 * Math.abs(d),
      family: familyOf(fontName, style.fontFamily),
    };
    // Every run on the same baseline is one line; a wide gap becomes a tab to the run's own place,
    // so columns (a ticket's table, a form's two sides) stay where they were.
    const same = lines.find((line) => Math.abs(line.baseline - baseline) < Math.min(line.size, size) * 0.35);
    if (same) same.runs.push(run);
    else lines.push({ top: baseline - size * ascent, baseline, x, right: x + width, size, runs: [run] });
  }
  for (const line of lines) {
    line.runs.sort((first, second) => first.x - second.x);
    line.x = line.runs[0].x;
    let right = line.x;
    for (const [index, run] of line.runs.entries()) {
      if (index > 0) {
        const gap = run.x - right;
        if (gap > run.size * 1.2) run.tab = true;
        else if (gap > run.size * 0.15 && !/\s$/.test(line.runs[index - 1].text) && !/^\s/.test(run.text)) run.text = ` ${run.text}`;
      }
      right = Math.max(right, run.x + run.width);
      line.size = Math.max(line.size, run.size);
    }
    line.right = right;
  }
  lines.sort((first, second) => first.baseline - second.baseline);
  const blob = await new Promise<Blob | null>((resolve) => textless.canvas.toBlob(resolve, 'image/jpeg', 0.86));
  for (const canvas of [original.canvas, textless.canvas]) { canvas.width = 0; canvas.height = 0; }
  return { width: viewport.width, height: viewport.height, image: blob ? new Uint8Array(await blob.arrayBuffer()) : null, lines };
};

const twips = (points: number) => Math.round(points * 20);
const emu = (points: number) => Math.round(points * 12700);

const runXml = (run: Run) => {
  const size = Math.max(2, Math.round(run.size * 2));
  return `<w:r><w:rPr><w:rFonts w:ascii="${run.family}" w:hAnsi="${run.family}" w:cs="${run.family}" w:eastAsia="${run.family}"/>${run.bold ? '<w:b/><w:bCs/>' : ''}${run.italic ? '<w:i/><w:iCs/>' : ''}<w:color w:val="${run.color}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr><w:t xml:space="preserve">${escapeXml(run.text)}</w:t></w:r>`;
};

const pictureRun = (index: number, width: number, height: number) => `<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${index + 1}" behindDoc="1" locked="1" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="${emu(width)}" cy="${emu(height)}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/><wp:docPr id="${index + 1}" name="Page ${index + 1}"/><wp:cNvGraphicFramePr/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${index + 1}" name="page${index + 1}.jpg"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdPage${index + 1}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${emu(width)}" cy="${emu(height)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;

const sectionProperties = (page: LaidPage) => `<w:sectPr><w:pgSz w:w="${twips(page.width)}" w:h="${twips(page.height)}"${page.width > page.height ? ' w:orient="landscape"' : ''}/><w:pgMar w:top="0" w:right="0" w:bottom="0" w:left="0" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>`;

/**
 * One page as ordinary paragraphs: each line's distance from the one above is its spacing, its
 * left edge its indent, and each column a tab stop, so Word, Google Docs, WPS and LibreOffice all
 * put the words where the PDF had them. Ends with the page's section (its size and no margins).
 */
const pageXml = (page: LaidPage, index: number, last: boolean) => {
  const picture = page.image ? pictureRun(index, page.width, page.height) : '';
  const ending = last ? '' : sectionProperties(page);
  if (page.lines.length === 0) {
    return `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/>${ending}</w:pPr>${picture}</w:p>`;
  }
  let cursor = 0;
  return page.lines.map((line, lineIndex) => {
    const height = Math.max(line.size * 1.2, 1);
    const top = Math.max(cursor, line.baseline - line.size * 0.95);
    const before = top - cursor;
    cursor = top + height;
    const tabs = line.runs.filter((run) => run.tab).map((run) => `<w:tab w:val="left" w:pos="${twips(run.x)}"/>`).join('');
    const runs = line.runs.map((run) => (run.tab ? '<w:r><w:tab/></w:r>' : '') + runXml(run)).join('');
    return `<w:p><w:pPr>${tabs ? `<w:tabs>${tabs}</w:tabs>` : ''}<w:spacing w:before="${twips(before)}" w:after="0" w:line="${twips(height)}" w:lineRule="exact"/><w:ind w:left="${twips(line.x)}" w:right="0"/>${lineIndex === page.lines.length - 1 ? ending : ''}</w:pPr>${lineIndex === 0 ? picture : ''}${runs}</w:p>`;
  }).join('');
};

export const buildLayoutDocx = async (pages: LaidPage[]): Promise<Blob> => {
  const zip = new JSZip();
  const rels: string[] = [];
  let body = '';
  pages.forEach((page, index) => {
    if (page.image) {
      zip.file(`word/media/page${index + 1}.jpg`, page.image);
      rels.push(`<Relationship Id="rIdPage${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/page${index + 1}.jpg"/>`);
    }
    body += pageXml(page, index, index === pages.length - 1);
  });
  body += sectionProperties(pages[pages.length - 1]);
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`);
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body}</w:body></w:document>`);
  return zip.generateAsync({ type: 'blob', mimeType: DOCX_MIME_TYPE });
};

const MAX_LAYOUT_PAGES = 300;

/** The layout-keeping export. Throws when the PDF cannot be laid out, so the caller can fall back. */
export const convertPDFToLayoutDocx = async (
  file: File,
  onProgress?: (current: number, total: number) => void,
): Promise<Blob> => {
  const source = await loadPDFDocument(file);
  if (source.numPages === 0) throw new LocalizedError('docx-export.selected.pdf.has.no.pages.3882f9');
  if (source.numPages > MAX_LAYOUT_PAGES) throw new LocalizedError('pdfto-word.layoutTooLong');
  const pdf = await loadPdfLib(new Uint8Array(await file.arrayBuffer()));
  const stripped = stripText(pdf)
    ? await loadDisposablePDFDocument(new File([await pdf.save()], 'textless.pdf', { type: 'application/pdf' }))
    : null;
  try {
    const pages: LaidPage[] = [];
    for (let number = 1; number <= source.numPages; number += 1) {
      pages.push(await layPage(await source.getPage(number), stripped && await stripped.getPage(number)));
      onProgress?.(number, source.numPages);
    }
    // A scan or a file of pictures has no words to make editable: the same refusal as text only.
    if (pages.every((page) => page.lines.length === 0)) throw await (await import('./docxExport')).noWordsError(file);
    return await buildLayoutDocx(pages);
  } finally {
    await stripped?.destroy();
  }
};
