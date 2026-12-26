/**
 * Maps items a few at a time instead of all at once, keeping the results in input order.
 *
 * Decoding every picked photo together is what runs a phone out of memory; two at a time keeps
 * the pipeline busy without holding every decoded image at once.
 */
export const mapWithConcurrency = async <Input, Output>(
  items: Input[],
  concurrency: number,
  mapper: (item: Input, index: number) => Promise<Output>,
): Promise<Output[]> => {
  const results = new Array<Output>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
};

/**
 * Makes `count` things, up to `atOnce` together, and hands them over in order as they are ready. When
 * one fails or the caller stops, what already started is waited for, so nothing runs on behind it.
 */
export async function* inOrder<Output>(count: number, atOnce: number, make: (index: number) => Promise<Output>): AsyncGenerator<Output, undefined, undefined> {
  const running: Array<Promise<Output>> = [];
  let next = 0;
  try {
    while (next < count || running.length) {
      while (next < count && running.length < atOnce) {
        const started = make(next);
        // Reported when its turn comes; until then it is not an unhandled failure.
        started.catch(() => undefined);
        running.push(started);
        next += 1;
      }
      yield await running[0];
      running.shift();
    }
  } finally {
    await Promise.allSettled(running);
  }
}
