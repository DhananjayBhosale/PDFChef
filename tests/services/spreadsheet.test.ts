import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import { formatNumber, parseCsv, readSpreadsheet } from '../../services/spreadsheet.ts';

// Reviews, Aug–Dec 2026: "add excel option", "Excel ka bhi option", "add excel and ms word opening
// files". These pin how a workbook is read before it is drawn.

const cell = (sheet: Awaited<ReturnType<typeof readSpreadsheet>>['sheets'][number], row: number, column: number) => sheet.cells.get(row)?.get(column);

const xlsx = async () => {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('xl/workbook.xml', `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>
    <sheet name="Budget" sheetId="1" r:id="rId1"/><sheet name="Secret" sheetId="2" state="hidden" r:id="rId2"/></sheets></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
    <Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="worksheet" Target="worksheets/sheet2.xml"/></Relationships>`);
  zip.file('xl/sharedStrings.xml', '<sst><si><t>Item</t></si><si><r><t>मराठी </t></r><r><rPr><b/></rPr><t>खर्च</t></r></si><si><t xml:space="preserve">Rent &amp; bills</t></si></sst>');
  zip.file('xl/styles.xml', `<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;₹&quot;#,##0.00"/></numFmts>
    <fonts count="2"><font><sz val="11"/></font><font><b/><sz val="14"/><color rgb="FFFF0000"/></font></fonts>
    <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor theme="4"/></patternFill></fill></fills>
    <cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0"/><xf numFmtId="164" fontId="0" fillId="0" applyNumberFormat="1"/>
    <xf numFmtId="14" fontId="0" fillId="0"/><xf numFmtId="0" fontId="1" fillId="2"><alignment horizontal="center"/></xf><xf numFmtId="10" fontId="0" fillId="0"/></cellXfs></styleSheet>`);
  zip.file('xl/worksheets/sheet1.xml', `<worksheet><sheetFormatPr defaultRowHeight="15"/><cols><col min="1" max="1" width="30" customWidth="1"/><col min="3" max="3" hidden="1" width="9"/></cols>
    <sheetData>
      <row r="1"><c r="A1" s="3" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>Amount</t></is></c></row>
      <row r="2" ht="24" customHeight="1"><c r="A2" t="s"><v>1</v></c><c r="B2" s="1"><v>1234567.5</v></c></row>
      <row r="3"><c r="A3" t="s"><v>2</v></c><c r="B3" s="2"><v>46376</v></c><c r="D3" s="4"><v>0.075</v></c></row>
      <row r="4"><c r="A4" t="b"><v>1</v></c><c r="B4" t="str"><f>A1</f><v>Item</v></c><c r="E4"><v>0.1</v></c></row>
    </sheetData><mergeCells count="1"><mergeCell ref="A5:B5"/></mergeCells></worksheet>`);
  zip.file('xl/worksheets/sheet2.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>hidden</t></is></c></row></sheetData></worksheet>');
  return new File([await zip.generateAsync({ type: 'uint8array' })], 'budget.xlsx');
};

test('an .xlsx keeps its values as Excel shows them, its styles, widths and visible sheets only', async () => {
  const workbook = await readSpreadsheet(await xlsx());
  assert.deepEqual(workbook.sheets.map((sheet) => sheet.name), ['Budget']);
  const [sheet] = workbook.sheets;
  assert.equal(cell(sheet, 0, 0)?.text, 'Item');
  assert.equal(cell(sheet, 0, 0)?.bold, true);
  assert.deepEqual(cell(sheet, 0, 0)?.color, [255, 0, 0]);
  assert.deepEqual(cell(sheet, 0, 0)?.fill, [68, 114, 196]);
  assert.equal(cell(sheet, 0, 0)?.align, 'center');
  assert.equal(cell(sheet, 0, 1)?.text, 'Amount');
  assert.equal(cell(sheet, 1, 0)?.text, 'मराठी खर्च', 'rich text runs are joined');
  assert.equal(cell(sheet, 1, 1)?.text, '₹1,234,567.50');
  assert.equal(cell(sheet, 2, 0)?.text, 'Rent & bills');
  assert.equal(cell(sheet, 2, 1)?.text, '20-12-2026');
  assert.equal(cell(sheet, 2, 3)?.text, '7.50%');
  assert.equal(cell(sheet, 3, 0)?.text, 'TRUE');
  assert.equal(cell(sheet, 3, 1)?.text, 'Item', 'a formula shows its cached result');
  assert.equal(cell(sheet, 3, 4)?.text, '0.1');
  assert.equal(sheet.rowHeights[1], 24);
  assert.equal(sheet.columnWidths[0], Math.trunc(30 * 7 + 5) * 0.75);
  assert.equal(sheet.columnWidths[2], 0, 'a hidden column takes no width');
  assert.equal(sheet.rowCount, 4);
  assert.equal(sheet.columnCount, 5);
  assert.deepEqual(sheet.merges, [{ r1: 4, c1: 0, r2: 4, c2: 1 }]);
});

