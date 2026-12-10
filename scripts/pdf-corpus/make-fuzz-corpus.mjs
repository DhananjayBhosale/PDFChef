// Builds a large malformed-PDF corpus from the committed corpus (tests/fixtures/pdf-corpus/) and a few
// hand-made shapes. Nothing is committed: every file goes to output/fuzz-corpus/ (git-ignored).
//
//   node scripts/pdf-corpus/make-corpus.mjs            # the seeds, if tests/fixtures/pdf-corpus is missing
//   node scripts/pdf-corpus/make-fuzz-corpus.mjs [--out output/fuzz-corpus] [--big] [--only trunc,flip]
//
// Families: trunc (cut at many offsets), flip (random bytes), delobj (an object removed), dupobj (an
// object repeated with other content), badlen (wrong stream /Length), junk (bytes before or after),
// startxref (wrong or missing), noxref (table removed), enc (RC4 / AES-128 / AES-256, user or owner),
// xfa, tree (deep, cyclic, lying /Count), page (huge, zero, missing boxes), notpdf (zero bytes, PNG,
// ZIP, HTML, text, PDF inside HTML), many (2,000+ pages). --big adds the 500-page text-heavy and
// image-heavy files for the memory run (output/fuzz-corpus/big/).
//
// manifest.json lists every file with what it is and what a tool should say about it:
//   expect: 'ok' (a normal PDF), 'locked' (needs the open password, corpus-open), 'owner' (opens
//   without one), 'notPdf', 'damaged' (a result or a damaged-file message), 'zero' (no pages).
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { qpdf } from './qpdf-node.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const arg = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const outDir = path.resolve(root, arg('out', 'output/fuzz-corpus'));
const only = arg('only', '').split(',').filter(Boolean);
const wantBig = args.includes('--big');
const seedDir = path.join(root, 'tests/fixtures/pdf-corpus');
const PASSWORD = 'corpus-open';

const seeded = (seed) => {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
};


// ------------------------------------------------------------------ helpers

const FILES = [];
const want = (family) => !only.length || only.includes(family);
const put = async (name, bytes, family, what, expect, extra = {}) => {
  const dir = extra.big ? path.join(outDir, 'big') : outDir;
  await fs.writeFile(path.join(dir, `${name}.pdf`), bytes);
  FILES.push({ name, family, what, expect, bytes: bytes.length, ...extra });
};
const latin = (bytes) => Buffer.from(bytes).toString('latin1');
const fromLatin = (text) => Buffer.from(text, 'latin1');

/** "N 0 obj ... endobj" blocks of an uncompressed PDF, with their byte ranges. */
const objects = (bytes) => {
  const text = latin(bytes);
  const out = [];
  const re = /(?:^|[\r\n])(\d+) (\d+) obj\b/g;
  let m;
  while ((m = re.exec(text))) {
    const start = m.index + (m[0].startsWith('\n') || m[0].startsWith('\r') ? 1 : 0);
    const end = text.indexOf('endobj', start);
    if (end < 0) break;
    out.push({ num: Number(m[1]), start, end: end + 6, body: text.slice(start, end + 6) });
  }
  return out;
};

/** A raw PDF from object bodies (1-based numbers), with a correct xref. */
const rawPdf = (bodies, { root: rootRef = '1 0 R', trailer = '' } = {}) => {
  const chunks = [fromLatin('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n')];
  let offset = chunks[0].length;
  const offsets = [];
  bodies.forEach((body, index) => {
    offsets.push(offset);
    let part;
    if (typeof body === 'string') part = fromLatin(`${index + 1} 0 obj\n${body}\nendobj\n`);
    else {
      const data = Buffer.isBuffer(body.data) ? body.data : fromLatin(body.data);
      part = Buffer.concat([fromLatin(`${index + 1} 0 obj\n<< ${body.dict} /Length ${body.length ?? data.length} >>\nstream\n`), data, fromLatin('\nendstream\nendobj\n')]);
    }
    chunks.push(part);
    offset += part.length;
  });
  const xref = [`xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`, ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)].join('');
  chunks.push(fromLatin(`${xref}trailer\n<< /Size ${bodies.length + 1} /Root ${rootRef} ${trailer}>>\nstartxref\n${offset}\n%%EOF\n`));
  return Buffer.concat(chunks);
};

