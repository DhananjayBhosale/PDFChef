/**
 * `localStorage` that never throws. Safari with "Block All Cookies" throws on every access, and a
 * full store throws on a write (review C-34 / F-8). A value that cannot be stored is kept in memory
 * for this session, so the app still behaves as chosen until it closes.
 */
const memory = new Map<string, string>();

const store = (): Storage | null => {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
};

export const readStored = (key: string): string | null => {
  // Only a value the store refused is kept here, so it is newer than anything the store holds.
  const unsaved = memory.get(key);
  if (unsaved !== undefined) return unsaved;
  try {
    const value = store()?.getItem(key) ?? null;
    if (value !== null) return value;
  } catch {
    // Blocked: fall through to this session's copy.
  }
  return memory.get(key) ?? null;
};

/** True when the value reached the browser's store, false when only this session keeps it. */
export const writeStored = (key: string, value: string): boolean => {
  memory.set(key, value);
  try {
    const target = store();
    if (!target) return false;
    target.setItem(key, value);
    memory.delete(key);
    return true;
  } catch {
    return false;
  }
};

export const removeStored = (key: string): void => {
  memory.delete(key);
  try {
    store()?.removeItem(key);
  } catch {
    // Nothing kept that could be removed.
  }
};
