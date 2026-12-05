// A phone on its side with the keyboard up (Android 2.5.0 review, 3 Dec 2026): Watermark's text card
// stays whole between the top of the screen and the keyboard, and the field being typed in shows.
// Android makes the window shorter while the keyboard is up; this check does the same, and draws
// a 24 px status bar over the page (the app runs edge to edge, so the page reads it as the safe area).
//   PDF_CHEF_URL=http://127.0.0.1:4173 node tests/browser/landscapeKeyboardCard.mjs [--shots=dir]
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { loadFixture, newContext, qaPdf } from '../../scripts/lib/tool-ui.mjs';

const origin = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const shots = resolve(process.argv.find((arg) => arg.startsWith('--shots='))?.split('=')[1] ?? 'output/web/landscape-keyboard');
await mkdir(shots, { recursive: true });

// Gboard in landscape covers about 62% of the screen's height (the review's 932×430 capture).
const sizes = [{ width: 784, height: 360 }, { width: 932, height: 430 }];
const browser = await chromium.launch({ headless: true });
let failures = 0;

for (const size of sizes) {
  const name = `${size.width}x${size.height}`;
  const context = await newContext(browser, { ...size, phone: true });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 24, topMax: 24 } });
  try {
    await loadFixture(page, '/watermark', [qaPdf], { origin });
    const slot = page.locator('[aria-haspopup="dialog"][aria-controls]:visible').and(page.getByRole('button', { name: /^Watermark text,/ })).first();
    await slot.click();
    const card = page.locator(`[id="${await slot.getAttribute('aria-controls')}"]`);
    const field = card.getByRole('textbox').first();
    await field.click();
    const room = size.height - Math.round(size.height * 0.62);
    await page.setViewportSize({ width: size.width, height: room });
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-chef-keyboard'), null, { timeout: 3000 });
    await page.waitForTimeout(400);
    await field.pressSequentially('QA');
    await page.waitForTimeout(200);
    const out = await page.evaluate(([cardId]) => {
      const box = (node) => { const r = node.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom) }; };
      const node = document.getElementById(cardId);
      const head = node.querySelector('.tk-pop-head');
      const input = node.querySelector('input');
      // The card's layer keeps a gap at the top for the status bar (12 px plus the safe area): the
      // card's top edge must stay below it.
      const layer = node.closest('.tk-scrim');
      const ceiling = Math.round(layer.getBoundingClientRect().top + parseFloat(getComputedStyle(layer).paddingTop));
      return { screen: window.innerHeight, ceiling, card: box(node), head: box(head), field: box(input), focused: document.activeElement === input };
    }, [await slot.getAttribute('aria-controls')]);
    await page.screenshot({ path: `${shots}/watermark-text-${name}-keyboard.png` });
    const problems = [];
    if (out.card.top < out.ceiling) problems.push(`card top ${out.card.top} is above the status bar gap (${out.ceiling})`);
    if (out.card.bottom > out.screen) problems.push(`card bottom ${out.card.bottom} is under the keyboard (${out.screen})`);
    if (out.head.top < 0) problems.push('the title and Close are off the screen');
    if (out.field.top < out.card.top || out.field.bottom > Math.min(out.card.bottom, out.screen)) problems.push(`field ${out.field.top}-${out.field.bottom} is cut (card ${out.card.top}-${out.card.bottom})`);
    if (!out.focused) problems.push('the field lost the focus');
    if (await field.inputValue() !== 'CONFIDENTIALQA') problems.push(`typed text: ${await field.inputValue()}`);
    if (problems.length) throw new Error(problems.join('; '));
    console.log(`PASS ${name} with the keyboard up (window ${room} px): card ${out.card.top}-${out.card.bottom}, field ${out.field.top}-${out.field.bottom}`);
  } catch (error) {
    failures += 1;
    console.log(`FAIL ${name}: ${String(error?.message ?? error).split('\n')[0]}`);
  } finally {
    await context.close();
  }
}

await browser.close();
console.log(failures ? `${failures} check(s) failed` : 'landscape keyboard card: all checks passed');
process.exit(failures ? 1 : 0);
