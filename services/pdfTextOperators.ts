import pako from 'pako';

/** Offsets are bytes. Never decode PDF strings or inline images as UTF-8. */
export interface PdfToken { start: number; end: number; raw: string; bytes?: number[] }
export interface ContentOp { op: string; args: PdfToken[]; start: number; end: number }

const white = /[\0\t\n\f\r ]/;
const number = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const delimiter = /[\0\t\n\f\r ()<>[\]{}\/%]/;
const escapes: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12 };
const invalid = (): never => { throw new Error('Ambiguous PDF content'); };

// The compressed byte count is read from the decoder, never by searching
// image bytes for EI. Stream output in chunks so an inline image cannot
// require a full-page bitmap just to find the following instruction.
const flateEnd = (source: string, start: number) => {
  const decoder = new pako.Inflate();
  let output = 0;
  decoder.onData = chunk => {
    output += chunk.byteLength;
    if (output > 32 * 1024 * 1024) invalid();
  };
  for (let i = start; i < source.length; i += 8192) {
    const bytes = Uint8Array.from(source.slice(i, i + 8192), c => c.charCodeAt(0));
    if (!decoder.push(bytes, false)) invalid();
    const state = decoder as unknown as { ended: boolean; strm: { total_in: number } };
    if (state.ended) return start + state.strm.total_in;
  }
  return invalid();
};

// Skip length-prefixed JPEG segments, stuffed bytes and restart markers.
const jpegEnd = (source: string, start: number) => {
  const byte = (i: number) => source.charCodeAt(i);
  if (byte(start) !== 255 || byte(start + 1) !== 216) invalid();
  let scan = false;
  for (let i = start + 2; i < source.length;) {
    if (byte(i++) !== 255) { if (!scan) invalid(); continue; }
    while (byte(i) === 255) i++;
    const marker = byte(i++);
    if (marker === 217) return i;
    if (scan && (marker === 0 || (marker >= 208 && marker <= 215))) continue;
    const size = byte(i) * 256 + byte(i + 1);
    if (!(size >= 2)) invalid();
    scan = marker === 218;
    i += size;
  }
  return invalid();
};

