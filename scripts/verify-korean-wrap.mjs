// Korean wraps at the spaces between words, never between two syllables of a word ("작|게"),
// on Home, Tools, Settings and tool screens at 320 and 360 px, with no sideways scroll. Text that
// is meant to break anywhere (file names and status lines, .chef-filename) is left out.
//
//   npm run build && npm run preview -- --port 4173 --strictPort --host 127.0.0.1
//   PDF_CHEF_URL=http://127.0.0.1:4173 npm run test:browser:korean-wrap
//
// QA file only: qa-sample.pdf.
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { root } from './lib/tool-ui.mjs';

const origin = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const qa = resolve(root, 'qa-sample.pdf');
const screens = [['', null], ['tools', null], ['settings', null], ['merge', null], ['split', qa], ['compress', qa], ['watermark', qa], ['protect', qa],
  ['page-numbers', qa], ['rotate', qa], ['ocr', qa], ['make-fillable', qa], ['pdf-to-word', qa], ['remove-metadata', qa]];
const browser = await chromium.launch();
const failures = [];
for (const width of [320, 360]) for (const [route, file] of screens) {
  const context = await browser.newContext({ viewport: { width, height: 800 }, serviceWorkers: 'block' });
  await context.route('**/*', (r) => (r.request().url().startsWith(origin) ? r.continue() : r.abort()));
  await context.addInitScript(() => {
    localStorage.setItem('pdfchef.locale.v1', 'ko-KR');
    localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({ onboardingComplete: true, keepLocalHistory: false, autoDownload: false }));
    sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
  });
  const page = await context.newPage();
  await page.goto(`${origin}/${route}`, { waitUntil: 'networkidle' });
  if (file) { await page.locator('input[type=file]').first().setInputFiles(file); await page.waitForTimeout(2500); }
  const r = await page.evaluate(() => {
    const hangul = /[가-힣]/; const found = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.data; const el = node.parentElement;
      if (!hangul.test(text) || !el || !el.getClientRects().length || el.closest('.chef-filename')) continue;
      const range = document.createRange(); let lastTop = null;
      for (let i = 0; i < text.length; i += 1) {
        range.setStart(node, i); range.setEnd(node, i + 1);
        const rect = range.getClientRects()[0]; if (!rect || !rect.width) continue;
        if (lastTop !== null && rect.top > lastTop + 2 && i > 0 && hangul.test(text[i]) && hangul.test(text[i - 1])) found.push(`${text.slice(Math.max(0, i - 6), i)}|${text.slice(i, i + 6)}`);
        lastTop = rect.top;
      }
    }
    return { found, overflow: document.documentElement.scrollWidth > innerWidth };
  });
  if (r.found.length) failures.push(`/${route} at ${width}: ${r.found.length} break(s) inside a word: ${r.found.slice(0, 3).join('  ')}`);
  if (r.overflow) failures.push(`/${route} at ${width}: the page scrolls sideways`);
  await context.close();
}
await browser.close();
if (failures.length) {
  console.error(`FAIL ${failures.length}\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`PASS: Korean wraps between words on ${screens.length} screens at 320 and 360, no sideways scroll`);
