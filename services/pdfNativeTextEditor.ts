import { LocalizedError, nativeTextPlanningError } from './i18n/errors.ts';
import { t } from './i18n/core.ts';
import { init, type WrappedPdfiumModule } from '@embedpdf/pdfium';
import pdfiumWasmUrl from '@embedpdf/pdfium/pdfium.wasm?url';
import { boundsFitWithinCropBox, PDF_TEXT_OVERFLOW_MESSAGE } from './pdfTextEditSafety';
import {
  planNativePdfTextEdits,
  resolveNativePdfTextTarget,
  sameSourceRun,
  type NativePdfTextClearance,
  type NativePdfTextTarget,
  type NativePdfTextAppearance,
  type PdfSpaceRect,
  type PdfTextCharacterSnapshot,
  type PdfTextObjectSnapshot,
  type PlannedNativePdfTextEdit,
} from './pdfNativeTextPlanning';
import type { StrokedTextScale } from './pdfTextBlocks';

export type { NativePdfTextClearance };

const PDF_PAGE_OBJECT_TEXT = 1;
const PDF_PAGE_OBJECT_FORM = 5;
const PDF_TEXT_RENDER_MODE_INVISIBLE = 3;
const MAX_NATIVE_TEXT_FILE_BYTES = 64 * 1024 * 1024;
const MAX_FIRST_INSPECTION_MS = 400;
/**
 * How far a glyph the reader did not touch may sit from where it started, before the rewrite is
 * abandoned and the paragraph is redrawn instead.
 *
 * Two different things show up in this measurement and the threshold has to separate them. Writing
 * a text object back re-derives every advance, and float arithmetic alone shifts glyphs by a few
 * hundredths of a point — measured at 0.07 and 0.10 on documents whose text is otherwise untouched.
 * Where a PDF spaced its glyphs by hand, though, that spacing is lost and the same measurement
 * jumps to whole points: 1.4 typical and 2.9 at worst on one document here, which is text visibly
 * moving on the page. 0.15 sits an order of magnitude below the damage and twice above the noise,
 * and is itself finer than the thinnest rule a PDF can draw.
 */
const SERIALIZED_BOUNDS_TOLERANCE_POINTS = 0.15;

type PdfiumHeap = WrappedPdfiumModule['pdfium'] & {
  HEAPU8: Uint8Array;
};

type PdfiumEngine = WrappedPdfiumModule & { pdfium: PdfiumHeap };

export interface NativePdfTextEdit extends NativePdfTextTarget {
  pageIndex: number;
  replacementText: string;
  /** Keep the object's centre or right edge in place instead of its start (centred headings). */
  anchor?: 'center' | 'right';
}

export interface PdfTextRunPlacement {
  pageIndex: number;
  text: string;
  x: number;
  y: number;
}

export interface NativePdfTextCapability {
  supported: boolean;
  reason?: string;
  match?: {
    pdfRect: PdfSpaceRect;
    sourceRun: {
      text: string;
      start: number;
      end: number;
      pdfRect: PdfSpaceRect;
    };
    appearance?: NativePdfTextAppearance;
  };
}

interface CachedInspectionDocument {
  engine: PdfiumEngine;
  inputPointer: number;
  document: number;
}

interface PageObjectState {
  objectIndex: number;
  type: number;
  bounds?: PdfSpaceRect;
  text?: string;
  fontSize?: number;
  matrix?: [number, number, number, number, number, number];
  characters?: PdfTextCharacterSnapshot[];
}

interface SerializedPageExpectation {
  pageIndex: number;
  originalObjects: PageObjectState[];
  colours: string[];
  changes: Array<{
    objectIndex: number;
    replacementText: string;
    stablePrefixLength: number;
    originalStableSuffixStart: number;
    replacementStableSuffixStart: number;
    /** How far the object was moved along x to keep its anchor, in PDF points. */
    shiftX: number;
  }>;
}

let enginePromise: Promise<PdfiumEngine> | null = null;
let operationChain: Promise<unknown> = Promise.resolve();
const inspectionDocuments = new WeakMap<File, CachedInspectionDocument>();
const inspectionDisabledReasons = new WeakMap<File, string>();

const loadEngine = () => {
  enginePromise ??= (async () => {
    const response = await fetch(pdfiumWasmUrl);
    if (!response.ok) throw new LocalizedError("pdf-native-text-editor.the.local.pdf.text.engine.could.not.d6b23b");
    const wasmBinary = await response.arrayBuffer();
    const engine = await init({ wasmBinary }) as PdfiumEngine;
    engine.PDFiumExt_Init();
    return engine;
  })().catch((error) => {
    enginePromise = null;
    throw error;
  });
  return enginePromise;
};

const serializePdfiumOperation = <T>(operation: () => Promise<T>): Promise<T> => {
  const run = operationChain.then(operation, operation);
  operationChain = run.catch(() => undefined);
  return run;
};

const malloc = (engine: PdfiumEngine, size: number) => engine.pdfium.wasmExports.malloc(size);
const free = (engine: PdfiumEngine, pointer: number) => engine.pdfium.wasmExports.free(pointer);

const readFloat32 = (engine: PdfiumEngine, pointer: number) => (
  new DataView(engine.pdfium.HEAPU8.buffer).getFloat32(pointer, true)
);

const readFloat64 = (engine: PdfiumEngine, pointer: number) => (
  new DataView(engine.pdfium.HEAPU8.buffer).getFloat64(pointer, true)
);

const readUint32 = (engine: PdfiumEngine, pointer: number) => (
  new DataView(engine.pdfium.HEAPU8.buffer).getUint32(pointer, true)
);

const readUtf8 = (engine: PdfiumEngine, pointer: number, byteLength: number) => (
  new TextDecoder().decode(engine.pdfium.HEAPU8.slice(pointer, pointer + Math.max(0, byteLength - 1)))
);

const utf16Pointer = (engine: PdfiumEngine, text: string) => {
  const pointer = malloc(engine, (text.length + 1) * 2);
  const view = new DataView(engine.pdfium.HEAPU8.buffer);
  for (let index = 0; index < text.length; index += 1) {
    view.setUint16(pointer + index * 2, text.charCodeAt(index), true);
  }
  view.setUint16(pointer + text.length * 2, 0, true);
  return pointer;
};

/**
 * PDFium reports a hyphen that ends a line as U+0002, its mark for a word broken there. The PDF
 * stores a hyphen, PDF.js reads a hyphen, and the reader typed one, so that is what it is here.
 */
const fromPdfiumText = (text: string) => text.replace(/\u0002/g, '-');

/**
 * Whether two readings hold the same visible characters, in any order. PDFium can read a saved
 * page's text segments in another order than they were written (vertical or mixed-direction runs,
 * reordered marked content); where text sits is checked separately, by its glyph boxes.
 */
const sameInk = (first: string | undefined, second: string) => {
  const letters = (text: string) => [...fromPdfiumText(text).replace(/\s+/g, '')].sort().join('');
  return first !== undefined && letters(first) === letters(second);
};

const readTextObject = (
  engine: PdfiumEngine,
  object: number,
  textPage: number,
) => {
  const byteLength = engine.FPDFTextObj_GetText(object, textPage, 0, 0);
  if (byteLength <= 2) return '';
  const pointer = malloc(engine, byteLength);
  try {
    engine.FPDFTextObj_GetText(object, textPage, pointer, byteLength);
    return fromPdfiumText(new TextDecoder('utf-16le').decode(
      engine.pdfium.HEAPU8.slice(pointer, pointer + byteLength - 2),
    ));
  } finally {
    free(engine, pointer);
  }
};

const readObjectBounds = (engine: PdfiumEngine, object: number): PdfSpaceRect | undefined => {
  const pointers = [
    malloc(engine, 4),
    malloc(engine, 4),
    malloc(engine, 4),
    malloc(engine, 4),
  ] as [number, number, number, number];
  const [leftPointer, bottomPointer, rightPointer, topPointer] = pointers;
  try {
    if (!engine.FPDFPageObj_GetBounds(
      object,
      leftPointer,
      bottomPointer,
      rightPointer,
      topPointer,
    )) return undefined;
    return [
      readFloat32(engine, leftPointer),
      readFloat32(engine, bottomPointer),
      readFloat32(engine, rightPointer),
      readFloat32(engine, topPointer),
    ];
  } finally {
    pointers.forEach((pointer) => free(engine, pointer));
  }
};

const readEffectiveCropBox = (engine: PdfiumEngine, page: number): PdfSpaceRect => {
  const rectPointer = malloc(engine, 16);
  try {
    // PDFium intersects inherited MediaBox/CropBox values in unrotated PDF
    // coordinates, the same space used by its saved object/character bounds.
    if (!engine.FPDF_GetPageBoundingBox(page, rectPointer)) {
      throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.the.saved.page.adebe8");
    }
    // FS_RECTF is stored as left, top, right, bottom.
    return [
      readFloat32(engine, rectPointer),
      readFloat32(engine, rectPointer + 12),
      readFloat32(engine, rectPointer + 8),
      readFloat32(engine, rectPointer + 4),
    ];
  } finally {
    free(engine, rectPointer);
  }
};

/**
 * A text object's text and the box around its visible characters, or null if it has no ink.
 *
 * Read with a text page of its own, closed again at once: objects are removed while a page is
 * walked, and a text page kept open across that would still point at them.
 */
const readObjectInk = (engine: PdfiumEngine, page: number, object: number) => {
  const textPage = engine.FPDFText_LoadPage(page);
  if (!textPage) return null;
  const pointers = [malloc(engine, 8), malloc(engine, 8), malloc(engine, 8), malloc(engine, 8)];
  try {
    let ink: PdfSpaceRect | null = null;
    for (let index = 0; index < engine.FPDFText_CountChars(textPage); index += 1) {
      if (engine.FPDFText_GetTextObject(textPage, index) !== object) continue;
      const unicode = engine.FPDFText_GetUnicode(textPage, index);
      if (unicode <= 0 || unicode > 0x10ffff || !String.fromCodePoint(unicode).trim()) continue;
      if (!engine.FPDFText_GetCharBox(textPage, index, pointers[0], pointers[1], pointers[2], pointers[3])) continue;
      const [left, right, bottom, top] = pointers.map((pointer) => readFloat64(engine, pointer));
      ink = ink
        ? [Math.min(ink[0], left), Math.min(ink[1], bottom), Math.max(ink[2], right), Math.max(ink[3], top)]
        : [left, bottom, right, top];
    }
    return ink && { bounds: ink, text: readTextObject(engine, object, textPage) };
  } finally {
    pointers.forEach((pointer) => free(engine, pointer));
    engine.FPDFText_ClosePage(textPage);
  }
};

