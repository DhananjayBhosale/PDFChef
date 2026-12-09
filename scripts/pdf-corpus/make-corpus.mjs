// Builds the real-world PDF corpus that `scripts/pdf-corpus/run-tools.mjs` runs every tool against.
//
//   node scripts/pdf-corpus/make-corpus.mjs            small files into tests/fixtures/pdf-corpus/
//   node scripts/pdf-corpus/make-corpus.mjs --large    also output/corpus/large-220p.pdf (~50 MB, not committed)
//
// Every file is made here from scratch (pdf-lib, hand-written PDF objects, qpdf for encryption,
// Chromium for shaped text and scanned-looking images). The only outside material is two fonts
// already in this repository under the SIL Open Font License: Mukta (assets/fonts/pdf-edit) and
// Noto Sans Hebrew (tests/fixtures/fonts). See tests/fixtures/pdf-corpus/README.md.
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { PDFDocument, PDFName, PDFString, PDFHexString, StandardFonts, degrees, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const outDir = path.join(root, 'tests/fixtures/pdf-corpus');
const largeDir = path.join(root, 'output/corpus');
const wantLarge = process.argv.includes('--large');
const FIXED_DATE = new Date('2026-12-09T00:00:00Z');

const seeded = (seed) => {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
};

const stamp = (doc, title) => {
  doc.setTitle(title);
  doc.setProducer('PDF Chef corpus');
  doc.setCreator('scripts/pdf-corpus/make-corpus.mjs');
  doc.setCreationDate(FIXED_DATE);
  doc.setModificationDate(FIXED_DATE);
};

const LOREM = 'Private documents deserve tools that never upload them. This corpus page carries ordinary running text, '
  + 'numbered clauses and totals such as 4,218.75 so that every tool has realistic work to do. ';

const textPage = (doc, font, label, size = [595.28, 841.89]) => {
  const page = doc.addPage(size);
  page.drawText(label, { x: 48, y: size[1] - 64, size: 18, font });
  let y = size[1] - 96;
  const words = (LOREM + LOREM + LOREM).split(' ');
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(next, 11) > size[0] - 96) {
      page.drawText(line, { x: 48, y, size: 11, font, color: rgb(0.1, 0.1, 0.12) });
      y -= 15; line = word;
      if (y < 48) break;
    } else line = next;
  }
  return page;
};

// ------------------------------------------------------------------ hand-written PDF objects

/** A classic-xref PDF from object bodies (index 0 is object 1). Streams: { dict, data }. */
const rawPdf = (objects, { trailer = '' } = {}) => {
  const chunks = [Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
  let offset = chunks[0].length;
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(offset);
    let part;
    if (typeof body === 'string') part = Buffer.from(`${index + 1} 0 obj\n${body}\nendobj\n`, 'latin1');
    else {
      const data = Buffer.isBuffer(body.data) ? body.data : Buffer.from(body.data, 'latin1');
      part = Buffer.concat([
        Buffer.from(`${index + 1} 0 obj\n<< ${body.dict} /Length ${data.length} >>\nstream\n`, 'latin1'),
        data,
        Buffer.from('\nendstream\nendobj\n', 'latin1'),
      ]);
    }
    chunks.push(part);
    offset += part.length;
  });
  const xref = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`,
    ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)].join('');
  chunks.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${trailer}>>\nstartxref\n${offset}\n%%EOF\n`, 'latin1'));
  return Buffer.concat(chunks);
};

const type3Font = () => rawPdf([
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 297] /Resources << /Font << /F1 5 0 R /F2 9 0 R >> >> /Contents 4 0 R >>',
  { dict: '', data: 'BT /F2 14 Tf 30 250 Td (Type3 glyphs below: squares and triangles) Tj ET\nBT /F1 36 Tf 30 150 Td (abba ab) Tj ET' },
  '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /a 6 0 R /b 7 0 R >> '
    + '/Encoding << /Type /Encoding /Differences [97 /a /b] >> /FirstChar 97 /LastChar 98 /Widths [800 800] /Resources << >> /ToUnicode 8 0 R >>',
  { dict: '', data: '800 0 0 0 750 750 d1\n0 0 750 750 re f' },
  { dict: '', data: '800 0 0 0 750 750 d1\n0 0 m 375 750 l 750 0 l f' },
  { dict: '', data: '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Corpus-T3 def /CMapType 2 def\n'
    + '1 begincodespacerange <00> <FF> endcodespacerange\n2 beginbfchar <61> <25A0> <62> <25B2> endbfchar\nendcmap CMapName currentdict /CMap defineresource pop end end' },
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
]);

