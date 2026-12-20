/**
 * Rebuild a PDF's font program as a plain TrueType font.
 *
 * A font embedded in a PDF is often unusable for new text as it stands: Type 1 and bare CFF
 * programs that pdf-lib cannot write, TrueType subsets the browser's font sanitiser rejects, and
 * subsets that keep a letter in their character map with its outline removed, so a typed "z"
 * saves as nothing. All of them can still be read for outlines, from the program PDF.js already
 * repaired to draw the page. Writing those outlines into a fresh glyf font gives one program the
 * browser draws, pdf-lib embeds and fontkit measures, and maps only the letters that have ink, so
 * a missing letter is missing honestly and can be filled from a lookalike.
 */

export type RebuildPathCommand = { command: string; args: number[] };
export type RebuildGlyph = { id: number; advanceWidth: number; path: { commands: RebuildPathCommand[] } };

export interface RebuildSource {
  unitsPerEm: number;
  characterSet: number[];
  glyphForCodePoint: (codePoint: number) => RebuildGlyph;
  ascent?: number;
  descent?: number;
  lineGap?: number;
  italicAngle?: number;
  /** fontkit's parsed tables, read for vertical metrics so line boxes do not move. */
  hhea?: { ascent?: number; descent?: number; lineGap?: number };
  'OS/2'?: {
    typoAscender?: number; typoDescender?: number; typoLineGap?: number;
    winAscent?: number; winDescent?: number; fsSelection?: { useTypoMetrics?: boolean };
  };
}

export interface RebuildFill {
  source: RebuildSource;
  /** Only these code points are taken from the fill, and only where the original has no ink. */
  codePoints: Iterable<number>;
}

export interface RebuildOptions {
  /** PostScript name written into the font; pdf-lib uses it as the saved font's name. */
  name: string;
  bold: boolean;
  italic: boolean;
  fill?: RebuildFill | null;
  /**
   * The PDF's own advance of each character, in thousandths of an em (see
   * PdfFontDescriptor.advances). Used in place of the program's when most of them disagree.
   */
  advances?: Map<number, number>;
  /** Only valid for the PDF.js face that supplied these drawing codes. */
  ligatureStarts?: Map<number, { single: number; joined: number[] }>;
}

export interface RebuiltFont {
  bytes: Uint8Array;
  /** Every code point the rebuilt font draws, from the original or the fill. */
  codePoints: Set<number>;
  /** The code points drawn from the fill. */
  filled: Set<number>;
}

type Point = { x: number; y: number; on: boolean };

/** Code points that legitimately have no outline. */
export const isBlankCodePoint = (codePoint: number) =>
  codePoint === 0x20 || codePoint === 0xa0 || codePoint === 0x09
  || (codePoint >= 0x2000 && codePoint <= 0x200d) || codePoint === 0x202f || codePoint === 0x205f
  || codePoint === 0x2060 || codePoint === 0x3000 || codePoint === 0xfeff || codePoint === 0x00ad;

/** PDF.js moves glyphs to the Private Use Area to draw them; those codes are not text. */
const isPrivateUse = (codePoint: number) =>
  (codePoint >= 0xe000 && codePoint <= 0xf8ff) || codePoint >= 0xf0000;

export const isTextCodePoint = (codePoint: number) =>
  codePoint >= 0x20 && !(codePoint >= 0x7f && codePoint <= 0x9f) && !isPrivateUse(codePoint)
  && !(codePoint >= 0xd800 && codePoint <= 0xdfff) && codePoint !== 0xfffd;

/** A glyph the font can really draw: a real glyph with an outline, or a blank one with width. */
export const glyphHasInk = (glyph: RebuildGlyph | null | undefined, codePoint: number) => {
  if (!glyph || glyph.id === 0) return false;
  if (isBlankCodePoint(codePoint)) return true;
  try {
    return glyph.path.commands.length > 0;
  } catch {
    return false;
  }
};

const MAX_CODE_POINTS = 6000;

/** Split a cubic Bézier into quadratics within `tolerance` font units. */
const cubicToQuadratics = (
  x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, x3: number, y3: number,
  tolerance: number, depth: number, out: Point[],
) => {
  // Distance between the cubic and its best single-quadratic approximation, bounded above.
  const error = Math.hypot(x3 - 3 * x2 + 3 * x1 - x0, y3 - 3 * y2 + 3 * y1 - y0) * Math.sqrt(3) / 36;
  if (error <= tolerance || depth >= 5) {
    out.push({ x: (3 * (x1 + x2) - x0 - x3) / 4, y: (3 * (y1 + y2) - y0 - y3) / 4, on: false });
    out.push({ x: x3, y: y3, on: true });
    return;
  }
  const ax = (x0 + x1) / 2, ay = (y0 + y1) / 2;
  const bx = (x1 + x2) / 2, by = (y1 + y2) / 2;
  const cx = (x2 + x3) / 2, cy = (y2 + y3) / 2;
  const dx = (ax + bx) / 2, dy = (ay + by) / 2;
  const ex = (bx + cx) / 2, ey = (by + cy) / 2;
  const mx = (dx + ex) / 2, my = (dy + ey) / 2;
  cubicToQuadratics(x0, y0, ax, ay, dx, dy, mx, my, tolerance, depth + 1, out);
  cubicToQuadratics(mx, my, ex, ey, cx, cy, x3, y3, tolerance, depth + 1, out);
};

