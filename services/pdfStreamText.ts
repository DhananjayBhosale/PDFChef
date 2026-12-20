import { initialFill, nextFill, addInk, transferTag, type StreamFill, type InkRun } from './pdfStreamStyle.ts';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, type PDFObject, decodePDFRawStream } from 'pdf-lib';
import { AnnotationMode, OPS, type PDFPageProxy, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { loadDisposablePDFDocument, releaseCanvas } from './pdfBrowser';
import { removeUnusedPdfObjects } from './pdfHiddenInfo.ts';
import { contentOperators, rewriteShow } from './pdfTextOperators.ts';
import { readPageDrawing, outlinedLetters, INK_CENTRE, type DrawnGlyph } from './pdfTextBlocks.ts';
import type { MarkedContentTag, NativePdfTextClearance } from './pdfNativeTextEditor';
import type { PdfSpaceRect } from './pdfNativeTextPlanning';
import { LocalizedError } from './i18n/errors.ts';

const name = PDFName.of;
function refuse(reason: string): never { throw new Error(reason); }
const compact = (s: string) => s.normalize('NFKC').replace(/[\s\u00ad]/gu, '');
const textOf = (glyphs: DrawnGlyph[]) => compact(glyphs.map(g => g.unicode).join(''));
const binary = (s: string) => Uint8Array.from(s, c => c.charCodeAt(0));
const decode = (stream: PDFRawStream) => {
  const bytes = decodePDFRawStream(stream).decode();
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return s;
};
const dict = (resources: PDFDict, key: string) => resources.lookupMaybe(name(key), PDFDict);
const pageParts = (doc: PDFDocument, index: number) => {
  const page = doc.getPage(index).node;
  const contents = page.Contents();
  const refs = contents instanceof PDFArray ? contents.asArray() : [page.get(name('Contents'))];
  return { page, resources: page.Resources(), streams: refs.map(ref => doc.context.lookup(ref) as PDFRawStream) };
};

// PDFium can also convert a print colour to a similar RGB value. Inspect the colour
// definitions before trusting that an RGB round trip preserved the original colourants.
export const printColourPages = async (bytes: Uint8Array | PDFDocument, pages: number[], preferExact?: Set<number>) => {
  const result = new Set<number>();
  const doc = bytes instanceof PDFDocument ? bytes : await PDFDocument.load(bytes, { updateMetadata: false });
  const special = (resources: PDFDict, seen: Set<PDFDict>): boolean => {
    if (!resources || seen.has(resources)) return false;
    seen.add(resources);
    const spaces = dict(resources, 'ColorSpace');
    if (spaces?.keys().some(key => {
      const space = spaces.lookup(key);
      if (!(space instanceof PDFArray)) return false;
      const kind = String(space.lookup(0));
      // PDFium retains the profile and components of tested RGB and CMYK ICC
      // fills. They still go through the ordered page-colour preflight.
      if (kind === '/ICCBased') {
        const profile = space.lookup(1);
        return !(profile instanceof PDFRawStream) || !['3', '4'].includes(String(profile.dict.lookup(name('N'))));
      }
      return ['/Separation', '/DeviceN', '/Lab'].includes(kind);
    })) return true;
    const objects = dict(resources, 'XObject');
    return !!objects?.keys().some(key => {
      const child = objects.lookup(key);
      return child instanceof PDFRawStream && special(dict(child.dict, 'Resources'), seen);
    });
  };
  for (const index of pages) {
    if (special(doc.getPage(index).node.Resources(), new Set())) result.add(index);
    else if (preferExact) {
      // PDFium exposes only RGB for removed CMYK text. Prefer the original
      // operators when present, retaining native fallback for unparsed pages.
      const { streams, resources } = pageParts(doc, index);
      try {
        // A page can split operands across streams. A form may carry its
        // own CMYK operators and may be placed more than once.
        const seen = new Set<PDFRawStream>();
        const exact = (parts: PDFRawStream[], res: PDFDict): boolean => {
          const source = parts.map(decode).join('\n');
          return /\b(?:k|cs|Do)\b/.test(source) && operators(source, res).some(({ op, args }) => {
            if (op !== 'Do') return op === 'k' || (op === 'cs' && args[0]?.raw.startsWith('/Device'));
            const child = dict(res, 'XObject')?.lookup(name(args[0].raw.slice(1)));
            if (!(child instanceof PDFRawStream) || seen.has(child) || child.dict.lookup(name('Subtype')) !== name('Form')) return false;
            seen.add(child);
            return exact([child], dict(child.dict, 'Resources') ?? res);
          });
        };
        if (exact(streams, resources)) preferExact.add(index);
      } catch { /* Optional preference only. */ }
    }
  }
  return result;
};

const drawing = async (document: PDFDocumentProxy, page: PDFPageProxy, areas: Area[] = []) => {
  const list = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
  const font = (key: string) => page.commonObjs.has(key) ? page.commonObjs.get(key) : undefined;
  const layers = list.fnArray.includes(OPS.beginMarkedContentProps) ? await document.getOptionalContentConfig() : undefined;
  const { glyphs, contours } = readPageDrawing(list, OPS, key => font(key)?.fontMatrix, true, undefined,
    properties => layers?.isVisible(properties));
  // Some headings have a separate path stroking each letter. Removing their Tj
  // passes an extraction check yet leaves the whole word visible in outline.
  for (const { pdfRect } of areas) {
    if (!contours?.length) break;
    const [l, b, r, t] = pdfRect;
    const letters = glyphs.filter(g => g.x0 >= l && g.x0 <= r && g.y0 >= b && g.y0 <= t);
    if (outlinedLetters(contours, letters)) refuse('Possible outlined copy of the original text');
  }
  for (const g of glyphs) {
    if (font(g.font)?.isType3Font || !Number.isFinite(g.em)) g.unsupported = true;
  }
  return glyphs;
};

interface StreamArea extends NativePdfTextClearance { verifiedRedraw?: boolean; paragraph?: number; prefix?: string; capture?: (glyphs: DrawnGlyph[]) => void }
interface Area extends StreamArea { index: number }
interface PageProof {
  index: number;
  kept: DrawnGlyph[];
  original: DrawnGlyph[];
  areas: PdfSpaceRect[];
  colours: string[];
}
// A resource name alone proves little. Include the referenced ink names, tint
// transforms and raw profile streams, following each indirect object only once.
const inkDefinitions = (resources: PDFDict): string => {
  const seen = new Set<PDFRef>();
  const describe = (object: PDFObject | undefined): string => {
    if (object instanceof PDFRef) {
      if (seen.has(object)) return String(object);
      seen.add(object);
      return String(object) + describe(resources.context.lookup(object));
    }
    if (object instanceof PDFRawStream) return describe(object.dict) + object.getContentsString();
    // pdf-lib writes an indirect stream length as the same number inline.
    if (object instanceof PDFDict) return JSON.stringify(object.entries().map(([key, value]) =>
      [String(key), describe(key === name('Length') ? object.lookup(key) : value)]));
    if (object instanceof PDFArray) return JSON.stringify(object.asArray().map(describe));
    return String(object);
  };
  return describe(resources.get(name('ColorSpace')));
};

const operators = (source: string, resources: PDFDict) => contentOperators(source, key => {
  const value = dict(resources, 'ColorSpace')?.lookup(name(key.slice(1)));
  const kind = value instanceof PDFArray ? String(value.lookup(0)) : String(value);
  if (kind === '/ICCBased' && value instanceof PDFArray) {
    const profile = value.lookup(1);
    if (profile instanceof PDFRawStream) return Number(profile.dict.lookup(name('N')));
  }
  return ({ '/DeviceGray': 1, '/Indexed': 1, '/Separation': 1, '/DeviceRGB': 3,
    '/DeviceCMYK': 4, '/CalGray': 1, '/CalRGB': 3, '/Lab': 3 } as Record<string, number>)[kind];
});

const colourOps = new Set(['cs', 'CS', 'scn', 'SCN', 'sc', 'SC', 'rg', 'RG', 'g', 'G', 'k', 'K', 'sh', 'gs']);

// Walk each placement separately, including repeated names. A clone belongs only to its
// caller. No indirect stream or inherited resource dictionary is ever edited in place.
const rewritePage = (doc: PDFDocument, index: number, glyphs: DrawnGlyph[], areas: Area[], tags: MarkedContentTag[], retained: Set<number>, fills: InkRun[][], dryRun: boolean | 'inks' = false) => {
  const { page, resources, streams } = pageParts(doc, index);
  const groups = new Map<number, DrawnGlyph[]>();
  const selected = new Map<DrawnGlyph, Area>();
  const locations = new Set<string>();
  for (const g of glyphs) {
    if (!groups.has(g.op)) groups.set(g.op, []);
    groups.get(g.op).push(g);
    // Leave invisible spacers and spaces at the edge of an unrelated
    // clip in their original shows. They add no letters to the proof.
    if (g.clipped || (g.space && (g.renderMode === 3 || g.clipping))) continue;
    const x = (g.x0 + g.x1) / 2 - g.dy * (Number.isFinite(g.em) ? g.em : 0) * INK_CENTRE;
    const y = (g.y0 + g.y1) / 2 + g.dx * (Number.isFinite(g.em) ? g.em : 0) * INK_CENTRE;
    const hits = areas.filter(({ pdfRect: [l, b, r, t] }) => l <= x && x <= r && b <= y && y <= t);
    if (!hits.length) continue;
    const key = [g.x0.toFixed(3), g.y0.toFixed(3), g.code].join('/');
    if (g.unsupported) refuse('Unsupported font');
    if (hits.length !== 1 || g.clipping || g.renderMode >= 3 || g.pass === 'unsafe' ||
        (g.pass && !hits[0].verifiedRedraw) || (!g.space && g.pass !== 'copy' &&
          (locations.has(key) || g.renderMode === 1 || (g.renderMode === 2 && g.boldStroke === undefined)))) {
      refuse('Ambiguous or clipping glyph');
    }
    if (g.pass !== 'copy') locations.add(key);
    selected.set(g, hits[0]);
  }
  for (const area of areas) {
    const removedGlyphs = glyphs.filter(g => selected.get(g) === area);
    for (const g of removedGlyphs) {
      if (g.partner !== undefined && selected.get(glyphs[g.partner]) !== area) refuse('Incomplete duplicate');
    }
    const matched = removedGlyphs.filter(g => g.pass !== 'copy');
    // Corrections and layered bold labels may be painted last. The
    // clearance describes it in reading order. Require the exact same
    // letters on one horizontal baseline before accepting that order.
    if (area.sourceTexts && textOf(matched) !== compact(area.sourceTexts.join('')) &&
        matched.every(g => g.dx === 1 && Math.abs(g.y0 - matched[0].y0) < 0.01) &&
        matched.some(g => g.inLayer || groups.get(g.op)?.some(h => h.clipped === 'panel'))) {
      matched.sort((a, b) => a.x0 - b.x0);
    }
    const removed = textOf(matched);
    if (!removed || (area.sourceTexts && removed !== compact(area.sourceTexts.join('')))) refuse('Original text not identified');
    area.capture?.(matched);
    // Keep original outlines, kerning, ink and reading order. Only split on an
    // exact glyph boundary. A ligature or inferred space can require a redraw.
    if (area.prefix && matched.map(g => g.unicode).join('').startsWith(area.prefix)) {
      let length = 0;
      const end = matched.findIndex(g => (length += g.unicode.length) === area.prefix.length);
      if (end >= 0 && end < matched.length - 1) {
        for (let i = 0; i <= end; i++) selected.delete(matched[i]);
        retained.add(area.index);
      }
    }
  }
  const moved = new Set<number>();
  const shows = [...groups.values()];
  let cursor = 0, visits = 0;
  const colours: string[] = [];
  const walk = (parts: PDFRawStream[], res: PDFDict, depth: number, fill = initialFill) => {
    const stack: StreamFill[] = [];
    if (depth > 24 || ++visits > 4096) refuse('Form recursion');
    if (!dryRun) colours.push(inkDefinitions(res));
    const sources = parts.map(decode);
    const source = sources.join('\n');
    const ops = operators(source, res);
    const xobjects = dict(res, 'XObject');
    const local = res.clone();
    const copies = xobjects?.clone();
    const calls = new Map<string, number>();
    for (const { op, args } of ops) if (op === 'Do') calls.set(args[0].raw, (calls.get(args[0].raw) ?? 0) + 1);
    const edits: { start: number; end: number; value: string }[] = [];
    let inText = false, changedResources = false;
    const marks: { unsafe: boolean; layer?: string; tag?: MarkedContentTag; start?: number; end?: number; area?: Area; kept?: boolean }[] = [];
    for (const item of ops) {
      const { op, args, start, end } = item;
      if (colourOps.has(op)) colours.push(source.slice(start, end));
      if (op === 'q') stack.push(fill);
      if (op === 'Q' && stack.length) fill = stack.pop()!;
      if (op === 'gs') {
        const state = dict(res, 'ExtGState')?.lookup(name(args[0].raw.slice(1)));
        const alpha = state instanceof PDFDict && state.lookup(name('ca'));
        if (alpha instanceof PDFNumber) fill = { ...fill, opacity: alpha.asNumber() };
      }
      if (['cs', 'sc', 'scn', 'g', 'rg', 'k'].includes(op)) {
        const pageSpace = op === 'cs' && !depth && !!dict(res, 'ColorSpace')?.has(name(args[0].raw.slice(1)));
        fill = nextFill(fill, op, args.map(a => a.raw), pageSpace);
      }
      if (op === 'BT') { if (inText) refuse('Nested BT'); inText = true; }
      if (op === 'ET') { if (!inText) refuse('Missing BT'); inText = false; }
      if (op === 'BDC' || op === 'BMC') {
        const m = args.findIndex(a => a.raw === '/MCID');
        const props = args[1]?.raw.startsWith('/') && dict(res, 'Properties')?.lookup(name(args[1].raw.slice(1)));
        const unsafe = args.some(a => a.raw === '/ActualText') || (props instanceof PDFDict && props.has(name('ActualText')));
        const layer = args[0].raw === '/OC' ? (!depth && props && /^\/[A-Za-z0-9_.-]+$/.test(args[1].raw)
          ? args[1].raw : '') : undefined;
        marks.push(m < 0 ? { unsafe, layer } : { unsafe, layer, tag: { tag: args[0].raw.slice(1), mcid: Number(args[m + 1].raw) },
          start: args[m].start, end: args[m + 1].end });
      }
      if (op === 'EMC') {
        const mark = marks.pop();
        // Transfer an id only if the whole marked text moved. Never duplicate a structure id.
        if (mark?.area && mark.tag && !mark.kept &&
            transferTag(moved, mark.area.paragraph ?? mark.area.index, retained.has(mark.area.index))) {
          if (depth || !Number.isSafeInteger(mark.tag.mcid)) refuse('Unsupported form structure');
          tags[mark.area.index] = mark.tag;
          edits.push({ start: mark.start, end: mark.end, value: '' });
        }
      }
      if (op === 'Do') {
        const key = name(args[0].raw.slice(1));
        const form = xobjects?.lookup(key);
        if (!(form instanceof PDFRawStream)) refuse('Unknown XObject');
        if (form.dict.lookup(name('Subtype')) !== name('Form')) continue;
        const nested = walk([form], dict(form.dict, 'Resources') ?? res, depth + 1, fill);
        if (!nested.changed) continue;
        if (form.dict.has(name('OC')) || marks.some(m => m.layer !== undefined)) refuse('Layered form');
        const newKey = calls.get(args[0].raw) === 1 ? key : copies.uniqueKey('ChefForm');
        calls.set(args[0].raw, calls.get(args[0].raw) - 1);
        copies.set(newKey, nested.refs[0]);
        changedResources = true;
        local.set(name('XObject'), copies);
        if (newKey !== key) edits.push({ start, end: args[0].end, value: newKey.toString() });
      }
      if (!['Tj', 'TJ', "'", '"'].includes(op) || !args.some(a => a.bytes?.length)) continue;
      const run = shows[cursor++];
      if (!run || !inText) refuse('Text operation mismatch');
      // InDesign wraps a spacer in ActualText for a thin space or tab.
      // Leave a space-only show and its accessibility information intact.
      if (run.every(g => g.space) && marks.some(m => m.unsafe)) {
        for (const g of run) selected.delete(g);
        continue;
      }
      const hit = run.find(g => selected.has(g));
      const mark = [...marks].reverse().find(m => !!m.tag);
      if (mark && run.some(g => !selected.has(g) && !g.space)) mark.kept = true;
      if (!hit) continue;
      // A replacement in an optional layer must turn off with that layer.
      const layers = marks.filter(m => m.layer !== undefined);
      const layer = layers[0]?.layer;
      // The reader sees layer visibility, the writer sees resource
      // names. Never move a show if they disagree about membership.
      // A form can inherit the caller's mark. Its caller checks that
      // boundary after walking the form, before using its rewritten bytes.
      if (!depth && Boolean(hit.inLayer) !== Boolean(layers.length)) refuse('Layer mismatch');
      if (layers.length > 1 || layer === '') refuse('Unsupported optional content');
      for (const glyph of run) {
        const area = selected.get(glyph);
        if (!area || glyph.pass === 'copy' || (glyph.space && glyph.renderMode === 1)) continue;
        const style = glyph.boldStroke === undefined ? fill : { ...fill, boldStroke: glyph.boldStroke, strokeStyle: glyph.strokeStyle };
        addInk(fills[area.index], glyph.unicode, layer ? { ...style, layer } : style, glyph.ink);
      }
      if (dryRun === 'inks') continue;
      if (marks.some(m => m.unsafe)) refuse('ActualText replacement');
      if (mark) mark.area = selected.get(hit);
      const bytes = args.reduce((n, a) => n + (a.bytes?.length ?? 0), 0);
      const stride = bytes / run.length;
      if (stride !== 1 && stride !== 2) refuse('Variable length encoding');
      const value = rewriteShow(item, run.map(g => ({ code: g.code, advance: g.advance, remove: selected.has(g) })), stride as 1 | 2);
      edits.push({ start, end, value });
    }
    if (inText || marks.length) refuse('Unbalanced text or marks');
    const changed = edits.length > 0 || changedResources;
    let offset = 0;
    edits.sort((a, b) => a.start - b.start);
    const refs = parts.map((part, i) => {
      const base = offset;
      offset += sources[i].length + 1;
      const within = edits.filter(e => e.start >= base && e.start < offset);
      if (!within.length && !(depth && changed)) return doc.context.getObjectRef(part);
      let pos = base;
      const output: string[] = [];
      for (const edit of within) {
        if (edit.start < pos || edit.end >= offset) refuse('Cross-stream edit');
        output.push(source.slice(pos, edit.start), edit.value);
        pos = edit.end;
      }
      output.push(source.slice(pos, offset - 1));
      if (dryRun) return doc.context.getObjectRef(part);
      const stream = doc.context.flateStream(binary(output.join('')));
      for (const [k, v] of part.dict.entries()) {
        if (!['/Length', '/Filter', '/DecodeParms'].includes(String(k))) stream.dict.set(k, v);
      }
      if (depth && (part.dict.has(name('Resources')) || changedResources)) {
        stream.dict.set(name('Resources'), local);
      }
      return doc.context.register(stream);
    });
    return { refs, changed, local };
  };
  const result = walk(streams, resources, 0);
  if (cursor !== shows.length || (!result.changed && dryRun !== 'inks') || result.refs.some(r => !r)) refuse('Unmatched text');
  if (!dryRun) {
    page.set(name('Contents'), doc.context.obj(result.refs));
    page.set(name('Resources'), result.local);
  }
  return { index, original: glyphs, kept: glyphs.filter(g => !selected.has(g)), areas: areas.map(a => a.pdfRect), colours };
};

const readColours = (doc: PDFDocument, index: number) => {
  const { streams, resources } = pageParts(doc, index);
  const actual: string[] = [];
  const visit = (parts: PDFRawStream[], res: PDFDict, depth: number) => {
    if (depth > 24) refuse('Form recursion');
    actual.push(inkDefinitions(res));
    const source = parts.map(decode).join('\n');
    for (const { op, start, end, args } of operators(source, res)) {
      if (colourOps.has(op)) actual.push(source.slice(start, end));
      if (op !== 'Do') continue;
      const child = dict(res, 'XObject')?.lookup(name(args[0].raw.slice(1)));
      if (child instanceof PDFRawStream && child.dict.lookup(name('Subtype')) === name('Form')) {
        visit([child], dict(child.dict, 'Resources') ?? res, depth + 1);
      }
    }
  };
  visit(streams.filter(Boolean), resources ?? doc.context.obj({}), 0);
  return actual;
};

const compareColours = (doc: PDFDocument, proof: PageProof) => {
  const actual = readColours(doc, proof.index);
  // pdf-lib appends the new text's fill operators after the existing streams.
  if (proof.colours.some((value, i) => actual[i] !== value)) refuse('Original ink changed');
};

const pixels = async (page: PDFPageProxy, scale: number) => {
  const canvas = document.createElement('canvas');
  const viewport = page.getViewport({ scale });
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  try {
    await page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE }).promise;
    return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  } finally { releaseCanvas(canvas); }
};