const readTextObjectFontSize = (engine: PdfiumEngine, object: number) => {
  const sizePointer = malloc(engine, 4);
  try {
    return engine.FPDFTextObj_GetFontSize(object, sizePointer)
      ? readFloat32(engine, sizePointer)
      : undefined;
  } finally {
    free(engine, sizePointer);
  }
};

const readObjectMatrix = (
  engine: PdfiumEngine,
  object: number,
): [number, number, number, number, number, number] | undefined => {
  const matrixPointer = malloc(engine, 24);
  try {
    if (!engine.FPDFPageObj_GetMatrix(object, matrixPointer)) return undefined;
    return Array.from({ length: 6 }, (_, index) => (
      readFloat32(engine, matrixPointer + index * 4)
    )) as [number, number, number, number, number, number];
  } finally {
    free(engine, matrixPointer);
  }
};

export interface MarkedContentTag { tag: string; mcid: number }

/**
 * The structure tag (`/P`, `/H1`, `/Span` …) and marked-content id an object is drawn inside, or
 * null for untagged content. A redraw wraps its new text in the same tag and id, so a tagged PDF
 * keeps the edited paragraph in its structure tree (round 05 #3).
 */
const readMarkedContentTag = (engine: PdfiumEngine, object: number): MarkedContentTag | null => {
  const mcid = engine.FPDFPageObj_GetMarkedContentID(object);
  if (!(mcid >= 0)) return null;
  const count = engine.FPDFPageObj_CountMarks(object);
  const length = malloc(engine, 4);
  const value = malloc(engine, 4);
  try {
    for (let index = count - 1; index >= 0; index -= 1) {
      const mark = engine.FPDFPageObj_GetMark(object, index);
      if (!mark || !engine.FPDFPageObjMark_GetParamIntValue(mark, 'MCID', value)) continue;
      if (readUint32(engine, value) !== mcid) continue;
      if (!engine.FPDFPageObjMark_GetName(mark, 0, 0, length)) return null;
      const size = readUint32(engine, length);
      if (size <= 2 || size > 512) return null;
      const name = malloc(engine, size);
      try {
        if (!engine.FPDFPageObjMark_GetName(mark, name, size, length)) return null;
        const tag = new TextDecoder('utf-16le').decode(engine.pdfium.HEAPU8.slice(name, name + size - 2));
        return /^[A-Za-z][A-Za-z0-9]*$/.test(tag) ? { tag, mcid } : null;
      } finally {
        free(engine, name);
      }
    }
    return null;
  } finally {
    free(engine, length);
    free(engine, value);
  }
};

const readObjectFillColor = (
  engine: PdfiumEngine,
  object: number,
): [number, number, number, number] | undefined => {
  const pointers = [
    malloc(engine, 4),
    malloc(engine, 4),
    malloc(engine, 4),
    malloc(engine, 4),
  ] as [number, number, number, number];
  try {
    return engine.FPDFPageObj_GetFillColor(object, ...pointers)
      ? pointers.map((pointer) => readUint32(engine, pointer)) as [number, number, number, number]
      : undefined;
  } finally {
    pointers.forEach((pointer) => free(engine, pointer));
  }
};

const classifyFontFamily = (name: string, flags: number): NativePdfTextAppearance['fontFamily'] => {
  const normalized = name.replace(/^[A-Z]{6}\+/, '').toLowerCase();
  if ((flags & 1) !== 0 || /courier|mono|typewriter/.test(normalized)) return 'Courier';
  if ((flags & 2) !== 0 || /times|serif|minion|garamond|georgia|cambria|palatino/.test(normalized)) {
    return 'TimesRoman';
  }
  return 'Helvetica';
};

const readFontName = (engine: PdfiumEngine, font: number) => {
  const byteLength = engine.FPDFFont_GetBaseFontName(font, 0, 0);
  if (byteLength <= 1) return '';
  const pointer = malloc(engine, byteLength);
  try {
    const written = engine.FPDFFont_GetBaseFontName(font, pointer, byteLength);
    return written > 1 ? readUtf8(engine, pointer, written) : '';
  } finally {
    free(engine, pointer);
  }
};

const readEffectiveTextSize = (engine: PdfiumEngine, object: number) => {
  const fontSize = readTextObjectFontSize(engine, object);
  if (!fontSize) return undefined;
  const matrix = readObjectMatrix(engine, object);
  if (!matrix) return fontSize;
  const verticalScale = Math.hypot(matrix[2], matrix[3]);
  return fontSize * (Number.isFinite(verticalScale) && verticalScale > 0 ? verticalScale : 1);
};

const readTextAppearance = (
  engine: PdfiumEngine,
  object: number,
): NativePdfTextAppearance | undefined => {
  const font = engine.FPDFTextObj_GetFont(object);
  const fontSize = readEffectiveTextSize(engine, object);
  if (!font || !fontSize) return undefined;
  const colorPointers = [malloc(engine, 4), malloc(engine, 4), malloc(engine, 4), malloc(engine, 4)];
  const [redPointer, greenPointer, bluePointer, alphaPointer] = colorPointers;
  try {
    const flags = engine.FPDFFont_GetFlags(font);
    const fontName = readFontName(engine, font);
    const hasColor = engine.FPDFPageObj_GetFillColor(object, redPointer, greenPointer, bluePointer, alphaPointer);
    const color = hasColor
      ? `#${[redPointer, greenPointer, bluePointer]
        .map((pointer) => Math.min(255, readUint32(engine, pointer)).toString(16).padStart(2, '0'))
        .join('')}`
      : '#000000';
    const weight = engine.FPDFFont_GetWeight(font);
    return {
      fontFamily: classifyFontFamily(fontName, flags),
      fontSize,
      color,
      fontWeight: Number.isFinite(weight) && weight > 0 ? Math.max(100, Math.min(900, weight)) : 400,
      fontStyle: (flags & 64) !== 0 || /italic|oblique/i.test(fontName) ? 'italic' : 'normal',
    };
  } finally {
    colorPointers.forEach((pointer) => free(engine, pointer));
  }
};

/**
 * Quarter turns of a text object's writing direction from its matrix, or undefined when it is
 * skewed, mirrored or turned by some other angle.
 */
const textTurn = (matrix: ReturnType<typeof readObjectMatrix>): 0 | 1 | 2 | 3 | undefined => {
  if (!matrix) return undefined;
  const [a, b, c, d] = matrix;
  const zero = (value: number) => Math.abs(value) < 0.0001;
  if (a > 0 && d > 0 && zero(b) && zero(c)) return 0;
  if (b > 0 && c < 0 && zero(a) && zero(d)) return 1;
  if (a < 0 && d < 0 && zero(b) && zero(c)) return 2;
  if (b < 0 && c > 0 && zero(a) && zero(d)) return 3;
  return undefined;
};

const collectTextObjects = (
  engine: PdfiumEngine,
  page: number,
  textPage: number,
): PdfTextObjectSnapshot[] => {
  const boundPointers = [malloc(engine, 4), malloc(engine, 4), malloc(engine, 4), malloc(engine, 4)];
  const [leftPointer, bottomPointer, rightPointer, topPointer] = boundPointers;
  const charPointers = [malloc(engine, 8), malloc(engine, 8), malloc(engine, 8), malloc(engine, 8)];
  const [charLeftPointer, charRightPointer, charBottomPointer, charTopPointer] = charPointers;
  const objects: PdfTextObjectSnapshot[] = [];
  const objectByPointer = new Map<number, PdfTextObjectSnapshot>();
  const rawCharactersByObject = new Map<number, Array<{
    pageCharacterIndex: number;
    text: string;
    generated: boolean;
    bounds: PdfSpaceRect;
  }>>();

  try {
    const count = engine.FPDFPage_CountObjects(page);
    for (let objectIndex = 0; objectIndex < count; objectIndex += 1) {
      const object = engine.FPDFPage_GetObject(page, objectIndex);
      if (!object || engine.FPDFPageObj_GetType(object) !== PDF_PAGE_OBJECT_TEXT) continue;
      if (engine.FPDFTextObj_GetTextRenderMode(object) === PDF_TEXT_RENDER_MODE_INVISIBLE) continue;
      if (!engine.FPDFPageObj_GetBounds(
        object,
        leftPointer,
        bottomPointer,
        rightPointer,
        topPointer,
      )) continue;

      const matrix = readObjectMatrix(engine, object);
      const snapshot: PdfTextObjectSnapshot = {
        objectIndex,
        text: readTextObject(engine, object, textPage),
        bounds: [
          readFloat32(engine, leftPointer),
          readFloat32(engine, bottomPointer),
          readFloat32(engine, rightPointer),
          readFloat32(engine, topPointer),
        ],
        characters: [],
        fontId: engine.FPDFTextObj_GetFont(object),
        fillColor: readObjectFillColor(engine, object),
        baseline: textTurn(matrix) !== undefined ? [matrix![4], matrix![5]] : undefined,
        turn: textTurn(matrix),
      };
      objects.push(snapshot);
      objectByPointer.set(object, snapshot);
    }

    const characterCount = engine.FPDFText_CountChars(textPage);
    for (let pageCharacterIndex = 0; pageCharacterIndex < characterCount; pageCharacterIndex += 1) {
      const object = engine.FPDFText_GetTextObject(textPage, pageCharacterIndex);
      const snapshot = objectByPointer.get(object);
      if (!snapshot) continue;
      const unicode = engine.FPDFText_GetUnicode(textPage, pageCharacterIndex);
      if (unicode <= 0 || unicode > 0x10ffff) continue;
      // Kept, not skipped. A PDF that positions each word separately stores no space characters,
      // so every space in this object's text is one the extractor generated. Dropping them leaves
      // a hole in the object's character run at each one, and a word whose text matches its object
      // exactly then fails to map onto it — which is what pushed whole documents onto the redraw
      // path. They are marked instead, and everything that measures or rewrites ink ignores them.
      const generated = engine.FPDFText_IsGenerated(textPage, pageCharacterIndex) === 1;
      const hasBounds = engine.FPDFText_GetCharBox(
        textPage,
        pageCharacterIndex,
        charLeftPointer,
        charRightPointer,
        charBottomPointer,
        charTopPointer,
      );
      if (!hasBounds && !generated) continue;
      const rawCharacters = rawCharactersByObject.get(object) ?? [];
      rawCharacters.push({
        pageCharacterIndex,
        text: fromPdfiumText(String.fromCodePoint(unicode)),
        generated,
        bounds: hasBounds
          ? [
            readFloat64(engine, charLeftPointer),
            readFloat64(engine, charBottomPointer),
            readFloat64(engine, charRightPointer),
            readFloat64(engine, charTopPointer),
          ]
          : [0, 0, 0, 0],
      });
      rawCharactersByObject.set(object, rawCharacters);
    }

    for (const [object, snapshot] of objectByPointer) {
      let searchFrom = 0;
      const alignedCharacters: PdfTextCharacterSnapshot[] = [];
      for (const character of rawCharactersByObject.get(object) ?? []) {
        const start = snapshot.text.indexOf(character.text, searchFrom);
        if (start < 0) continue;
        const end = start + character.text.length;
        alignedCharacters.push({ ...character, start, end });
        searchFrom = end;
      }
      snapshot.characters = alignedCharacters;
    }
  } finally {
    [...boundPointers, ...charPointers].forEach((pointer) => free(engine, pointer));
  }

  return objects;
};

