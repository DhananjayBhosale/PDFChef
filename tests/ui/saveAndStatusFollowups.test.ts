import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { openScreen } from './screenHarness.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const between = (source: string, start: string, end: string) => {
  const from = source.indexOf(start);
  assert.ok(from > -1, `missing ${start}`);
  const to = source.indexOf(end, from + start.length);
  assert.ok(to > from, `missing ${end} after ${start}`);
  return source.slice(from, to);
};

test('Edit PDF cannot save, or spend a free job, before anything has changed', () => {
  const source = read('components/Tools/EditPDF.tsx');
  const saves = source.match(/onClick=\{saveFromButton\}[^>]*>/g) ?? [];
  assert.ok(saves.length >= 2);
  for (const button of saves) assert.match(button, /disabled=\{status\.isProcessing \|\| !hasUnsavedEdits\}/);
});

test('Reorder Pages cannot save the original order', () => {
  const source = read('components/Tools/ReorderPDF.tsx');
  assert.match(source, /runDisabled=\{loadingPreviews \|\| items\.length === 0 \|\| !hasOrderChanges \|\| status\.isProcessing\}/);
});

test('Rotate Pages names how the selected pages now face, not the last tap', async () => {
  const screen = openScreen('components/Tools/RotatePDF.tsx', 'RotatePDF', {
    core: { t: (key: string) => key, formatPercent: String },
    values: { pagesPhrase: () => ({ text: '2', ltr: true }), turnOutcome: () => null },
    androidParity: { sanitizePageRotationDegrees: (angle: number) => ((angle + 540) % 360) - 180 },
    useToolScreen: { useToolScreen: () => 'screen' },
    pdfLazy: { getPdfPagePreviews: async () => ['one', 'two'] },
    pdfShared: { isPdfFile: () => true, revokeObjectUrls: () => undefined },
    useSharpPreviews: { PREVIEW_SCALES: [1], useSharpPreviews: () => undefined },
    PagePeek: { usePagePreview: () => ({ peek: () => null }) },
  });
  screen.open();
  screen.one('FileUpload').onFilesSelected([new File(['x'], 'two.pdf', { type: 'application/pdf' })]);
  await screen.settle();
  const turnRight = async () => { screen.one('Sentence').slots.right.inline.props.onClick(); await screen.settle(1); };
  const spoken = () => screen.text(screen.all('p').find((line) => line.props.role === 'status'));
  await turnRight();
  assert.equal(spoken(), 'rotate.turned.right');
  // Two right turns are upside down: no quarter turn to name.
  await turnRight();
  assert.equal(spoken(), 'rotate-pdf.of.selected.2d057c');
  await turnRight();
  assert.equal(spoken(), 'rotate.turned.left');
});

// The mounted screens do not hear window events, so the wiring is read here.
test('Settings does not show an old "Storage used" after files are cleared', () => {
  const hook = between(read('hooks/useWorkspaceRuntime.tsx'), 'export const useStorageInformation', 'export const useApplicationMetadata');
  assert.match(hook, /addEventListener\(RECORDS_CHANGED_EVENT, read\)/);
  const clear = between(read('components/Pages/SettingsPage.tsx'), 'await platform.records.clearRecords();', 'setNotice(');
  assert.match(clear, /announceRecordsChanged\(\)/);
});
