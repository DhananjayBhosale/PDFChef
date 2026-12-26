import { fileHasZipHeader, isKnownError } from '../../services/i18n/errors.ts';
import { t, type TranslationKey } from '../../services/i18n/core.ts';
import { useI18n } from '../../services/i18n/react';
import React from 'react';
import { FileText, Save } from 'lucide-react';
import { ConverterScreen } from '../Tool/ConverterScreen';
import { Sentence } from '../Tool/Sentence';
import { convertDocxToPdf } from '../../services/pdfLazy';
import { downloadBytes } from '../../services/pdfShared';
import { OfficeReadButton } from '../Tool/OfficeReadButton';
import { officeFileToPdf } from '../../services/officeToPdf';
import { useConverterRun } from '../Tool/useConverterRun';

/** Nothing in the file can be converted, so Try again would only fail again. */
const REFUSALS: readonly TranslationKey[] = [
  'office-document.there.is.no.readable.text.in.this.65b5c1',
  'office-document.this.package.does.not.contain.a.word.4f3f48',
  'office-document.this.is.not.a.readable.word.file.c2c4ca',
];

export const WordToPDF: React.FC = () => {
  useI18n();
  const converter = useConverterRun((error) => isKnownError(error, REFUSALS));
  const { file, status } = converter;

  const select = (files: File[]) => {
    const selected = files[0];
    if (!selected) return;
    const refused = t("word-to-pdf.choose.a.docx.word.file.older.doc.334d2c");
    // A file that only has the right name is refused in the drop zone, before it looks ready (ui14 PDF-F-206).
    if (!selected.name.toLowerCase().endsWith('.docx')) converter.fail(refused);
    else converter.chooseChecked(selected, fileHasZipHeader, refused);
  };

  const convert = (source: File) => converter.run(
    t("word-to-pdf.opening.word.document.fe5d6e"),
    t("word-to-pdf.word.to.pdf.conversion.failed.2f69fc"),
    async (step) => {
      const bytes = await convertDocxToPdf(source, (current, total) => {
        step(Math.round(10 + (current / Math.max(1, total)) * 85), t("word-to-pdf.laying.out.paragraph.of.fd57af", { v0: current, v1: total }));
      });
      return () => {
        downloadBytes(bytes, `${source.name.replace(/\.docx$/i, '')}.pdf`, 'application/pdf');
        return t("word-to-pdf.pdf.ready.cf5972");
      };
    },
  );

  const title = t("word-to-pdf.word.to.pdf.8d26d0");

  return (
    <ConverterScreen
      title={title}
      heavyTitle={t("word-to-pdf.this.is.a.large.word.file.and.1543cf")}
      accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      uploadLabel={t("word-to-pdf.choose.a.docx.word.file.055d87")}
      onSelect={select}
      file={file}
      icon={<FileText aria-hidden size={18} />}
      status={status}
      // Kept: a user who expects the styled document back would only find out after opening the PDF.
      sentence={(
        <Sentence
          template="word-to-pdf.text.and.page.breaks.are.kept.fonts.75cce8"
          groupLabel={t('sentence.groupLabel', { tool: title })}
          disabled={status.isProcessing}
        />
      )}
      errorTitle={status.refused ? t("word-to-pdf.there.is.nothing.to.convert.16ffb2") : t("word-to-pdf.that.did.not.work.93a203")}
      refused={Boolean(status.refused)}
      actionLabel={t("word-to-pdf.save.pdf.2462a8")}
      tryAgainLabel={t("word-to-pdf.try.again.d8b839")}
      cancelLabel={t("word-to-pdf.cancel.19766e")}
      chooseAnotherLabel={t('tool.chooseAnotherFile')}
      actionIcon={<Save aria-hidden size={18} />}
      onConvert={() => file && void convert(file)}
      onCancel={() => converter.cancel(t("word-to-pdf.conversion.cancelled.nothing.was.saved.44e2e7"))}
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
