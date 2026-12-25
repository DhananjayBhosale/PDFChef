/** Read a PDF's AcroForm widgets through PDF.js into fields the editor can draw and fill. */

export type PdfFormFieldKind = 'text' | 'textarea' | 'checkbox' | 'radio' | 'select' | 'multiselect';
export type PdfFormFieldValue = string | boolean | string[];

export interface PdfFormFieldOption {
  label: string;
  value: string;
}

export interface PdfFormFieldDefinition {
  id: string;
  fieldName: string;
  label: string;
  kind: PdfFormFieldKind;
  pageIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  readOnly: boolean;
  required: boolean;
  value: PdfFormFieldValue;
  options?: PdfFormFieldOption[];
  /**
   * What this one button stands for. Check boxes have it only where several boxes share a name and
   * stand for different answers ("Yes [ ] No [ ]"); the field's value is then one of those, or ''.
   */
  radioValue?: string;
  /** The most characters a text field takes, when the PDF sets a limit. */
  maxLength?: number;
}

const prettifyFieldName = (fieldName: string) =>
  fieldName
    .replace(/[_\-.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());

const normalizePdfFieldValue = (annotation: any): PdfFormFieldValue => {
  if (annotation.fieldType === 'Btn' && annotation.checkBox) {
    return Boolean(annotation.fieldValue && annotation.fieldValue !== 'Off');
  }

  // "Off" is how a PDF says no option is chosen. It is not an option, and selecting it on save fails.
  if (annotation.fieldType === 'Btn' && annotation.radioButton) {
    return typeof annotation.fieldValue === 'string' && annotation.fieldValue !== 'Off' ? annotation.fieldValue : '';
  }

  if (annotation.fieldType === 'Ch') {
    if (annotation.multiSelect) {
      return Array.isArray(annotation.fieldValue)
        ? annotation.fieldValue.filter((value: unknown): value is string => typeof value === 'string')
        : typeof annotation.fieldValue === 'string' && annotation.fieldValue
          ? [annotation.fieldValue]
          : [];
    }

    if (Array.isArray(annotation.fieldValue)) {
      return typeof annotation.fieldValue[0] === 'string' ? annotation.fieldValue[0] : '';
    }

    return typeof annotation.fieldValue === 'string' ? annotation.fieldValue : '';
  }

  return typeof annotation.fieldValue === 'string' ? annotation.fieldValue : '';
};

/** A rectangle in PDF space (x1, y1, x2, y2) as it lies on the page as shown, at the viewport's scale. */
export const viewportRectFromPdfRect = (
  viewport: { convertToViewportPoint(x: number, y: number): number[] },
  rect: readonly number[],
) => {
  const corners = [
    viewport.convertToViewportPoint(rect[0], rect[1]),
    viewport.convertToViewportPoint(rect[2], rect[1]),
    viewport.convertToViewportPoint(rect[0], rect[3]),
    viewport.convertToViewportPoint(rect[2], rect[3]),
  ];
  const xValues = corners.map(([x]) => x);
  const yValues = corners.map(([, y]) => y);
  const left = Math.min(...xValues);
  const top = Math.min(...yValues);
  return {
    left,
    top,
    width: Math.max(1, Math.max(...xValues) - left),
    height: Math.max(1, Math.max(...yValues) - top),
  };
};

export const getPdfFormFields = async (pdfDoc: any): Promise<PdfFormFieldDefinition[]> => {
  const fields: PdfFormFieldDefinition[] = [];
  const checkBoxes = new Map<string, Array<{ field: PdfFormFieldDefinition; exportValue: string }>>();

  for (let pageIndex = 0; pageIndex < (pdfDoc?.numPages || 0); pageIndex += 1) {
    const page = await pdfDoc.getPage(pageIndex + 1);
    const viewport = page.getViewport({ scale: 1 });
    const annotations = await page.getAnnotations();

    annotations.forEach((annotation: any) => {
      if (!annotation?.fieldName || annotation.hidden || annotation.noHTML || annotation.pushButton) {
        return;
      }

      const rect = Array.isArray(annotation.rect) ? annotation.rect : null;
      if (!rect || rect.length < 4) return;

      // PDF.js turns the field's PDF rectangle into the page as shown: rotation and an offset
      // CropBox included. Flipping y alone put fields on a /Rotate 90 page as sideways strips
      // over the labels (review F-3).
      const { left, top, width, height } = viewportRectFromPdfRect(viewport, rect);
      const y = Math.max(0, top);

      let kind: PdfFormFieldKind | null = null;
      if (annotation.fieldType === 'Tx') {
        kind = annotation.multiLine ? 'textarea' : 'text';
      } else if (annotation.fieldType === 'Btn' && annotation.checkBox) {
        kind = 'checkbox';
      } else if (annotation.fieldType === 'Btn' && annotation.radioButton) {
        kind = 'radio';
      } else if (annotation.fieldType === 'Ch') {
        kind = annotation.multiSelect ? 'multiselect' : 'select';
      }

      if (!kind) return;

      const options = Array.isArray(annotation.options)
        ? annotation.options
            .map((option: any) => {
              const value = typeof option?.exportValue === 'string' ? option.exportValue : '';
              const label = typeof option?.displayValue === 'string' && option.displayValue
                ? option.displayValue
                : value;
              return value ? { label, value } : null;
            })
            .filter((option: PdfFormFieldOption | null): option is PdfFormFieldOption => Boolean(option))
        : undefined;

      const field: PdfFormFieldDefinition = {
        id: String(annotation.id || `${annotation.fieldName}-${pageIndex}-${fields.length}`),
        fieldName: annotation.fieldName,
        label: annotation.alternativeText || prettifyFieldName(annotation.fieldName),
        kind,
        pageIndex,
        x: Math.max(0, left),
        y,
        width,
        height,
        readOnly: Boolean(annotation.readOnly),
        required: Boolean(annotation.required),
        value: normalizePdfFieldValue(annotation),
        options,
        // PDF.js puts a radio widget's own value in buttonValue; exportValue is the checkbox's.
        radioValue: typeof annotation.buttonValue === 'string' ? annotation.buttonValue : undefined,
        // PDF.js gives 0 for a field without a limit.
        maxLength: annotation.maxLen || undefined,
      };
      fields.push(field);
      if (kind === 'checkbox' && typeof annotation.exportValue === 'string') {
        const boxes = checkBoxes.get(field.fieldName) ?? [];
        checkBoxes.set(field.fieldName, [...boxes, { field, exportValue: annotation.exportValue }]);
      }
    });
  }

  for (const boxes of checkBoxes.values()) {
    if (new Set(boxes.map((box) => box.exportValue)).size < 2) continue;
    for (const { field, exportValue } of boxes) {
      field.radioValue = exportValue;
      field.value = field.value ? exportValue : '';
    }
  }

  return fields;
};
