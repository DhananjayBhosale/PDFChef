import type { PixelJob, PixelReply, PixelRequest, PixelResults } from './pixelJobs.ts';

/**
 * A few workers for pixel work (`pixelJobs.ts`).
 *
 * `canvas.toBlob` writes a JPEG or PNG only while the main thread is idle, and an app that draws page
 * after page never is: four page pictures took 57 ms, of which about 10 were work. Android's WebView
 * could leave it waiting for good, so the phone apps wrote every picture on the main thread, with
 * the screen frozen meanwhile. A worker writes it at once, next to the others.
 *
 * Where there are no such workers, or one fails, `runPixelJob` answers null and the caller does the
 * work itself, as before.
 */

/** Each worker holds a picture or two in memory, so a phone gets two and a computer up to six. */
const workerLimit = () => {
  const cores = navigator.hardwareConcurrency || 2;
  const small = window.matchMedia?.('(pointer: coarse)').matches;
  return Math.max(1, Math.min(small ? 2 : 6, cores - 1));
};
/** Nothing takes near this long: a job still out then sits in a worker that hangs or was ended by the system. */
const STUCK_MS: Record<PixelJob['kind'], number> = { encode: 10_000, inks: 10_000, shrink: 30_000, png: 30_000 };
/** An app that comes back from the background finds its timers due before its workers could answer. */
const GRACE_MS = 5_000;
/** The workers end this long after the last job. */
const IDLE_MS = 15_000;

interface Member { worker: Worker; jobs: Map<number, (reply: PixelReply | null) => void> }

let members: Member[] = [];
let lastId = 0;
let unusable = false;
let idle: ReturnType<typeof setTimeout> | undefined;

/** Ends every worker. Jobs still out answer null, so their callers do the work themselves. */
const endAll = () => {
  const ending = members;
  members = [];
  for (const { worker, jobs } of ending) {
    worker.terminate();
    jobs.forEach((answer) => answer(null));
  }
};

const giveUp = () => {
  unusable = true;
  endAll();
};

const hire = (): Member => {
  const worker = new Worker(new URL('./pixelWorker.ts', import.meta.url), { type: 'module' });
  const jobs: Member['jobs'] = new Map();
  worker.onmessage = ({ data }: MessageEvent<PixelReply>) => jobs.get(data.id)?.(data);
  worker.onerror = giveUp;
  worker.onmessageerror = giveUp;
  const member = { worker, jobs };
  members.push(member);
  return member;
};

const supported = () => !unusable && typeof Worker === 'function' && typeof OffscreenCanvas === 'function'
  && typeof createImageBitmap === 'function' && 'convertToBlob' in OffscreenCanvas.prototype;

/** How many jobs run at once; 1 where the caller does the work itself. */
export const pixelJobsAtOnce = () => (supported() ? workerLimit() : 1);

/** Pictures being made hold about 12 bytes a pixel. Together they stay under this for each worker. */
const PIXELS_PER_WORKER = 6_000_000;
let pixelsHeld = 0;
const queue: Array<{ pixels: number; start: () => void }> = [];
const admit = () => {
  while (queue.length && (pixelsHeld === 0 || pixelsHeld + queue[0].pixels <= workerLimit() * PIXELS_PER_WORKER)) {
    const { pixels, start } = queue.shift()!;
    pixelsHeld += pixels;
    start();
  }
};

/**
 * Waits until a picture of `pixels` fits in memory beside the ones being made, first come first
 * served. One alone always fits. Call the answer, one time, when its canvas is let go.
 */
export const holdPixels = async (size: number): Promise<() => void> => {
  // Whole numbers only: A4's 595.28 x 841.89 added and taken away again leaves a rest, never 0, and a
  // size that is not a number (making the picture says what is wrong) does too. Either would keep
  // everyone after it waiting for ever.
  const pixels = Number.isFinite(size) ? Math.ceil(size) : 0;
  await new Promise<void>((start) => { queue.push({ pixels, start }); admit(); });
  return () => {
    pixelsHeld -= pixels;
    admit();
  };
};

/** Runs a job in a worker. Null: do it here instead. */
export const runPixelJob = async <K extends PixelJob['kind']>(
  job: Extract<PixelJob, { kind: K }>,
  transfer: Transferable[] = [],
): Promise<PixelResults[K] | null> => {
  if (!supported()) return null;
  try {
    clearTimeout(idle);
    const free = members.find(({ jobs }) => jobs.size === 0);
    const member = free ?? (members.length < workerLimit() ? hire() : members.reduce((least, next) => (next.jobs.size < least.jobs.size ? next : least)));
    const id = lastId += 1;
    const reply = await new Promise<PixelReply | null>((resolve) => {
      let stuck = setTimeout(() => { stuck = setTimeout(giveUp, GRACE_MS); }, STUCK_MS[job.kind]);
      member.jobs.set(id, (answer) => {
        clearTimeout(stuck);
        member.jobs.delete(id);
        resolve(answer);
      });
      member.worker.postMessage({ id, job } satisfies PixelRequest, transfer);
    });
    return reply && 'result' in reply ? reply.result as PixelResults[K] : null;
  } catch {
    // No worker could be started, or the picture could not be handed over.
    return null;
  } finally {
    clearTimeout(idle);
    if (members.length && members.every(({ jobs }) => jobs.size === 0)) idle = setTimeout(endAll, IDLE_MS);
  }
};

/** The canvas as a picture file, written by a worker. Null: write it here instead. */
export const encodeInWorker = async (canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> => {
  if (!supported()) return null;
  const picture = await createImageBitmap(canvas).catch(() => null);
  if (!picture) return null;
  const blob = await runPixelJob<'encode'>({ kind: 'encode', picture, type, quality }, [picture]);
  picture.close();
  return blob;
};