/** fontkit path commands, in source font units, to TrueType contours in target units. */
export const pathToContours = (commands: RebuildPathCommand[], scale: number): Point[][] => {
  const contours: Point[][] = [];
  let current: Point[] | null = null;
  let x = 0, y = 0, startX = 0, startY = 0;
  const close = () => {
    if (current) {
      const first = current[0];
      const last = current[current.length - 1];
      if (current.length > 1 && last.on && first.on
        && Math.round(last.x) === Math.round(first.x) && Math.round(last.y) === Math.round(first.y)) current.pop();
      if (current.length >= 3 || (current.length === 2 && current.some((point) => !point.on))) contours.push(current);
    }
    current = null;
  };
  const ensure = () => {
    if (!current) current = [{ x: x * scale, y: y * scale, on: true }];
    return current;
  };
  for (const { command, args } of commands) {
    if (command === 'moveTo') {
      close();
      [x, y] = args;
      startX = x;
      startY = y;
      current = [{ x: x * scale, y: y * scale, on: true }];
    } else if (command === 'lineTo') {
      ensure().push({ x: args[0] * scale, y: args[1] * scale, on: true });
      [x, y] = args;
    } else if (command === 'quadraticCurveTo') {
      const contour = ensure();
      contour.push({ x: args[0] * scale, y: args[1] * scale, on: false });
      contour.push({ x: args[2] * scale, y: args[3] * scale, on: true });
      x = args[2];
      y = args[3];
    } else if (command === 'bezierCurveTo') {
      const contour = ensure();
      const pieces: Point[] = [];
      cubicToQuadratics(x, y, args[0], args[1], args[2], args[3], args[4], args[5], 0.35 / Math.max(scale, 1e-6), 0, pieces);
      for (const point of pieces) contour.push({ x: point.x * scale, y: point.y * scale, on: point.on });
      x = args[4];
      y = args[5];
    } else if (command === 'closePath') {
      close();
      x = startX;
      y = startY;
    }
  }
  close();
  return contours;
};

class ByteWriter {
  private data: number[] = [];
  get length() { return this.data.length; }
  u8(value: number) { this.data.push(value & 0xff); return this; }
  u16(value: number) { this.data.push((value >> 8) & 0xff, value & 0xff); return this; }
  i16(value: number) { return this.u16(value < 0 ? value + 0x10000 : value); }
  u32(value: number) {
    this.data.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
    return this;
  }
  i32(value: number) { return this.u32(value >>> 0); }
  tag(value: string) { for (let index = 0; index < 4; index += 1) this.u8(value.charCodeAt(index) || 0x20); return this; }
  bytes(values: ArrayLike<number>) { for (let index = 0; index < values.length; index += 1) this.data.push(values[index]); return this; }
  pad(multiple: number) { while (this.data.length % multiple) this.data.push(0); return this; }
  done() { return Uint8Array.from(this.data); }
}

const clamp16 = (value: number) => Math.max(-32768, Math.min(32767, Math.round(value)));

interface EncodedGlyph {
  bytes: Uint8Array;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
  points: number;
  contours: number;
  empty: boolean;
}

const encodeGlyph = (contours: Point[][]): EncodedGlyph => {
  const rounded = contours.map((contour) => contour.map((point) => ({
    x: clamp16(point.x), y: clamp16(point.y), on: point.on,
  })));
  const points = rounded.flat();
  if (!points.length) return { bytes: new Uint8Array(0), xMin: 0, yMin: 0, xMax: 0, yMax: 0, points: 0, contours: 0, empty: true };
  let xMin = Infinity, yMin = Infinity, xMax = -Infinity, yMax = -Infinity;
  for (const point of points) {
    xMin = Math.min(xMin, point.x); yMin = Math.min(yMin, point.y);
    xMax = Math.max(xMax, point.x); yMax = Math.max(yMax, point.y);
  }
  const writer = new ByteWriter();
  writer.i16(rounded.length).i16(xMin).i16(yMin).i16(xMax).i16(yMax);
  let end = -1;
  for (const contour of rounded) {
    end += contour.length;
    writer.u16(end);
  }
  writer.u16(0); // no instructions
  // Flags carry only the on-curve bit, so every coordinate is a full 16-bit delta.
  for (const point of points) writer.u8(point.on ? 1 : 0);
  let previous = 0;
  for (const point of points) { writer.i16(clamp16(point.x - previous)); previous = point.x; }
  previous = 0;
  for (const point of points) { writer.i16(clamp16(point.y - previous)); previous = point.y; }
  writer.pad(4);
  return { bytes: writer.done(), xMin, yMin, xMax, yMax, points: points.length, contours: rounded.length, empty: false };
};

