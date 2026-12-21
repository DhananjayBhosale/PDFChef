import JSZip from 'jszip';
import { LocalizedError } from './i18n/errors.ts';

/**
 * Excel and CSV files read on the device (reviews, Aug–Dec 2026: "add excel option", "Excel ka bhi
 * option", "word document, ppt and excel reader too"). .xlsx is read from its XML, .xls from the
 * binary BIFF8 workbook inside its compound file, and .csv as text. Only what a printed sheet shows
 * is kept: the values as Excel formats them, column widths, row heights, merged cells, bold and
 * italic, text and fill colours, and alignment.
 */

export type RGB = readonly [number, number, number];

export interface SheetCell {
  text: string;
  bold?: boolean;
  italic?: boolean;
  color?: RGB;
  fill?: RGB;
  align?: 'left' | 'center' | 'right';
  /** A number, date or true/false: aligned right (or centred) when no alignment is set. */
  kind?: 'number' | 'boolean' | 'error';
  wrap?: boolean;
  /** Points; 11 when the file does not say. */
  size?: number;
}

export interface SheetMerge { r1: number; c1: number; r2: number; c2: number }

export interface Sheet {
  name: string;
  /** Row-major: cells.get(row)?.get(column). Zero-based. */
  cells: Map<number, Map<number, SheetCell>>;
  /** Points. */
  columnWidths: number[];
  rowHeights: number[];
  defaultColumnWidth: number;
  defaultRowHeight: number;
  merges: SheetMerge[];
  rowCount: number;
  columnCount: number;
  /** A CSV has no column widths: each column is sized to its longest value when drawn. */
  autoFit?: boolean;
}

export interface Workbook { sheets: Sheet[] }

export const SPREADSHEET_EXTENSIONS = ['.xlsx', '.xlsm', '.xls', '.csv'] as const;
export const isSpreadsheetName = (name: string) => SPREADSHEET_EXTENSIONS.some((extension) => name.toLowerCase().endsWith(extension));

const MAX_CELLS = 400_000;
const MAX_XML_BYTES = 96 * 1024 * 1024;

const tooLarge = () => new LocalizedError('excel-to-pdf.tooLarge');
const unreadable = () => new LocalizedError('excel-to-pdf.unreadable');

/* ------------------------------------------------------------- formats --- */

const BUILTIN_FORMATS: Record<number, string> = {
  0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00',
  12: '# ?/?', 13: '# ??/??', 14: 'dd-mm-yyyy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM',
  19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'dd-mm-yyyy h:mm', 37: '#,##0 ;(#,##0)', 38: '#,##0 ;[Red](#,##0)',
  39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;[Red](#,##0.00)', 45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mmss.0', 48: '##0.0E+0', 49: '@',
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** The format code without quoted text, escapes and [colour]/[$-locale] blocks, for deciding its kind. */
const bareCode = (code: string) => code.replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/\[[^\]]*\]/g, '');

