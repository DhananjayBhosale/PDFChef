/**
 * Opening a Word, Excel or PowerPoint file to read it (reviews, Nov–Dec 2026: "add excel and ms
 * word opening files", "word document, ppt and excel reader too in same app"). The file is turned
 * into a PDF in memory, on this device, and Read PDF shows that; its Download keeps it as a PDF.
 */

export const OFFICE_READ_ACCEPT = [
  '.docx', '.xlsx', '.xlsm', '.xls', '.csv', '.pptx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
].join(',');

export type OfficeKind = 'word' | 'excel' | 'powerpoint';

const TYPES: Record<string, OfficeKind> = {
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'word',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'excel',
  'application/vnd.ms-excel': 'excel',
  'application/vnd.ms-excel.sheet.macroenabled.12': 'excel',
  'text/csv': 'excel',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'powerpoint',
};

export const officeKindOf = (file: { name: string; type?: string }): OfficeKind | null => {
  const name = file.name.toLowerCase();
  if (name.endsWith('.docx')) return 'word';
  if (/\.(xlsx|xlsm|xls|csv)$/.test(name)) return 'excel';
  if (name.endsWith('.pptx')) return 'powerpoint';
  return TYPES[(file.type ?? '').toLowerCase()] ?? null;
};

/** The PDF file name for an Office file: "Budget.xlsx" becomes "Budget.pdf". */
export const pdfNameFor = (name: string) => `${name.replace(/\.(docx|xlsx|xlsm|xls|csv|pptx)$/i, '') || 'document'}.pdf`;

export const officeFileToPdf = async (
  file: File,
  onProgress?: (current: number, total: number) => void,
): Promise<File> => {
  const kind = officeKindOf(file);
  let bytes: Uint8Array;
  if (kind === 'excel') {
    const [{ readSpreadsheet }, { workbookToPdf }] = await Promise.all([import('./spreadsheet.ts'), import('./spreadsheetPdf.ts')]);
    bytes = await workbookToPdf(await readSpreadsheet(file, file.name), onProgress);
  } else if (kind === 'word') {
    bytes = await (await import('./officeDocument.ts')).convertDocxToPdf(file, onProgress);
  } else if (kind === 'powerpoint') {
    // A file chosen by type alone may have lost its extension, which the converter checks.
    const named = file.name.toLowerCase().endsWith('.pptx') ? file : new File([file], `${file.name}.pptx`, { type: file.type });
    bytes = await (await import('./officeDocument.ts')).convertPptxToPdf(named, 'keep', onProgress);
  } else {
    throw new Error('Not an Office file');
  }
  return new File([bytes], pdfNameFor(file.name), { type: 'application/pdf' });
};