const checksum = (bytes: Uint8Array) => {
  let sum = 0;
  for (let index = 0; index < bytes.length; index += 4) {
    sum = (sum + ((bytes[index] << 24) | ((bytes[index + 1] ?? 0) << 16)
      | ((bytes[index + 2] ?? 0) << 8) | (bytes[index + 3] ?? 0))) >>> 0;
  }
  return sum;
};

/** PostScript names allow printable ASCII without delimiters or spaces, at most 63 characters. */
export const postscriptName = (name: string) =>
  (name.replace(/^[A-Z]{6}\+/, '').replace(/[^\x21-\x7e]|[[\](){}<>/%]/g, '').slice(0, 63)) || 'PDFChefFont';

const nameTable = (name: string, bold: boolean, italic: boolean) => {
  const family = name.replace(/-(?:Regular|Roman|Book|Normal|Bold|Italic|Oblique|BoldItalic|BoldOblique)$/i, '') || name;
  const subfamily = bold && italic ? 'Bold Italic' : bold ? 'Bold' : italic ? 'Italic' : 'Regular';
  const records: Array<[number, string]> = [
    [1, family], [2, subfamily], [3, `${name};PDF Chef`], [4, `${family} ${subfamily}`], [5, 'Version 1.0'], [6, name],
  ];
  const encoded = records.map(([id, value]) => {
    const bytes: number[] = [];
    for (const character of value) {
      const code = character.charCodeAt(0);
      bytes.push((code >> 8) & 0xff, code & 0xff);
    }
    return { id, bytes };
  });
  const writer = new ByteWriter();
  writer.u16(0).u16(encoded.length).u16(6 + encoded.length * 12);
  let offset = 0;
  for (const record of encoded) {
    writer.u16(3).u16(1).u16(0x409).u16(record.id).u16(record.bytes.length).u16(offset);
    offset += record.bytes.length;
  }
  for (const record of encoded) writer.bytes(record.bytes);
  return writer.done();
};

const cmapTable = (mapping: Array<[number, number]>) => {
  // Format 4 for the Basic Multilingual Plane, one segment per run of consecutive codes and glyphs.
  const bmp = mapping.filter(([codePoint]) => codePoint <= 0xfffe);
  const segments: Array<{ start: number; end: number; delta: number }> = [];
  for (const [codePoint, glyph] of bmp) {
    const last = segments[segments.length - 1];
    if (last && codePoint === last.end + 1 && glyph - codePoint === last.delta) last.end = codePoint;
    else segments.push({ start: codePoint, end: codePoint, delta: glyph - codePoint });
  }
  segments.push({ start: 0xffff, end: 0xffff, delta: 1 });
  const segCount = segments.length;
  const searchRange = 2 * 2 ** Math.floor(Math.log2(segCount));
  const format4 = new ByteWriter();
  format4.u16(4).u16(16 + segCount * 8).u16(0).u16(segCount * 2).u16(searchRange)
    .u16(Math.log2(searchRange / 2)).u16(segCount * 2 - searchRange);
  for (const segment of segments) format4.u16(segment.end);
  format4.u16(0);
  for (const segment of segments) format4.u16(segment.start);
  for (const segment of segments) format4.u16(segment.delta & 0xffff);
  for (let index = 0; index < segCount; index += 1) format4.u16(0);

  // Format 12 for everything, including code points beyond the BMP.
  const groups: Array<{ start: number; end: number; glyph: number }> = [];
  for (const [codePoint, glyph] of mapping) {
    const last = groups[groups.length - 1];
    if (last && codePoint === last.end + 1 && glyph === last.glyph + (codePoint - last.start)) last.end = codePoint;
    else groups.push({ start: codePoint, end: codePoint, glyph });
  }
  const format12 = new ByteWriter();
  format12.u16(12).u16(0).u32(16 + groups.length * 12).u32(0).u32(groups.length);
  for (const group of groups) format12.u32(group.start).u32(group.end).u32(group.glyph);

  const first = format4.done();
  const second = format12.done();
  const writer = new ByteWriter();
  writer.u16(0).u16(2);
  writer.u16(3).u16(1).u32(4 + 16);
  writer.u16(3).u16(10).u32(4 + 16 + first.length);
  writer.bytes(first).bytes(second);
  return writer.done();
};

/** The top of a letter's ink in source units, or null when the font has no ink for it. */
export const inkTop = (source: RebuildSource, codePoint: number) => {
  if (!source.characterSet.includes(codePoint)) return null;
  const glyph = source.glyphForCodePoint(codePoint);
  if (!glyphHasInk(glyph, codePoint)) return null;
  const contours = pathToContours(glyph.path.commands, 1);
  const ys = contours.flat().filter((point) => point.on).map((point) => point.y);
  return ys.length ? Math.max(...ys) : null;
};

/**
 * Scale for fill glyphs: the em ratio, then x-height (or cap height) so a filled letter stands as
 * tall as the original's letters. Clamped, because a stylised font can measure oddly.
 */
