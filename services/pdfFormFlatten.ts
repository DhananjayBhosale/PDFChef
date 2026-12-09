import { PDFArray, PDFName, PDFRef, PDFSignature, type PDFDocument } from 'pdf-lib';

/**
 * Bake form fields into the page. pdf-lib deletes the widgets but can leave them listed in
 * the page's /Annots, which readers then report as broken references.
 */
export const flattenFormFields = (pdfDoc: PDFDocument): void => {
  const form = pdfDoc.getForm();
  // An unsigned signature field usually has no appearance, which pdf-lib cannot bake ("Unexpected
  // N type", corpus run Dec 2026). It draws nothing, so it gets an empty one.
  for (const field of form.getFields()) {
    if (!(field instanceof PDFSignature)) continue;
    for (const widget of field.acroField.getWidgets()) {
      if (widget.getAppearances()?.normal) continue;
      const { width, height } = widget.getRectangle();
      widget.setNormalAppearance(pdfDoc.context.register(pdfDoc.context.formXObject([], { BBox: [0, 0, width, height] })));
    }
  }
  form.flatten();
  for (const page of pdfDoc.getPages()) {
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!annots) continue;
    for (let index = annots.size() - 1; index >= 0; index -= 1) {
      const entry = annots.get(index);
      if (entry instanceof PDFRef && pdfDoc.context.lookup(entry) === undefined) annots.remove(index);
    }
    if (annots.size() === 0) page.node.delete(PDFName.of('Annots'));
  }
};
