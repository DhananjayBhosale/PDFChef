import React, { useEffect, useRef, useState } from 'react';
import { RotateCcw, RotateCw } from 'lucide-react';
import { formatNumber, t } from '../../services/i18n/core.ts';
import { useI18n } from '../../services/i18n/react';
import { Button, SegmentedControl, Sheet, StatusLine } from '../UI/Primitives';
import { CropFrame } from './CropFrame';
import { applyPhotoEdit, decodePhotoForPreview, photoEditPreview, type EditedPhoto } from '../../services/photoEdit';
import { NO_PHOTO_EDIT, PHOTO_CROP_MAX, turnPhotoEdit, type PhotoEdit } from '../../services/photoEditMath';
import type { PhotoFilter } from '../../services/imagePixels';

/**
 * One photo's crop, quarter turns and filter (Play review, 8 Dec 2026: "we make the photo to pdf
 * but we don't have to change any areas cut or apply any filter"). The frame is the Crop tool's,
 * drawn over the turned and filtered photo; Apply redraws the photo at full size on this device.
 *
 * The edit is always applied to the photo as it was picked (`source`), never to an earlier edited
 * copy, so editing twice does not lose quality twice.
 */
export interface PhotoEditorResult extends EditedPhoto {
  edit: PhotoEdit;
}

const CROP_EDGE_KEYS = {
  top: 'crop.edge.top',
  right: 'crop.edge.right',
  bottom: 'crop.edge.bottom',
  left: 'crop.edge.left',
} as const;

export const PhotoEditor: React.FC<{
  /** The photo as it was picked (already upright and within the photo cap). */
  source: File | null;
  /** The edit it has now, to start from. */
  edit?: PhotoEdit;
  title?: string;
  onApply: (result: PhotoEditorResult) => void;
  onClose: () => void;
  /** Applied at this cap instead of the device's photo cap (an ID card needs far fewer pixels). */
  maxPixels?: number;
}> = ({ source, edit: startEdit, title, onApply, onClose, maxPixels }) => {
  useI18n();
  const open = source !== null;
  const [edit, setEdit] = useState<PhotoEdit>(startEdit ?? NO_PHOTO_EDIT);
  const [preview, setPreview] = useState<{ url: string; width: number; height: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const decodedRef = useRef<Awaited<ReturnType<typeof decodePhotoForPreview>> | null>(null);
  const [decodedFor, setDecodedFor] = useState<File | null>(null);

  // A new photo starts from its own edit.
  useEffect(() => {
    if (!source) return undefined;
    setEdit(startEdit ?? NO_PHOTO_EDIT);
    setProblem('');
    let cancelled = false;
    void decodePhotoForPreview(source).then((decoded) => {
      if (cancelled) { decoded.release(); return; }
      decodedRef.current?.release();
      decodedRef.current = decoded;
      setDecodedFor(source);
    }).catch(() => { if (!cancelled) setProblem(t('photo-editor.failed')); });
    return () => {
      cancelled = true;
    };
    // The edit to start from is read when the photo changes, not on every parent render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  // Released when the editor closes.
  useEffect(() => {
    if (open) return undefined;
    decodedRef.current?.release();
    decodedRef.current = null;
    setDecodedFor(null);
    setPreview(null);
    return undefined;
  }, [open]);
  useEffect(() => () => decodedRef.current?.release(), []);

  // The turned, filtered photo the frame is drawn over.
  useEffect(() => {
    const decoded = decodedRef.current;
    if (!decoded || !decodedFor) return undefined;
    let cancelled = false;
    let made: string | null = null;
    void photoEditPreview(decoded.source, decoded.width, decoded.height, { rotation: edit.rotation, filter: edit.filter })
      .then((next) => {
        made = next.url;
        if (cancelled) { URL.revokeObjectURL(next.url); return; }
        setPreview(next);
      })
      .catch(() => { if (!cancelled) setProblem(t('photo-editor.failed')); });
    return () => {
      cancelled = true;
      if (made) {
        const stale = made;
        // Kept until the next preview is on screen, so the photo never blinks.
        window.setTimeout(() => URL.revokeObjectURL(stale), 1000);
      }
    };
  }, [decodedFor, edit.rotation, edit.filter]);

  const apply = async () => {
    if (!source || busy) return;
    setBusy(true);
    setProblem('');
    try {
      const result = await applyPhotoEdit(source, edit, { maxPixels });
      onApply({ ...result, edit });
    } catch {
      setProblem(t('photo-editor.failed'));
    } finally {
      setBusy(false);
    }
  };

  const filterOptions: { value: PhotoFilter; label: string }[] = [
    { value: 'original', label: t('photo-editor.filter.original') },
    { value: 'document', label: t('photo-editor.filter.document') },
    { value: 'grayscale', label: t('photo-editor.filter.grayscale') },
    { value: 'bw', label: t('photo-editor.filter.bw') },
  ];

  return (
    <Sheet
      open={open}
      onClose={onClose}
      dismissible={!busy}
      title={title ?? t('photo-editor.title')}
      footer={(
        <>
          <Button tone="secondary" disabled={busy} onClick={onClose}>{t('output-center.cancel.19766e')}</Button>
          <Button tone="primary" busy={busy} disabled={busy || !preview} onClick={() => void apply()} data-photo-apply="">{t('photo-editor.apply')}</Button>
        </>
      )}
    >
      <div className="tk-photoedit">
        <div className="tk-photoedit-stage" data-photo-stage="">
          {preview ? (
            <CropFrame
              src={preview.url}
              pageWidth={preview.width}
              pageHeight={preview.height}
              margins={edit.crop}
              onChange={(crop) => setEdit((current) => ({ ...current, crop }))}
              labels={{ top: t(CROP_EDGE_KEYS.top), right: t(CROP_EDGE_KEYS.right), bottom: t(CROP_EDGE_KEYS.bottom), left: t(CROP_EDGE_KEYS.left) }}
              valueText={(value) => t('photo-editor.edgeValue', { v0: formatNumber(value) })}
              alt={t('photo-editor.alt')}
              disabled={busy}
              max={PHOTO_CROP_MAX}
            />
          ) : (
            <p role="status" className="tk-crop-state">{t('file-preview.loading')}</p>
          )}
        </div>
        <div className="tk-photoedit-turns">
          <button type="button" className="tk-btn tk-btn-outline chef-pressable" disabled={busy || !preview} onClick={() => setEdit((current) => turnPhotoEdit(current, 'left'))}>
            <RotateCcw aria-hidden size={18} /><span>{t('photo-editor.rotateLeft')}</span>
          </button>
          <button type="button" className="tk-btn tk-btn-outline chef-pressable" disabled={busy || !preview} onClick={() => setEdit((current) => turnPhotoEdit(current, 'right'))}>
            <RotateCw aria-hidden size={18} /><span>{t('photo-editor.rotateRight')}</span>
          </button>
        </div>
        <SegmentedControl
          label={t('photo-editor.filter')}
          value={edit.filter}
          columns={4}
          options={filterOptions}
          onChange={(filter) => setEdit((current) => ({ ...current, filter }))}
        />
        {problem && <StatusLine tone="danger">{problem}</StatusLine>}
      </div>
    </Sheet>
  );
};
