/** Minimal ICC profiles for tests (not a test file itself). */
export const SRGB = [[0.4361, 0.2225, 0.0139], [0.3851, 0.7169, 0.0971], [0.1431, 0.0606, 0.7141]];
export const DISPLAY_P3 = [[0.5151, 0.2412, -0.0011], [0.292, 0.6922, 0.0419], [0.1571, 0.0666, 0.7841]];

/** A minimal RGB matrix/curve profile: three XYZ primaries sharing one tone curve. */
export const profile = (primaries: number[][], curve: number[], space = 'RGB ') => {
  const bytes = new Uint8Array(132 + 6 * 12 + 3 * 20 + curve.length * 4);
  const view = new DataView(bytes.buffer);
  const write = (at: number, text: string) => [...text].forEach((c, i) => { bytes[at + i] = c.charCodeAt(0); });
  write(16, space);
  view.setUint32(128, 6);
  const curveAt = 132 + 6 * 12 + 3 * 20;
  ['rXYZ', 'gXYZ', 'bXYZ', 'rTRC', 'gTRC', 'bTRC'].forEach((tag, index) => {
    const entry = 132 + index * 12;
    write(entry, tag);
    view.setUint32(entry + 4, index < 3 ? 132 + 6 * 12 + index * 20 : curveAt);
  });
  primaries.forEach((xyz, index) => {
    const at = 132 + 6 * 12 + index * 20;
    write(at, 'XYZ ');
    xyz.forEach((value, axis) => view.setInt32(at + 8 + axis * 4, Math.round(value * 65536)));
  });
  curve.forEach((word, index) => view.setUint32(curveAt + index * 4, word));
  return bytes;
};
export const curv = (...words: number[]) => [0x63757276, 0, ...words];
export const gamma = (value: number) => curv(1, Math.round(value * 256) << 16);