export const contentOperators = (source: string, channelsOf?: (key: string) => number): ContentOp[] => {
  let i = 0;
  const result: ContentOp[] = [];
  let args: PdfToken[] = [];
  const skip = () => {
    while (i < source.length) {
      if (white.test(source[i])) i++;
      else if (source[i] === '%') {
        while (i < source.length && !/[\n\r]/.test(source[i])) i++;
      } else return;
    }
  };
  const token = (): PdfToken => {
    const start = i;
    const first = source[i++];
    let bytes: number[] | undefined;
    if (first === '(') {
      bytes = [];
      let depth = 1;
      while (i < source.length && depth) {
        let c = source[i++];
        if (c === '\\') {
          c = source[i++];
          if (c === '\r' || c === '\n') {
            if (c === '\r' && source[i] === '\n') i++;
            continue;
          }
          if (/[0-7]/.test(c)) {
            let octal = c;
            while (octal.length < 3 && /[0-7]/.test(source[i])) octal += source[i++];
            bytes.push(parseInt(octal, 8) & 255);
          } else bytes.push(escapes[c] ?? c.charCodeAt(0));
          continue;
        }
        if (c === '(') depth++;
        if (c === ')' && !--depth) break;
        if (c === '\r') {
          if (source[i] === '\n') i++;
          c = '\n';
        }
        bytes.push(c.charCodeAt(0));
      }
      if (depth) invalid();
    } else if (first === '<' && source[i] !== '<') {
      const end = source.indexOf('>', i);
      if (end < 0) invalid();
      const hex = source.slice(i, end).replace(/[\0\t\n\f\r ]/g, '');
      if (/[^a-fA-F0-9]/.test(hex)) invalid();
      bytes = [];
      for (let j = 0; j < hex.length; j += 2) bytes.push(parseInt(hex.slice(j, j + 2).padEnd(2, '0'), 16));
      i = end + 1;
    } else if ((first === '<' || first === '>') && first === source[i]) i++;
    else if (first === '/' || !delimiter.test(first)) {
      while (i < source.length && !delimiter.test(source[i])) i++;
    }
    return { start, end: i, raw: source.slice(start, i), bytes };
  };
  // An EI inside binary data is not a terminator. Only accept provable boundaries.
  const inline = () => {
    const dict = new Map<string, string>();
    while (i < source.length) {
      skip();
      const key = token().raw;
      if (key === 'ID') break;
      if (!key.startsWith('/')) invalid();
      skip();
      const value = token().raw;
      if (value !== '[') dict.set(key, value);
      else {
        skip();
        const first = token().raw;
        if (first === ']') invalid();
        let depth = 1;
        while (depth && i < source.length) {
          skip();
          const part = token().raw;
          if (part === '[') depth++;
          if (part === ']') depth--;
        }
        if (depth) invalid();
        dict.set(key, first);
      }
    }
    if (!white.test(source[i])) invalid();
    i += source.slice(i, i + 2) === '\r\n' ? 2 : 1;
    const get = (a: string, b: string) => dict.get('/' + a) ?? dict.get('/' + b);
    const filter = get('F', 'Filter');
    if (!filter) {
      const mask = get('IM', 'ImageMask') === 'true';
      const space = get('CS', 'ColorSpace') ?? '';
      const channels = mask ? 1 : ({ '/I': 1, '/Indexed': 1, '/G': 1, '/DeviceGray': 1, '/RGB': 3, '/DeviceRGB': 3,
        '/CMYK': 4, '/DeviceCMYK': 4 } as Record<string, number>)[space] ?? channelsOf?.(space);
      const width = Number(get('W', 'Width')), height = Number(get('H', 'Height'));
      const bits = mask ? 1 : Number(get('BPC', 'BitsPerComponent'));
      if (![width, height, channels, bits].every(n => Number.isSafeInteger(n) && n > 0)) invalid();
      i += Math.ceil(width * channels * bits / 8) * height;
    } else if (filter === '/Fl' || filter === '/FlateDecode') i = flateEnd(source, i);
    else if (filter === '/DCT' || filter === '/DCTDecode') i = jpegEnd(source, i);
    else {
      const marker = ['/A85', '/ASCII85Decode'].includes(filter) ? '~>'
        : ['/AHx', '/ASCIIHexDecode'].includes(filter) ? '>' : invalid();
      const end = source.indexOf(marker, i);
      if (end < 0) invalid();
      i = end + marker.length;
    }
    skip();
    if (token().raw !== 'EI') invalid();
  };
  const stack: string[] = [];
  while (i < source.length) {
    skip();
    if (i >= source.length) break;
    const t = token();
    const word = t.raw;
    if (word === '[' || word === '<<') stack.push(word === '[' ? ']' : '>>');
    else if (word === ']' || word === '>>') {
      if (stack.pop() !== word) invalid();
      args.push(t);
      continue;
    }
    if (stack.length || t.bytes || word.startsWith('/') || number.test(word) || ['true', 'false', 'null'].includes(word)) {
      args.push(t);
      continue;
    }
    if (word === 'BI') inline();
    result.push({ op: word, args, start: args[0]?.start ?? t.start, end: i });
    args = [];
  }
  if (args.length || stack.length) invalid();
  return result;
};

export interface ShowGlyph { code: number; advance: number; remove: boolean }

/** TJ numbers are displacements in negative thousandths of an em. Retain the original
 * kerning as well as the removed glyphs' advance, including character and word spacing. */
export const rewriteShow = ({ op, args }: ContentOp, glyphs: ShowGlyph[], stride: 1 | 2) => {
  let prefix = '';
  if (op === '"') {
    if (args.length !== 3 || !args.slice(0, 2).every(t => number.test(t.raw))) invalid();
    prefix = args[0].raw + ' Tw ' + args[1].raw + ' Tc T* ';
    args = args.slice(2);
  } else if (op === "'") prefix = 'T* ';
  else if (op !== 'Tj' && op !== 'TJ') invalid();
  if (op === 'TJ') {
    if (args[0]?.raw !== '[' || args.at(-1)?.raw !== ']') invalid();
    args = args.slice(1, -1);
  } else if (args.length !== 1 || !args[0].bytes) invalid();
  const parts: string[] = [];
  let offset = 0;
  for (const { bytes, raw } of args) {
    if (!bytes) {
      if (!number.test(raw)) invalid();
      parts.push(raw);
      continue;
    }
    if (bytes.length % stride) invalid();
    let hex = '';
    const flush = () => { if (hex) parts.push('<' + hex + '>'); hex = ''; };
    for (let i = 0; i < bytes.length; i += stride) {
      const glyph = glyphs[offset++];
      const code = stride === 1 ? bytes[i] : 256 * bytes[i] + bytes[i + 1];
      if (!glyph || code !== glyph.code || !Number.isFinite(glyph.advance) || Math.abs(glyph.advance) > 1e8) invalid();
      if (glyph.remove) {
        flush();
        parts.push((-glyph.advance).toFixed(7).replace(/\.?0+$/, '') || '0');
      } else hex += code.toString(16).padStart(stride * 2, '0');
    }
    flush();
  }
  if (offset !== glyphs.length) invalid();
  return prefix + '[' + parts.join(' ') + '] TJ';
};
