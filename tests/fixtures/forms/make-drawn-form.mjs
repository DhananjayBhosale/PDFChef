// Writes qa-drawn-form.pdf: a form drawn with lines and boxes and no form fields, so Make Fillable's
// "Detect fields" has real shapes to find. Run: node tests/fixtures/forms/make-drawn-form.mjs
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const pdf = await PDFDocument.create();
pdf.setTitle('PDF Chef drawn form');
const page = pdf.addPage([612, 792]);
const font = await pdf.embedFont(StandardFonts.Helvetica);
const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
const black = rgb(0, 0, 0);
// Measured from the top-left, as a person reads the page.
const text = (value, x, top, size = 11, face = font) => page.drawText(value, { x, y: 792 - top, size, font: face, color: black });
const line = (x1, x2, top) => page.drawLine({ start: { x: x1, y: 792 - top }, end: { x: x2, y: 792 - top }, thickness: 1, color: black });
const box = (x, top, width, height) => page.drawRectangle({ x, y: 792 - top - height, width, height, borderWidth: 1, borderColor: black });

// A heading right above a box: the box is a field, the heading is not.
text('PDF Chef drawn form', 50, 74, 18, bold);
box(50, 80, 280, 26);
// A label and a writing line on one row.
text('Name:', 50, 160);
line(90, 330, 160);
// A label well above its writing line.
text('Signature', 50, 215);
line(50, 300, 260);
// Two checkboxes with their words.
box(50, 292, 10, 10);
text('Yes', 66, 301);
box(50, 312, 10, 10);
text('No', 66, 321);
// A taller box for an address.
text('Address', 50, 350);
box(50, 356, 280, 45);
// A paragraph with no field in it.
text('Fields drawn with lines and boxes only. Nothing on this page is a form field yet.', 50, 440, 10);

writeFileSync(new URL('./qa-drawn-form.pdf', import.meta.url), await pdf.save({ useObjectStreams: false }));