/** Lowercase letters with flat tops, then rounder ones, then capitals: the first both fonts have sets the scale. */
const HEIGHT_LETTERS = [...'xzvwunmrsaeocH'].map((letter) => letter.codePointAt(0)!);

/** The x-height in source units, read from whichever height letter the font has ink for. */
/**
 * fontkit's metric getters read their table directly (`italicAngle` is `this.post.italicAngle`), so
 * a program without that table throws instead of returning undefined. XeTeX and Microsoft Print to
 * PDF subsets often have no `post` table, and that throw used to fail the whole save.
 */
const metric = <T>(read: () => T): T | undefined => {
  try { return read(); } catch { return undefined; }
};

export const xHeightOf = (source: RebuildSource) => {
  for (const codePoint of HEIGHT_LETTERS.slice(0, -1)) {
    const top = inkTop(source, codePoint);
    if (top && top > 0) return top;
  }
  return null;
};

/**
 * Whether a font has serifs, read from its outlines. Straight capitals give it away: the outer
 * contour of a sans-serif H has 12 corners or fewer, a serif one 24 or more (likewise T, E, L and
 * l). Measured on the bundled fonts; null when the font has none of these letters.
 */
const SERIF_TELLS: Array<[number, number, number]> = [
  [0x48, 14, 24], [0x54, 10, 16], [0x45, 14, 22], [0x4c, 8, 12], [0x6c, 5, 8],
];

export const hasSerifs = (source: RebuildSource): boolean | null => {
  for (const [codePoint, sans, serif] of SERIF_TELLS) {
    if (!source.characterSet.includes(codePoint)) continue;
    const glyph = source.glyphForCodePoint(codePoint);
    if (!glyphHasInk(glyph, codePoint)) continue;
    const corners = Math.max(...pathToContours(glyph.path.commands, 1)
      .map((contour) => contour.filter((point) => point.on).length));
    if (corners <= sans) return false;
    if (corners >= serif) return true;
  }
  return null;
};

const fillScale = (source: RebuildSource, fill: RebuildSource) => {
  const em = source.unitsPerEm / fill.unitsPerEm;
  for (const codePoint of HEIGHT_LETTERS) {
    const own = inkTop(source, codePoint);
    const other = inkTop(fill, codePoint);
    if (own && other) return em * Math.max(0.75, Math.min(1.33, own / (other * em)));
  }
  return em;
};

// A regular-width fill is visibly too wide in a condensed face. Only narrow
// it when several shared letters corroborate the name at the fitted height.
const condensedRatio = (source: RebuildSource, fill: RebuildSource, scale: number, options: RebuildOptions) => {
  if (!/condensed|narrow/i.test(options.name)) return 1;
  const ratios: number[] = [];
  for (const code of source.characterSet) {
    if (!((code >= 65 && code <= 90) || (code >= 97 && code <= 122))) continue;
    const own = metric(() => source.glyphForCodePoint(code));
    const other = metric(() => fill.glyphForCodePoint(code));
    if (!own || !other || !glyphHasInk(own, code) || !glyphHasInk(other, code)) continue;
    const width = options.advances?.get(code);
    const advance = width ? width * source.unitsPerEm / 1000 : own.advanceWidth;
    if (advance > 0 && other.advanceWidth > 0) ratios.push(advance / (scale * other.advanceWidth));
  }
  if (ratios.length < 5) return 1;
  ratios.sort((a, b) => a - b);
  const median = ratios[Math.floor(ratios.length / 2)];
  return median >= 0.55 && median < 0.95 && ratios.filter(r => Math.abs(r - median) <= 0.08).length >= ratios.length * 0.6
    ? median : 1;
};

/** How many text characters `source` can really draw, counting no further than the rebuild limit. */
export const countInkedCodePoints = (source: RebuildSource) => {
  let count = 0;
  for (const codePoint of source.characterSet) {
    if (!isTextCodePoint(codePoint)) continue;
    try {
      if (glyphHasInk(source.glyphForCodePoint(codePoint), codePoint)) count += 1;
    } catch {
      // A glyph that cannot be decoded is not one the font can draw.
    }
    if (count > MAX_CODE_POINTS) break;
  }
  return count;
};

/** A TrueType contour as straight segments, each quadratic cut into eight. */
const flattenContour = (contour: Point[]) => {
  const count = contour.length;
  let start = contour.findIndex((point) => point.on);
  const points: Array<{ x: number; y: number }> = [];
  const onAt = (index: number) => {
    const point = contour[(index + count) % count];
    if (point.on) return point;
    const previous = contour[(index - 1 + count) % count];
    return { x: (previous.x + point.x) / 2, y: (previous.y + point.y) / 2, on: true };
  };
  if (start < 0) start = 0;
  let from = onAt(start);
  points.push(from);
  for (let step = 1; step <= count; step += 1) {
    const point = contour[(start + step) % count];
    if (point.on) {
      points.push(point);
      from = point;
      continue;
    }
    const next = contour[(start + step + 1) % count];
    const to = next.on ? next : { x: (point.x + next.x) / 2, y: (point.y + next.y) / 2 };
    for (let piece = 1; piece <= 8; piece += 1) {
      const t = piece / 8;
      points.push({
        x: (1 - t) * (1 - t) * from.x + 2 * (1 - t) * t * point.x + t * t * to.x,
        y: (1 - t) * (1 - t) * from.y + 2 * (1 - t) * t * point.y + t * t * to.y,
      });
    }
    from = { ...to, on: true };
    if (next.on) step += 1;
  }
  return points;
};

