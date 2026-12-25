import React, { useEffect, useRef, useState } from 'react';
import { CreditCard, Loader2, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { t } from '../../services/i18n/core.ts';
import { useI18n } from '../../services/i18n/react';
import { ToolScreen } from '../Tool/ToolScreen';
import { Sentence, type SlotDef } from '../Tool/Sentence';
import { Notice, ProgressLine, useToolAnnounce } from '../Tool/parts';
import { PhotoEditor, type PhotoEditorResult } from '../Tool/PhotoEditor';
import { useRemembered } from '../Tool/useRemembered';
import { StatusToast } from '../UI/StatusToast';
import { datedOutputName } from '../UI/format';
import { useToolScreen } from '../../hooks/useToolScreen';
import { useConfirmDiscard } from '../../hooks/useConfirmDiscard';
import { useFileDrop } from '../../hooks/useFileDrop';
import { normalizeImageFile } from '../../services/imageBrowser';
import { imageProblemOf } from '../../services/imageIntake';
import { downloadBlob } from '../../services/pdfShared';
import { idCardLayout, type IdCardPaper, type PhotoEdit } from '../../services/photoEditMath';
import type { ProcessingStatus } from '../../types';

/**
 * ID card (Play review, 4 Dec 2026: "id card Front and back option should be there"): a photo of
 * the front and one of the back, each cropped, placed on one A4 or Letter page at real card size
 * (85.6 x 54 mm), ready to print as a copy.
 */

type Side = 'front' | 'back';

interface SidePhoto {
  /** The photo as picked, upright and within the photo cap; every edit starts from it. */
  source: File;
  edit?: PhotoEdit;
  /** The photo as it will be placed (cropped, turned, filtered). */
  file: File;
  url: string;
}

const PAPERS: readonly IdCardPaper[] = ['a4', 'letter'];

function ChoiceRow<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (next: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="tk-chipgroup">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className="tk-chip tk-choice chef-pressable"
        >{option.label}</button>
      ))}
    </div>
  );
}

