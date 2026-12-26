import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import english from '../../services/i18n/en-US.ts';
import { editorOpenProblem } from '../../services/i18n/errors.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

const editor = read('components/Tools/EditPDF.tsx');
const blockLayer = read('components/Tools/PdfTextBlockLayer.tsx');
const paragraphInspector = read('components/Tools/PdfParagraphInspector.tsx');
const shell = read('components/Layout/AppShell.tsx');

// No browser check turns pages quickly enough to see two draws overlap.
test('turning pages quickly does not draw the old page over the new one', () => {
  assert.match(editor, /renderTask\?\.cancel\(\)/);
});

// Found on a phone: new words were drawn over the old ones. Several edits with one refused is in no check.
test('a paragraph that cannot be rewritten stays unsaved instead of being printed twice', () => {
  assert.match(editor, /keepUnsaved\(stillRefused,/);
});

// The search itself is tested in findRefusingItems.test.ts; only the call from the editor is read here.
test('one refused paragraph does not cost every other paragraph its own typeface', () => {
  assert.match(editor, /const refused = await findRefusingItems<[^>]*>\(savablePlans, savesAlone\(new Set\(\)\)\)/);
});

// On a dense form a label's paragraph box covers its input; no browser check places a field under one.
test('a form field or shape under a paragraph can still be tapped', () => {
  assert.match(blockLayer, /const PARAGRAPH_ACTIVE_LAYER = 150/);
  assert.match(editor, /\/\/ Above the transparent paragraph overlay[\s\S]*zIndex: 400/);
});

test('the editing overlay leaves scrolling, pinch zoom and native selection to the platform', () => {
  assert.match(blockLayer, /touchAction: 'pan-x pan-y'/);
  assert.match(blockLayer, /WebkitUserSelect: 'text'/);
  assert.match(blockLayer, /const TOUCH_TARGET = 44/);
  // A pointer gets a hint that the text is editable; touch gets the same answer by tapping.
  assert.match(blockLayer, /className="chef-pdf-paragraph"/);
  assert.match(read('index.css'), /@media \(hover: hover\) and \(pointer: fine\)[\s\S]*chef-pdf-paragraph:hover/);
  // Tap targets grow towards the neighbours but never past halfway between two paragraphs.
  assert.match(blockLayer, /Math\.min\(wanted, gapAbove \/ 2, gapBelow \/ 2\)/);
  assert.match(blockLayer, /paddingTop: unit\(hitPadding \* displayScale\)/);
  assert.match(blockLayer, /data-testid="pdf-block-outline" className="pointer-events-none absolute"/);
  assert.match(blockLayer, /height: keepsOriginalRows \? unit\(\(block\.height \+ hitPadding \* 2\) \* displayScale\)/);
  // Page zoom makes the text legible but leaves the computed font size alone, and the computed
  // size is what iOS reads before zooming a focused editable itself. The overlay lays out in
  // larger units and scales back so its computed size clears that threshold.
  assert.match(blockLayer, /const MINIMUM_COMPUTED_FONT_PX = 16/);
  assert.match(blockLayer, /const iosZoomGuard = fontSizePx > 0[\s\S]*?MINIMUM_COMPUTED_FONT_PX \/ fontSizePx\)/);
  assert.match(blockLayer, /transform: iosZoomGuard > 1 \? `scale\(\$\{1 \/ iosZoomGuard\}\)` : undefined/);
  assert.match(editor, /const MINIMUM_EDITING_FONT_PX = 16/);
  assert.match(editor, /import \{ MAX_ZOOM, useZoom \} from '\.\.\/\.\.\/hooks\/useZoom';/);
  assert.match(read('hooks/useZoom.ts'), /export const MAX_ZOOM = 4;/);
  // Found on a phone: zooming 12 pt text to 16 px (250%) cut every line in half. The tap fits the
  // paragraph's width, keeps text at least 10 px, stays under the 16 px zoom, and is undone on Done.
  // On a phone the paragraph is typed into the dock field, so the page only fits its width: the
  // 10 px floor cut a fifth off every line of A4 body text (OnePlus 15).
  assert.match(editor, /const autoZoomTo = useCallback\(\(element: HTMLElement, fitOnly = dockEditing\) =>/);
  assert.match(editor, /const target = Math\.min\(MAX_ZOOM, ceiling, fitOnly \? fitsWidth : Math\.max\(fitsWidth, legible\)\)/);
  assert.match(editor, /const dockEditing = isImmersiveEditor && coarsePointer && !APPLE_TOUCH;/);
  assert.match(editor, /const LEGIBLE_EDITING_FONT_PX = 10;/);
  assert.match(editor, /autoZoomRef\.current = null;\n    setExactZoom\(from\);/);
  assert.match(blockLayer, /window\.visualViewport/);
  assert.match(editor, /useKeyboardSafeFocus\(\s*pdfZoomViewportRef\.current,\s*activeBlockId,\s*zoom,\s*immersiveBottomBarRef\.current,\s*immersiveHeaderRef\.current,\s*selectedTextId,\s*dockEditing,\s*\)/);
});

// The paragraph case is checked in verify-edit-pdf-mobile.mjs; a form field and a new text box are not.
test('a focused form field or new text box does not stay hidden behind the bars', () => {
  assert.match(blockLayer, /const element = selector \? scrollContainer\.querySelector<HTMLElement>\(selector\) : focusedField;/);
  assert.match(blockLayer, /: selectedTextId \? `\[data-element-id="\$\{CSS\.escape\(selectedTextId\)\}"\]` : null;/);
});

// EDT-09: the sum is tested in pdfEditingFocus.test.ts; only the call is read here.
test('focus zoom does not push the start of every line off the screen', () => {
  assert.match(blockLayer, /scrollContainer\.scrollLeft \+= pdfParagraphStartScroll\(/);
});

// One paragraph the file cannot express must not be written, or forgotten, with the others.
test('a paragraph that cannot be saved is not written and stays marked as unsaved', () => {
  assert.match(editor, /const savablePlans = plans\.filter\(\(entry\) => entry\.plan\.mode !== 'blocked'\)/);
  assert.match(editor, /!skipped\.has\(blockId\)/);
});

test("the keyboard drives the editor history, not a paragraph's own undo", () => {
  // A focused paragraph would otherwise swallow the shortcut, so the listener runs in capture.
  assert.match(editor, /document\.addEventListener\('keydown', handleHistoryShortcut, true\)/);
  assert.match(editor, /const redoing = key === 'y' \|\| \(key === 'z' && event\.shiftKey\)/);
  assert.match(editor, /historyKeysRef\.current\.redo\(\)/);
  assert.match(editor, /historyKeysRef\.current\.undo\(\)/);
  // Our own text fields keep the undo their users expect.
  assert.match(editor, /target instanceof HTMLInputElement \|\| target instanceof HTMLTextAreaElement/);
  // Save and find answer the shortcuts every editor uses for them.
  assert.match(editor, /if \(key === 's'\) \{\s*event\.preventDefault\(\);\s*void saveRef\.current\(\)/);
  assert.match(editor, /if \(key === 'f'\) \{\s*event\.preventDefault\(\);\s*setFindOpen\(true\)/);
});

test('immersive content reserves the measured bottom bar height', () => {
  assert.match(editor, /const immersiveBottomBarRef = useRef<HTMLDivElement>\(null\)/);
  assert.match(editor, /const observer = new ResizeObserver\(updateHeight\)/);
  assert.match(editor, /ref=\{immersiveBottomBarRef\}/);
  assert.match(editor, /paddingBottom: `calc\(\$\{immersiveBottomBarHeight\}px \+ var\(--chef-keyboard-inset, 0px\)\)`/);
  assert.doesNotMatch(editor, /pb-\[calc\(6rem\+env\(safe-area-inset-bottom/);
});

// iOS keyboard: Chromium cannot reproduce it. Save once went under the clock.
test('the iPhone keyboard does not push Save under the clock', () => {
  assert.match(shell, /rootStyle\.setProperty\('--chef-viewport-offset-top', `\$\{nextOffsetTop\}px`\)/);
  assert.match(editor, /style=\{\{ top: 'var\(--chef-viewport-offset-top, 0px\)' \}\}/);
});

test("a form's own fields do not make the phone zoom the page away from Save", () => {
  // A W-4's boxes are small, so their text is small, and iOS reads that computed size before
  // deciding to magnify the page around a focused input — which carried Save off the screen.
  assert.match(editor, /const iosZoomGuard = Math\.max\(1, MINIMUM_EDITING_FONT_PX \/ rawFontSize\)/);
  assert.match(editor, /transform: iosZoomGuard > 1 \? `scale\(\$\{1 \/ iosZoomGuard\}\)` : undefined/);
  // Every length inside the field moves to the same units, or the box stops matching the page.
  assert.match(editor, /width: unit\(field\.width\)/);
  assert.match(editor, /height: unit\(field\.height\)/);
  assert.match(editor, /'--chef-field-hit-w': `\$\{Math\.round\(unit\(hitArea\.width\)\)\}px`/);
});

// The file reads back correctly and still shows an empty box in Preview and print; no check catches it.
test('a letter missing from the PDF\'s font is not saved as an empty box', () => {
  assert.match(editor, /canDraw: \(text, fontKey\) =>/);
  assert.match(editor, /checkGlyphCoverage\(face, text\)/);
});

// A second tap, or typing while it saves, is a race no browser check times.
test('saving cannot run twice or take edits made after Save was pressed', () => {
  const save = editor.slice(editor.indexOf('const handleSave'), editor.indexOf('const activeBlock ='));
  assert.match(save, /if \(!file \|\| saveInProgress\.current\) return/);
  const firstAwait = save.indexOf('await ');
  assert.ok(firstAwait > 0);
  assert.doesNotMatch(save.slice(firstAwait), /elementsRef\.current|blockEditsRef\.current/);
});

test('document form controls retain paper colours when the app uses dark appearance', () => {
  const controls = editor.slice(editor.indexOf('const PDFFormFieldControl'), editor.indexOf('// Re-implementing'));
  assert.match(controls, /colorScheme: 'light'/);
  assert.match(controls, /backgroundColor: 'rgba\(255, 255, 255, 0\.92\)'/);
  assert.match(controls, /color: '#111827'/);
  assert.doesNotMatch(controls, /bg-white\/92|text-paper-900/);
});

test('typing on a phone leaves the screen to the page', () => {
  const css = read('index.css');
  const zoomControls = read('components/UI/ZoomControls.tsx');
  // Page and zoom share one row, the percentage doubles as reset, and + reaches the editor's maximum.
  // While the keyboard is up the row goes, so the page keeps the height; pinching still zooms.
  assert.match(editor, /<div className="chef-hide-while-typing mb-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-3">\s*\{pageCount > 1 && \(/);
  assert.match(editor, /<ZoomControls zoom=\{zoom\} onZoomIn=\{zoomIn\} onZoomOut=\{zoomOut\} onReset=\{resetZoom\} max=\{MAX_ZOOM\} compact /);
  assert.equal((editor.match(/max=\{MAX_ZOOM\}/g) ?? []).length, 2);
  assert.match(zoomControls, /\{percent\}<\/Rolling><span className="sr-only">/);
  // The add row and the home-indicator inset give way to the keyboard.
  assert.match(css, /:root\[data-chef-keyboard\] \.chef-hide-while-typing \{\s*display: none;/);
  assert.match(css, /:root\[data-chef-keyboard\] \.chef-safe-bottom\.chef-keyboard-flush \{\s*padding-bottom: var\(--chef-safe-bottom-base, 0px\);/);
  assert.match(editor, /role="toolbar" aria-label=\{t\("edit-pdf\.add\.content\.006e1f"\)\} className="chef-hide-while-typing /);
  assert.match(editor, /chef-safe-bottom chef-keyboard-flush/);
  // iOS pans the page to the caret, so the content moves down with the header.
  assert.match(editor, /paddingTop: `calc\(\$\{immersiveHeaderHeight\}px \+ var\(--chef-viewport-offset-top, 0px\)\)`/);
  // The paragraph says what saving does in one line; the long account waits behind a button.
  assert.match(paragraphInspector, /data-testid="pdf-paragraph-status"\s*role="status"/);
  assert.match(paragraphInspector, /hidden=\{!detailsOpen \|\| !pending\}/);
  // Found on a phone: the dock took a quarter of the screen above the keyboard. Nothing is said
  // before a change, a caution is always shown, the ordinary outcome waits while typing, and the
  // dock lies flat on the bar with no card around it.
  assert.match(paragraphInspector, /const status = !plan \|\| plan\.mode === 'unchanged'\s*\? ''/);
  assert.match(paragraphInspector, /const statusVisibility = !status \? 'sr-only' : caution \? 'flex' : 'chef-sr-while-typing flex';/);
  assert.match(css, /:root\[data-chef-keyboard\] \.chef-paragraph-dock \{\s*margin-bottom: 0;\s*padding-bottom: 0;\s*border-bottom-width: 0;/);
  assert.match(css, /:root\[data-chef-keyboard\] \.chef-safe-bottom\.chef-keyboard-flush\.chef-paragraph-bar \{\s*padding-top: 0;\s*padding-bottom: 0;/);
  assert.match(editor, /\$\{activeBlock \? ' chef-paragraph-bar' : ''\}/);
  assert.doesNotMatch(blockLayer, /pdf-block-overflow|createPortal/);
  // Formatting buttons keep the caret, so the keyboard does not drop on every tap: typeface,
  // colour swatches, B, I, −, +, details and the two paragraph boundary controls.
  assert.equal((paragraphInspector.match(/onPointerDown=\{keepCaret\}/g) ?? []).length, 9);
  assert.match(paragraphInspector, /chef-hide-while-typing[^>]*>\s*\{typefaceGroup\}[^<]*<span[^>]*\/>\s*\{grouping\}/);
  // Found on a phone: with the keyboard closed, a swatch tap opened it again and hid the swatches.
  assert.match(paragraphInspector, /event\.pointerType === 'mouse' \|\| document\.documentElement\.hasAttribute\('data-chef-keyboard'\)/);
  // Found on a phone: after a save the exported-file strip covered Find's own row.
  assert.match(editor, /if \(findOpen \|\| activeBlockId \|\| selectedId\) dismissOutputBanner\(\);/);
  // Found on a phone: the result's strip covered the paragraph's dock after a save.
  assert.equal((editor.match(/onClick=\{saveFromButton\}/g) ?? []).length, 2);
  assert.doesNotMatch(editor, /onClick=\{handleSave\}/);
  // Back with the result sheet open after a save closed the editor as well as the sheet.
  assert.match(editor, /if \(document\.querySelector\('\[role="dialog"\]\[aria-modal="true"\]'\)\) return;/);
  // Restoring the caret after a restyle would take focus, and the keyboard, back.
  assert.match(blockLayer, /selection && document\.activeElement === element\) \{/);
  // Found on a phone: the native typeface and colour pickers took the keyboard away. They are
  // buttons now, and with the keyboard up only B, I, size and Done stay in the dock.
  assert.doesNotMatch(paragraphInspector, /<select/);
  assert.equal((paragraphInspector.match(/className="chef-hide-while-typing /g) ?? []).length, 2);
});

test('a locked file and a damaged file are told apart from other failures when Edit PDF opens them', () => {
  assert.equal(editorOpenProblem({ name: 'PasswordException', message: 'No password given' }), 'locked');
  assert.equal(editorOpenProblem(new Error('Input document to PDFDocument.load is encrypted')), 'locked');
  assert.equal(editorOpenProblem({ name: 'InvalidPDFException', message: 'bad' }), 'damaged');
  assert.equal(editorOpenProblem(new Error('Invalid PDF structure.')), 'damaged');
  assert.equal(editorOpenProblem(new Error('Canvas failed')), null);
  assert.equal(editorOpenProblem('nope'), null);
});

// Someone correcting a name on a form should not have to know how a PDF is built.
const editorSentences = Object.entries(english)
  .filter(([key]) => /^(?:edit-pdf|pdf-paragraph-inspector)\./.test(key))
  .flatMap(([, value]) => typeof value === 'string' ? [value] : Object.values(value));

test('what the editor says about a change is in a reader\'s words, not ours', () => {
  const ours = /text object|content stream|glyph|encoding|serializ|reflow|raster|operator|CID|subset/i;
  const shown = editorSentences.filter((sentence) => /^(?:Your change |This paragraph will be redrawn|Edited PDF ready)/.test(sentence));
  assert.ok(shown.length >= 3, `expected the reader-facing sentences, found ${shown.length}`);
  for (const sentence of shown) assert.doesNotMatch(sentence, ours);
});

test('a refused paragraph is one short sentence that says what to do instead', () => {
  const shown = editorSentences.filter((sentence) => /^This paragraph.*cannot be changed/.test(sentence));
  assert.ok(shown.length >= 2, `expected the refusals, found ${shown.length}`);
  for (const sentence of shown) {
    assert.match(sentence, /text box/);
    assert.ok(sentence.length < 110, `${sentence.length}: ${sentence}`);
  }
});
