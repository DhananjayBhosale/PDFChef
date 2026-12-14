import { t } from '../../services/i18n/core.ts';
import { useI18n } from '../../services/i18n/react';
import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, X } from 'lucide-react';
import { useOpenedPdf } from '../../hooks/useOpenedPdf';
import { useWorkspacePlatform } from '../../hooks/useWorkspaceRuntime';
import { AndroidDocumentsClient, isAndroidDocumentsAvailable, type IncomingPdfRejection } from '../../services/platform/android/androidDocuments';
import { openIncomingAndroidPdf } from '../../services/platform/android/openIncomingPdf';
import { announceRecordsChanged } from '../../services/workspace';
import { beginIncomingFile } from '../../services/incomingFileFlow';
import { handOverOpenedPdf } from '../../services/toolScreenKey';

/** 'failed' is a copy that arrived but would not open; the rest are files Android refused. */
type IncomingNotice = 'failed' | IncomingPdfRejection;

const noticeText = (notice: IncomingNotice) => {
  if (notice === 'tooLarge') return t("android-incoming-pdf-handler.this.pdf.is.too.large.to.open.080096");
  if (notice === 'notPdf') return t('error.pdfNotPdf');
  if (notice === 'other') return t("android-incoming-pdf-handler.this.file.could.not.be.opened.bf6e8b");
  return t("android-incoming-pdf-handler.the.incoming.pdf.could.not.be.opened.9b5b95");
};

export const AndroidIncomingPdfHandler = () => {
  useI18n();
  const platform = useWorkspacePlatform();
  const navigate = useNavigate();
  const { setOpenedPdfFile } = useOpenedPdf();
  const openFile = useRef(setOpenedPdfFile);
  openFile.current = setOpenedPdfFile;
  const [notice, setNotice] = useState<IncomingNotice | null>(null);

  useEffect(() => {
    if (!isAndroidDocumentsAvailable()) return;
    let disposed = false;
    let queue = Promise.resolve();
    const client = new AndroidDocumentsClient();
    // Without this, "Open with PDF Chef" on a file Android refused seemed to do nothing.
    const rejected = client.addIncomingPdfRejectedListener(reason => {
      if (!disposed) setNotice(reason);
    });
    // The PDF was opened from another app straight in the native reader; this is the tool
    // the person then chose there.
    const listener = client.addIncomingPdfListener((ref, toolPath) => {
      // "Before you start" waits until this file is open in its tool.
      const done = beginIncomingFile();
      queue = queue.catch(() => undefined).then(async () => {
        try {
          if (disposed) return;
          setNotice(null);
          // The handed-over copy is already a Recent row; a Recent screen that is open now shows it.
          announceRecordsChanged();
          await openIncomingAndroidPdf(platform, ref, toolPath, (file, path) => {
            if (disposed) return;
            const opened = openFile.current(file);
            navigate(path, handOverOpenedPdf(window.location.pathname, path, opened.id));
          });
        } catch {
          if (!disposed) setNotice('failed');
        } finally {
          done();
        }
      });
    });
    void listener.catch(() => { if (!disposed) setNotice('failed'); });
    void rejected.catch(() => undefined);
    return () => {
      disposed = true;
      void listener.then(remove => remove()).catch(() => undefined);
      void rejected.then(remove => remove()).catch(() => undefined);
    };
  }, [navigate, platform]);

  if (!notice) return null;
  // The app's danger line: icon, sentence and a close button in one row (ui14 PDF-F-352).
  return <div role="alert" className="fixed left-4 right-4 top-[calc(0.75rem+env(safe-area-inset-top))] z-[200] flex items-center gap-2 rounded-[var(--radius-panel)] border border-[var(--status-danger-text)] bg-[var(--status-danger-quiet)] py-1 pe-1 ps-3 text-sm font-medium text-[var(--status-danger-text)] shadow-lg">
    <AlertTriangle aria-hidden size={18} className="shrink-0" />
    <p className="min-w-0 flex-1">{noticeText(notice)}</p>
    <button type="button" onClick={() => setNotice(null)} aria-label={t("android-incoming-pdf-handler.dismiss.48845b")} className="chef-pressable grid size-11 shrink-0 place-items-center rounded-[var(--radius-control)]">
      <X aria-hidden size={18} />
    </button>
  </div>;
};
