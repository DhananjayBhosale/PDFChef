// Per-route payload and load metrics for the built site (npm run build, then npm run preview).
//
//   BASELINE_URL=http://127.0.0.1:4173 node scripts/baseline/routes.mjs --label before [--runs 3] [--routes /,/merge]
//
// For every route in App.tsx it records, with service workers blocked and a cold cache:
//   - every file the route downloads, mapped to dist/ and sized raw, gzip and brotli;
//   - web-vitals (TTFB, FCP, LCP, CLS) from the web-vitals library, total blocking time
//     (sum of long-task time over 50 ms after FCP) and when the first <h1> appeared;
// under two profiles modelled on Lighthouse's DevTools throttling:
//   mobile   412x823 @1.75x, touch, 4x CPU slowdown, 562.5 ms RTT, 1.47 Mbps down, 675 kbps up
//   desktop  1350x940, no CPU slowdown, 40 ms RTT, 10 Mbps
// Each route × profile runs --runs times (default 3); the JSON keeps every run and the median.
// A separate "first visit with the service worker" pass measures what the offline precache
// downloads in the 20 s after Home loads.
//
// Output: output/baseline/routes-<label>.json
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync, brotliCompressSync, constants as zlib } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const baseUrl = process.env.BASELINE_URL || 'https://127.0.0.1:4443';
// The service-worker pass needs a secure context without certificate errors: vite preview on localhost.
const swUrl = process.env.BASELINE_SW_URL || 'http://127.0.0.1:4173';
const distDir = path.resolve(root, process.env.PDF_CHEF_DIST_DIR || 'dist');
const label = arg('label', 'baseline');
const runs = Number(arg('runs', '3'));
const onlyRoutes = arg('routes', '')?.split(',').filter(Boolean);
const profilesWanted = arg('profiles', 'mobile,desktop').split(',');
const skipSw = args.includes('--no-sw');

const appSource = readFileSync(path.join(root, 'App.tsx'), 'utf8');
const allRoutes = [...appSource.matchAll(/<Route path="([^"]+)"/g)].map((m) => m[1]).filter((p) => p !== '*');
const routes = onlyRoutes?.length ? onlyRoutes : allRoutes;

const vitalsScript = readFileSync(path.join(root, 'node_modules/web-vitals/dist/web-vitals.iife.js'), 'utf8');
const probe = `
${vitalsScript}
(() => {
  const v = (window.__baseline = { longTasks: [], h1: null });
  const opts = { reportAllChanges: true };
  webVitals.onTTFB((m) => { v.TTFB = m.value; }, opts);
  webVitals.onFCP((m) => { v.FCP = m.value; }, opts);
  webVitals.onLCP((m) => { v.LCP = m.value; }, opts);
  webVitals.onCLS((m) => { v.CLS = m.value; }, opts);
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) v.longTasks.push([e.startTime, e.duration]);
    }).observe({ type: 'longtask', buffered: true });
  } catch {}
  const seeH1 = () => {
    if (v.h1 === null && document.querySelector('h1')) v.h1 = performance.now();
  };
  new MutationObserver(seeH1).observe(document, { subtree: true, childList: true });
})();
`;

const PROFILES = {
  mobile: {
    context: {
      viewport: { width: 412, height: 823 },
      deviceScaleFactor: 1.75,
      isMobile: true,
      hasTouch: true,
      userAgent:
        'Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Mobile Safari/537.36',
    },
    cpu: 4,
    network: { latency: 562.5, downloadThroughput: (1474.56 * 1024) / 8, uploadThroughput: (675 * 1024) / 8 },
  },
  desktop: {
    context: { viewport: { width: 1350, height: 940 }, deviceScaleFactor: 1 },
    cpu: 1,
    network: { latency: 40, downloadThroughput: (10240 * 1024) / 8, uploadThroughput: (10240 * 1024) / 8 },
  },
};

const sizeCache = new Map();
async function fileSizes(urlPath) {
  if (sizeCache.has(urlPath)) return sizeCache.get(urlPath);
  let rel = decodeURIComponent(urlPath.split('?')[0]);
  if (rel === '/' || !path.extname(rel)) rel = '/index.html';
  const file = path.join(distDir, rel);
  let entry = null;
  try {
    const bytes = await fs.readFile(file);
    entry = {
      raw: bytes.length,
      gzip: gzipSync(bytes, { level: 9 }).length,
      brotli: brotliCompressSync(bytes, { params: { [zlib.BROTLI_PARAM_QUALITY]: 11 } }).length,
    };
  } catch {
    entry = null;
  }
  sizeCache.set(urlPath, entry);
  return entry;
}

const kindOf = (url, resourceType) => {
  const ext = path.extname(new URL(url).pathname).toLowerCase();
  if (resourceType === 'document') return 'html';
  if (ext === '.js' || ext === '.mjs') return 'js';
  if (ext === '.css') return 'css';
  if (['.woff2', '.woff', '.ttf', '.otf'].includes(ext)) return 'font';
  if (['.png', '.jpg', '.jpeg', '.svg', '.webp', '.ico', '.gif'].includes(ext)) return 'image';
  if (ext === '.wasm') return 'wasm';
  return 'other';
};

