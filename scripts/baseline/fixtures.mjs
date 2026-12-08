// Generates the three baseline PDFs (small, large, scanned) deterministically, so a
// "before" and an "after" run measure exactly the same bytes without committing large files.
//
//   node scripts/baseline/fixtures.mjs [outDir]     (default output/baseline/fixtures)
//
// small.pdf    the repository's qa-sample.pdf (3 text pages, 1.5 KB)
// large.pdf    150 A4 pages of text, 30 of them carrying a unique 2000x1500 photo-like JPEG
// scanned.pdf  4 A4 pages that are only images of printed text (150 dpi, slight skew, paper noise)
//
// The images are drawn by Chromium's canvas (Playwright), because Node has no canvas;
// every random value comes from a seeded generator, so the output is the same on every run.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const outDir = path.resolve(process.argv[2] || path.join(root, 'output/baseline/fixtures'));

const LOREM = (
  'Private documents deserve tools that never upload them. This page is part of a benchmark ' +
  'fixture: it carries ordinary paragraphs of running text so that rendering, text extraction, ' +
  'search and compression all have realistic work to do. Contracts, invoices, statements and ' +
  'reports look much like this, with headings, numbered clauses and long lines that wrap. ' +
  'The quick brown fox jumps over the lazy dog, 0123456789, and the totals add up to 4,218.75. '
);

function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

async function drawImages(browser) {
  const page = await browser.newPage();
  // Photos: smooth gradients plus seeded noise, so JPEG cannot shrink them to nothing.
  const photos = await page.evaluate(async () => {
    const out = [];
    for (let i = 0; i < 30; i += 1) {
      let s = (i + 1) * 2654435761 >>> 0;
      const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
      const c = document.createElement('canvas');
      c.width = 2000; c.height = 1500;
      const g = c.getContext('2d');
      const grad = g.createLinearGradient(0, 0, c.width, c.height);
      grad.addColorStop(0, `hsl(${Math.floor(rnd() * 360)} 55% 55%)`);
      grad.addColorStop(1, `hsl(${Math.floor(rnd() * 360)} 45% 35%)`);
      g.fillStyle = grad; g.fillRect(0, 0, c.width, c.height);
      for (let k = 0; k < 140; k += 1) {
        g.fillStyle = `hsla(${Math.floor(rnd() * 360)} 60% ${30 + rnd() * 50}% / ${0.15 + rnd() * 0.5})`;
        g.beginPath();
        g.ellipse(rnd() * c.width, rnd() * c.height, 20 + rnd() * 260, 20 + rnd() * 200, rnd() * 3.14, 0, Math.PI * 2);
        g.fill();
      }
      const img = g.getImageData(0, 0, c.width, c.height);
      for (let p = 0; p < img.data.length; p += 4) {
        const n = (rnd() - 0.5) * 38;
        img.data[p] += n; img.data[p + 1] += n; img.data[p + 2] += n;
      }
      g.putImageData(img, 0, 0);
      out.push(c.toDataURL('image/jpeg', 0.9));
    }
    return out;
  });

  // Scans: printed text at 150 dpi, rotated slightly, on grey speckled paper.
  const scans = await page.evaluate(async (lorem) => {
    const out = [];
    for (let i = 0; i < 4; i += 1) {
      let s = (i + 101) * 2246822519 >>> 0;
      const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
      const c = document.createElement('canvas');
      c.width = 1240; c.height = 1754;
      const g = c.getContext('2d');
      g.fillStyle = '#f3f1ec'; g.fillRect(0, 0, c.width, c.height);
      g.save();
      g.translate(c.width / 2, c.height / 2);
      g.rotate(((i % 2 ? 1 : -1) * (0.4 + i * 0.15) * Math.PI) / 180);
      g.translate(-c.width / 2, -c.height / 2);
      g.fillStyle = '#1d1d1f';
      g.font = 'bold 34px Georgia, serif';
      g.fillText(`Section ${i + 1}: Terms of the agreement`, 110, 150);
      g.font = '23px Georgia, serif';
      const words = (lorem + lorem + lorem + lorem + lorem).split(' ');
      let y = 220; let line = '';
      for (const word of words) {
        const next = line ? `${line} ${word}` : word;
        if (g.measureText(next).width > 1020) {
          g.fillText(line, 110, y); y += 36; line = word;
          if (y > 1640) break;
        } else line = next;
      }
      g.restore();
      const img = g.getImageData(0, 0, c.width, c.height);
      for (let p = 0; p < img.data.length; p += 4) {
        const n = (rnd() - 0.5) * 30 + (rnd() < 0.002 ? -120 : 0);
        const v = Math.max(0, Math.min(255, (img.data[p] + img.data[p + 1] + img.data[p + 2]) / 3 + n));
        img.data[p] = v; img.data[p + 1] = v; img.data[p + 2] = v;
      }
      g.putImageData(img, 0, 0);
      out.push(c.toDataURL('image/jpeg', 0.75));
    }
    return out;
  }, LOREM);
  await page.close();
  const decode = (url) => Buffer.from(url.split(',')[1], 'base64');
  return { photos: photos.map(decode), scans: scans.map(decode) };
}

