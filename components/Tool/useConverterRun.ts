import { useEffect, useRef, useState } from 'react';
import { localizeError } from '../../services/i18n/errors.ts';
import type { ProcessingStatus } from '../../types';

/** `refused`: the file itself cannot be converted, so Try again would only fail again. */
type ConverterStatus = ProcessingStatus & { refused?: boolean };

const idle = (): ConverterStatus => ({ isProcessing: false, progress: 0, message: '' });

/**
 * The run cycle the four document converters share: choose a file, convert, cancel, start over.
 * A choice, a run or a cancel ends the one before it, and what was ended changes nothing any more.
 */
export const useConverterRun = (refusal: (error: unknown) => boolean) => {
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState(idle);
  const turn = useRef(0);
  useEffect(() => () => { turn.current += 1; }, []);

  /** Ends whatever was going on, and answers whether the new turn still stands. */
  const next = () => {
    const mine = turn.current += 1;
    return () => turn.current === mine;
  };
  const show = (chosen: File | null) => { setFile(chosen); setStatus(idle()); };
  const fail = (error: string, refused = false) => setStatus({ ...idle(), error, refused });

  return {
    file,
    status,
    fail,
    /** The error of an action beside the main one. */
    failWith: (message: string, error: unknown) => fail(message, refusal(error)),
    /** Shows the file at once. */
    choose: (chosen: File) => { next(); show(chosen); },
    /** Shows the file when `check` says yes; otherwise the drop zone keeps the refusal. */
    chooseChecked: (chosen: File, check: (file: File) => Promise<boolean>, error: string) => {
      const stands = next();
      void check(chosen).catch(() => true).then((ok) => {
        if (!stands()) return;
        if (ok) show(chosen);
        else fail(error);
      });
    },
    /** `job` reports its steps and answers with what saves the result and says so. */
    run: async (opening: string, failed: string, job: (step: (progress: number, message: string) => void) => Promise<() => string>) => {
      const stands = next();
      const step = (progress: number, message: string) => {
        if (!stands()) throw new DOMException('cancelled', 'AbortError');
        setStatus({ isProcessing: true, progress, message });
      };
      step(5, opening);
      try {
        const save = await job(step);
        if (stands()) setStatus({ isProcessing: false, progress: 100, message: save() });
      } catch (error) {
        if (!stands()) return;
        fail(error instanceof Error && error.message ? localizeError(error) : failed, refusal(error));
      }
    },
    cancel: (message: string) => { next(); setStatus({ ...idle(), message }); },
    chooseAnother: () => { next(); show(null); },
  };
};