interface NewRun { pageIndex: number; text: string; x: number; y: number; width: number; size: number; shaped?: boolean }
const open = (data: Uint8Array) => loadDisposablePDFDocument(new File([data as BlobPart], 'edit.pdf'));
interface HighlightPatch { pageIndex: number; x: number; y: number; width: number; height: number }
const verify = async (before: Uint8Array, after: Uint8Array, proofs: PageProof[], runs: NewRun[], highlights: HighlightPatch[]) => {
  const saved = await PDFDocument.load(after, { updateMetadata: false });
  const original = await open(before);
  try {
    const reopened = await open(after);
    let pageIndex: number | undefined;
    try {
      for (const proof of proofs) {
        pageIndex = proof.index;
        compareColours(saved, proof);
        const oldPage = await original.getPage(proof.index + 1);
        const page: PDFPageProxy = await reopened.getPage(proof.index + 1);
        const glyphs = await drawing(reopened, page);
        const additions = runs.filter(r => r.pageIndex === proof.index);
        const expected = textOf(proof.kept) + compact(additions.map(r => r.text).join(''));
        const extracted = (await page.getTextContent()).items.map(item => 'str' in item ? item.str : '').join('');
        if (textOf(glyphs) !== expected) refuse('Text order changed');
        if (compact(extracted) !== expected) {
          // PDF.js omits printer slugs beyond the crop. Still verify every
          // operator there and accept only the same omission as the input.
          const [l, b, r, t] = oldPage.view;
          const visible = (g: DrawnGlyph) => Math.max(g.x0, g.x1) >= l && Math.min(g.x0, g.x1) <= r
            && Math.max(g.y0, g.y1) + g.em >= b && Math.min(g.y0, g.y1) - g.em <= t;
          const was = (await oldPage.getTextContent()).items.map(item => 'str' in item ? item.str : '').join('');
          const omitted = new Set<DrawnGlyph>();
          const original = compact(was);
          let cursor = 0;
          for (const g of proof.original) {
            const letter = compact(g.unicode);
            // At a crop edge PDF.js can omit part of a clipped word.
            // Replay only omissions observed in the original extraction.
            if (!visible(g) || (g.clipped && (g.x0 < l + g.em || g.y0 < b) && !original.startsWith(letter, cursor))) {
              omitted.add(g);
            } else cursor += letter.length;
          }
          const included = (g: DrawnGlyph) => !omitted.has(g);
          if (original !== textOf(proof.original.filter(included)) ||
            compact(extracted) !== textOf(proof.kept.filter(included)) + compact(additions.map(r => r.text).join(''))) {
            refuse('Text order changed');
          }
        }
        if (proof.kept.some((g, i) => !glyphs[i] || g.code !== glyphs[i].code ||
          Math.hypot(g.x0 - glyphs[i].x0, g.y0 - glyphs[i].y0) > 0.01)) refuse('Untouched glyph moved');
        const view = oldPage.getViewport({ scale: 1 });
        const scale = Math.min(2, Math.sqrt(4e6 / (view.width * view.height)));
        const viewport = oldPage.getViewport({ scale });
        const a = await pixels(oldPage, scale);
        const b = await pixels(page, scale);
        if (a.width !== b.width || a.height !== b.height) refuse('Page size changed');
        const mask = new Uint8Array(a.width * a.height);
        const allow = ([x, y, x2, y2]: number[], pad: number) => {
          const l = Math.max(0, Math.floor(Math.min(x, x2) - pad));
          const r = Math.min(a.width, Math.ceil(Math.max(x, x2) + pad));
          const bottom = Math.min(a.height, Math.ceil(Math.max(y, y2) + pad));
          if (r > l) for (let row = Math.max(0, Math.floor(Math.min(y, y2) - pad)); row < bottom; row++) {
            mask.fill(1, row * a.width + l, row * a.width + r);
          }
        };
        for (const [l, b, r, t] of proof.areas) allow([...viewport.convertToViewportPoint(l, b), ...viewport.convertToViewportPoint(r, t)], 2);
        // Highlight extensions have their own measured edges, beyond the last glyph.
        for (const patch of highlights) {
          if (patch.pageIndex !== proof.index) continue;
          const { x, y, width, height } = patch;
          allow([...viewport.convertToViewportPoint(x, y), ...viewport.convertToViewportPoint(x + width, y + height)], 1);
        }
        for (const run of additions) {
          const [x, y] = viewport.convertToViewportPoint(run.x, run.y);
          const right = x + run.width * scale;
          allow([x, y - run.size * scale, right, y + (run.shaped ? 0.5 : 0.35) * run.size * scale], 2);
        }
        for (let i = 0; i < a.data.length; i++) {
          if (a.data[i] !== b.data[i] && !mask[i >> 2]) refuse('Pixel changed outside edit');
        }
      }
    } catch (error) {
      throw Object.assign(unsafe(error), { pageIndex });
    } finally { await reopened.destroy(); }
  } finally { await original.destroy(); }
};

