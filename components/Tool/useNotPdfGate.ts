import { useRef, useState } from 'react';
import { t } from '../../services/i18n/core.ts';
import { fileHasPdfHeader } from '../../services/i18n/errors.ts';

/**
 * Reads a chosen file's first bytes before the tool takes it: a file that is not a PDF stays in the
 * drop zone with one line, instead of opening a screen of controls for a page that does not exist
 * (ui14 PDF-F-094, PDF-F-164). Pass `error` to the drop zone's FileUpload.
 */
export const useNotPdfGate = (onFiles: (files: File[]) => unknown) => {
  const [error, setError] = useState<string | undefined>();
  const read = useRef(0);
  const choose = (files: File[]) => {
    read.current += 1;
    const current = read.current;
    setError(undefined);
    const first = files[0];
    if (!first) { void onFiles(files); return; }
    void fileHasPdfHeader(first).catch(() => true).then((ok) => {
      if (read.current !== current) return;
      if (ok) void onFiles(files);
      else setError(t('error.pdfNotPdf'));
    });
  };
  return { choose, error };
};