const withDocument = async <T>(
  engine: PdfiumEngine,
  bytes: Uint8Array,
  operation: (document: number) => Promise<T> | T,
) => {
  const inputPointer = malloc(engine, bytes.byteLength);
  engine.pdfium.HEAPU8.set(bytes, inputPointer);
  const document = engine.FPDF_LoadMemDocument64(inputPointer, bytes.byteLength, '');
  if (!document) {
    free(engine, inputPointer);
    throw new LocalizedError("pdf-native-text-editor.pdfium.could.not.open.this.document.for.8200b9");
  }

  try {
    return await operation(document);
  } finally {
    engine.FPDF_CloseDocument(document);
    free(engine, inputPointer);
  }
};

const saveDocument = (engine: PdfiumEngine, document: number) => {
  const writer = engine.PDFiumExt_OpenFileWriter();
  if (!writer) throw new LocalizedError("pdf-native-text-editor.pdfium.could.not.create.an.output.writer.a20516");

  try {
    if (!engine.PDFiumExt_SaveAsCopy(document, writer)) {
      throw new LocalizedError("pdf-native-text-editor.pdfium.could.not.save.the.direct.text.58e5a1");
    }
    const size = engine.PDFiumExt_GetFileWriterSize(writer);
    if (size <= 0) throw new LocalizedError("pdf-native-text-editor.pdfium.produced.an.empty.document.f68b68");
    const outputPointer = malloc(engine, size);
    try {
      if (!engine.PDFiumExt_GetFileWriterData(writer, outputPointer, size)) {
        throw new LocalizedError("pdf-native-text-editor.pdfium.could.not.read.the.edited.document.3cf746");
      }
      return engine.pdfium.HEAPU8.slice(outputPointer, outputPointer + size);
    } finally {
      free(engine, outputPointer);
    }
  } finally {
    engine.PDFiumExt_CloseFileWriter(writer);
  }
};

const pageExists = (engine: PdfiumEngine, document: number, pageIndex: number) => (
  Number.isInteger(pageIndex) && pageIndex >= 0 && pageIndex < engine.FPDF_GetPageCount(document)
);

const closeInspectionDocument = (file: File) => {
  const cached = inspectionDocuments.get(file);
  if (!cached) return;
  cached.engine.FPDF_CloseDocument(cached.document);
  free(cached.engine, cached.inputPointer);
  inspectionDocuments.delete(file);
};

const openInspectionDocument = async (engine: PdfiumEngine, file: File) => {
  const cached = inspectionDocuments.get(file);
  if (cached) return cached;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const inputPointer = malloc(engine, bytes.byteLength);
  engine.pdfium.HEAPU8.set(bytes, inputPointer);
  const document = engine.FPDF_LoadMemDocument64(inputPointer, bytes.byteLength, '');
  if (!document) {
    free(engine, inputPointer);
    throw new LocalizedError("pdf-native-text-editor.pdfium.could.not.open.this.document.for.8200b9");
  }
  const opened = { engine, inputPointer, document };
  inspectionDocuments.set(file, opened);
  return opened;
};

export const releaseNativePdfTextDocument = (file: File): Promise<void> => (
  serializePdfiumOperation(async () => {
    closeInspectionDocument(file);
    inspectionDisabledReasons.delete(file);
  })
);

const inspectTarget = (
  engine: PdfiumEngine,
  document: number,
  pageIndex: number,
  target: NativePdfTextTarget,
) => {
  if (!pageExists(engine, document, pageIndex)) {
    return { supported: false as const, reason: 'The selected PDF page does not exist.' };
  }
  const page = engine.FPDF_LoadPage(document, pageIndex);
  if (!page) return { supported: false as const, reason: 'The selected PDF page could not be opened.' };
  const textPage = engine.FPDFText_LoadPage(page);
  if (!textPage) {
    engine.FPDF_ClosePage(page);
    return { supported: false as const, reason: 'The selected page has no editable PDF text layer.' };
  }

  try {
    const result = resolveNativePdfTextTarget(collectTextObjects(engine, page, textPage), target);
    if (result.supported) {
      const object = engine.FPDFPage_GetObject(page, result.target.objectIndex);
      result.target.appearance = object ? readTextAppearance(engine, object) : undefined;
    }
    return result;
  } finally {
    engine.FPDFText_ClosePage(textPage);
    engine.FPDF_ClosePage(page);
  }
};

export const inspectNativePdfTextTarget = async (
  file: File,
  pageIndex: number,
  target: NativePdfTextTarget,
): Promise<NativePdfTextCapability> => serializePdfiumOperation(async () => {
  try {
    if (file.size > MAX_NATIVE_TEXT_FILE_BYTES) {
      return {
        supported: false,
        reason: 'Direct text editing is limited to PDFs up to 64 MB to protect this device. Visual fallback is available.',
      };
    }
    const disabledReason = inspectionDisabledReasons.get(file);
    if (disabledReason) return { supported: false, reason: disabledReason };
    const engine = await loadEngine();
    const cached = await openInspectionDocument(engine, file);
    const startedAt = performance.now();
    const result = inspectTarget(engine, cached.document, pageIndex, target);
    const elapsedMs = performance.now() - startedAt;
    if (elapsedMs > MAX_FIRST_INSPECTION_MS) {
      const reason = t("pdf-native-text-editor.direct.text.analysis.is.too.slow.for.d97968");
      closeInspectionDocument(file);
      inspectionDisabledReasons.set(file, reason);
      return { supported: false, reason };
    }
    if ('reason' in result) return { supported: false, reason: result.reason };
    return {
      supported: true,
      match: {
        pdfRect: result.target.pdfRect,
        sourceRun: {
          text: result.target.objectText,
          start: result.target.start,
          end: result.target.end,
          pdfRect: result.target.objectPdfRect,
        },
        appearance: result.target.appearance,
      },
    };
  } catch (error) {
    return {
      supported: false,
      reason: error instanceof Error ? error.message : 'Direct text editing is unavailable for this word.',
    };
  }
});

const collectPageObjectStates = (
  engine: PdfiumEngine,
  page: number,
  textPage: number,
): PageObjectState[] => {
  const states: PageObjectState[] = [];
  const textSnapshots = new Map(
    collectTextObjects(engine, page, textPage).map((snapshot) => [snapshot.objectIndex, snapshot]),
  );
  const count = engine.FPDFPage_CountObjects(page);
  for (let objectIndex = 0; objectIndex < count; objectIndex += 1) {
    const object = engine.FPDFPage_GetObject(page, objectIndex);
    if (!object) continue;
    const type = engine.FPDFPageObj_GetType(object);
    states.push({
      objectIndex,
      type,
      bounds: readObjectBounds(engine, object),
      text: type === PDF_PAGE_OBJECT_TEXT ? readTextObject(engine, object, textPage) : undefined,
      fontSize: type === PDF_PAGE_OBJECT_TEXT ? readTextObjectFontSize(engine, object) : undefined,
      matrix: readObjectMatrix(engine, object),
      characters: textSnapshots.get(objectIndex)?.characters,
    });
  }
  return states;
};

/** Only the characters the PDF actually stores; generated spacing is not ink and never matches. */
const inkCharacters = (characters: PdfTextCharacterSnapshot[] | undefined) => (
  characters?.filter((character) => !character.generated) ?? []
);

const withoutTrailingWhitespace = (characters: PdfTextCharacterSnapshot[]) => {
  let end = characters.length;
  while (end > 0 && !characters[end - 1].text.trim()) end -= 1;
  return characters.slice(0, end);
};

const closeEnough = (first: number, second: number) => (
  Math.abs(first - second) <= SERIALIZED_BOUNDS_TOLERANCE_POINTS
);

const verifyTextObjectFitsPage = (
  object: Pick<PageObjectState, 'bounds' | 'characters'>,
  cropBox: PdfSpaceRect,
) => {
  if (
    !object.bounds
    || !boundsFitWithinCropBox(object.bounds, cropBox)
    || inkCharacters(object.characters).some((character) => (
      character.text.trim() && !boundsFitWithinCropBox(character.bounds, cropBox)
    ))
  ) {
    throw new LocalizedError("error.pdfTextOverflow");
  }
};

