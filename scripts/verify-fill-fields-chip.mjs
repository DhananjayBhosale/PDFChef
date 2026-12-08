// Make Fillable on a phone: the fields chip beside the pager shows its whole label in every
// language at 360 and 390 px, and its name still says which page (the pager shows it too).
//
//   npm run build && npm run preview -- --port 4173 --strictPort --host 127.0.0.1
//   PDF_CHEF_URL=http://127.0.0.1:4173 npm run test:browser:fill-chip
//
// QA file only: qa-sample.pdf.
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { root } from './lib/tool-ui.mjs';

const origin = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const locales = ['en-US', ...readdirSync(resolve(root, 'services/i18n/locales')).filter((f) => f.endsWith('.ts')).map((f) => f.slice(0, -3))];
const browser = await chromium.launch();
const failures = [];
let checked = 0;
for (const width of [360, 390]) {
  const context = await browser.newContext({ viewport: { width, height: 800 }, serviceWorkers: 'block' });
  await context.route('**/*', (r) => (r.request().url().startsWith(origin) ? r.continue() : r.abort()));
  for (const locale of locales) {
    await context.clearCookies();
    const page = await context.newPage();
    await page.addInitScript((locale) => {
      localStorage.setItem('pdfchef.locale.v1', locale);
      localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({ onboardingComplete: true, keepLocalHistory: false, autoDownload: false }));
      sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
    }, locale);
    await page.goto(origin + '/make-fillable', { waitUntil: 'networkidle' });
    await page.locator('input[type=file]').first().setInputFiles(resolve(root, 'qa-sample.pdf'));
    const chip = page.locator('.tk-fill-toolbar .tk-chip');
    await chip.waitFor({ timeout: 30_000 });
    await page.waitForTimeout(500);
    const r = await chip.evaluate((el) => { const label = el.querySelector('.truncate'); return { text: label.textContent.trim(), cut: label.scrollWidth > label.clientWidth + 1, name: el.getAttribute('aria-label') ?? '' }; });
    checked += 1;
    if (r.cut) failures.push(`${locale} at ${width}: "${r.text}" is cut`);
    // Its name holds the visible word (label in name) and the page number (1, or Arabic-Indic ١).
    if (!/[1١]/.test(r.name) || !r.name.toLowerCase().includes(r.text.toLowerCase())) failures.push(`${locale} at ${width}: the chip's name "${r.name}" does not hold "${r.text}" and the page`);
    await page.close();
  }
  await context.close();
}
await browser.close();
if (failures.length) {
  console.error(`FAIL ${failures.length} of ${checked}\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`PASS: the fields chip is whole in ${locales.length} languages at 360 and 390 (${checked} screens), and its name keeps the page`);