/** Widths of the inked spans a horizontal line at `y` cuts through a glyph (nonzero winding). */
const inkSpans = (contours: Point[][], y: number) => {
  const hits: Array<{ x: number; direction: number }> = [];
  for (const contour of contours) {
    const points = flattenContour(contour);
    for (let index = 0; index < points.length; index += 1) {
      const a = points[index];
      const b = points[(index + 1) % points.length];
      const direction = a.y <= y && b.y > y ? 1 : b.y <= y && a.y > y ? -1 : 0;
      if (!direction) continue;
      hits.push({ x: a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y), direction });
    }
  }
  hits.sort((first, second) => first.x - second.x);
  const spans: number[] = [];
  let winding = 0;
  let opened = 0;
  for (const hit of hits) {
    const before = winding;
    winding += hit.direction;
    if (before === 0 && winding !== 0) opened = hit.x;
    else if (before !== 0 && winding === 0) spans.push(hit.x - opened);
  }
  return spans;
};

/** Letters with a plain upright stem, and the share of their height where a cut meets only stems. */
const STEM_PROBES: Array<[string, number]> = [
  ['I', 0.5], ['l', 0.5], ['L', 0.5], ['T', 0.5], ['E', 0.27], ['H', 0.27], ['F', 0.27],
  ['n', 0.3], ['h', 0.3], ['i', 0.3], ['d', 0.3], ['b', 0.3], ['m', 0.3], ['u', 0.6], ['P', 0.27],
];
const CAP_LETTERS = [...'HIETLFKD'].map((letter) => letter.codePointAt(0)!);
const ASCENDER_LETTERS = [...'lhdbk'].map((letter) => letter.codePointAt(0)!);

// An amount or a date can be the entire subset. Slice the upright of 1 or the
// two sides of a round counter. Ignore a slash or dot inside a zero and avoid
// diagonal digits. Use each digit's height because no capitals may be present.
const DIGIT_PROBES: Array<[string, number]> = [['1', 0.5], ['0', 0.5], ['6', 0.25], ['9', 0.75], ['8', 0.25]];

const digitStemRatio = (source: RebuildSource): number | null => {
  const ratios: number[] = [];
  for (const [digit, share] of DIGIT_PROBES) {
    const code = digit.charCodeAt(0);
    if (!source.characterSet.includes(code)) continue;
    const glyph = metric(() => source.glyphForCodePoint(code));
    if (!glyph || !glyphHasInk(glyph, code)) continue;
    const contours = pathToContours(glyph.path.commands, 1);
    const ys = contours.flat().map(point => point.y);
    const bottom = Math.min(...ys);
    const height = Math.max(...ys) - bottom;
    if (!(height > 0)) continue;
    const spans = inkSpans(contours, bottom + height * share);
    if (spans.length !== (digit === '1' ? 1 : 2) && !(digit === '0' && spans.length === 3)) continue;
    ratios.push((spans[0] + spans[spans.length - 1]) / (2 * height));
  }
  return ratios.length ? ratios.sort((a, b) => a - b)[Math.floor(ratios.length / 2)] : null;
};

/**
 * How heavy a font is: the thickness of its upright stems as a share of its cap height. Names do
 * not say this reliably ("Inter-Regular" in a PDF can be an instance drawn at hairline weight), and
 * a fill letter one weight off is the first thing a reader notices in a heading. Null when the
 * font has no usable probe letters or digits.
 */
export const stemRatio = (source: RebuildSource): number | null => {
  let height: number | null = null;
  for (const codePoint of CAP_LETTERS) { height = inkTop(source, codePoint); if (height && height > 0) break; }
  if (!height) for (const codePoint of ASCENDER_LETTERS) { height = inkTop(source, codePoint); if (height && height > 0) break; }
  if (!height) { const xHeight = xHeightOf(source); height = xHeight ? xHeight * 1.38 : null; }
  if (!height || !(height > 0)) return digitStemRatio(source);
  const ratios: number[] = [];
  for (const [letter, share] of STEM_PROBES) {
    const codePoint = letter.codePointAt(0)!;
    if (!source.characterSet.includes(codePoint)) continue;
    let glyph: RebuildGlyph;
    try { glyph = source.glyphForCodePoint(codePoint); } catch { continue; }
    if (!glyphHasInk(glyph, codePoint)) continue;
    const contours = pathToContours(glyph.path.commands, 1);
    const ys = contours.flat().map((point) => point.y);
    const bottom = Math.max(0, Math.min(...ys));
    const top = Math.max(...ys);
    const spans = inkSpans(contours, bottom + (top - bottom) * share).filter((span) => span > height! * 0.003);
    if (!spans.length) continue;
    ratios.push(Math.min(...spans) / height);
    if (ratios.length >= 5) break;
  }
  if (!ratios.length) return digitStemRatio(source);
  ratios.sort((first, second) => first - second);
  return ratios[Math.floor(ratios.length / 2)];
};

