import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFPageLeaf, PDFPageTree } from 'pdf-lib';
import { LocalizedError } from './i18n/errors.ts';

type LoadInput = Parameters<typeof PDFDocument.load>[0];
type LoadOptions = Parameters<typeof PDFDocument.load>[1];

/**
 * Puts a damaged page tree right, in memory: drops every kid that is not a page or a page node (a
 * missing object, a number, a node listed inside itself) and writes each node's /Count as the pages
 * under it. pdf-lib already skips such kids when it lists the pages, but it saved them as they were,
 * so a file it edited still listed a dead page and PDF.js counted a page that would not open.
 * Returns the number of kids dropped plus counts corrected; a sound tree is left untouched (0).
 */
export const prunePageTree = (pdfDoc: PDFDocument): number => {
  const rootNode = pdfDoc.catalog.lookupMaybe(PDFName.of('Pages'), PDFDict);
  if (!(rootNode instanceof PDFPageTree)) return 0;
  let changes = 0;
  const open = new Set<PDFPageTree>();
  /** The pages under this node, or null when it cannot hold any (no /Kids array). */
  const visit = (node: PDFPageTree): number | null => {
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    if (!kids) return null;
    open.add(node);
    let count = 0;
    for (let index = kids.size() - 1; index >= 0; index -= 1) {
      const kid = pdfDoc.context.lookup(kids.get(index));
      const pages = kid instanceof PDFPageLeaf ? 1 : kid instanceof PDFPageTree && !open.has(kid) ? visit(kid) : null;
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

/** `PDFDocument.load` for a document a tool will change and save: its page tree is put right first. */
export const loadPdfLib = async (input: LoadInput, options?: LoadOptions): Promise<PDFDocument> => {
  const pdfDoc = await PDFDocument.load(input, options);
  // With no catalog, or a /Pages that is not a page tree, pdf-lib still loads the file and then fails
  // inside its page listing as a bare TypeError that names no cause.
  const catalog: unknown = pdfDoc.catalog;
  if (!(catalog instanceof PDFDict) || !(catalog.lookup(PDFName.of('Pages')) instanceof PDFPageTree)) {
    throw new LocalizedError('error.pdfUnreadable');
  }
  try {
    prunePageTree(pdfDoc);
  } catch {
    // A tree too damaged to walk is left as it was; the tool meets the damage and says so.
  }
  return pdfDoc;
};
