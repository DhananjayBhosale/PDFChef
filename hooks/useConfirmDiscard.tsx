import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../services/i18n/core.ts';
import { ConfirmSheet } from '../components/UI/Primitives';

/**
 * Asks before throwing away unsaved work, in the app's own sheet. On iOS, `window.confirm`
 * is drawn by Capacitor with fixed English "Cancel" and "Ok" buttons; this one says "Discard".
 */
export const useDiscardPrompt = (options: {
  readonly title?: string;
  /**
   * Offers Save as the main way out. Resolves true when everything was saved: only then does the
   * prompt go on to leave. Otherwise the sheet closes and the work and the save's message stay.
   */
  readonly save?: () => Promise<boolean>;
} = {}): {
  /** Asks; `words` replaces the title and the "Discard" button for this question only. A new ask replaces an open one. */
  ask: (discard: () => void, keep?: () => void, words?: PromptWords) => void;
  /** Closes the question without either answer (what it asked about is gone). */
  close: () => void;
  sheet: React.ReactNode;
} => {
  const [pending, setPending] = useState<{ discard: () => void; keep?: () => void; words?: PromptWords } | null>(null);
  const ask = useCallback((discard: () => void, keep?: () => void, words?: PromptWords) => setPending({ discard, keep, words }), []);
  const close = useCallback(() => setPending(null), []);
  const save = options.save;
  const sheet = (
    <ConfirmSheet
      open={pending !== null}
      title={pending?.words?.title ?? options.title ?? t('edit-pdf.discard.your.unsaved.edits.1575c6')}
      description=""
      confirmLabel={pending?.words?.confirmLabel ?? t('edit-pdf.discard.eb1a70')}
      onConfirm={() => {
        setPending(null);
        pending?.discard();
      }}
      onCancel={() => {
        setPending(null);
        pending?.keep?.();
      }}
      keepLabel={save ? t('edit-pdf.save.1509f5') : undefined}
      confirmTone={pending?.words?.tone}
      onKeep={save ? async () => {
        const saved = await save();
        setPending(null);
        if (saved) pending?.discard();
        else pending?.keep?.();
      } : undefined}
    />
  );
  return { ask, close, sheet };
};

/** A question's own words in place of the prompt's title and its "Discard" button. */
export interface PromptWords { readonly title: string; readonly confirmLabel: string; readonly tone?: 'destructive' | 'primary' }

/**
 * A yes/no question in the app's own sheet, in place of `window.confirm`. `ask` resolves true only
 * when the person confirms; Cancel, `cancel()`, a newer question and leaving the screen resolve false.
 * Render the returned sheet.
 */
export const useQuestion = () => {
  const { ask: prompt, close, sheet } = useDiscardPrompt();
  const waiting = useRef<((yes: boolean) => void) | null>(null);
  const answer = useCallback((yes: boolean) => {
    const resolve = waiting.current;
    waiting.current = null;
    resolve?.(yes);
  }, []);
  const ask = useCallback((title: string, confirmLabel: string) => new Promise<boolean>((resolve) => {
    answer(false);
    waiting.current = resolve;
    prompt(() => answer(true), () => answer(false), { title, confirmLabel, tone: 'primary' });
  }), [answer, prompt]);
  const cancel = useCallback(() => { close(); answer(false); }, [answer, close]);
  useEffect(() => () => answer(false), [answer]);
  return { ask, cancel, sheet };
};

type LeaveGuard = { active: boolean; ask?: (leave: () => void, stay: () => void) => void };
const guards: LeaveGuard[] = [];

/**
 * Marks that the tool will ask before leaving its own unsaved work ("Discard your unsaved edits?")
 * while `active`. The tool screen holds the app's one navigation blocker (React Router honours only
 * the last one registered): it asks through `ask` when a guard is active, and the tool screen's own
 * leave question stands aside, so nobody is asked twice.
 */
export const useLeaveGuarded = (active: boolean, ask?: LeaveGuard['ask']) => {
  const guard = useRef<LeaveGuard>({ active, ask });
  useEffect(() => {
    const own = guard.current;
    guards.push(own);
    return () => { guards.splice(guards.indexOf(own), 1); own.active = false; };
  }, []);
  // Before passive effects: the tool screen (a child) reads it in its own effects in the same
  // commit, e.g. when a job ends and saves the work together.
  useLayoutEffect(() => {
    guard.current.active = active;
    guard.current.ask = ask;
  }, [active, ask]);
};

/** True while a tool's own guard will ask before leaving. */
export const leaveGuarded = () => guards.some((guard) => guard.active);

/** The guard that asks for the tool, the latest active one. */
export const activeLeaveGuard = () => [...guards].reverse().find((guard) => guard.active && guard.ask) ?? null;

/** Ask before Back or a link leaves work that has not been saved, as Edit PDF does. Render the returned sheet. */
export const useConfirmDiscard = (unsaved: boolean): React.ReactNode => {
  const { ask, sheet } = useDiscardPrompt();
  useLeaveGuarded(unsaved, ask);
  return sheet;
};