export const isDateFormat = (code: string) => /[dmyhs]/i.test(bareCode(code).replace(/E[+-]/gi, '')) && !/^[#0.,%\s]*$/.test(bareCode(code));

const pad = (value: number, length = 2) => String(value).padStart(length, '0');

/** An Excel serial day (1900 system) as a date, in UTC. */
const serialDate = (serial: number, date1904: boolean) => {
  const days = date1904 ? serial + 1462 : serial;
  // Excel counts 29 Feb 1900, which did not exist.
  const epoch = Date.UTC(1899, 11, 30);
  return new Date(epoch + Math.round(days * 86400000));
};

const formatDate = (value: number, code: string, date1904: boolean) => {
  const date = serialDate(value, date1904);
  const tokens = bareCode(code).match(/yyyy|yy|mmmmm|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s|AM\/PM|A\/P|[^ymdhsA]+|./gi) ?? [];
  const twelve = /AM\/PM|A\/P/i.test(code);
  let out = '';
  tokens.forEach((token, index) => {
    const lower = token.toLowerCase();
    // "m" after an hour or before seconds is minutes.
    const previous = tokens.slice(0, index).reverse().find((candidate) => /[a-z]/i.test(candidate))?.toLowerCase() ?? '';
    const next = tokens.slice(index + 1).find((candidate) => /[a-z]/i.test(candidate))?.toLowerCase() ?? '';
    const minutes = (lower === 'm' || lower === 'mm') && (previous.startsWith('h') || next.startsWith('s'));
    const hours = date.getUTCHours();
    switch (lower) {
      case 'yyyy': out += date.getUTCFullYear(); break;
      case 'yy': out += pad(date.getUTCFullYear() % 100); break;
      case 'mmmmm': out += MONTHS[date.getUTCMonth()][0]; break;
      case 'mmmm': out += MONTHS[date.getUTCMonth()]; break;
      case 'mmm': out += MONTHS[date.getUTCMonth()].slice(0, 3); break;
      case 'mm': out += minutes ? pad(date.getUTCMinutes()) : pad(date.getUTCMonth() + 1); break;
      case 'm': out += minutes ? date.getUTCMinutes() : date.getUTCMonth() + 1; break;
      case 'dddd': out += DAYS[date.getUTCDay()]; break;
      case 'ddd': out += DAYS[date.getUTCDay()].slice(0, 3); break;
      case 'dd': out += pad(date.getUTCDate()); break;
      case 'd': out += date.getUTCDate(); break;
      case 'hh': out += pad(twelve ? (hours % 12 || 12) : hours); break;
      case 'h': out += twelve ? (hours % 12 || 12) : hours; break;
      case 'ss': out += pad(date.getUTCSeconds()); break;
      case 's': out += date.getUTCSeconds(); break;
      case 'am/pm': out += hours < 12 ? 'AM' : 'PM'; break;
      case 'a/p': out += hours < 12 ? 'A' : 'P'; break;
      default: out += token.replace(/[\\"]/g, '');
    }
  });
  return out.trim();
};

const general = (value: number) => {
  if (Number.isInteger(value) && Math.abs(value) < 1e15) return String(value);
  const fixed = Number(value.toPrecision(10));
  const text = String(fixed);
  return /e/i.test(text) ? fixed.toExponential(4).replace(/\.?0+e/, 'E').replace('E+', 'E+') : text;
};

const groupThousands = (integer: string) => integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** A number the way its format code shows it. */
export const formatNumber = (value: number, code: string, date1904 = false): string => {
  if (!Number.isFinite(value)) return '';
  const sections = code.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  let section = sections[0] ?? 'General';
  let sign = value < 0 ? '-' : '';
  if (value < 0 && sections[1] !== undefined) { section = sections[1]; sign = ''; }
  else if (value === 0 && sections[2] !== undefined) section = sections[2];
  if (/^General$/i.test(bareCode(section).trim()) || !section.trim()) return sign ? `-${general(-value)}` : general(value);
  if (isDateFormat(section)) return formatDate(value, section, date1904);
  const bare = bareCode(section);
  const literal = (text: string) => text.replace(/\[\$([^\]-]*)[^\]]*\]/g, '$1').replace(/\[[^\]]*\]/g, '').replace(/"([^"]*)"/g, '$1').replace(/\\(.)/g, '$1').replace(/[_*]./g, '');
  const percent = bare.includes('%');
  const scientific = /E[+-]/i.test(bare);
  const numberPart = /[#0?,.]+/.exec(bare)?.[0] ?? '0';
  const decimals = (/\.([0#?]*)/.exec(numberPart)?.[1] ?? '').length;
  const thousands = /[#0?],[#0?]/.test(numberPart);
  let magnitude = Math.abs(value) * (percent ? 100 : 1);
  // Trailing commas scale by thousands ("#,##0," shows 12,345,678 as 12,346).
  const scaling = /,+(?=[^#0?]*$)/.exec(numberPart)?.[0].length ?? 0;
  magnitude /= 1000 ** scaling;
  let digits: string;
  if (scientific) digits = magnitude.toExponential(decimals).toUpperCase().replace(/E([+-])(\d)$/, 'E$10$2');
  else {
    const [integer, fraction] = magnitude.toFixed(decimals).split('.');
    digits = (thousands ? groupThousands(integer) : integer) + (fraction ? `.${fraction}` : '');
  }
  // Currency blocks become quoted text and colour blocks go, so their digits are not the number's.
  const raw = section.replace(/\[\$([^\]-]*)[^\]]*\]/g, (_, symbol: string) => `"${symbol}"`).replace(/\[[^\]]*\]/g, '');
  let index = -1;
  for (let at = 0, quoted = false; at < raw.length; at += 1) {
    if (raw[at] === '"') quoted = !quoted;
    else if (raw[at] === '\\') at += 1;
    else if (!quoted && /[#0?]/.test(raw[at])) { index = at; break; }
  }
  const end = index < 0 ? raw.length : index + (/[#0?,.%Ee+-]+/.exec(raw.slice(index))?.[0].length ?? 0);
  const before = literal(index < 0 ? raw : raw.slice(0, index));
  const after = literal(raw.slice(end)).replace('%', '');
  return `${sign}${before}${digits}${percent ? '%' : ''}${after}`.trim();
};

/* ---------------------------------------------------------------- xlsx --- */

const decodeXml = (text: string) => text
  .replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
  .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
  .replace(/&#(\d+);/g, (_, decimal) => String.fromCodePoint(Number(decimal)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

const attribute = (tag: string, name: string) => {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return match ? decodeXml(match[1]) : undefined;
};

/** Text of every <t> inside, as Excel joins rich-text runs. Phonetic runs (<rPh>) are left out. */
const textOf = (xml: string) => {
  const plain = xml.replace(/<rPh[\s\S]*?<\/rPh>/g, '');
  let out = '';
  for (const match of plain.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t\s*\/>/g)) out += decodeXml(match[1] ?? '');
  return out;
};

// Office's default theme, in the order SpreadsheetML numbers it (light 1 and dark 1 swapped).
const THEME: RGB[] = [[255, 255, 255], [0, 0, 0], [231, 230, 230], [68, 84, 106], [68, 114, 196], [237, 125, 49], [165, 165, 165], [255, 192, 0], [91, 155, 213], [112, 173, 71]];
const INDEXED: Record<number, RGB> = {
  8: [0, 0, 0], 9: [255, 255, 255], 10: [255, 0, 0], 11: [0, 255, 0], 12: [0, 0, 255], 13: [255, 255, 0], 14: [255, 0, 255], 15: [0, 255, 255],
  16: [128, 0, 0], 17: [0, 128, 0], 18: [0, 0, 128], 19: [128, 128, 0], 20: [128, 0, 128], 21: [0, 128, 128], 22: [192, 192, 192], 23: [128, 128, 128],
  64: [0, 0, 0],
};

const colourOf = (tag: string | undefined): RGB | undefined => {
  if (!tag) return undefined;
  const rgbValue = attribute(tag, 'rgb');
  const tint = Number(attribute(tag, 'tint') ?? 0);
  let base: RGB | undefined;
  if (rgbValue && /^[0-9A-Fa-f]{6,8}$/.test(rgbValue)) {
    const hex = rgbValue.slice(-6);
    base = [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
  } else if (attribute(tag, 'theme') !== undefined) base = THEME[Number(attribute(tag, 'theme'))];
  else if (attribute(tag, 'indexed') !== undefined) base = INDEXED[Number(attribute(tag, 'indexed'))];
  if (!base) return undefined;
  if (!tint) return base;
  return base.map((channel) => Math.round(tint > 0 ? channel + (255 - channel) * tint : channel * (1 + tint))) as unknown as RGB;
};

interface CellStyle { format: string; bold?: boolean; italic?: boolean; color?: RGB; fill?: RGB; align?: SheetCell['align']; wrap?: boolean; size?: number }

const readStyles = (xml: string | undefined): CellStyle[] => {
  if (!xml) return [{ format: 'General' }];
  const formats = new Map<number, string>(Object.entries(BUILTIN_FORMATS).map(([id, code]) => [Number(id), code]));
  for (const match of xml.matchAll(/<numFmt\s[^>]*>/g)) {
    const id = Number(attribute(match[0], 'numFmtId'));
    const code = attribute(match[0], 'formatCode');
    if (Number.isFinite(id) && code !== undefined) formats.set(id, code);
  }
  const fontsXml = /<fonts[^>]*>([\s\S]*?)<\/fonts>/.exec(xml)?.[1] ?? '';
  const fonts = [...fontsXml.matchAll(/<font>([\s\S]*?)<\/font>|<font\/>/g)].map((match) => {
    const body = match[1] ?? '';
    return {
      bold: /<b(\s+val="(1|true)")?\s*\/>/.test(body),
      italic: /<i(\s+val="(1|true)")?\s*\/>/.test(body),
      color: colourOf(/<color\s[^>]*>/.exec(body)?.[0]),
      size: Number(attribute(/<sz\s[^>]*>/.exec(body)?.[0] ?? '', 'val')) || undefined,
    };
  });
  const fillsXml = /<fills[^>]*>([\s\S]*?)<\/fills>/.exec(xml)?.[1] ?? '';
  const fills = [...fillsXml.matchAll(/<fill>([\s\S]*?)<\/fill>|<fill\/>/g)].map((match) => {
    const body = match[1] ?? '';
    if (!/patternType="solid"/.test(body)) return undefined;
    return colourOf(/<fgColor\s[^>]*>/.exec(body)?.[0]);
  });
  const xfsXml = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] ?? '';
  return [...xfsXml.matchAll(/<xf\s([^>]*?)(?:\/>|>([\s\S]*?)<\/xf>)/g)].map((match) => {
    const tag = `<xf ${match[1]}>`;
    const font = fonts[Number(attribute(tag, 'fontId') ?? 0)];
    const fill = fills[Number(attribute(tag, 'fillId') ?? 0)];
    const alignment = /<alignment\s[^>]*>/.exec(match[2] ?? '')?.[0];
    const horizontal = alignment ? attribute(alignment, 'horizontal') : undefined;
    return {
      format: formats.get(Number(attribute(tag, 'numFmtId') ?? 0)) ?? 'General',
      bold: font?.bold, italic: font?.italic, color: font?.color, size: font?.size, fill,
      align: horizontal === 'center' || horizontal === 'centerContinuous' ? 'center' : horizontal === 'right' ? 'right' : horizontal === 'left' ? 'left' : undefined,
      wrap: alignment ? attribute(alignment, 'wrapText') === '1' : undefined,
    };
  });
};

const columnIndex = (letters: string) => [...letters.toUpperCase()].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0) - 1;
const cellAddress = (reference: string) => {
  const match = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(reference);
  return match ? { row: Number(match[2]) - 1, column: columnIndex(match[1]) } : null;
};

/** Excel's column width in characters as points (Calibri 11: 7 px a character plus 5 px padding). */
const widthPoints = (characters: number) => Math.max(0, Math.trunc(characters * 7 + 5)) * 0.75;

const emptySheet = (name: string): Sheet => ({
  name, cells: new Map(), columnWidths: [], rowHeights: [], defaultColumnWidth: widthPoints(8.43), defaultRowHeight: 15,
  merges: [], rowCount: 0, columnCount: 0,
});

const putCell = (sheet: Sheet, row: number, column: number, cell: SheetCell, counter: { cells: number }) => {
  if (row < 0 || column < 0 || row > 1_048_575 || column > 16_383) return;
  if (++counter.cells > MAX_CELLS) throw tooLarge();
  let line = sheet.cells.get(row);
  if (!line) { line = new Map(); sheet.cells.set(row, line); }
  line.set(column, cell);
};

const finishSheet = (sheet: Sheet) => {
  let rows = 0;
  let columns = 0;
  for (const [row, line] of sheet.cells) {
    for (const [column, cell] of line) {
      if (!cell.text && !cell.fill) continue;
      rows = Math.max(rows, row + 1);
      columns = Math.max(columns, column + 1);
    }
  }
  for (const merge of sheet.merges) {
    if (sheet.cells.get(merge.r1)?.get(merge.c1)?.text) {
      rows = Math.max(rows, merge.r2 + 1);
      columns = Math.max(columns, merge.c2 + 1);
    }
  }
  sheet.rowCount = rows;
  sheet.columnCount = columns;
  return sheet;
};

const readXlsx = async (bytes: Uint8Array): Promise<Workbook> => {
  let zip: JSZip;
  try { zip = await JSZip.loadAsync(bytes); } catch { throw unreadable(); }
  let total = 0;
  const read = async (path: string) => {
    const entry = zip.file(path.replace(/^\//, ''));
    if (!entry) return undefined;
    const text = await entry.async('string');
    total += text.length;
    if (total > MAX_XML_BYTES) throw tooLarge();
    return text;
  };
  const workbookXml = await read('xl/workbook.xml');
  if (!workbookXml) throw unreadable();
  const date1904 = /<workbookPr\s[^>]*date1904="(1|true)"/.test(workbookXml);
  const relationships = (await read('xl/_rels/workbook.xml.rels')) ?? '';
  const targets = new Map<string, string>();
  for (const match of relationships.matchAll(/<Relationship\s[^>]*>/g)) {
    const id = attribute(match[0], 'Id');
    const target = attribute(match[0], 'Target');
    if (id && target) targets.set(id, target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`);
  }
  const shared: string[] = [];
  const sharedXml = await read('xl/sharedStrings.xml');
  if (sharedXml) for (const match of sharedXml.matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)) shared.push(textOf(match[1] ?? ''));
  const styles = readStyles(await read('xl/styles.xml'));
  const counter = { cells: 0 };
  const sheets: Sheet[] = [];
  for (const match of workbookXml.matchAll(/<sheet\s[^>]*>/g)) {
    const tag = match[0];
    if (attribute(tag, 'state') === 'hidden' || attribute(tag, 'state') === 'veryHidden') continue;
    const path = targets.get(attribute(tag, 'r:id') ?? '');
    const xml = path ? await read(path) : undefined;
    if (!xml) continue;
    const sheet = emptySheet(attribute(tag, 'name') ?? `Sheet${sheets.length + 1}`);
    const format = /<sheetFormatPr\s[^>]*>/.exec(xml)?.[0];
    if (format) {
      const width = Number(attribute(format, 'defaultColWidth') ?? NaN);
      const base = Number(attribute(format, 'baseColWidth') ?? NaN);
      if (Number.isFinite(width)) sheet.defaultColumnWidth = widthPoints(width);
      else if (Number.isFinite(base)) sheet.defaultColumnWidth = widthPoints(base + 0.71);
      const height = Number(attribute(format, 'defaultRowHeight') ?? NaN);
      if (Number.isFinite(height) && height > 0) sheet.defaultRowHeight = height;
    }
    for (const column of xml.matchAll(/<col\s[^>]*>/g)) {
      const min = Number(attribute(column[0], 'min')) - 1;
      const max = Math.min(Number(attribute(column[0], 'max')) - 1, min + 512);
      const hidden = attribute(column[0], 'hidden') === '1';
      const width = Number(attribute(column[0], 'width') ?? NaN);
      for (let index = min; index <= max; index += 1) {
        if (index >= 0 && index < 16384) sheet.columnWidths[index] = hidden ? 0 : Number.isFinite(width) ? widthPoints(width) : sheet.defaultColumnWidth;
      }
    }
    for (const row of xml.matchAll(/<row\s([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const rowTag = `<row ${row[1]}>`;
      const rowIndex = Number(attribute(rowTag, 'r') ?? NaN) - 1;
      if (attribute(rowTag, 'hidden') === '1' && rowIndex >= 0) sheet.rowHeights[rowIndex] = 0;
      else if (attribute(rowTag, 'customHeight') === '1' || attribute(rowTag, 'ht')) {
        const height = Number(attribute(rowTag, 'ht'));
        if (rowIndex >= 0 && Number.isFinite(height)) sheet.rowHeights[rowIndex] = height;
      }
      for (const cell of (row[2] ?? '').matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const cellTag = `<c ${cell[1]}>`;
        const address = cellAddress(attribute(cellTag, 'r') ?? '');
        if (!address) continue;
        const style = styles[Number(attribute(cellTag, 's') ?? 0)] ?? styles[0] ?? { format: 'General' };
        const body = cell[2] ?? '';
        const value = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        const type = attribute(cellTag, 't');
        let text = '';
        let kind: SheetCell['kind'];
        if (type === 's') text = shared[Number(value)] ?? '';
        else if (type === 'inlineStr') text = textOf(/<is>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? '');
        else if (type === 'str') text = decodeXml(value ?? '');
        else if (type === 'b') { text = value === '1' ? 'TRUE' : 'FALSE'; kind = 'boolean'; }
        else if (type === 'e') { text = decodeXml(value ?? ''); kind = 'error'; }
        else if (type === 'd') { text = decodeXml(value ?? '').replace('T', ' ').replace(/(\s00:00:00)?(\.\d+)?Z?$/, ''); kind = 'number'; }
        else if (value !== undefined && value !== '') {
          const number = Number(value);
          text = Number.isFinite(number) ? formatNumber(number, style.format, date1904) : decodeXml(value);
          kind = 'number';
        }
        if (!text && !style.fill) continue;
        putCell(sheet, address.row, address.column, {
          text, kind, bold: style.bold, italic: style.italic, color: style.color, fill: style.fill, align: style.align, wrap: style.wrap, size: style.size,
        }, counter);
      }
    }
    for (const merge of xml.matchAll(/<mergeCell\s[^>]*>/g)) {
      const [from, to] = (attribute(merge[0], 'ref') ?? '').split(':');
      const start = cellAddress(from ?? '');
      const end = cellAddress(to ?? from ?? '');
      if (start && end) sheet.merges.push({ r1: start.row, c1: start.column, r2: end.row, c2: end.column });
    }
    sheets.push(finishSheet(sheet));
  }
  return { sheets };
};

/* ----------------------------------------------------------------- csv --- */

export const parseCsv = (text: string): string[][] => {
  const source = text.replace(/^﻿/, '');
  const firstLine = source.slice(0, source.search(/\r?\n|$/));
  const delimiter = [',', ';', '\t', '|'].map((candidate) => [candidate, firstLine.split(candidate).length] as const)
    .sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quoted) {
      if (character === '"') {
        if (source[index + 1] === '"') { field += '"'; index += 1; } else quoted = false;
      } else field += character;
      continue;
    }
    if (character === '"' && field === '') quoted = true;
    else if (character === delimiter) { row.push(field); field = ''; }
    else if (character === '\n' || character === '\r') {
      if (character === '\r' && source[index + 1] === '\n') index += 1;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += character;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
};

const readCsv = (bytes: Uint8Array, name: string): Workbook => {
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = new TextDecoder('windows-1252').decode(bytes); }
  const sheet = { ...emptySheet(name.replace(/\.[^.]+$/, '')), autoFit: true };
  const counter = { cells: 0 };
  parseCsv(text).forEach((cells, row) => cells.forEach((value, column) => {
    if (!value) return;
    const numeric = /^\s*[-+]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?%?\s*$/.test(value);
    putCell(sheet, row, column, { text: value, kind: numeric ? 'number' : undefined }, counter);
  }));
  return { sheets: [finishSheet(sheet)] };
};

/* ----------------------------------------------------------------- xls --- */

/** A stream from an OLE compound file (the container of .xls, .doc and .ppt). */
export const readCompoundStream = (bytes: Uint8Array, wanted: string[]): Uint8Array | null => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 512 || view.getUint32(0) !== 0xd0cf11e0 || view.getUint32(4) !== 0xa1b11ae1) return null;
  const sectorSize = 1 << view.getUint16(30, true);
  const miniSize = 1 << view.getUint16(32, true);
  const firstDirectory = view.getUint32(48, true);
  const cutoff = view.getUint32(56, true);
  const firstMiniFat = view.getUint32(60, true);
  let difatSector = view.getUint32(68, true);
  const sectorOffset = (sector: number) => (sector + 1) * sectorSize;
  const fatSectors: number[] = [];
  for (let index = 0; index < 109; index += 1) {
    const sector = view.getUint32(76 + index * 4, true);
    if (sector < 0xfffffffa) fatSectors.push(sector);
  }
  for (let guard = 0; difatSector < 0xfffffffa && guard < 10000; guard += 1) {
    const base = sectorOffset(difatSector);
    if (base + sectorSize > bytes.length) break;
    for (let index = 0; index < sectorSize / 4 - 1; index += 1) {
      const sector = view.getUint32(base + index * 4, true);
      if (sector < 0xfffffffa) fatSectors.push(sector);
    }
    difatSector = view.getUint32(base + sectorSize - 4, true);
  }
  const fat: number[] = [];
  for (const sector of fatSectors) {
    const base = sectorOffset(sector);
    if (base + sectorSize > bytes.length) return null;
    for (let index = 0; index < sectorSize / 4; index += 1) fat.push(view.getUint32(base + index * 4, true));
  }
  const chain = (start: number, table: number[], limit: number) => {
    const sectors: number[] = [];
    for (let sector = start; sector < 0xfffffffa && sectors.length < limit; sector = table[sector] ?? 0xfffffffe) sectors.push(sector);
    return sectors;
  };
  const readChain = (start: number, size?: number) => {
    const sectors = chain(start, fat, Math.ceil((size ?? bytes.length) / sectorSize) + 1);
    const out = new Uint8Array(sectors.length * sectorSize);
    sectors.forEach((sector, index) => {
      const base = sectorOffset(sector);
      out.set(bytes.subarray(base, Math.min(bytes.length, base + sectorSize)), index * sectorSize);
    });
    return size === undefined ? out : out.subarray(0, size);
  };
  const directory = readChain(firstDirectory);
  const entries: Array<{ name: string; type: number; start: number; size: number }> = [];
  for (let offset = 0; offset + 128 <= directory.length; offset += 128) {
    const length = directory[offset + 64] | (directory[offset + 65] << 8);
    let name = '';
    for (let index = 0; index < Math.max(0, length - 2); index += 2) name += String.fromCharCode(directory[offset + index] | (directory[offset + index + 1] << 8));
    const entryView = new DataView(directory.buffer, directory.byteOffset + offset, 128);
    entries.push({ name, type: directory[offset + 66], start: entryView.getUint32(116, true), size: entryView.getUint32(120, true) });
  }
  const entry = entries.find((candidate) => candidate.type === 2 && wanted.includes(candidate.name));
  if (!entry) return null;
  if (entry.size >= cutoff) return readChain(entry.start, entry.size);
  const root = entries.find((candidate) => candidate.type === 5);
  if (!root) return null;
  const miniStream = readChain(root.start, root.size);
  const miniFatBytes = readChain(firstMiniFat);
  const miniFat: number[] = [];
  for (let index = 0; index + 4 <= miniFatBytes.length; index += 4) miniFat.push(new DataView(miniFatBytes.buffer, miniFatBytes.byteOffset + index, 4).getUint32(0, true));
  const sectors = chain(entry.start, miniFat, Math.ceil(entry.size / miniSize) + 1);
  const out = new Uint8Array(sectors.length * miniSize);
  sectors.forEach((sector, index) => out.set(miniStream.subarray(sector * miniSize, (sector + 1) * miniSize), index * miniSize));
  return out.subarray(0, entry.size);
};

const rkNumber = (rk: number) => {
  let value: number;
  if (rk & 2) value = rk >> 2;
  else {
    const buffer = new DataView(new ArrayBuffer(8));
    buffer.setUint32(4, 0, true);
    buffer.setUint32(0, 0, true);
    buffer.setUint32(4, rk & 0xfffffffc, true);
    value = buffer.getFloat64(0, true);
  }
  return rk & 1 ? value / 100 : value;
};

/** BIFF8 records with CONTINUE data joined, keeping where each piece started (for SST strings). */
interface Record8 { type: number; data: Uint8Array; breaks: number[] }

const biffRecords = (stream: Uint8Array): Record8[] => {
  const records: Record8[] = [];
  const view = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  let offset = 0;
  while (offset + 4 <= stream.length) {
    const type = view.getUint16(offset, true);
    const length = view.getUint16(offset + 2, true);
    const data = stream.subarray(offset + 4, Math.min(stream.length, offset + 4 + length));
    if (type === 0x003c && records.length) {
      const last = records[records.length - 1];
      const joined = new Uint8Array(last.data.length + data.length);
      joined.set(last.data); joined.set(data, last.data.length);
      last.breaks.push(last.data.length);
      last.data = joined;
    } else records.push({ type, data, breaks: [], ...{ offset } } as Record8 & { offset: number });
    offset += 4 + length;
  }
  return records;
};

/** An XLUnicodeString at `at` in a record whose CONTINUE pieces begin at `breaks`. */
const biffString = (data: Uint8Array, at: number, breaks: number[], lengthBytes: 1 | 2, ext = true) => {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let offset = at;
  const count = lengthBytes === 2 ? view.getUint16(offset, true) : data[offset];
  offset += lengthBytes;
  let flags = data[offset++];
  let runs = 0;
  let extra = 0;
  if (ext && flags & 0x08) { runs = view.getUint16(offset, true); offset += 2; }
  if (ext && flags & 0x04) { extra = view.getUint32(offset, true); offset += 4; }
  let text = '';
  for (let read = 0; read < count && offset < data.length;) {
    // A string split by a CONTINUE record starts the next piece with its own flags byte.
    if (read > 0 && breaks.includes(offset)) flags = (flags & ~1) | (data[offset++] & 1);
    if (flags & 1) { text += String.fromCharCode(view.getUint16(offset, true)); offset += 2; }
    else { text += String.fromCharCode(data[offset]); offset += 1; }
    read += 1;
  }
  return { text, next: offset + runs * 4 + extra };
};

const readXls = (bytes: Uint8Array): Workbook => {
  const stream = readCompoundStream(bytes, ['Workbook', 'Book']);
  if (!stream) throw unreadable();
  const records = biffRecords(stream) as Array<Record8 & { offset: number }>;
  const formats = new Map<number, string>(Object.entries(BUILTIN_FORMATS).map(([id, code]) => [Number(id), code]));
  const fonts: Array<{ bold: boolean; italic: boolean }> = [];
  const xfs: Array<{ font: number; format: number; align?: SheetCell['align'] }> = [];
  const shared: string[] = [];
  const boundSheets: Array<{ name: string; position: number; hidden: boolean; worksheet: boolean }> = [];
  let date1904 = false;
  for (const record of records) {
    const view = new DataView(record.data.buffer, record.data.byteOffset, record.data.byteLength);
    switch (record.type) {
      case 0x002f: throw new LocalizedError('excel-to-pdf.locked');
      case 0x0022: date1904 = view.getUint16(0, true) === 1; break;
      case 0x0031: fonts.push({ bold: view.getUint16(6, true) >= 700, italic: Boolean(view.getUint16(2, true) & 2) }); break;
      case 0x041e: formats.set(view.getUint16(0, true), biffString(record.data, 2, record.breaks, 2, false).text); break;
      case 0x00e0: {
        const alignment = record.data[6] & 7;
        xfs.push({ font: view.getUint16(0, true), format: view.getUint16(2, true), align: alignment === 1 ? 'left' : alignment === 2 ? 'center' : alignment === 3 ? 'right' : undefined });
        break;
      }
      case 0x0085: boundSheets.push({
        position: view.getUint32(0, true), hidden: (record.data[4] & 3) !== 0, worksheet: record.data[5] === 0,
        name: biffString(record.data, 6, record.breaks, 1, false).text,
      }); break;
      case 0x00fc: {
        const unique = view.getUint32(4, true);
        let at = 8;
        for (let index = 0; index < unique && at < record.data.length; index += 1) {
          const { text, next } = biffString(record.data, at, record.breaks, 2);
          shared.push(text);
          at = next;
        }
        break;
      }
      default:
    }
  }
  const counter = { cells: 0 };
  const styleOf = (index: number) => {
    const xf = xfs[index];
    const font = xf ? fonts[xf.font >= 4 ? xf.font - 1 : xf.font] : undefined;
    return { format: formats.get(xf?.format ?? 0) ?? 'General', bold: font?.bold, italic: font?.italic, align: xf?.align };
  };
  const sheets: Sheet[] = [];
  for (const bound of boundSheets) {
    if (bound.hidden || !bound.worksheet) continue;
    const start = records.findIndex((record) => record.offset === bound.position);
    if (start < 0) continue;
    const sheet = emptySheet(bound.name);
    const number = (row: number, column: number, xf: number, value: number) => {
      const style = styleOf(xf);
      putCell(sheet, row, column, { text: formatNumber(value, style.format, date1904), kind: 'number', bold: style.bold, italic: style.italic, align: style.align }, counter);
    };
    const label = (row: number, column: number, xf: number, text: string) => {
      if (!text) return;
      const style = styleOf(xf);
      putCell(sheet, row, column, { text, bold: style.bold, italic: style.italic, align: style.align }, counter);
    };
    let pendingString: { row: number; column: number; xf: number } | null = null;
    for (let index = start + 1; index < records.length; index += 1) {
      const record = records[index];
      if (record.type === 0x000a) break;
      const view = new DataView(record.data.buffer, record.data.byteOffset, record.data.byteLength);
      const row = record.data.length >= 4 ? view.getUint16(0, true) : 0;
      const column = record.data.length >= 4 ? view.getUint16(2, true) : 0;
      switch (record.type) {
        case 0x00fd: label(row, column, view.getUint16(4, true), shared[view.getUint32(6, true)] ?? ''); break;
        case 0x0204: label(row, column, view.getUint16(4, true), biffString(record.data, 6, record.breaks, 2, false).text); break;
        case 0x0203: number(row, column, view.getUint16(4, true), view.getFloat64(6, true)); break;
        case 0x027e: number(row, column, view.getUint16(4, true), rkNumber(view.getInt32(6, true))); break;
        case 0x00bd: {
          const last = view.getUint16(record.data.length - 2, true);
          for (let at = 4, current = column; current <= last && at + 6 <= record.data.length - 2; current += 1, at += 6) {
            number(row, current, view.getUint16(at, true), rkNumber(view.getInt32(at + 2, true)));
          }
          break;
        }
        case 0x0006: {
          const xf = view.getUint16(4, true);
          if (view.getUint16(12, true) === 0xffff) {
            const kind = record.data[6];
            if (kind === 0) pendingString = { row, column, xf };
            else if (kind === 1) putCell(sheet, row, column, { text: record.data[8] ? 'TRUE' : 'FALSE', kind: 'boolean' }, counter);
            else if (kind === 2) putCell(sheet, row, column, { text: '#ERROR', kind: 'error' }, counter);
          } else number(row, column, xf, view.getFloat64(6, true));
          break;
        }
        case 0x0207:
          if (pendingString) label(pendingString.row, pendingString.column, pendingString.xf, biffString(record.data, 0, record.breaks, 2, false).text);
          pendingString = null;
          break;
        case 0x0205: putCell(sheet, row, column, record.data[7] ? { text: '#ERROR', kind: 'error' } : { text: record.data[6] ? 'TRUE' : 'FALSE', kind: 'boolean' }, counter); break;
        case 0x00e5: {
          const count = view.getUint16(0, true);
          for (let at = 2, item = 0; item < count && at + 8 <= record.data.length; item += 1, at += 8) {
            sheet.merges.push({ r1: view.getUint16(at, true), r2: view.getUint16(at + 2, true), c1: view.getUint16(at + 4, true), c2: view.getUint16(at + 6, true) });
          }
          break;
        }
        case 0x007d: {
          const width = view.getUint16(4, true) / 256;
          const hidden = Boolean(view.getUint16(8, true) & 1);
          for (let current = view.getUint16(0, true); current <= Math.min(view.getUint16(2, true), 255); current += 1) {
            sheet.columnWidths[current] = hidden ? 0 : widthPoints(width);
          }
          break;
        }
        case 0x0208: {
          const height = view.getUint16(6, true);
          const hidden = Boolean(view.getUint16(12, true) & 0x20);
          sheet.rowHeights[row] = hidden ? 0 : height & 0x8000 ? sheet.defaultRowHeight : (height & 0x7fff) / 20;
          break;
        }
        default:
      }
    }
    sheets.push(finishSheet(sheet));
  }
  return { sheets };
};

/* ---------------------------------------------------------------- entry --- */

export const readSpreadsheet = async (file: File | Blob, name = (file as File).name ?? 'sheet.xlsx'): Promise<Workbook> => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const lower = name.toLowerCase();
  let workbook: Workbook;
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) workbook = await readXlsx(bytes);
  else if (bytes[0] === 0xd0 && bytes[1] === 0xcf) workbook = readXls(bytes);
  else if (lower.endsWith('.csv') || lower.endsWith('.txt')) workbook = readCsv(bytes, name);
  else throw unreadable();
  if (!workbook.sheets.some((sheet) => sheet.rowCount > 0)) throw new LocalizedError('excel-to-pdf.empty');
  return workbook;
};
