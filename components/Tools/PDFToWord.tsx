import { fileHasPdfHeader, localizeError } from '../../services/i18n/errors.ts';
import { t } from '../../services/i18n/core.ts';
import { useI18n } from '../../services/i18n/react';
import React, { useEffect, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { FileType2, Save } from 'lucide-react';
import { ConverterScreen } from '../Tool/ConverterScreen';
import { Sentence } from '../Tool/Sentence';
import { PDFFile, ProcessingStatus } from '../../types';
import { convertPDFToDocx, convertPDFToLayoutDocx } from '../../services/pdfLazy';
import { ToggleValue } from '../Tool/ToggleValue';
import { useRemembered } from '../Tool/useRemembered';
import { DOCX_MIME_TYPE, isNoWordsRefusal } from '../../services/docxConstants';
import { downloadBlob, isPdfFile } from '../../services/pdfShared';
import { useReleasePdfDocument } from '../../hooks/useReleasePdfDocument';

const idleStatus = (): ProcessingStatus => ({ isProcessing: false, progress: 0, message: '' });

const isAbortError = (error: unknown) => error instanceof Error && error.name === 'AbortError';

export const PDFToWord: React.FC = () => {
  useI18n();
  const [file, setFile] = useState<PDFFile | null>(null);
  useReleasePdfDocument(file?.file);
  const [status, setStatus] = useState<ProcessingStatus>(idleStatus);
  // The PDF has no words to convert: a refusal with its own title, told apart by its message key.
  const [refusal, setRefusal] = useState(false);
  /**
   * Keep the page's look (its picture behind editable text, colours kept) or the text alone. The look
   * is the default (review, 10 Nov 2026: a coloured IRCTC ticket came back as black text only).
   */
  const [mode, setMode] = useRemembered<'layout' | 'text'>('mode', 'layout', (value) => value === 'layout' || value === 'text');
  const activeRun = useRef(0);
  // A file with no PDF header is refused when chosen: one line, and Choose another file in place of
  // Convert, rather than "That did not work" and Try again after a run.
  const [notPdf, setNotPdf] = useState(false);
  const intake = useRef(0);

  useEffect(() => () => {
    activeRun.current += 1;
  }, []);

  const handleFilesSelected = (files: File[]) => {
    const selected = files[0];
    if (!selected) return;
    if (!isPdfFile(selected)) {
      setStatus({ ...idleStatus(), error: t("pdfto-word.choose.a.pdf.file.c2a7df") });
      return;
    }

    activeRun.current += 1;
    setFile({ id: uuidv4(), file: selected, name: selected.name, size: selected.size });
    setStatus(idleStatus());
    const read = intake.current + 1;
    intake.current = read;
    setNotPdf(false);
    // Not a PDF: back to the drop zone with one line in it, as Extract Pages does (ui14 PDF-F-236).
    fileHasPdfHeader(selected).then((ok) => {
      if (ok || intake.current !== read) return;
      setFile(null);
      setStatus({ ...idleStatus(), error: t('error.pdfNotPdf') });
    }, () => undefined);
  };

  const handleConvert = async () => {
    if (!file) return;
    const runId = activeRun.current + 1;
    activeRun.current = runId;
    setRefusal(false);
    setStatus({ isProcessing: true, progress: 5, message: t("pdfto-word.opening.pdf.070f6c") });

    try {
      const blob = await (mode === 'layout' ? convertPDFToLayoutDocx : convertPDFToDocx)(file.file, (current, total) => {
        if (activeRun.current !== runId) throw new DOMException(t("pdfto-word.operation.cancelled.386cf3"), 'AbortError');
        const progress = total > 0 ? Math.round((current / total) * 90) + 5 : 5;
        setStatus({ isProcessing: true, progress, message: t("pdfto-word.reading.page.of.71ef9b", { v0: current, v1: total }) });
      });
      if (activeRun.current !== runId) return;

      const baseName = file.name.replace(/\.pdf$/i, '') || 'converted';
      downloadBlob(blob, `${baseName}.docx`, DOCX_MIME_TYPE);
      setStatus({ isProcessing: false, progress: 100, message: t("pdfto-word.word.document.ready.a23679") });
    } catch (error) {
      if (activeRun.current !== runId || isAbortError(error)) return;
      setRefusal(isNoWordsRefusal(error));
      setStatus({
        isProcessing: false,
        progress: 0,
        message: '',
        error: error instanceof Error && error.message ? localizeError(error) : t("pdfto-word.pdf.to.word.conversion.failed.90ac9c"),
      });
    }
  };

  const cancelConversion = () => {
    activeRun.current += 1;
    setStatus({ isProcessing: false, progress: 0, message: t("pdfto-word.conversion.cancelled.nothing.was.saved.44e2e7") });
  };

  const chooseAnother = () => {
    activeRun.current += 1;
    intake.current += 1;
    setNotPdf(false);
    setFile(null);
    setStatus(idleStatus());
  };

  const title = t("pdfto-word.pdf.to.word.1a1bff");

  return (
    <ConverterScreen
      title={title}
      heavyTitle={t("pdfto-word.this.is.a.large.pdf.and.may.848eab")}
      accept=".pdf,application/pdf"
      uploadLabel={t("pdfto-word.choose.a.pdf.3ba70f")}
      onSelect={handleFilesSelected}
      file={file?.file ?? null}
      drawable
      icon={<FileType2 aria-hidden size={18} />}
      status={notPdf ? { ...idleStatus(), error: t('error.pdfNotPdf') } : status}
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
      errorTitle={notPdf ? '' : refusal ? t("pdfto-word.there.are.no.words.to.convert.689a27") : t("pdfto-word.that.did.not.work.93a203")}
      refused={notPdf}
      actionLabel={t("pdfto-word.save.word.file.document.c3f319")}
      tryAgainLabel={t("pdfto-word.try.again.d8b839")}
      cancelLabel={t("pdfto-word.cancel.19766e")}
      chooseAnotherLabel={t('tool.chooseAnotherFile')}
      actionIcon={<Save aria-hidden size={18} />}
      onConvert={() => void handleConvert()}
      onCancel={cancelConversion}
      onChooseAnother={chooseAnother}
    />
  );
};
