/** Each tool's screen is its own file. It starts to load as the finger touches the tool, not after the tap. */
const loaders = new Map<string, () => Promise<unknown>>();

export const screenLoader = <T>(path: string, load: () => Promise<T>): (() => Promise<T>) => {
  loaders.set(path, load);
  return load;
};

export const loadScreenEarly = (path: string): void => {
  // Offline with nothing stored, a failed load asks for a new page (index.tsx): that is for the tap itself.
  if (navigator.onLine === false) return;
  void loaders.get(path)?.().catch(() => undefined);
};
