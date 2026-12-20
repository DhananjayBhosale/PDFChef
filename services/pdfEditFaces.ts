/**
 * Faces the paragraph editor draws a PDF font with once that font has been rebuilt.
 *
 * PDF.js registers each document font under its own name to paint the page, and the editor's
 * text box borrows that face. A subset's letters without outlines then show as gaps while typing,
 * and the saved result came from a different program. When `pdfEmbeddedFonts` rebuilds a font
 * (original outlines plus lookalike fills), the editor switches to the rebuilt face, so the box,
 * the preview and the saved PDF all draw the same glyphs. Kept free of dependencies: the editor's
 * font resolution imports it on every page.
 */

export interface EditFace {
  cssFamily: string;
  codePoints: ReadonlySet<number>;
}

const faces = new Map<string, EditFace>();
const listeners = new Set<() => void>();
let version = 0;

const notify = () => {
  version += 1;
  listeners.forEach((listener) => listener());
};

/** `loadedName` is PDF.js's name for the document font, the key the editor already has. */
export const registerEditFace = (loadedName: string, face: EditFace) => {
  faces.set(loadedName, face);
  notify();
};

export const editFace = (loadedName: string | undefined) => (loadedName ? faces.get(loadedName) : undefined);

export const releaseEditFaces = (loadedNames: Iterable<string>) => {
  let changed = false;
  for (const name of loadedNames) changed = faces.delete(name) || changed;
  if (changed) notify();
};

const blank = (codePoint: number) => codePoint === 0x20 || codePoint === 0x0a || codePoint === 0x0d
  || codePoint === 0x09 || codePoint === 0xa0 || (codePoint >= 0x2000 && codePoint <= 0x200d)
  || codePoint === 0x202f || codePoint === 0x205f || codePoint === 0x2060 || codePoint === 0xfeff;

export const editFaceCovers = (face: EditFace, text: string) => {
  for (const character of text) {
    const codePoint = character.codePointAt(0)!;
    if (!blank(codePoint) && !face.codePoints.has(codePoint)) return false;
  }
  return true;
};

export const subscribeEditFaces = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export const editFacesVersion = () => version;
