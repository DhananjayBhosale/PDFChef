// Make Fillable's field detector, end to end in Chromium:
//   prompt (size) → Download (progress) → detection → suggested boxes → a second run offline uses
//   the stored copy (no prompt, no request) → Settings removes it → "Basic detection" uses the
//   heuristic and downloads nothing.
// The model files are served from output/models/ (git-ignored; see output/models/README.md) in place
// of https://pdfchef.dhananjaytech.app/models/, with the same CORS header the site sends.
//
//   PDF_CHEF_DIST_DIR=<dir> npm run build && npm run preview -- --port 4291 --strictPort --host 127.0.0.1
//   PDF_CHEF_URL=http://127.0.0.1:4291 npm run test:browser:make-fillable-model
//
// QA files only: tests/fixtures/forms/qa-drawn-form.pdf, and the public IRS W-9 from the research
// corpus when it is on this machine. Screenshots: output/web/fillable-model-2026-12-18/shots/.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { root } from './lib/tool-ui.mjs';

const origin = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4291';
const MODEL_HOST = 'https://pdfchef.dhananjaytech.app/models/';
const modelSource = readFileSync(resolve(root, 'services/formFieldModel.ts'), 'utf8');
const hosted = [...modelSource.matchAll(/path: '([^']+)'/g)].map((m) => m[1]);
const shots = resolve(root, 'output/web/fillable-model-2026-12-18/shots');
mkdirSync(shots, { recursive: true });
for (const name of hosted) if (!existsSync(resolve(root, 'output/models', name))) { console.error(`missing output/models/${name}`); process.exit(1); }
const qaForm = resolve(root, 'tests/fixtures/forms/qa-drawn-form.pdf');
const w9 = resolve(root, 'output/web/fillable-detect-2026-12-18/corpus/flat/irs-w9.pdf');
const sample = existsSync(w9) ? w9 : qaForm;

