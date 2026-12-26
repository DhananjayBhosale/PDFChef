// CNV-01: the Android WebView has no navigator.share, so Read PDF had no Share button there.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as core from '../../services/i18n/core.ts';
import english from '../../services/i18n/en-US.ts';
import { openScreen } from './screenHarness.ts';

const runtime = readFileSync(new URL('../../hooks/useWorkspaceRuntime.tsx', import.meta.url), 'utf8');
const file = new File(['%PDF-1.7'], 'a.pdf', { type: 'application/pdf' });

/** Read PDF with a file open, on a platform that shares through `shareFresh`. */
const reader = async (shareFresh: (result: object) => Promise<void>) => {
  // The same objects on every draw, as the app's hooks give them.
  const opened = { openedPdf: { id: '1', name: 'a.pdf', file } };
  const platform = { shareFresh, capabilities: {} };
  const screen = openScreen('components/Tools/ViewPDF.tsx', 'ViewPDF', {
    core,
    'react-router-dom': { useLocation: () => ({ pathname: '/view' }), useNavigate: () => () => undefined },
    useOpenedPdf: { useOpenedPdf: () => opened },
    useWorkspaceRuntime: { useWorkspacePlatform: () => platform },
    useMonetization: { useMonetization: () => ({}) },
    useZoom: { useZoom: () => ({ zoom: 1 }), MAX_ZOOM: 4 },
    usePanZoom: { usePanZoom: () => ({}) },
    useLongName: { useLongName: () => [() => undefined, false] },
    readerToolPaths: { READER_TOOL_PATHS: [] },
    toolCatalog: { tools: [] },
    useHideOnScroll: { useHideOnScroll: () => ({}) },
    useMediaQuery: { useWide: () => true, useHeaderLinks: () => false },
    pdfLazy: { loadDisposablePDFDocument: () => new Promise(() => undefined) },
  });
  screen.open();
  await screen.settle(2);
  const share = () => screen.all('button').find((button) => button.props['aria-label'] === english['view-pdf.share.pdf.ec74b2']);
  return { screen, share };
};

test('Read PDF shares the open file through the platform, also where there is no Web Share', async () => {
  const shared: object[] = [];
  const { screen, share } = await reader(async (result) => { shared.push(result); });
  assert.ok(share(), 'Share is offered');
  share()!.props.onClick();
  await screen.settle();
  assert.deepEqual(shared, [{ blob: file, name: 'a.pdf', mimeType: 'application/pdf' }]);
});

test('closing the share sheet is not an error, and a failed share is said', async () => {
  for (const [name, said] of [['AbortError', false], ['Error', true]] as const) {
    const { screen, share } = await reader(async () => { throw Object.assign(new Error('no'), { name }); });
    share()!.props.onClick();
    await screen.settle();
    // The page is still opening here, so the reader's card says it.
    assert.equal(screen.all('ErrorText').some((node) => node.props.text === english['view-pdf.this.pdf.could.not.be.shared.save.52d5e3']), said, name);
  }
});

// Tied to the running browser: without it a browser that cannot share shows a dead Share button.
test('a browser that cannot share files shows no Share button in Read PDF', () => {
  assert.match(runtime.slice(runtime.indexOf('export const browserPlatform')), /shareFresh: canWebShare\(\)/);
});
