import { AlertTriangle, X } from 'lucide-react';
import { t } from '../../services/i18n/core.ts';
import { useI18n } from '../../services/i18n/react';
import type { IncomingPdfRejection } from '../../services/platform/android/androidDocuments';

/** 'failed' is a copy that arrived but would not open; the rest are files the phone refused. */
export type IncomingNotice = 'failed' | IncomingPdfRejection;

const noticeText = (notice: IncomingNotice) => {
  if (notice === 'tooLarge') return t("android-incoming-pdf-handler.this.pdf.is.too.large.to.open.080096");
  if (notice === 'notPdf') return t('error.pdfNotPdf');
  if (notice === 'other') return t("android-incoming-pdf-handler.this.file.could.not.be.opened.bf6e8b");
  return t("android-incoming-pdf-handler.the.incoming.pdf.could.not.be.opened.9b5b95");
};

/** A PDF from another app that did not open, on Android and iOS alike. */
export const IncomingPdfNotice = ({ notice, onDismiss }: {
  notice: IncomingNotice | null;
  onDismiss: () => void;
}) => {
  useI18n();
  if (!notice) return null;
  // The app's danger line: icon, sentence and a close button in one row (ui14 PDF-F-352).
  return <div role="alert" className="fixed left-4 right-4 top-[calc(0.75rem+env(safe-area-inset-top))] z-[200] flex items-center gap-2 rounded-[var(--radius-panel)] border border-[var(--status-danger-text)] bg-[var(--status-danger-quiet)] py-1 pe-1 ps-3 text-sm font-medium text-[var(--status-danger-text)] shadow-lg">
    <AlertTriangle aria-hidden size={18} className="shrink-0" />
    <p className="min-w-0 flex-1">{noticeText(notice)}</p>
    <button type="button" onClick={onDismiss} aria-label={t("android-incoming-pdf-handler.dismiss.48845b")} className="chef-pressable grid size-11 shrink-0 place-items-center rounded-[var(--radius-control)]">
      <X aria-hidden size={18} />
    </button>
  </div>;
};
