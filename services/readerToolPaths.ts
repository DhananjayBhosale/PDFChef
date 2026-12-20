/**
 * The tools a reader offers for the open PDF: every tool that works on one PDF. The web reader
 * (ViewPDF), the iOS reader and the Android reader all use this list, and the native readers keep
 * the same paths (ios PdfChefReaderViewController, android PdfReaderLaunchContract). Review F-28
 * added Remove blank pages, Header and footer, Crop, Extract images and the three clean-up tools.
 */
export const READER_TOOL_PATHS = [
  '/compress',
  '/merge',
  '/split',
  '/edit',
  '/make-fillable',
  '/sign',
  '/watermark',
  '/protect',
  '/unlock',
  '/delete-pages',
  '/remove-blank-pages',
  '/page-numbers',
  '/header-footer',
  '/reorder',
  '/rotate',
  '/crop',
  '/flatten',
  '/extract',
  '/extract-images',
  '/pdf-to-jpg',
  '/pdf-to-word',
  '/ocr',
  '/metadata',
  '/remove-metadata',
  '/remove-annotations',
  '/sanitize',
  '/repair',
  '/compare',
] as const;

export type ReaderToolPath = typeof READER_TOOL_PATHS[number];
