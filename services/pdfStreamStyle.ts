import { nearestInk } from './pdfRedrawInk.ts';
import { PDFNumber, PDFOperator, type PDFFont } from 'pdf-lib';
import type { DrawnGlyph } from './pdfTextBlocks';

export interface StreamFill {
  space: string;
  values: number[];
  opacity: number;
  boldStroke?: number;
  layer?: string;
  strokeStyle?: DrawnGlyph['strokeStyle'];
  operator?: 'sc' | 'scn';
}
export interface InkRun { text: string; fill: StreamFill; sample?: string }
export const initialFill: StreamFill = { space: '/DeviceGray', values: [0], opacity: 1 };
const device: Record<string, string> = { g: '/DeviceGray', rg: '/DeviceRGB', k: '/DeviceCMYK' };
const channels: Record<string, number> = { '/DeviceGray': 1, '/DeviceRGB': 3, '/DeviceCMYK': 4 };

// Only page resources remain in scope when the writer appends a new stream.
export function nextFill(fill: StreamFill, op: string, args: string[], pageSpace: boolean): StreamFill {
  if (op === 'cs') {
    const space = channels[args[0]] || (pageSpace && /^\/[A-Za-z0-9_.-]+$/.test(args[0])) ? args[0] : '';
    // Selecting a device colour space also resets its current colour.
    const values = space === '/DeviceCMYK' ? [0, 0, 0, 1] : Array(channels[space] ?? 0).fill(0);
    return { space, values, opacity: fill.opacity };
  }
  const space = device[op] ?? fill.space;
  const values = args.map(Number);
  const count = channels[space];
  if (!space || !values.length || !values.every(Number.isFinite) ||
      (count && (values.length !== count || values.some(v => v < 0 || v > 1)))) {
    return { space, values: [], opacity: fill.opacity };
  }
  return { space, values, opacity: fill.opacity, operator: op === 'scn' || op === 'sc' ? op : undefined };
}

const same = (a: StreamFill, b: StreamFill) => a.space === b.space && a.opacity === b.opacity && a.boldStroke === b.boldStroke
  && a.layer === b.layer && a.strokeStyle === b.strokeStyle && a.operator === b.operator && a.values.length === b.values.length && a.values.every((v, i) => v === b.values[i]);

export function addInk(runs: InkRun[], text: string, fill: StreamFill, sample?: string) {
  const last = runs.at(-1);
  if (last && same(last.fill, fill)) last.text += text;
  else runs.push({ text, fill, sample });
}

// PDF.js already converted CMYK, Lab and named inks for display. For
// untraced device grey/RGB the same sample can be computed directly.
function appearance({ sample, fill }: InkRun) {
  if (sample) return sample;
  if (!fill.values.length || !['/DeviceGray', '/DeviceRGB'].includes(fill.space)) return undefined;
  const rgb = fill.space === '/DeviceGray' ? Array(3).fill(fill.values[0]) : fill.values;
  return '#' + rgb.map(v => Math.round(255 * (1 - fill.opacity * (1 - v))).toString(16).padStart(2, '0')).join('');
}

export function originalFill(runs: InkRun[] | undefined, text: string, sampled?: string, usedPixels = false) {
  if (!runs?.length) return undefined;
  if (runs.every(run => same(run.fill, runs[0].fill))) return runs[0].fill;
  const phrase = text.trim();
  const matches = runs.filter(r => phrase && r.text.includes(phrase));
  const match = matches.length && matches.every(r => same(r.fill, matches[0].fill)) ? matches[0] : undefined;
  if (!sampled || (match && usedPixels)) return match?.fill;
  // On a tie keep the original plate. A shared paragraph sample cannot
  // distinguish two rows printed with the same ink at different opacities.
  const best = nearestInk(sampled, match ? [match, ...runs] : runs, appearance);
  if (match && !appearance(match)) return match.fill;
  if (match && best && same({ ...best.fill, opacity: match.fill.opacity }, match.fill)) return match.fill;
  return best?.fill ?? (match?.fill.operator ? match.fill : undefined);
}