test('number formats: thousands, decimals, percent, dates, times and negatives', () => {
  assert.equal(formatNumber(1234.5, '#,##0.00'), '1,234.50');
  assert.equal(formatNumber(-1234.5, '#,##0.00'), '-1,234.50');
  assert.equal(formatNumber(0.256, '0%'), '26%');
  assert.equal(formatNumber(45000, 'd-mmm-yy'), '15-Mar-23');
  assert.equal(formatNumber(45000.75, 'h:mm AM/PM'), '6:00 PM');
  assert.equal(formatNumber(3.14159, 'General'), '3.14159');
  assert.equal(formatNumber(1500, '[$₹-4009] #,##0'), '₹ 1,500');
});

// Audit, 25 Dec 2026, findings 5 and 20. Expected texts are what Excel shows.
test('elapsed time counts past a day, an hour or a minute', () => {
  assert.equal(formatNumber(1.5, '[h]:mm:ss'), '36:00:00');
  assert.equal(formatNumber(1.5, '[h]:mm'), '36:00');
  assert.equal(formatNumber(1.5, '[$-409][h]:mm:ss;@'), '36:00:00');
  assert.equal(formatNumber(0.5 / 24, '[h]:mm'), '0:30');
  assert.equal(formatNumber(2 / 24, '[hh]:mm'), '02:00');
  assert.equal(formatNumber(90.5 / 1440, '[mm]:ss'), '90:30');
  assert.equal(formatNumber(90.5 / 1440, '[m]:ss'), '90:30');
  assert.equal(formatNumber(1 / 24, '[ss]'), '3600');
  assert.equal(formatNumber(1.5, '[h]'), '36');
  assert.equal(formatNumber(0, '[h]:mm:ss'), '0:00:00');
  assert.equal(formatNumber(59.6 / 86400, '[h]:mm:ss'), '0:01:00', 'the last second is rounded, not cut');
  assert.equal(formatNumber(1.5, '[h]:mm', true), '36:00', 'the 1904 date system does not add its days');
  assert.equal(formatNumber(-1.5, '[h]:mm', true), '-36:00');
  assert.equal(formatNumber(1.5, '[Red][h]:mm'), '36:00');
});

test('numbers round half away from zero on their 15 digits, as Excel does', () => {
  assert.equal(formatNumber(10.075, '#,##0.00'), '10.08');
  assert.equal(formatNumber(-10.075, '#,##0.00'), '-10.08');
  assert.equal(formatNumber(1.005, '0.00'), '1.01');
  assert.equal(formatNumber(1234.565, '#,##0.00'), '1,234.57');
  assert.equal(formatNumber(1.005, '0%'), '101%');
  assert.equal(formatNumber(0.10075, '0.00%'), '10.08%');
  assert.equal(formatNumber(1.1 * 1.1, '0.0000'), '1.2100');
  assert.equal(formatNumber(2.5, '0'), '3');
  assert.equal(formatNumber(999.995, '#,##0.00'), '1,000.00');
  assert.equal(formatNumber(1e-7, '0.00'), '0.00');
  assert.equal(formatNumber(12345678, '#,##0,'), '12,346');
});

