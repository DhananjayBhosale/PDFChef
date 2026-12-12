import { t, type TranslationKey } from '../../services/i18n/core.ts';
import type { SeparatePath } from '../../services/saveSeparately.ts';
import { LocalizedError } from '../../services/i18n/errors.ts';

/**
 * How a Split into several parts is saved (owner decision 2026-11-17): separate PDFs or one ZIP.
 * The ZIP is always the result; this choice decides only what is saved automatically.
 * `'auto'` is the untouched value (overnight debate Q2): it is never written, and
 * `resolveSplitDelivery` turns it into one of the two choices.
 */
export type SplitDelivery = 'auto' | 'separate' | 'zip';
export type SplitDeliveryChoice = Exclude<SplitDelivery, 'auto'>;

export const DEFAULT_SPLIT_DELIVERY: SplitDelivery = 'auto';

/** Above this many parts, an untouched choice saves one ZIP where each part is its own download or share item. */
export const SEPARATE_PARTS_LIMIT = 10;

export const isSplitDelivery = (value: unknown): value is SplitDelivery => value === 'auto' || value === 'separate' || value === 'zip';

/**
 * The choice in effect. A choice the person made wins at any count. Untouched, it is one ZIP when
 * the parts would arrive as more than 10 downloads or share items, and separate PDFs otherwise:
 * a folder, the Android app, and a split by size (count unknown).
 */
export const resolveSplitDelivery = (
  stored: SplitDelivery,
  path: SeparatePath | null,
  partCount: number | null,
): SplitDeliveryChoice => {
  if (stored !== 'auto') return stored;
  if ((path === 'downloads' || path === 'share') && partCount !== null && partCount > SEPARATE_PARTS_LIMIT) return 'zip';
  return 'separate';
};

export interface SplitDeliveryLine {
  /** The sentence frame, with one `{delivery}` slot. */
  template: TranslationKey;
  /** The slot's words for each choice. */
  separate: string;
  zip: string;
}

/**
 * The line under the sentence, or null when there is no choice: the platform cannot save parts
 * one by one (the iOS app), or the split makes one part. A split by size cannot know its part
 * count in advance (`partCount` null), so its line names no number.
 */
export const splitDeliveryLine = (path: SeparatePath | null, partCount: number | null): SplitDeliveryLine | null => {
  if (!path) return null;
  if (partCount === null) {
    return {
      template: 'split.delivery.lineUnknown',
      separate: t('split.delivery.separate.unknown'),
      zip: t('split.delivery.zip.unknown'),
    };
  }
  if (partCount < 2) return null;
  return {
    template: 'split.delivery.line',
    separate: t('split.delivery.separate', { count: partCount }),
    zip: t('split.delivery.zip', { count: partCount }),
  };
};

/** What a split made, as far as the size check needs it (a `SplitResult`). */
interface SplitOutput {
  blob: { size: number };
  isArchive: boolean;
  largestPartBytes?: number;
  parts?: ReadonlyArray<{ blob: { size: number } }>;
}

const megabytes = (bytes: number) => Math.ceil(bytes / (1024 * 1024));

/**
 * Why a split cannot be kept on a platform with a file size limit (Android: 256 MB), said for Split,
 * or null when it can. The ZIP of the parts is always the result, so it is the file that must fit,
 * also when the parts are saved separately (PC-SPLIT-1, Dec 2026: a 279 MB PDF split into six parts
 * of at most 50 MB was refused with "split the PDF first"). Parts that fit but add up to more than
 * the limit: fewer pages per run (a smaller part size makes the same ZIP). A part that does not fit
 * on its own: fewer pages per file, or, splitting by size, a size the platform can save.
 * Compared as `assertOutputSize` (services/pdfShared.ts) compares, so the two never disagree.
 */
export const splitSizeRefusal = (
  result: SplitOutput,
  maximumBytes: number | undefined,
  mode: 'pageCount' | 'maximumSize',
): LocalizedError | null => {
  if (maximumBytes === undefined || result.blob.size <= maximumBytes) return null;
  const largestPart = result.isArchive
    ? result.largestPartBytes ?? Math.max(0, ...(result.parts ?? []).map((part) => part.blob.size))
    : result.blob.size;
  const values = { v0: megabytes(largestPart), v1: megabytes(maximumBytes) };
  if (largestPart > maximumBytes) {
    return new LocalizedError(mode === 'maximumSize' ? 'split.tooLarge.partSize' : 'split.tooLarge.part', values);
  }
  return new LocalizedError('split.tooLarge.zip', { ...values, v0: megabytes(result.blob.size) });
};
