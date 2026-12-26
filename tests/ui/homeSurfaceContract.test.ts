import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// Faults on the Tools home of a phone that no running check looks for.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

const appShell = read('components/Layout/AppShell.tsx');
const appCss = read('index.css');

// `text-[var(--x)]` sets the colour, not the size; a size token needs `length:`.
test('the phone page title is not drawn at body size', () => {
  assert.deepEqual(appShell.match(/text-\[var\(--type-[a-z0-9-]+-size\)\]/g), null);
});

// `.chef-safe-top` sets padding-top from the inset, so a padding utility there is dropped.
test('the tab title does not land on the edge of a notched phone', () => {
  const classes = appShell.slice(appShell.indexOf('export const TabHeader')).match(/className="(chef-safe-top [^"]*)"/)?.[1];
  assert.ok(classes);
  assert.doesNotMatch(classes, / (p|py|pt)-/);
});

// A sideways strip hid the last category in German and at the largest text.
test('no category scrolls out of reach on a narrow phone', () => {
  const dashboard = read('components/Tools/Dashboard.tsx');
  assert.match(dashboard, /categoryColumns \? 'grid' : 'flex flex-wrap'/);
  assert.doesNotMatch(dashboard, /flex-nowrap items-stretch gap-x-\[2px\] overflow-x-auto/);
});

// No browser check looks at the two-line clamp at larger text.
test('larger text does not cut the tool descriptions on Home', () => {
  assert.match(
    appCss,
    /html\[data-text-scale='large'\] \.chef-clamp-2,\s*html\[data-text-scale='larger'\] \.chef-clamp-2,\s*html\[data-system-text-scale='large'\] \.chef-clamp-2 \{[\s\S]*?-webkit-line-clamp: unset;/,
  );
});

// Android windows shrink for the keyboard; the browser checks do not look at the bar itself.
test('the tab bar does not stay over the screen while someone types', () => {
  assert.match(appShell, /if \(!editing\) restingHeights\.set\(window\.innerWidth, window\.innerHeight\)/);
  assert.match(appCss, /:root\[data-chef-keyboard\] \.chef-tab-bar \{\s*display: none;/);
});

// Only the installed app shows this fault, and no check runs there.
test('a long press in the app does not select labels, and fields can still be selected', () => {
  assert.match(appCss, /:root\[data-chef-native\] body \{\s*-webkit-user-select: none;\s*user-select: none;/);
  assert.match(appCss, /:root\[data-chef-native\] :is\(input, textarea, \[contenteditable\]:not\(\[contenteditable="false"\]\), \.select-text\) \{\s*-webkit-user-select: text;/);
});