async function makeLarge(photos) {
  const doc = await PDFDocument.create();
  doc.setTitle('Baseline large fixture');
  doc.setProducer('PDF Chef baseline fixtures');
  doc.setCreationDate(new Date('2026-12-08T00:00:00Z'));
  doc.setModificationDate(new Date('2026-12-08T00:00:00Z'));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const embedded = [];
  for (const bytes of photos) embedded.push(await doc.embedJpg(bytes));
  const rnd = seeded(7);
  for (let i = 0; i < 150; i += 1) {
    const page = doc.addPage([595.28, 841.89]);
    page.drawText(`Chapter ${Math.floor(i / 10) + 1}, page ${i + 1}`, { x: 56, y: 790, size: 18, font: bold });
    let y = 760;
    const hasPhoto = i % 5 === 2;
    if (hasPhoto) {
      const image = embedded[Math.floor(i / 5)];
      page.drawImage(image, { x: 56, y: 400, width: 483, height: 362.25 });
      y = 380;
    }
    const words = (LOREM + LOREM + LOREM + LOREM).split(' ');
    let line = '';
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, 11) > 483) {
        page.drawText(line, { x: 56, y, size: 11, font, color: rgb(0.1, 0.1, 0.12) });
        y -= 15; line = word;
        if (y < 60) break;
      } else line = next;
    }
    page.drawText(String(Math.floor(rnd() * 1e6)), { x: 500, y: 30, size: 8, font });
  }
  return doc.save({ useObjectStreams: true });
}

async function makeScanned(scans) {
  const doc = await PDFDocument.create();
  doc.setTitle('Baseline scanned fixture');
  doc.setProducer('PDF Chef baseline fixtures');
  doc.setCreationDate(new Date('2026-12-08T00:00:00Z'));
  doc.setModificationDate(new Date('2026-12-08T00:00:00Z'));
  for (const bytes of scans) {
    const image = await doc.embedJpg(bytes);
    const page = doc.addPage([595.28, 841.89]);
    page.drawImage(image, { x: 0, y: 0, width: 595.28, height: 841.89 });
  }
  return doc.save({ useObjectStreams: true });
}

await fs.mkdir(outDir, { recursive: true });
const browser = await chromium.launch();
try {
  const { photos, scans } = await drawImages(browser);
  const large = await makeLarge(photos);
  const scanned = await makeScanned(scans);
  await fs.copyFile(path.join(root, 'qa-sample.pdf'), path.join(outDir, 'small.pdf'));
  await fs.writeFile(path.join(outDir, 'large.pdf'), large);
  await fs.writeFile(path.join(outDir, 'scanned.pdf'), scanned);
  for (const name of ['small.pdf', 'large.pdf', 'scanned.pdf']) {
    const { size } = await fs.stat(path.join(outDir, name));
    console.log(`${name.padEnd(12)} ${(size / 1024).toFixed(1).padStart(9)} KB`);
  }
} finally {
  await browser.close();
}
