export type CompressionLevel = 'extreme' | 'recommended' | 'less';

export interface AdaptiveConfig {
  scale: number;
  quality: number;
  projectedDPI: number;
}

export const getAdaptiveConfig = (
  level: CompressionLevel,
  isTextHeavy: boolean,
): AdaptiveConfig => {
  const dpiMap: Record<CompressionLevel, number> = {
    extreme: 72,
    recommended: 144,
    less: 200,
  };
  const targetDPI = isTextHeavy ? Math.max(dpiMap[level], 96) : dpiMap[level];
  const baseQuality = level === 'extreme' ? 0.5 : level === 'recommended' ? 0.75 : 0.9;

  return {
    scale: Math.min(1, targetDPI / 144),
    quality: isTextHeavy ? Math.min(0.95, baseQuality + 0.08) : baseQuality,
    projectedDPI: targetDPI,
  };
};

export const getInterpolatedConfig = (
  sliderValue: number,
  isTextHeavy: boolean,
): AdaptiveConfig => {
  const minDPI = isTextHeavy ? 96 : 72;
  const maxDPI = 300;
  const dpi = minDPI + (sliderValue / 100) * (maxDPI - minDPI);

  return {
    scale: Math.min(1, dpi / 144),
    quality: 0.5 + (sliderValue / 200),
    projectedDPI: Math.round(dpi),
  };
};

/** Low, medium or high: the one word every screen uses for a setting's detail. */
export const qualityBand = (dpi: number): 'Low' | 'Medium' | 'High' => (dpi < 110 ? 'Low' : dpi < 175 ? 'Medium' : 'High');

/** A copy must be at least 5% smaller to be worth handing back (Compress PDF and Batch alike). */
export const isUsefulCompression = (originalSize: number, compressedSize: number): boolean =>
  compressedSize > 0 && compressedSize <= originalSize * 0.95;

/* ------------------------------------------------- Measured estimates --- */

/**
 * The container the rasterised pages are written into: one PDF object per page
 * plus a fixed trailer. Small next to the images, but on a 200-page document it
 * is the difference between an estimate that lands and one that reads low.
 */
export const PDF_CONTAINER_OVERHEAD_BYTES = 900;
export const PDF_PER_PAGE_OVERHEAD_BYTES = 220;

export interface CompressionSizeMeasurement {
  /** Mean bytes the real encoder produced for the pages it actually sampled. */
  bytesPerPage: number;
  pageCount: number;
  sampledPages: number;
}

/**
 * Project a whole-document size from pages that were genuinely encoded.
 *
 * A fixed ratio per setting is an average over someone else's corpus, so it predicts
 * a scanned page and a text page the same way and gets both wrong.
 * Measuring a page through the export's own encoder and multiplying by the page
 * count describes *this* document instead.
 */
export const projectCompressedSize = ({
  bytesPerPage,
  pageCount,
  sampledPages,
}: CompressionSizeMeasurement): number => {
  if (!(bytesPerPage > 0) || !(pageCount > 0) || !(sampledPages > 0)) return 0;
  return Math.round(
    bytesPerPage * pageCount + PDF_PER_PAGE_OVERHEAD_BYTES * pageCount + PDF_CONTAINER_OVERHEAD_BYTES,
  );
};

/** Which pages to encode for a sample: the first, the middle, and the last. */
export const samplePageIndices = (pageCount: number, maxSamples = 3): number[] => {
  if (pageCount <= 0) return [];
  const wanted = Math.max(1, Math.min(maxSamples, pageCount));
  const picks = new Set<number>();
  for (let index = 0; index < wanted; index += 1) {
    // Spread the picks across the document so a title page or a trailing blank
    // cannot stand in for the whole thing.
    picks.add(Math.min(pageCount - 1, Math.round((index * (pageCount - 1)) / Math.max(1, wanted - 1))));
  }
  return [...picks].sort((first, second) => first - second);
};
