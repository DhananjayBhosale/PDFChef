import { t, type TranslationKey } from '../../services/i18n/core.ts';
import type { SeparatePath } from '../../services/saveSeparately.ts';
import { LocalizedError } from '../../services/i18n/errors.ts';
import english from '../../services/i18n/en-US.ts';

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
}

/**
 * The parts to save as separate PDFs instead of a ZIP that is too big to keep (owner, 14 Dec 2026:
 * "yes, separate PDFs"), or null. Only when the ZIP is over the platform's limit (Android: 256 MB)
 * and every part fits it on its own; a ZIP that fits stays the result, and a part over the limit
 * keeps today's refusal (`splitSizeRefusal`). The split hands its parts over for this
 * (`keepParts` set to the limit), so they need not be read back out of the ZIP.
 */
export const oversizedZipParts = <Part extends { blob: { size: number } }>(
  result: SplitOutput & { parts?: readonly Part[] },
  maximumBytes: number | undefined,
): readonly Part[] | null => {
  if (maximumBytes === undefined || !result.isArchive || result.blob.size <= maximumBytes) return null;
  if (!result.parts?.length || result.parts.some((part) => part.blob.size > maximumBytes)) return null;
  return result.parts;
};

/** Whole megabytes, rounded up, as the size messages show them (and as `assertOutputSize` does). */
export const megabytes = (bytes: number) => Math.ceil(bytes / (1024 * 1024));

/**
 * Why a split cannot be kept on a platform with a file size limit (Android: 256 MB), said for Split,
 * or null when it can. The ZIP of the parts is always the result, so it is the file that must fit,
 * also when the parts are saved separately (PC-SPLIT-1, Dec 2026: a 279 MB PDF split into six parts
 * of at most 50 MB was refused with "split the PDF first"). The ZIP is stored, so it is at least the
 * sum of its parts: smaller parts make the same ZIP, even when one part alone is over the limit, and
 * only fewer pages per run make it fit. A split into one part is that PDF itself.
 * Compared as `assertOutputSize` (services/pdfShared.ts) compares, so the two never disagree.
 */
export const splitSizeRefusal = (result: SplitOutput, maximumBytes: number | undefined): LocalizedError | null => {
  if (maximumBytes === undefined || result.blob.size <= maximumBytes) return null;
  // Named, because "fewer pages" could be read as "Pages per file", which only makes more parts.
  return new LocalizedError(
    result.isArchive ? 'split.tooLarge.zip' : 'split.tooLarge.single',
    // The English label too, for the error's own message (the console); the screen shows the translated one.
    { v0: megabytes(result.blob.size), v1: megabytes(maximumBytes), v2: english['split-pdf.pages.to.include.225127'] },
    { v2: 'split-pdf.pages.to.include.225127' },
  );
};

/** A part to save, under the name it is saved with, in the shape the platform's saves take. */
export interface OversizedPart { name: string; blob: Blob }

export interface OversizedSaveOptions {
  parts: readonly OversizedPart[];
  /** The person's settings: "Save results automatically" and "Keep results in Recent". */
  settings: { autoDownload: boolean; keepLocalHistory: boolean };
  /** Writes one file where results are saved (Android: Download/PDF Chef). */
  saveFresh: (result: { blob: Blob; name: string; mimeType: string; toolPath?: string }) => Promise<unknown>;
  /** Keeps one file in Recent, where the platform has it. */
  keepFresh?: (result: { blob: Blob; name: string; mimeType: string; toolPath?: string }) => Promise<unknown>;
  toolPath: string;
  /** Cancel, or the screen closing: the parts not yet written are left. */
  signal?: AbortSignal;
  /** Before each part: its number and the total. */
  onProgress?: (current: number, total: number) => void;
}

export interface OversizedSaveOutcome {
  saved: number;
  count: number;
  /** Where the line says the parts are: Download/PDF Chef (`downloads`) or Recent. */
  where: 'downloads' | 'recent';
  /** Parts also (or only) kept in Recent: Recent is told to refresh. */
  keptInRecent: number;
  cancelled: boolean;
  /** The first failure, said when nothing was saved. */
  error?: unknown;
}

/** True when the parts would be written to Downloads although "Save results automatically" is off. */
export const oversizedNeedsYes = (settings: OversizedSaveOptions['settings'], canKeep: boolean): boolean =>
  !settings.autoDownload && !(settings.keepLocalHistory && canKeep);

/**
 * Saves the parts of a ZIP too big to keep (owner, 14 Dec 2026), one by one, as a result is saved:
 * - "Save results automatically" on: each part is written to Download/PDF Chef, and also kept in
 *   Recent when "Keep results in Recent" is on (a result is both saved and kept then).
 * - off, with Recent on: each part is kept in Recent.
 * - both off: Split asks first (`oversizedNeedsYes`); after a yes each part is written to
 *   Download/PDF Chef. Nothing else could hold them: no ZIP is kept and the strip shows none.
 * A failed part is left out and the rest go on; Cancel, or the screen closing, leaves the rest.
 */
export const saveOversizedSplitParts = async (options: OversizedSaveOptions): Promise<OversizedSaveOutcome> => {
  const { parts, settings, saveFresh, keepFresh, toolPath, signal, onProgress } = options;
  const exporting = settings.autoDownload || !settings.keepLocalHistory || !keepFresh;
  const keeping = settings.keepLocalHistory && Boolean(keepFresh);
  const outcome: OversizedSaveOutcome = { saved: 0, count: parts.length, where: exporting ? 'downloads' : 'recent', keptInRecent: 0, cancelled: false };
  for (const [index, part] of parts.entries()) {
    if (signal?.aborted) { outcome.cancelled = true; break; }
    onProgress?.(index + 1, parts.length);
    const fresh = { blob: part.blob, name: part.name, mimeType: 'application/pdf', toolPath };
    try {
      if (exporting) await saveFresh(fresh);
    } catch (error) {
      outcome.error ??= error;
      continue;
    }
    if (keeping) {
      try {
        await keepFresh!(fresh);
        outcome.keptInRecent += 1;
      } catch (error) {
        // Written to Downloads, the part is saved; only kept in Recent, it is not.
        if (!exporting) { outcome.error ??= error; continue; }
        console.warn('A split part was saved but could not be kept in Recent.', error);
      }
    }
    outcome.saved += 1;
  }
  return outcome;
};

/**
 * The line after the parts were saved: what was saved and where. It stays on the screen
 * (`lasting`), since no result strip follows to hold it. Some parts not saved, after a failure or
 * a Cancel, is said as the split's error, which also stays; nothing saved throws the cause.
 */
export const oversizedSplitLine = (outcome: OversizedSaveOutcome, zipBytes: number, exportFolder: string | undefined): { message: string; lasting?: boolean } | { error: string } => {
  const { saved, count } = outcome;
  const folder = outcome.where === 'recent' ? t('app-shell.recent.690dbe') : exportFolder;
  if (saved === count) {
    return { message: folder ? t('split.tooLarge.savedSeparately', { count, v0: megabytes(zipBytes), folder }) : t('output.separate.saved', { count }), lasting: true };
  }
  if (saved === 0) {
    if (outcome.cancelled) return { message: t('split-pdf.split.cancelled.14898b') };
    if (outcome.error instanceof Error) throw outcome.error;
    throw new LocalizedError('split-pdf.split.failed.81d4dd');
  }
  // No ZIP and no kept result: a retry would save every part again, so no "try again" here.
  const line = folder ? t('split.tooLarge.savedSome', { saved, count, folder }) : t('output.separate.saved', { count: saved });
  return { error: line };
};