test('fractions: whole part, nearest fraction, fixed denominators', () => {
  assert.equal(formatNumber(2.5, '# ?/?'), '2 1/2');
  // Microsoft's own table ("Display numbers as fractions") for 123.456.
  assert.equal(formatNumber(123.456, '# ?/?'), '123 1/2');
  assert.equal(formatNumber(123.456, '# ??/??'), '123 26/57');
  assert.equal(formatNumber(123.456, '# ???/???'), '123  57/125');
  assert.equal(formatNumber(123.456, '#\\ ?/2'), '123 1/2');
  assert.equal(formatNumber(123.456, '# ?/4'), '123 2/4');
  assert.equal(formatNumber(123.456, '# ?/8'), '123 4/8');
  assert.equal(formatNumber(123.456, '# ??/16'), '123  7/16');
  assert.equal(formatNumber(123.456, '# ?/10'), '123 5/10');
  assert.equal(formatNumber(123.456, '# ??/100'), '123 46/100');
  assert.equal(formatNumber(-2.5, '# ?/?'), '-2 1/2');
  assert.equal(formatNumber(0.5, '# ?/?'), '1/2');
  assert.equal(formatNumber(3, '# ?/?'), '3');
  assert.equal(formatNumber(0, '# ?/?'), '0');
  assert.equal(formatNumber(0.99, '# ?/?'), '1');
  assert.equal(formatNumber(2.999, '# ?/8'), '3');
  assert.equal(formatNumber(2.5, '?/?'), '5/2');
  assert.equal(formatNumber(1234.25, '#,##0 ?/?'), '1,234 1/4');
  assert.equal(formatNumber(2.5, '# ?/?" in"'), '2 1/2 in');
});

test('the first 60 days of 1900, with Excel\'s own 29 February', () => {
  assert.equal(formatNumber(1, 'dd-mm-yyyy'), '01-01-1900');
  assert.equal(formatNumber(31, 'd-mmm-yy'), '31-Jan-00');
  assert.equal(formatNumber(32, 'dd-mm-yyyy'), '01-02-1900');
  assert.equal(formatNumber(59, 'dd-mm-yyyy'), '28-02-1900');
  assert.equal(formatNumber(60, 'dd-mm-yyyy'), '29-02-1900');
  assert.equal(formatNumber(61, 'dd-mm-yyyy'), '01-03-1900');
  assert.equal(formatNumber(0.5, 'dd-mm-yyyy h:mm'), '00-01-1900 12:00');
  assert.equal(formatNumber(1, 'dddd'), 'Sunday');
  assert.equal(formatNumber(60, 'ddd'), 'Wed');
  assert.equal(formatNumber(61, 'ddd'), 'Thu');
  assert.equal(formatNumber(0, 'dd-mm-yyyy', true), '01-01-1904');
  assert.equal(formatNumber(59, 'dd-mm-yyyy', true), '29-02-1904');
});

test('formats that were right stay as they were', () => {
  const cases: Array<[number, string, string]> = [
    [46376.75, 'dd-mm-yyyy h:mm', '20-12-2026 18:00'], [46376, 'mmm-yy', 'Dec-26'], [46376, 'd-mmm', '20-Dec'],
    [46376, 'dddd, d mmmm yyyy', 'Sunday, 20 December 2026'], [0.75, 'h:mm:ss AM/PM', '6:00:00 PM'], [0.0625, 'mm:ss', '30:00'],
    [0.5, 'h:mm', '12:00'], [1234.5, '#,##0 ;(#,##0)', '1,235'], [-1234.5, '#,##0.00;[Red](#,##0.00)', '(1,234.50)'],
    [12345, '0.00E+00', '1.23E+04'], [0.075, '0.00%', '7.50%'], [1500, '"₹"#,##0.00', '₹1,500.00'], [5, '0" kg"', '5 kg'],
    [1234567.891, 'General', '1234567.891'], [0.1, 'General', '0.1'],
  ];
  for (const [value, code, text] of cases) assert.equal(formatNumber(value, code), text, `${value} as ${code}`);
});

test('zeros, hidden numbers, optional digits and text between digits', () => {
  const accounting = '_-* #,##0.00_-;-* #,##0.00_-;_-* "-"??_-;_-@_-';
  const cases: Array<[number, string, string]> = [
    [0, accounting, '-'], [1234.5, accounting, '1,234.50'], [-1234.5, accounting, '-1,234.50'],
    [0, '#,##0;-#,##0;"-"', '-'], [0, '0;-0;;@', ''], [5, ';;;', ''], [-5, '0;"minus "0', 'minus 5'], [0, '0;0;"n/a"', 'n/a'],
    [0.5, '#.##', '.5'], [5, '0.0#', '5.0'], [5.25, '0.0#', '5.25'], [0, '#,###', ''], [1234567, '#,###', '1,234,567'],
    [7, '000', '007'], [411014 / 10, '00000', '41101'], [7, '0,000', '0,007'], [0.5, '.00', '.50'],
    [123456789, '000-00-0000', '123-45-6789'], [5551234, '[<=9999999]###-####;(###) ###-####', '555-1234'],
    [2065551234, '[<=9999999]###-####;(###) ###-####', '(206) 555-1234'],
    [150, '[Red][>100]0;[Blue]0.0', '150'], [50, '[Red][>100]0;[Blue]0.0', '50.0'],
    [5, 'General" kg"', '5 kg'], [-2.5, 'General', '-2.5'], [1500000, '0.0,,"M"', '1.5M'],
  ];
  for (const [value, code, text] of cases) assert.equal(formatNumber(value, code), text, `${value} as ${code}`);
});

