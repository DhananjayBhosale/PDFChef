import { formatNumber, formatPercent } from '../../services/i18n/core.ts';
import { classifyPdfError, fileHasPdfHeader, localizeError } from '../../services/i18n/errors.ts';
import { t } from '../../services/i18n/core.ts';
import { useI18n } from '../../services/i18n/react';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FileUpload } from '../UI/FileUpload';
import { PDFFile, ProcessingStatus } from '../../types';
import { downloadBlob, isPdfFile } from '../../services/pdfShared';
import { Plus, Download } from 'lucide-react';
import { v4 as uuidv4 } from 'uuid';
import { useDragReorder } from '../../hooks/useDragReorder';
import { useHaptics } from '../../hooks/useWorkspaceRuntime';
import { useFileDrop } from '../../hooks/useFileDrop';
import { StatusToast } from '../UI/StatusToast';
import { ToolScreen } from '../Tool/ToolScreen';
import { Sentence } from '../Tool/Sentence';
import { useCloseEditor } from '../Tool/Popover';
import { Notice, ProgressLine } from '../Tool/parts';
import { QueueRow } from '../Tool/QueueRow';
import { LIFT, LiftedCopy } from '../Tool/LiftedCopy';
import { useCanvasScroller } from '../Tool/useCanvasScroller';
import { MoveInPlace } from '../UI/MoveInPlace';
import { formatBytes, datedOutputName } from '../UI/format';
import { isSortedByName, sortedByName } from '../../services/naturalFileOrder';
import { getLocale } from '../../services/i18n/core.ts';

const idleStatus = (): ProcessingStatus => ({ isProcessing: false, progress: 0, message: '' });

/**
 * The files slot's card (owner decision 2026-11-24, Merge option 1): the files in merge order, each
 * with Up, Down and Remove in words. The list on the screen stays as it is.
 */
const MergeOrder: React.FC<{
  files: Array<{ id: string; name: string }>;
  busy: boolean;
  onMove: (index: number, direction: -1 | 1) => void;
  onRemove: (id: string) => void;
  /** Puts the files in name order; absent while that is not allowed (files are being checked). */
  onSort?: () => void;
}> = ({ files, busy, onMove, onRemove, onSort }) => {
  const close = useCloseEditor();
  const listRef = useRef<HTMLOListElement>(null);
  // Three files or more that are not in name order already: with two, Up or Down does the same.
  const canSort = Boolean(onSort) && files.length >= 3 && !isSortedByName(files, getLocale());
  const [lead, setLead] = useState<string | null>(null);
  // A move to the first or last place disables the button just pressed: focus goes to the other one,
  // before the row starts to slide, so the card scrolls to where the row really is.
  const focusNext = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    focusNext.current?.focus();
    focusNext.current = null;
  }, [files]);
  const move = (event: React.MouseEvent<HTMLButtonElement>, index: number, direction: -1 | 1) => {
    const row = event.currentTarget.closest('li');
    const edge = direction < 0 ? index - 1 === 0 : index + 1 === files.length - 1;
    setLead(files[index].id);
    if (edge) focusNext.current = row?.querySelector<HTMLButtonElement>(`[data-move="${direction < 0 ? 'down' : 'up'}"]`) ?? null;
    onMove(index, direction);
  };
  return (
    <>
    <ol ref={listRef} className="tk-order" aria-label={t("merge-pdf.pdf.merge.order.a4787c")}>
      <MoveInPlace within={listRef} order={files.map((file) => file.id).join()} lead={lead} />
      {files.map((file, index) => (
        <li key={file.id} data-move-key={file.id} className="tk-order-row">
          <span aria-hidden className="tk-order-pos tabular">{formatNumber(index + 1)}</span>
          <bdi className="tk-order-name" title={file.name}>{file.name}</bdi>
          <span className="tk-order-btns">
            <button type="button" data-move="up" onClick={(event) => move(event, index, -1)} disabled={busy || index === 0} aria-label={t("merge-pdf.move.up.6cabe2", { v0: file.name })} className="tk-btn chef-pressable">{t("merge-pdf.up.7358d1").trim()}</button>
            <button type="button" data-move="down" onClick={(event) => move(event, index, 1)} disabled={busy || index === files.length - 1} aria-label={t("merge-pdf.move.down.ab5f2b", { v0: file.name })} className="tk-btn chef-pressable">{t("merge-pdf.down.c7d31c").trim()}</button>
            <button
              type="button"
              onClick={() => {
                // Down to one file the sentence has no files slot: the card closes first.
                if (files.length <= 2) close?.();
                onRemove(file.id);
              }}
              disabled={busy}
              aria-label={t("merge-pdf.remove.from.merge.e82fdf", { v0: file.name })}
              className="tk-btn tk-btn-danger chef-pressable"
            >{t("merge-pdf.remove.caa0ce").trim()}</button>
          </span>
        </li>
      ))}
    </ol>
    {canSort && (
      <button
        type="button"
        disabled={busy}
        className="tk-btn tk-btn-quiet tk-order-sort chef-pressable"
        onClick={() => {
          onSort?.();
          // The button goes away once the list is in order: focus moves to the list's first control.
          requestAnimationFrame(() => listRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus());
        }}
      >{t('merge-pdf.sortByName')}</button>
    )}
    </>
  );
};

