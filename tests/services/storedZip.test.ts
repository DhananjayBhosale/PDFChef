import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import JSZip from 'jszip';
import { crc32, storedZip } from '../../services/storedZip.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const photo = new Uint8Array(readFileSync(resolve(root, 'tests/fixtures/photos/wide.jpg')));

test('CRC-32 is the one ZIP uses, also when continued over slices', () => {
  const check = new TextEncoder().encode('123456789');
  assert.equal(crc32(check), 0xcbf43926);
  assert.equal(crc32(check.subarray(4), crc32(check.subarray(0, 4))), 0xcbf43926);
});

test('the pictures are stored unchanged in a ZIP any reader opens, with their checksums', async () => {
  // Larger than one 8 MB slice, so the checksum is carried from one slice to the next.
  const big = new Uint8Array(9 * 1024 * 1024 + 123).map((_, index) => (index * 31) & 0xff);
  const entries = [
    { name: 'image-01-pages-1.jpg', blob: new Blob([photo], { type: 'image/jpeg' }) },
    { name: 'image-02-pages-2-3.png', blob: new Blob([big], { type: 'image/png' }) },
    { name: 'bild-ü.png', blob: new Blob([]) },
  ];
  const progress: string[] = [];
  const zip = await storedZip(entries, (done, total) => progress.push(`${done}/${total}`));
  assert.equal(zip.type, 'application/zip');
  assert.deepEqual(progress, ['1/3', '2/3', '3/3']);
  const opened = await JSZip.loadAsync(new Uint8Array(await zip.arrayBuffer()), { checkCRC32: true });
  assert.deepEqual(Object.keys(opened.files), entries.map((entry) => entry.name));
  assert.deepEqual(await opened.file('image-01-pages-1.jpg')!.async('uint8array'), photo);
  assert.deepEqual(await opened.file('image-02-pages-2-3.png')!.async('uint8array'), big);
  assert.equal((await opened.file('bild-ü.png')!.async('uint8array')).length, 0);
  // Stored, not compressed: the archive is the pictures plus small headers.
  assert.ok(zip.size < photo.length + big.length + 400, `${zip.size} bytes`);
  const empty = await JSZip.loadAsync(new Uint8Array(await (await storedZip([])).arrayBuffer()));
  assert.equal(Object.keys(empty.files).length, 0);
});

test('Extract Images and PDF to JPG pack stored pictures with the stored ZIP, not an archive built in memory', () => {
  for (const file of ['components/Tools/PdfAdvancedTools.tsx', 'components/Tools/PDFToImage.tsx']) {
    const source = read(file);
    assert.match(source, /await storedZip\(images\.map\(\(image, index\) => \(\{/, file);
  }
  assert.doesNotMatch(read('components/Tools/PdfAdvancedTools.tsx'), /loadJSZip|generateAsync/);
  const toImage = read('components/Tools/PDFToImage.tsx');
  const embedded = toImage.slice(toImage.indexOf('const downloadEmbeddedImages'), toImage.indexOf('const handleEmbeddedExport'));
  assert.doesNotMatch(embedded, /loadJSZip|generateAsync/);
});