test('parts of a second and powers in steps of three', () => {
  const cases: Array<[number, string, string]> = [
    [83.46 / 86400, 'mm:ss.0', '01:23.5'], [83.456 / 86400, 'mm:ss.000', '01:23.456'], [83.46 / 86400, 'mmss.0', '0123.5'],
    [59.97 / 86400, 'mm:ss.0', '01:00.0'], [90061.25 / 86400, '[h]:mm:ss.00', '25:01:01.25'], [0.6 / 86400, 'h:mm:ss', '0:00:01'],
    [10 / 24, 'h:mm:ss', '10:00:00'], [46376.5, 'dd.mm.yyyy', '20.12.2026'],
    [12345, '##0.0E+0', '12.3E+3'], [123456, '##0.0E+0', '123.5E+3'], [999960, '##0.0E+0', '1.0E+6'], [0.00012, '##0.0E+0', '120.0E-6'],
    [0, '##0.0E+0', '0.0E+0'], [0.00012, '0.00E+00', '1.20E-04'], [12345, '0.0E-0', '1.2E4'], [-12345, '0.00E+00', '-1.23E+04'],
  ];
  for (const [value, code, text] of cases) assert.equal(formatNumber(value, code), text, `${value} as ${code}`);
});

test('CSV: quotes, embedded commas and new lines, and semicolon files', () => {
  assert.deepEqual(parseCsv('a,"b, c","say ""hi"""\n1,2,3\r\n'), [['a', 'b, c', 'say "hi"'], ['1', '2', '3']]);
  assert.deepEqual(parseCsv('name;city\n"Line\nbreak";Pune'), [['name', 'city'], ['Line\nbreak', 'Pune']]);
});

/* A minimal BIFF8 workbook in a compound file, as Excel 97–2003 saves .xls. */
const record = (type: number, data: number[]) => [type & 0xff, type >> 8, data.length & 0xff, data.length >> 8, ...data];
const u16 = (value: number) => [value & 0xff, (value >> 8) & 0xff];
const u32 = (value: number) => [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff];
const f64 = (value: number) => { const view = new DataView(new ArrayBuffer(8)); view.setFloat64(0, value, true); return [...new Uint8Array(view.buffer)]; };
const latin = (text: string) => [...text].map((character) => character.charCodeAt(0));
const utf16 = (text: string) => [...text].flatMap((character) => u16(character.charCodeAt(0)));