/** A queued PDF; `locked` when it needs a password, found as it is added (pass 5, item 9). */
type MergeFile = PDFFile & { locked?: boolean; notPdf?: boolean };

export const MergePDF: React.FC = () => {
  useI18n();
  const [files, setFiles] = useState<MergeFile[]>([]);
  const [status, setStatus] = useState<ProcessingStatus>(idleStatus);
  const [isPreflighting, setIsPreflighting] = useState(false);
  const activeMergeRef = useRef<AbortController | null>(null);
  const preflightActiveRef = useRef(false);
  const preflightGenerationRef = useRef(0);
  /** Files dropped while earlier ones were still checked: taken when that check ends. */
  const waitingFilesRef = useRef<File[]>([]);

  useEffect(() => () => {
    activeMergeRef.current?.abort();
    preflightGenerationRef.current += 1;
  }, []);

  const scroller = useCanvasScroller();
  /** The file whose Up or Down was pressed last: it passes over the row it changes places with. */
  const [movedId, setMovedId] = useState<string | null>(null);
  const addInputRef = useRef<HTMLInputElement>(null);
  const haptic = useHaptics();
  const { activeId, dragHandlers, holdHandlers, registerItem, overlayStyle, overlayRef, dragged } = useDragReorder<MergeFile>({
    scrollContainerRef: scroller.ref,
    items: files,
    onReorder: setFiles,
    keyExtractor: (file) => file.id,
    onLift: () => haptic('lift'),
    disabled: status.isProcessing,
  });

  const handleFilesSelected = async (newFiles: File[]) => {
    if (status.isProcessing || activeMergeRef.current) return;
    if (preflightActiveRef.current) {
      waitingFilesRef.current.push(...newFiles);
      return;
    }
    const pdfs = newFiles.filter(isPdfFile);
    if (pdfs.length === 0) {
      setStatus({ ...idleStatus(), error: t("merge-pdf.choose.one.or.more.pdf.files.69411e") });
      return;
    }

    setStatus(idleStatus());
    const generation = preflightGenerationRef.current + 1;
    preflightGenerationRef.current = generation;
    preflightActiveRef.current = true;
    setIsPreflighting(true);
    try {
      const { getPDFPageCount } = await import('../../services/pdfDocument');
      const mappedFiles: MergeFile[] = [];
      for (let start = 0; start < pdfs.length; start += 2) {
        if (preflightGenerationRef.current !== generation) break;
        const batch = await Promise.all(
          pdfs.slice(start, start + 2).map(async (file) => {
            let pageCount: number | undefined;
            let locked = false;
            let notPdf = false;
            try {
              pageCount = await getPDFPageCount(file);
            } catch (error) {
              // A locked file is said on its row and in the notice line now, not only after Merge is
              // pressed. Other problems: the merge surfaces the useful document error.
              locked = classifyPdfError(error) === 'locked';
              // A file that is not a PDF is marked on its row and named in the notice (ui14 PDF-F-104).
              if (!locked) notPdf = !(await fileHasPdfHeader(file).catch(() => true));
            }
            return {
              id: uuidv4(),
              file,
              name: file.name,
              size: file.size,
              pageCount,
              locked,
              notPdf,
            };
          }),
        );
        mappedFiles.push(...batch);
      }

      if (preflightGenerationRef.current === generation) {
        setFiles((current) => [...current, ...mappedFiles]);
      }
    } finally {
      preflightActiveRef.current = false;
      setIsPreflighting(false);
    }
    const waiting = waitingFilesRef.current.splice(0);
    if (waiting.length > 0) await handleFilesSelected(waiting);
  };

  const removeFile = (id: string) => {
    if (status.isProcessing) return;
    setFiles((current) => current.filter((file) => file.id !== id));
    // The last merge's failure was about the list before this.
    setStatus(idleStatus());
  };

  const clearFiles = () => {
    if (status.isProcessing) return;
    preflightGenerationRef.current += 1;
    waitingFilesRef.current = [];
    setFiles([]);
    setStatus(idleStatus());
  };

  const sortFiles = () => {
    if (status.isProcessing) return;
    setFiles((current) => sortedByName(current, getLocale()));
  };

  const moveFile = (index: number, direction: -1 | 1) => {
    if (status.isProcessing) return;
    setMovedId(files[index]?.id ?? null);
    setFiles((current) => {
      const target = index + direction;
      if (target < 0 || target >= current.length) return current;
      const reordered = [...current];
      const [moved] = reordered.splice(index, 1);
      reordered.splice(target, 0, moved);
      return reordered;
    });
  };

  const cancelMerge = () => {
    const controller = activeMergeRef.current;
    if (!controller || controller.signal.aborted) return;
    controller.abort();
    setStatus((current) => ({
      ...current,
      isProcessing: true,
      message: t("merge-pdf.cancelling.merge.f2a550"),
    }));
  };

  const handleMerge = async () => {
    if (files.length < 2 || status.isProcessing || activeMergeRef.current || preflightActiveRef.current) {
      if (files.length < 2) {
        setStatus({ ...idleStatus(), error: t("merge-pdf.add.at.least.two.pdfs.before.merging.6daff4") });
      }
      return;
    }

    const controller = new AbortController();
    activeMergeRef.current = controller;
    const queuedFiles = [...files];
    setStatus({
      isProcessing: true,
      progress: 15,
      message: t("merge-pdf.combining.pdfs.on.this.device.5dd600", { v0: queuedFiles.length }),
    });

    try {
      const { mergePDFs } = await import('../../services/pdfDocument');
      const mergedPdfBytes = await mergePDFs(
        queuedFiles.map((file) => file.file),
        controller.signal,
      );
      if (controller.signal.aborted || activeMergeRef.current !== controller) return;

      setStatus({ isProcessing: true, progress: 95, message: t("merge-pdf.preparing.the.merged.pdf.b21792") });
      downloadBlob(
        new Blob([mergedPdfBytes], { type: 'application/pdf' }),
        datedOutputName(t("tool-catalog.merge.pdf.566bfc"), 'pdf'),
      );
      setStatus({
        isProcessing: false,
        progress: 100,
        message: t("merge-pdf.merged.pdfs.f1f5c3", { v0: queuedFiles.length }),
      });
    } catch (error) {
      if (activeMergeRef.current !== controller) return;
      if (controller.signal.aborted) {
        setStatus({ ...idleStatus(), message: t("merge-pdf.merge.cancelled.e6032c") });
        return;
      }
      console.error(error);
      setStatus({
        isProcessing: false,
        progress: 0,
        message: '',
        error: error instanceof Error && error.message ? localizeError(error) : t("merge-pdf.merge.failed.b356f1"),
      });
    } finally {
      if (activeMergeRef.current === controller) {
        activeMergeRef.current = null;
      }
    }
  };

  const lockedFile = files.find((file) => file.locked);
  const notPdfFile = files.find((file) => file.notPdf);
  const title = t("merge-pdf.merge.pdf.566bfc");
  const toast = <StatusToast status={status} />;

  // A file dropped on the loaded list joins it (research r3, desktop-01).
  useFileDrop({ accept: files.length ? '.pdf' : '', onFiles: handleFilesSelected });

  if (files.length === 0) {
    return (
      <ToolScreen
        title={title}
        kind="file"
        body={(
          <div className="tk-empty">
            <FileUpload onFilesSelected={handleFilesSelected} accept=".pdf" multiple label={t("merge-pdf.choose.pdfs.to.merge.4f5354")} />
          </div>
        )}
        toast={toast}
      />
    );
  }

  // "N files" is a slot whose card lists the files in order (owner decision 2026-11-24). With a
  // locked file the sentence says what must happen first (review 2, item 8); the notice stays.
  const orderLabel = t("merge-pdf.pdf.merge.order.a4787c");
  const sentence = files.length < 2 ? (
    <Sentence template="sentence.merge.needMore" groupLabel={t('sentence.groupLabel', { tool: title })} />
  ) : (
    <Sentence
      template={lockedFile ? 'sentence.merge.locked' : 'sentence.merge.order'}
      values={{ count: files.length, ...(lockedFile ? { name: lockedFile.name } : {}) }}
      groupLabel={t('sentence.groupLabel', { tool: title })}
      disabled={status.isProcessing}
      slots={{
        files: {
          label: orderLabel,
          text: t('sentence.merge.files', { count: files.length }),
          editor: <MergeOrder files={files} busy={status.isProcessing} onMove={moveFile} onRemove={removeFile} onSort={isPreflighting ? undefined : sortFiles} />,
        },
      }}
    />
  );

  const runLabel = (
    <>
      <Download aria-hidden size={18} />
      <span>{t("merge-pdf.save.the.combined.pdf.b53124")}</span>
    </>
  );

  // The one "Add PDFs" (B-004, T-12): a chip under the sentence, above the main action at the foot,
  // in reach of the thumb (owner, 26 Nov 2026). Not while a merge runs.
  // With one file there is nothing to merge yet: "Add PDFs" becomes the filled main button and the
  // switched-off save goes (ui14 PDF-F-114).
  const needMore = files.length < 2;
  // At the largest text a second copy sits beside the count, where Clear all is, and the foot's chip
  // goes, so the sheet stays near 40% of the screen (ui14 PDF-F-113; CSS shows one or the other).
  const addPdfsControl = (look: string) => !status.isProcessing && (
    <label className={`${look} chef-pressable cursor-pointer focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--focus-ring)]`}>
      <Plus aria-hidden size={16} />{t("merge-pdf.add.pdfs.e2f591")}<input
        type="file"
        accept=".pdf"
        multiple
        disabled={isPreflighting}
        aria-label={t("merge-pdf.add.more.pdfs.to.merge.1b5087")}
        className="sr-only"
        onChange={(event) => {
          const picked = Array.from(event.target.files ?? []) as File[];
          if (picked.length) handleFilesSelected(picked);
          event.target.value = '';
        }}
      />
    </label>
  );
  const addPdfs = addPdfsControl('tk-chip tk-add-btn');
  // The main button's own picker while it says "Add PDFs".
  const addInput = needMore && (
    <input
      ref={addInputRef}
      type="file"
      accept=".pdf"
      multiple
      hidden
      tabIndex={-1}
      onChange={(event) => {
        const picked = Array.from(event.target.files ?? []) as File[];
        event.target.value = '';
        if (picked.length) handleFilesSelected(picked);
      }}
    />
  );

  const progress = status.isProcessing ? (
    <ProgressLine
      label={t("merge-pdf.processing.your.pdf.b14adc")}
      detail={status.message}
      percent={formatPercent(status.progress)}
      value={status.progress}
      cancel={(
        <button
          type="button"
          onClick={cancelMerge}
          disabled={activeMergeRef.current?.signal.aborted}
          className="tk-btn chef-pressable"
        >
          {activeMergeRef.current?.signal.aborted ? t("merge-pdf.cancelling.7b2613") : t("merge-pdf.cancel.19766e")}
        </button>
      )}
    />
  ) : undefined;

  const body = (
    <div ref={scroller.attach} className="tk-list select-none">
      {addInput}
      <h2 id="merge-queue-heading" className="sr-only">{title}</h2>
      <div className="tk-listhead">
        {/* This count is a live region. It is the count only, so it shares one row with Clear all
            (review 2, item 9): the order is the sentence's, which is spoken too (pass 5, item 9). */}
        <p role="status" aria-live="polite" className="min-w-0">
          {t('format.pdfCount', { count: files.length })}
        </p>
        <div className="tk-listhead-actions">
          {!needMore && addPdfsControl('tk-change tk-add-head')}
          <button
            type="button"
            onClick={clearFiles}
            disabled={status.isProcessing}
            // A quiet text button like the header's Change: the least-wanted action does not compete
            // with the main one (ui14 PDF-F-108). It still asks first.
            className="tk-change chef-pressable"
          >{t("merge-pdf.clear.all.29a390")}</button>
        </div>
      </div>

      <MoveInPlace
        within={scroller.ref}
        order={files.map((file) => file.id).join()}
        lead={movedId}
        dragged={dragged}
        lift={LIFT.row}
      />
      <ol className="tk-queue" data-gathers="" aria-label={t("merge-pdf.pdf.merge.order.a4787c")}>
        {files.map((file, index) => (
          <QueueRow
            key={file.id}
            moveKey={file.id}
            roomy={files.length <= 3}
            file={file.file}
            name={file.name}
            index={index}
            total={files.length}
            // One line, never "3 pages ·" over "1.5 kB" (review 2, item 9).
            meta={<span className={file.notPdf ? 'text-[var(--status-danger-text)]' : undefined}>{file.locked ? t('batch.unlock.locked') : file.pageCount == null ? t("merge-pdf.pages.unavailable.7909b1") : t("merge-pdf..24a420", { count: file.pageCount })} · {formatBytes(file.size)}</span>}
            busy={status.isProcessing}
            dragging={activeId === file.id}
            rowRef={(element) => registerItem(file.id, element)}
            onGrab={(event) => dragHandlers.onPointerDown(event, file.id)}
            onHold={(event) => holdHandlers.onPointerDown(event, file.id)}
            onMove={(direction) => moveFile(index, direction)}
            onRemove={() => removeFile(file.id)}
            labels={{
              drag: t("merge-pdf.drag.to.reorder.781049", { v0: file.name }),
              up: t("merge-pdf.move.up.6cabe2", { v0: file.name }),
              down: t("merge-pdf.move.down.ab5f2b", { v0: file.name }),
              remove: t("merge-pdf.remove.from.merge.e82fdf", { v0: file.name }),
              upTip: t("merge-pdf.up.7358d1").trim(),
              downTip: t("merge-pdf.down.c7d31c").trim(),
              removeTip: t("merge-pdf.remove.caa0ce").trim(),
            }}
          />
        ))}
      </ol>
    </div>
  );

  return (
    <>
      <ToolScreen
        title={title}
        kind="list"
        heavyJob={{ bytes: files.reduce((sum, item) => sum + item.size, 0), files: files.length }}
        bodyLabelledBy="merge-queue-heading"
        body={body}
        sentence={sentence}
        // The reason the button is off, before it is pressed: the message the merge gave after.
        notice={notPdfFile && !status.isProcessing
          ? <Notice tone="error" role="alert">{t('error.pdfNotPdfNamed', { v0: notPdfFile.name })}</Notice>
          : lockedFile && !status.isProcessing
          ? <Notice tone="error" role="alert">{t('error.pdfLockedNamed', { v0: lockedFile.name })}</Notice>
          : undefined}
        chips={needMore ? undefined : addPdfs || undefined}
        onRun={needMore ? () => addInputRef.current?.click() : handleMerge}
        runDisabled={needMore ? status.isProcessing || isPreflighting : files.length < 2 || status.isProcessing || isPreflighting || Boolean(lockedFile) || Boolean(notPdfFile)}
        runLabel={needMore ? <><Plus aria-hidden size={18} /><span>{t("merge-pdf.add.pdfs.e2f591")}</span></> : runLabel}
        progress={progress}
        toast={toast}
      />

      {dragged && <LiftedCopy item={dragged.node} size="row" style={overlayStyle} overlayRef={overlayRef} />}
    </>
  );
};
