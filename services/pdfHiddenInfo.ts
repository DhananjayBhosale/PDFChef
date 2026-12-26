import { EncryptedPDFError, PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFStream } from 'pdf-lib';
import { loadPdfLib } from './pdfPageTree.ts';

// Hidden info: the document information dictionary, XMP packets and catalog actions. Kept apart
// from pdfDocument.ts (which needs the browser) so the removal is checked by a unit test.

export const clearPDFMetadataAndCatalogActions = (pdfDoc: PDFDocument) => {
  // Remove the whole document information dictionary, not just blank its values: title, author,
  // subject, keywords, creator, producer, both dates and any custom key go (h4 F1, F2). Callers
  // load and save with `updateMetadata: false`, so pdf-lib adds no Producer or dates back.
  const infoRef = pdfDoc.context.trailerInfo.Info;
  const info = infoRef ? pdfDoc.context.lookup(infoRef) : undefined;
  if (info instanceof PDFDict) {
    for (const key of info.keys()) info.delete(key);
  }
  delete pdfDoc.context.trailerInfo.Info;

  const catalog = pdfDoc.catalog;
  catalog.delete(PDFName.of('ViewerPreferences'));
  catalog.delete(PDFName.of('OpenAction'));
  catalog.delete(PDFName.of('AA'));
  removeXmpMetadata(pdfDoc);
};

/** Every dictionary that points at an XMP packet: the catalog, a page, or an image or form object. */
const xmpHolders = (pdfDoc: PDFDocument): PDFDict[] => {
  const holders: PDFDict[] = [];
  // XMP can belong to a page or an image/form XObject as well as the catalog.
  // Check the target type so an ordinary resource named "Metadata" is preserved.
  for (const [, object] of pdfDoc.context.enumerateIndirectObjects()) {
    const dictionary = object instanceof PDFStream ? object.dict : object;
    if (!(dictionary instanceof PDFDict)) continue;
    const metadata = pdfDoc.context.lookup(dictionary.get(PDFName.of('Metadata')));
    if (metadata instanceof PDFStream && (
      metadata.dict.lookup(PDFName.of('Type')) === PDFName.of('Metadata')
      || metadata.dict.lookup(PDFName.of('Subtype')) === PDFName.of('XML')
    )) holders.push(dictionary);
  }
  return holders;
};

/** Every XMP packet: the document's, and those of its pages and pictures. */
export const removeXmpMetadata = (pdfDoc: PDFDocument) => {
  pdfDoc.catalog.delete(PDFName.of('Metadata'));
  for (const holder of xmpHolders(pdfDoc)) holder.delete(PDFName.of('Metadata'));
};

/** An XMP packet on the catalog, a page, or an image or form object (what the clear step removes). */
const holdsXmpMetadata = (pdfDoc: PDFDocument): boolean => xmpHolders(pdfDoc).length > 0;

/** A date or string pdf-lib cannot decode (`/Title 5`, an ISO date) reads as missing instead of failing. */
export const readSafely = <T,>(read: () => T): T | undefined => { try { return read(); } catch { return undefined; } };

/** Every dictionary of the document, also those written inside another object. */
function* everyDictionary(pdfDoc: PDFDocument): Generator<PDFDict> {
  const pending: unknown[] = pdfDoc.context.enumerateIndirectObjects().map(([, object]) => object);
  while (pending.length) {
    const object = pending.pop();
    if (object instanceof PDFStream) pending.push(object.dict);
    else if (object instanceof PDFArray) for (const entry of object.asArray()) pending.push(entry);
    else if (object instanceof PDFDict) {
      yield object;
      for (const entry of object.values()) pending.push(entry);
    }
  }
}

const isFileSpec = (object: unknown): object is PDFDict =>
  object instanceof PDFDict && (object.has(PDFName.of('EF')) || object.lookup(PDFName.of('Type')) === PDFName.of('Filespec'));

/** Actions that only move the reader. Anything else (JavaScript, Launch, SubmitForm...) runs or sends something. */
const MOVING_ACTIONS = new Set<unknown>(['GoTo', 'GoToR', 'URI', 'Named'].map((action) => PDFName.of(action)));

