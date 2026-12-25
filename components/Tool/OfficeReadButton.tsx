import React, { Suspense, useEffect, useRef, useState } from 'react';
import { BookOpen, Loader2 } from 'lucide-react';
import { t } from '../../services/i18n/core.ts';
import { localizeError } from '../../services/i18n/errors.ts';
import { useI18n } from '../../services/i18n/react';

const PDFPreviewModal = React.lazy(() => import('../UI/PDFPreviewModal').then((module) => ({ default: module.PDFPreviewModal })));

/**
 * Read a Word, Excel or PowerPoint file without saving anything (reviews, Nov–Dec 2026: "add excel
 * and ms word opening files", "word document, ppt and excel reader too in same app"). The file is
 * turned into a PDF in memory and its pages shown over the tool; Save PDF beside it keeps it.
 */
export const OfficeReadButton: React.FC<{
  file: File;
  disabled?: boolean;
  /** The PDF in memory; the Office tools pass their own converter (PowerPoint keeps its page turn). */
  convert: (file: File) => Promise<File>;
  onError: (message: string, error: unknown) => void;
}> = ({ file, disabled, convert, onError }) => {
  useI18n();
  const [busy, setBusy] = useState(false);
  const [pdf, setPdf] = useState<File | null>(null);
  const run = useRef(0);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => () => { run.current += 1; }, []);
  useEffect(() => { run.current += 1; setPdf(null); setBusy(false); }, [file]);

  const read = async () => {
    const current = run.current + 1;
    run.current = current;
    setBusy(true);
    try {
      const made = await convert(file);
      if (run.current === current) setPdf(made);
    } catch (error) {
      if (run.current === current) onError(error instanceof Error && error.message ? localizeError(error) : t('office-read.failed'), error);
    } finally {
      if (run.current === current) setBusy(false);
    }
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => void read()}
        disabled={disabled || busy}
        aria-busy={busy || undefined}
        className="tk-btn chef-pressable"
      >
        {busy ? <Loader2 aria-hidden className="animate-spin" size={18} /> : <BookOpen aria-hidden size={18} />}
        <span>{t('office-read.read')}</span>
      </button>
      {pdf && (
        <Suspense fallback={null}>
          <PDFPreviewModal
            file={pdf}
            pageIndex={0}
            pageLabel={file.name}
            onClose={() => {
              setPdf(null);
              window.requestAnimationFrame(() => buttonRef.current?.focus({ preventScroll: true }));
            }}
          />
        </Suspense>
      )}
    </>
  );
};