/** Chinese and Japanese text through predefined CMaps and fonts that are not embedded (common in Asian office PDFs). */
const cjkNotEmbedded = () => {
  const ucs2 = (s) => `<${[...s].map((c) => c.codePointAt(0).toString(16).padStart(4, '0')).join('').toUpperCase()}>`;
  return rawPdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 420] /Resources << /Font << /F1 5 0 R /F2 7 0 R /F3 9 0 R >> >> /Contents 4 0 R >>',
    { dict: '', data: `BT /F3 14 Tf 40 370 Td (CID fonts, not embedded) Tj ET\nBT /F1 28 Tf 40 300 Td ${ucs2('你好世界，合同第三条')} Tj ET\nBT /F2 28 Tf 40 220 Td ${ucs2('こんにちは、請求書')} Tj ET` },
    '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [6 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> '
      + '/DW 1000 /FontDescriptor << /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 93 >> >>',
    '<< /Type /Font /Subtype /Type0 /BaseFont /KozMinPr6N-Regular /Encoding /UniJIS-UCS2-H /DescendantFonts [8 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /KozMinPr6N-Regular /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 6 >> '
      + '/DW 1000 /FontDescriptor << /Type /FontDescriptor /FontName /KozMinPr6N-Regular /Flags 6 /FontBBox [-437 -340 1147 1317] /ItalicAngle 0 /Ascent 1317 /Descent -349 /CapHeight 742 /StemV 80 >> >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ]);
};

/** TrueType fonts named but not embedded, and a symbolic font, as old office exports make them. */
const missingFonts = () => {
  const widths = `[${Array.from({ length: 95 }, () => 520).join(' ')}]`;
  const descriptor = (name, flags) => `<< /Type /FontDescriptor /FontName /${name} /Flags ${flags} /FontBBox [-500 -300 1500 1000] /ItalicAngle 0 /Ascent 900 /Descent -250 /CapHeight 700 /StemV 80 >>`;
  return rawPdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R /F2 6 0 R /F3 7 0 R >> >> /Contents 4 0 R >>',
    { dict: '', data: 'BT /F1 22 Tf 48 760 Td (Calibri Bold, not embedded) Tj ET\nBT /F2 14 Tf 48 720 Td (Garamond body text, not embedded either: 1,234.50 total) Tj ET\n'
      + 'BT /F3 18 Tf 48 680 Td (\x6c\x6e\x75) Tj ET\nBT /F2 12 Tf 48 640 Td (The line above uses a symbolic Wingdings font.) Tj ET' },
    `<< /Type /Font /Subtype /TrueType /BaseFont /Calibri,Bold /FirstChar 32 /LastChar 126 /Widths ${widths} /Encoding /WinAnsiEncoding /FontDescriptor ${descriptor('Calibri,Bold', 32)} >>`,
    `<< /Type /Font /Subtype /TrueType /BaseFont /Garamond /FirstChar 32 /LastChar 126 /Widths ${widths} /Encoding /WinAnsiEncoding /FontDescriptor ${descriptor('Garamond', 34)} >>`,
    `<< /Type /Font /Subtype /TrueType /BaseFont /Wingdings-Regular /FirstChar 32 /LastChar 126 /Widths ${widths} /FontDescriptor ${descriptor('Wingdings-Regular', 4)} >>`,
  ]);
};

/** Two pages under a Pages node that carries /Rotate 90, so the pages inherit it. */
const inheritedRotation = () => rawPdf([
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /Rotate 90 /MediaBox [0 0 595 842] /Resources << /Font << /F1 6 0 R >> >> >>',
  '<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>',
  '<< /Type /Page /Parent 2 0 R /Contents 7 0 R /Rotate 0 >>',
  { dict: '', data: 'BT /F1 28 Tf 60 760 Td (Page 1 inherits Rotate 90) Tj ET 0 0 1 RG 4 w 20 20 555 802 re S' },
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  { dict: '', data: 'BT /F1 28 Tf 60 760 Td (Page 2 sets Rotate 0) Tj ET' },
]);

/** The same file with one content stream whose compressed data is garbage. */
const badStream = () => rawPdf([
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 7 0 R >> >> /Contents 4 0 R >>',
  { dict: '/Filter /FlateDecode', data: Buffer.from('x\x9c\xde\xad\xbe\xef this is not deflate data at all \x00\x01\x02', 'latin1') },
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>',
  { dict: '', data: 'BT /F1 24 Tf 60 760 Td (Page 2 is fine; page 1 has a broken stream) Tj ET' },
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
]);

// ------------------------------------------------------------------ ICC profile for PDF/A