const textContent = (label) => `BT /F1 24 Tf 72 720 Td (${label}) Tj ET`;
const FONT = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';

// ------------------------------------------------------------------ seeds

const seedNames = ['plain-6p', 'form-acroform', 'rotated-mixed-sizes', 'annots-attach-js', 'scanned-2p', 'font-scripts-embedded', 'form-xfa-static', 'pdfa-1b'];
const seeds = [];
for (const name of seedNames) {
  const original = await fs.readFile(path.join(seedDir, `${name}.pdf`));
  // Re-saved without object streams, so objects and streams can be cut out one by one.
  const doc = await PDFDocument.load(original, { updateMetadata: false });
  const flat = Buffer.from(await doc.save({ useObjectStreams: false }));
  seeds.push({ name, original, flat, pages: doc.getPageCount() });
}

await fs.rm(outDir, { recursive: true, force: true });
await fs.mkdir(outDir, { recursive: true });
if (wantBig) await fs.mkdir(path.join(outDir, 'big'), { recursive: true });

for (const seed of seeds) {
  const rnd = seeded(seed.name.length * 7919 + seed.flat.length);
  const base = seed.flat;
  const size = base.length;
  const common = { seed: seed.name, seedPages: seed.pages };

  if (want('trunc')) {
    const cuts = [0.02, 0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9, 0.97, 0.995];
    for (const f of cuts) await put(`trunc-${seed.name}-${Math.round(f * 1000)}`, base.subarray(0, Math.floor(size * f)), 'trunc', `${seed.name} cut at ${(f * 100).toFixed(1)}%`, 'damaged', common);
    await put(`trunc-${seed.name}-minus1`, base.subarray(0, size - 1), 'trunc', `${seed.name} without its last byte`, 'damaged', common);
    await put(`trunc-${seed.name}-noeof`, base.subarray(0, latin(base).lastIndexOf('%%EOF')), 'trunc', `${seed.name} without %%EOF`, 'damaged', common);
    await put(`trunc-${seed.name}-orig-70`, seed.original.subarray(0, Math.floor(seed.original.length * 0.7)), 'trunc', `${seed.name} (with object streams) cut at 70%`, 'damaged', common);
  }

  if (want('flip')) {
    for (const [count, region] of [[1, 'body'], [8, 'body'], [64, 'body'], [4, 'head'], [16, 'tail'], [256, 'all']]) {
      const copy = Buffer.from(base);
      for (let i = 0; i < count; i += 1) {
        const lo = region === 'head' ? 0 : region === 'tail' ? Math.floor(size * 0.85) : region === 'body' ? Math.floor(size * 0.05) : 0;
        const hi = region === 'head' ? Math.min(size, 64) : region === 'body' ? Math.floor(size * 0.85) : size;
        const at = lo + Math.floor(rnd() * (hi - lo));
        copy[at] = Math.floor(rnd() * 256);
      }
      await put(`flip-${seed.name}-${region}-${count}`, copy, 'flip', `${seed.name} with ${count} random bytes changed (${region})`, 'damaged', common);
    }
  }

  const objs = objects(base);
  const text = latin(base);
  const find = (re) => objs.find((o) => re.test(o.body));
  const named = {
    catalog: find(/\/Type\s*\/Catalog/),
    pages: find(/\/Type\s*\/Pages/),
    page: find(/\/Type\s*\/Page\b(?!s)/),
    font: find(/\/Type\s*\/Font/),
    stream: find(/stream\r?\n/),
    info: find(/\/Producer|\/Title/),
  };

  if (want('delobj')) {
    for (const [what, obj] of Object.entries(named)) {
      if (!obj) continue;
      const cut = text.slice(0, obj.start) + text.slice(obj.end);
      await put(`delobj-${seed.name}-${what}`, fromLatin(cut), 'delobj', `${seed.name} with its ${what} object (${obj.num} 0 obj) removed`, 'damaged', common);
    }
  }

  if (want('dupobj')) {
    for (const [what, obj] of [['page', named.page], ['pages', named.pages]]) {
      if (!obj) continue;
      // A second copy after the original, with /Kids or /Contents pointing nowhere; later copy wins in readers that scan.
      const broken = obj.body.replace(/\/Kids\s*\[[^\]]*\]/, '/Kids [999 0 R]').replace(/\/Contents\s+\d+ 0 R/, '/Contents 999 0 R');
      const cut = `${text.slice(0, obj.end)}\n${broken}\n${text.slice(obj.end)}`;
      await put(`dupobj-${seed.name}-${what}`, fromLatin(cut), 'dupobj', `${seed.name} with its ${what} object repeated, pointing at a missing object`, 'damaged', common);
    }
  }

  if (want('badlen')) {
    for (const [tag, change] of [['plus100', (n) => n + 100], ['minus10', (n) => Math.max(0, n - 10)], ['zero', () => 0], ['huge', () => 99999999]]) {
      let changed = 0;
      const out = text.replace(/\/Length (\d+)/g, (m, n) => (changed++ < 3 ? `/Length ${change(Number(n))}` : m));
      if (!changed) continue;
      await put(`badlen-${seed.name}-${tag}`, fromLatin(out), 'badlen', `${seed.name} with the first three stream lengths wrong (${tag})`, 'damaged', common);
    }
    const indirect = text.replace(/\/Length (\d+)/, '/Length 9999 0 R');
    await put(`badlen-${seed.name}-indirect-missing`, fromLatin(indirect), 'badlen', `${seed.name} with a stream length pointing at a missing object`, 'damaged', common);
  }

  if (want('junk')) {
    const junk = (n) => Buffer.from(Array.from({ length: n }, () => Math.floor(rnd() * 256)));
    await put(`junk-${seed.name}-prefix-200`, Buffer.concat([junk(200), base]), 'junk', `${seed.name} with 200 random bytes before %PDF`, 'damaged', common);
    await put(`junk-${seed.name}-prefix-2000`, Buffer.concat([junk(2000), base]), 'junk', `${seed.name} with 2000 random bytes before %PDF (past the first 1 KB)`, 'damaged', common);
    await put(`junk-${seed.name}-suffix-200`, Buffer.concat([base, junk(200)]), 'junk', `${seed.name} with 200 random bytes after %%EOF`, 'ok', common);
    await put(`junk-${seed.name}-suffix-1mb`, Buffer.concat([base, junk(1 << 20)]), 'junk', `${seed.name} with 1 MB of random bytes after %%EOF`, 'damaged', common);
  }

  if (want('startxref')) {
    const sx = /startxref\s+(\d+)/g;
    const last = [...text.matchAll(sx)].pop();
    if (last) {
      const at = last.index;
      const set = (value) => fromLatin(`${text.slice(0, at)}startxref\n${value}${text.slice(at + last[0].length)}`);
      await put(`startxref-${seed.name}-zero`, set(0), 'startxref', `${seed.name} with startxref 0`, 'damaged', common);
      await put(`startxref-${seed.name}-plus50`, set(Number(last[1]) + 50), 'startxref', `${seed.name} with startxref 50 bytes off`, 'damaged', common);
      await put(`startxref-${seed.name}-huge`, set(999999999), 'startxref', `${seed.name} with startxref past the end`, 'damaged', common);
      await put(`startxref-${seed.name}-missing`, fromLatin(text.slice(0, at) + text.slice(at + last[0].length)), 'startxref', `${seed.name} with no startxref`, 'damaged', common);
    }
  }

  if (want('noxref')) {
    const x = text.lastIndexOf('\nxref');
    const t = text.lastIndexOf('trailer');
    if (x > 0 && t > x) {
      await put(`noxref-${seed.name}-table`, fromLatin(text.slice(0, x + 1) + text.slice(t)), 'noxref', `${seed.name} with the xref table removed (trailer kept)`, 'damaged', common);
      await put(`noxref-${seed.name}-all`, fromLatin(text.slice(0, x + 1)), 'noxref', `${seed.name} with xref, trailer and startxref removed`, 'damaged', common);
      const garbled = text.slice(0, x + 1) + text.slice(x + 1, t).replace(/(\d{10}) (\d{5}) n/g, () => `${String(Math.floor(rnd() * size)).padStart(10, '0')} 00000 n`) + text.slice(t);
      await put(`noxref-${seed.name}-garbled`, fromLatin(garbled), 'noxref', `${seed.name} with every xref offset random`, 'damaged', common);
    }
  }
}

