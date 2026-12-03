// Website: a result renamed from its sheet is renamed in Recent too, whether Recent kept it by the
// setting or by "Keep in Recent" (iOS review I12-08; 3 Dec 2026). QA files only.
//   PDF_CHEF_URL=http://127.0.0.1:4173 node tests/browser/renameKeptResult.mjs
import { chromium } from 'playwright';
import { newContext, loadFixture, openResultSheet, qaPdf, fixtureFiles, ensureFixtures } from '../../scripts/lib/tool-ui.mjs';
const origin = process.env.PDF_CHEF_URL ?? 'http://127.0.0.1:4173';
await ensureFixtures(chromium);
const browser = await chromium.launch();
let failed = 0;
for (const keep of [true, false]) {
  const context = await newContext(browser, { width: 1440, height: 900, phone: false }, { keepLocalHistory: keep, autoDownload: false });
  const page = await context.newPage();
  await loadFixture(page, '/merge', [qaPdf, fixtureFiles.fillable], { origin });
  await page.getByRole('button', { name: /^Save the combined PDF$/ }).click();
  const sheet = await openResultSheet(page);
  if (!keep) {
    await sheet.getByRole('button', { name: 'Keep in Recent' }).click();
    await page.waitForTimeout(500);
  }
  await sheet.getByRole('button', { name: 'Rename', exact: true }).click();
  const field = page.locator('#output-rename');
  await field.fill('R14');
  await field.press('Enter');
  await page.waitForTimeout(800);
  const names = await page.evaluate(() => new Promise((resolve) => {
    const open = indexedDB.open('pdfchef-local-workspace');
    open.onsuccess = () => {
      const db = open.result;
      const stores = [...db.objectStoreNames];
      const store = 'outputs';
      const req = db.transaction(store).objectStore(store).getAll();
      req.onsuccess = () => resolve(req.result.map((r) => `${r.filename} · ${r.toolPath}`));
    };
    open.onerror = () => resolve(['no db']);
  }));
  const ok = names.length === 1 && names[0].startsWith('R14.pdf');
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${keep ? 'kept by the setting' : 'kept by Keep in Recent'}: Recent holds ${JSON.stringify(names)}`);
  await context.close();
}
await browser.close();
process.exit(failed ? 1 : 0);