/** A minimal ICC v2 RGB display profile (sRGB primaries, gamma 2.2), enough for an OutputIntent. */
const iccProfile = () => {
  const s15 = (v) => { const b = Buffer.alloc(4); b.writeInt32BE(Math.round(v * 65536)); return b; };
  const xyz = (x, y, z) => Buffer.concat([Buffer.from('XYZ \0\0\0\0', 'latin1'), s15(x), s15(y), s15(z)]);
  const curv = Buffer.concat([Buffer.from('curv\0\0\0\0', 'latin1'), Buffer.from([0, 0, 0, 1, 0x02, 0x33]), Buffer.alloc(2)]);
  const text = (s) => Buffer.concat([Buffer.from('text\0\0\0\0', 'latin1'), Buffer.from(`${s}\0`, 'latin1')]);
  const desc = (s) => {
    const ascii = Buffer.from(`${s}\0`, 'latin1');
    const head = Buffer.alloc(12); head.write('desc', 0, 'latin1'); head.writeUInt32BE(ascii.length, 8);
    return Buffer.concat([head, ascii, Buffer.alloc(12 + 67)]);
  };
  const tags = [
    ['desc', desc('PDF Chef corpus RGB')], ['cprt', text('Public domain')], ['wtpt', xyz(0.9642, 1, 0.8249)],
    ['rXYZ', xyz(0.4361, 0.2225, 0.0139)], ['gXYZ', xyz(0.3851, 0.7169, 0.0971)], ['bXYZ', xyz(0.1431, 0.0606, 0.7141)],
    ['rTRC', curv], ['gTRC', curv], ['bTRC', curv],
  ];
  const pad4 = (b) => (b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - (b.length % 4))]) : b);
  let offset = 128 + 4 + tags.length * 12;
  const table = Buffer.alloc(4 + tags.length * 12);
  table.writeUInt32BE(tags.length, 0);
  const bodies = [];
  tags.forEach(([sig, data], i) => {
    table.write(sig, 4 + i * 12, 'latin1');
    table.writeUInt32BE(offset, 8 + i * 12);
    table.writeUInt32BE(data.length, 12 + i * 12);
    const padded = pad4(data); bodies.push(padded); offset += padded.length;
  });
  const header = Buffer.alloc(128);
  header.writeUInt32BE(offset, 0);
  header.write('none', 4, 'latin1');
  header.writeUInt32BE(0x02100000, 8);
  header.write('mntrRGB XYZ ', 12, 'latin1');
  header.writeUInt16BE(2026, 24); header.writeUInt16BE(12, 26); header.writeUInt16BE(9, 28);
  header.write('acsp', 36, 'latin1');
  header.writeInt32BE(Math.round(0.9642 * 65536), 68); header.writeInt32BE(65536, 72); header.writeInt32BE(Math.round(0.8249 * 65536), 76);
  return Buffer.concat([header, table, ...bodies]);
};

// ------------------------------------------------------------------ qpdf (the WebAssembly build in node_modules)

let qpdfContext;
const qpdf = async (input, args) => {
  if (!qpdfContext) {
    const require = createRequire(import.meta.url);
    const file = path.join(root, 'node_modules/qpdf-run/vendor/qpdf/lib/qpdf.js');
    let ready;
    const done = new Promise((resolve) => { ready = resolve; });
    const ctx = {
      Module: { noInitialRun: true, onRuntimeInitialized: () => ready(), print: () => {}, printErr: () => {}, quit: (status, toThrow) => { throw toThrow ?? status; } },
      require, process, __dirname: path.dirname(file), __filename: file, console, URL, WebAssembly, TextDecoder, TextEncoder,
      setTimeout, clearTimeout, performance, crypto: globalThis.crypto, Buffer,
    };
    vm.createContext(ctx);
    vm.runInContext(await fs.readFile(file, 'utf8'), ctx, { filename: file });
    await done;
    qpdfContext = ctx;
  }
  const { FS, callMain } = qpdfContext;
  FS.writeFile('/in.pdf', input);
  // qpdf exits 0, or 3 for warnings only; anything else is a failure.
  try { callMain([...args, '/in.pdf', '/out.pdf']); } catch (error) {
    const status = typeof error === 'number' ? error : error?.status;
    if (status !== 0 && status !== 3) throw error;
  }
  const out = FS.readFile('/out.pdf');
  FS.unlink('/in.pdf'); FS.unlink('/out.pdf');
  return Buffer.from(out);
};

// ------------------------------------------------------------------ Chromium-made pieces

