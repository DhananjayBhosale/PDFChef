/**
 * Which tool screen is showing, so a job's result reaches only the screen that started it.
 *
 * A file shared into the tool that is already open starts a new screen on the same path
 * (services/toolScreenKey.ts). A job the old screen started keeps running unless the tool stops
 * it, and its result used to arrive on the new screen looking like the new file's result: ten
 * tools (Delete Pages, Flatten, Metadata, Page Numbers, Reorder, Repair, Rotate, Protect, Unlock,
 * Watermark) and, on Android, any tool whose save was still being written.
 *
 * Every screen gets its own id. A tool passes the screen it runs on to `downloadBlob`, which drops
 * the result if that tool now shows another file; a result whose save had already started is kept
 * only as the earlier file's result (OutputCenter).
 */
export interface ToolScreen {
  readonly id: number;
  readonly path: string;
}

let nextId = 1;
let shown: ToolScreen = { id: 0, path: '' };

/** A new screen for `path`. It counts as showing once `showToolScreen` runs. */
export const newToolScreen = (path: string): ToolScreen => ({ id: nextId++, path });

export const showToolScreen = (screen: ToolScreen) => { shown = screen; };

export const shownToolScreen = (): ToolScreen => shown;

/**
 * True when `screen` was replaced by a newer screen of the same tool: a new file was handed to
 * that tool. A screen left for Home or another tool is not replaced, so its result still arrives
 * as before, as that tool's result.
 */
export const replacedOnItsTool = (screen: ToolScreen | undefined | null): boolean =>
  Boolean(screen && screen.id !== shown.id && screen.path === shown.path);