/** Advances of a–z and cap height in units of x-height, for choosing a lookalike. */
export const measureShape = (source: RebuildSource) => {
  const xHeight = xHeightOf(source);
  if (!xHeight || !(xHeight > 0)) return { widths: undefined, capRatio: null };
  const widths = [...'abcdefghijklmnopqrstuvwxyz'].map((letter) => {
    const codePoint = letter.codePointAt(0)!;
    if (!source.characterSet.includes(codePoint)) return null;
    const glyph = source.glyphForCodePoint(codePoint);
    return glyphHasInk(glyph, codePoint) ? glyph.advanceWidth / xHeight : null;
  });
  const cap = inkTop(source, 0x48);
  return { widths, capRatio: cap ? cap / xHeight : null };
};

/**
 * Rebuild `source` as TrueType, keeping only glyphs with ink, and fill letters it lacks from
 * `options.fill`. Returns null when the source has nothing usable or is too large to rebuild.
 */
/**
 * The PDF's advances, in font units, when the program's own disagree with most of them: PDF.js
 * hands back a converted Type 1 program with every advance 1000, and text set in it would space
 * out by half an em a letter. A handful of disagreements is a text map naming a glyph wrongly,
 * and then the program is trusted.
 */
const pdfAdvanceOverride = (
  entries: Array<{ codePoint: number; glyph: RebuildGlyph }>, upm: number, advances?: Map<number, number>,
): (codePoint: number) => number | undefined => {
  if (!advances?.size) return () => undefined;
  let compared = 0;
  let disagree = 0;
  entries.forEach((entry) => {
    const width = advances.get(entry.codePoint);
    if (width === undefined) return;
    compared += 1;
    if (Math.abs(width * upm / 1000 - entry.glyph.advanceWidth) > upm * 0.03) disagree += 1;
  });
  if (compared < 3 || disagree * 2 <= compared) return () => undefined;
  return (codePoint) => {
    const width = advances.get(codePoint);
    return width === undefined ? undefined : width * upm / 1000;
  };
};