/** Verify actual serialized ink, including standard-font overhang and advances. */
export const verifyPdfTextRunsFitWithinPage = async (
  output: Uint8Array,
  runs: PdfTextRunPlacement[],
): Promise<void> => {
  const visibleRuns = runs.filter((run) => run.text.trim());
  if (visibleRuns.length === 0) return;

  return serializePdfiumOperation(async () => {
    const engine = await loadEngine();
    await withDocument(engine, output, (document) => {
      const runsByPage = new Map<number, PdfTextRunPlacement[]>();
      for (const run of visibleRuns) {
        const pageRuns = runsByPage.get(run.pageIndex) ?? [];
        pageRuns.push(run);
        runsByPage.set(run.pageIndex, pageRuns);
      }
      for (const [pageIndex, pageRuns] of runsByPage) {
        const verificationError = 'Visual fallback failed: the saved replacement text could not be verified.';
        if (!pageExists(engine, document, pageIndex)) throw new Error(verificationError);
        const page = engine.FPDF_LoadPage(document, pageIndex);
        if (!page) throw new Error(verificationError);
        const textPage = engine.FPDFText_LoadPage(page);
        if (!textPage) {
          engine.FPDF_ClosePage(page);
          throw new Error(verificationError);
        }
        try {
          const cropBox = readEffectiveCropBox(engine, page);
          const objects = collectTextObjects(engine, page, textPage).map((object) => ({
            ...object,
            matrix: readObjectMatrix(engine, engine.FPDFPage_GetObject(page, object.objectIndex)),
          }));
          for (const run of pageRuns) {
            const matches = objects.filter((object) => object.matrix
              && Math.abs(object.matrix[4] - run.x) <= 0.25
              && Math.abs(object.matrix[5] - run.y) <= 0.25);
            // PDFium can append a generated space before the next positioned word. Use the
            // same source-text comparison as direct edits; actual ink bounds are still checked.
            if (!matches.some((object) => sameSourceRun(object.text, run.text) || sameInk(object.text, run.text))) {
              throw new Error(verificationError);
            }
            // PDFium suppresses extracted text for some overlapping duplicates.
            // Check every visible object at this baseline, even with empty text.
            for (const object of matches) verifyTextObjectFitsPage(object, cropBox);
          }
        } finally {
          engine.FPDFText_ClosePage(textPage);
          engine.FPDF_ClosePage(page);
        }
      }
    });
  });
};

const verifySerializedOutput = async (
  engine: PdfiumEngine,
  output: Uint8Array,
  expectations: SerializedPageExpectation[],
) => withDocument(engine, output, (document) => {
  for (const expectation of expectations) {
    if (!pageExists(engine, document, expectation.pageIndex)) {
      throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.the.saved.page.649ea9");
    }
    const page = engine.FPDF_LoadPage(document, expectation.pageIndex);
    if (!page) throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.the.saved.page.649ea9");
    const textPage = engine.FPDFText_LoadPage(page);
    if (!textPage) {
      engine.FPDF_ClosePage(page);
      throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.the.saved.text.570895");
    }

    try {
      const cropBox = readEffectiveCropBox(engine, page);
      const reopenedObjects = collectPageObjectStates(engine, page, textPage);
      if (reopenedObjects.length !== expectation.originalObjects.length) {
        throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.serialized.page.objects.240a8d");
      }
      if (!sameColours(expectation.colours, pageColours(engine, page))) {
        throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.a.serialized.pdf.f899d6");
      }
      const changes = new Map(expectation.changes.map((change) => [change.objectIndex, change]));
      for (const original of expectation.originalObjects) {
        const reopened = reopenedObjects.find((candidate) => candidate.objectIndex === original.objectIndex);
        if (!reopened || reopened.type !== original.type) {
          throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.a.serialized.page.dc7a33");
        }
        if (
          original.fontSize !== undefined
          && (reopened.fontSize === undefined || !closeEnough(original.fontSize, reopened.fontSize))
        ) {
          throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.a.serialized.pdf.ee04bb");
        }
        const shiftX = changes.get(original.objectIndex)?.shiftX ?? 0;
        if (
          original.matrix
          && (!reopened.matrix || original.matrix.some((value, index) => (
            !closeEnough(value + (index === 4 ? shiftX : 0), reopened.matrix![index])
          )))
        ) {
          throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.a.serialized.pdf.43947f");
        }
        const change = changes.get(original.objectIndex);
        if (change) {
          if (!sameSourceRun(reopened.text, change.replacementText) && !sameInk(reopened.text, change.replacementText)) {
            throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.saved.text.disagreed.be249e");
          }
          // Check the serialized result with its retained font and transform.
          // The full object also includes any untouched suffix pushed by the
          // replacement, even if the text extractor omits off-page characters.
          if (change.replacementText.trim()) verifyTextObjectFitsPage(reopened, cropBox);
          const stablePrefixCharacters = inkCharacters(original.characters).filter(
            (character) => character.end <= change.stablePrefixLength,
          );
          for (const character of stablePrefixCharacters) {
            const reopenedCharacter = inkCharacters(reopened.characters).find((candidate) => (
              candidate.start === character.start
              && candidate.end === character.end
              && candidate.text === character.text
            ));
            if (
              !reopenedCharacter
              || character.bounds.some((value, index) => (
                !closeEnough(value + (index % 2 === 0 ? shiftX : 0), reopenedCharacter.bounds[index])
              ))
            ) {
              throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.unedited.pdf.text.9c5a5b");
            }
          }
          // A shorter replacement widens the gap to the next object, and extractors answer that by
          // generating a trailing space that was never in the file. It is not content, so it is
          // dropped from both sides before the untouched suffix is compared.
          const originalSuffixCharacters = withoutTrailingWhitespace(inkCharacters(original.characters).filter(
            (character) => character.start >= change.originalStableSuffixStart,
          ));
          const reopenedSuffixCharacters = withoutTrailingWhitespace(inkCharacters(reopened.characters).filter(
            (character) => character.start >= change.replacementStableSuffixStart,
          ));
          const suffixCharactersMatch = originalSuffixCharacters.length === reopenedSuffixCharacters.length
            && originalSuffixCharacters.every((character, index) => {
              const reopenedCharacter = reopenedSuffixCharacters[index];
              return reopenedCharacter
                && character.start - change.originalStableSuffixStart
                  === reopenedCharacter.start - change.replacementStableSuffixStart
                && character.end - change.originalStableSuffixStart
                  === reopenedCharacter.end - change.replacementStableSuffixStart
                && character.text === reopenedCharacter.text;
            });
          if (!suffixCharactersMatch) {
            throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.unedited.pdf.text.9c5a5b");
          }
          if (originalSuffixCharacters.length > 0) {
            const originalAnchor = originalSuffixCharacters[0].bounds;
            const reopenedAnchor = reopenedSuffixCharacters[0].bounds;
            for (let index = 0; index < originalSuffixCharacters.length; index += 1) {
              const originalBounds = originalSuffixCharacters[index].bounds;
              const reopenedBounds = reopenedSuffixCharacters[index].bounds;
              const originalRelativeBounds = [
                originalBounds[0] - originalAnchor[0],
                originalBounds[1] - originalAnchor[1],
                originalBounds[2] - originalAnchor[0],
                originalBounds[3] - originalAnchor[1],
              ];
              const reopenedRelativeBounds = [
                reopenedBounds[0] - reopenedAnchor[0],
                reopenedBounds[1] - reopenedAnchor[1],
                reopenedBounds[2] - reopenedAnchor[0],
                reopenedBounds[3] - reopenedAnchor[1],
              ];
              if (originalRelativeBounds.some((value, boundIndex) => (
                !closeEnough(value, reopenedRelativeBounds[boundIndex])
              ))) {
                throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.unedited.pdf.text.9c5a5b");
              }
            }
          }
          continue;
        }
        if (!sameSourceRun(original.text, reopened.text) && !sameInk(original.text, reopened.text ?? '')) {
          throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.unrelated.pdf.text.081189");
        }
        if (
          original.bounds
          && (!reopened.bounds || original.bounds.some((value, index) => !closeEnough(value, reopened.bounds![index])))
        ) {
          throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.unrelated.pdf.content.5887cc");
        }
      }
    } finally {
      engine.FPDFText_ClosePage(textPage);
      engine.FPDF_ClosePage(page);
    }
  }
});

/** How far outside a run's rectangle a glyph may sit and still count as part of that run. */
const CLEARANCE_TOLERANCE_POINTS = 0.75;

const containedWithin = (bounds: PdfSpaceRect, area: PdfSpaceRect, horizontal = CLEARANCE_TOLERANCE_POINTS) => (
  bounds[0] >= area[0] - horizontal
  && bounds[1] >= area[1] - CLEARANCE_TOLERANCE_POINTS
  && bounds[2] <= area[2] + horizontal
  && bounds[3] <= area[3] + CLEARANCE_TOLERANCE_POINTS
);

type Matrix = [number, number, number, number, number, number];

/** `outer` applied after `inner`, so a nested form's contents land in page coordinates. */
const composeMatrix = (outer: Matrix, inner: Matrix): Matrix => [
  inner[0] * outer[0] + inner[1] * outer[2],
  inner[0] * outer[1] + inner[1] * outer[3],
  inner[2] * outer[0] + inner[3] * outer[2],
  inner[2] * outer[1] + inner[3] * outer[3],
  inner[4] * outer[0] + inner[5] * outer[2] + outer[4],
  inner[4] * outer[1] + inner[5] * outer[3] + outer[5],
];

