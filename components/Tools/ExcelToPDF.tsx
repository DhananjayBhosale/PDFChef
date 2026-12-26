import { isKnownError } from '../../services/i18n/errors.ts';
import { t, type TranslationKey } from '../../services/i18n/core.ts';
import { useI18n } from '../../services/i18n/react';
import React from 'react';
import { Save, Sheet } from 'lucide-react';
import { ConverterScreen } from '../Tool/ConverterScreen';
import { Sentence } from '../Tool/Sentence';
import { downloadBytes } from '../../services/pdfShared';
import { OfficeReadButton } from '../Tool/OfficeReadButton';
import { officeFileToPdf } from '../../services/officeToPdf';
import { useConverterRun } from '../Tool/useConverterRun';

/** A file that is not a spreadsheet, or one with nothing in it, fails the same way again. */
const REFUSALS: readonly TranslationKey[] = ['excel-to-pdf.unreadable', 'excel-to-pdf.empty', 'excel-to-pdf.locked'];

/** .xlsx, .xlsm, .xls and .csv, by name or by type (a phone's picker can drop the extension). */
export const EXCEL_ACCEPT = '.xlsx,.xlsm,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv';

/**
 * Excel to PDF (reviews, Aug–Dec 2026: "add excel option", "Excel ka bhi option"). The workbook is
 * read and drawn on this device: every visible sheet, columns fitted to the page width.
 */
export const ExcelToPDF: React.FC = () => {
  useI18n();
  const converter = useConverterRun((error) => isKnownError(error, REFUSALS));
  const { file, status } = converter;

  const convert = (source: File) => converter.run(t('excel-to-pdf.opening'), t('excel-to-pdf.failed'), async (step) => {
    const [{ readSpreadsheet }, { workbookToPdf }] = await Promise.all([
      import('../../services/spreadsheet'),
      import('../../services/spreadsheetPdf'),
    ]);
    const workbook = await readSpreadsheet(source, source.name);
    step(15, t('excel-to-pdf.opening'));
    const bytes = await workbookToPdf(workbook, (current, total) => {
      step(Math.round(15 + (current / Math.max(1, total)) * 80), t('excel-to-pdf.page', { v0: current, v1: total }));
    });
    return () => {
      downloadBytes(bytes, `${source.name.replace(/\.(xlsx|xlsm|xls|csv)$/i, '')}.pdf`, 'application/pdf');
      return t('excel-to-pdf.ready');
    };
  });

  const title = t('tool-catalog.excelToPdf.name');

  return (
    <ConverterScreen
      title={title}
      heavyTitle={t('excel-to-pdf.heavy')}
      accept={EXCEL_ACCEPT}
      uploadLabel={t('excel-to-pdf.choose')}
      onSelect={([chosen]) => chosen && converter.choose(chosen)}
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
      onConvert={() => file && void convert(file)}
      onCancel={() => converter.cancel(t('word-to-pdf.conversion.cancelled.nothing.was.saved.44e2e7'))}
      onChooseAnother={converter.chooseAnother}
      secondary={file ? (
        <OfficeReadButton
          file={file}
          disabled={status.isProcessing}
          convert={(chosen) => officeFileToPdf(chosen)}
          onError={converter.failWith}
        />
      ) : undefined}
    />
  );
};
