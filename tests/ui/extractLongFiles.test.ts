import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

// Extract Pages draws a thumbnail when its tile nears the screen, so a long file keeps most tiles
// waiting. A waiting tile must cost nothing, and a finished thumbnail must not rebuild the others.
test('a thumbnail tile that has not come near the screen runs no animation', () => {
  const tile = read('components/UI/PageThumbnail.tsx');
  assert.match(tile, /const \[isLoading, setIsLoading\] = useState\(false\);/);
  assert.match(tile, /\$\{isVisible \? ' animate-pulse' : ''\}/);
  assert.doesNotMatch(tile, /absolute inset-0 animate-pulse/);
});

test('Extract Pages keeps its tiles while thumbnails load', () => {
  const screen = read('components/Tools/ExtractPages.tsx');
  assert.match(screen, /const tiles = useMemo\(/);
  // Everything a tile shows or does is named, and the loading progress is not among it.
  assert.match(screen, /\)\), \[totalPages, pagePreviewLoaders, selectedPageSet, status\.isProcessing\]\);/);
});
