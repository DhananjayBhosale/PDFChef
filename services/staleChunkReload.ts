/**
 * A new website release deletes the files a page that is still open asks for, so opening a tool
 * then fails to load its code. The page reloads once to get the new files (review C-6). A second
 * failure within a minute is a real error and shows the error screen instead of looping.
 */
const RELOAD_KEY = 'pdf-chef-stale-chunk-reload';
const RELOAD_WINDOW_MS = 60_000;
const FILE_LOST_KEY = 'pdf-chef-reload-lost-file';

export const looksLikeStaleChunk = (error: unknown): boolean => {
  const message = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? '');
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|ChunkLoadError/i.test(message);
};

export const reloadOnceForStaleChunk = (
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = (() => { try { return window.sessionStorage; } catch { return null; } })(),
  reload: () => void = () => window.location.reload(),
  now = Date.now(),
): boolean => {
  try {
    const last = Number(storage?.getItem(RELOAD_KEY) ?? 0);
    if (now - last < RELOAD_WINDOW_MS) return false;
    storage?.setItem(RELOAD_KEY, String(now));
  } catch {
    // Without storage a reload could repeat forever, so the error screen is shown instead.
    return false;
  }
  if (!storage) return false;
  reload();
  return true;
};

/** The reload drops a file that was already chosen, so the drop zone says so once. */
export const noteFileLostToReload = () => {
  try { window.sessionStorage.setItem(FILE_LOST_KEY, window.location.pathname); } catch { /* no reload without storage either */ }
};
export const fileLostToReload = (): boolean => {
  try { return window.sessionStorage.getItem(FILE_LOST_KEY) === window.location.pathname; } catch { return false; }
};
export const forgetFileLostToReload = () => {
  try { window.sessionStorage.removeItem(FILE_LOST_KEY); } catch { /* nothing was noted */ }
};
