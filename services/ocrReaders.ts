import { LOW_MEMORY_IMAGE_PIXELS, photoPixelCap } from './imageNormalization.ts';

/** What a run needs of a Tesseract worker beyond reading. */
interface Reader { terminate(): Promise<unknown> }

export interface OcrReaders<R extends Reader> {
  /** Runs `task` with a reader nobody else has. A reader that fails is dropped and another one takes the page, down to the last one. */
  read<T>(task: (reader: R) => Promise<T>): Promise<T>;
  /** Ends every reader. Pages still being read are rejected: Tesseract itself never answers for them. */
  end(): Promise<void>;
  readonly count: number;
}

/** Each reader holds the engine and a language, over 100 MB: a phone short of memory gets one, another phone two. */
export const ocrReadersFor = async (pages: number): Promise<number> => {
  const cores = navigator.hardwareConcurrency || 2;
  const memory = (navigator as { deviceMemory?: number }).deviceMemory ?? 8;
  const phone = window.matchMedia?.('(pointer: coarse)').matches || memory <= 4;
  const most = !phone ? 4 : await photoPixelCap() === LOW_MEMORY_IMAGE_PIXELS || memory < 4 ? 1 : 2;
  return Math.max(1, Math.min(pages, most, cores - 1));
};

/**
 * Starts up to `count` readers and answers as soon as the first is ready; the others join when they
 * are. One can take much longer, or fail, and the pages do not wait for it.
 */
export const startOcrReaders = async <R extends Reader>(count: number, start: () => Promise<R>): Promise<OcrReaders<R>> => {
  const ready: R[] = [];
  const free: R[] = [];
  const waiting: Array<(reader: R) => void> = [];
  const give = (reader: R) => { const next = waiting.shift(); if (next) next(reader); else free.push(reader); };
  const dismiss = (reader: R) => reader.terminate().catch(() => undefined);
  let working = 0;
  let over = false;
  let stop: (reason: unknown) => void = () => undefined;
  const ended = new Promise<never>((_, reject) => { stop = reject; });
  // Only a page being read listens.
  ended.catch(() => undefined);

  const starting = Array.from({ length: count }, () => start().then((reader) => {
    if (over) return void dismiss(reader);
    ready.push(reader);
    working += 1;
    give(reader);
  }));
  await Promise.any(starting).catch(({ errors }: AggregateError) => { throw errors[0]; });

  return {
    count,
    async read(task) {
      for (;;) {
        if (over) await ended;
        const reader = free.pop() ?? await Promise.race([new Promise<Reader>((resolve) => waiting.push(resolve as (reader: R) => void)), ended]) as R;
        try {
          const result = await Promise.race([task(reader), ended]);
          give(reader);
          return result;
        } catch (error) {
          // One that is still starting may take the page.
          if (working === 1) await Promise.race([Promise.allSettled(starting), ended.catch(() => undefined)]);
          if (over || working === 1) {
            give(reader);
            throw error;
          }
          working -= 1;
          void dismiss(reader);
        }
      }
    },
    async end() {
      if (over) return;
      over = true;
      stop(new DOMException('cancelled', 'AbortError'));
      await Promise.all(ready.map(dismiss));
    },
  };
};