export const rebuildFont = (source: RebuildSource, options: RebuildOptions): RebuiltFont | null => {
  const upm = Math.round(source.unitsPerEm);
  if (!(upm >= 16 && upm <= 16384)) return null;
  const textCodePoints = source.characterSet.filter(isTextCodePoint);
  if (textCodePoints.length > MAX_CODE_POINTS) return null;

  type Entry = { codePoint: number; glyph: RebuildGlyph; from: RebuildSource; scale: number; filled: boolean };
  const entries: Entry[] = [];
  const seen = new Set<number>();
  for (const codePoint of textCodePoints) {
    let glyph: RebuildGlyph | null = null;
    try { glyph = source.glyphForCodePoint(codePoint); } catch { glyph = null; }
    if (!glyphHasInk(glyph, codePoint)) continue;
    // Replace only an exact ligature ID collision. The standalone outline
    // must also agree with the advance stated by the PDF.
    const codes = options.ligatureStarts?.get(codePoint);
    const width = options.advances?.get(codePoint);
    if (codes && width && codes.joined.some(code => metric(() => source.glyphForCodePoint(code).id) === glyph!.id)) {
      const single = metric(() => source.glyphForCodePoint(codes.single));
      if (single && glyphHasInk(single, codePoint) && Math.abs(single.advanceWidth * 1000 / upm - width) <= 2) glyph = single;
    }
    entries.push({ codePoint, glyph: glyph!, from: source, scale: 1, filled: false });
    seen.add(codePoint);
  }
  const filled = new Set<number>();
  let fillWidth = 1;
  if (options.fill) {
    const scale = fillScale(source, options.fill.source);
    fillWidth = condensedRatio(source, options.fill.source, scale, options);
    const available = new Set(options.fill.source.characterSet);
    for (const codePoint of options.fill.codePoints) {
      if (seen.has(codePoint) || !available.has(codePoint) || !isTextCodePoint(codePoint)) continue;
      let glyph: RebuildGlyph | null = null;
      try { glyph = options.fill.source.glyphForCodePoint(codePoint); } catch { glyph = null; }
      if (!glyphHasInk(glyph, codePoint)) continue;
      entries.push({ codePoint, glyph: glyph!, from: options.fill.source, scale, filled: true });
      seen.add(codePoint);
      filled.add(codePoint);
    }
  }
  if (!entries.some((entry) => !isBlankCodePoint(entry.codePoint))) return null;
  // XeTeX subsets map the space to a glyph with no advance, since TeX places words itself; a redraw
  // writes real spaces, which then ran the words together. That glyph gets the PDF's own space
  // advance when it states one, else a third of an em. A font with no space glyph at all is left
  // as it is: adding one changed the tracking fitted to TeX lines (18-more arxiv files).
  const ownSpace = entries.findIndex((entry) => entry.codePoint === 0x20);
  if (ownSpace >= 0 && !(entries[ownSpace].glyph.advanceWidth > 0)) {
    const stated = options.advances?.get(0x20);
    const advanceWidth = Math.round(stated !== undefined && stated > 0 ? stated * upm / 1000 : upm / 3);
    const space = {
      codePoint: 0x20, glyph: { id: -1, advanceWidth, path: { commands: [] } },
      from: source, scale: 1, filled: false,
    };
    entries[ownSpace] = space;
  }
  entries.sort((first, second) => first.codePoint - second.codePoint);
  const advanceOf = pdfAdvanceOverride(entries.filter((entry) => !entry.filled), upm, options.advances);

  // One new glyph per distinct source glyph, so ligature-like duplicates share outlines.
  const glyphs: Array<{ encoded: EncodedGlyph; advance: number }> = [
    { encoded: encodeGlyph([]), advance: Math.round(upm / 2) },
  ];
  const glyphIndex = new Map<string, number>();
  const mapping: Array<[number, number]> = [];
  for (const entry of entries) {
    const key = `${entry.filled ? 'f' : 's'}${entry.glyph.id}`;
    let index = glyphIndex.get(key);
    if (index === undefined) {
      const contours = isBlankCodePoint(entry.codePoint) ? [] : pathToContours(entry.glyph.path.commands, entry.scale);
      index = glyphs.length;
      const ratio = entry.filled && !isBlankCodePoint(entry.codePoint) ? fillWidth : 1;
      if (ratio !== 1) for (const contour of contours) for (const point of contour) point.x *= ratio;
      const advance = (!entry.filled && advanceOf(entry.codePoint)) || entry.glyph.advanceWidth * entry.scale * ratio;
      glyphs.push({ encoded: encodeGlyph(contours), advance: Math.max(0, Math.round(advance)) });
      glyphIndex.set(key, index);
    }
    mapping.push([entry.codePoint, index]);
  }
  if (glyphs.length > 65535) return null;

  const glyf = new ByteWriter();
  const loca = new ByteWriter();
  for (const glyph of glyphs) {
    loca.u32(glyf.length);
    glyf.bytes(glyph.encoded.bytes);
  }
  loca.u32(glyf.length);

  const inked = glyphs.filter((glyph) => !glyph.encoded.empty).map((glyph) => glyph.encoded);
  const xMin = inked.length ? Math.min(...inked.map((glyph) => glyph.xMin)) : 0;
  const yMin = inked.length ? Math.min(...inked.map((glyph) => glyph.yMin)) : 0;
  const xMax = inked.length ? Math.max(...inked.map((glyph) => glyph.xMax)) : 0;
  const yMax = inked.length ? Math.max(...inked.map((glyph) => glyph.yMax)) : 0;
  // The browser sizes an editable line from these, so they are copied from the source exactly:
  // switching the text box to the rebuilt face must not move its lines.
  let sourceHhea: RebuildSource['hhea'];
  let sourceOs2: RebuildSource['OS/2'];
  try { sourceHhea = source.hhea; sourceOs2 = source['OS/2']; } catch { sourceHhea = undefined; sourceOs2 = undefined; }
  const sourceAscent = metric(() => source.ascent);
  const sourceDescent = metric(() => source.descent);
  const ascent = clamp16(sourceHhea?.ascent ?? (sourceAscent && sourceAscent > 0 ? sourceAscent : Math.max(yMax, upm * 0.8)));
  const descent = clamp16(sourceHhea?.descent ?? (sourceDescent && sourceDescent < 0 ? sourceDescent : Math.min(yMin, -upm * 0.2)));
  const lineGap = clamp16(Math.max(0, sourceHhea?.lineGap ?? metric(() => source.lineGap) ?? 0));
  const typoAscender = clamp16(sourceOs2?.typoAscender ?? ascent);
  const typoDescender = clamp16(sourceOs2?.typoDescender ?? descent);
  const typoLineGap = clamp16(sourceOs2?.typoLineGap ?? lineGap);
  const winAscent = Math.max(0, clamp16(sourceOs2?.winAscent ?? Math.max(ascent, yMax)));
  const winDescent = Math.max(0, clamp16(sourceOs2?.winDescent ?? Math.max(-descent, -yMin)));
  const useTypoMetrics = sourceOs2 ? Boolean(sourceOs2.fsSelection?.useTypoMetrics) : true;
  const advances = glyphs.map((glyph) => glyph.advance);
  const name = postscriptName(options.name);

  const head = new ByteWriter();
  head.u16(1).u16(0).u32(0x00010000).u32(0).u32(0x5f0f3cf5).u16(0x0003).u16(upm)
    .u32(0).u32(0).u32(0).u32(0)
    .i16(xMin).i16(yMin).i16(xMax).i16(yMax)
    .u16((options.bold ? 1 : 0) | (options.italic ? 2 : 0)).u16(8).i16(2).i16(1).i16(0);

  const hhea = new ByteWriter();
  const lsbs = glyphs.map((glyph) => (glyph.encoded.empty ? 0 : glyph.encoded.xMin));
  const rsbs = glyphs.filter((glyph) => !glyph.encoded.empty).map((glyph) => glyph.advance - glyph.encoded.xMax);
  hhea.u32(0x00010000).i16(ascent).i16(descent).i16(lineGap).u16(Math.max(0, ...advances))
    .i16(lsbs.length ? Math.min(...lsbs) : 0).i16(rsbs.length ? Math.min(...rsbs) : 0)
    .i16(inked.length ? Math.max(...inked.map((glyph) => glyph.xMax)) : 0)
    .i16(1).i16(0).i16(0).i16(0).i16(0).i16(0).i16(0).i16(0).u16(glyphs.length);

  const hmtx = new ByteWriter();
  glyphs.forEach((glyph, index) => hmtx.u16(glyph.advance).i16(lsbs[index]));

  const maxp = new ByteWriter();
  maxp.u32(0x00010000).u16(glyphs.length)
    .u16(Math.max(0, ...glyphs.map((glyph) => glyph.encoded.points)))
    .u16(Math.max(0, ...glyphs.map((glyph) => glyph.encoded.contours)))
    .u16(0).u16(0).u16(2).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0);

  const xHeightGlyph = mapping.find(([codePoint]) => codePoint === 0x78);
  const capGlyph = mapping.find(([codePoint]) => codePoint === 0x48);
  const widths = advances.filter((advance) => advance > 0);
  const codePoints = mapping.map(([codePoint]) => codePoint);
  const os2 = new ByteWriter();
  os2.u16(4).i16(widths.length ? Math.round(widths.reduce((sum, value) => sum + value, 0) / widths.length) : 0)
    .u16(options.bold ? 700 : 400).u16(5).u16(0)
    .i16(Math.round(upm * 0.65)).i16(Math.round(upm * 0.6)).i16(0).i16(Math.round(upm * 0.075))
    .i16(Math.round(upm * 0.65)).i16(Math.round(upm * 0.6)).i16(0).i16(Math.round(upm * 0.35))
    .i16(Math.round(upm * 0.05)).i16(Math.round(upm * 0.26))
    .i16(0).bytes([0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    .u32(0b111).u32(0).u32(0).u32(0).tag('PDFC')
    .u16((options.italic ? 0x01 : 0) | (options.bold ? 0x20 : 0) | (!options.bold && !options.italic ? 0x40 : 0) | (useTypoMetrics ? 0x80 : 0))
    .u16(Math.min(codePoints[0] ?? 0x20, 0xffff)).u16(Math.min(codePoints[codePoints.length - 1] ?? 0x20, 0xffff))
    .i16(typoAscender).i16(typoDescender).i16(typoLineGap)
    .u16(winAscent).u16(winDescent)
    .u32(1).u32(0)
    .i16(xHeightGlyph ? glyphs[xHeightGlyph[1]].encoded.yMax : Math.round(upm * 0.5))
    .i16(capGlyph ? glyphs[capGlyph[1]].encoded.yMax : Math.round(upm * 0.7))
    .u16(0).u16(0x20).u16(0);

  const post = new ByteWriter();
  post.u32(0x00030000).i32(Math.round((metric(() => source.italicAngle) ?? 0) * 65536))
    .i16(Math.round(-upm * 0.1)).i16(Math.round(upm * 0.05)).u32(0).u32(0).u32(0).u32(0).u32(0);

  const tables: Array<[string, Uint8Array]> = ([
    ['OS/2', os2.done()], ['cmap', cmapTable(mapping)], ['glyf', glyf.done()], ['head', head.done()],
    ['hhea', hhea.done()], ['hmtx', hmtx.done()], ['loca', loca.done()], ['maxp', maxp.done()],
    ['name', nameTable(name, options.bold, options.italic)], ['post', post.done()],
  ] as Array<[string, Uint8Array]>).sort(([first], [second]) => (first < second ? -1 : first > second ? 1 : 0));

  const font = new ByteWriter();
  const entrySelector = Math.floor(Math.log2(tables.length));
  const searchRange = 16 * 2 ** entrySelector;
  font.u32(0x00010000).u16(tables.length).u16(searchRange).u16(entrySelector).u16(tables.length * 16 - searchRange);
  let offset = 12 + tables.length * 16;
  const offsets: number[] = [];
  for (const [tag, bytes] of tables) {
    font.tag(tag).u32(checksum(bytes)).u32(offset).u32(bytes.length);
    offsets.push(offset);
    offset += Math.ceil(bytes.length / 4) * 4;
  }
  for (const [, bytes] of tables) font.bytes(bytes).pad(4);
  const bytes = font.done();
  const headOffset = offsets[tables.findIndex(([tag]) => tag === 'head')];
  const adjustment = (0xb1b0afba - checksum(bytes)) >>> 0;
  new DataView(bytes.buffer).setUint32(headOffset + 8, adjustment);
  return { bytes, codePoints: new Set(codePoints), filled };
};