// ------------------------------------------------------------------ encryption

if (want('enc')) {
  const plain = seeds[0].original;
  const form = seeds[1].original;
  const variants = [
    ['enc-user-rc4-40', ['--allow-weak-crypto', '--encrypt', PASSWORD, 'corpus-owner', '40', '--'], 'locked'],
    ['enc-user-rc4-128', ['--allow-weak-crypto', '--encrypt', PASSWORD, 'corpus-owner', '128', '--use-aes=n', '--'], 'locked'],
    ['enc-user-aes-128', ['--encrypt', PASSWORD, 'corpus-owner', '128', '--use-aes=y', '--'], 'locked'],
    ['enc-user-aes-256', ['--encrypt', PASSWORD, 'corpus-owner', '256', '--'], 'locked'],
    ['enc-owner-rc4-128', ['--allow-weak-crypto', '--encrypt', '', 'corpus-owner', '128', '--use-aes=n', '--modify=none', '--'], 'owner'],
    ['enc-owner-aes-128', ['--encrypt', '', 'corpus-owner', '128', '--use-aes=y', '--print=none', '--'], 'owner'],
    ['enc-owner-aes-256', ['--encrypt', '', 'corpus-owner', '256', '--extract=n', '--'], 'owner'],
  ];
  for (const [name, qargs, expect] of variants) {
    await put(`${name}-plain`, await qpdf(plain, qargs), 'enc', `plain-6p encrypted: ${qargs.join(' ')}`, expect, { seed: 'plain-6p', seedPages: 6, password: expect === 'locked' ? PASSWORD : '' });
    await put(`${name}-form`, await qpdf(form, qargs), 'enc', `form-acroform encrypted: ${qargs.join(' ')}`, expect, { seed: 'form-acroform', seedPages: seeds[1].pages, password: expect === 'locked' ? PASSWORD : '' });
  }
  // Encrypted and damaged: cut, so the password question and the damage meet.
  const locked = await qpdf(plain, ['--encrypt', PASSWORD, 'corpus-owner', '256', '--']);
  await put('enc-user-aes-256-trunc-60', locked.subarray(0, Math.floor(locked.length * 0.6)), 'enc', 'AES-256 user password, cut at 60%', 'locked', { seed: 'plain-6p', seedPages: 6, password: PASSWORD });
  const owner = await qpdf(plain, ['--encrypt', '', 'corpus-owner', '256', '--']);
  await put('enc-owner-aes-256-trunc-60', owner.subarray(0, Math.floor(owner.length * 0.6)), 'enc', 'AES-256 owner-only, cut at 60%', 'damaged', { seed: 'plain-6p', seedPages: 6 });
  // An /Encrypt dictionary whose filter nobody knows.
  const odd = latin(locked).replace('/Filter /Standard', '/Filter /AcmeSecure');
  await put('enc-unknown-filter', fromLatin(odd), 'enc', 'Encrypted with an unknown security handler (/Filter /AcmeSecure)', 'locked', { seed: 'plain-6p', seedPages: 6 });
}

