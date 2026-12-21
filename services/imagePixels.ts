/**
 * Pixel work on RGBA buffers, kept free of the DOM so it runs (and is tested) in Node as well as
 * in the browser: the paper behind a photographed page or signature, the document filters of the
 * photo editor, and the ink of a signature with its paper made clear.
 *
 * Every function takes the buffer `ImageData.data` holds (RGBA, 8 bits a channel, rows top to
 * bottom) and its width and height.
 */

export type PhotoFilter = 'original' | 'document' | 'grayscale' | 'bw';

export const PHOTO_FILTERS: readonly PhotoFilter[] = ['original', 'document', 'grayscale', 'bw'];

export const isPhotoFilter = (value: unknown): value is PhotoFilter =>
  typeof value === 'string' && (PHOTO_FILTERS as readonly string[]).includes(value);

/** Rec. 601 luma, the brightness a reader sees. */
export const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

export interface PaperLight {
  /** Brightness of the paper at a pixel (1-255), read from a small grid and blended between cells. */
  at: (x: number, y: number) => number;
}

/**
 * The paper's brightness across the picture. A phone photo of paper is never one white: it is
 * lighter near the lamp and greyer in the shade. The picture is cut into cells; each cell keeps
 * its brightest pixels (the paper between strokes), a cell all ink borrows from its neighbours,
 * and the grid is smoothed so a shadow edge fades rather than steps.
 */
export const estimatePaperLight = (data: ArrayLike<number>, width: number, height: number): PaperLight => {
  const cell = Math.max(6, Math.round(Math.max(width, height) / 48));
  const cols = Math.max(1, Math.ceil(width / cell));
  const rows = Math.max(1, Math.ceil(height / cell));
  const grid = new Float32Array(cols * rows);
  const histogram = new Uint32Array(256);
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      histogram.fill(0);
      const x0 = col * cell;
      const y0 = row * cell;
      const x1 = Math.min(width, x0 + cell);
      const y1 = Math.min(height, y0 + cell);
      let count = 0;
      for (let y = y0; y < y1; y += 1) {
        let at = (y * width + x0) * 4;
        for (let x = x0; x < x1; x += 1, at += 4) {
          histogram[Math.round(luma(data[at], data[at + 1], data[at + 2]))] += 1;
          count += 1;
        }
      }
      // The 90th percentile: the paper, but not one shiny speck.
      const target = count * 0.1;
      let seen = 0;
      let level = 255;
      for (; level > 0; level -= 1) {
        seen += histogram[level];
        if (seen >= target) break;
      }
      grid[row * cols + col] = level;
    }
  }
  // A cell covered by a thick stroke reads dark: take the brightest of it and its neighbours.
  const dilated = new Float32Array(grid.length);
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      let best = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const r = row + dy;
          const c = col + dx;
          if (r < 0 || c < 0 || r >= rows || c >= cols) continue;
          best = Math.max(best, grid[r * cols + c]);
        }
      }
      dilated[row * cols + col] = best;
    }
  }
  const smooth = new Float32Array(grid.length);
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      let sum = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const r = row + dy;
          const c = col + dx;
          if (r < 0 || c < 0 || r >= rows || c >= cols) continue;
          sum += dilated[r * cols + c];
          n += 1;
        }
      }
      smooth[row * cols + col] = Math.max(1, sum / n);
    }
  }
  return {
    at: (x, y) => {
      // Bilinear between cell centres.
      const gx = Math.min(cols - 1, Math.max(0, (x + 0.5) / cell - 0.5));
      const gy = Math.min(rows - 1, Math.max(0, (y + 0.5) / cell - 0.5));
      const c0 = Math.floor(gx);
      const r0 = Math.floor(gy);
      const c1 = Math.min(cols - 1, c0 + 1);
      const r1 = Math.min(rows - 1, r0 + 1);
      const fx = gx - c0;
      const fy = gy - r0;
      const top = smooth[r0 * cols + c0] * (1 - fx) + smooth[r0 * cols + c1] * fx;
      const bottom = smooth[r1 * cols + c0] * (1 - fx) + smooth[r1 * cols + c1] * fx;
      return top * (1 - fy) + bottom * fy;
    },
  };
};

