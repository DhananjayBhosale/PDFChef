import type { EditorElement } from './pdfDocument';
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';

import { substituteForStandardFont } from './pdfFontResolution.ts';

const margin = 3;
export interface FlowDestination { pageIndex: number; left: number; top: number }
export interface LinkedFlow extends FlowDestination {
  firstLine: number;
  offsetY: number;
  width: number;
  height: number;
}

interface Piece { lineIndex: number; x: number; y: number; width: number; fontSize: number; text: string }

// Keep a single ordered set of laid-out words. A link changes the position of whole
// overflow rows only. Neither the preview nor the writer wraps a second copy.
export function linkedFlow(pieces: Piece[], firstLine: number, target: FlowDestination, text: string): LinkedFlow | null {
  const overflow = pieces.filter(piece => piece.lineIndex >= firstLine);
  if (!overflow.some(p => p.text.trim()) || !pieces.some(p => p.lineIndex < firstLine && p.text.trim())) return null;
  const words = (s: string) => s.normalize('NFKC').trim().replace(/\s+/gu, ' ');
  const drawn = pieces.map((p, i) => (i && pieces[i - 1].lineIndex !== p.lineIndex ? ' ' : '') + p.text).join('');
  if (words(substituteForStandardFont(text).text) !== words(drawn)) return null;
  let width = 0, top = Infinity, bottom = -Infinity;
  for (const p of overflow) {
    if (p.x < 0 || p.width < 0 || p.fontSize <= 0) return null;
    width = Math.max(width, p.x + p.width);
    top = Math.min(top, p.y - p.fontSize);
    bottom = Math.max(bottom, p.y + p.fontSize * 0.4);
  }
  if (![width, top, bottom, target.left, target.top].every(Number.isFinite) || width <= 0) return null;
  return { ...target, width, height: bottom - top, firstLine, offsetY: -top };
}

export const flowOverlaps = (a: LinkedFlow, b: { left: number; top: number; width: number; height: number }) =>
  a.left < b.left + b.width + margin && a.top < b.top + b.height + margin &&
  a.left + a.width + margin > b.left && a.top + a.height + margin > b.top;

// The input PDF is immutable. Reuse a successful check while typing in a
// box that only shrinks. Never cache additions, edits or the final save check.
const checked = new WeakMap<PDFDocumentProxy, Map<number, LinkedFlow>>();
export async function previewFlowBox(doc: PDFDocumentProxy, box: LinkedFlow) {
  let pages = checked.get(doc);
  if (!pages) { pages = new Map(); checked.set(doc, pages); }
  const prior = pages.get(box.pageIndex);
  if (prior && box.left === prior.left && box.top === prior.top &&
      box.width <= prior.width && box.height <= prior.height) return true;
  if (!await emptyFlowBox(doc, box)) return false;
  pages.set(box.pageIndex, box);
  return true;
}

export function additionOverlaps(box: LinkedFlow, e: EditorElement, pageWidth: number, pageHeight: number) {
  if (box.pageIndex !== e.pageIndex) return false;
  const w = Math.max(2, (e.width || 0.24) * pageWidth), h = Math.max(2, (e.height || 0.2) * pageHeight);
  const angle = e.type === 'line' || e.type === 'arrow' ? 0 : (e.rotation || 0) * Math.PI / 180;
  const c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle));
  const pad = e.type === 'arrow' ? 24 : Math.max(1, (e.strokeWidth || 2) / 2);
  const width = c * w + s * h + 2 * pad, height = s * w + c * h + 2 * pad;
  return flowOverlaps(box, { left: e.x * pageWidth + (w - width) / 2, top: e.y * pageHeight + (h - height) / 2, width, height });
}

// Recheck the original document at save, even if placement passed. The box can
// grow with later typing. Include invisible text and annotations as well as ink.
export async function emptyFlowBox(doc: PDFDocumentProxy, box: LinkedFlow): Promise<boolean> {
  const page = await doc.getPage(box.pageIndex + 1);
  const view = page.getViewport({ scale: 1 });
  if (view.rotation || page.userUnit !== 1 || box.left < margin || box.top < margin ||
      box.left + box.width + margin > view.width || box.top + box.height + margin > view.height) return false;
  const overlaps = (rect: number[]) => {
    const [x, y] = view.convertToViewportPoint(rect[0], rect[1]);
    const [x2, y2] = view.convertToViewportPoint(rect[2], rect[3]);
    return flowOverlaps(box, { left: Math.min(x, x2), top: Math.min(y, y2), width: Math.abs(x2 - x), height: Math.abs(y2 - y) });
  };
  if ((await page.getAnnotations()).some(a => !a.rect || overlaps(a.rect))) return false;
  for (const item of (await page.getTextContent()).items) {
    if (!('str' in item) || !item.str.trim()) continue;
    const [a, b, c, d, x, y] = item.transform;
    // Project all four corners, including the descent of a turned margin note.
    const length = Math.hypot(a, b);
    if (!length || !Number.isFinite(length) || item.dir === 'ttb') return false;
    const dx = a * item.width / length, dy = b * item.width / length;
    const xs = [x, x + dx].flatMap(u => [u - c * 0.4, u + c]);
    const ys = [y, y + dy].flatMap(v => [v - d * 0.4, v + d]);
    if (overlaps([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)])) return false;
  }
  const canvas = document.createElement('canvas');
  const w = Math.ceil((box.width + 2 * margin) * 2), h = Math.ceil((box.height + 2 * margin) * 2);
  if (w * h > 4e6 || w > 8192 || h > 8192) return false;
  canvas.width = w;
  canvas.height = h;
  try {
    await page.render({ canvas, viewport: page.getViewport({ scale: 2 }),
      transform: [1, 0, 0, 1, (margin - box.left) * 2, (margin - box.top) * 2] }).promise;
    return canvas.getContext('2d')!.getImageData(0, 0, w, h).data.every(v => v === 255);
  } finally { canvas.width = canvas.height = 0; }
}
