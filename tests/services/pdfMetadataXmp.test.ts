import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { asFile, engine, everythingIn, openWithPdfJs } from './pdfEngineNode.ts';

/** The details as Word writes them: as elements, with a PDF/A mark and another tool's property. */
const WORD_XMP = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="uuid:1" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"><pdfaid:part>2</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></rdf:Description>
<rdf:Description rdf:about="uuid:1" xmlns:pdf="http://ns.adobe.com/pdf/1.3/"><pdf:Producer>Old Producer</pdf:Producer><pdf:Keywords>old, words</pdf:Keywords></rdf:Description>
<rdf:Description rdf:about="uuid:1" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Old title</rdf:li></rdf:Alt></dc:title><dc:creator><rdf:Seq><rdf:li>Old Author</rdf:li><rdf:li>Second Person</rdf:li></rdf:Seq></dc:creator><dc:format>application/pdf</dc:format></rdf:Description>
<rdf:Description rdf:about="uuid:1" xmlns:xmp="http://ns.adobe.com/xap/1.0/"><xmp:CreatorTool>Old Word</xmp:CreatorTool><xmp:Rating>4</xmp:Rating></rdf:Description>
</rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;
/** The same as attributes, under prefixes of the writer's own choosing. */
const ATTRIBUTE_XMP = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<r:Description r:about="" xmlns:xap="http://ns.adobe.com/xap/1.0/" xmlns:p="http://ns.adobe.com/pdf/1.3/" xap:CreatorTool="Old Word" p:Producer='Old Producer' p:Trapped="False"/>
</r:RDF></x:xmpmeta>`;

const source = async (xmp: string | Uint8Array, info = true) => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  if (info) {
    doc.setTitle('Old title');
    doc.setAuthor('Old Author; Second Person');
    doc.setKeywords(['old, words']);
    doc.setCreator('Old Word');
    doc.setProducer('Old Producer');
  }
  const stream = doc.context.flateStream(typeof xmp === 'string' ? new TextEncoder().encode(xmp) : xmp, { Type: 'Metadata', Subtype: 'XML' });
  doc.catalog.set(PDFName.of('Metadata'), doc.context.register(stream));
  // A picture can carry its own packet too.
  doc.getPage(0).node.setXObject(PDFName.of('Im1'), doc.context.register(doc.context.stream(new Uint8Array(3), {
    Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, ColorSpace: 'DeviceRGB', BitsPerComponent: 8,
    Metadata: doc.context.register(doc.context.flateStream('<x>Photo Person</x>', { Type: 'Metadata', Subtype: 'XML' })),
  })));
  return doc.save();
};
const xmpOf = async (bytes: Uint8Array) => {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const stream = doc.catalog.lookup(PDFName.of('Metadata'));
  return stream instanceof PDFRawStream ? new TextDecoder().decode(decodePDFRawStream(stream).decode()) : null;
};
/** What a reader that trusts XMP (Acrobat, Finder, PDF.js) sees. */
const readByPdfJs = (bytes: Uint8Array) => openWithPdfJs(bytes, async (doc) => {
  const { metadata, info } = await doc.getMetadata();
  return { info: info as Record<string, unknown>, get: (name: string) => metadata?.get(name) as unknown };
});

test('Clear all leaves the author nowhere in the saved file', async () => {
  const saved = await engine.setPDFMetadata(asFile(await source(WORD_XMP)), {}, { clearAll: true });
  assert.doesNotMatch(await everythingIn(saved), /Old|Second Person|Photo Person/);
  assert.equal(await xmpOf(saved), null);
});

test('a value typed after Clear all is the only one in the file', async () => {
  const saved = await engine.setPDFMetadata(asFile(await source(WORD_XMP)), { title: 'New title' }, { clearAll: true });
  assert.match(await everythingIn(saved), /New title/);
  assert.doesNotMatch(await everythingIn(saved), /Old|Second Person/);
});

test('an edited title and author replace the old ones in XMP, and the rest of the packet stays', async () => {
  const file = asFile(await source(WORD_XMP));
  const saved = await engine.setPDFMetadata(file, { ...await engine.getPDFMetadata(file), title: 'A & B <new>', author: 'संजय Rao' });
  const { info, get } = await readByPdfJs(saved);
  assert.equal(info.Title, 'A & B <new>');
  assert.equal(get('dc:title'), 'A & B <new>');
  assert.equal(info.Author, 'संजय Rao');
  assert.deepEqual([get('dc:creator')].flat(), ['संजय Rao']);
  assert.equal(get('pdf:producer'), 'Old Producer');
  assert.equal(get('xmp:creatortool'), 'Old Word');
  assert.doesNotMatch(await everythingIn(saved), /Old title|Old Author|Second Person/);
  const xmp = (await xmpOf(saved))!;
  assert.match(xmp, /<pdfaid:part>2<\/pdfaid:part><pdfaid:conformance>B</, 'the PDF/A mark stays');
  assert.match(xmp, /<xmp:Rating>4<\/xmp:Rating>/);
  assert.match(xmp, /<dc:format>application\/pdf<\/dc:format>/);
  assert.match(xmp, /<\?xpacket end="w"\?>/);
});

test('details that did not change are left as the writer stored them', async () => {
  const file = asFile(await source(WORD_XMP));
  const saved = await engine.setPDFMetadata(file, { ...await engine.getPDFMetadata(file), title: 'New title' });
  assert.match((await xmpOf(saved))!, /<rdf:li>Old Author<\/rdf:li><rdf:li>Second Person<\/rdf:li>/, 'two authors stay two authors');
});

test('details kept as attributes under other prefixes are replaced too', async () => {
  const saved = await engine.setPDFMetadata(asFile(await source(ATTRIBUTE_XMP)), { creator: 'New app', producer: '' });
  assert.equal((await readByPdfJs(saved)).info.Creator, 'New app');
  assert.doesNotMatch(await everythingIn(saved), /Old Word|Old Producer/);
  // PDF.js reads only packets that spell the prefix "rdf", so this one is read as text.
  assert.match((await xmpOf(saved))!, /<xmp:CreatorTool>New app<\/xmp:CreatorTool><\/r:Description><\/r:RDF>/);
  assert.match((await xmpOf(saved))!, /p:Trapped="False"/);
});

test('a packet that cannot be read is dropped rather than left with the old values', async () => {
  const utf16 = new Uint8Array(Buffer.from(`\uFEFF${WORD_XMP}`, 'utf16le'));
  for (const packet of [utf16, 'not XML, by Old Author']) {
    const saved = await engine.setPDFMetadata(asFile(await source(packet)), { author: 'New Author' });
    assert.equal(await xmpOf(saved), null);
    assert.doesNotMatch(await everythingIn(saved), /Old Author|O\0l\0d\0 \0A/);
  }
});

test('a PDF without XMP gets none', async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  const saved = await engine.setPDFMetadata(asFile(await doc.save()), { title: 'New title' });
  assert.equal(await xmpOf(saved), null);
  assert.equal((await readByPdfJs(saved)).info.Title, 'New title');
});