/** Otsu's threshold of a 256-bin histogram: the level that best splits it into two groups. */
export const otsuThreshold = (histogram: ArrayLike<number>): number => {
  let total = 0;
  let sum = 0;
  for (let level = 0; level < 256; level += 1) {
    total += histogram[level];
    sum += level * histogram[level];
  }
  if (total === 0) return 128;
  let below = 0;
  let belowSum = 0;
  let best = 0;
  let threshold = 128;
  for (let level = 0; level < 256; level += 1) {
    below += histogram[level];
    if (below === 0) continue;
    const above = total - below;
    if (above === 0) break;
    belowSum += level * histogram[level];
    const meanBelow = belowSum / below;
    const meanAbove = (sum - belowSum) / above;
    const between = below * above * (meanBelow - meanAbove) ** 2;
    if (between > best) {
      best = between;
      threshold = level;
    }
  }
  return threshold;
};

const clampByte = (value: number) => (value < 0 ? 0 : value > 255 ? 255 : Math.round(value));

/**
 * The filters of the photo editor, applied in place.
 *
 * - `document`: the paper made evenly white and the ink kept in its colour, a little stronger;
 *   what a scanner app calls "enhanced".
 * - `grayscale`: brightness only.
 * - `bw`: the paper white and everything darker than it black, the split chosen per photo.
 */
export const applyPhotoFilter = (data: Uint8ClampedArray, width: number, height: number, filter: PhotoFilter): void => {
  if (filter === 'original') return;
  if (filter === 'grayscale') {
    for (let at = 0; at < data.length; at += 4) {
      const value = clampByte(luma(data[at], data[at + 1], data[at + 2]));
      data[at] = value;
      data[at + 1] = value;
      data[at + 2] = value;
    }
    return;
  }
  const paper = estimatePaperLight(data, width, height);
  if (filter === 'document') {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const at = (y * width + x) * 4;
        const scale = 255 / paper.at(x, y);
        for (let channel = 0; channel < 3; channel += 1) {
          // Divide out the light, then levels: paper (from 88%) clips to white, ink deepens.
          const lifted = Math.min(1, (data[at + channel] * scale) / 255);
          const level = Math.min(1, Math.max(0, (lifted - 0.1) / 0.78));
          data[at + channel] = clampByte(255 * level ** 1.25);
        }
      }
    }
    return;
  }
  // Black and white: the brightness relative to the paper, split where the photo splits best.
  const relative = new Uint8Array(width * height);
  const histogram = new Uint32Array(256);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const at = index * 4;
      const value = clampByte((luma(data[at], data[at + 1], data[at + 2]) / paper.at(x, y)) * 255);
      relative[index] = value;
      histogram[value] += 1;
    }
  }
  // An almost blank page has no second group; keep faint marks, never black out the paper.
  const threshold = Math.min(215, Math.max(120, otsuThreshold(histogram)));
  for (let index = 0; index < relative.length; index += 1) {
    const value = relative[index] < threshold ? 0 : 255;
    const at = index * 4;
    data[at] = value;
    data[at + 1] = value;
    data[at + 2] = value;
  }
};

export interface InkBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The box around what is drawn (alpha over `minAlpha`), with `pad` pixels of room, or null when
 * nothing is. A row or column needs a few inked pixels to count, so one stray speck in a corner
 * does not stretch the box across the whole picture.
 */
export const inkBounds = (data: ArrayLike<number>, width: number, height: number, minAlpha = 24, pad = 0): InkBounds | null => {
  const rowCounts = new Uint32Array(height);
  const colCounts = new Uint32Array(width);
  let total = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] > minAlpha) {
        rowCounts[y] += 1;
        colCounts[x] += 1;
        total += 1;
      }
    }
  }
  if (total === 0) return null;
  // Lines with fewer inked pixels than this are specks; a thin stroke still clears it.
  const speck = Math.max(1, Math.min(3, Math.floor(total / 200)));
  const first = (counts: Uint32Array) => counts.findIndex((count) => count >= speck);
  const last = (counts: Uint32Array) => {
    for (let index = counts.length - 1; index >= 0; index -= 1) if (counts[index] >= speck) return index;
    return -1;
  };
  let top = first(rowCounts);
  let left = first(colCounts);
  let bottom = last(rowCounts);
  let right = last(colCounts);
  if (top < 0 || left < 0) {
    top = rowCounts.findIndex((count) => count > 0);
    left = colCounts.findIndex((count) => count > 0);
    bottom = height - 1 - [...rowCounts].reverse().findIndex((count) => count > 0);
    right = width - 1 - [...colCounts].reverse().findIndex((count) => count > 0);
  }
  const x0 = Math.max(0, left - pad);
  const y0 = Math.max(0, top - pad);
  const x1 = Math.min(width - 1, right + pad);
  const y1 = Math.min(height - 1, bottom + pad);
  return { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
};

