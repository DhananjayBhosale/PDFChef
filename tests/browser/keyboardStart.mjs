// A tool opened by its address: the keyboard starts at the tool, not in the header; "Skip to content"
// goes there too; Recent and Settings are in the header from 768 px. No file is needed.
//   PDF_CHEF_URL=http://127.0.0.1:4173 node tests/browser/keyboardStart.mjs
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { newContext } from '../../scripts/lib/tool-ui.mjs';

const origin = process.env.PDF_CHEF_URL ?? 'http://127.0.0.1:4173';
const browser = await chromium.launch();
try {
  for (const width of [768, 1024, 1440]) {
    const context = await newContext(browser, { width, height: 860, phone: false });
    const page = await context.newPage();
    await page.goto(`${origin}/merge`, { waitUntil: 'networkidle' });
    const atTool = () => page.evaluate(() => document.activeElement?.hasAttribute('data-skip-target') ?? false);
    const links = await page.locator('header a.tk-navlink:visible, .tk-top a.tk-navlink:visible').evaluateAll((all) => all.map((link) => link.getAttribute('href')));
    assert.deepEqual(links, ['/recent', '/settings'], `the header at ${width} px`);
    if (width >= 1024) {
      assert.ok(await atTool(), `the keyboard starts at the tool at ${width} px`);
      await page.keyboard.press('Tab');
      assert.ok(await page.evaluate(() => Boolean(document.activeElement?.closest('[data-skip-target]'))), 'the first Tab stays in the tool');
    }
    await page.evaluate(() => document.activeElement?.blur());
    await page.getByRole('link', { name: 'Skip to content' }).focus();
    await page.keyboard.press('Enter');
    assert.ok(await atTool(), `"Skip to content" lands in the tool at ${width} px`);
    console.log(`PASS ${width} px`);
    await context.close();
  }
} finally {
  await browser.close();
}