const xlsBytes = () => {
  const longText = 'Quarterly सारांश';
  // The SST holds two strings; the second is split by a CONTINUE record, which starts with its own flags byte.
  const sstHead = [...u32(2), ...u32(2), ...u16(4), 0, ...latin('Name'), ...u16(longText.length), 1, ...utf16(longText.slice(0, 5))];
  const sstRest = [1, ...utf16(longText.slice(5))];
  const sheetName = 'Data';
  const globals = (sheetOffset: number) => [
    ...record(0x0809, [...u16(0x0600), ...u16(0x0005), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    ...record(0x0031, [...u16(200), ...u16(0), ...u16(0x7fff), ...u16(700), 0, 0, 0, 0, 1, 0x41]),
    ...record(0x00e0, [...u16(0), ...u16(0), ...u16(0), 0, 0, ...new Array(12).fill(0)]),
    ...record(0x00e0, [...u16(0), ...u16(14), ...u16(0), 0, 0, ...new Array(12).fill(0)]),
    ...record(0x0085, [...u32(sheetOffset), 0, 0, sheetName.length, 0, ...latin(sheetName)]),
    ...record(0x00fc, sstHead),
    ...record(0x003c, sstRest),
    ...record(0x000a, []),
  ];
  const sheet = [
    ...record(0x0809, [...u16(0x0600), ...u16(0x0010), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    ...record(0x007d, [...u16(0), ...u16(0), ...u16(20 * 256), ...u16(15), ...u16(0), 0, 0]),
    ...record(0x00fd, [...u16(0), ...u16(0), ...u16(0), ...u32(0)]),
    ...record(0x00fd, [...u16(0), ...u16(1), ...u16(0), ...u32(1)]),
    ...record(0x0203, [...u16(1), ...u16(0), ...u16(0), ...f64(2.5)]),
    ...record(0x027e, [...u16(1), ...u16(1), ...u16(0), ...u32((42 << 2) | 2)]),
    ...record(0x0203, [...u16(2), ...u16(0), ...u16(1), ...f64(46376)]),
    ...record(0x00e5, [...u16(1), ...u16(3), ...u16(3), ...u16(0), ...u16(1)]),
    ...record(0x000a, []),
  ];
  const workbook = [...globals(globals(0).length), ...sheet];
  while (workbook.length < 4096) workbook.push(0);
  // Compound file: header, one FAT sector, one directory sector, then the stream.
  const sector = 512;
  const streamSectors = Math.ceil(workbook.length / sector);
  const fat = new Array(sector / 4).fill(0xffffffff);
  fat[0] = 0xfffffffd; // the FAT itself
  fat[1] = 0xfffffffe; // directory
  for (let index = 0; index < streamSectors; index += 1) fat[2 + index] = index === streamSectors - 1 ? 0xfffffffe : 3 + index;
  const header = new Array(512).fill(0);
  [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].forEach((byte, index) => { header[index] = byte; });
  header.splice(24, 2, ...u16(0x3e)); header.splice(26, 2, ...u16(3)); header.splice(28, 2, ...u16(0xfffe));
  header.splice(30, 2, ...u16(9)); header.splice(32, 2, ...u16(6));
  header.splice(44, 4, ...u32(1)); header.splice(48, 4, ...u32(1)); header.splice(56, 4, ...u32(4096));
  header.splice(60, 4, ...u32(0xfffffffe)); header.splice(68, 4, ...u32(0xfffffffe));
  for (let index = 0; index < 109; index += 1) header.splice(76 + index * 4, 4, ...u32(index === 0 ? 0 : 0xffffffff));
  const entry = (name: string, type: number, start: number, size: number) => {
    const bytes = new Array(128).fill(0);
    utf16(name).forEach((byte, index) => { bytes[index] = byte; });
    bytes.splice(64, 2, ...u16((name.length + 1) * 2));
    bytes[66] = type;
    bytes.splice(68, 12, ...u32(0xffffffff), ...u32(0xffffffff), ...u32(type === 5 ? 1 : 0xffffffff));
    bytes.splice(116, 4, ...u32(start)); bytes.splice(120, 4, ...u32(size));
    return bytes;
  };
  const directory = [...entry('Root Entry', 5, 0xfffffffe, 0), ...entry('Workbook', 2, 2, workbook.length), ...new Array(256).fill(0)];
  const fatBytes = fat.flatMap(u32);
  const padded = [...workbook, ...new Array(streamSectors * sector - workbook.length).fill(0)];
  return new Uint8Array([...header, ...fatBytes, ...directory, ...padded]);
};

test('an .xls (BIFF8) is read: shared strings across CONTINUE, numbers, RK, dates, widths and merges', async () => {
  const workbook = await readSpreadsheet(new File([xlsBytes()], 'old.xls'));
  assert.deepEqual(workbook.sheets.map((sheet) => sheet.name), ['Data']);
  const [sheet] = workbook.sheets;
  assert.equal(cell(sheet, 0, 0)?.text, 'Name');
  assert.equal(cell(sheet, 0, 1)?.text, 'Quarterly सारांश');
  assert.equal(cell(sheet, 1, 0)?.text, '2.5');
  assert.equal(cell(sheet, 1, 1)?.text, '42');
  assert.equal(cell(sheet, 2, 0)?.text, '20-12-2026');
  assert.equal(sheet.columnWidths[0], Math.trunc(20 * 7 + 5) * 0.75);
  assert.deepEqual(sheet.merges, [{ r1: 3, r2: 3, c1: 0, c2: 1 }]);
});

test('a file that is not a spreadsheet, or an empty one, is refused with its own message', async () => {
  await assert.rejects(readSpreadsheet(new File([new Uint8Array([1, 2, 3])], 'x.xlsx')), (error: any) => error.translationKey === 'excel-to-pdf.unreadable');
  await assert.rejects(readSpreadsheet(new File([''], 'empty.csv')), (error: any) => error.translationKey === 'excel-to-pdf.empty');
});