export interface SignatureInkOptions {
  /** Ink pushed toward black, keeping its hue: a pale ballpoint photographed in shade prints dark. */
  darken?: boolean;
}

/**
 * A photographed signature with its paper made clear, in place: the paper becomes transparent,
 * however grey or unevenly lit it was, and the ink keeps its own colour (blue stays blue). The
 * edge of every stroke fades rather than steps, so the signature does not look cut out.
 *
 * Returns how much of the picture is ink (0-1), so a caller can tell a blank picture.
 */
export const clearSignaturePaper = (data: Uint8ClampedArray, width: number, height: number, options: SignatureInkOptions = {}): number => {
  const paper = estimatePaperLight(data, width, height);
  const relative = new Uint8Array(width * height);
  const histogram = new Uint32Array(256);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const at = index * 4;
      const value = clampByte((luma(data[at], data[at + 1], data[at + 2]) / paper.at(x, y)) * 255);
      relative[index] = value;
      histogram[value] += 1;
    }
  }
  // Ink is the dark group; the paper's grain sits just under 255. The split is held in a band so
  // a page with hardly any ink still keeps it, and a grey card is not read as ink.
  const split = Math.min(225, Math.max(150, otsuThreshold(histogram)));
  const solid = Math.max(40, split - 70);
  let inked = 0;
  for (let index = 0; index < relative.length; index += 1) {
    const at = index * 4;
    const value = relative[index];
    const sourceAlpha = data[at + 3] / 255;
    if (value >= split) {
      data[at + 3] = 0;
      continue;
    }
    const coverage = value <= solid ? 1 : (split - value) / (split - solid);
    data[at + 3] = clampByte(255 * coverage * sourceAlpha);
    if (coverage > 0.5) inked += 1;
    // The ink's colour without the paper's light: divide by the paper, as the eye does.
    const x = index % width;
    const y = (index - x) / width;
    const scale = 255 / paper.at(x, y);
    let r = Math.min(255, data[at] * scale);
    let g = Math.min(255, data[at + 1] * scale);
    let b = Math.min(255, data[at + 2] * scale);
    // A pixel at the stroke's edge is part paper: unmix it, so the edge is ink colour, not grey.
    if (coverage < 1 && coverage > 0) {
      r = 255 - (255 - r) / coverage;
      g = 255 - (255 - g) / coverage;
      b = 255 - (255 - b) / coverage;
    }
    if (options.darken) {
      // Keep the hue, drop the lightness to at most about a third.
      const light = Math.max(r, g, b);
      const factor = light > 90 ? 90 / light : 1;
      r *= factor;
      g *= factor;
      b *= factor;
    }
    data[at] = clampByte(r);
    data[at + 1] = clampByte(g);
    data[at + 2] = clampByte(b);
  }
  return relative.length ? inked / relative.length : 0;
};

/**
 * How a picture of `width` x `height` fits inside a box of `boxWidth` x `boxHeight` without
 * changing its shape: as large as it can be and centred (`contain`), or filling the box with the
 * overflow cut evenly from both sides (`cover`). Never stretched either way.
 */
export const fitInside = (
  width: number,
  height: number,
  boxWidth: number,
  boxHeight: number,
  mode: 'contain' | 'cover' = 'contain',
) => {
  if (width <= 0 || height <= 0 || boxWidth <= 0 || boxHeight <= 0) {
    return { x: 0, y: 0, width: boxWidth, height: boxHeight };
  }
  const scale = mode === 'contain'
    ? Math.min(boxWidth / width, boxHeight / height)
    : Math.max(boxWidth / width, boxHeight / height);
  const drawnWidth = width * scale;
  const drawnHeight = height * scale;
  return { x: (boxWidth - drawnWidth) / 2, y: (boxHeight - drawnHeight) / 2, width: drawnWidth, height: drawnHeight };
};
