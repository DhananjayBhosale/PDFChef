/**
 * The one way the editor opens a font program with fontkit.
 *
 * fontkit tries every format it knows on bytes it is given, and for some it never returns: a bare
 * CFF program (/FontFile3 /CIDFontType0C, bytes starting 01 00 04) sends DFont.probe through
 * pointers and arrays read from garbage, and the tab freezes until the browser kills it (PDFill's
 * Calibri subsets). No try/catch survives that, so only containers fontkit really reads are handed
 * to it: TrueType (00 01 00 00, 'true'), OpenType CFF ('OTTO'), collections ('ttcf') and WOFF.
 * Anything else is treated as unreadable; a bare CFF still reaches the editor through the program
 * PDF.js has already wrapped as OpenType.
 */

const SIGNATURES = ['\u0000\u0001\u0000\u0000', 'OTTO', 'true', 'ttcf', 'wOFF', 'wOF2'];

export const isFontkitContainer = (bytes: ArrayLike<number> | null | undefined): boolean => {
  if (!bytes || bytes.length < 12) return false;
  const tag = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  return SIGNATURES.includes(tag);
};

let fontkitRequest: Promise<any> | null = null;

/** fontkit, loaded the first time a font has to be read. A load that failed is tried again the next time. */
export const importFontkit = <Fontkit = any>(): Promise<Fontkit> => {
  fontkitRequest ??= import('@pdf-lib/fontkit').then(
    (module) => (module as any).default ?? module,
    (error) => { fontkitRequest = null; throw error; },
  );
  return fontkitRequest;
};

export const createFontFace = <Face = unknown>(
  fontkit: { create: (data: any) => unknown } | null | undefined,
  bytes: Uint8Array | null | undefined,
): Face | null => {
  if (!fontkit || !bytes || !isFontkitContainer(bytes)) return null;
  try {
    return fontkit.create(bytes) as Face;
  } catch {
    return null;
  }
};
