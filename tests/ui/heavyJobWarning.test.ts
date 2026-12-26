import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shouldWarnForBytes } from '../../services/workspace.ts';

// A big file asks before a heavy job, through one shared sheet.
// Fix round 2 (output/web/ui-redesign/audit/prompts/final-fix-2.md): the contracts behind each item.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

test('item 7: the heavy-job threshold is the setting, in bytes', () => {
  // No window: the defaults (on, 80 MB).
  assert.equal(shouldWarnForBytes(79 * 1024 * 1024), false);
  assert.equal(shouldWarnForBytes(80 * 1024 * 1024), true);
});

test('item 7: every tool that can take long on a big file warns through the shared sheet', () => {
  const screen = read('components/Tool/ToolScreen.tsx');
  assert.match(screen, /heavyJob\?: \{ bytes: number; files\?: number; title\?: string \}/);
  assert.match(screen, /!shouldWarnForBytes\(job\.bytes\)/);
  for (const tool of ['UnlockPDF', 'SecurityPDF', 'MetadataPDF', 'FlattenPDF', 'SplitPDF', 'RepairPDF', 'RotatePDF', 'PageNumbersPDF',
    'ExtractPages', 'DeletePages', 'ReorderPDF', 'WatermarkPDF', 'CompressPDF', 'MergePDF', 'BatchPDF', 'ComparePDF', 'PdfAdvancedTools']) {
    assert.match(read(`components/Tools/${tool}.tsx`), /heavyJob=\{/, tool);
  }
  for (const tool of ['WordToPDF', 'PowerPointToPDF', 'PDFToWord']) {
    assert.match(read(`components/Tools/${tool}.tsx`), /heavyTitle=\{t\(/, tool);
  }
  for (const tool of ['OCRPDF', 'MakeFillable']) {
    assert.match(read(`components/Tools/${tool}.tsx`), /await heavy\.confirm\(/, tool);
  }
  // No tool asks with the browser's own English confirm any more, and Cancel keeps the file.
  for (const tool of ['BatchPDF', 'WordToPDF', 'PowerPointToPDF', 'PDFToWord', 'OCRPDF']) {
    assert.doesNotMatch(read(`components/Tools/${tool}.tsx`), /window\.confirm\(/, tool);
  }
  // PDF to Image counts its working memory against the same setting (fable C7).
  assert.match(read('components/Tools/PDFToImage.tsx'), /requiresLargeJobConfirmation = shouldWarnForBytes\(estimatedWorkingMemoryBytes\)/);
});
