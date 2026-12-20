import { PDFArray, PDFDict, PDFDocument, PDFInvalidObject, PDFName, PDFNumber, PDFPageLeaf, PDFPageTree, PDFRef, PDFStream } from 'pdf-lib';
import { LocalizedError } from './i18n/errors.ts';

type LoadInput = Parameters<typeof PDFDocument.load>[0];
type LoadOptions = Parameters<typeof PDFDocument.load>[1];

/** The same entries as a page (or a page node) with the exact /Type pdf-lib's parser looks for. */
const typedCopy = (pdfDoc: PDFDocument, dict: PDFDict, asNode: boolean): PDFDict => {
  const map = new Map(dict.entries());
  map.set(PDFName.of('Type'), PDFName.of(asNode ? 'Pages' : 'Page'));
  return asNode
    ? PDFPageTree.fromMapWithContext(map, pdfDoc.context)
    : PDFPageLeaf.fromMapWithContext(map, pdfDoc.context);
};

/**
 * Puts a damaged page tree right, in memory: drops every kid that is not a page or a page node (a
 * missing object, a number, a dictionary typed as something else, a node listed inside itself) and
 * writes each node's /Count as the pages under it. Pages and nodes are told apart the way PDF.js does
 * (a dictionary typed /Page or without /Kids is a page, any other one is a node; only a dictionary
 * without /Kids typed as something else is dropped), because pdf-lib only knows a page by an
 * exact `/Type /Page`: an untyped or mis-typed page or node that PDF.js shows is given its /Type, so
 * pdf-lib keeps, lists and edits it instead of dropping it (or, with no typed page left, saving one
 * blank page instead).
 * pdf-lib already skips dead kids when it lists the pages, but it saved them as they were, so a file
 * it edited still listed a dead page and PDF.js counted a page that would not open.
 * Returns the number of kids dropped, kids typed and counts corrected; a sound tree is left untouched (0).
 */
export const prunePageTree = (pdfDoc: PDFDocument): number => {
  const rootNode = pdfDoc.catalog.lookupMaybe(PDFName.of('Pages'), PDFDict);
  if (!(rootNode instanceof PDFPageTree)) return 0;
  let changes = 0;
  const open = new Set<PDFDict>();
  /** Gives an untyped page or node its /Type in place, so pdf-lib treats it as PDF.js does. */
  const retype = (kids: PDFArray, index: number, kid: PDFDict, asNode: boolean): PDFDict => {
    const typed = typedCopy(pdfDoc, kid, asNode);
    const entry = kids.get(index);
    if (entry instanceof PDFRef) pdfDoc.context.assign(entry, typed);
    else kids.set(index, typed);
    changes += 1;
    return typed;
  };
  /** How many pages the kid at this index holds, or null when it is not a page or a page node. */
  const pagesAt = (kids: PDFArray, index: number): number | null => {
    const kid = pdfDoc.context.lookup(kids.get(index));
    if (kid instanceof PDFPageLeaf) return 1;
    if (!(kid instanceof PDFDict) || open.has(kid)) return null;
    // As in PDF.js: a dictionary typed /Page or without /Kids is a page, any other one is a node,
    // whatever its /Type (a misspelt /pages still holds pages the preview shows). pdf-lib names are
    // interned, so a /Type is compared by identity (an indirect one is resolved).
    const type = kid.lookup(PDFName.of('Type'));
    if (type !== PDFName.of('Page') && kid.has(PDFName.of('Kids'))) {
      if (!(kid.lookup(PDFName.of('Kids')) instanceof PDFArray)) return null;
      return visit(kid instanceof PDFPageTree ? kid : retype(kids, index, kid, true));
    }
    // Unlike PDF.js, a dictionary without /Kids typed as something else (an /Annot) is not a page.
    if (type instanceof PDFName && type !== PDFName.of('Page')) return null;
    retype(kids, index, kid, false);
    return 1;
  };
  /** The pages under this node, or null when it cannot hold any (no /Kids array). */
  const visit = (node: PDFDict): number | null => {
    const kids = node.lookup(PDFName.of('Kids'));
    if (!(kids instanceof PDFArray)) return null;
    open.add(node);
    let count = 0;
    for (let index = kids.size() - 1; index >= 0; index -= 1) {
      const pages = pagesAt(kids, index);
      if (pages === null) {
        kids.remove(index);
        changes += 1;
      } else count += pages;
    }
    open.delete(node);
    const said = node.lookupMaybe(PDFName.of('Count'), PDFNumber)?.asNumber();
    if (said !== count) {
      node.set(PDFName.of('Count'), PDFNumber.of(count));
      changes += 1;
    }
    return count;
  };
  visit(rootNode);
  return changes;
};

/**
 * A page whose /Contents is neither a stream nor an array (a dictionary, a number, null) draws nothing
 * in PDF.js, but pdf-lib failed with "Contents.push is not a function" as soon as a tool drew on it
 * (Header and footer, Watermark, Page numbers, Sign, Edit; corpus run, Dec 2026). The entry is
 * removed, so the page is empty to both and a tool's drawing becomes its content. A stream that pdf-lib
 * could not parse is kept (see below).
 * Returns the number of pages changed.
 */
