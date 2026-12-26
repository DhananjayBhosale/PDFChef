// The decoder must be there before PDF.js looks for it.
import './jpegDecoder.ts';

// PDF.js works on the page with this when the browser gives it no worker (see vite.config.ts).
export { WorkerMessageHandler } from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs';
