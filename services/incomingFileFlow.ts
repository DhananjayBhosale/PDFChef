/**
 * A PDF another app hands to PDF Chef (share sheet, Open with, Open in, Mail) on its way to the
 * reader or a tool. The first-run "Before you start" sheet waits until none is left, so it never
 * opens on top of that file (owner, 11 Dec 2026: "Wait until the shared file is done").
 */
let opening = 0;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

/** Marks one incoming file as being opened. Call the returned function once it is done; later calls do nothing. */
export const beginIncomingFile = (): (() => void) => {
  opening += 1;
  changed();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    opening -= 1;
    changed();
  };
};

export const incomingFileOpening = (): boolean => opening > 0;

export const subscribeIncomingFile = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/**
 * How long an app launch keeps "Before you start" back for a file another app handed over. Such a
 * file reaches the page a moment after launch (Android delivers the tool chosen in its reader once
 * the page listens; iOS peeks its Open-in inbox), and it then holds the sheet back itself.
 */
export const INCOMING_FILE_SETTLE_MS = 1000;

/**
 * Whether "Before you start" may be on screen: on Home only, never while an incoming file is being
 * opened, and never stacked on another dialog. Once it is up it stays while that holds, since its
 * own sheet is a dialog too.
 */
export const firstRunSheetMayShow = (state: {
  pathname: string;
  incomingFile: boolean;
  otherDialogOpen: boolean;
  shown: boolean;
}): boolean => state.pathname === '/' && !state.incomingFile && (state.shown || !state.otherDialogOpen);