/** Bookmarks stay and still open their page; a script or program they start is taken off. */
const removeBookmarkActions = (pdfDoc: PDFDocument) => {
  /** The first moving action of a chain, without the actions that follow it. */
  const movingAction = (action: unknown): PDFDict | undefined => {
    const chain: unknown[] = [action];
    const seen = new Set<unknown>();
    for (const entry of chain) {
      const step = entry instanceof PDFRef ? pdfDoc.context.lookup(entry) : entry;
      if (seen.has(step)) continue;
      seen.add(step);
      if (step instanceof PDFArray) chain.push(...step.asArray());
      if (!(step instanceof PDFDict)) continue;
      if (MOVING_ACTIONS.has(step.lookup(PDFName.of('S')))) {
        step.delete(PDFName.of('Next'));
        return step;
      }
      chain.push(step.get(PDFName.of('Next')));
    }
    return undefined;
  };
  const pending = [pdfDoc.catalog.lookup(PDFName.of('Outlines'))];
  const seen = new Set<unknown>();
  while (pending.length) {
    const item = pending.pop();
    if (!(item instanceof PDFDict) || seen.has(item)) continue;
    seen.add(item);
    if (item.has(PDFName.of('A'))) {
      const action = movingAction(item.get(PDFName.of('A')));
      if (action) item.set(PDFName.of('A'), action);
      else item.delete(PDFName.of('A'));
    }
    pending.push(item.lookup(PDFName.of('First')), item.lookup(PDFName.of('Next')));
  }
};

/**
 * Clean up's active-content pass (review N-14): document JavaScript, attached files, and the actions
 * kept on form fields, widgets and bookmarks run or carry data the visible pages do not show. Private
 * application data (/PieceInfo) goes too. Form fields themselves stay fillable.
 */
export const removeActiveContent = (pdfDoc: PDFDocument) => {
  const names = pdfDoc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
  if (names) {
    names.delete(PDFName.of('JavaScript'));
    names.delete(PDFName.of('EmbeddedFiles'));
    if (names.keys().length === 0) pdfDoc.catalog.delete(PDFName.of('Names'));
  }
  removeBookmarkActions(pdfDoc);
  for (const dictionary of everyDictionary(pdfDoc)) {
    dictionary.delete(PDFName.of('PieceInfo'));
    // Associated files (PDF/A-3 invoices): on the document, a page, a picture or a tag. The value is
    // checked, because a page can also name a font or a picture "AF".
    const files = dictionary.lookup(PDFName.of('AF'));
    if (isFileSpec(files) || (files instanceof PDFArray && files.asArray().some((_, index) => isFileSpec(files.lookup(index))))) {
      dictionary.delete(PDFName.of('AF'));
    }
    // A file still named from somewhere else keeps its name only.
    if (isFileSpec(dictionary)) dictionary.delete(PDFName.of('EF'));
    const isWidget = dictionary.get(PDFName.of('Subtype')) === PDFName.of('Widget');
    const isField = dictionary.has(PDFName.of('FT')) || dictionary.has(PDFName.of('Kids')) && dictionary.has(PDFName.of('T'));
    if (isWidget || isField) {
      dictionary.delete(PDFName.of('A'));
      dictionary.delete(PDFName.of('AA'));
    }
  }
  pdfDoc.catalog.delete(PDFName.of('PieceInfo'));
};

/**
 * In a tagged PDF the structure tree points at each comment too (an /OBJR entry, or an /MCR entry for
 * the text it draws), so a comment taken off its page stayed in the file with its text and author.
 * Those entries go, and so does a tag left with nothing in it, which can repeat the comment as its /Alt.
 */
const removeCommentsFromStructure = (pdfDoc: PDFDocument) => {
  const root = pdfDoc.catalog.lookup(PDFName.of('StructTreeRoot'));
  if (!(root instanceof PDFDict)) return;
  const isComment = (target: unknown) => target === undefined || (target instanceof PDFDict
    && target.has(PDFName.of('Subtype')) && target.lookup(PDFName.of('Subtype')) !== PDFName.of('Widget'));
  const visited = new Set<PDFDict>();
  const removed = new Set<unknown>();
  /** Clears what is under this entry; true when the entry itself has to go. */
  const goes = (node: unknown): boolean => {
    if (!(node instanceof PDFDict)) return false;
    const type = node.lookup(PDFName.of('Type'));
    if (type === PDFName.of('OBJR')) return isComment(node.lookup(PDFName.of('Obj')));
    if (type === PDFName.of('MCR')) return node.has(PDFName.of('StmOwn')) && isComment(node.lookup(PDFName.of('StmOwn')));
    if (visited.has(node)) return false;
    visited.add(node);
    const kids = node.lookup(PDFName.of('K'));
    let emptied = false;
    if (kids instanceof PDFArray) {
      for (let index = kids.size() - 1; index >= 0; index -= 1) {
        if (!goes(kids.lookup(index))) continue;
        kids.remove(index);
        emptied = kids.size() === 0;
      }
    } else emptied = goes(kids);
    if (!emptied) return false;
    node.delete(PDFName.of('K'));
    removed.add(node);
    return true;
  };
  goes(root);
  if (!removed.size) return;
  // The two indexes of the tree list its tags again, as pairs of a key and a tag.
  const pending = [root.lookup(PDFName.of('ParentTree')), root.lookup(PDFName.of('IDTree'))];
  const seen = new Set<unknown>();
  while (pending.length) {
    const node = pending.pop();
    if (!(node instanceof PDFDict) || seen.has(node)) continue;
    seen.add(node);
    for (const key of ['Nums', 'Names']) {
      const pairs = node.lookup(PDFName.of(key));
      if (!(pairs instanceof PDFArray)) continue;
      for (let index = pairs.size() - 2; index >= 0; index -= 2) {
        if (!removed.has(pairs.lookup(index + 1))) continue;
        pairs.remove(index + 1);
        pairs.remove(index);
      }
    }
    const kids = node.lookup(PDFName.of('Kids'));
    if (kids instanceof PDFArray) kids.asArray().forEach((_, index) => pending.push(kids.lookup(index)));
  }
};

