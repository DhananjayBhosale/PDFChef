/**
 * Runs the form-field detector off the main thread. The screen sends the stored model and runtime
 * bytes once, then one page picture at a time, and ends the worker when Detect is done, which frees
 * the WebAssembly memory (about 500 MB while it runs). One thread: the app's WebViews are not
 * cross-origin isolated, so WebAssembly threads are not available there.
 */
import * as ort from 'onnxruntime-web/wasm';
import { detectPicture, sessionRunner, type ModelReply, type ModelRequest } from './formFieldModel.ts';

// The project's types are the page's (DOM), not a worker's: only what is used here is named.
const scope = self as unknown as { postMessage(message: ModelReply): void; onmessage: ((event: MessageEvent<ModelRequest>) => void) | null };
let run: ReturnType<typeof sessionRunner> | null = null;
const reply = (message: ModelReply) => scope.postMessage(message);
const describe = (error: unknown) => (error instanceof Error ? error.message : typeof error === 'number' ? `runtime error ${error}` : String(error));

scope.onmessage = async ({ data }: MessageEvent<ModelRequest>) => {
  if (data.type === 'load') {
    try {
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
      ort.env.wasm.wasmBinary = data.runtime;
      const session = await ort.InferenceSession.create(new Uint8Array(data.model), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
      run = sessionRunner(ort, session);
      reply({ type: 'ready' });
    } catch (error) {
      reply({ type: 'error', message: describe(error) });
    }
    return;
  }
  try {
    if (!run) throw new Error('detector not loaded');
    const started = performance.now();
    const boxes = await detectPicture(run, data.pixels, data.width, data.height, data.turn);
    reply({ type: 'boxes', id: data.id, boxes, ms: performance.now() - started });
  } catch (error) {
    reply({ type: 'error', id: data.id, message: describe(error) });
  }
};