export const IdCardPDF: React.FC = () => {
  useI18n();
  const screen = useToolScreen();
  const announce = useToolAnnounce();
  const [photos, setPhotos] = useState<Partial<Record<Side, SidePhoto>>>({});
  const [paper, setPaper] = useRemembered<IdCardPaper>('paper', 'a4', (value) => PAPERS.includes(value));
  const [status, setStatus] = useState<ProcessingStatus>({ isProcessing: false, progress: 0, message: '' });
  const [loading, setLoading] = useState<Side | null>(null);
  const [editing, setEditing] = useState<Side | null>(null);
  const [saved, setSaved] = useState<Partial<Record<Side, SidePhoto>> | null>(null);
  /** The second photo of a pair dropped together: cropped when the first one is done. */
  const cropNextRef = useRef<Side | null>(null);
  const inputs = { front: useRef<HTMLInputElement>(null), back: useRef<HTMLInputElement>(null) };
  const urls = useRef(new Set<string>());
  const hasWork = Boolean(photos.front || photos.back);
  const discardSheet = useConfirmDiscard(hasWork && photos !== saved);
  const busy = status.isProcessing;

  useEffect(() => () => { urls.current.forEach((url) => URL.revokeObjectURL(url)); }, []);

  const sideName = (side: Side) => (side === 'front' ? t('id-card.front') : t('id-card.back'));

  const replacePhoto = (side: Side, next: SidePhoto | undefined) => {
    setPhotos((current) => {
      const old = current[side];
      if (old && old.url !== next?.url) {
        URL.revokeObjectURL(old.url);
        urls.current.delete(old.url);
      }
      if (next) urls.current.add(next.url);
      return { ...current, [side]: next };
    });
  };

  /** True when the photo was taken in. */
  const pick = async (side: Side, file: File | undefined): Promise<boolean> => {
    if (!file) return false;
    if (!file.type.startsWith('image/') && !/\.(heic|heif)$/i.test(file.name)) {
      setStatus({ isProcessing: false, progress: 0, message: '', error: t('image-to-pdf.that.file.is.not.a.picture.choose.a.f92482') });
      return false;
    }
    setLoading(side);
    setStatus({ isProcessing: false, progress: 0, message: '' });
    try {
      const source = await normalizeImageFile(file);
      replacePhoto(side, { source, file: source, url: URL.createObjectURL(source) });
      return true;
    } catch (error) {
      setStatus({
        isProcessing: false,
        progress: 0,
        message: '',
        error: imageProblemOf(error) === 'too-large'
          ? t('image-intake.this.picture.is.too.large.to.open.c199e6')
          : t('image-browser.image.could.not.be.decoded.7984a8'),
      });
      return false;
    } finally {
      setLoading(null);
    }
  };

  /** The photo is cropped right away: a card is a small part of most photos. */
  const pickAndCrop = async (side: Side, file: File | undefined) => {
    if (await pick(side, file)) setEditing(side);
  };

  const closeEditor = () => {
    setEditing(cropNextRef.current);
    cropNextRef.current = null;
  };

  const applyEdit = (result: PhotoEditorResult) => {
    const side = editing;
    closeEditor();
    const current = side ? photos[side] : undefined;
    if (!side || !current) return;
    replacePhoto(side, { source: current.source, edit: result.edit, file: result.file, url: URL.createObjectURL(result.file) });
    announce(t('id-card.edited', { v0: sideName(side) }));
  };

  // Pictures dropped on the screen fill the empty sides, the front first. With none empty a drop
  // changes nothing and says so: the photo there, and its crop, go only when Replace is pressed.
  useFileDrop({
    accept: 'image/*',
    onFiles: async (files: File[]) => {
      if (busy || loading || editing) return;
      const [side, other] = (['front', 'back'] as const).filter((name) => !photos[name]);
      if (!side) {
        setStatus({ isProcessing: false, progress: 0, message: '', error: t('id-card.bothFilled') });
        return;
      }
      const first = await pick(side, files[0]);
      const second = other !== undefined && files.length > 1 && await pick(other, files[1]);
      cropNextRef.current = first && second ? other : null;
      setEditing(first ? side : second ? other : null);
    },
  });

  const make = async () => {
    if (!photos.front || !photos.back || busy) return;
    setStatus({ isProcessing: true, progress: 30, message: t('id-card.making') });
    try {
      const { createIdCardPdf } = await import('../../services/idCardPdf');
      const bytes = await createIdCardPdf(photos.front.file, photos.back.file, paper);
      downloadBlob(new Blob([bytes], { type: 'application/pdf' }), datedOutputName(t('id-card.fileWord'), 'pdf'), 'application/pdf', { screen });
      setSaved(photos);
      setStatus({ isProcessing: false, progress: 100, message: t('id-card.ready') });
    } catch {
      setStatus({ isProcessing: false, progress: 0, message: '', error: t('id-card.failed') });
    }
  };

  const title = t('id-card.title');
  const paperLabel = t('id-card.paper');
  const paperText = paper === 'a4' ? t('id-card.paper.a4') : t('id-card.paper.letter');
  const paperSlot: SlotDef = {
    label: paperLabel,
    text: paperText,
    editor: (
      <ChoiceRow
        label={paperLabel}
        value={paper}
        options={[{ value: 'a4' as IdCardPaper, label: t('id-card.paper.a4') }, { value: 'letter' as IdCardPaper, label: t('id-card.paper.letter') }]}
        onChange={setPaper}
      />
    ),
  };

  const layout = idCardLayout(paper);
  const box = (slot: { x: number; y: number; width: number; height: number }): React.CSSProperties => ({
    left: `${(slot.x / layout.page.width) * 100}%`,
    top: `${((layout.page.height - slot.y - slot.height) / layout.page.height) * 100}%`,
    width: `${(slot.width / layout.page.width) * 100}%`,
    height: `${(slot.height / layout.page.height) * 100}%`,
  });

  const sideBlock = (side: Side) => {
    const photo = photos[side];
    const name = sideName(side);
    return (
      <section key={side} className="tk-idcard-side" aria-labelledby={`id-card-${side}`}>
        <h2 id={`id-card-${side}`} className="tk-idcard-head">{name}</h2>
        <input
          ref={inputs[side]}
          type="file"
          accept="image/*"
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          data-id-card-input={side}
          onChange={(event) => { void pickAndCrop(side, event.target.files?.[0]); event.target.value = ''; }}
        />
        {photo ? (
          <>
            <div className="tk-idcard-card"><img src={photo.url} alt={t('id-card.photoAlt', { v0: name })} /></div>
            <div className="tk-idcard-actions">
              <button type="button" className="tk-btn tk-btn-outline chef-pressable" disabled={busy} onClick={() => setEditing(side)} aria-label={t('id-card.editSide', { v0: name })}>
                <SlidersHorizontal aria-hidden size={18} /><span>{t('id-card.edit')}</span>
              </button>
              <button type="button" className="tk-btn tk-btn-outline chef-pressable" disabled={busy || loading !== null} onClick={() => inputs[side].current?.click()} aria-label={t('id-card.replaceSide', { v0: name })}>
                <RefreshCw aria-hidden size={18} /><span>{t('id-card.replace')}</span>
              </button>
            </div>
          </>
        ) : (
          <button type="button" className="tk-idcard-pick chef-pressable" disabled={busy || loading !== null} onClick={() => inputs[side].current?.click()} data-id-card-pick={side}>
            {loading === side ? <Loader2 aria-hidden className="animate-spin" size={28} /> : <CreditCard aria-hidden size={28} />}
            <span>{side === 'front' ? t('id-card.chooseFront') : t('id-card.chooseBack')}</span>
          </button>
        )}
      </section>
    );
  };

  const body = (
    <div className="tk-idcard">
      <div className="tk-idcard-sides">{sideBlock('front')}{sideBlock('back')}</div>
      {hasWork && (
        <div className="tk-idcard-preview">
          <div
            className="tk-idcard-page"
            role="img"
            aria-label={t('id-card.preview')}
            style={{ aspectRatio: `${layout.page.width} / ${layout.page.height}` }}
            data-id-card-page={paper}
          >
            {(['front', 'back'] as const).map((side) => (
              <div key={side} className="tk-idcard-slot" style={box(layout[side])} data-empty={photos[side] ? undefined : ''}>
                {photos[side] && <img src={photos[side]!.url} alt="" />}
              </div>
            ))}
          </div>
        </div>
      )}
      <span role="status" aria-live="polite" className="sr-only">{loading ? t('make-pdf.adding.photos.137e59') : ''}</span>
    </div>
  );

  const missing = !photos.front && !photos.back ? 'both' : !photos.front ? 'front' : !photos.back ? 'back' : null;
  const notice = missing === 'both'
    ? <Notice>{t('id-card.need.both')}</Notice>
    : missing === 'front'
      ? <Notice tone="pending">{t('id-card.need.front')}</Notice>
      : missing === 'back'
        ? <Notice tone="pending">{t('id-card.need.back')}</Notice>
        : undefined;

  return (
    <ToolScreen
      title={title}
      kind="form"
      bodyLabel={title}
      body={body}
      holdsWork={hasWork}
      running={busy}
      sentence={(
        <Sentence
          template="sentence.idCard"
          groupLabel={t('sentence.groupLabel', { tool: title })}
          disabled={busy}
          slots={{ paper: paperSlot }}
        />
      )}
      notice={notice}
      onRun={() => void make()}
      runDisabled={busy || missing !== null || loading !== null}
      runLabel={<><CreditCard aria-hidden size={18} /><span>{t('id-card.run')}</span></>}
      progress={busy ? <ProgressLine label={status.message} /> : undefined}
      toast={<StatusToast status={status} />}
      extra={(
        <>
          {discardSheet}
          <PhotoEditor
            source={editing ? photos[editing]?.source ?? null : null}
            edit={editing ? photos[editing]?.edit : undefined}
            title={editing === 'back' ? t('id-card.cropBack') : t('id-card.cropFront')}
            onApply={applyEdit}
            onClose={closeEditor}
          />
        </>
      )}
    />
  );
};