const failures = [];
const check = (ok, message) => { if (!ok) failures.push(message); console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`); };

const browser = await chromium.launch();
// The offline app shell is on, as on the website, so the second run can load its code offline. (The
// Android and iOS apps have no service worker: their code is packaged, and the detector is stored.)
const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'allow' });
const requests = [];
let holdModel = 0;
await context.route(`${MODEL_HOST}**`, async (route) => {
  const name = new URL(route.request().url()).pathname.split('/').pop();
  requests.push(name);
  if (!hosted.includes(name)) return route.fulfill({ status: 404 });
  if (name.startsWith('ffdetr') && holdModel) await new Promise((done) => setTimeout(done, holdModel));
  return route.fulfill({ status: 200, body: readFileSync(resolve(root, 'output/models', name)), headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' } });
});
await context.route('**/*', (route) => {
  const url = route.request().url();
  return url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:') ? route.continue() : route.fallback();
});
await context.addInitScript(() => {
  localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({ onboardingComplete: true, keepLocalHistory: false, autoDownload: false }));
  sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
});

const open = async (file) => {
  const page = await context.newPage();
  page.on('pageerror', (error) => failures.push(`page error: ${error.message}`));
  await page.goto(`${origin}/make-fillable`, { waitUntil: 'networkidle' });
  await page.locator('input[type=file]').first().setInputFiles(file);
  await page.getByRole('button', { name: 'Detect fields' }).first().waitFor({ timeout: 60_000 });
  return page;
};
const suggested = (page) => page.locator('button[aria-label^="Suggested"]');
const waitForResult = (page) => page.getByText(/suggested \d+ box/i).first().waitFor({ timeout: 240_000 });

// 1. First Detect: the prompt, then the download with progress, then the boxes.
let page = await open(sample);
await page.getByRole('button', { name: 'Detect fields' }).first().click();
const prompt = page.getByRole('dialog', { name: 'Download the field detector?' });
await prompt.waitFor({ timeout: 10_000 });
check(/27[.,]7\sMB, kept on this device for offline use\./.test(await prompt.innerText()), 'the prompt states the download size and that it stays on the device');
await page.waitForTimeout(800); // the sheet's entrance
await page.screenshot({ path: resolve(shots, '1-prompt.png') });
holdModel = 4000;
await prompt.getByRole('button', { name: 'Download' }).click();
await page.getByText('Downloading the field detector…').waitFor({ timeout: 10_000 });
await page.waitForFunction(() => /of 27/.test(document.querySelector('.tk-progress-detail')?.textContent ?? ''), null, { timeout: 15_000 });
const bar = Number(await page.locator('[role=progressbar]').first().getAttribute('aria-valuenow'));
check(bar > 0 && bar < 100, `download progress is shown part way (${bar}%, "${await page.locator('.tk-progress-detail').first().innerText()}")`);
check(await page.getByRole('button', { name: 'Cancel' }).isVisible(), 'the download can be canceled');
await page.screenshot({ path: resolve(shots, '2-progress.png') });
holdModel = 0;
const started = Date.now();
await waitForResult(page);
const firstMs = Date.now() - started;
const firstCount = await suggested(page).count();
const line = await page.getByText(/suggested \d+ box/i).first().innerText();
check(firstCount > 5 && !/^Basic/.test(line), `the detector suggested boxes on page 1 (${firstCount}); "${line}"`);
check(requests.filter((r) => r.startsWith('ffdetr')).length === 1 && requests.filter((r) => r.startsWith('ort-wasm')).length === 1, `each file was downloaded once (${requests.join(', ')})`);
const stored = await page.evaluate(async () => (await caches.has('pdf-chef-models-v1')) && (await (await caches.open('pdf-chef-models-v1')).keys()).length);
check(stored === 2, `both files are in the pdf-chef-models-v1 cache (${stored})`);
await page.screenshot({ path: resolve(shots, '3-detected.png') });
console.log(`first Detect after download: ${firstMs} ms`);
await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
await page.close();

// 2. A second run offline: no prompt, no request, boxes from the stored copy.
const before = requests.length;
page = await open(qaForm);
await context.setOffline(true);
await page.getByRole('button', { name: 'Detect fields' }).first().click();
await waitForResult(page);
check(await page.getByRole('dialog').count() === 0, 'no prompt once the detector is stored');
check(requests.length === before, 'offline second run made no download request');
const offlineCount = await suggested(page).count();
const offlineLine = await page.getByText(/suggested \d+ box/i).first().innerText();
check(offlineCount > 0 && !/^Basic/.test(offlineLine), `offline run used the stored detector (${offlineCount} boxes; "${offlineLine}")`);
await page.screenshot({ path: resolve(shots, '4-offline-qa-form.png') });
await context.setOffline(false);
await page.close();

// 3. Settings removes it.
page = await context.newPage();
await page.goto(`${origin}/settings`, { waitUntil: 'networkidle' });
const row = page.getByText('Field detector', { exact: true });
await row.waitFor({ timeout: 10_000 });
await page.screenshot({ path: resolve(shots, '5-settings.png'), fullPage: true });
await page.getByRole('button', { name: 'Remove', exact: true }).first().click();
const confirm = page.getByRole('dialog', { name: 'Remove the field detector?' });
await confirm.getByRole('button', { name: 'Remove', exact: true }).click();
await page.getByText('Field detector removed.').waitFor({ timeout: 10_000 });
check(await page.getByText('Field detector', { exact: true }).count() === 0, 'the Settings row goes once the detector is removed');
check(!(await page.evaluate(() => caches.has('pdf-chef-models-v1'))), 'the pdf-chef-models-v1 cache is deleted');
await page.close();

// 4. "Basic detection": the heuristic, nothing downloaded; asked again only after a new visit.
const beforeBasic = requests.length;
page = await open(qaForm);
await page.getByRole('button', { name: 'Detect fields' }).first().click();
await page.getByRole('dialog', { name: 'Download the field detector?' }).getByRole('button', { name: 'Basic detection' }).click();
await page.getByText(/(suggested \d+ box|No fields found)/i).first().waitFor({ timeout: 60_000 });
check(requests.length === beforeBasic, 'basic detection downloads nothing');
const basicLine = await page.getByText(/(suggested \d+ box|No fields found)/i).first().innerText();
check(!/^Basic/.test(basicLine), `basic detection by choice says the usual line ("${basicLine}")`);
await page.getByRole('button', { name: /Delete / }).first().waitFor({ timeout: 5_000 }).catch(() => undefined);
await page.close();

// 5. The prompt on a phone.
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: 'block', isMobile: true, hasTouch: true });
await phone.addInitScript(() => {
  localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({ onboardingComplete: true, keepLocalHistory: false, autoDownload: false }));
  sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
});
page = await phone.newPage();
await page.goto(`${origin}/make-fillable`, { waitUntil: 'networkidle' });
await page.locator('input[type=file]').first().setInputFiles(qaForm);
await page.getByRole('button', { name: 'Detect fields' }).first().click();
const phonePrompt = page.getByRole('dialog', { name: 'Download the field detector?' });
await phonePrompt.waitFor({ timeout: 10_000 });
const fits = await phonePrompt.evaluate((el) => el.scrollWidth <= document.documentElement.clientWidth);
check(fits, 'the prompt fits a 390 px phone');
await page.waitForTimeout(800);
await page.screenshot({ path: resolve(shots, '6-prompt-phone.png') });
await phone.close();

await browser.close();
if (failures.length) {
  console.error(`FAIL ${failures.length}\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('PASS: prompt, download with progress, detection, offline second run, Settings removal and basic detection');
