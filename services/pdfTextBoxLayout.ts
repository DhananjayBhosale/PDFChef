import { PDFTextField, StandardFontEmbedder, StandardFonts, type PDFFont, type PDFForm } from 'pdf-lib';
import { canShapeDevanagari, devanagariFontId, devanagariFontsReady, measureDevanagariText, type DevanagariFontId } from './pdfDevanagari.ts';
import { canDrawText, measureDrawnText, type DrawnTextStyle } from './pdfDrawnText.ts';
import { LocalizedError } from './i18n/errors.ts';
import { substituteForStandardFont } from './pdfFontResolution.ts';
import { measureParagraphText, normalizeParagraphLineBreaks, paragraphStandardFontKey } from './pdfParagraphLayout.ts';

export const TEXT_BOX_PADDING_X = 6;
export const TEXT_BOX_PADDING_Y = 4;

export interface TextBoxStyle {
  content: string;
  fontSize?: number;
  fontFamily?: string;
  fontWeight?: number;
  fontStyle?: 'normal' | 'italic';
}

/** The CSS family the editor previews a text box in; a drawn line uses the same, so both match. */
export const textBoxCssFamily = (fontFamily: string | undefined) => (
  fontFamily === 'TimesRoman' ? 'Times New Roman' : fontFamily === 'Courier' ? 'Courier New' : 'Arial'
);

/**
 * How a box's text is written. `standard`: the PDF standard font, as before. `shaped`: Hindi,
 * Marathi or ₹ in the bundled Devanagari face, as real text. `drawn`: any other script (Tamil,
 * Arabic, Chinese...) drawn by the device's fonts (pdfDrawnText.ts). Before, all of these refused to
 * save ("If you use any language other than English, the file is not saved", 16 Dec 2026 review).
 */
export type TextBoxWriting =
  | { mode: 'standard' }
  | { mode: 'shaped'; fontId: DevanagariFontId }
  | { mode: 'drawn'; style: DrawnTextStyle };

let standardCharacters: Set<number> | null = null;
const standardCanEncode = (text: string) => {
  standardCharacters ??= new Set(StandardFontEmbedder.for(StandardFonts.Helvetica as never).encoding.supportedCodePoints);
  return [...text].every((character) => /\s/u.test(character) || standardCharacters!.has(character.codePointAt(0)!));
};

export const textBoxWriting = (text: TextBoxStyle): TextBoxWriting => {
  const content = substituteForStandardFont(text.content).text;
  if (standardCanEncode(content)) return { mode: 'standard' };
  const bold = (text.fontWeight ?? 400) >= 600;
  const fontId = devanagariFontId(text.fontFamily === 'TimesRoman' ? 'serif' : 'sans-serif', bold);
  if (devanagariFontsReady() && canShapeDevanagari(content.replace(/\n/g, ' '), fontId)) return { mode: 'shaped', fontId };
  if (canDrawText()) return { mode: 'drawn', style: { bold, italic: text.fontStyle === 'italic', family: textBoxCssFamily(text.fontFamily) } };
  throw new Error('Characters this device cannot encode');
};

/** PDF font metrics, line breaks and padding shared by the new-box preview and writer. */
export const layoutTextBox = (text: TextBoxStyle, width: number, height: number) => {
  const fontSize = text.fontSize || 12;
  const lineHeight = fontSize * 1.2;
  const face = { family: text.fontFamily || 'Helvetica', bold: (text.fontWeight ?? 400) >= 600, italic: text.fontStyle === 'italic' };
  const fontKey = paragraphStandardFontKey(face);
  const writing = textBoxWriting(text);
  const measure = (value: string) => writing.mode === 'standard' ? measureParagraphText(value, face, fontSize)
    : writing.mode === 'shaped' ? measureDevanagariText(value, writing.fontId, fontSize)
      : measureDrawnText(value, fontSize, writing.style);
  const availableWidth = Math.max(0, width - TEXT_BOX_PADDING_X * 2);
  const normalized = normalizeParagraphLineBreaks(substituteForStandardFont(text.content).text).replace(/\t/g, '    ');
  const wrapped: string[] = [];
  if (normalized) {
    for (const explicitLine of normalized.split('\n')) {
      let current = '';
      for (const token of explicitLine.match(/ +|[^ ]+/g) ?? []) {
        if (/^ +$/.test(token)) {
          current += token;
          continue;
        }
        if (current.trim() && measure(current + token) > availableWidth) {
          wrapped.push(current.trimEnd());
          current = '';
        }
        // Break long URLs/words as the textarea does; never shrink their point size.
        for (const character of token) {
          if (current && measure(current + character) > availableWidth) {
            wrapped.push(current.trimEnd());
            current = '';
          }
          current += character;
        }
      }
      wrapped.push(current.trimEnd());
    }
  }
  const lines = wrapped.map((value, index) => ({
    text: value,
    width: measure(value),
    x: TEXT_BOX_PADDING_X,
    baseline: TEXT_BOX_PADDING_Y + fontSize + index * lineHeight,
  }));
  const requiredHeight = lines.length ? TEXT_BOX_PADDING_Y * 2 + lines.length * lineHeight : 0;
  return {
    lines, fontKey, fontSize, lineHeight, requiredHeight, writing,
    overflow: requiredHeight > height + 0.01 || lines.some(line => line.width > availableWidth + 0.01),
  };
};

export class PdfTextBoxError extends LocalizedError {
  readonly elementId: string;
  constructor(elementId: string, key: 'error.pdfTextBoxOverflow' | 'error.pdfTextBoxUnsupported') {
    super(key);
    this.name = 'PdfTextBoxError';
    this.elementId = elementId;
  }
}

/** A form field cannot hold its new value (longer than its limit, not one of its options). */
export class PdfFormFieldError extends LocalizedError {
  readonly fieldName: string;
  constructor(fieldName: string, ...message: Partial<ConstructorParameters<typeof LocalizedError>>) {
    super(message[0] ?? 'edit-pdf.formFieldNotSaved', message[1]);
    this.name = 'PdfFormFieldError';
    this.fieldName = fieldName;
  }
}

/**
 * A form field's new value has letters the form's font cannot show (Hindi, Russian, emoji with
 * Helvetica). Saving named no field and failed with pdf-lib's raw WinAnsi error (review C-23).
 */
export class PdfFormFieldFontError extends PdfFormFieldError {
  constructor(fieldName: string, characters: readonly string[]) {
    super(fieldName, 'edit-pdf.formFieldFontMissing', { v0: characters.slice(0, 3).join(', ') + (characters.length > 3 ? '…' : '') });
    this.name = 'PdfFormFieldFontError';
  }
}

/** The text a field holds now, or '' when pdf-lib cannot decode it. */
export const formFieldText = (field: PDFTextField) => { try { return field.getText() ?? ''; } catch { return ''; } };

/** Throws PdfFormFieldFontError for the first changed text value `font` cannot draw. */
export const assertFormValuesDrawable = (form: PDFForm, formValues: Record<string, unknown>, font: PDFFont) => {
  const characters = new Set(font.getCharacterSet());
  for (const [fieldName, value] of Object.entries(formValues)) {
    if (typeof value !== 'string') continue;
    let field;
    try { field = form.getField(fieldName); } catch { continue; }
    if (!(field instanceof PDFTextField) || value === formFieldText(field)) continue;
    const missing = [...new Set([...value].filter((character) => !/\s/u.test(character) && !characters.has(character.codePointAt(0)!)))];
    if (missing.length > 0) throw new PdfFormFieldFontError(fieldName, missing);
  }
};