/** Every corner is carried across, because a rotated form does not keep them in their corners. */
const mapRect = (matrix: Matrix, rect: PdfSpaceRect): PdfSpaceRect => {
  const corners: Array<[number, number]> = [
    [rect[0], rect[1]], [rect[2], rect[1]], [rect[0], rect[3]], [rect[2], rect[3]],
  ];
  const points = corners.map(([x, y]) => [
    matrix[0] * x + matrix[2] * y + matrix[4],
    matrix[1] * x + matrix[3] * y + matrix[5],
  ]);
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

const overlaps = (first: PdfSpaceRect, second: PdfSpaceRect) => (
  Math.min(first[2], second[2]) - Math.max(first[0], second[0]) > 0
  && Math.min(first[3], second[3]) - Math.max(first[1], second[1]) > 0
);

type UntouchedCharacter = { pageIndex: number; unicode: number; bounds: PdfSpaceRect; style: string };

// Form streams can be shared by multiple placements, including placements on other pages.
// PDFium mutates that shared stream when a child is removed. Record all untouched ink before
// doing so and reject the result if saving altered another occurrence. `pages` limits the record
// to the pages a change can reach.
const collectUntouchedCharacters = (
  engine: PdfiumEngine,
  document: number,
  areasByPage: Map<number, PdfSpaceRect[]>,
  pages?: Set<number>,
) => {
  const characters: UntouchedCharacter[] = [];
  const pointers = [malloc(engine, 8), malloc(engine, 8), malloc(engine, 8), malloc(engine, 8)];
  try {
    for (let pageIndex = 0; pageIndex < engine.FPDF_GetPageCount(document); pageIndex += 1) {
      if (pages && !pages.has(pageIndex)) continue;
      const page = engine.FPDF_LoadPage(document, pageIndex);
      if (!page) throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.unrelated.page.content.96fa30");
      let textPage = 0;
      try {
        textPage = engine.FPDFText_LoadPage(page);
        if (!textPage) throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.unrelated.page.text.e66f4a");
        const areas = areasByPage.get(pageIndex) ?? [];
        for (let index = 0; index < engine.FPDFText_CountChars(textPage); index += 1) {
          if (engine.FPDFText_IsGenerated(textPage, index) === 1) continue;
          const unicode = engine.FPDFText_GetUnicode(textPage, index);
          // A space has no ink: one that goes with an object whose letters were inside the area is
          // not text outside the paragraph.
          if (!unicode || isBlank(unicode)) continue;
          if (!engine.FPDFText_GetCharBox(textPage, index, ...pointers as [number, number, number, number])) {
            throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.unrelated.text.bounds.86bda2");
          }
          const bounds: PdfSpaceRect = [
            readFloat64(engine, pointers[0]), readFloat64(engine, pointers[2]),
            readFloat64(engine, pointers[1]), readFloat64(engine, pointers[3]),
          ];
          if (areas.some((area) => containedWithin(bounds, area))) continue;
          // Colour and render mode, so a glyph that kept its place but lost its look still counts as changed.
          const fill = engine.FPDFText_GetFillColor(textPage, index, ...pointers as [number, number, number, number])
            ? pointers.map((pointer) => readUint32(engine, pointer)).join(',')
            : '';
          const object = engine.FPDFText_GetTextObject(textPage, index);
          const style = `${fill}/${object ? engine.FPDFTextObj_GetTextRenderMode(object) : ''}`;
          characters.push({ pageIndex, unicode, bounds, style });
        }
      } finally {
        if (textPage) engine.FPDFText_ClosePage(textPage);
        engine.FPDF_ClosePage(page);
      }
    }
  } finally {
    pointers.forEach((pointer) => free(engine, pointer));
  }
  return characters;
};

/**
 * Each object’s type, fill and stroke in drawing order, forms included, as PDFium
 * reads them. Rewriting a page can lose a colour space: PDFium writes spot (Separation) colours
 * back as process black after a redaction, which turns a whole page's headings and bands black.
 * The page in memory still has the right colours, so it is what the saved page is held to.
 */
// Regeneration loses the clipping path made from glyphs (Tr 4–7).
// Refuse before changing any object, including a nested form.
const hasTextClip = (engine: PdfiumEngine, page: number) => {
  const visit = (count: number, at: (i: number) => number): boolean => {
    for (let i = 0; i < count; i++) {
      const object = at(i);
      if (!object) continue;
      const type = engine.FPDFPageObj_GetType(object);
      if (type === PDF_PAGE_OBJECT_TEXT && engine.FPDFTextObj_GetTextRenderMode(object) >= 4) return true;
      if (type === PDF_PAGE_OBJECT_FORM &&
          visit(engine.FPDFFormObj_CountObjects(object), j => engine.FPDFFormObj_GetObject(object, j))) return true;
    }
    return false;
  };
  return visit(engine.FPDFPage_CountObjects(page), i => engine.FPDFPage_GetObject(page, i));
};

const pageColours = (engine: PdfiumEngine, page: number) => {
  const colours: string[] = [];
  const pointers = [malloc(engine, 4), malloc(engine, 4), malloc(engine, 4), malloc(engine, 4)] as [number, number, number, number];
  const read = (object: number, stroke: boolean) => (
    (stroke ? engine.FPDFPageObj_GetStrokeColor(object, ...pointers) : engine.FPDFPageObj_GetFillColor(object, ...pointers))
      ? pointers.map((pointer) => readUint32(engine, pointer)).join(',')
      : ''
  );
  const walk = (count: number, childAt: (index: number) => number) => {
    for (let index = 0; index < count; index += 1) {
      const object = childAt(index);
      if (!object) continue;
      const type = engine.FPDFPageObj_GetType(object);
      colours.push(`${type}/${read(object, false)}/${read(object, true)}`);
      if (type === PDF_PAGE_OBJECT_FORM) {
        walk(engine.FPDFFormObj_CountObjects(object), (child) => engine.FPDFFormObj_GetObject(object, child));
      }
    }
  };
  try {
    walk(engine.FPDFPage_CountObjects(page), (index) => engine.FPDFPage_GetObject(page, index));
  } finally {
    pointers.forEach((pointer) => free(engine, pointer));
  }
  return colours;
};

// A palette cannot detect a blue band turning black when a black rule already exists.
// Compare after removal, so the missing text objects themselves do not count as damage.
const sameColours = (expected: string[], actual: string[]) =>
  expected.length === actual.length && expected.every((colour, index) => colour === actual[index]);

const coloursKept = (engine: PdfiumEngine, document: number, expected: Map<number, string[]>) => (
  [...expected].every(([pageIndex, colours]) => {
    const page = engine.FPDF_LoadPage(document, pageIndex);
    if (!page) return false;
    try {
      return sameColours(colours, pageColours(engine, page));
    } finally {
      engine.FPDF_ClosePage(page);
    }
  })
);

export interface PageRewritePreflight {
  /** True when the saved page lost none of its colours. */
  ok: boolean;
  /** New and old type/fill/stroke values for objects whose colours changed. */
  changed: string[];
  lost: string[];
  /** The page's colours as read before PDFium regenerated anything. */
  before: string[];
}

/**
 * Whether PDFium can regenerate and save this page without changing any colour, asked before any
 * edit: the page is regenerated with no change, saved, reopened and held to `coloursKept`. Pages
 * whose spot or Lab colours PDFium writes back as black fail here, so the editor plans redraws on
 * them instead of promising an in-place save that always fails at Save (round 04 #1).
 * Cached per document and page.
 */
const preflightCache = new WeakMap<Uint8Array, Map<number, PageRewritePreflight>>();
export const preflightPageRewrite = async (bytes: Uint8Array, pageIndex: number): Promise<PageRewritePreflight> => {
  const cached = preflightCache.get(bytes)?.get(pageIndex);
  if (cached) return cached;
  const result = await serializePdfiumOperation(async () => {
    const engine = await loadEngine();
    let before: string[] = [];
    const saved = await withDocument(engine, bytes, (document) => {
      const page = engine.FPDF_LoadPage(document, pageIndex);
      if (!page) throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.the.page.could.ccf1c1");
      try {
        if (hasTextClip(engine, page)) return null;
        before = pageColours(engine, page);
        // PDFium writes a page's content again only where an object changed, so an untouched page
        // proves nothing. An identity transform marks every text object changed without moving it,
        // which is what any edit on the page leads to.
        for (let index = 0; index < engine.FPDFPage_CountObjects(page); index += 1) {
          const object = engine.FPDFPage_GetObject(page, index);
          if (object && engine.FPDFPageObj_GetType(object) === PDF_PAGE_OBJECT_TEXT) {
            engine.FPDFPageObj_Transform(object, 1, 0, 0, 1, 0, 0);
          }
        }
        if (!engine.FPDFPage_GenerateContent(page)) {
          throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.the.page.could.ccf1c1");
        }
      } finally {
        engine.FPDF_ClosePage(page);
      }
      return saveDocument(engine, document);
    });
    if (!saved) return { ok: false, changed: [], lost: ['Text clipping'], before: [] };
    return withDocument(engine, saved, (document) => {
      const page = engine.FPDF_LoadPage(document, pageIndex);
      if (!page) return { ok: false, changed: [], lost: [], before: [...new Set(before)] };
      try {
        const after = pageColours(engine, page);
        const changed = after.filter((colour, index) => before[index] !== colour);
        const lost = before.filter((colour, index) => after[index] !== colour);
        return { ok: !changed.length && !lost.length, changed: [...new Set(changed)],
          lost: [...new Set(lost)], before: [...new Set(before)] };
      } finally {
        engine.FPDF_ClosePage(page);
      }
    });
  });
  const pages = preflightCache.get(bytes) ?? new Map<number, PageRewritePreflight>();
  pages.set(pageIndex, result);
  preflightCache.set(bytes, pages);
  return result;
};

/**
 * Whether every original character is still there, matched one to one with the same look and a box
 * within tolerance. Matched by nearness rather than by sorted position: a stack of identical glyphs
 * at one x reorders when saving moves them by a hair.
 */
const sameCharacters = (original: UntouchedCharacter[], actual: UntouchedCharacter[]) => {
  if (actual.length !== original.length) return false;
  const key = (character: UntouchedCharacter, shift = 0) => (
    `${character.pageIndex}|${character.unicode}|${Math.round(character.bounds[0]) + shift}`
  );
  const unmatched = new Map<string, UntouchedCharacter[]>();
  actual.forEach((character) => {
    const group = unmatched.get(key(character));
    if (group) group.push(character);
    else unmatched.set(key(character), [character]);
  });
  return original.every((character) => [0, -1, 1].some((shift) => {
    const candidates = unmatched.get(key(character, shift));
    const index = candidates?.findIndex((candidate) => candidate.style === character.style
      && candidate.bounds.every((bound, side) => closeEnough(bound, character.bounds[side]))) ?? -1;
    if (index < 0) return false;
    candidates!.splice(index, 1);
    return true;
  }));
};

const centredIn = (bounds: PdfSpaceRect, area: PdfSpaceRect) => {
  const x = (bounds[0] + bounds[2]) / 2;
  const y = (bounds[1] + bounds[3]) / 2;
  return x >= area[0] && x <= area[2] && y >= area[1] && y <= area[3];
};

const isBlank = (unicode: number) => unicode <= 0 || unicode > 0x10ffff || !String.fromCodePoint(unicode).trim();

/**
 * Take out only the glyphs that lie inside the areas, on pages where one text object holds both
 * paragraph text and text beyond it (a contents line "Introduction ..... 5", or a heading and its
 * body written as one object).
 *
 * PDFium's redaction removes the glyphs a rectangle touches and rewrites the rest of the object
 * with the spacing that keeps every remaining glyph where it was, in its own font, size, colour
 * and render mode. It is aimed with a speck at each glyph's centre, so a neighbour is only hit if
 * its own box covers that point. The result is then proved rather than assumed: after saving,
 * every character outside the areas must still be there, unchanged in place and look, and no
 * visible character may be left inside them. Anything else counts as uncleared.
 *
 * A glyph centred inside an area but reaching past its edge belongs to neither side, so its page
 * is refused as before.
 */
/**
 * Undo, ahead of time, what rewriting a page does to fake bold.
 *
 * Text drawn with fill and stroke (render modes 1, 2, 5, 6) under a scaled CTM, as Microsoft Print
 * to PDF draws every page (`0.75 0 0 -0.75 0 792 cm`), has its stroke width in that scaled space.
 * PDFium's content writer moves the scale into each text matrix but writes the stroke width as it
 * was, so after any edit on the page every such letter is stroked 1/scale times as thick: bolder
 * at 0.75, solid blobs where a heading is set at 0.04. `strokeScales` holds what extraction read for
 * each page (PageTextBlocks.strokedText); each stroked object's width is multiplied by the scale it
 * was drawn at, once, just before the page is written, and the page is taken off the map so a
 * second rewrite of the same page, whose content no longer carries the scale, leaves it alone.
 */
const correctStrokedTextWidths = (
  engine: PdfiumEngine, page: number, pageIndex: number, strokeScales?: Map<number, StrokedTextScale[]>,
) => {
  const scales = strokeScales?.get(pageIndex);
  if (!strokeScales || !scales?.length) return;
  strokeScales.delete(pageIndex);
  const close = (first: number, second: number, tolerance: number) => Math.abs(first - second) <= Math.abs(second) * tolerance;
  const pointer = malloc(engine, 4);
  try {
    for (let index = 0; index < engine.FPDFPage_CountObjects(page); index += 1) {
      const object = engine.FPDFPage_GetObject(page, index);
      if (!object || engine.FPDFPageObj_GetType(object) !== PDF_PAGE_OBJECT_TEXT) continue;
      if (![1, 2, 5, 6].includes(engine.FPDFTextObj_GetTextRenderMode(object))) continue;
      // PDFium keeps each text object's matrix as text matrix and CTM together, and its font size
      // apart; together they say which of the page's scales the object was drawn at.
      const fontSize = readTextObjectFontSize(engine, object);
      const matrix = readObjectMatrix(engine, object);
      if (fontSize === undefined || !matrix) continue;
      const matrixScale = Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]));
      const matches = new Set(scales.filter((entry) => close(fontSize, entry.fontSize, 0.01)
        && close(matrixScale, entry.matrixScale, 0.02)).map((entry) => entry.ctmScale));
      if (matches.size !== 1) continue;
      const [ctmScale] = matches;
      if (!(ctmScale > 0) || Math.abs(ctmScale - 1) <= 0.005) continue;
      if (!engine.FPDFPageObj_GetStrokeWidth(object, pointer)) continue;
      engine.FPDFPageObj_SetStrokeWidth(object, readFloat32(engine, pointer) * ctmScale);
    }
  } finally {
    free(engine, pointer);
  }
};

