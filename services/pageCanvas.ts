/**
 * The 2D context every PDF page is drawn into: a software canvas (`willReadFrequently`), which is
 * also what PDF.js uses by default. On the Android emulator's GPU canvas a form page lost its white
 * background outside the area later drawing touched, and showed and saved black (fix round 2 Dec
 * 2026, item 1). The option counts only on a canvas's first `getContext` call, so a page canvas
 * must get its context here first.
 */
export const pageCanvasContext = (canvas: HTMLCanvasElement, { alpha = true }: { alpha?: boolean } = {}) =>
  canvas.getContext('2d', { alpha, willReadFrequently: true }) as CanvasRenderingContext2D | null;

/** Paints white behind what is drawn, so no pixel of a saved page is left see-through (black in a JPEG). */
export const whiteBehind = (context: CanvasRenderingContext2D) => {
  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalCompositeOperation = 'destination-over';
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, context.canvas.width, context.canvas.height);
  context.restore();
};
