// What a person waits for in a tool, measured end to end on the built site.
//
//   SCREENS_URL=http://127.0.0.1:4173 node scripts/baseline/tool-flows.mjs --label before [--runs 3] [--cpu 4] [--tools rotate,split]
//
// For each tool and fixture (small, large): open the route, choose the file through the file input,
// then time from that moment to
//   ready    the main action (button[data-run]) is enabled, or the reader shows its first page
//   preview  the first page picture (img or canvas inside main) has been drawn
//   result   after pressing the main action, the result strip's "More actions" button appears
// on a 360×800 phone profile with a 4× CPU slowdown (files are local, so no network throttling).
// Output: output/baseline/flows-<label>.json
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { root, settingsKey, qaPdf } from '../lib/tool-ui.mjs';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const baseUrl = process.env.SCREENS_URL || 'http://127.0.0.1:4173';
const label = arg('label', 'baseline');
const runs = Number(arg('runs', '3'));
const cpu = Number(arg('cpu', '4'));
const fixtures = {
  small: qaPdf,
  large: path.join(root, 'output/baseline/fixtures/large.pdf'),
};
const TOOLS = [
  { id: 'rotate', route: '/rotate', result: true },
  { id: 'split', route: '/split', result: true },
  { id: 'compress', route: '/compress', result: true },
  { id: 'watermark', route: '/watermark', result: true },
  { id: 'pdf-to-jpg', route: '/pdf-to-jpg', result: false },
  { id: 'view', route: '/view', result: false },
  { id: 'edit', route: '/edit', result: false },
];
const only = arg('tools', '').split(',').filter(Boolean);

const median = (values) => {
  const v = values.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2);
};

async function once(browser, tool, fixture) {
  const context = await browser.newContext({
    viewport: { width: 360, height: 800 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    serviceWorkers: 'block', reducedMotion: 'reduce', acceptDownloads: true,
  });
  await context.addInitScript((key) => {
    localStorage.setItem(key, JSON.stringify({ onboardingComplete: true, keepLocalHistory: false, autoDownload: false, confirmLargeJobs: false }));
    sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
  }, settingsKey);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await page.goto(new URL(tool.route, baseUrl).toString(), { waitUntil: 'load' });
  await page.locator('input[type=file]').first().waitFor({ state: 'attached', timeout: 30000 });
  await page.waitForLoadState('networkidle').catch(() => {});
  if (cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  // Stamp the moment the file is handed over and watch for the first drawn page in the page itself.
  await page.evaluate(() => {
    window.__flow = { start: 0, ready: null, preview: null };
    const drawn = () => {
      for (const img of document.querySelectorAll('main img')) {
        if (img.complete && img.naturalWidth > 32 && img.getBoundingClientRect().width > 32) return true;
      }
      for (const canvas of document.querySelectorAll('main canvas')) {
        if (canvas.width > 32 && canvas.getBoundingClientRect().width > 32) return true;
      }
      return false;
    };
    const tick = () => {
      const f = window.__flow;
      if (f.start) {
        const now = performance.now();
        const run = [...document.querySelectorAll('button[data-run]')].find((b) => b.getBoundingClientRect().width > 0);
        if (f.ready === null && run && !run.disabled) f.ready = now - f.start;
        if (f.preview === null && drawn()) f.preview = now - f.start;
      }
      if (!f.ready || !f.preview) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.evaluate(() => { window.__flow.start = performance.now(); });
  await page.locator('input[type=file]').first().setInputFiles(fixtures[fixture]);
  await page.waitForFunction(() => window.__flow.preview !== null, null, { timeout: 120000 }).catch(() => {});
  await page.waitForFunction(() => window.__flow.ready !== null || !document.querySelector('button[data-run]'), null, { timeout: 120000 }).catch(() => {});
  const flow = await page.evaluate(() => window.__flow);
  let result = null;
  if (tool.result && flow.ready !== null) {
    const started = Date.now();
    const clicked = await page.locator('button[data-run]:visible').first().click({ timeout: 10000 }).then(() => true).catch(() => false);
    const ok = clicked && await page.getByRole('button', { name: /^More actions for / }).first()
      .waitFor({ timeout: 180000 }).then(() => true).catch(() => false);
    result = ok ? Date.now() - started : null;
  }
  await context.close();
  return { ready: flow.ready === null ? null : Math.round(flow.ready), preview: flow.preview === null ? null : Math.round(flow.preview), result };
}

const browser = await chromium.launch();
const out = { label, baseUrl, cpu, createdAt: new Date().toISOString(), machine: `${process.platform}-${process.arch}`, flows: {} };
try {
  for (const tool of TOOLS.filter((t) => !only.length || only.includes(t.id))) {
    for (const fixture of Object.keys(fixtures)) {
      const samples = [];
      for (let i = 0; i < runs; i += 1) samples.push(await once(browser, tool, fixture));
      const summary = {
        ready: median(samples.map((s) => s.ready)),
        preview: median(samples.map((s) => s.preview)),
        result: median(samples.map((s) => s.result)),
        samples,
      };
      out.flows[`${tool.id} | ${fixture}`] = summary;
      console.log(`${tool.id.padEnd(12)} ${fixture.padEnd(6)} ready ${String(summary.ready).padStart(6)}  preview ${String(summary.preview).padStart(6)}  result ${String(summary.result).padStart(6)} ms`);
    }
  }
} finally {
  await browser.close();
}
await fs.mkdir(path.join(root, 'output/baseline'), { recursive: true });
await fs.writeFile(path.join(root, `output/baseline/flows-${label}.json`), JSON.stringify(out, null, 2));
console.log(`wrote output/baseline/flows-${label}.json`);