// ------------------------------------------------------------------ XFA

if (want('xfa')) {
  for (const name of ['form-xfa-static', 'form-xfa-dynamic']) {
    const bytes = await fs.readFile(path.join(seedDir, `${name}.pdf`));
    await put(`xfa-${name}`, bytes, 'xfa', name, 'ok', { seed: name, seedPages: (await PDFDocument.load(bytes)).getPageCount() });
  }
}

// ------------------------------------------------------------------ page tree shapes

if (want('tree')) {
  const pageObj = (parent, contents) => `<< /Type /Page /Parent ${parent} 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contents} 0 R >>`;
  // Deep: 1 catalog, 2 root Pages, 3 font, then a chain of Pages nodes with one page at the bottom.
  for (const depth of [64, 500, 3000]) {
    const bodies = ['<< /Type /Catalog /Pages 2 0 R >>', null, FONT];
    let parent = 2;
    for (let i = 0; i < depth; i += 1) {
      const me = bodies.length + 1;
      bodies.push(`<< /Type /Pages /Parent ${parent} 0 R /Kids [${me + 1} 0 R] /Count 1 >>`);
      parent = me;
    }
    bodies[1] = '<< /Type /Pages /Kids [4 0 R] /Count 1 >>';
    // The last node above points at the page.
    const pageNum = bodies.length + 1;
    bodies[bodies.length - 1] = bodies[bodies.length - 1].replace(/\/Kids \[\d+ 0 R\]/, `/Kids [${pageNum} 0 R]`);
    bodies.push(pageObj(parent, pageNum + 1));
    bodies.push({ dict: '', data: textContent(`Page at depth ${depth}`) });
    await put(`tree-deep-${depth}`, rawPdf(bodies), 'tree', `One page under ${depth} nested /Pages nodes`, depth > 100 ? 'damaged' : 'ok', { seedPages: 1 });
  }
  // Cycles.
  await put('tree-cycle-kids-self', rawPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [2 0 R 4 0 R] /Count 2 >>', FONT, pageObj(2, 5), { dict: '', data: textContent('One page') }]), 'tree', 'Root /Pages lists itself as a kid', 'damaged', { seedPages: 1 });
  await put('tree-cycle-two-nodes', rawPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [6 0 R 4 0 R] /Count 2 >>', FONT, pageObj(2, 5), { dict: '', data: textContent('One page') }, '<< /Type /Pages /Parent 2 0 R /Kids [2 0 R] /Count 1 >>']), 'tree', 'Two /Pages nodes that list each other', 'damaged', { seedPages: 1 });
  await put('tree-page-twice', rawPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [4 0 R 4 0 R 4 0 R] /Count 3 >>', FONT, pageObj(2, 5), { dict: '', data: textContent('Same page three times') }]), 'tree', 'One page object listed three times', 'damaged', { seedPages: 3 });
  await put('tree-count-lies-high', rawPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [4 0 R 6 0 R] /Count 1000 >>', FONT, pageObj(2, 5), { dict: '', data: textContent('Page one') }, pageObj(2, 7), { dict: '', data: textContent('Page two') }]), 'tree', 'Two pages, /Count says 1000', 'damaged', { seedPages: 2 });
  await put('tree-count-lies-low', rawPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [4 0 R 6 0 R] /Count 1 >>', FONT, pageObj(2, 5), { dict: '', data: textContent('Page one') }, pageObj(2, 7), { dict: '', data: textContent('Page two') }]), 'tree', 'Two pages, /Count says 1', 'damaged', { seedPages: 2 });
  await put('tree-kid-missing', rawPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [4 0 R 99 0 R 6 0 R] /Count 3 >>', FONT, pageObj(2, 5), { dict: '', data: textContent('Page one') }, pageObj(2, 7), { dict: '', data: textContent('Page three') }]), 'tree', 'Three kids, the middle one does not exist', 'damaged', { seedPages: 2 });
  await put('tree-kid-not-dict', rawPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [4 0 R 6 0 R] /Count 2 >>', FONT, pageObj(2, 5), { dict: '', data: textContent('Page one') }, '(a string, not a page)']), 'tree', 'A kid that is a string', 'damaged', { seedPages: 1 });
  await put('tree-no-type', rawPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Kids [4 0 R] /Count 1 >>', FONT, pageObj(2, 5).replace('/Type /Page ', ''), { dict: '', data: textContent('No /Type anywhere') }]), 'tree', 'Page tree without /Type entries', 'damaged', { seedPages: 1 });
  await put('tree-pages-not-dict', rawPdf(['<< /Type /Catalog /Pages 2 0 R >>', '[1 2 3]', FONT]), 'tree', 'Catalog /Pages is an array', 'damaged', { seedPages: 0 });
  await put('tree-resources-cycle', rawPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [4 0 R] /Count 1 >>', FONT, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources 6 0 R /Contents 5 0 R >>', { dict: '', data: `${textContent('Resources cycle')} q /X1 Do Q` }, '<< /Font << /F1 3 0 R >> /XObject << /X1 7 0 R >> >>', { dict: '/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Resources 6 0 R', data: '/X1 Do' }]), 'tree', 'A form XObject that draws itself (infinite recursion)', 'damaged', { seedPages: 1 });
  await put('tree-outline-cycle', rawPdf(['<< /Type /Catalog /Pages 2 0 R /Outlines 6 0 R >>', '<< /Type /Pages /Kids [4 0 R] /Count 1 >>', FONT, pageObj(2, 5), { dict: '', data: textContent('Outline cycle') }, '<< /Type /Outlines /First 7 0 R /Last 7 0 R /Count 1 >>', '<< /Title (Loop) /Parent 6 0 R /Next 7 0 R /Prev 7 0 R /First 7 0 R /Dest [4 0 R /Fit] >>']), 'tree', 'Outline item that is its own next and first child', 'ok', { seedPages: 1 });
  await put('tree-ref-self', rawPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [4 0 R] /Count 1 >>', FONT, '<< /Type /Page /Parent 2 0 R /MediaBox 6 0 R /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>', { dict: '', data: textContent('MediaBox loops') }, '6 0 R']), 'tree', 'MediaBox is a reference to itself', 'damaged', { seedPages: 1 });
}

// ------------------------------------------------------------------ odd pages

if (want('page')) {
  const onePage = (box, label, extra = '') => rawPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [4 0 R] /Count 1 >>', FONT, `<< /Type /Page /Parent 2 0 R ${box} /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R ${extra}>>`, { dict: '', data: textContent(label) }]);
  await put('page-huge-200000', onePage('/MediaBox [0 0 200000 200000]', 'Over the maximum'), 'page', 'MediaBox 200000 x 200000 pt (beyond the 14400 limit)', 'ok', { seedPages: 1 });
  await put('page-huge-userunit', onePage('/MediaBox [0 0 14400 14400]', 'UserUnit 75', '/UserUnit 75'), 'page', '14400 pt page with UserUnit 75 (about 15 km wide)', 'ok', { seedPages: 1 });
  await put('page-zero-box', onePage('/MediaBox [0 0 0 0]', 'Zero size'), 'page', 'MediaBox of zero size', 'damaged', { seedPages: 1 });
  await put('page-negative-box', onePage('/MediaBox [0 0 -300 -300]', 'Negative'), 'page', 'MediaBox with negative size', 'ok', { seedPages: 1 });
  await put('page-no-box', onePage('', 'No MediaBox'), 'page', 'Page without a MediaBox anywhere', 'ok', { seedPages: 1 });
  await put('page-box-strings', onePage('/MediaBox [(a) (b) (c) (d)]', 'Strings'), 'page', 'MediaBox made of strings', 'damaged', { seedPages: 1 });
  await put('page-rotate-odd', onePage('/MediaBox [0 0 300 400]', 'Rotate 45', '/Rotate 45'), 'page', 'Rotate 45 (not a multiple of 90)', 'ok', { seedPages: 1 });
  await put('page-rotate-neg', onePage('/MediaBox [0 0 300 400]', 'Rotate -90', '/Rotate -90'), 'page', 'Rotate -90', 'ok', { seedPages: 1 });
  await put('page-contents-not-stream', rawPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [4 0 R] /Count 1 >>', FONT, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 5 0 R >>', '<< /Not /AStream >>']), 'page', 'Page /Contents points at a dictionary', 'damaged', { seedPages: 1 });
  await put('page-contents-array-mixed', rawPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [4 0 R] /Count 1 >>', FONT, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 3 0 R >> >> /Contents [5 0 R 99 0 R 6 0 R] >>', { dict: '', data: textContent('First part') }, '42']), 'page', 'Page /Contents array with a missing object and a number', 'damaged', { seedPages: 1 });
  // Many tiny pages through pdf-lib (a 2,500 and a 6,000 page file).
  for (const count of [2500, 6000]) {
    if (!want('page') && !want('many')) break;
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < count; i += 1) doc.addPage([200, 200]).drawText(`Page ${i + 1} of ${count}`, { x: 20, y: 100, size: 14, font });
    await put(`many-${count}p`, Buffer.from(await doc.save()), 'many', `${count} small pages`, 'ok', { seedPages: count });
  }
}

// ------------------------------------------------------------------ not PDFs

if (want('notpdf')) {
  const plain = seeds[0].original;
  const png = Buffer.from('89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D4944415478DA63F8CFC0F01F0005000201E2A0E7D40000000049454E44AE426082', 'hex');
  await put('notpdf-zero-bytes', Buffer.alloc(0), 'notpdf', 'Zero bytes', 'notPdf');
  await put('notpdf-one-byte', Buffer.from('%'), 'notpdf', 'One byte "%"', 'notPdf');
  await put('notpdf-header-only', Buffer.from('%PDF-1.7\n'), 'notpdf', 'Only the %PDF header', 'damaged');
  await put('notpdf-png', png, 'notpdf', 'A PNG image named .pdf', 'notPdf');
  await put('notpdf-jpeg', Buffer.concat([Buffer.from('FFD8FFE000104A46494600010100000100010000', 'hex'), Buffer.alloc(400, 7), Buffer.from('FFD9', 'hex')]), 'notpdf', 'A JPEG-like file named .pdf', 'notPdf');
  await put('notpdf-zip', Buffer.concat([Buffer.from('504B0304', 'hex'), Buffer.alloc(300, 1)]), 'notpdf', 'A ZIP header (like a .docx) named .pdf', 'notPdf');
  await put('notpdf-text', Buffer.from('Just some text, saved with the wrong extension.\n'.repeat(40)), 'notpdf', 'A text file named .pdf', 'notPdf');
  await put('notpdf-html', Buffer.from('<!doctype html><html><head><title>Download</title></head><body><h1>Your file</h1><p>Click to download.</p></body></html>\n'), 'notpdf', 'An HTML page named .pdf', 'notPdf');
  await put('notpdf-utf16', Buffer.from('﻿%PDF-1.7 not really', 'utf16le'), 'notpdf', 'UTF-16 text that spells %PDF', 'notPdf');
  // A web page that wraps a PDF: header inside the first 1 KB (readers accept it), and past it.
  const wrapShort = Buffer.concat([Buffer.from('<html><body><pre>\n'), plain, Buffer.from('\n</pre></body></html>\n')]);
  await put('notpdf-pdf-in-html-near', wrapShort, 'notpdf', 'plain-6p inside an HTML page, %PDF within the first 1 KB', 'damaged', { seed: 'plain-6p', seedPages: 6 });
  const wrapLong = Buffer.concat([Buffer.from(`<html><head><style>${'body{margin:0}'.repeat(120)}</style></head><body><pre>\n`), plain, Buffer.from('\n</pre></body></html>\n')]);
  await put('notpdf-pdf-in-html-far', wrapLong, 'notpdf', 'plain-6p inside an HTML page, %PDF after the first 1 KB', 'notPdf', { seed: 'plain-6p', seedPages: 6 });
  const b64 = Buffer.from(`<html><body><embed src="data:application/pdf;base64,${plain.toString('base64')}"></body></html>`);
  await put('notpdf-pdf-base64-in-html', b64, 'notpdf', 'plain-6p as a base64 data URL in an HTML page', 'notPdf');
  await put('notpdf-two-pdfs', Buffer.concat([plain, seeds[2].original]), 'notpdf', 'Two PDFs glued together (plain-6p then rotated-mixed-sizes)', 'damaged', { seedPages: seeds[2].pages });
}

// ------------------------------------------------------------------ 500-page files for the memory run

if (wantBig) {
  const { chromium } = await import('playwright');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  const words = 'Private documents deserve tools that never upload them while every page carries ordinary running text for the memory run'.split(' ');
  for (let p = 0; p < 500; p += 1) {
    const page = doc.addPage([595.28, 841.89]);
    page.drawText(`Text-heavy page ${p + 1} of 500`, { x: 48, y: 800, size: 16, font });
    for (let line = 0; line < 60; line += 1) {
      const text = Array.from({ length: 14 }, (_, w) => words[(p * 31 + line * 7 + w) % words.length]).join(' ');
      page.drawText(text, { x: 48, y: 770 - line * 12, size: 9, font });
    }
  }
  await put('big-text-500p', Buffer.from(await doc.save()), 'big', '500 pages of dense text (60 lines each)', 'ok', { seedPages: 500, big: true });

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const img = await PDFDocument.create();
    const imgFont = await img.embedFont(StandardFonts.Helvetica);
    for (let batch = 0; batch < 500; batch += 25) {
      const urls = await page.evaluate(({ from, n }) => {
        const out = [];
        for (let i = from; i < from + n; i += 1) {
          let s = (i + 3) * 2654435761 >>> 0;
          const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
          const c = document.createElement('canvas');
          c.width = 1240; c.height = 1754;
          const g = c.getContext('2d');
          for (let k = 0; k < 140; k += 1) {
            g.fillStyle = `hsl(${Math.floor(rnd() * 360)},${40 + rnd() * 50}%,${30 + rnd() * 50}%)`;
            g.beginPath(); g.arc(rnd() * 1240, rnd() * 1754, 20 + rnd() * 220, 0, Math.PI * 2); g.fill();
          }
          const data = g.getImageData(0, 0, 1240, 1754);
          for (let q = 0; q < data.data.length; q += 4) { const n = (rnd() - 0.5) * 40; data.data[q] += n; data.data[q + 1] += n; data.data[q + 2] += n; }
          g.putImageData(data, 0, 0);
          g.fillStyle = '#000'; g.font = 'bold 64px sans-serif'; g.fillText(`Photo page ${i + 1}`, 80, 120);
          out.push(c.toDataURL('image/jpeg', 0.8));
        }
        return out;
      }, { from: batch, n: 25 });
      for (const [k, url] of urls.entries()) {
        const jpg = await img.embedJpg(Buffer.from(url.split(',')[1], 'base64'));
        const pg = img.addPage([595.28, 841.89]);
        pg.drawImage(jpg, { x: 0, y: 0, width: 595.28, height: 841.89 });
        pg.drawText(`Image-heavy page ${batch + k + 1} of 500`, { x: 40, y: 20, size: 10, font: imgFont, color: rgb(1, 1, 1) });
      }
    }
    await put('big-image-500p', Buffer.from(await img.save()), 'big', '500 pages, each a distinct 1240 x 1754 JPEG photo', 'ok', { seedPages: 500, big: true });
  } finally {
    await browser.close();
  }
}

await fs.writeFile(path.join(outDir, 'manifest.json'), `${JSON.stringify(FILES, null, 1)}\n`);
const byFamily = FILES.reduce((acc, f) => ({ ...acc, [f.family]: (acc[f.family] ?? 0) + 1 }), {});
console.log(`${FILES.length} files in ${path.relative(root, outDir)}:`, byFamily);