const drawImages = async (browser, { scans = 0, photos = 0, photoSize = [2400, 1800] } = {}) => {
  const page = await browser.newPage();
  const result = await page.evaluate(async ({ scans, photos, photoSize, lorem }) => {
    const out = { scans: [], photos: [] };
    for (let i = 0; i < scans; i += 1) {
      let s = (i + 11) * 2246822519 >>> 0;
      const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
      const c = document.createElement('canvas');
      c.width = 1240; c.height = 1754;
      const g = c.getContext('2d');
      g.fillStyle = '#f2f0ea'; g.fillRect(0, 0, c.width, c.height);
      g.save(); g.translate(620, 877); g.rotate(((i % 2 ? 1 : -1) * 0.6 * Math.PI) / 180); g.translate(-620, -877);
      g.fillStyle = '#1b1b1d';
      g.font = 'bold 40px Georgia, serif';
      g.fillText(`Scanned invoice ${i + 1}`, 110, 160);
      g.font = '26px Georgia, serif';
      g.fillText('Total due: 4,218.75   Invoice number: CORPUS-2026-12', 110, 230);
      const words = (lorem + lorem + lorem + lorem).split(' ');
      let y = 300; let line = '';
      for (const word of words) {
        const next = line ? `${line} ${word}` : word;
        if (g.measureText(next).width > 1000) { g.fillText(line, 110, y); y += 40; line = word; if (y > 1620) break; } else line = next;
      }
      g.restore();
      const img = g.getImageData(0, 0, c.width, c.height);
      for (let p = 0; p < img.data.length; p += 4) {
        const v = Math.max(0, Math.min(255, (img.data[p] + img.data[p + 1] + img.data[p + 2]) / 3 + (rnd() - 0.5) * 28 + (rnd() < 0.002 ? -110 : 0)));
        img.data[p] = v; img.data[p + 1] = v; img.data[p + 2] = v;
      }
      g.putImageData(img, 0, 0);
      out.scans.push(c.toDataURL('image/jpeg', 0.72));
    }
    for (let i = 0; i < photos; i += 1) {
      let s = (i + 1) * 2654435761 >>> 0;
      const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
      const c = document.createElement('canvas');
      [c.width, c.height] = photoSize;
      const g = c.getContext('2d');
      const img = g.createImageData(c.width, c.height);
      // Noise JPEG cannot shrink: about 1.1 MB per photo at this size.
      for (let p = 0; p < img.data.length; p += 4) {
        img.data[p] = rnd() * 255; img.data[p + 1] = rnd() * 255; img.data[p + 2] = rnd() * 255; img.data[p + 3] = 255;
      }
      g.putImageData(img, 0, 0);
      g.fillStyle = '#fff'; g.font = 'bold 120px sans-serif'; g.fillText(`Photo ${i + 1}`, 80, 200);
      out.photos.push(c.toDataURL('image/jpeg', 0.5));
    }
    return out;
  }, { scans, photos, photoSize, lorem: LOREM });
  await page.close();
  const decode = (url) => Buffer.from(url.split(',')[1], 'base64');
  return { scans: result.scans.map(decode), photos: result.photos.map(decode) };
};