const unsafe = (error: unknown) => {
  console.warn('Stream text edit refused', error);
  return new LocalizedError('pdf-native-text-editor.direct.text.edit.failed.a.serialized.pdf.f899d6');
};

// The active-paragraph check only needs to know if the source can be
// rewritten. Share the editor's reader and one read-only parse per open file.
// Save always uses fresh bytes and verifies the actual serialized result.
const previewDocuments = new WeakMap<File, Promise<PDFDocument>>();
export const releaseStreamPreview = (file: File) => previewDocuments.delete(file);
export const checkStreamText = async (file: File, source: PDFDocumentProxy, clearances: StreamArea[]) => {
  try {
    let loaded = previewDocuments.get(file);
    if (!loaded) {
      loaded = file.arrayBuffer().then(bytes => PDFDocument.load(bytes, { updateMetadata: false }));
      previewDocuments.set(file, loaded);
      loaded.catch(() => { if (previewDocuments.get(file) === loaded) releaseStreamPreview(file); });
    }
    const doc = await loaded;
    const areas = clearances.map((area, index) => ({ ...area, index }));
    const index = areas[0].pageIndex;
    const glyphs = await drawing(source, await source.getPage(index + 1), areas);
    rewritePage(doc, index, glyphs, areas, areas.map(() => null), new Set(), areas.map(() => []), true);
  } catch (error) { throw unsafe(error); }
};

