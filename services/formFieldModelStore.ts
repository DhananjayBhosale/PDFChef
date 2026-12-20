/**
 * Getting the form-field detector onto the device, keeping it there, and running it.
 *
 * - The files come from the website (`/models/`, see scripts/build-two-version-site.sh), never from
 *   dist/: they would be precached for every visitor and packaged into both apps. The apps fetch
 *   them from https://pdfchef.dhananjaytech.app, which allows any origin for /models/*.
 * - Each file is checked against its SHA-256, then kept as downloaded in the Cache Storage cache
 *   `pdf-chef-models-v1` (IndexedDB when Cache Storage is missing or refuses). The service worker
 *   only deletes its own `pdf-chef-shell-*` caches, so an app update keeps it.
 * - Settings removes it (removeDetector).
 */
import { DETECTOR_DOWNLOAD_BYTES, MODEL_FILE, RUNTIME_FILE, type HostedFile, type ModelBox, type ModelReply, type ModelRequest, type Turn } from './formFieldModel.ts';

export const MODEL_CACHE = 'pdf-chef-models-v1';
const DB_NAME = 'pdf-chef-models';
const STORE = 'files';
const PRODUCTION_BASE = 'https://pdfchef.dhananjaytech.app/models/';
/** Where the files are downloaded from. VITE_PDF_CHEF_MODEL_BASE (absolute, or a path on this site) overrides it for a local preview. */
export const modelBase = () => {
  const override = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_PDF_CHEF_MODEL_BASE;
  const base = override || PRODUCTION_BASE;
  return new URL(base.endsWith('/') ? base : `${base}/`, typeof location === 'undefined' ? PRODUCTION_BASE : location.href).href;
};
/** The stored copy's key: the same whatever the download base, so a base change never downloads twice. */
const storedKey = (file: HostedFile) => `${PRODUCTION_BASE}${file.sha256}`;
const FILES = [RUNTIME_FILE, MODEL_FILE];

/** Why the detector cannot run on this device, or null when it can. */
export type DetectorBlock = 'unsupported' | 'no-simd' | 'low-memory' | null;
// The smallest module that uses a SIMD instruction (as wasm-feature-detect checks it).
const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
export const detectorBlock = (): DetectorBlock => {
  if (typeof Worker === 'undefined' || typeof WebAssembly === 'undefined' || typeof DecompressionStream === 'undefined' || !globalThis.crypto?.subtle) return 'unsupported';
  try {
    if (!WebAssembly.validate(SIMD_PROBE)) return 'no-simd';
  } catch {
    return 'no-simd';
  }
  // Bucketed by the browser (0.25 … 8); missing in Safari and Firefox.
  const memory = (navigator as { deviceMemory?: number }).deviceMemory;
  if (typeof memory === 'number' && memory < 3) return 'low-memory';
  return null;
};

const isGzip = (bytes: Uint8Array) => bytes[0] === 0x1f && bytes[1] === 0x8b;
const unzip = async (bytes: Uint8Array) => (isGzip(bytes)
  ? new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
  : bytes);
const sha256 = async (bytes: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource)), (b) => b.toString(16).padStart(2, '0')).join('');

/* ---------------------------------------------------------- Storage --- */

const openDb = () => new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open(DB_NAME, 1);
  request.onupgradeneeded = () => request.result.createObjectStore(STORE);
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
const inDb = async <T,>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T>) => {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = act(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
};
const hasCaches = () => typeof caches !== 'undefined';

const readStored = async (file: HostedFile): Promise<Uint8Array | null> => {
  try {
    if (hasCaches() && await caches.has(MODEL_CACHE)) {
      const hit = await (await caches.open(MODEL_CACHE)).match(storedKey(file));
      if (hit) return new Uint8Array(await hit.arrayBuffer());
    }
  } catch { /* Cache Storage refused: try IndexedDB. */ }
  try {
    if (typeof indexedDB === 'undefined') return null;
    const value = await inDb<ArrayBuffer | undefined>('readonly', (store) => store.get(storedKey(file)) as IDBRequest<ArrayBuffer | undefined>);
    return value ? new Uint8Array(value) : null;
  } catch {
    return null;
  }
};

const writeStored = async (file: HostedFile, bytes: Uint8Array) => {
  try {
    if (hasCaches()) {
      await (await caches.open(MODEL_CACHE)).put(storedKey(file), new Response(bytes as BodyInit, { headers: { 'content-type': 'application/octet-stream' } }));
      return;
    }
  } catch { /* Cache Storage refused (no room, or not offered here): IndexedDB. */ }
  await inDb('readwrite', (store) => store.put(bytes.slice().buffer, storedKey(file)));
};

const hasStored = async (file: HostedFile) => {
  try {
    if (hasCaches() && await caches.has(MODEL_CACHE) && await (await caches.open(MODEL_CACHE)).match(storedKey(file))) return true;
  } catch { /* fall through */ }
  try {
    return typeof indexedDB !== 'undefined' && (await inDb<number>('readonly', (store) => store.count(storedKey(file)))) > 0;
  } catch {
    return false;
  }
};

/** True when both files are on the device (not checked byte by byte: loadDetectorFiles does that). */
export const isDetectorStored = async () => (await Promise.all(FILES.map(hasStored))).every(Boolean);

/** The space the stored detector takes. */
export const STORED_DETECTOR_BYTES = DETECTOR_DOWNLOAD_BYTES;

export const removeDetector = async () => {
  if (hasCaches()) await caches.delete(MODEL_CACHE);
  if (typeof indexedDB !== 'undefined') {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(DB_NAME);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
      // Another tab holds it open: it goes when that tab closes it.
      request.onblocked = () => resolve();
    });
  }
};