const median = (values) => {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
};

async function measure(browser, route, profileName) {
  const profile = PROFILES[profileName];
  const context = await browser.newContext({ ...profile.context, serviceWorkers: 'block', ignoreHTTPSErrors: true });
  await context.addInitScript(probe);
  // Skip first-visit dialogs so they do not count as content or shifts on every route.
  await context.addInitScript(() => {
    try {
      localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({ onboardingComplete: true }));
      sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
    } catch {}
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', { offline: false, ...profile.network });
  if (profile.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu });

  const requests = [];
  page.on('response', (response) => {
    const url = response.url();
    if (!url.startsWith(baseUrl)) return;
    requests.push({ url, type: response.request().resourceType(), status: response.status() });
  });

  const started = Date.now();
  await page.goto(baseUrl + route, { waitUntil: 'load', timeout: 120000 });
  // Every route draws an h1 once its lazy chunk has run; wait for it, then for the network to settle.
  await page.waitForSelector('h1', { timeout: 60000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const wall = Date.now() - started;
  const v = await page.evaluate(() => window.__baseline);
  const fcp = v.FCP ?? 0;
  const tbt = v.longTasks.reduce((sum, [start, duration]) => {
    if (start + duration < fcp) return sum;
    return sum + Math.max(0, duration - 50);
  }, 0);

  const bytes = { requests: requests.length };
  const files = [];
  for (const r of requests) {
    const kind = kindOf(r.url, r.type);
    const sizes = await fileSizes(new URL(r.url).pathname);
    files.push({ path: new URL(r.url).pathname, kind, ...(sizes || {}) });
    if (!sizes) continue;
    for (const key of ['raw', 'gzip', 'brotli']) {
      bytes[`${kind}_${key}`] = (bytes[`${kind}_${key}`] || 0) + sizes[key];
      bytes[`total_${key}`] = (bytes[`total_${key}`] || 0) + sizes[key];
    }
  }
  await context.close();
  return {
    vitals: {
      TTFB: v.TTFB ?? null,
      FCP: v.FCP ?? null,
      LCP: v.LCP ?? null,
      CLS: v.CLS ?? null,
      TBT: Math.round(tbt),
      h1: v.h1 === null ? null : Math.round(v.h1),
      loadWallMs: wall,
    },
    bytes,
    files,
  };
}

async function serviceWorkerFirstVisit(browser) {
  const context = await browser.newContext({ ...PROFILES.desktop.context });
  const page = await context.newPage();
  let total = 0;
  let count = 0;
  const seen = new Set();
  context.on('response', async (response) => {
    const url = response.url();
    if (!url.startsWith(swUrl)) return;
    const sizes = await fileSizes(new URL(url).pathname);
    if (sizes && !seen.has(url)) {
      seen.add(url);
      total += sizes.raw;
      count += 1;
    }
  });
  await page.goto(swUrl + '/', { waitUntil: 'load' });
  await page.waitForTimeout(20000);
  const cacheReport = await page.evaluate(async () => {
    const out = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      out.push({ name, entries: (await cache.keys()).length });
    }
    return out;
  });
  await context.close();
  return { requestsWithin20s: count, rawBytesWithin20s: total, caches: cacheReport };
}

const browser = await chromium.launch();
const result = {
  label,
  baseUrl,
  createdAt: new Date().toISOString(),
  machine: `${process.platform}-${process.arch}`,
  chromium: browser.version(),
  runs,
  routes: {},
};
try {
  for (const route of routes) {
    result.routes[route] = {};
    for (const profileName of profilesWanted) {
      const samples = [];
      for (let i = 0; i < runs; i += 1) samples.push(await measure(browser, route, profileName));
      const vitals = {};
      for (const key of Object.keys(samples[0].vitals)) vitals[key] = median(samples.map((s) => s.vitals[key]));
      result.routes[route][profileName] = { vitals, bytes: samples[0].bytes, files: samples[0].files, samples: samples.map((s) => s.vitals) };
      const b = samples[0].bytes;
      console.log(
        `${route.padEnd(22)} ${profileName.padEnd(7)} js ${(((b.js_gzip || 0) / 1024).toFixed(0) + 'K').padStart(6)} gz` +
          `  FCP ${String(Math.round(vitals.FCP ?? -1)).padStart(5)}  LCP ${String(Math.round(vitals.LCP ?? -1)).padStart(5)}` +
          `  TBT ${String(vitals.TBT).padStart(5)}  CLS ${(vitals.CLS ?? 0).toFixed(3)}  h1 ${vitals.h1}`,
      );
    }
  }
  if (!skipSw) result.serviceWorkerFirstVisit = await serviceWorkerFirstVisit(browser);
} finally {
  await browser.close();
}

const outDir = path.join(root, 'output/baseline');
await fs.mkdir(outDir, { recursive: true });
const outFile = path.join(outDir, `routes-${label}.json`);
await fs.writeFile(outFile, JSON.stringify(result, null, 2));
console.log(`wrote ${path.relative(root, outFile)}`);
