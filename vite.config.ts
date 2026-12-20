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

export default defineConfig({
  // Match the offline-manifest tools and keep verification builds isolated from native packaging.
  build: { outDir: process.env.PDF_CHEF_DIST_DIR || 'dist' },
  server: {
    port: 3000,
    host: '0.0.0.0',
  },
  plugins: [react(), keepOrtWasmOut()],
  worker: { format: 'es', plugins: () => [keepOrtWasmOut()] },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
      'framer-motion': path.resolve(__dirname, 'lib/framer-motion-shim.tsx'),
    }
  }
});
