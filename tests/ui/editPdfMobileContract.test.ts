import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import english from '../../services/i18n/en-US.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

const app = read('App.tsx');
const editor = read('components/Tools/EditPDF.tsx');
const nativeTextEditor = read('services/pdfNativeTextEditor.ts');
const blockLayer = read('components/Tools/PdfTextBlockLayer.tsx');
const paragraphInspector = read('components/Tools/PdfParagraphInspector.tsx');
const findReplace = read('components/Tools/PdfFindReplace.tsx');
const shell = read('components/Layout/AppShell.tsx');

// Copy contracts follow the catalog keys actually referenced by the UI. Geometry contracts
// continue to inspect the implementation itself. Missing keys are also checked globally.
const localizedCopy = (source: string): string[] => Object.entries(english)
  .filter(([key]) => source.includes(JSON.stringify(key)) || source.includes(`'${key}'`))
  .flatMap(([, value]) => typeof value === 'string' ? [value] : Object.values(value));
const copyText = (source: string) => localizedCopy(source).join('\n');


test('Edit PDF runs inside the data router required by the navigation blocker', () => {
  assert.match(app, /createBrowserRouter/);
  assert.match(app, /<RouterProvider router=\{router\}/);
  // The tool screen holds the one blocker (fix round 2, item 2); Edit PDF hands it its own question.
  assert.match(editor, /useLeaveGuarded\(hasUnsavedEdits, askToDiscard\)/);
  assert.match(read('components/Tool/ToolScreen.tsx'), /const blocker = useBlocker\(/);
});

test('compact browser and iOS viewports share the immersive editor', () => {
  assert.match(editor, /matchMedia\(MQ_LG\)/);
  assert.match(editor, /const isCompactViewportEditor = Boolean\(file\) && compactViewport/);
  assert.match(editor, /const isImmersiveEditor = isNativeAndroidEditor \|\| isCompactViewportEditor/);
  assert.doesNotMatch(editor, /!Capacitor\.isNativePlatform\(\) && compactViewport/);
});

test('dirty edits block routes and unload, while load and save establish clean baselines', () => {
  assert.match(editor, /const hasUnsavedEdits = Boolean\(file\) && currentSnapshot !== savedSnapshot/);
  // The tool screen owns the browser's leave prompt for every tool (research r3, desktop-03); Edit PDF
  // asks for it only while an edit is unsaved.
  assert.match(editor, /holdsWork=\{hasUnsavedEdits\}/);
  assert.match(read('components/Tool/ToolScreen.tsx'), /window\.addEventListener\('beforeunload', onBeforeUnload\)/);
  assert.match(editor, /setSavedSnapshot\(serializeEditorState\(\[\], \{\}\)\)/);
  // The page appears before its form fields are looked for, which on a long report is seconds.
  assert.match(editor, /void getPdfFormFields\(doc\)\.then\(/);
  assert.match(editor, /setSavedSnapshot\(serializeEditorState\(savingElements, savingFormValues, savedBlockEdits\)\)/);
  const screen = read('components/Tool/ToolScreen.tsx');
  assert.match(screen, /blocker\.proceed\(\)/);
  assert.match(screen, /blocker\.reset\(\)/);
  assert.match(screen, /const guard = activeLeaveGuard\(\)/);
  const save = editor.slice(editor.indexOf('const handleSave'), editor.indexOf('if (isImmersiveEditor)'));
  assert.match(save, /await deliverBlob\([\s\S]*setSavedSnapshot\(/);
  assert.match(save, /error\.name === 'AbortError'/);
});

test('selection-only pointer presses preserve Redo and history writes stay outside state updaters', () => {
  const pointerStarts = editor.slice(editor.indexOf('const handleStart'), editor.indexOf('const handleKeyDown'));
  assert.doesNotMatch(pointerStarts, /onBeginChange\(\)/);
  assert.match(editor, /if \(!gestureChanged\.current\) \{\s*onBeginChange\(\);\s*gestureChanged\.current = true;/);

  const commit = editor.slice(editor.indexOf('const commitElements'), editor.indexOf('const undo ='));
  assert.match(commit, /const next = updater\(elementsRef\.current\)/);
  assert.match(commit, /undoStack\.current = [\s\S]*replaceElements\(next\)/);
  assert.doesNotMatch(commit, /setElements\(\(current\) =>/);
});

test('added elements support movement and resizing from the keyboard', () => {
  assert.match(editor, /\['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'\]\.includes\(event\.key\)/);
  assert.match(editor, /const step = event\.shiftKey \? 0\.05 : 0\.01/);
  assert.match(editor, /if \(nextX === element\.x && nextY === element\.y\) return/);
  assert.match(editor, /if \(clampedWidth === width && clampedHeight === height\) return/);
  assert.equal((editor.match(/if \(!event\.repeat\) onBeginChange\(\)/g) ?? []).length, 2);
  assert.match(editor, /onKeyDown=\{handleResizeKeyDown\}/);
  assert.match(editor, /aria-label=\{t\("edit-pdf\.resize\.selected\.element\.with\.arrow\.keys\.2e1370"\)\}/);
  assert.match(copyText(editor), /Resize selected element with arrow keys/);
  assert.match(editor, /elementAnnouncement\(element\.type/);
  assert.match(english['editor.text.selectedAria'], /use arrow keys to move/);
});

test('selected text annotations edit directly on the page with one history snapshot per focus session', () => {
  assert.match(editor, /const inlineTextEditorRef = useRef<HTMLTextAreaElement>\(null\)/);
  assert.match(editor, /inlineTextEditor\.setSelectionRange\(0, inlineTextEditor\.value\.length\)/);
  assert.match(editor, /aria-label=\{t\("edit-pdf\.edit\.text\.on\.page\.4a02ed", \{ v0: element\.pageIndex \+ 1 \}\)\}/);
  assert.match(editor, /if \(!inlineTextChanged\.current\) \{\s*onBeginChange\(\);\s*inlineTextChanged\.current = true;/);
  assert.match(editor, /onUpdate\(element\.id, \{ content: event\.currentTarget\.value \}\)/);
  assert.match(editor, /onBlur=\{\(event\) => \{\s*inlineTextChanged\.current = false;\s*event\.currentTarget\.scrollLeft = 0;\s*event\.currentTarget\.scrollTop = 0;/);
  assert.match(editor, /onKeyDown=\{\(event\) => \{\s*event\.stopPropagation\(\);/);
  assert.match(editor, /lineHeight: 1\.2/);
  assert.match(editor, /resize-none overflow-auto/);
  assert.match(editor, /layoutTextBox\(element, width \* pageSize\.width, height \* pageSize\.height\)/);
  assert.match(editor, /<svg data-testid="text-box-preview"/);
  assert.match(editor, /y=\{line\.baseline\} textLength=\{line\.width\}/);
});

test('the desktop inspector text field groups typing into one undo snapshot', () => {
  assert.match(editor, /const inspectorTextChanged = useRef\(false\)/);
  assert.match(editor, /if \(!inspectorTextChanged\.current\) \{\s*rememberSnapshot\(\);\s*inspectorTextChanged\.current = true;/);
  // A phone types into the text box itself; the panel's second copy of the text was dropped there.
  assert.equal(
    (editor.match(/onChange=\{\(event\) => updateInspectorText\(selectedElement\.id, event\.currentTarget\.value\)\}/g) ?? []).length,
    1,
  );
  assert.equal((editor.match(/onBlur=\{finishInspectorTextChange\}/g) ?? []).length, 1);
  assert.doesNotMatch(editor, /Text<input[^>]*onChange=\{\(event\) => commitElementUpdate/);
});

test('paragraphs, not single words, are the editable unit on the page', () => {
  assert.match(editor, /getPageTextBlocks/);
  assert.match(editor, /<PdfTextBlockLayer/);
  assert.match(blockLayer, /contentEditable=\{enabled \? 'plaintext-only' : false\}/);
  assert.match(blockLayer, /data-testid="pdf-text-block"/);
  assert.match(blockLayer, /aria-label=\{t\("pdf-text-block-layer\.paragraph\.on\.page\.b6bd50", \{ v0: block\.pageIndex \+ 1/);
  assert.match(blockLayer, /role="textbox"/);
  assert.match(blockLayer, /aria-multiline="true"/);
  // The word-at-a-time targets and their replacement drafts are gone entirely.
  assert.doesNotMatch(editor, /existing-pdf-text-target/);
  assert.doesNotMatch(editor, /replacementSource/);
});

test('the browser keeps ownership of an editable paragraph while it is being typed into', () => {
  // React re-rendering these children replaces the text node the selection points at, which sends
  // the caret back to the start of the paragraph on every keystroke.
  assert.match(blockLayer, /const writeBlockContent = \(/);
  assert.match(blockLayer, /element\.replaceChildren\(fragment\)/);
  assert.match(blockLayer, /const externalChange = !written\.current \|\| committedText\.current !== text/);
  assert.match(blockLayer, /if \(!styleRepairNeeded\.current && !hasDamagedStyleSpans\(element\)\) return/);
  assert.match(blockLayer, /if \(composing \|\| text\.split/);
  assert.match(blockLayer, /selection\.setBaseAndExtent/);
  const editable = blockLayer.slice(blockLayer.indexOf('data-testid="pdf-text-block"'));
  assert.doesNotMatch(editable.slice(0, editable.indexOf('</div>')), /\{lines\.map\(/);
  // Typing must retain original run spacing and leave the native selection intact.
  assert.doesNotMatch(blockLayer, /span\.style\.(?:wordSpacing|letterSpacing) = ''/);
});

test('each run keeps the face the PDF drew it in, in the overlay and on export', () => {
  assert.match(blockLayer, /span\.dataset\.font = run\.fontKey/);
  assert.match(blockLayer, /const fontsByKey = new Map<string, ResolvedFont>\(\)/);
  assert.match(blockLayer, /export const readStyledSegments/);
  // The edited paragraph is reported back as styled segments so a redraw can reproduce them.
  assert.match(blockLayer, /readStyledSegments\(element, block\.fontKey, keepsNonBreakingSpace, block\.fontSize\)/);
  // Browsers swap in a non-breaking space while typing; a document that never used one gets a
  // plain space back, so an untouched paragraph does not read as edited.
  assert.match(blockLayer, /const keepsNonBreakingSpace = block\.text\.includes/);
  assert.doesNotMatch(editor, /wrapStyledText\(/, 'existing text may only break at explicit newlines');
  assert.match(editor, /lineOrigins: reflow\.lineOrigins/);
  assert.match(read('services/pdfDocument.ts'), /lineOrigins: edit\.lineOrigins/);
  assert.match(editor, /const toFace = \(fontKey: string, text(?: = edit\.text|: string)\): ParagraphFace/);
});

test('leaving a page mid-render stops the draw instead of letting it finish', () => {
  assert.match(editor, /renderTask = page\.render\(\{ canvasContext: ctx, viewport \}\)/);
  assert.match(editor, /renderTask\?\.cancel\(\)/);
  assert.match(editor, /RenderingCancelledException/);
  assert.equal((editor.match(/if \(cancelled\) return/g) ?? []).length, 3);
});

test('a rewrite that the document cannot express falls back to a clean redraw first', () => {
  // A rewrite in place uses the document's own font, so only new characters can be a problem
  // there; a redraw is checked run by run, against the face that will actually draw each one.
  assert.match(editor, /const unencodable = devanagari \? \[\] : plan\.mode === 'reflow'/);
  assert.match(editor, /unencodableCharacters\(segment\.text, FALLBACK_RESOLVED_FONT\)/);
  assert.match(editor, /unencodableCharacters\(introduced, font \?\? FALLBACK_RESOLVED_FONT, descriptor\)/);
  // The redraw is aimed at the paragraphs that actually refused, not at every edited one.
  assert.match(editor, /buildParagraphSaveEdits\(\{ forceReflow: stubborn, plans: \[\.\.\.redrawable\], links \}\)/);
  // Found on a phone: after a replace-all, the redraw could not remove the old words and drew the
  // new ones over them, so a search still found every old word. Those paragraphs now stay unsaved.
  assert.doesNotMatch(editor, /deleteOriginalRuns/);
  assert.match(editor, /keepUnsaved\(stillRefused,/);
});

test('one paragraph the engine will not rewrite does not redraw the others', () => {
  // The save offers every rewrite at once, so a single refusal used to fail the whole call and
  // cost every other paragraph its own typeface. The refusing ones are found by halving the set
  // (tests/services/findRefusingItems.test.ts), and only those are redrawn.
  assert.match(editor, /const refused = await findRefusingItems<[^>]*>\(savablePlans, savesAlone\(new Set\(\)\)\)/);
  assert.match(editor, /const stubborn = new Set\(refused\.filter\(\(entry\) => entry\.plan\.mode === 'direct'\)/);
  // Only what will actually be redrawn has to be drawable by a standard face.
  assert.match(editor, /const willRedraw = savablePlans\.filter\([\s\S]*?stubborn\.has\(entry\.edit\.blockId\)/);
});

test("a redraw follows the page into a form it draws part of itself through", () => {
  // A stamp, a watermark or an imposed page carries its text inside a form XObject, which is not
  // reachable from the page. Walking only the top level left that wording in the file after the
  // paragraph above it had been repainted, where a search would still find it.
  assert.match(nativeTextEditor, /const PDF_PAGE_OBJECT_FORM = 5/);
  assert.match(nativeTextEditor, /engine\.FPDFFormObj_CountObjects\(object\)/);
  assert.match(nativeTextEditor, /engine\.FPDFFormObj_RemoveObject\(owner, object\)/);
  // Bounds inside a form are stated in the form's own coordinates, so they are carried across.
  assert.match(nativeTextEditor, /const bounds = mapRect\(toPage, \[/);
  assert.match(nativeTextEditor, /composeMatrix\(toPage, own\)/);
});

test('what the reader placed on the page stays above the paragraph overlay', () => {
  // A form field or an added shape is the more specific thing to reach for. On a dense form —
  // an IRS 1040 carries nearly two hundred fields — a label's paragraph box covers its input.
  assert.match(blockLayer, /const PARAGRAPH_ACTIVE_LAYER = 150/);
  // Only a paragraph that actually grew steps aside; a replace-all keeps its shape and its place.
  assert.match(blockLayer, /const hasOutgrownItsBox = isDirty && \(text\.split\('\\n'\)\.length > block\.lines\.length/);
  assert.match(blockLayer, /PARAGRAPH_LAYER_BASE \+ Math\.round\(\(index \/ last\) \* PARAGRAPH_LAYER_SPAN\)/);
  assert.match(editor, /\/\/ Above the transparent paragraph overlay[\s\S]*zIndex: 400/);
  assert.match(editor, /absolute z-\[300\]/);
  assert.match(editor, /isSelected \? 'z-\[320\]/);
});

test('an untouched paragraph shows the canvas through it and only paints out once edited', () => {
  assert.match(blockLayer, /color: isDirty && !showPreview \? inkColor : 'transparent'/);
  assert.match(blockLayer, /caretColor: inkColor/);
  assert.match(blockLayer, /whiteSpace: 'pre'/);
  assert.match(blockLayer, /overflowWrap: 'normal'/);
  assert.match(blockLayer, /wordBreak: 'normal'/);
  assert.match(blockLayer, /data-testid="pdf-block-patch"/);
  assert.match(editor, /getPageTextBackgroundPatch/);
  assert.match(editor, /samplePageBlockColors/);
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

// EDT-16: with the keyboard up (the Android window shrinks), the paragraph being edited slid
// under the fixed header, and a new text box stayed behind the Text inspector and toolbar.
test('what is being typed stays between the fixed header and the bottom bar', () => {
  // The caret is kept below the header as well as above the bar.
  assert.match(blockLayer, /pdfEditingVisibleRect\(container, screen, header\?\.getBoundingClientRect\(\) \?\? null, bottomBar\?\.getBoundingClientRect\(\) \?\? null\)/);
  // The visible part of the screen is measured in the same coordinates as the box and caret.
  assert.match(blockLayer, /const screen = visualViewportClientRect\(window\.visualViewport, \{ x: window\.scrollX, y: window\.scrollY \}/);
  assert.doesNotMatch(blockLayer, /visual\??\.offset(Top|Left)/);
  // A new text box is followed too, not only a paragraph of the PDF.
  assert.match(editor, /const selectedTextId = selectedElement\?\.type === 'text' \? selectedElement\.id : null;/);
  assert.match(editor, /data-testid="inline-text-editor"\s*data-element-id=\{element\.id\}/);
  assert.match(blockLayer, /: selectedTextId \? `\[data-element-id="\$\{CSS\.escape\(selectedTextId\)\}"\]` : null;/);
  assert.match(blockLayer, /if \(element instanceof HTMLTextAreaElement \|\| element instanceof HTMLInputElement \|\| element instanceof HTMLSelectElement\) \{\n    return element\.getBoundingClientRect\(\);/);
  // Found on a phone: a focused form field sat half under the top of the PDF box.
  assert.match(blockLayer, /const element = selector \? scrollContainer\.querySelector<HTMLElement>\(selector\) : focusedField;/);
  assert.match(blockLayer, /element\.addEventListener\('focus', selectionChanged\)/);
  assert.match(blockLayer, /\[activeBlockId, bottomBar, focusedField, header, scrollContainer, selectedTextId, wholeFields, zoom\]/);
  // The editor is exactly one screen tall and the PDF box takes what the chrome leaves, so a
  // window shrunk by the keyboard never makes the document itself scroll under the fixed bars.
  const immersiveStart = editor.indexOf('if (isImmersiveEditor) {');
  const immersive = editor.slice(immersiveStart, editor.indexOf('mx-auto w-full max-w-6xl', immersiveStart));
  assert.ok(immersiveStart > 0 && immersive.length > 1000, 'found the immersive editor layout');
  assert.match(immersive, /className="flex h-\[100dvh\] flex-col bg-\[var\(--surface-canvas\)\]"/);
  assert.match(immersive, /className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col px-2 py-2 sm:px-4"/);
  assert.match(immersive, /className="flex max-h-\[48rem\] min-h-0 flex-1 flex-col overflow-hidden rounded-\[var\(--radius-panel\)\] bg-\[var\(--surface-sunken\)\]"/);
  assert.match(immersive, /chef-pdf-zoom-viewport min-h-0 flex-1 overflow-x-auto overflow-y-auto/);
  assert.doesNotMatch(immersive, /min-h-\[100dvh\]|min-h-64|100dvh-20\.5rem/);
});

// EDT-09: focus zoom kept the tapped word in place and pushed every line's start off the left.
test('focus zoom brings the start of the paragraph back into view', () => {
  assert.match(blockLayer, /scrollContainer\.scrollLeft \+= pdfParagraphStartScroll\(element\.getBoundingClientRect\(\), anchorCaret, visible\)/);
});

test('a paragraph edit states whether it rewrites the PDF or redraws the paragraph', () => {
  assert.match(editor, /planBlockEdit\(block, edit\.text/);
  assert.match(editor, /mode: 'direct'/);
  assert.match(editor, /mode: 'reflow'/);
  assert.match(copyText(paragraphInspector), /goes straight into the document/);
  assert.match(copyText(paragraphInspector), /redrawn with a matching typeface/);
  assert.match(copyText(paragraphInspector), /Long lines wrap to fit its width/);
  assert.match(paragraphInspector, /data-testid="pdf-paragraph-provenance"/);
  // "Original" is a selectable state, so a paragraph is never silently restyled.
  assert.match(paragraphInspector, /\{ value: 'original', get label\(\) \{ return t\("pdf-paragraph-inspector\.original\./);
  assert.ok(localizedCopy(paragraphInspector).includes('Original'));
  // A phone lays the controls out in rows rather than a strip that scrolls sideways.
  assert.match(paragraphInspector, /\{compact \? \(\s*<div className="flex flex-col">/);
  assert.doesNotMatch(paragraphInspector, /overflow-x-auto/);
  assert.match(paragraphInspector, /prettyFontName\(descriptor\)/);
  assert.match(copyText(paragraphInspector), /Substituted \{v0\}/);
  assert.match(paragraphInspector, /font\.class\./);
  // A paragraph that cannot be saved says so from anywhere, not only while it is selected.
  assert.match(editor, /const blockedNotice = blockedParagraphs\.length > 0/);
  assert.equal((editor.match(/\{blockedNotice\}/g) ?? []).length, 2);
  // One paragraph the file cannot express must not discard every other edit in the document.
  assert.match(editor, /if \(plan\.mode === 'blocked'\) return \[\]/);
  assert.match(editor, /const savablePlans = plans\.filter\(\(entry\) => entry\.plan\.mode !== 'blocked'\)/);
  // What was not written stays dirty, so the leave-guard still protects it.
  assert.match(editor, /const savedBlockEdits = Object\.fromEntries\(/);
  assert.match(editor, /!skipped\.has\(blockId\)/);
  // And the reader can reach it and undo it.
  assert.match(editor, /const reviewNextBlockedParagraph = useCallback/);
  assert.match(editor, /const revertBlockedParagraphs = useCallback/);
  assert.match(editor, /const describeBlockedParagraphs = \(/);
});

test('find and replace covers the whole document, not just the visible page', () => {
  assert.match(editor, /const scanAllPages = useCallback/);
  assert.match(editor, /!pageTextRef\.current\.has\(index\)/);
  assert.match(editor, /findInStyledLines/);
  assert.match(editor, /replaceInStyledLines/);
  // A match is shown, not entered: the find field keeps the caret, so Enter and Next keep
  // searching instead of typing into the document (found on a phone with Gboard).
  assert.doesNotMatch(editor, /selectRangeInBlock/);
  assert.match(editor, /scrollBlockIntoViewport\(viewport, range, immersiveBottomBarRef\.current\?\.getBoundingClientRect\(\)\.top\)/);
  // A new query shows its first match at once, so Enter goes on to the second.
  assert.match(editor, /shownMatchRef\.current = 0;\n    revealMatch\(0\);/);
  assert.match(read('index.css'), /::highlight\(pdfchef-find-current\)/);
  assert.match(editor, /setFindOpen\(true\)/);
  assert.match(findReplace, /data-testid="pdf-find-replace"/);
  assert.match(findReplace, /data-testid="pdf-find-count"/);
  // Replace-all reports what it did, because it can change pages the reader never opened.
  assert.match(editor, /t\('editor\.replaced\.multipleParagraphs', \{ count: total, paragraphCount: updates\.length \}\)/);
  assert.match(copyText(editor), /Replaced \{count\}/);
  // Every match on the page is painted at once, through the browser's highlight registry rather
  // than by wrapping matches in elements the browser owns while someone types.
  assert.match(blockLayer, /export const paintFindHighlights/);
  assert.match(blockLayer, /registry\.set\(FIND_HIGHLIGHT/);
  assert.match(editor, /paintFindHighlights\(ranges\.map/);
  assert.match(read('index.css'), /::highlight\(pdfchef-find\)/);
  // Stepping through matches moves the page inside its own box, not the document around it.
  assert.match(blockLayer, /export const scrollBlockIntoViewport/);
  assert.doesNotMatch(editor, /scrollIntoView\(/);
});

test('the find bar stacks its rows on a phone so the query field keeps its width', () => {
  assert.match(findReplace, /compact \? 'flex flex-col gap-1\.5' : 'flex items-center gap-1\.5'/);
  assert.match(findReplace, /\{compact && \(/);
  assert.match(findReplace, /\{!compact && \(/);
});

test('the one action a reader cannot guess at keeps its word on every phone', () => {
  // Save is spelled out at every width. A lone disk glyph is the icon a reader who did not grow up
  // with it has to guess at, and guessing wrong here means losing the edit.
  assert.match(editor, /aria-label=\{t\("edit-pdf\.save\.1509f5"\)\}[\s\S]*?<span>\{t\("edit-pdf\.save\.1509f5"\)\}<\/span>/);
  assert.equal(english["edit-pdf.save.1509f5"], "Save");
  assert.doesNotMatch(editor, /max-\[400px\]:sr-only/, 'the Save label must not be hidden on narrow phones');
  // The badge is what gives up its width instead; it says something useful but nothing urgent.
  // At 402 points (iPhone 17 Pro) it left the title as "Edit …", so it goes below 440.
  // The header is the shared tool header, whose badge the editor's own rule hides below 440.
  assert.match(editor, /className="tk-edit-top /);
  assert.match(editor, /<ToolTop\s+title=\{t\("edit-pdf\.edit\.pdf\.0e484d"\)\}\s+tool=\{routeTool\}/);
  assert.match(read('components/Tool/tool.css'), /@media \(max-width: 439\.98px\) \{ \.tk-edit-top \.tk-top-beta \{ display: none; \} \}/);
});

test('a page that is only a picture says so and offers the two ways forward', () => {
  assert.match(editor, /const scannedNotice = pagesWithoutText\.includes\(targetPageIndex\)/);
  assert.match(copyText(editor), /is a picture, so its words cannot be edited/);
  assert.match(copyText(editor), /Add a text box over\s+it instead/);
  assert.match(editor, /to="\/ocr"/);
  assert.equal((editor.match(/\{scannedNotice\}/g) ?? []).length, 2);
});

test('an edit the document cannot draw is refused while it is being typed', () => {
  assert.match(editor, /const unencodable = devanagari \? \[\] : plan\.mode === 'reflow'/);
  assert.match(copyText(editor), /no font available here can draw/);
  // A character the reader did not type is one only the document's own font ever had, and the
  // paragraph can still be shortened or replaced even though it cannot be made longer.
  assert.match(copyText(editor), /shortened or replaced in place, but not made longer/);
  // A document with no usable character map decodes to invisible controls; quoting those verbatim
  // produced refusals that read as "cannot be saved:      can only be drawn by".
  assert.match(read('services/pdfFontResolution.ts'), /export const describeCharacter = /);
  assert.match(editor, /describeCharacters\(/);
  // Typography with a plain equivalent is written as that, rather than refused.
  assert.match(read('services/pdfFontResolution.ts'), /export const substituteForStandardFont/);
  assert.match(read('services/pdfDocument.ts'), /const lines = .*withStrokeWidths\(edit\.lines, fills\) : edit\.lines;\s*const positioned = layoutParagraphLines\(lines,/);
  assert.match(read('services/pdfParagraphLayout.ts'), /normalizeText\(piece\.text, piece\.face\)/);
  assert.match(read('services/pdfParagraphLayout.ts'), /piece\.face\.embeddedFontId \? normalizeParagraphLineBreaks\(piece\.text\)/);
  assert.match(read('services/pdfParagraphLayout.ts'), /: exportText\(piece\.text\)/);
  // The refusal is an answer the editor chose, so it is not also logged as a fault.
  assert.match(editor, /const chosen = error instanceof Error && error\.name === 'PdfChefRefusal'/);
  // The English text itself, not pdfDocument's constant: importing that would load pdf-lib with the screen.
  assert.match(editor, /if \(!chosen && message !== english\['error\.pdfEditPermission'\]\)/);
});

test('a password-protected PDF is explained rather than reported as broken', () => {
  assert.match(editor, /PasswordException/);
  assert.match(copyText(editor), /password-protected/);
  assert.match(copyText(editor), /Unlock PDF tool/);
  // A damaged file is not a mystery either.
  assert.match(editor, /InvalidPDFException/);
  assert.match(copyText(editor), /try Repair PDF/);
  // A document that permits reading but not changes says so on open, not after the work is done.
  assert.match(editor, /doc\.getPermissions\?\.\(\)/);
  assert.match(copyText(editor), /allows reading but not changes/);
  assert.match(read('services/pdfDocument.ts'), /new LocalizedError\("error\.pdfEditPermission"\)/);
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

test('paragraph edits share the editor history and the unsaved-changes guard', () => {
  assert.match(editor, /blockEdits: Record<string, BlockEditState>;/);
  assert.match(editor, /const captureSnapshot = \(\): EditorSnapshot/);
  assert.match(editor, /restoreSnapshot\(previous\)/);
  assert.match(editor, /restoreSnapshot\(next\)/);
  assert.match(editor, /serializeEditorState\(elements, formValues, blockEdits\)/);
  assert.match(editor, /const handleBeginBlockChange = useCallback[\s\S]*rememberSnapshot\(\)/);
  // Font keys are per document, so the resolved-font caches cannot outlive one.
  assert.match(editor, /resetFontResolutionCaches\(\)/);
});

test('native text analysis budget starts only after the reusable PDFium document is open', () => {
  const open = nativeTextEditor.indexOf('const cached = await openInspectionDocument(engine, file);');
  const started = nativeTextEditor.indexOf('const startedAt = performance.now();', open);
  const inspected = nativeTextEditor.indexOf('const result = inspectTarget(', started);
  assert.ok(open >= 0 && started > open && inspected > started);
});

test('immersive content reserves the measured bottom bar height', () => {
  assert.match(editor, /const immersiveBottomBarRef = useRef<HTMLDivElement>\(null\)/);
  assert.match(editor, /const observer = new ResizeObserver\(updateHeight\)/);
  assert.match(editor, /ref=\{immersiveBottomBarRef\}/);
  assert.match(editor, /paddingBottom: `calc\(\$\{immersiveBottomBarHeight\}px \+ var\(--chef-keyboard-inset, 0px\)\)`/);
  assert.doesNotMatch(editor, /pb-\[calc\(6rem\+env\(safe-area-inset-bottom/);
});

test('the editor chrome stays against the top of what the reader can see', () => {
  // iOS scrolls the visual viewport to reveal a focused paragraph. A `sticky top-0` bar pins to
  // the layout viewport instead, so it slid up under the status bar and clipped Save. The bar has
  // to sit on the measured offset, and the content has to reserve its height.
  assert.match(shell, /const nextOffsetTop = unzoomed \? Math\.max\(0, Math\.round\(viewport\.offsetTop\)\) : 0/);
  assert.match(shell, /rootStyle\.setProperty\('--chef-viewport-offset-top', `\$\{nextOffsetTop\}px`\)/);
  assert.match(editor, /const immersiveHeaderRef = useRef<HTMLElement>\(null\)/);
  assert.match(editor, /ref=\{immersiveHeaderRef\}/);
  assert.match(editor, /style=\{\{ top: 'var\(--chef-viewport-offset-top, 0px\)' \}\}/);
  assert.match(editor, /paddingTop: `calc\(\$\{immersiveHeaderHeight\}px \+ var\(--chef-viewport-offset-top, 0px\)\)`/);
  // A bar that sticks to the layout viewport is exactly what put Save under the clock.
  assert.doesNotMatch(editor, /<header[^>]*sticky top-0/);
});

test('what the editor tells a reader is said in their words, not ours', () => {
  // Someone correcting a name on a form should not have to know how a PDF is built. These are the
  // sentences everyone meets — the plan shown while typing, and the result shown after saving.
  const ours = /text object|content stream|glyph|encoding|serializ|reflow|raster|operator|CID|subset/i;
  const shown = [...localizedCopy(paragraphInspector), ...localizedCopy(editor)]
    .filter(sentence => /^(?:Your change |This paragraph will be redrawn|Edited PDF ready)/.test(sentence));
  assert.ok(shown.length >= 3, `expected to find the reader-facing sentences, found ${shown.length}`);
  shown.forEach(sentence => {
    assert.doesNotMatch(sentence, ours, `this is shown to a reader and uses our vocabulary: ${sentence.slice(0, 90)}`);
  });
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

test('an in-place rewrite is only used when the PDF\'s own font has the glyphs', () => {
  // Most PDFs embed only the glyphs they already used, and the PDF engine does not refuse when a
  // replacement needs one that is missing — it writes the character code anyway. The file then
  // reads back correctly through the engines that wrote it while rendering as an empty box in
  // Preview, Acrobat and print, which no downstream check catches. So the font is asked here.
  assert.match(editor, /canDraw: \(text, fontKey\) =>/);
  assert.match(editor, /const face = pageText\?\.fonts\.get\(fontKey\)/);
  assert.match(editor, /checkGlyphCoverage\(face, text\)/);
  const save = editor.slice(editor.indexOf('const handleSave'), editor.indexOf('const activeBlock ='));
  assert.doesNotMatch(save, /filter\(\(entry\) => entry\.plan\.mode === 'reflow' \|\| entry\.plan\.mode === 'blocked'\)/);

});

test('a refusal is one short sentence that ends with what to do instead', () => {
  // Someone who cannot edit a paragraph needs two things: to know it, and to know the way round it.
  // Why the file will not take the change is about font encodings, which is ours to log, not theirs
  // to read.
  const shown = [...localizedCopy(editor), ...localizedCopy(paragraphInspector)]
    .filter(sentence => /^This paragraph.*cannot be changed/.test(sentence));
  assert.ok(shown.length >= 2, `expected the refusals, found ${shown.length}`);
  shown.forEach((sentence) => {
    assert.match(sentence, /text box/, `a refusal must say what to do instead: ${sentence}`);
    assert.ok(sentence.length < 110, `a refusal must stay short, this is ${sentence.length}: ${sentence}`);
  });
  // The reason the planner recorded is no longer pasted into what the reader sees.
  assert.doesNotMatch(paragraphInspector, /cannot be saved, because \$\{plan\.reason\}/);
});


test('save marks only its captured edits clean and prevents concurrent exports', () => {
  const save = editor.slice(editor.indexOf('const handleSave'), editor.indexOf('const activeBlock ='));
  const firstAwait = save.indexOf('await ');
  for (const capture of ['const savingElements = elementsRef.current', 'const savingFormValues = formValues', 'const savingBlockEdits = blockEditsRef.current']) {
    assert.ok(save.indexOf(capture) >= 0 && save.indexOf(capture) < firstAwait);
  }
  assert.match(save, /if \(!file \|\| saveInProgress\.current\) return/);
  assert.match(save, /finally \{\s*saveInProgress\.current = false/);
  assert.match(save, /Object\.entries\(savingBlockEdits\)/);
  assert.doesNotMatch(save.slice(firstAwait), /elementsRef\.current|blockEditsRef\.current/);
});

test('clearance failure cannot claim the original wording was removed', () => {
  const service = read('services/pdfDocument.ts');
  assert.match(service, /if \(result\.uncleared > 0\)\s+throw new LocalizedError\('pdf-document\.direct\.text\.edit\.failed\.some\.original\.text\.0b7352'\)/);
  assert.match(english["pdf-document.direct.text.edit.failed.some.original.text.0b7352"], /^Direct text edit failed:/);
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

// Found on a OnePlus 15: no zoom shows both whole lines and readable text on a phone, so the
// paragraph is typed into a wrapped 16 px field in the dock, at the letter the reader tapped.
test('a phone types a paragraph into a wrapped field in the dock', () => {
  const field = read('components/Tools/PdfParagraphField.tsx');
  assert.match(editor, /field=\{compact && dockEditing \? \(\s*<PdfParagraphField/);
  assert.match(editor, /onActivateBlock=\{handlePageActivate\}/);
  assert.match(editor, /setFieldFocus\(\{ blockId, offset, nonce: Date\.now\(\) \}\)/);
  // Every change keeps the paragraph's styled runs and is one Undo step per typing session.
  assert.match(field, /preserveStyledTextEdit\(segments\.current, next,/);
  assert.match(field, /onBeginChange\(block\.id\);/);
  // The PDF's own wrapping reads as spaces; the saved text keeps the line breaks.
  assert.match(field, /edit\?\.softBreaks \?\? softLineBreaks\(text, block\)/);
  assert.match(editor, /softBreaks: softBreaks \?\? carrySoftBreaks\(/);
  // A tap on a redrawn paragraph is read off its drawing; Ctrl+Z in the field is the editor's Undo.
  assert.match(editor, /svg\[data-preview-block-id=/);
  assert.match(editor, /&& !target\.dataset\.fieldFor\) return;/);
  assert.match(field, /moveSoftBreaks\(soft\.current \?\? \[\], shown, value, inputRange\.current\)/);
  // The page follows the paragraph while its caret is in the dock.
  assert.match(blockLayer, /active\?\.dataset\.fieldFor === element\.dataset\.blockId/);
});
