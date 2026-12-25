import React, { useMemo, useRef, useState } from 'react';
import { FileImage, ImagePlus, Images, Trash2, X } from 'lucide-react';
import { v4 as uuidv4 } from 'uuid';
import { formatNumber, t } from '../../services/i18n/core.ts';
import { useI18n } from '../../services/i18n/react';
import { ToolScreen } from '../Tool/ToolScreen';
import { Sentence, type SlotDef } from '../Tool/Sentence';
import { Notice, ProgressLine, useToolAnnounce } from '../Tool/parts';
import { useRemembered } from '../Tool/useRemembered';
import { FileUpload } from '../UI/FileUpload';
import { ChefSliderField } from '../UI/ChefSlider';
import { StatusToast } from '../UI/StatusToast';
import { datedOutputName, formatBytes } from '../UI/format';
import { useToolScreen } from '../../hooks/useToolScreen';
import { useConfirmDiscard } from '../../hooks/useConfirmDiscard';
import { useFileDrop } from '../../hooks/useFileDrop';
import { downloadBlob } from '../../services/pdfShared';
import { storedZip } from '../../services/storedZip';
import { imageProblemOf, skippedImagesMessage, type SkippedImage } from '../../services/imageIntake';
import {
  DEFAULT_IMAGE_QUALITY,
  IMAGE_FORMATS,
  IMAGE_FORMAT_LABEL,
  IMAGE_SIZES,
  MIN_IMAGE_QUALITY,
  convertedName,
  isImageFormat,
  isImageSize,
  isLossy,
  type ImageFormat,
  type ImageSize,
} from '../../services/imageConvert';
import { ImageEncodeError, canEncodeImage, convertImage } from '../../services/imageConvertBrowser';
import type { ProcessingStatus } from '../../types';

/**
 * Convert image (Play review, 25 Nov 2026: "more services (ex: COMPRESS JPG, JPG TO PNG)"): one
 * tool, not several. Pick pictures, then the format (JPG, PNG, WebP), the quality and the size;
 * compressing a JPG is JPG at a lower quality or a smaller size. HEIC photos are read where the
 * device can read them. Everything happens on this device.
 */

interface Picked {
  id: string;
  file: File;
  result?: { size: number; width: number; height: number; kept: boolean };
}

const MAX_PICTURES = 100;
const PICTURE_ACCEPT = 'image/*,.heic,.heif';

const isPicture = (file: File) => file.type.startsWith('image/') || /\.(heic|heif)$/i.test(file.name);

function ChoiceRow<T extends string | number>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (next: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="tk-chipgroup">
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className="tk-chip tk-choice chef-pressable"
        >{option.label}</button>
      ))}
    </div>
  );
}

