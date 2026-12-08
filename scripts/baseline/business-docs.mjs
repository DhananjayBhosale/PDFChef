// Invoice, receipt and quote: when the form can be used (title and first field)
// on a throttled phone, and when the live page preview is drawn on a desktop
// (the preview is shown only on wide screens).
//
//   node scripts/baseline/business-docs.mjs --url http://127.0.0.1:4173 --label before [--runs 3]
//
// Writes output/baseline/business-<label>.json. Service workers are blocked so
// every run downloads what a first visit downloads.
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const baseUrl = arg('url', 'http://127.0.0.1:4173');
const label = arg('label', 'run');
const runs = Number(arg('runs', '3'));
const settings = JSON.stringify({ onboardingComplete: true });

const median = (values) => {
  const sorted = values.filter((v) => v != null).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
};

const browser = await chromium.launch();
const profiles = {
  phone: { viewport: { width: 360, height: 800 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, cpu: 4, latency: 150, kbps: 1600 },
  desktop: { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false, cpu: 1, latency: 40, kbps: 10240 },
};
const results = {};
for (const [profileName, { cpu, latency, kbps, ...device }] of Object.entries(profiles)) for (const route of ['/invoice', '/receipt', '/quote']) {
  const samples = [];
  for (let run = 0; run < runs; run += 1) {
    const context = await browser.newContext({ ...device, serviceWorkers: 'block', reducedMotion: 'reduce' });
    await context.addInitScript((value) => {
      localStorage.setItem('pdfchef.workspace.settings.v1', value);
      sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', '1');
    }, settings);
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency, downloadThroughput: (kbps * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
    });
    let jsBytes = 0;
    page.on('response', async (response) => {
      if (!/\.m?js(\?|$)/.test(response.url())) return;
      const length = Number(response.headers()['content-length'] || 0);
      jsBytes += length || (await response.body().catch(() => Buffer.alloc(0))).length;
    });
    const start = Date.now();
    await page.goto(baseUrl + route, { waitUntil: 'commit' });
    await page.locator('h1').first().waitFor({ timeout: 60_000 });
    const h1 = Date.now() - start;
    await page.locator('main input, main textarea').first().waitFor({ timeout: 60_000 });
    const form = Date.now() - start;
    let preview = null;
    if (profileName === 'desktop') {
      try {
        await page.locator('main img[src^="blob:"]').first().waitFor({ timeout: 90_000 });
        preview = Date.now() - start;
      } catch { /* recorded as null */ }
    } else {
      await page.waitForLoadState('networkidle').catch(() => undefined);
    }
    samples.push({ h1, form, preview, jsKB: Math.round(jsBytes / 1024) });
    await context.close();
  }
  const key = `${profileName} ${route}`;
  results[key] = {
    samples,
    median: Object.fromEntries(['h1', 'form', 'preview', 'jsKB'].map((k) => [k, median(samples.map((s) => s[k]))])),
  };
  console.log(key.padEnd(18), JSON.stringify(results[key].median));
}
await browser.close();
mkdirSync('output/baseline', { recursive: true });
writeFileSync(`output/baseline/business-${label}.json`, JSON.stringify({ label, baseUrl, runs, createdAt: new Date().toISOString(), results }, null, 2));