export const dropUnusableContents = (pdfDoc: PDFDocument): number => {
  let changed = 0;
  for (const page of pdfDoc.getPages()) {
    const entry = page.node.get(PDFName.of('Contents'));
    if (entry === undefined) continue;
    const contents = pdfDoc.context.lookup(entry);
    // A reference to a missing object is already read as no content.
    if (contents === undefined || contents instanceof PDFStream || contents instanceof PDFArray) continue;
    if (contents instanceof PDFInvalidObject && entry instanceof PDFRef) {
      // A stream pdf-lib could not parse may still be the page's real content to PDF.js, so it is kept
      // as it is. In an array, as pdf-lib puts a single stream, a tool's drawing is added after it.
      page.node.set(PDFName.of('Contents'), pdfDoc.context.obj([entry]));
    } else {
      page.node.delete(PDFName.of('Contents'));
    }
    changed += 1;
  }
  return changed;
};

/**
 * Whether the document has a catalog with a page tree pdf-lib can list. A root /Pages with /Kids but
 * no /Type, or a misspelt one, is a page tree to PDF.js (the preview shows the file), so it is given
 * its /Type rather than the file being called unreadable.
 */
const ensurePageTree = (pdfDoc: PDFDocument): boolean => {
  const catalog: unknown = pdfDoc.catalog;
  if (!(catalog instanceof PDFDict)) return false;
  const root = catalog.lookup(PDFName.of('Pages'));
  if (!(root instanceof PDFPageTree) && root instanceof PDFDict && root.lookup(PDFName.of('Kids')) instanceof PDFArray) {
    const typed = typedCopy(pdfDoc, root, true);
    const entry = catalog.get(PDFName.of('Pages'));
    if (entry instanceof PDFRef) pdfDoc.context.assign(entry, typed);
    else catalog.set(PDFName.of('Pages'), typed);
  }
  return catalog.lookup(PDFName.of('Pages')) instanceof PDFPageTree;
};

const ENCRYPT_NAME = Array.from('/Encrypt', (c) => c.charCodeAt(0));
const isWhitespace = (byte: number) => byte === 0x00 || byte === 0x09 || byte === 0x0a || byte === 0x0c || byte === 0x0d || byte === 0x20;

/**
 * Whether the file's bytes name an encryption dictionary (`/Encrypt 5 0 R` or `/Encrypt <<`). pdf-lib
 * 1.17 keeps only the last cross-reference stream's trailer, so in a linearized file ("Fast Web
 * View") whose first-page cross-reference stream holds /Encrypt it says isEncrypted is false and
 * loads the file without ignoreEncryption. An encryption dictionary and cross-reference streams are
 * never encrypted or in an object stream, so their /Encrypt is plain in the bytes.
 */
export const namesEncryption = (input: LoadInput): boolean => {
  if (typeof input === 'string') return false;
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  for (let at = bytes.indexOf(0x2f); at !== -1; at = bytes.indexOf(0x2f, at + 1)) {
    if (!ENCRYPT_NAME.every((byte, index) => bytes[at + index] === byte)) continue;
    let next = at + ENCRYPT_NAME.length;
    while (next < bytes.length && isWhitespace(bytes[next])) next += 1;
    if (bytes[next] === 0x3c && bytes[next + 1] === 0x3c) return true;
    if (next === at + ENCRYPT_NAME.length) continue;
    const after = String.fromCharCode(...bytes.subarray(next, next + 24));
    if (/^\d+\s+\d+\s+R/.test(after)) return true;
  }
  return false;
};

/** `PDFDocument.load` for a document a tool will change and save: its page tree is put right first. */
export const loadPdfLib = async (input: LoadInput, options?: LoadOptions): Promise<PDFDocument> => {
  const pdfDoc = await PDFDocument.load(input, options);
  // With no catalog, or a /Pages that is not a page tree, pdf-lib still loads the file and then fails
  // inside its page listing as a bare TypeError that names no cause.
  if (!ensurePageTree(pdfDoc)) {
    // In a password-protected file with object streams (qpdf, Acrobat: PDF 1.5 and later) the page
    // tree, often the catalog too, sits in an encrypted object stream pdf-lib cannot read, so a
    // missing tree says nothing about damage: the file is "password-protected", not "could not be
    // read" (fresh-eyes review PC-3, Dec 2026). pdf-lib only gets this far with an encrypted file when
    // ignoreEncryption is passed, or when it lost /Encrypt (namesEncryption).
    if (pdfDoc.isEncrypted || namesEncryption(input)) throw new LocalizedError('error.pdfLocked');
    throw new LocalizedError('error.pdfUnreadable');
  }
  try {
    prunePageTree(pdfDoc);
    dropUnusableContents(pdfDoc);
  } catch {
    // A tree too damaged to walk is left as it was; the tool meets the damage and says so.
  }
  return pdfDoc;
};