/** Shaped Marathi/Hindi and Hebrew text, printed by Chromium with embedded CID (Identity-H) subsets. */
const printedScripts = async (browser) => {
  const font = (rel) => pathToFileURL(path.join(root, rel)).href;
  const page = await browser.newPage();
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>
    @font-face { font-family: Mukta; src: url('${font('assets/fonts/pdf-edit/Mukta-Regular.ttf')}'); }
    @font-face { font-family: Hebrew; src: url('${font('tests/fixtures/fonts/NotoSansHebrew.ttf')}'); }
    body { font: 18px Mukta; margin: 40px; } h1 { font-size: 26px; } .he { font-family: Hebrew; direction: rtl; }
    </style></head><body>
    <h1>मराठी: करार आणि पावती</h1>
    <p>हा दस्तऐवज चाचणीसाठी आहे. एकूण रक्कम ₹४,२१८.७५ आहे. स्वाक्षरी, दिनांक आणि क्षेत्र भरा.</p>
    <p>हिन्दी: यह अनुबंध केवल परीक्षण के लिए है। कृपया हस्ताक्षर करें।</p>
    <h1 class="he">חוזה שכירות לדוגמה</h1>
    <p class="he">זהו מסמך בדיקה בלבד. הסכום הכולל הוא 4,218.75 ש״ח. נא לחתום בתחתית העמוד.</p>
    <p class="he">Mixed: מספר חשבונית CORPUS-2026 בתאריך 09/12/2026</p>
    </body></html>`, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  const bytes = await page.pdf({ format: 'A4', printBackground: true });
  await page.close();
  // Chromium stamps the time it printed; replace it so the bytes do not change between runs.
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  stamp(doc, 'Marathi, Hindi and Hebrew text');
  return doc.save({ useObjectStreams: false });
};

// ------------------------------------------------------------------ pdf-lib-made files

const plain = async (pages = 6, title = 'Plain text corpus file') => {
  const doc = await PDFDocument.create();
  stamp(doc, title);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i += 1) textPage(doc, font, `Plain page ${i + 1} of ${pages}`);
  return doc.save({ useObjectStreams: false });
};

const scanned = async (scans) => {
  const doc = await PDFDocument.create();
  stamp(doc, 'Scanned pages, images only');
  for (const bytes of scans) {
    const image = await doc.embedJpg(bytes);
    doc.addPage([595.28, 841.89]).drawImage(image, { x: 0, y: 0, width: 595.28, height: 841.89 });
  }
  return doc.save();
};

const large = async (photos) => {
  const doc = await PDFDocument.create();
  stamp(doc, 'Large corpus file, 220 pages');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const images = [];
  for (const bytes of photos) images.push(await doc.embedJpg(bytes));
  for (let i = 0; i < 220; i += 1) {
    const page = textPage(doc, font, `Large file page ${i + 1} of 220`);
    if (i % 5 === 0) page.drawImage(images[(i / 5) % images.length], { x: 48, y: 300, width: 499, height: 374 });
  }
  return doc.save();
};

const rotatedMixed = async () => {
  const doc = await PDFDocument.create();
  stamp(doc, 'Rotated and mixed page sizes');
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const specs = [
    { label: 'A4 portrait, no rotation', size: [595.28, 841.89] },
    { label: 'US Letter landscape', size: [792, 612] },
    { label: 'A4 with Rotate 90', size: [595.28, 841.89], rotate: 90 },
    { label: 'A4 with Rotate 180', size: [595.28, 841.89], rotate: 180 },
    { label: 'A4 with Rotate 270', size: [595.28, 841.89], rotate: 270 },
    { label: 'A3 portrait', size: [841.89, 1190.55] },
    { label: 'Business card', size: [252, 144] },
    { label: 'MediaBox not at 0,0 and a CropBox', size: [595.28, 841.89], offset: true },
    { label: 'Legal with Rotate 90', size: [612, 1008], rotate: 90 },
  ];
  for (const spec of specs) {
    const page = doc.addPage(spec.size);
    const [w, h] = spec.size;
    page.drawRectangle({ x: 6, y: 6, width: w - 12, height: h - 12, borderColor: rgb(0, 0.3, 0.8), borderWidth: 3 });
    page.drawText('TOP', { x: w / 2 - 20, y: h - 30, size: Math.min(18, h / 8), font });
    page.drawText(spec.label, { x: 14, y: h / 2, size: Math.min(16, h / 10), font });
    if (spec.rotate) page.setRotation(degrees(spec.rotate));
    if (spec.offset) {
      page.setMediaBox(100, 100, w, h);
      page.setCropBox(130, 130, w - 60, h - 60);
      page.drawText('inside the crop box', { x: 140, y: 150, size: 12, font });
    }
  }
  return doc.save({ useObjectStreams: false });
};

const acroForm = async () => {
  const doc = await PDFDocument.create();
  stamp(doc, 'Fillable AcroForm');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595.28, 841.89]);
  const form = doc.getForm();
  const label = (text, y) => page.drawText(text, { x: 48, y: y + 6, size: 11, font });
  label('Full name', 760); const name = form.createTextField('applicant.name'); name.setText('Asha Patil'); name.addToPage(page, { x: 160, y: 755, width: 300, height: 22 });
  label('Address', 700); const address = form.createTextField('applicant.address'); address.enableMultiline(); address.setText('12 Market Road\nPune 411001'); address.addToPage(page, { x: 160, y: 660, width: 300, height: 60 });
  label('Agree', 620); const agree = form.createCheckBox('applicant.agree'); agree.check(); agree.addToPage(page, { x: 160, y: 615, width: 18, height: 18 });
  label('Plan', 580); const plan = form.createRadioGroup('applicant.plan'); plan.addOptionToPage('basic', page, { x: 160, y: 575, width: 16, height: 16 }); plan.addOptionToPage('pro', page, { x: 220, y: 575, width: 16, height: 16 }); plan.select('pro');
  label('City', 540); const city = form.createDropdown('applicant.city'); city.addOptions(['Mumbai', 'Pune', 'Nagpur']); city.select('Pune'); city.addToPage(page, { x: 160, y: 535, width: 160, height: 22 });
  label('Languages', 490); const langs = form.createOptionList('applicant.languages'); langs.addOptions(['Marathi', 'Hindi', 'English']); langs.enableMultiselect(); langs.select(['Marathi', 'English']); langs.addToPage(page, { x: 160, y: 440, width: 160, height: 60 });
  label('Signature', 390);
  const sigWidget = doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PDFString.of('applicant.signature'), Rect: [160, 380, 400, 420], F: 4, P: page.ref }));
  page.node.addAnnot(sigWidget);
  form.acroForm.addField(sigWidget);
  form.updateFieldAppearances(font);
  const second = doc.addPage([595.28, 841.89]);
  second.drawText('Page 2: a total field computed by JavaScript', { x: 48, y: 780, size: 12, font });
  const total = form.createTextField('order.total'); total.setText('4218.75'); total.addToPage(second, { x: 48, y: 740, width: 160, height: 22 });
  return doc.save({ useObjectStreams: false });
};

const xfaForm = async ({ dynamic }) => {
  const doc = await PDFDocument.create();
  stamp(doc, dynamic ? 'Dynamic XFA form' : 'Static XFA form with AcroForm fields');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  if (dynamic) {
    page.drawText('Please wait...', { x: 48, y: 740, size: 20, font });
    page.drawText('If this message is not eventually replaced by the proper contents of the document,', { x: 48, y: 710, size: 10, font });
    page.drawText('your PDF viewer may not be able to display this type of document.', { x: 48, y: 696, size: 10, font });
  } else {
    page.drawText('Static XFA: the fields below also exist as AcroForm fields.', { x: 48, y: 740, size: 12, font });
  }
  const form = doc.getForm();
  const field = form.createTextField('form1[0].Page1[0].Name[0]');
  field.setText('Ravi Kulkarni');
  if (!dynamic) field.addToPage(page, { x: 48, y: 680, width: 260, height: 22 });
  // pdf-lib drops an XFA packet when it saves a form, so the packet goes into a second load.
  const saved = await PDFDocument.load(await doc.save({ useObjectStreams: false }), { updateMetadata: false });
  const xml = (s) => saved.context.register(saved.context.stream(s));
  const template = '<template xmlns="http://www.xfa.org/schema/xfa-template/3.3/"><subform name="form1" layout="tb"><pageSet><pageArea name="Page1"><contentArea x="0.25in" y="0.25in" w="8in" h="10.5in"/><medium stock="letter" short="8.5in" long="11in"/></pageArea></pageSet>'
    + '<subform name="Page1" w="8in" h="10in"><field name="Name" x="0.5in" y="1in" w="3in" h="0.3in"><ui><textEdit/></ui><caption><value><text>Name</text></value></caption></field></subform></subform></template>';
  const datasets = '<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data><form1><Page1><Name>Ravi Kulkarni</Name></Page1></form1></xfa:data></xfa:datasets>';
  const xfa = saved.context.obj([
    PDFString.of('xdp:xdp'), xml('<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">'),
    PDFString.of('template'), xml(template),
    PDFString.of('datasets'), xml(datasets),
    PDFString.of('</xdp:xdp>'), xml('</xdp:xdp>'),
  ]);
  saved.catalog.lookup(PDFName.of('AcroForm')).set(PDFName.of('XFA'), xfa);
  if (dynamic) saved.catalog.set(PDFName.of('NeedsRendering'), saved.context.obj(true));
  return saved.save({ useObjectStreams: false });
};

const pdfA = async () => {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.registerFontkit(fontkit);
  stamp(doc, 'PDF/A-1b style document');
  const font = await doc.embedFont(await fs.readFile(path.join(root, 'assets/fonts/pdf-edit/Mukta-Regular.ttf')), { subset: true });
  textPage(doc, font, 'PDF/A-1b style page 1');
  textPage(doc, font, 'PDF/A-1b style page 2');
  const xmp = `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">`
    + '<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"><pdfaid:part>1</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></rdf:Description>'
    + '<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">PDF/A-1b style document</rdf:li></rdf:Alt></dc:title></rdf:Description>'
    + '<rdf:Description rdf:about="" xmlns:pdf="http://ns.adobe.com/pdf/1.3/"><pdf:Producer>PDF Chef corpus</pdf:Producer></rdf:Description>'
    + '</rdf:RDF></x:xmpmeta><?xpacket end="w"?>';
  doc.catalog.set(PDFName.of('Metadata'), doc.context.register(doc.context.stream(xmp, { Type: 'Metadata', Subtype: 'XML' })));
  const icc = doc.context.register(doc.context.stream(iccProfile(), { N: 3 }));
  doc.catalog.set(PDFName.of('OutputIntents'), doc.context.obj([doc.context.obj({
    Type: 'OutputIntent', S: 'GTS_PDFA1', OutputConditionIdentifier: PDFString.of('sRGB IEC61966-2.1'), Info: PDFString.of('sRGB'), DestOutputProfile: icc,
  })]));
  doc.context.trailerInfo.ID = doc.context.obj([PDFHexString.of('C0FFEE00C0FFEE00C0FFEE00C0FFEE00'), PDFHexString.of('C0FFEE00C0FFEE00C0FFEE00C0FFEE00')]);
  return doc.save({ useObjectStreams: false });
};

