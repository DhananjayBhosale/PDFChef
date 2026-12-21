import { PDFDocument, StandardFonts, rgb, type PDFPage } from 'pdf-lib';
import { LocalizedError } from './i18n/errors.ts';
import { createLineTextFont, type LineTextFont } from './pdfLineText.ts';
import type { Sheet, SheetCell, Workbook } from './spreadsheet.ts';

/**
 * A workbook as PDF pages: every visible sheet, its columns fitted to the page width (landscape when
 * that shows it larger), rows running on to as many pages as they need. Text stays text: English in
 * Helvetica, Hindi and Marathi in the bundled Devanagari face, other scripts drawn by the device's
 * fonts (pdfLineText.ts).
 */

const A4 = { width: 595.28, height: 841.89 };
const MARGIN = 28;
const TITLE_HEIGHT = 18;
const MAX_PAGES = 1500;
const GRID = rgb(0.82, 0.83, 0.85);
const INK = rgb(0.07, 0.08, 0.1);

interface Placed { sheet: Sheet; landscape: boolean; scale: number; widths: number[]; pages: Array<[number, number]> }

const columnWidth = (sheet: Sheet, column: number) => sheet.columnWidths[column] ?? sheet.defaultColumnWidth;
const rowHeight = (sheet: Sheet, row: number) => sheet.rowHeights[row] ?? sheet.defaultRowHeight;

const placeSheet = (sheet: Sheet, titled: boolean): Placed => {
  const widths = Array.from({ length: sheet.columnCount }, (_, column) => columnWidth(sheet, column));
  const total = Math.max(1, widths.reduce((sum, width) => sum + width, 0));
  const portrait = (A4.width - MARGIN * 2) / total;
  const landscape = (A4.height - MARGIN * 2) / total;
  // Portrait while the columns fit at 85% or more; otherwise whichever shows them larger.
  const useLandscape = portrait < 0.85 && landscape > portrait;
  const scale = Math.min(1, useLandscape ? landscape : portrait);
  const pageHeight = (useLandscape ? A4.width : A4.height) - MARGIN * 2 - (titled ? TITLE_HEIGHT : 0);
  const pages: Array<[number, number]> = [];
  let start = 0;
  let used = 0;
  for (let row = 0; row < sheet.rowCount; row += 1) {
    const height = rowHeight(sheet, row) * scale;
    if (used + height > pageHeight && row > start) {
      pages.push([start, row]);
      start = row;
      used = 0;
    }
    used += height;
  }
  if (sheet.rowCount > start) pages.push([start, sheet.rowCount]);
  return { sheet, landscape: useLandscape, scale, widths, pages };
};

type Style = 'regular' | 'bold' | 'italic' | 'boldItalic';
const styleOf = (cell: SheetCell): Style => cell.bold && cell.italic ? 'boldItalic' : cell.bold ? 'bold' : cell.italic ? 'italic' : 'regular';
const STANDARD: Record<Style, StandardFonts> = {
  regular: StandardFonts.Helvetica, bold: StandardFonts.HelveticaBold, italic: StandardFonts.HelveticaOblique, boldItalic: StandardFonts.HelveticaBoldOblique,
};

const linesOf = (cell: SheetCell) => cell.text.split(/\r\n|\r|\n/);

/** As much of `text` as fits in `width`, cut at a character. */
const fitted = (font: LineTextFont, text: string, size: number, width: number) => {
  if (font.measure(text, size) <= width) return text;
  const characters = [...text];
  let low = 0;
  let high = characters.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (font.measure(characters.slice(0, middle).join(''), size) <= width) low = middle; else high = middle - 1;
  }
  return characters.slice(0, low).join('');
};

const wrapped = (font: LineTextFont, text: string, size: number, width: number) => {
  const out: string[] = [];
  for (const paragraph of text.split(/\r\n|\r|\n/)) {
    let current = '';
    for (const word of paragraph.split(/(\s+)/)) {
      if (current.trim() && font.measure(current + word, size) > width) {
        out.push(current.trimEnd());
        current = word.trimStart();
      } else current += word;
    }
    out.push(current);
  }
  return out;
};

