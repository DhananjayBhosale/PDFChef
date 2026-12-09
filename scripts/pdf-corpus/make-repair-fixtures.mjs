// Damaged PDFs for the Protect and Unlock repair path (services/pdfDocument.ts, runQpdfOnReadableCopy).
// qpdf stops on each one. pdf.js reads every file as a reader shows it. In the "stale-" files,
// pdf-lib reads an old copy of one object placed after the live one, so its clean copy would save
// something else: the repair must refuse them. The "honest-" files must still be saved.
//
//   node scripts/pdf-corpus/make-repair-fixtures.mjs
//
// Method from reviews pdfchef-correctness-1 and pdfchef-followups-1: a valid xref, one stream
// /Length that is 5 bytes too long (which stops qpdf), and the stale copy just before the xref.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDict, PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const corpusDir = path.join(root, 'tests/fixtures/pdf-corpus');
const outDir = path.join(root, 'tests/fixtures/pdf-repair');
const FIXED_DATE = new Date('2026-12-01T00:00:00Z');
const latin = (bytes) => Buffer.from(bytes).toString('latin1');
const bytesOf = (text) => Buffer.from(text, 'latin1');

/** A stream /Length 5 bytes too long, on the stream whose dictionary holds `marker`. */
const wrongLength = (text, marker) => {
  const at = text.indexOf(marker);
  if (at < 0) throw new Error(`no ${marker}`);
  const start = text.lastIndexOf('/Length', at) >= text.lastIndexOf('obj', at) ? text.lastIndexOf('/Length', at) : text.indexOf('/Length', at);
  return text.slice(0, start) + text.slice(start).replace(/\/Length (\d+)/, (_, n) => `/Length ${Number(n) + 5}`);
};
/** Every xref offset 37 bytes wrong (the corpus's corrupt-bad-xref damage). */
const shiftXref = (text) => text.replace(/^(\d{10}) (\d{5}) n/gm, (_, n, g) => `${String(Number(n) + 37).padStart(10, '0')} ${g} n`);
/** An old copy of object `number` placed after the live one, which the xref does not point at. */
const staleCopy = (text, number, body) => {
  const xrefAt = text.lastIndexOf('\nxref\n') + 1;
  const stale = `${number} 0 obj\n${body}\nendobj\n`;
  const out = text.slice(0, xrefAt) + stale + text.slice(xrefAt);
  return out.replace(/startxref\s+(\d+)\s+%%EOF\s*$/, (_, n) => `startxref\n${Number(n) + stale.length}\n%%EOF\n`);
};
const rawStream = (content) => `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;

/** Two pages drawn by plain (unpacked) content streams, so a copy can repeat or change them. */
const twoPages = async () => {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.setTitle('Repair fixture');
  doc.setProducer('PDF Chef repair fixtures');
  doc.setCreationDate(FIXED_DATE);
  doc.setModificationDate(FIXED_DATE);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const refs = [];
  for (const words of ['Page one: the words a reader shows.', 'Page two: MARKER-TWO']) {
    const page = doc.addPage([595, 842]);
    page.setFont(font);
    page.drawText('x', { x: 0, y: 0, size: 1 });
    const key = page.node.Resources().lookup(PDFName.of('Font'), PDFDict).keys()[0].decodeText();
    const content = `BT /${key} 20 Tf 60 760 Td (${words}) Tj ET`;
    const ref = doc.context.register(doc.context.stream(content));
    page.node.set(PDFName.of('Contents'), ref);
    refs.push({ ref, key, content });
  }
  return { doc, refs };
};

const files = {};
{
  const { doc, refs } = await twoPages();
  const text = latin(await doc.save({ useObjectStreams: false }));
  const [one] = refs;
  // Control: only the wrong /Length. The repair saves it.
  files['honest-plain.pdf'] = wrongLength(text, 'MARKER-TWO');
  // Page 1's old copy has other words.
  files['stale-words.pdf'] = wrongLength(staleCopy(text, one.ref.objectNumber,
    rawStream(`BT /${one.key} 20 Tf 60 760 Td (STALE COPY) Tj ET`)), 'MARKER-TWO');
  // Page 1's old copy has the same words and a black box: only the drawing differs.
  files['stale-drawing.pdf'] = wrongLength(staleCopy(text, one.ref.objectNumber,
    rawStream(`${one.content} 0 g 60 400 300 200 re f`)), 'MARKER-TWO');
}
{
  const { doc } = await twoPages();
  const form = doc.getForm();
  const field = form.createTextField('applicant.name');
  field.setText('Asha Patil');
  field.addToPage(doc.getPage(0), { x: 60, y: 600, width: 240, height: 24 });
  form.updateFieldAppearances();
  const text = latin(await doc.save({ useObjectStreams: false }));
  // Control: a form with only the wrong /Length. The repair saves it.
  files['honest-form.pdf'] = wrongLength(text, 'MARKER-TWO');
  // The field's old copy holds an old answer: same drawing, other value.
  const stale = field.acroField.dict.clone();
  stale.set(PDFName.of('V'), PDFString.of('Stale Value'));
  files['stale-field.pdf'] = wrongLength(staleCopy(text, field.ref.objectNumber, stale.toString()), 'MARKER-TWO');
}
// An honest file whose page pdf.js draws a few pixels differently from one drawing to the next
// (review pdfchef-followups-2): page 79 of the IRS's 1040 instructions (i1040gi.pdf, a US
// government work in the public domain), copied alone with pdf-lib into source/. startxref
// points 11 bytes too far, which stops qpdf. The repair must save it, every time.
files['honest-varying.pdf'] = latin(await fs.readFile(path.join(outDir, 'source/irs-i1040gi-p79.pdf')))
  .replace(/startxref\s+(\d+)\s+%%EOF\s*$/, (_, n) => `startxref\n${Number(n) + 11}\n%%EOF\n`);
// Locked files with wrong xref offsets: user password corpus-open, and owner-only.
files['locked-bad-xref.pdf'] = shiftXref(latin(await fs.readFile(path.join(corpusDir, 'locked-user-aes256.pdf'))));
files['owner-only-bad-xref.pdf'] = shiftXref(latin(await fs.readFile(path.join(corpusDir, 'locked-owner-only.pdf'))));

await fs.mkdir(outDir, { recursive: true });
for (const [name, text] of Object.entries(files)) {
  await fs.writeFile(path.join(outDir, name), bytesOf(text));
  console.log(name, text.length);
}