const annotsAttachJs = async () => {
  const doc = await PDFDocument.create();
  stamp(doc, 'Annotations, attachment and JavaScript');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = textPage(doc, font, 'Comments, a link, an attachment and scripts');
  textPage(doc, font, 'Second page');
  const add = (obj) => page.node.addAnnot(doc.context.register(doc.context.obj({ P: page.ref, F: 4, ...obj })));
  add({ Type: 'Annot', Subtype: 'Text', Rect: [500, 760, 520, 780], Contents: PDFString.of('A sticky note'), T: PDFString.of('Reviewer'), Open: false });
  add({ Type: 'Annot', Subtype: 'Highlight', Rect: [46, 740, 300, 760], QuadPoints: [46, 760, 300, 760, 46, 740, 300, 740], C: [1, 1, 0], Contents: PDFString.of('Highlighted') });
  add({ Type: 'Annot', Subtype: 'FreeText', Rect: [300, 600, 540, 640], Contents: PDFString.of('Typed comment on the page'), DA: PDFString.of('/Helv 12 Tf 0 0 1 rg') });
  add({ Type: 'Annot', Subtype: 'Ink', Rect: [60, 500, 260, 560], InkList: [[60, 520, 100, 560, 140, 500, 180, 560, 220, 500, 260, 540]], C: [1, 0, 0], BS: { W: 2 } });
  add({ Type: 'Annot', Subtype: 'Link', Rect: [48, 440, 260, 460], Border: [0, 0, 0], A: { S: 'URI', URI: PDFString.of('https://example.org/corpus') } });
  add({ Type: 'Annot', Subtype: 'Square', Rect: [300, 420, 400, 480], C: [0, 0.6, 0], Contents: PDFString.of('Box comment') });
  const note = Buffer.from('Attached notes for the corpus file.\n', 'utf8');
  const fileSpec = doc.context.register(doc.context.obj({
    Type: 'Filespec', F: PDFString.of('page-note.txt'), UF: PDFString.of('page-note.txt'),
    EF: { F: doc.context.register(doc.context.stream(note, { Type: 'EmbeddedFile', Subtype: 'text/plain' })) },
  }));
  add({ Type: 'Annot', Subtype: 'FileAttachment', Rect: [520, 700, 540, 720], FS: fileSpec, Contents: PDFString.of('Attached file'), Name: 'PushPin' });
  await doc.attach(Buffer.from('id,total\n1,4218.75\n', 'utf8'), 'totals.csv', { mimeType: 'text/csv', description: 'Totals', creationDate: FIXED_DATE, modificationDate: FIXED_DATE });
  const js = doc.context.register(doc.context.obj({ S: 'JavaScript', JS: PDFString.of("app.alert('Corpus document opened');") }));
  doc.catalog.set(PDFName.of('OpenAction'), js);
  page.node.set(PDFName.of('AA'), doc.context.obj({ O: { S: 'JavaScript', JS: PDFString.of('console.println("page open")') } }));
  if (!doc.catalog.has(PDFName.of('Names'))) doc.catalog.set(PDFName.of('Names'), doc.context.obj({}));
  const names = doc.catalog.lookup(PDFName.of('Names'));
  names.set(PDFName.of('JavaScript'), doc.context.obj({ Names: [PDFString.of('init'), doc.context.obj({ S: 'JavaScript', JS: PDFString.of('var corpus = 1;') })] }));
  return doc.save({ useObjectStreams: false });
};