// ActualText and variable-width encodings can prevent cutting a stream
// without preventing us from reading its colours. Keep the same glyph,
// area and operation-count checks for PDFium's redraw.
export async function readNativeFills(input: Uint8Array, clearances: StreamArea[]) {
  const doc = await PDFDocument.load(input, { updateMetadata: false });
  const source = await open(input);
  const fills: InkRun[][] = clearances.map(() => []);
  try {
    const areas = clearances.map((area, index) => ({ ...area, index }));
    for (const index of new Set(areas.map(a => a.pageIndex))) {
      const pageAreas = areas.filter(a => a.pageIndex === index);
      const glyphs = await drawing(source, await source.getPage(index + 1));
      rewritePage(doc, index, glyphs, pageAreas, [], new Set(), fills, 'inks');
    }
    return fills;
  } finally { await source.destroy(); }
}

export const prepareStreamText = async (input: Uint8Array, clearances: StreamArea[], destinations: number[] = []) => {
  try {
    const doc = await PDFDocument.load(input, { updateMetadata: false });
    const source = await open(input);
    const proofs: PageProof[] = [];
    const retained = new Set<number>();
    const fills: InkRun[][] = clearances.map(() => []);
    const tags: MarkedContentTag[] = clearances.map(() => null);
    try {
      const areas = clearances.map((area, index) => ({ ...area, index }));
      for (const index of new Set(areas.map(a => a.pageIndex))) {
        const pageAreas = areas.filter(a => a.pageIndex === index);
        const glyphs = await drawing(source, await source.getPage(index + 1), pageAreas);
        proofs.push(rewritePage(doc, index, glyphs, pageAreas, tags, retained, fills));
      }
      for (const index of new Set(destinations)) {
        if (proofs.some(proof => proof.index === index)) continue;
        const kept = await drawing(source, await source.getPage(index + 1));
        proofs.push({ index, original: kept, kept, areas: [], colours: readColours(doc, index) });
      }
    } finally { await source.destroy(); }
    // pdf-lib also serializes unreachable streams. Do not ship the superseded originals.
    removeUnusedPdfObjects(doc);
    const bytes = await doc.save({ updateFieldAppearances: false });
    return {
      bytes, tags, retained, fills,
      verifyOutput: async (output: Uint8Array, runs: NewRun[], highlights: HighlightPatch[] = []) => {
        try { await verify(input, output, proofs, runs, highlights); }
        catch (error) { throw error instanceof LocalizedError ? error : unsafe(error); }
      },
    };
  } catch (error) { throw unsafe(error); }
};
