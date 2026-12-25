import { isKnownError, localizeError } from '../../services/i18n/errors.ts';
import { t, type TranslationKey } from '../../services/i18n/core.ts';
import { useI18n } from '../../services/i18n/react';
import React, { useEffect, useRef, useState } from 'react';
import { Save, Sheet } from 'lucide-react';
import { ConverterScreen } from '../Tool/ConverterScreen';
import { Sentence } from '../Tool/Sentence';
import { downloadBytes } from '../../services/pdfShared';
import { OfficeReadButton } from '../Tool/OfficeReadButton';
import { officeFileToPdf } from '../../services/officeToPdf';
import type { ProcessingStatus } from '../../types';

/** A file that is not a spreadsheet, or one with nothing in it, fails the same way again. */
const REFUSALS: readonly TranslationKey[] = ['excel-to-pdf.unreadable', 'excel-to-pdf.empty', 'excel-to-pdf.locked'];

const idleStatus = (): ProcessingStatus & { refused?: boolean } => ({ isProcessing: false, progress: 0, message: '' });

/** .xlsx, .xlsm, .xls and .csv, by name or by type (a phone's picker can drop the extension). */
export const EXCEL_ACCEPT = '.xlsx,.xlsm,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv';

const isAbortError = (error: unknown) => error instanceof Error && error.name === 'AbortError';

/**
 * Excel to PDF (reviews, Aug–Dec 2026: "add excel option", "Excel ka bhi option"). The workbook is
 * read and drawn on this device: every visible sheet, columns fitted to the page width.
 */
export const ExcelToPDF: React.FC = () => {
  useI18n();
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState(idleStatus);
  const activeRun = useRef(0);

  useEffect(() => () => {
    activeRun.current += 1;
  }, []);

  const select = (files: File[]) => {
    const selected = files[0];
    if (!selected) return;
    activeRun.current += 1;
    setFile(selected);
    setStatus(idleStatus());
  };

  const convert = async () => {
    if (!file) return;
    const runId = activeRun.current + 1;
    activeRun.current = runId;
    setStatus({ isProcessing: true, progress: 5, message: t('excel-to-pdf.opening') });
    try {
      const [{ readSpreadsheet }, { workbookToPdf }] = await Promise.all([
        import('../../services/spreadsheet'),
        import('../../services/spreadsheetPdf'),
      ]);
      const workbook = await readSpreadsheet(file, file.name);
      if (activeRun.current !== runId) return;
      const bytes = await workbookToPdf(workbook, (current, total) => {
        if (activeRun.current !== runId) throw new DOMException('cancelled', 'AbortError');
        setStatus({
          isProcessing: true,
          progress: Math.round(15 + (current / Math.max(1, total)) * 80),
          message: t('excel-to-pdf.page', { v0: current, v1: total }),
        });
      });
      if (activeRun.current !== runId) return;
      downloadBytes(bytes, `${file.name.replace(/\.(xlsx|xlsm|xls|csv)$/i, '')}.pdf`, 'application/pdf');
      setStatus({ isProcessing: false, progress: 100, message: t('excel-to-pdf.ready') });
    } catch (error) {
      if (activeRun.current !== runId || isAbortError(error)) return;
      setStatus({
        isProcessing: false,
        progress: 0,
        message: '',
        error: error instanceof Error && error.message ? localizeError(error) : t('excel-to-pdf.failed'),
        refused: isKnownError(error, REFUSALS),
      });
    }
  };

  const cancel = () => {
    activeRun.current += 1;
    setStatus({ isProcessing: false, progress: 0, message: t('word-to-pdf.conversion.cancelled.nothing.was.saved.44e2e7') });
  };

  const chooseAnother = () => {
    activeRun.current += 1;
    setFile(null);
    setStatus(idleStatus());
  };

  const title = t('tool-catalog.excelToPdf.name');

  return (
    <ConverterScreen
      title={title}
      heavyTitle={t('excel-to-pdf.heavy')}
      accept={EXCEL_ACCEPT}
      uploadLabel={t('excel-to-pdf.choose')}
      onSelect={select}
      file={file}
      icon={<Sheet aria-hidden size={18} />}
      status={status}
      sentence={(
        <Sentence
          template="excel-to-pdf.statement"
          groupLabel={t('sentence.groupLabel', { tool: title })}
          disabled={status.isProcessing}
        />
      )}
      errorTitle={status.refused ? t('word-to-pdf.there.is.nothing.to.convert.16ffb2') : t('word-to-pdf.that.did.not.work.93a203')}
      refused={Boolean(status.refused)}
      actionLabel={t('word-to-pdf.save.pdf.2462a8')}
      tryAgainLabel={t('word-to-pdf.try.again.d8b839')}
      cancelLabel={t('word-to-pdf.cancel.19766e')}
      chooseAnotherLabel={t('tool.chooseAnotherFile')}
      actionIcon={<Save aria-hidden size={18} />}
      onConvert={() => void convert()}
      onCancel={cancel}
      onChooseAnother={chooseAnother}
      secondary={file ? (
        <OfficeReadButton
          file={file}
          disabled={status.isProcessing}
          convert={(chosen) => officeFileToPdf(chosen)}
          onError={(message, error) => setStatus({ ...idleStatus(), error: message, refused: isKnownError(error, REFUSALS) })}
        />
      ) : undefined}
    />
  );
};