export const ConvertImage: React.FC = () => {
  useI18n();
  const screen = useToolScreen();
  const announce = useToolAnnounce();
  const [pictures, setPictures] = useState<Picked[]>([]);
  // Read between pictures by a running conversion: one dropped meanwhile joins it.
  const latestPictures = useRef(pictures);
  latestPictures.current = pictures;
  /** The pictures of the last saved result; any other picture on the list is unsaved work. */
  const [done, setDone] = useState<Picked[]>([]);
  const discardSheet = useConfirmDiscard(pictures.some((item) => !done.includes(item)));
  const [status, setStatus] = useState<ProcessingStatus>({ isProcessing: false, progress: 0, message: '' });
  const [skippedNotice, setSkippedNotice] = useState('');
  const formats = useMemo(() => IMAGE_FORMATS.filter(canEncodeImage), []);
  const [format, setFormat] = useRemembered<ImageFormat>('format', 'image/jpeg', (value) => isImageFormat(value) && formats.includes(value));
  const [quality, setQuality] = useRemembered<number>('quality', DEFAULT_IMAGE_QUALITY, (value) => value >= MIN_IMAGE_QUALITY && value <= 100);
  const [sizeSetting, setSizeSetting] = useRemembered<string>('size', 'original', (value) => isImageSize(value === 'original' ? value : Number(value)));
  const size: ImageSize = sizeSetting === 'original' ? 'original' : Number(sizeSetting) as ImageSize;
  const addRef = useRef<HTMLInputElement>(null);
  const busy = status.isProcessing;
  const cancelRef = useRef(false);

  const add = (files: File[]) => {
    const fresh = files.filter(isPicture);
    const refused: SkippedImage[] = files.filter((file) => !isPicture(file)).map((file) => ({ name: file.name, problem: 'unreadable' }));
    const joining = fresh.slice(0, Math.max(0, MAX_PICTURES - pictures.length));
    setSkippedNotice([
      refused.length ? skippedImagesMessage(refused) : '',
      joining.length < fresh.length ? t('image-to-pdf.added.images.the.image.limit.has.been.83b23e', { count: joining.length, v1: MAX_PICTURES }) : '',
    ].filter(Boolean).join(' '));
    if (!joining.length) return;
    setPictures((current) => [
      ...current.map(({ id, file }) => ({ id, file })),
      ...joining.slice(0, Math.max(0, MAX_PICTURES - current.length)).map((file) => ({ id: uuidv4(), file })),
    ]);
    // A running conversion keeps its progress line and its Cancel.
    if (!busy) setStatus({ isProcessing: false, progress: 0, message: '' });
  };

  useFileDrop({ accept: PICTURE_ACCEPT, onFiles: add });

  // A changed setting makes the last sizes stale: they go, and the files are ready to convert again.
  const changeSetting = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setPictures((current) => current.map(({ id, file }) => ({ id, file })));
  };

  const remove = (id: string) => {
    const index = pictures.findIndex((item) => item.id === id);
    setPictures((current) => current.filter((item) => item.id !== id));
    if (index >= 0) announce(t('tool.removed', { v0: pictures[index].file.name }));
  };

  const run = async () => {
    if (!pictures.length || busy) return;
    cancelRef.current = false;
    const taken = new Set<string>();
    const outputs: { name: string; blob: Blob }[] = [];
    const finished: Picked[] = [];
    const skipped: SkippedImage[] = [];
    let unsupported = false;
    setSkippedNotice('');
    for (let index = 0; index < latestPictures.current.length; index += 1) {
      if (cancelRef.current) break;
      const { current } = latestPictures;
      const item = current[index];
      setStatus({ isProcessing: true, progress: (index / current.length) * 100, message: t('convert-image.working', { v0: index + 1, v1: current.length }) });
      try {
        const converted = await convertImage(item.file, { format, quality, size });
        const type = converted.kept ? item.file.type as ImageFormat : format;
        outputs.push({ name: convertedName(item.file.name, type, taken), blob: converted.blob });
        finished.push({ ...item, result: { size: converted.blob.size, width: converted.width, height: converted.height, kept: converted.kept } });
      } catch (error) {
        if (error instanceof ImageEncodeError) unsupported = true;
        skipped.push({ name: item.file.name, problem: imageProblemOf(error) });
        finished.push({ id: item.id, file: item.file });
      }
    }
    if (cancelRef.current) {
      setStatus({ isProcessing: false, progress: 0, message: '' });
      return;
    }
    // A picture dropped after the last one was read stays on the list, ready for the next run.
    setPictures((current) => current.map((item) => finished.find(({ id }) => id === item.id) ?? item));
    if (skipped.length) setSkippedNotice((notice) => [notice, skippedImagesMessage(skipped)].filter(Boolean).join(' '));
    if (!outputs.length) {
      setStatus({ isProcessing: false, progress: 0, message: '', error: unsupported ? t('convert-image.formatUnsupported') : t('convert-image.failed') });
      return;
    }
    try {
      if (outputs.length === 1) {
        downloadBlob(outputs[0].blob, outputs[0].name, outputs[0].blob.type, { screen });
      } else {
        setStatus({ isProcessing: true, progress: 100, message: t('pdfto-image.putting.the.pictures.into.one.zip.file.1a0af7') });
        const zip = await storedZip(outputs);
        downloadBlob(zip, datedOutputName(t('convert-image.zipWord'), 'zip'), 'application/zip', { screen });
      }
      setDone(finished);
      const before = finished.reduce((sum, item) => sum + (item.result ? item.file.size : 0), 0);
      const after = finished.reduce((sum, item) => sum + (item.result?.size ?? 0), 0);
      setStatus({ isProcessing: false, progress: 100, message: t('convert-image.done', { v0: formatBytes(before), v1: formatBytes(after) }) });
    } catch {
      setStatus({ isProcessing: false, progress: 0, message: '', error: t('convert-image.failed') });
    }
  };

  const title = t('convert-image.title');

  if (!pictures.length) {
    return (
      <ToolScreen
        title={title}
        kind="file"
        body={(
          <div className="tk-empty">
            <FileUpload onFilesSelected={add} accept={PICTURE_ACCEPT} multiple allowOpenedPdf={false} label={t('convert-image.choose')} error={skippedNotice || status.error} />
          </div>
        )}
        toast={<StatusToast status={status} />}
      />
    );
  }

  const formatLabel = t('pdfto-image.format.2f3436');
  const qualityLabel = t('pdfto-image.quality.1b2c08');
  const sizeLabel = t('convert-image.size');
  const sizeText = (value: ImageSize) => (value === 'original' ? t('convert-image.size.original') : t('convert-image.size.upTo', { v0: formatNumber(value) }));
  const formatSlot: SlotDef = {
    label: formatLabel,
    text: IMAGE_FORMAT_LABEL[format],
    editor: (
      <ChoiceRow
        label={formatLabel}
        value={format}
        options={formats.map((value) => ({ value, label: IMAGE_FORMAT_LABEL[value] }))}
        onChange={changeSetting(setFormat)}
      />
    ),
  };
  const qualitySlot: SlotDef = {
    label: qualityLabel,
    text: `${formatNumber(quality)}%`,
    editor: (
      <ChefSliderField
        label={qualityLabel}
        suffix="%"
        min={MIN_IMAGE_QUALITY}
        max={100}
        step={1}
        value={quality}
        onChange={changeSetting(setQuality)}
        ariaLabel={t('pdfto-image.image.quality.6ad454')}
      />
    ),
  };
  const sizeSlot: SlotDef = {
    label: sizeLabel,
    text: sizeText(size),
    editor: (
      <ChoiceRow
        label={sizeLabel}
        value={sizeSetting}
        options={IMAGE_SIZES.map((value) => ({ value: String(value), label: sizeText(value) }))}
        onChange={changeSetting(setSizeSetting)}
      />
    ),
  };

  const sentence = (
    <Sentence
      template={isLossy(format) ? 'sentence.convertImage.lossy' : 'sentence.convertImage.lossless'}
      values={{ count: pictures.length }}
      groupLabel={t('sentence.groupLabel', { tool: title })}
      disabled={busy}
      slots={isLossy(format) ? { format: formatSlot, quality: qualitySlot, size: sizeSlot } : { format: formatSlot, size: sizeSlot }}
    />
  );

  const chips = (
    <>
      <button type="button" className="tk-chip chef-pressable" disabled={busy || pictures.length >= MAX_PICTURES} onClick={() => addRef.current?.click()}>
        <ImagePlus aria-hidden />{t('convert-image.add')}
      </button>
      <button type="button" className="tk-chip tk-chip-danger chef-pressable" disabled={busy} onClick={() => { setPictures([]); setSkippedNotice(''); }}>
        <Trash2 aria-hidden />{t('image-to-pdf.clear.all.29a390')}
      </button>
      <input ref={addRef} type="file" accept={PICTURE_ACCEPT} multiple className="sr-only" tabIndex={-1} aria-hidden onChange={(event) => { add(Array.from(event.target.files ?? [])); event.target.value = ''; }} />
    </>
  );

  const body = (
    <div className="tk-list">
      <h2 id="convert-image-list" className="sr-only">{title}</h2>
      <ul className="tk-queue tk-convert-list">
        {pictures.map((item) => (
          <li key={item.id} className="tk-qrow">
            <div className="tk-qrow-main">
              <span className="tk-qthumb" aria-hidden><FileImage size={18} /></span>
              <div className="tk-convert-text">
                <bdi className="tk-convert-name chef-filename" title={item.file.name}>{item.file.name}</bdi>
                <span className="tk-convert-meta tabular">
                  {formatBytes(item.file.size)}
                  {item.result && (item.result.kept
                    ? <> · {t('convert-image.kept')}</>
                    : <> → {formatBytes(item.result.size)} · {formatNumber(item.result.width)} × {formatNumber(item.result.height)}</>)}
                </span>
              </div>
              <button type="button" className="tk-move tk-move-danger chef-pressable" disabled={busy} onClick={() => remove(item.id)} aria-label={t('convert-image.remove', { v0: item.file.name })}>
                <X aria-hidden size={18} />
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );

  return (
    <ToolScreen
      title={title}
      kind="list"
      bodyLabelledBy="convert-image-list"
      file={{ name: t('convert-image.count', { count: pictures.length }) }}
      body={body}
      sentence={sentence}
      chips={chips}
      notice={skippedNotice ? <Notice tone="caution" role="status">{skippedNotice}</Notice> : undefined}
      onRun={() => void run()}
      runDisabled={busy}
      runLabel={<><Images aria-hidden size={18} /><span>{t('convert-image.run', { count: pictures.length })}</span></>}
      progress={busy ? (
        <ProgressLine
          label={status.message}
          value={status.progress}
          cancel={<button type="button" className="tk-btn chef-pressable" onClick={() => { cancelRef.current = true; }}>{t('output-center.cancel.19766e')}</button>}
        />
      ) : undefined}
      toast={<StatusToast status={status} />}
      extra={discardSheet}
    />
  );
};