const removeGlyphsInAreas = async (
  engine: PdfiumEngine,
  input: Uint8Array,
  areasByPage: Map<number, PdfSpaceRect[]>,
  pageIndices: Set<number>,
  withinForms: boolean,
  strokeScales?: Map<number, StrokedTextScale[]>,
): Promise<{ bytes: Uint8Array; uncleared: number; inks: Array<{ area: PdfSpaceRect; ink: string }> }> => {
  // A redaction inside a form can reach every page that shows the form.
  const checkedPages = withinForms ? undefined : pageIndices;
  const SPECK = 0.05;
  const scan = (document: number, pageIndex: number) => {
    const page = engine.FPDF_LoadPage(document, pageIndex);
    if (!page) return null;
    if (hasTextClip(engine, page)) {
      engine.FPDF_ClosePage(page);
      throw new LocalizedError('pdf-native-text-editor.direct.text.edit.failed.a.serialized.pdf.f899d6');
    }
    const textPage = engine.FPDFText_LoadPage(page);
    if (!textPage) {
      engine.FPDF_ClosePage(page);
      return null;
    }
    const areas = areasByPage.get(pageIndex) ?? [];
    const inside: Array<{ bounds: PdfSpaceRect; area: PdfSpaceRect; ink?: string }> = [];
    let cut = 0;
    const pointers = [malloc(engine, 8), malloc(engine, 8), malloc(engine, 8), malloc(engine, 8)];
    try {
      for (let index = 0; index < engine.FPDFText_CountChars(textPage); index += 1) {
        if (engine.FPDFText_IsGenerated(textPage, index) === 1) continue;
        const unicode = engine.FPDFText_GetUnicode(textPage, index);
        if (!unicode || !engine.FPDFText_GetCharBox(textPage, index, ...pointers as [number, number, number, number])) continue;
        const bounds: PdfSpaceRect = [
          readFloat64(engine, pointers[0]), readFloat64(engine, pointers[2]),
          readFloat64(engine, pointers[1]), readFloat64(engine, pointers[3]),
        ];
        const area = areas.find((candidate) => containedWithin(bounds, candidate));
        if (area) {
          // A blank has no outline to aim at; it goes with the glyphs around it or stays as a gap.
          if (isBlank(unicode)) continue;
          const fill = engine.FPDFText_GetFillColor(textPage, index, ...pointers as [number, number, number, number])
            ? `#${pointers.slice(0, 3).map((pointer) => readUint32(engine, pointer).toString(16).padStart(2, '0')).join('')}`
            : undefined;
          inside.push({ bounds, area, ink: fill });
        } else if (!isBlank(unicode) && areas.some((area) => overlaps(bounds, area) && centredIn(bounds, area))) {
          // Mostly inside, yet not within: neither side's. A neighbouring line's descender or
          // ascender reaching into the area is centred outside it and simply stays.
          cut += 1;
        }
      }
    } finally {
      pointers.forEach((pointer) => free(engine, pointer));
      engine.FPDFText_ClosePage(textPage);
    }
    return { page, inside, cut };
  };

  // Redaction also drops a blank beside the glyphs it removes, such as the space between a "(b)"
  // label and the paragraph after it. A blank has no ink, so one on a line an area covers may go;
  // every visible character must stay.
  const untouched = (document: number) => collectUntouchedCharacters(engine, document, areasByPage, checkedPages)
    .filter(({ pageIndex, unicode, bounds: [, bottom, , top] }) => {
      if (!isBlank(unicode)) return true;
      const middle = (bottom + top) / 2;
      return !(areasByPage.get(pageIndex) ?? []).some((area) => middle >= area[1] && middle <= area[3]);
    });

  let uncleared = 0;
  let redacted = 0;
  const inks: Array<{ area: PdfSpaceRect; ink: string }> = [];
  const colours = new Map<number, string[]>();
  const bytes = await withDocument(engine, input, (document) => {
    const before = untouched(document);
    for (const pageIndex of pageIndices) {
      const found = scan(document, pageIndex);
      if (!found) {
        uncleared += 1;
        continue;
      }
      const { page, inside, cut } = found;
      try {
        if (cut > 0) {
          uncleared += cut;
          continue;
        }
        if (inside.length === 0) continue;
        inside.forEach(({ area, ink }) => { if (ink) inks.push({ area, ink }); });
        // FS_RECTF: left, top, right, bottom. One call per glyph: a batch of quads stops at the
        // first one that hits nothing.
        const rect = malloc(engine, 16);
        try {
          for (const { bounds } of inside) {
            const x = (bounds[0] + bounds[2]) / 2;
            const y = (bounds[1] + bounds[3]) / 2;
            const view = new DataView(engine.pdfium.HEAPU8.buffer);
            [x - SPECK, y + SPECK, x + SPECK, y - SPECK].forEach((value, offset) => view.setFloat32(rect + offset * 4, value, true));
            if (engine.EPDFText_RedactInRect(page, rect, withinForms, false)) redacted += 1;
          }
        } finally {
          free(engine, rect);
        }
        correctStrokedTextWidths(engine, page, pageIndex, strokeScales);
        if (!engine.FPDFPage_GenerateContent(page)) {
          throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.the.page.could.ccf1c1");
        }
        colours.set(pageIndex, pageColours(engine, page));
      } finally {
        engine.FPDF_ClosePage(page);
      }
    }
    if (uncleared > 0 || redacted === 0) return { saved: input, before };
    return { saved: saveDocument(engine, document), before };
  });
  if (uncleared > 0 || redacted === 0) return { bytes: input, uncleared, inks: [] };

  await withDocument(engine, bytes.saved, (saved) => {
    if (!coloursKept(engine, saved, colours) || !sameCharacters(bytes.before, untouched(saved))) {
      uncleared += 1;
      return;
    }
    for (const pageIndex of pageIndices) {
      const found = scan(saved, pageIndex);
      if (!found) {
        uncleared += 1;
        continue;
      }
      engine.FPDF_ClosePage(found.page);
      uncleared += found.inside.length + found.cut;
    }
  });
  return uncleared > 0 ? { bytes: input, uncleared, inks: [] } : { bytes: bytes.saved, uncleared, inks };
};

const PDF_PAGE_OBJECT_PATH = 2;

/** The visible glyphs inside the areas, with their font size, read before anything is removed. */
const readAreaGlyphs = (engine: PdfiumEngine, page: number, areas: PdfSpaceRect[]) => {
  const glyphs: Array<{ bounds: PdfSpaceRect; size: number; area: PdfSpaceRect }> = [];
  const textPage = engine.FPDFText_LoadPage(page);
  if (!textPage) return glyphs;
  const pointers = [malloc(engine, 8), malloc(engine, 8), malloc(engine, 8), malloc(engine, 8)] as [number, number, number, number];
  try {
    for (let index = 0; index < engine.FPDFText_CountChars(textPage); index += 1) {
      if (engine.FPDFText_IsGenerated(textPage, index) === 1 || isBlank(engine.FPDFText_GetUnicode(textPage, index))) continue;
      if (!engine.FPDFText_GetCharBox(textPage, index, ...pointers)) continue;
      const bounds: PdfSpaceRect = [
        readFloat64(engine, pointers[0]), readFloat64(engine, pointers[2]),
        readFloat64(engine, pointers[1]), readFloat64(engine, pointers[3]),
      ];
      const area = areas.find((candidate) => containedWithin(bounds, candidate));
      if (!area) continue;
      // The size as drawn: a document can set 1 pt type and scale it up with the text matrix.
      const object = engine.FPDFText_GetTextObject(textPage, index);
      const size = (object && readEffectiveTextSize(engine, object)) || engine.FPDFText_GetFontSize(textPage, index);
      if (size > 0) glyphs.push({ bounds, size, area });
    }
  } finally {
    pointers.forEach((pointer) => free(engine, pointer));
    engine.FPDFText_ClosePage(textPage);
  }
  return glyphs;
};