export const workbookToPdf = async (
  workbook: Workbook,
  onProgress?: (current: number, total: number) => void,
): Promise<Uint8Array> => {
  const sheets = workbook.sheets.filter((sheet) => sheet.rowCount > 0 && sheet.columnCount > 0);
  const titled = sheets.length > 1;
  const pdf = await PDFDocument.create();
  const texts: Record<Style, Set<string>> = { regular: new Set(), bold: new Set(), italic: new Set(), boldItalic: new Set() };
  for (const sheet of sheets) {
    texts.bold.add(sheet.name);
    for (const line of sheet.cells.values()) for (const cell of line.values()) {
      if (cell.text) linesOf(cell).forEach((text) => texts[styleOf(cell)].add(text));
    }
  }
  const fonts: Partial<Record<Style, LineTextFont>> = {};
  for (const style of Object.keys(texts) as Style[]) {
    if (texts[style].size === 0) continue;
    fonts[style] = await createLineTextFont(pdf, [...texts[style]], STANDARD[style], style === 'bold' || style === 'boldItalic' ? 'MuktaBold' : 'MuktaRegular', 'excel-to-pdf.failed');
  }

  for (const sheet of sheets) {
    // A CSV's columns take the width of their longest value, within reason.
    if (sheet.autoFit) {
      for (const line of sheet.cells.values()) for (const [column, cell] of line) {
        const widest = Math.max(...linesOf(cell).map((text) => fonts[styleOf(cell)]!.measure(text, cell.size ?? 11)));
        sheet.columnWidths[column] = Math.max(sheet.columnWidths[column] ?? 36, Math.min(280, widest + 8));
      }
    }
    // Rows of wrapped text grow to show every line, as Excel sizes them, unless the file set a height.
    for (const [row, line] of sheet.cells) {
      if (sheet.rowHeights[row] !== undefined) continue;
      let height = sheet.defaultRowHeight;
      for (const [column, cell] of line) {
        if (!cell.text || !(cell.wrap || cell.text.includes('\n'))) continue;
        const size = cell.size ?? 11;
        const lines = wrapped(fonts[styleOf(cell)]!, cell.text, size, Math.max(1, columnWidth(sheet, column) - 5)).length;
        height = Math.max(height, lines * size * 1.2 + 5);
      }
      if (height !== sheet.defaultRowHeight) sheet.rowHeights[row] = Math.min(409, height);
    }
  }
  const placed = sheets.map((sheet) => placeSheet(sheet, titled));
  const totalPages = placed.reduce((sum, item) => sum + item.pages.length, 0);
  if (totalPages > MAX_PAGES) throw new LocalizedError('excel-to-pdf.tooLarge');

  let done = 0;
  for (const { sheet, landscape, scale, widths, pages } of placed) {
    const left: number[] = [];
    widths.reduce((x, width, index) => { left[index] = x; return x + width * scale; }, MARGIN);
    const coveredBy = new Map<string, { r1: number; c1: number; r2: number; c2: number }>();
    for (const merge of sheet.merges) {
      for (let row = merge.r1; row <= merge.r2; row += 1) for (let column = merge.c1; column <= merge.c2; column += 1) coveredBy.set(`${row},${column}`, merge);
    }
    for (const [firstRow, endRow] of pages) {
      const size = landscape ? [A4.height, A4.width] as const : [A4.width, A4.height] as const;
      const page: PDFPage = pdf.addPage([size[0], size[1]]);
      let top = size[1] - MARGIN;
      if (titled) {
        await fonts.bold!.draw(page, sheet.name, { x: MARGIN, y: top - 11, size: 10, color: rgb(0.35, 0.37, 0.4), rotation: 0 });
        top -= TITLE_HEIGHT;
      }
      const rowTop: number[] = [];
      let y = top;
      for (let row = firstRow; row < endRow; row += 1) { rowTop[row] = y; y -= rowHeight(sheet, row) * scale; }
      const bottomOf = (row: number) => (row + 1 < endRow ? rowTop[row + 1] : y);
      const rightOf = (column: number) => left[column] + widths[column] * scale;

      // Fills and grid first, then text above them.
      for (let row = firstRow; row < endRow; row += 1) {
        if (rowHeight(sheet, row) === 0) continue;
        for (let column = 0; column < sheet.columnCount; column += 1) {
          if (widths[column] === 0) continue;
          const merge = coveredBy.get(`${row},${column}`);
          if (merge && (merge.r1 !== row && row !== firstRow || merge.c1 !== column)) continue;
          const lastRow = merge ? Math.min(merge.r2, endRow - 1) : row;
          const lastColumn = merge ? Math.min(merge.c2, sheet.columnCount - 1) : column;
          const x = left[column];
          const width = rightOf(lastColumn) - x;
          const height = rowTop[row] - bottomOf(lastRow);
          const cell = sheet.cells.get(merge ? merge.r1 : row)?.get(column);
          page.drawRectangle({
            x, y: rowTop[row] - height, width, height, borderColor: GRID, borderWidth: Math.max(0.25, 0.5 * scale),
            ...(cell?.fill ? { color: rgb(cell.fill[0] / 255, cell.fill[1] / 255, cell.fill[2] / 255) } : {}),
          });
        }
      }

      for (let row = firstRow; row < endRow; row += 1) {
        const line = sheet.cells.get(row);
        if (!line || rowHeight(sheet, row) === 0) continue;
        for (const [column, cell] of line) {
          if (!cell.text || column >= sheet.columnCount || widths[column] === 0) continue;
          const merge = coveredBy.get(`${row},${column}`);
          if (merge && (merge.r1 !== row || merge.c1 !== column)) continue;
          const font = fonts[styleOf(cell)]!;
          const fontSize = (cell.size ?? 11) * scale;
          const padding = 2.5 * scale;
          const lastRow = merge ? Math.min(merge.r2, endRow - 1) : row;
          let lastColumn = merge ? Math.min(merge.c2, sheet.columnCount - 1) : column;
          const align = cell.align ?? (cell.kind === 'number' ? 'right' : cell.kind ? 'center' : 'left');
          const multiline = cell.wrap || cell.text.includes('\n');
          // Left-aligned text runs on into empty cells to its right, as Excel prints it.
          if (!merge && !multiline && align === 'left') {
            while (lastColumn + 1 < sheet.columnCount && !line.get(lastColumn + 1)?.text && !coveredBy.has(`${row},${lastColumn + 1}`)
              && font.measure(cell.text, fontSize) > rightOf(lastColumn) - left[column] - padding * 2) lastColumn += 1;
          }
          const x0 = left[column] + padding;
          const available = Math.max(1, rightOf(lastColumn) - left[column] - padding * 2);
          const color = cell.color ? rgb(cell.color[0] / 255, cell.color[1] / 255, cell.color[2] / 255) : INK;
          const lines = multiline ? wrapped(font, cell.text, fontSize, available) : [cell.text];
          const lineHeight = fontSize * 1.2;
          const cellBottom = bottomOf(lastRow);
          const cellTop = rowTop[row];
          let baseline = multiline ? cellTop - padding - fontSize * 0.9 : cellBottom + padding + fontSize * 0.22;
          for (const text of lines) {
            if (baseline < cellBottom) break;
            let shown = fitted(font, text, fontSize, available);
            if (cell.kind === 'number' && shown !== text) shown = '#'.repeat(Math.max(1, Math.floor(available / Math.max(1, font.measure('#', fontSize)))));
            if (shown) {
              const width = font.measure(shown, fontSize);
              const x = align === 'right' ? x0 + available - width : align === 'center' ? x0 + (available - width) / 2 : x0;
              await font.draw(page, shown, { x, y: baseline, size: fontSize, color, rotation: 0 });
            }
            baseline -= lineHeight;
          }
        }
      }
      done += 1;
      onProgress?.(done, totalPages);
    }
  }
  Object.values(fonts).forEach((font) => font?.finish());
  return pdf.save();
};