const zeroPages = async () => {
  const doc = await PDFDocument.create();
  stamp(doc, 'No pages');
  return doc.save({ useObjectStreams: false, addDefaultPage: false });
};

const hugePage = async () => {
  const doc = await PDFDocument.create();
  stamp(doc, 'One 200 x 200 inch page');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([14400, 14400]);
  for (let i = 0; i < 20; i += 1) page.drawRectangle({ x: i * 700, y: i * 700, width: 600, height: 600, color: rgb(i / 20, 0.4, 1 - i / 20) });
  page.drawText('Poster-size page (maximum PDF page size)', { x: 400, y: 13600, size: 400, font });
  return doc.save();
};

// ------------------------------------------------------------------ write everything

const FILES = [];
const put = async (name, bytes, what) => {
  await fs.writeFile(path.join(outDir, name), bytes);
  FILES.push({ name, bytes: bytes.length, what });
};

await fs.mkdir(outDir, { recursive: true });
const browser = await chromium.launch();
try {
  const { scans } = await drawImages(browser, { scans: 2 });
  const base = await plain(6);
  await put('plain-6p.pdf', base, 'Control: six text pages, standard fonts');
  await put('scanned-2p.pdf', await scanned(scans), 'Two image-only scanned pages (OCR path)');
  await put('locked-user-aes256.pdf', await qpdf(base, ['--encrypt', 'corpus-open', 'corpus-owner', '256', '--']), 'User password "corpus-open", AES-256');
  await put('locked-user-rc4.pdf', await qpdf(base, ['--allow-weak-crypto', '--encrypt', 'corpus-open', 'corpus-owner', '40', '--']), 'User password "corpus-open", legacy RC4 40-bit');
  await put('locked-owner-only.pdf', await qpdf(base, ['--encrypt', '', 'corpus-owner', '256', '--print=none', '--modify=none', '--extract=n', '--']), 'Opens without a password; owner password "corpus-owner" restricts print, change and copy');
  await put('form-acroform.pdf', await acroForm(), 'AcroForm: text, multiline, checkbox, radio, dropdown, list, empty signature field');
  await put('form-xfa-static.pdf', await xfaForm({ dynamic: false }), 'AcroForm fields plus an XFA packet (static XFA)');
  await put('form-xfa-dynamic.pdf', await xfaForm({ dynamic: true }), 'Dynamic XFA (NeedsRendering): the page itself only says "Please wait..."');
  await put('font-type3.pdf', type3Font(), 'Type3 font glyphs drawn by content streams');
  await put('font-cjk-not-embedded.pdf', cjkNotEmbedded(), 'Chinese and Japanese text, CID fonts with predefined CMaps, not embedded');
  await put('font-scripts-embedded.pdf', await printedScripts(browser), 'Marathi, Hindi and Hebrew (RTL) text, shaped, embedded CID subsets (Identity-H)');
  await put('font-not-embedded.pdf', missingFonts(), 'TrueType fonts named but not embedded, plus a symbolic font');
  await put('rotated-mixed-sizes.pdf', await rotatedMixed(), 'Nine pages: A4, Letter landscape, Rotate 90/180/270, A3, business card, offset MediaBox with CropBox, Legal');
  await put('rotated-inherited.pdf', inheritedRotation(), 'Rotate 90 inherited from the page tree; page 2 overrides it');
  await put('huge-page.pdf', await hugePage(), 'One 14400 x 14400 pt page, the largest a PDF allows');
  await put('pdfa-1b.pdf', await pdfA(), 'Claims PDF/A-1b: embedded font, XMP pdfaid, sRGB OutputIntent (not checked with a validator)');
  await put('annots-attach-js.pdf', await annotsAttachJs(), 'Note, highlight, free text, ink, link, square and file-attachment annotations; an embedded file; OpenAction, page and document JavaScript');
  await put('zero-pages.pdf', await zeroPages(), 'A valid PDF with no pages');
  await put('corrupt-truncated.pdf', base.subarray(0, Math.floor(base.length * 0.6)), 'plain-6p.pdf cut at 60%: no xref, no trailer');
  const shifted = Buffer.from(base).toString('latin1').replace(/^(\d{10}) 00000 n/gm, (_, n) => `${String(Number(n) + 37).padStart(10, '0')} 00000 n`);
  await put('corrupt-bad-xref.pdf', Buffer.from(shifted, 'latin1'), 'plain-6p.pdf with every xref offset wrong by 37 bytes');
  await put('corrupt-junk-prefix.pdf', Buffer.concat([Buffer.from(`${'JUNK BEFORE THE HEADER '.repeat(20)}\n`), base]), '460 bytes of junk before %PDF (allowed in the first 1 KB)');
  await put('corrupt-bad-stream.pdf', badStream(), 'Page 1 content stream is not valid Flate data; page 2 is fine');
  await put('corrupt-no-root.pdf', Buffer.from(Buffer.from(base).toString('latin1').replace(/\/Root \d+ 0 R/, '/Rxxx 1 0 R'), 'latin1'), 'Trailer has no /Root');
  await put('empty.pdf', Buffer.alloc(0), 'Zero bytes');
  await put('html-named-pdf.pdf', Buffer.from('<!doctype html><html><body>Not a PDF</body></html>\n'), 'An HTML page saved with a .pdf name');

  if (wantLarge) {
    await fs.mkdir(largeDir, { recursive: true });
    const { photos } = await drawImages(browser, { photos: 30 });
    const bytes = await large(photos);
    await fs.writeFile(path.join(largeDir, 'large-220p.pdf'), bytes);
    console.log(`large-220p.pdf ${(bytes.length / 1048576).toFixed(1)} MB -> output/corpus/`);
  }
} finally {
  await browser.close();
}
await fs.writeFile(path.join(outDir, 'manifest.json'), `${JSON.stringify(FILES, null, 2)}\n`);
for (const f of FILES) console.log(`${f.name.padEnd(30)} ${String(f.bytes).padStart(9)}  ${f.what}`);