export interface DetectorFiles { model: ArrayBuffer; runtime: ArrayBuffer }

const checked = async (file: HostedFile, bytes: Uint8Array) => {
  const plain = await unzip(bytes);
  if (await sha256(plain) !== file.sha256) throw new Error('detector file failed its check');
  return plain;
};

/** The stored files, unzipped and checked; null when they are missing or damaged (then they are removed). */
export const loadDetectorFiles = async (): Promise<DetectorFiles | null> => {
  const stored = await Promise.all(FILES.map(readStored));
  if (stored.some((bytes) => !bytes)) return null;
  try {
    const [runtime, model] = await Promise.all(FILES.map((file, index) => checked(file, stored[index]!)));
    return { runtime: runtime.slice().buffer, model: model.slice().buffer };
  } catch {
    await removeDetector().catch(() => undefined);
    return null;
  }
};

/** Downloads, checks and stores both files. `onProgress` gets bytes so far and the total. */
export const downloadDetector = async (onProgress: (loaded: number, total: number) => void, signal?: AbortSignal): Promise<DetectorFiles> => {
  let loaded = 0;
  const plain: Uint8Array[] = [];
  const raw: Uint8Array[] = [];
  for (const file of FILES) {
    const response = await fetch(new URL(file.path, modelBase()).href, { signal, credentials: 'omit', cache: 'no-store' });
    if (!response.ok || !response.body) throw new Error(`detector download failed (${response.status})`);
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
      loaded += value.length;
      onProgress(Math.min(loaded, DETECTOR_DOWNLOAD_BYTES), DETECTOR_DOWNLOAD_BYTES);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    raw.push(bytes);
    plain.push(await checked(file, bytes));
  }
  signal?.throwIfAborted();
  await Promise.all(FILES.map((file, index) => writeStored(file, raw[index])));
  return { runtime: plain[0].slice().buffer, model: plain[1].slice().buffer };
};

/* ----------------------------------------------------------- Running --- */

export interface Detector {
  detect(picture: { pixels: Uint8ClampedArray; width: number; height: number }, turn: Turn): Promise<ModelBox[]>;
  /** Ends the worker and frees its memory. */
  close(): void;
}

/** Starts the worker and loads the detector into it. Rejects when the device cannot load it (memory, WebAssembly). */
export const startDetector = (files: DetectorFiles): Promise<Detector> => new Promise((resolve, reject) => {
  const worker = new Worker(new URL('./formFieldModelWorker.ts', import.meta.url), { type: 'module' });
  const waiting = new Map<number, { resolve: (boxes: ModelBox[]) => void; reject: (error: Error) => void }>();
  let ready = false;
  let next = 1;
  const fail = (error: Error) => {
    worker.terminate();
    if (!ready) reject(error);
    for (const job of waiting.values()) job.reject(error);
    waiting.clear();
  };
  // A worker that runs out of memory dies with an error event and no message.
  worker.onerror = (event) => { event.preventDefault(); fail(new Error(event.message || 'detector worker stopped')); };
  worker.onmessage = ({ data }: MessageEvent<ModelReply>) => {
    if (data.type === 'ready') {
      ready = true;
      resolve({
        detect: (picture, turn) => new Promise<ModelBox[]>((done, failed) => {
          const id = next++;
          waiting.set(id, { resolve: done, reject: failed });
          const request: ModelRequest = { type: 'detect', id, pixels: picture.pixels, width: picture.width, height: picture.height, turn };
          worker.postMessage(request, [picture.pixels.buffer]);
        }),
        close: () => fail(new Error('detector closed')),
      });
      return;
    }
    if (data.type === 'boxes') {
      waiting.get(data.id)?.resolve(data.boxes);
      waiting.delete(data.id);
      return;
    }
    if (data.id === undefined) fail(new Error(data.message));
    else { waiting.get(data.id)?.reject(new Error(data.message)); waiting.delete(data.id); }
  };
  const load: ModelRequest = { type: 'load', model: files.model, runtime: files.runtime };
  worker.postMessage(load, [files.model, files.runtime]);
});
