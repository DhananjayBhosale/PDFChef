import { useEffect, useState } from 'react';
import type { PDFFont } from 'pdf-lib';
import { t } from '../services/i18n/core.ts';
import { unsupportedPdfPreviewCharacter } from '../services/pdfPreviewFont';
import type { DevanagariFontId } from '../services/pdfDevanagari';

type DevanagariModule = typeof import('../services/pdfDevanagari');

/** The same test as hasDevanagari, kept here so the screen loads the fonts only once it is needed. */
const DEVANAGARI = /[ऀ-ॿ]/u;
const isDevanagari = (line: string) => DEVANAGARI.test(line);
const STANDARD_FAMILY = 'Helvetica, Arial, sans-serif';

let loaded: DevanagariModule | null = null;

/**
 * Whether a tool's own lines (a watermark, a header and footer, page numbers) can be saved as
 * `createLineTextFont` writes them: in the standard font, or a Devanagari (Hindi, Marathi) line in
 * the bundled face, which loads the first time such text is typed. A character neither can draw is
 * named in `message`, and Save stays off while `pending`.
 */
export const useLineTextCheck = (previewFont: PDFFont | null, lines: readonly string[], fontId: DevanagariFontId) => {
  const devanagari = lines.some(isDevanagari);
  const [fonts, setFonts] = useState<DevanagariModule | null>(() => (loaded?.devanagariFontsReady() ? loaded : null));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!devanagari || fonts || failed) return undefined;
    let live = true;
    import('../services/pdfDevanagari')
      .then(async (module) => {
        await module.loadDevanagariFonts();
        loaded = module;
        if (live) setFonts(module);
      })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [devanagari, fonts, failed]);

  const unsupportedCharacter = lines.map((line) => {
    if (!isDevanagari(line)) return unsupportedPdfPreviewCharacter(previewFont, line);
    if (fonts) return fonts.firstUnshapedDevanagariCharacter(line, fontId);
    return failed ? [...line].find(isDevanagari) ?? null : null;
  }).find(Boolean) ?? null;

  return {
    devanagari,
    pending: devanagari && !fonts,
    message: unsupportedCharacter ? t("business-document.error.b7890f176a", {
      v0: unsupportedCharacter,
      v1: unsupportedCharacter.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0'),
    }) : null,
    /** The width the saved line will have; 0 while its face is still loading. */
    measure: (line: string, size: number) => (isDevanagari(line)
      ? fonts?.measureDevanagariText(line, fontId, size) ?? 0
      : previewFont?.widthOfTextAtSize(line, size) ?? 0),
    /** The CSS font family that draws the line as it will be saved. */
    family: (line: string) => (isDevanagari(line) && fonts ? fonts.devanagariCssFamily(fontId) : STANDARD_FAMILY),
  };
};
