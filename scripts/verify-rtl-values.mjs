// Arabic (right to left) screens: a Latin metadata value reads from its start, an empty box keeps
// the screen's direction, Crop's page arrows point the way the pages go, and the number that Page
// Numbers shows on the page stands in its box.
//
//   npm run build && npm run preview -- --port 4173 --strictPort --host 127.0.0.1
//   PDF_CHEF_URL=http://127.0.0.1:4173 npm run test:browser:rtl-values
//
// QA file only: qa-sample.pdf (its Producer is "pdf-lib (https://github.com/Hopding/pdf-lib)").
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { root } from './lib/tool-ui.mjs';

const origin = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const qa = resolve(root, 'qa-sample.pdf');
const browser = await chromium.launch();
const failures = [];
const expect = (condition, message) => { if (!condition) failures.push(message); };

async function open(width, route) {
  const context = await browser.newContext({ viewport: { width, height: 800 }, serviceWorkers: 'block' });
  await context.route('**/*', (r) => (r.request().url().startsWith(origin) ? r.continue() : r.abort()));
  await context.addInitScript(() => {
    localStorage.setItem('pdfchef.locale.v1', 'ar-SA');
    localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({ onboardingComplete: true, keepLocalHistory: false, autoDownload: false }));
    sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
  });
  const page = await context.newPage();
  await page.goto(`${origin}${route}`, { waitUntil: 'networkidle' });
  await page.locator('input[type=file]').first().setInputFiles(qa);
  return { context, page };
}

for (const width of [360, 1280]) {
  {
    const { context, page } = await open(width, '/metadata');
    await page.waitForFunction(() => [...document.querySelectorAll('.tk-form input')].some((i) => i.value.includes('pdf-lib')), null, { timeout: 30_000 });
    const boxes = await page.evaluate(() => [...document.querySelectorAll('.tk-form input')].map((i) => ({ id: i.id, value: i.value, direction: getComputedStyle(i).direction })));
    const latin = boxes.find((b) => b.value.includes('pdf-lib'));
    expect(latin.direction === 'ltr', `/metadata at ${width}: "${latin.value}" (${latin.id}) is set ${latin.direction}`);
    const empty = boxes.filter((b) => !b.value);
    expect(empty.length > 0 && empty.every((b) => b.direction === 'rtl'), `/metadata at ${width}: an empty box is not right to left`);
    await context.close();
  }
  {
    const { context, page } = await open(width, '/crop');
    await page.locator('.tk-pager').first().waitFor({ timeout: 30_000 });
    // In Arabic, Previous sits on the right and points right; Next sits on the left and points left.
    const arrows = await page.evaluate(() => [...document.querySelectorAll('.tk-pager button')].map((b) => {
      const svg = b.querySelector('svg'); if (!svg) return null;
      const box = b.getBoundingClientRect(); const flipped = new DOMMatrix(getComputedStyle(svg).transform).a < 0;
      const right = svg.classList.contains('lucide-chevron-right') !== flipped;
      return { x: box.x, points: right ? 'right' : 'left' };
    }).filter(Boolean));
    expect(arrows.length === 2, `/crop at ${width}: ${arrows.length} pager arrows`);
    if (arrows.length === 2) {
      const [first, second] = arrows; // Previous, then Next, in page order
      expect(first.x > second.x && first.points === 'right' && second.points === 'left', `/crop at ${width}: arrows ${JSON.stringify(arrows)}`);
    }
    await context.close();
  }
  {
    const { context, page } = await open(width, '/page-numbers');
    await page.locator('.tk-pn-resize').waitFor({ timeout: 30_000 });
    // A PDF page is not mirrored: the number stands in the middle of its box, the handle at the box's right end.
    const at = await page.evaluate(() => {
      const middle = (node) => { const box = node.getBoundingClientRect(); return box.x + box.width / 2; };
      const handle = document.querySelector('.tk-pn-resize'); const box = handle.parentElement;
      return { text: middle(box.parentElement.querySelector('svg text')), box: middle(box), half: box.getBoundingClientRect().width / 2, handle: middle(handle) };
    });
    expect(Math.abs(at.text - at.box) < 3, `/page-numbers at ${width}: the number is ${Math.round(at.text - at.box)} px from the middle of its box`);
    expect(at.handle > at.box + at.half - 4, `/page-numbers at ${width}: the handle is not at the right end of the box`);
    await context.close();
  }
}
await browser.close();
if (failures.length) {
  console.error(`FAIL ${failures.length}\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('PASS: Arabic metadata values read from their start, empty boxes stay right to left, Crop arrows mirror, the page number stays in its box (360, 1280)');
