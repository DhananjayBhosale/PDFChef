import { PDFArray, PDFDict, PDFName, PDFRef, PDFSignature, PDFStream, type PDFDocument } from 'pdf-lib';

/**
 * Bake form fields into the page. pdf-lib deletes the widgets but can leave them listed in
 * the page's /Annots, which readers then report as broken references.
 */
export const flattenFormFields = (pdfDoc: PDFDocument): void => {
  const form = pdfDoc.getForm();
  // A signature field with no appearance, or an /AP with no /N, draws nothing, and pdf-lib cannot
  // bake it ("Unexpected N type", corpus run Dec 2026). That is an unsigned field, or a digital
  // signature without a visible mark. Either gets an empty appearance, and Flatten then removes
  // the field, as it removes a visible signature.
  for (const field of form.getFields()) {
    if (!(field instanceof PDFSignature)) continue;
    for (const widget of field.acroField.getWidgets()) {
      const normal = widget.dict.lookupMaybe(PDFName.of('AP'), PDFDict)?.lookup(PDFName.of('N'));
      if (normal instanceof PDFStream || normal instanceof PDFDict) continue;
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