// Equal inks can have different weights. Match the unchanged prefix and
// suffix by letter, so a bold label never spreads into the price beside it.
export function withStrokeWidths<T extends { text: string }>(lines: T[][], runs?: InkRun[]) {
  if (!runs?.some(r => r.fill.boldStroke !== undefined)) return lines;
  const source = runs.flatMap(run => [...run.text].filter(c => c.trim())
    .map(char => ({ char, stroke: run.fill.boldStroke ?? null, style: run.fill.strokeStyle })));
  const edited = [...lines.flat().map(p => p.text).join('')].filter(c => c.trim());
  let prefix = 0, suffix = 0;
  while (prefix < source.length && source[prefix].char === edited[prefix]) prefix++;
  while (suffix < Math.min(source.length, edited.length) - prefix &&
    source[source.length - 1 - suffix].char === edited[edited.length - 1 - suffix]) suffix++;
  let offset = 0;
  return lines.map(line => line.flatMap(piece => {
    const spans: (T & { sourceStroke: number | null; strokeStyle?: DrawnGlyph['strokeStyle'] })[] = [];
    for (const c of piece.text) {
      const index = offset < prefix ? offset : offset >= edited.length - suffix
        ? source.length - edited.length + offset : Math.min(prefix, source.length - 1);
      const last = spans.at(-1);
      const sourceStroke = source[index]?.stroke ?? null;
      const strokeStyle = source[index]?.style;
      if (last && (!c.trim() || (last.sourceStroke === sourceStroke && last.strokeStyle === strokeStyle))) last.text += c;
      else spans.push({ ...piece, text: c, sourceStroke, ...(strokeStyle ? { strokeStyle } : {}) });
      if (c.trim()) offset++;
    }
    return spans;
  }));
}

export function transferTag(moved: Set<number>, paragraph: number, retained: boolean) {
  if (retained || moved.has(paragraph)) return false;
  moved.add(paragraph);
  return true;
}

// A TJ adjustment sits between glyphs and is absent from the nominal
// advance. Use the actual origins of adjacent, unchanged letters instead.
// Require one-to-one encoding and a single baseline before aligning pairs.
export function spacedText(old: DrawnGlyph[], font: PDFFont,
  text: string, size: number, tracking: number) {
  if (!old.length || old.some(g => [...g.unicode].length !== 1 || g.font !== old[0].font
    || Math.abs(g.y0 - old[0].y0) > 0.01 || Math.abs(g.em - size) > 0.1)) return null;
  const chars = [...text];
  let start = 0, end = 0;
  const limit = Math.min(old.length, chars.length);
  while (start < limit && old[start].unicode === chars[start]) start++;
  while (end < limit - start && old.at(-1 - end).unicode === chars.at(-1 - end)) end++;
  if (start < 2 && end < 2) return null;
  const encoded = chars.map(c => font.encodeText(c));
  if (encoded.map(c => c.asString()).join('') !== font.encodeText(text).asString()) return null;
  const values: string[] = [];
  let changed = false;
  for (let i = 0; i < chars.length; i++) {
    values.push(encoded[i].toString());
    const j = i + 1 < start ? i : i >= chars.length - end ? i + old.length - chars.length : -1;
    if (j < 0 || j + 1 >= old.length) continue;
    const delta = old[j + 1].x0 - old[j].x0;
    const shift = font.widthOfTextAtSize(chars[i], size) + tracking - delta;
    if (delta <= 0 || Math.abs(shift) > size * 0.25) return null;
    if (Math.abs(shift) < 0.001) continue;
    values.push(PDFNumber.of(1000 * shift / size).toString());
    changed = true;
  }
  return changed ? PDFOperator.of('TJ' as never, ['[' + values.join(' ') + ']']) : null;
}
