/**
 * The app's own PDF engine (services/pdfDocument.ts) in Node, so a test can save a real file and read
 * it back. Vite resolves its extensionless imports and `?url` / `?worker` assets; here a hook does the
 * first and points the PDFium WASM at the file on disk. Nothing in the engine is replaced.
 */
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createRequire } from 'node:module';
import { PDFArray, PDFDict, PDFDocument, PDFRawStream, PDFStream, decodePDFRawStream } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

const wasmPath = new URL('../../node_modules/@embedpdf/pdfium/dist/pdfium.wasm', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.includes('?')) {
      const asset = specifier.includes('pdfium.wasm') ? wasmPath : '';
      return { url: `data:text/javascript,export default ${encodeURIComponent(JSON.stringify(asset))}`, shortCircuit: true };
    }
    if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]s$/.test(specifier) && context.parentURL?.includes('/services/')) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, options?: RequestInit) => (
  String(input).startsWith('file:') ? new Response(readFileSync(new URL(String(input)))) : realFetch(input, options)
)) as typeof fetch;
globalThis.FileReader ??= class {
  result: ArrayBuffer | null = null;
  onload: (() => void) | null = null;
  onerror: ((reason: unknown) => void) | null = null;
  readAsArrayBuffer(file: Blob) {
    file.arrayBuffer().then((buffer) => { this.result = buffer; this.onload?.(); }, (reason) => this.onerror?.(reason));
  }
} as unknown as typeof FileReader;

export const engine = await import('../../services/pdfDocument.ts');

export const asFile = (bytes: Uint8Array, name = 'test.pdf') => new File([bytes as BlobPart], name, { type: 'application/pdf' });

/** What a user can dig out of a saved file: every string, name and decompressed stream in it. */
export const everythingIn = async (bytes: Uint8Array): Promise<string> => {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const parts: string[] = [];
  const add = (value: unknown) => {
    if (value instanceof PDFDict) value.entries().forEach(([key, entry]) => { parts.push(key.asString()); add(entry); });
    else if (value instanceof PDFArray) value.asArray().forEach(add);
    else if (value instanceof PDFStream) {
      add(value.dict);
      if (value instanceof PDFRawStream) {
        let content = value.contents;
        try { content = decodePDFRawStream(value).decode(); } catch { /* an image filter: searched as stored */ }
        parts.push(Buffer.from(content).toString('latin1'));
      }
    } else if (value && typeof (value as { decodeText?: unknown }).decodeText === 'function') {
      parts.push((value as { decodeText(): string }).decodeText());
    } else parts.push(String(value));
  };
  add(doc.context.trailerInfo.Info ? doc.context.lookup(doc.context.trailerInfo.Info) : undefined);
  for (const [, object] of doc.context.enumerateIndirectObjects()) add(object);
  return parts.join('\n');
};

export const openWithPdfJs = async <T>(bytes: Uint8Array, read: (doc: pdfjs.PDFDocumentProxy) => Promise<T>): Promise<T> => {
  const task = pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 });
  try {
    return await read(await task.promise);
  } finally {
    await task.destroy();
  }
};

/** Page one of a saved file as PDF.js paints it, as a PNG (for a person to look at). */
export const pictureOf = (bytes: Uint8Array, scale = 2) => openWithPdfJs(bytes, async (doc) => {
  const { createCanvas } = createRequire(import.meta.url)('@napi-rs/canvas');
  const page = await doc.getPage(1);
  const viewport = page.getViewport({ scale });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  await page.render({ canvasContext: canvas.getContext('2d'), viewport, canvas: null } as never).promise;
  return canvas.toBuffer('image/png') as Buffer;
});