/**
 * Remove the outline copies of glyphs that are being taken out.
 *
 * Some design tools draw every letter twice: once as text and once as a thin stroked path exactly
 * over it, a faux-bold or trapping effect. When the paragraph is redrawn its text moves, and the
 * outlines would stay behind as a ghost of the old line. A path counts as such a copy only when its
 * box matches one removed glyph's box (each side within 15% of the font size, and no taller than
 * 1.3 times it) and when at least half of an area's glyphs have one; a lone box around one letter,
 * a rule or any other drawing is never touched. Only the page's own objects are considered.
 */
const removeGhostOutlines = (
  engine: PdfiumEngine,
  page: number,
  glyphs: Array<{ bounds: PdfSpaceRect; size: number; area: PdfSpaceRect }>,
) => {
  if (glyphs.length === 0) return 0;
  const matches = new Map<PdfSpaceRect, number[]>();
  for (let index = 0; index < engine.FPDFPage_CountObjects(page); index += 1) {
    const object = engine.FPDFPage_GetObject(page, index);
    if (!object || engine.FPDFPageObj_GetType(object) !== PDF_PAGE_OBJECT_PATH) continue;
    const bounds = readObjectBounds(engine, object);
    if (!bounds) continue;
    const glyph = glyphs.find(({ bounds: box, size }) => bounds[3] - bounds[1] <= size * 1.3
      && bounds.every((side, at) => Math.abs(side - box[at]) <= size * 0.15));
    if (!glyph) continue;
    matches.set(glyph.area, [...(matches.get(glyph.area) ?? []), object]);
  }
  let removed = 0;
  for (const [area, objects] of matches) {
    const glyphCount = glyphs.filter((glyph) => glyph.area === area).length;
    if (objects.length < 2 || objects.length * 2 < glyphCount) continue;
    for (const object of objects) {
      if (!engine.FPDFPage_RemoveObject(page, object)) continue;
      engine.FPDFPageObj_Destroy(object);
      removed += 1;
    }
  }
  return removed;
};

/**
 * Remove the text objects sitting inside a redrawn paragraph's own rectangles.
 *
 * A redraw paints the paragraph's area over and writes the new words on top, so whatever the PDF
 * drew there has to come out of the file as well — otherwise the old wording is still in the
 * content stream and still turns up in search and copy, which is exactly what someone editing a
 * name or a figure out of a document does not expect.
 *
 * Removing by area rather than by matching text is what makes this reliable. The previous approach
 * asked the PDF engine to find one text object whose whole text equalled a word the reader could
 * see, which fails whenever a document sets its words with individually positioned glyphs — a form
 * that draws "1040" as four separate objects, or anything typeset by TeX. Geometry has no such
 * blind spot: an object either lies inside the area being repainted or it does not.
 *
 * An object that straddles the edge is not this paragraph's to delete: a contents line runs on to
 * its page number, a heading and its body can share one object. Only its glyphs inside the area
 * come out (see removeGlyphsInAreas); the rest stays exactly where it was, or the area counts as
 * uncleared.
 *
 * `inks` lists, per clearance, the exact fill colours of the text taken out of it, so the redraw
 * can use the document's own colours rather than ones read back off the screen.
 */
export const clearNativePdfTextInAreas = async (
  input: Uint8Array,
  clearances: NativePdfTextClearance[],
  strokeScales?: Map<number, StrokedTextScale[]>,
): Promise<{ bytes: Uint8Array; uncleared: number; inks: string[][]; alphas: number[][]; tags: Array<MarkedContentTag | null> }> => {
  const inks = clearances.map(() => new Set<string>());
  const alphas = clearances.map(() => new Set<number>());
  // The structure tag of the first tagged object each area removed, so the redraw can carry it.
  const tags: Array<MarkedContentTag | null> = clearances.map(() => null);
  const result = (bytes: Uint8Array, uncleared: number) => ({ bytes, uncleared, inks: inks.map((set) => [...set]), alphas: alphas.map(set => [...set]), tags });
  if (clearances.length === 0) return result(input, 0);

  return serializePdfiumOperation(async () => {
    const engine = await loadEngine();
    return withDocument(engine, input, async (document) => {
      const areasByPage = new Map<number, PdfSpaceRect[]>();
      clearances.forEach((clearance) => {
        const areas = areasByPage.get(clearance.pageIndex) ?? [];
        areas.push(clearance.pdfRect);
        areasByPage.set(clearance.pageIndex, areas);
      });

      let removed = 0;
      let uncleared = 0;
      // Pages where one text object reaches past an area, and whether any of those is in a form.
      const straddledPages = new Set<number>();
      let straddledInForm = false;
      // Set once text comes out of a form, which other pages may draw too.
      let formTextRemoved = false;
      const colours = new Map<number, string[]>();
      for (const [pageIndex, areas] of areasByPage) {
        if (!pageExists(engine, document, pageIndex)) continue;
        const page = engine.FPDF_LoadPage(document, pageIndex);
        if (!page) continue;
        if (hasTextClip(engine, page)) {
          engine.FPDF_ClosePage(page);
          throw new LocalizedError('pdf-native-text-editor.direct.text.edit.failed.a.serialized.pdf.f899d6');
        }
        const pointers = [malloc(engine, 4), malloc(engine, 4), malloc(engine, 4), malloc(engine, 4)];
        const [leftPointer, bottomPointer, rightPointer, topPointer] = pointers;
        const exactRuns = clearances.filter((clearance) => clearance.pageIndex === pageIndex && clearance.sourceTexts?.length);
        const matchedExactObjects = new Set<number>();
        if (exactRuns.length > 0) {
          const textPage = engine.FPDFText_LoadPage(page);
          try {
            if (textPage) {
              const objects: Array<{ object: number; text: string; bounds: PdfSpaceRect }> = [];
              for (let index = 0; index < engine.FPDFPage_CountObjects(page); index += 1) {
                const object = engine.FPDFPage_GetObject(page, index);
                if (!object || engine.FPDFPageObj_GetType(object) !== PDF_PAGE_OBJECT_TEXT) continue;
                const text = readTextObject(engine, object, textPage).replace(/\u00ad/g, '').trim();
                if (!engine.FPDFPageObj_GetBounds(object, leftPointer, bottomPointer, rightPointer, topPointer)) continue;
                const bounds: PdfSpaceRect = [
                  readFloat32(engine, leftPointer), readFloat32(engine, bottomPointer),
                  readFloat32(engine, rightPointer), readFloat32(engine, topPointer),
                ];
                objects.push({ object, text, bounds });
              }
              for (const { object, text, bounds } of objects) {
                if (!text) continue;
                for (const clearance of exactRuns) {
                  const horizontalOverlap = Math.min(bounds[2], clearance.pdfRect[2]) > Math.max(bounds[0], clearance.pdfRect[0]);
                  // Invisible logical text may have a zero-height native box at its baseline.
                  const verticalOverlap = overlaps(bounds, clearance.pdfRect)
                    || (bounds[1] === bounds[3] && bounds[1] >= clearance.pdfRect[1] && bounds[1] <= clearance.pdfRect[3]);
                  if (!clearance.sourceTexts?.some((source) => source.trim() === text)
                    || !horizontalOverlap || !verticalOverlap) continue;
                  const area = areas.find((candidate) => candidate === clearance.pdfRect);
                  if (!area) continue;
                  const expanded: PdfSpaceRect = [
                    Math.min(area[0], bounds[0]), Math.min(area[1], bounds[1]),
                    Math.max(area[2], bounds[2]), Math.max(area[3], bounds[3]),
                  ];
                  // A wider native box must not take a neighbouring paragraph with it.
                  const unrelated = objects.some((candidate) => candidate.text
                    && !clearance.sourceTexts?.some((source) => source.trim() === candidate.text)
                    && !containedWithin(candidate.bounds, area)
                    && overlaps(candidate.bounds, expanded));
                  if (unrelated) continue;
                  area.splice(0, 4, ...expanded);
                  matchedExactObjects.add(object);
                }
              }
            }
          } finally {
            if (textPage) engine.FPDFText_ClosePage(textPage);
          }
        }

        /**
         * Remove the text this area covers, following the page into any form it draws.
         *
         * A page can draw part of itself through a form — that is how a stamp, a watermark or an
         * imposed page carries its text — and the objects inside one are not reachable from the
         * page. Walking only the top level leaves that text in the file after the paragraph above
         * it has been repainted, where a search still finds the words the reader thought they had
         * replaced. The form's own contents come out through the form instead, and their bounds
         * are stated in the form's coordinates, so they are carried into the page's by its matrix
         * before being compared with the area.
         */
        const clearWithin = (
          owner: number,
          count: number,
          childAt: (index: number) => number,
          toPage: [number, number, number, number, number, number],
          isPage: boolean,
        ) => {
          // Backwards, so removing one object does not renumber the ones still to be examined.
          for (let index = count - 1; index >= 0; index -= 1) {
            const object = childAt(index);
            if (!object) continue;
            const type = engine.FPDFPageObj_GetType(object);

            if (type === PDF_PAGE_OBJECT_FORM) {
              const own = readObjectMatrix(engine, object);
              clearWithin(
                object,
                engine.FPDFFormObj_CountObjects(object),
                (child) => engine.FPDFFormObj_GetObject(object, child),
                own ? composeMatrix(toPage, own) : toPage,
                false,
              );
              continue;
            }

            if (type !== PDF_PAGE_OBJECT_TEXT) continue;
            if (!engine.FPDFPageObj_GetBounds(object, leftPointer, bottomPointer, rightPointer, topPointer)) continue;
            const bounds = mapRect(toPage, [
              readFloat32(engine, leftPointer),
              readFloat32(engine, bottomPointer),
              readFloat32(engine, rightPointer),
              readFloat32(engine, topPointer),
            ]);
            if (!matchedExactObjects.has(object) && !areas.some((area) => overlaps(bounds, area))) continue;
            let area = areas.find((candidate) => containedWithin(bounds, candidate));
            if (!area && isPage) {
              // An object's box includes the advance of a space at its end, which has no ink and
              // which PDF.js leaves off the run, so a line can seem to run past its paragraph by one
              // blank. What decides is where the object's visible characters are.
              const ink = readObjectInk(engine, page, object);
              if (ink) {
                area = areas.find((candidate) => containedWithin(ink.bounds, candidate));
                // An italic glyph can lean past its advance. Require the whole original run
                // before allowing that ink past the edge. Never extend the box for neighbours.
                area ??= clearances.find(({ pageIndex: index, overhang, pdfRect }) =>
                  index === pageIndex && overhang && centredIn(ink.bounds, pdfRect) && sameSourceRun(ink.text, overhang.text)
                  && containedWithin(ink.bounds, pdfRect, overhang.points))?.pdfRect;
              }
            }
            if (!area) {
              // Its glyphs inside the area come out one by one once the whole objects are gone.
              straddledPages.add(pageIndex);
              if (!isPage) straddledInForm = true;
              continue;
            }
            const clearanceIndex = clearances.findIndex((clearance) => clearance.pdfRect === area);
            if (isPage && clearanceIndex >= 0 && !tags[clearanceIndex]) tags[clearanceIndex] = readMarkedContentTag(engine, object);
            const fill = readObjectFillColor(engine, object);
            if (fill) {
              alphas[clearanceIndex]?.add(fill[3] / 255);
              inks[clearanceIndex]
                ?.add(`#${fill.slice(0, 3).map((value) => value.toString(16).padStart(2, '0')).join('')}`);
            }
            // A page owns its objects and hands them back to be destroyed; a form destroys its own.
            if (isPage) {
              if (engine.FPDFPage_RemoveObject(page, object)) {
                engine.FPDFPageObj_Destroy(object);
                removed += 1;
              } else {
                uncleared += 1;
              }
            } else {
              formTextRemoved = true;
              if (engine.FPDFFormObj_RemoveObject(owner, object)) removed += 1;
              else uncleared += 1;
            }
          }
        };

        try {
          const glyphs = readAreaGlyphs(engine, page, areas);
          clearWithin(
            page,
            engine.FPDFPage_CountObjects(page),
            (index) => engine.FPDFPage_GetObject(page, index),
            [1, 0, 0, 1, 0, 0],
            true,
          );
          removed += removeGhostOutlines(engine, page, glyphs);
          if (removed > 0) {
            correctStrokedTextWidths(engine, page, pageIndex, strokeScales);
            if (!engine.FPDFPage_GenerateContent(page)) {
              throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.the.page.could.ccf1c1");
            }
            colours.set(pageIndex, pageColours(engine, page));
          }
        } finally {
          pointers.forEach((pointer) => free(engine, pointer));
          engine.FPDF_ClosePage(page);
        }
      }

      const bytes = removed > 0 ? saveDocument(engine, document) : input;
      if (colours.size > 0) {
        // A reused form can lose an entire text object. Report that specific failure before
        // comparing the colours of the remaining objects. Reopen the saved file only once.
        const original = formTextRemoved
          ? await withDocument(engine, input, source => collectUntouchedCharacters(engine, source, areasByPage))
          : null;
        await withDocument(engine, bytes, (saved) => {
          if (original && !sameCharacters(original, collectUntouchedCharacters(engine, saved, areasByPage))) {
            throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.removing.the.old.text.would.change.other.text");
          }
          if (!coloursKept(engine, saved, colours)) {
            throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.a.serialized.pdf.f899d6");
          }
        });
      }
      if (straddledPages.size === 0 || uncleared > 0) return result(bytes, uncleared);
      const split = await removeGlyphsInAreas(engine, bytes, areasByPage, straddledPages, straddledInForm, strokeScales);
      split.inks.forEach(({ area, ink }) => inks[clearances.findIndex((clearance) => clearance.pdfRect === area)]?.add(ink));
      return result(split.bytes, split.uncleared);
    });
  });
};

