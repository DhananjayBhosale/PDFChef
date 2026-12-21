import { contentOperators } from './pdfTextOperators.ts';

/** PDF to Word's page picture: the page's own drawing with its text taken out (docxLayoutExport.ts). */
const SHOW_TEXT = new Set(['Tj', 'TJ', "'", '"']);
export const latin1 = (bytes: Uint8Array) => {
  let out = '';
  for (let index = 0; index < bytes.length; index += 0x8000) out += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return out;
};
export const bytesOf = (text: string) => Uint8Array.from(text, (character) => character.charCodeAt(0));

/** The content without its text-showing operators; null when the stream cannot be read safely. */
export const withoutShownText = (content: string): string | null => {
  let ops;
  try { ops = contentOperators(content); } catch { return null; }
  let out = '';
  let at = 0;
  for (const op of ops) {
    if (!SHOW_TEXT.has(op.op)) continue;
    const start = op.args[0]?.start ?? op.start;
    out += content.slice(at, start);
    // "'" and '"' also move to the next line; T* keeps that, so later lines stay in place.
    if (op.op !== 'Tj' && op.op !== 'TJ') out += op.op === '"' ? `${op.args[0]?.raw ?? '0'} Tw ${op.args[1]?.raw ?? '0'} Tc T* ` : 'T* ';
    at = op.end;
  }
  return out + content.slice(at);
};