/** Remove comments and Clean up: every annotation except form widgets, and each page's actions. */
export const removeCommentAnnotations = (pdfDoc: PDFDocument) => {
  for (const page of pdfDoc.getPages()) {
    const annotations = page.node.Annots();
    if (annotations) {
      for (let index = annotations.size() - 1; index >= 0; index -= 1) {
        // A null or dangling entry is dropped instead of stopping the whole run (review C-26).
        const annotation = annotations.lookup(index);
        if (!(annotation instanceof PDFDict) || annotation.lookup(PDFName.of('Subtype')) !== PDFName.of('Widget')) annotations.remove(index);
      }
    }
    page.node.delete(PDFName.of('AA'));
  }
  removeCommentsFromStructure(pdfDoc);
};

export type HiddenInfoKey = 'title' | 'author' | 'subject' | 'keywords' | 'creator' | 'producer' | 'created' | 'modified' | 'xmp';
export interface HiddenInfoItem { key: HiddenInfoKey; value: string | Date | true }

/**
 * The hidden info a PDF holds, in the order Remove hidden info lists it (path to 9, part 2):
 * only what is there, so an empty title is not listed. Read again from the saved file, it shows
 * what is gone.
 */
export const readHiddenInfo = async (source: Blob | Uint8Array): Promise<HiddenInfoItem[]> => {
  const bytes = source instanceof Uint8Array ? source : await source.arrayBuffer();
  const pdfDoc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
  // An encrypted file's strings are ciphertext and its run fails as locked: say so before the run,
  // not that it has no hidden info.
  if (pdfDoc.isEncrypted) throw new EncryptedPDFError();
  const text = (value: string | undefined) => (value ?? '').trim();
  const items: HiddenInfoItem[] = [];
  const add = (key: HiddenInfoKey, value: string | Date | true | undefined) => {
    if (value === undefined || value === '' || (value instanceof Date && Number.isNaN(value.getTime()))) return;
    items.push({ key, value });
  };
  const safely = readSafely;
  add('title', text(safely(() => pdfDoc.getTitle())));
  add('author', text(safely(() => pdfDoc.getAuthor())));
  add('subject', text(safely(() => pdfDoc.getSubject())));
  add('keywords', text(safely(() => pdfDoc.getKeywords())));
  add('creator', text(safely(() => pdfDoc.getCreator())));
  add('producer', text(safely(() => pdfDoc.getProducer())));
  add('created', safely(() => pdfDoc.getCreationDate()));
  add('modified', safely(() => pdfDoc.getModificationDate()));
  if (holdsXmpMetadata(pdfDoc)) add('xmp', true);
  return items;
};

/**
 * Delete every object nothing in the file reaches from its trailer: pictures of pages an earlier tool
 * deleted, superseded copies from incremental saves, detached private data. Nothing a reader can
 * show is lost. Returns how many objects were removed.
 */
export const removeUnusedPdfObjects = (pdfDoc: PDFDocument): number => {
  const pending: unknown[] = Object.values(pdfDoc.context.trailerInfo);
  const visited = new Set<unknown>();
  const referenced = new Set<string>();
  while (pending.length) {
    const object = pending.pop();
    if (!object || visited.has(object)) continue;
    visited.add(object);
    if (object instanceof PDFRef) {
      referenced.add(object.toString());
      pending.push(pdfDoc.context.lookup(object));
    } else if (object instanceof PDFDict) {
      pending.push(...object.values());
    } else if (object instanceof PDFArray) {
      pending.push(...object.asArray());
    } else if (object instanceof PDFStream) {
      pending.push(object.dict);
    }
  }
  let removed = 0;
  for (const [reference] of pdfDoc.context.enumerateIndirectObjects()) {
    if (referenced.has(reference.toString())) continue;
    pdfDoc.context.delete(reference);
    removed += 1;
  }
  return removed;
};

/** Remove hidden info (the tool): the saved bytes carry no information keys and no XMP. */
export const removeHiddenInfo = async (bytes: ArrayBuffer | Uint8Array): Promise<Uint8Array> => {
  const pdfDoc = await loadPdfLib(bytes, { updateMetadata: false });
  clearPDFMetadataAndCatalogActions(pdfDoc);
  removeUnusedPdfObjects(pdfDoc);
  return pdfDoc.save();
};