export const applyNativePdfTextEdits = async (
  input: Uint8Array,
  edits: NativePdfTextEdit[],
  strokeScales?: Map<number, StrokedTextScale[]>,
): Promise<Uint8Array> => {
  if (edits.length === 0) return input;

  return serializePdfiumOperation(async () => {
    const engine = await loadEngine();
    return withDocument(engine, input, async (document) => {
      const serializedExpectations: SerializedPageExpectation[] = [];
      const editsByPage = new Map<number, NativePdfTextEdit[]>();
      edits.forEach((edit) => {
        const pageEdits = editsByPage.get(edit.pageIndex) ?? [];
        pageEdits.push(edit);
        editsByPage.set(edit.pageIndex, pageEdits);
      });

      for (const [pageIndex, pageEdits] of editsByPage) {
        if (!pageExists(engine, document, pageIndex)) {
          throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.page.does.not.8a16cc", { v0: pageIndex + 1 });
        }
        const page = engine.FPDF_LoadPage(document, pageIndex);
        if (!page) throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.page.could.not.96deff", { v0: pageIndex + 1 });
        if (hasTextClip(engine, page)) {
          engine.FPDF_ClosePage(page);
          throw new LocalizedError('pdf-native-text-editor.direct.text.edit.failed.a.serialized.pdf.f899d6');
        }
        let textPage = engine.FPDFText_LoadPage(page);
        if (!textPage) {
          engine.FPDF_ClosePage(page);
          throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.page.has.no.237330", { v0: pageIndex + 1 });
        }

        try {
          const objects = collectTextObjects(engine, page, textPage);
          const originalObjects = collectPageObjectStates(engine, page, textPage);
          const rawPlan = planNativePdfTextEdits(objects, pageEdits as PlannedNativePdfTextEdit[]);
          if ('reason' in rawPlan) {
            throw nativeTextPlanningError(rawPlan.reason);
          }
          // PDFium aborts when a text object is set to the empty string, so an object whose whole
          // content is removed keeps a single space. It draws nothing, and it means deleting the
          // last word of a run behaves like deleting any other word instead of trapping.
          const plan = {
            ...rawPlan,
            changes: rawPlan.changes.map((change) => (
              change.replacementText === '' ? { ...change, replacementText: ' ' } : change
            )),
          };
          serializedExpectations.push({
            pageIndex,
            originalObjects,
            colours: pageColours(engine, page),
            changes: plan.changes.map(({ objectIndex, originalText, replacementText }) => {
              let stablePrefixLength = 0;
              const maxPrefixLength = Math.min(originalText.length, replacementText.length);
              while (
                stablePrefixLength < maxPrefixLength
                && originalText[stablePrefixLength] === replacementText[stablePrefixLength]
              ) stablePrefixLength += 1;
              let stableSuffixLength = 0;
              const maxSuffixLength = Math.min(
                originalText.length - stablePrefixLength,
                replacementText.length - stablePrefixLength,
              );
              while (
                stableSuffixLength < maxSuffixLength
                && originalText[originalText.length - stableSuffixLength - 1]
                  === replacementText[replacementText.length - stableSuffixLength - 1]
              ) stableSuffixLength += 1;
              return {
                objectIndex,
                replacementText,
                stablePrefixLength,
                originalStableSuffixStart: originalText.length - stableSuffixLength,
                replacementStableSuffixStart: replacementText.length - stableSuffixLength,
                shiftX: 0,
              };
            }),
          });
          const expectedChanges = serializedExpectations[serializedExpectations.length - 1].changes;

          for (const change of plan.changes) {
            if (change.originalText === change.replacementText) continue;
            const object = engine.FPDFPage_GetObject(page, change.objectIndex);
            if (!object || engine.FPDFPageObj_GetType(object) !== PDF_PAGE_OBJECT_TEXT) {
              throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.the.source.text.e6971f");
            }
            const before = change.anchor ? readObjectBounds(engine, object) : undefined;
            const textPointer = utf16Pointer(engine, change.replacementText);
            try {
              if (!engine.FPDFText_SetText(object, textPointer)) {
                throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.the.original.font.af74ac");
              }
            } finally {
              free(engine, textPointer);
            }
            // A centred or flush-right line moves by its change in width, so the edge the reader
            // sees it aligned on stays put. Only upright text runs along x.
            const after = before ? readObjectBounds(engine, object) : undefined;
            const matrix = before ? readObjectMatrix(engine, object) : undefined;
            if (before && after && matrix && matrix[0] > 0 && Math.abs(matrix[1]) <= Math.abs(matrix[0]) * 1e-3) {
              const growth = (after[2] - after[0]) - (before[2] - before[0]);
              const shiftX = -growth * (change.anchor === 'center' ? 0.5 : 1);
              if (Math.abs(shiftX) > 0.01) {
                engine.FPDFPageObj_Transform(object, 1, 0, 0, 1, shiftX, 0);
                const expected = expectedChanges.find((entry) => entry.objectIndex === change.objectIndex);
                if (expected) expected.shiftX = shiftX;
              }
            }
          }

          engine.FPDFText_ClosePage(textPage);
          textPage = 0;
          correctStrokedTextWidths(engine, page, pageIndex, strokeScales);
          if (!engine.FPDFPage_GenerateContent(page)) {
            throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.page.could.not.c9fc89", { v0: pageIndex + 1 });
          }

          const verificationTextPage = engine.FPDFText_LoadPage(page);
          if (!verificationTextPage) {
            throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.the.saved.text.e2f09e");
          }
          try {
            for (const change of plan.changes) {
              const object = engine.FPDFPage_GetObject(page, change.objectIndex);
              const verified = object
                && engine.FPDFPageObj_GetType(object) === PDF_PAGE_OBJECT_TEXT
                // Text extractors add a trailing space of their own when the next object starts
                // after a gap, so the comparison ignores whitespace at the very end.
                && sameSourceRun(readTextObject(engine, object, verificationTextPage), change.replacementText);
              if (!verified) {
                throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.the.saved.text.95df88");
              }
            }
          } finally {
            engine.FPDFText_ClosePage(verificationTextPage);
          }
        } finally {
          if (textPage) engine.FPDFText_ClosePage(textPage);
          engine.FPDF_ClosePage(page);
        }
      }

      const output = saveDocument(engine, document);
      await verifySerializedOutput(engine, output, serializedExpectations);
      return output;
    });
  });
};
