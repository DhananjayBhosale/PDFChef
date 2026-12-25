/**
 * Signatures kept on this device for the next document (Play review, 10 Dec 2026: "save their
 * digital signature so that they do not have to sign every PDF document repeatedly").
 *
 * Kept in this browser's (or app web view's) IndexedDB, in a database of its own, and nowhere
 * else: never uploaded, never in a backup the app makes, removed with the app's data. Each one is
 * the finished stamp: a trimmed PNG with a clear background, so placing it again needs no work.
 * Where IndexedDB is unavailable (some private windows) the list lives for this session only. Once
 * it has opened, a failed save or delete is reported instead, and the stored ones stay in use.
 */

export type SavedSignatureSource = 'draw' | 'type' | 'image';

export interface SavedSignature {
  id: string;
  /** A PNG data URL with a transparent background, already trimmed to the ink. */
  dataUrl: string;
  width: number;
  height: number;
  source: SavedSignatureSource;
  createdAt: number;
}

/** Enough for a full name, initials and a couple of variants; a list longer than this is clutter. */
export const MAX_SAVED_SIGNATURES = 12;
export const SIGNATURES_CHANGED_EVENT = 'pdfchef:signatures-changed';

const DB_NAME = 'pdfchef-signatures';
const DB_VERSION = 1;
const STORE = 'signatures';

export class SignatureLibraryFullError extends Error {
  constructor() {
    super('signature-library-full');
    this.name = 'SignatureLibraryFullError';
  }
}

/** Signatures saved while the browser had no IndexedDB (or refused it). None of them is on the disk. */
const memory = new Map<string, SavedSignature>();
let diskOpened = false;

const openDb = (): Promise<IDBDatabase> => new Promise((resolve, reject) => {
  if (typeof indexedDB === 'undefined') {
    reject(new Error('indexeddb-unavailable'));
    return;
  }
  let request: IDBOpenDBRequest;
  try {
    request = indexedDB.open(DB_NAME, DB_VERSION);
  } catch (error) {
    reject(error);
    return;
  }
  request.onupgradeneeded = () => {
    const db = request.result;
    if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
  };
  request.onsuccess = () => { diskOpened = true; resolve(request.result); };
  request.onerror = () => reject(request.error ?? new Error('indexeddb-open-failed'));
  request.onblocked = () => reject(new Error('indexeddb-blocked'));
});

const withStore = async <T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest | void): Promise<T | undefined> => {
  const db = await openDb();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = run(transaction.objectStore(STORE));
      let value: T | undefined;
      if (request) request.onsuccess = () => { value = request.result as T; };
      transaction.oncomplete = () => resolve(value);
      transaction.onerror = () => reject(transaction.error ?? new Error('indexeddb-failed'));
      transaction.onabort = () => reject(transaction.error ?? new Error('indexeddb-aborted'));
    });
  } finally {
    db.close();
  }
};

const isSaved = (value: unknown): value is SavedSignature => {
  const item = value as SavedSignature | null;
  return !!item && typeof item.id === 'string' && typeof item.dataUrl === 'string'
    && item.dataUrl.startsWith('data:image/png') && Number.isFinite(item.createdAt);
};

const tell = () => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SIGNATURES_CHANGED_EVENT));
};

/** Newest first. Throws when signatures that may be stored cannot be read. */
export const listSavedSignatures = async (): Promise<SavedSignature[]> => {
  let stored: SavedSignature[] = [];
  try {
    stored = ((await withStore<unknown[]>('readonly', (store) => store.getAll())) ?? []).filter(isSaved);
  } catch (error) {
    if (diskOpened) throw error;
  }
  return [...stored, ...memory.values()].sort((left, right) => right.createdAt - left.createdAt);
};

const makeId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto
  ? crypto.randomUUID()
  : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/**
 * Keeps a finished stamp. The same picture saved twice is kept once (the earlier one comes back).
 * Throws SignatureLibraryFullError when the list is full, and any other error when it was not stored.
 */
export const saveSignature = async (
  stamp: Pick<SavedSignature, 'dataUrl' | 'width' | 'height' | 'source'>,
): Promise<SavedSignature> => {
  const current = await listSavedSignatures();
  const same = current.find((item) => item.dataUrl === stamp.dataUrl);
  if (same) return same;
  if (current.length >= MAX_SAVED_SIGNATURES) throw new SignatureLibraryFullError();
  const record: SavedSignature = { ...stamp, id: makeId(), createdAt: Date.now() };
  if (diskOpened) await withStore('readwrite', (store) => { store.put(record); });
  else memory.set(record.id, record);
  tell();
  return record;
};

/** Throws when the signature is still on the disk. */
export const deleteSavedSignature = async (id: string): Promise<void> => {
  if (!memory.delete(id)) await withStore('readwrite', (store) => { store.delete(id); });
  tell();
};

/** Throws when signatures may still be on the disk. */
export const clearSavedSignatures = async (): Promise<void> => {
  memory.clear();
  try {
    if (typeof indexedDB !== 'undefined') await withStore('readwrite', (store) => { store.clear(); });
  } finally {
    tell();
  }
};
