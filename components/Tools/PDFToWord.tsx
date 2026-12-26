import { fileHasPdfHeader } from '../../services/i18n/errors.ts';
import { t } from '../../services/i18n/core.ts';
import { useI18n } from '../../services/i18n/react';
import React from 'react';
import { FileType2, Save } from 'lucide-react';
import { ConverterScreen } from '../Tool/ConverterScreen';
import { Sentence } from '../Tool/Sentence';
import { useConverterRun } from '../Tool/useConverterRun';
import { convertPDFToDocx, convertPDFToLayoutDocx } from '../../services/pdfLazy';
import { ToggleValue } from '../Tool/ToggleValue';
import { useRemembered } from '../Tool/useRemembered';
import { DOCX_MIME_TYPE, isNoWordsRefusal } from '../../services/docxConstants';
import { downloadBlob, isPdfFile } from '../../services/pdfShared';
import { useReleasePdfDocument } from '../../hooks/useReleasePdfDocument';

export const PDFToWord: React.FC = () => {
  useI18n();
  // The PDF has no words to convert: a refusal with its own title, told apart by its message key.
  const converter = useConverterRun(isNoWordsRefusal);
  const { file, status } = converter;
  useReleasePdfDocument(file);
  /**
   * Keep the page's look (its picture behind editable text, colours kept) or the text alone. The look
   * is the default (review, 10 Nov 2026: a coloured IRCTC ticket came back as black text only).
   */
  const [mode, setMode] = useRemembered<'layout' | 'text'>('mode', 'layout', (value) => value === 'layout' || value === 'text');

  const select = (files: File[]) => {
    const selected = files[0];
    if (!selected) return;
    // Not a PDF: the drop zone says so in one line, as Extract Pages does (ui14 PDF-F-236).
    if (!isPdfFile(selected)) converter.fail(t("pdfto-word.choose.a.pdf.file.c2a7df"));
    else converter.chooseChecked(selected, fileHasPdfHeader, t('error.pdfNotPdf'));
  };

  const convert = (source: File) => converter.run(
    t("pdfto-word.opening.pdf.070f6c"),
    t("pdfto-word.pdf.to.word.conversion.failed.90ac9c"),
    async (step) => {
      const blob = await (mode === 'layout' ? convertPDFToLayoutDocx : convertPDFToDocx)(source, (current, total) => {
        step(total > 0 ? Math.round((current / total) * 90) + 5 : 5, t("pdfto-word.reading.page.of.71ef9b", { v0: current, v1: total }));
      });
      return () => {
        downloadBlob(blob, `${source.name.replace(/\.pdf$/i, '') || 'converted'}.docx`, DOCX_MIME_TYPE);
        return t("pdfto-word.word.document.ready.a23679");
      };
    },
  );

  const title = t("pdfto-word.pdf.to.word.1a1bff");

  return (
    <ConverterScreen
      title={title}
      heavyTitle={t("pdfto-word.this.is.a.large.pdf.and.may.848eab")}
      accept=".pdf,application/pdf"
      uploadLabel={t("pdfto-word.choose.a.pdf.3ba70f")}
      onSelect={select}
      file={file}
      drawable
      icon={<FileType2 aria-hidden size={18} />}
      status={status}
      // The fidelity limits are stated once, at the button: a beta text export.
      sentence={(
        <Sentence
          template="sentence.pdfToWord"
          groupLabel={t('sentence.groupLabel', { tool: title })}
          disabled={status.isProcessing}
          slots={{
            // A two-way choice: the words switch it with one tap, as PowerPoint's orientation does.
            mode: {
              label: t('pdfto-word.modeLabel'),
              text: mode === 'layout' ? t('sentence.pdfToWord.layout') : t('sentence.pdfToWord.text'),
              inline: (
                <ToggleValue
                  label={t('pdfto-word.modeLabel')}
                  value={mode}
                  onChange={setMode}
                  disabled={status.isProcessing}
                  options={[
                    { value: 'layout', label: t('pdfto-word.mode.layout'), text: t('sentence.pdfToWord.layout') },
                    { value: 'text', label: t('pdfto-word.mode.text'), text: t('sentence.pdfToWord.text') },
                  ]}
                />
              ),
            },
          }}
        />
      )}
      // Text only drops the look: said where the choice is made.
      caution={mode === 'text' ? t("pdfto-word.text.is.exported.fonts.images.tables.and.6094ba") : undefined}
      errorTitle={status.refused ? t("pdfto-word.there.are.no.words.to.convert.689a27") : t("pdfto-word.that.did.not.work.93a203")}
      actionLabel={t("pdfto-word.save.word.file.document.c3f319")}
      tryAgainLabel={t("pdfto-word.try.again.d8b839")}
      cancelLabel={t("pdfto-word.cancel.19766e")}
      chooseAnotherLabel={t('tool.chooseAnotherFile')}
      actionIcon={<Save aria-hidden size={18} />}
      onConvert={() => file && void convert(file)}
      onCancel={() => converter.cancel(t("pdfto-word.conversion.cancelled.nothing.was.saved.44e2e7"))}
      onChooseAnother={converter.chooseAnother}
    />
  );
};
