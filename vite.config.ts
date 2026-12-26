import path from 'path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// onnxruntime-web names its WebAssembly with new URL(..., import.meta.url), so Vite would copy the
// 15 MB file into dist/: precached for every visitor and packaged into both apps. Make Fillable's
// detector downloads it from the website instead and hands the bytes over (formFieldModelStore.ts).
const keepOrtWasmOut = (): Plugin => ({
  name: 'pdf-chef:keep-ort-wasm-out',
  enforce: 'pre',
  transform(code, id) {
    if (!/[\\/]onnxruntime-web[\\/]dist[\\/]/.test(id)) return null;
    return { code: code.replace(/new URL\((["'])(ort-wasm[\w.-]*\.wasm)\1,\s*import\.meta\.url\)/g, 'new URL($1$2$1, self.location.href)'), map: null };
  },
});

// pdf-lib pauses with setTimeout(0) while it reads and writes a PDF (see services/yieldToBrowser.ts).
const quickPdfLibPauses = (): Plugin => {
  let replaced = false;
  return {
    name: 'pdf-chef:quick-pdf-lib-pauses',
    apply: 'build',
    enforce: 'pre',
    transform(_code, id) {
      if (!/[\\/]pdf-lib[\\/]es[\\/]utils[\\/]async\.js$/.test(id)) return null;
      replaced = true;
      return { code: `export { waitForTick } from ${JSON.stringify(path.resolve(__dirname, 'services/yieldToBrowser.ts'))};`, map: null };
    },
    // A pdf-lib update that moves the pause must not bring the slow one back unnoticed.
    buildEnd(error) {
      if (!error && !replaced) this.error('pdf-lib/es/utils/async.js was not found');
    },
  };
};

// PDF.js waits for a screen frame before each step of drawing a page. A hidden tab gets no frames, so
// a conversion stopped until the person came back. The build hands it a wait that goes on there.
const drawPdfWithoutFrames = (): Plugin => {
  const wait = 'window.requestAnimationFrame(';
  let replaced = false;
  return {
    name: 'pdf-chef:draw-pdf-without-frames',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      if (!/[\\/]pdfjs-dist[\\/]legacy[\\/]build[\\/]pdf\.mjs$/.test(id)) return null;
      if (code.split(wait).length !== 2) this.error('PDF.js no longer waits for a frame in one place');
      replaced = true;
      return { code: `import { waitForTick as pdfChefTick } from ${JSON.stringify(path.resolve(__dirname, 'services/yieldToBrowser.ts'))};\n${code.replace(wait, '((draw) => { void pdfChefTick().then(draw); return null; })(')}`, map: null };
    },
    buildEnd(error) {
      if (!error && !replaced) this.error('pdfjs-dist/legacy/build/pdf.mjs was not found');
    },
  };
};

export default defineConfig({
  // Match the offline-manifest tools and keep verification builds isolated from native packaging.
  build: { outDir: process.env.PDF_CHEF_DIST_DIR || 'dist' },
  server: {
    port: 3000,
    host: '0.0.0.0',
  },
  plugins: [react(), keepOrtWasmOut(), quickPdfLibPauses(), drawPdfWithoutFrames()],
  // The dev server finds these two only when a worker starts, and would then load the page again.
  optimizeDeps: { include: ['pdf-lib/es/utils/png.js'], exclude: ['pdfjs-dist/legacy/build/pdf.worker.min.mjs'] },
  worker: {
    format: 'es',
    plugins: () => [keepOrtWasmOut()],
    rolldownOptions: {
      output: {
        // Vite drops a worker's exports. PDF.js reads this one when the browser gives it no worker.
        footer: (chunk) => (chunk.name === 'pdf.worker' ? 'const pdfChefHandler = globalThis.pdfjsWorker.WorkerMessageHandler; export { pdfChefHandler as WorkerMessageHandler };' : ''),
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    }
  }
});
