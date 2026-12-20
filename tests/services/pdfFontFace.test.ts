import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import fontkit from '@pdf-lib/fontkit';
import { createFontFace, isFontkitContainer } from '../../services/pdfFontFace.ts';

// Found in PDFill insurance documents: fontkit.create never returned for a bare CFF Calibri subset
// (/FontFile3 /CIDFontType0C), and clicking a paragraph froze the tab until Chromium killed it.
test('a bare CFF program is never handed to fontkit', () => {
  // A CFF header (major 1, minor 0, header size 4, offset size 4) followed by an INDEX.
  const bareCff = new Uint8Array([0x01, 0x00, 0x04, 0x04, 0x00, 0x01, 0x01, 0x01, 0x08, 0x43, 0x61, 0x6c, 0x69, 0x62, 0x72, 0x69]);
  let called = false;
  const watching = { create: () => { called = true; throw new Error('must not be called'); } };
  assert.equal(isFontkitContainer(bareCff), false);
  assert.equal(createFontFace(watching, bareCff), null);
  assert.equal(called, false);
});

test('TrueType, OpenType and WOFF containers are opened', () => {
  const liberation = new Uint8Array(readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'));
  assert.equal(isFontkitContainer(liberation), true);
  const face = createFontFace<{ unitsPerEm: number }>(fontkit, liberation);
  assert.equal(face?.unitsPerEm, 2048);
  for (const tag of ['OTTO', 'true', 'ttcf', 'wOFF', 'wOF2']) {
    assert.equal(isFontkitContainer(new Uint8Array([...tag].map((c) => c.charCodeAt(0)).concat(new Array(12).fill(0)))), true, tag);
  }
  assert.equal(createFontFace(fontkit, new Uint8Array(0)), null);
});
