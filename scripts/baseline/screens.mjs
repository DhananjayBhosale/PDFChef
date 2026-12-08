// Screenshot sweep: every route × state × viewport × theme, in parallel, against the built site.
//
//   npm run build && npm run preview -- --port 4173 --strictPort --host 127.0.0.1
//   node scripts/baseline/fixtures.mjs
//   SCREENS_URL=http://127.0.0.1:4173 node scripts/baseline/screens.mjs --run before [--workers 8]
//        [--only merge,home] [--pass main|text|locales|all]
//
// Passes
//   main     every route and state at 360×800, 768×1024, 1280×800, 1920×1080, light and dark
//   text     the largest text size ("larger") on a 360 phone, light: every route, empty and loaded
//   locales  360 light: Home, Compress loaded and Settings in all 22 languages; every route empty
//            and loaded in Arabic (right to left) and German (long words)
//
// States per tool route: empty, loaded, one capture per open slot editor (the sentence's cards),
// result strip and result sheet (where the main action runs on the QA file), error (a file that
// is not a PDF), locked (a password-protected PDF), loading (a 34 MB, 150-page PDF, 600 ms in).
// Root screens: Home (default, search, no results, a category, onboarding, app welcome on a
// phone), Recent (empty, populated), Settings (default and each dialog), and the legal pages.
//
// Every capture also records automatic checks: horizontal page overflow, text clipped by its box,
// elements past the right edge of the viewport, and console errors.
//
// Output: output/screens/<run>/img/*.jpg and output/screens/<run>/manifest.json
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { tools, root, qaPdf, fixtureFiles, settle, loadFiles, openResultSheet, settingsKey } from '../lib/tool-ui.mjs';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const baseUrl = process.env.SCREENS_URL || 'http://127.0.0.1:4173';
const run = arg('run', 'baseline');
const workers = Number(arg('workers', '8'));
const only = arg('only', '').split(',').filter(Boolean);
const pass = arg('pass', 'all');
const outDir = path.join(root, 'output/screens', run);
const imgDir = path.join(outDir, 'img');
const baselineFixtures = path.join(root, 'output/baseline/fixtures');
const brokenPdf = path.join(baselineFixtures, 'not-a-pdf.pdf');
const largePdf = path.join(baselineFixtures, 'large.pdf');

const VIEWPORTS = {
  '360': { viewport: { width: 360, height: 800 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  '768': { viewport: { width: 768, height: 1024 }, deviceScaleFactor: 2, isMobile: false, hasTouch: true },
  '1280': { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  '1920': { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
};
const LOCALES = ['en-US', 'ar-SA', 'da-DK', 'de-DE', 'es-419', 'es-ES', 'fr-CA', 'fr-FR', 'hi-IN', 'id-ID', 'it-IT', 'ja-JP',
  'ko-KR', 'nl-NL', 'pl-PL', 'pt-BR', 'pt-PT', 'ru-RU', 'sv-SE', 'tr-TR', 'zh-Hans', 'zh-Hant'];
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Mobile Safari/537.36';
const FULL_PAGE_CAP = 4000;

const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'x';
const usesQaPdf = (tool) => tool.files().some((file) => file === qaPdf);

// ------------------------------------------------------------------ capture

async function checks(page) {
  return page.evaluate(() => {
    const out = { overflowX: document.documentElement.scrollWidth > window.innerWidth + 1, clipped: [], offscreen: [] };
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.01;
    };
    const describe = (el) => {
      const text = (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 50);
      const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
      return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ''} "${text}"`;
    };
    for (const el of document.querySelectorAll('body *')) {
      if (out.clipped.length >= 15 && out.offscreen.length >= 15) break;
      if (!(el instanceof HTMLElement) || !visible(el)) continue;
      if (el.closest('.sr-only, [aria-hidden="true"]')) continue;
      // Visually hidden on purpose (a word kept only as an accessible name, e.g. Tools as an icon).
      const hidden = getComputedStyle(el);
      if (hidden.position === 'absolute' && el.offsetWidth <= 1 && el.offsetHeight <= 1) continue;
      const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      const s = getComputedStyle(el);
      if (ownText && (s.overflowX === 'hidden' || s.overflowX === 'clip' || s.overflow === 'hidden')) {
        if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 2) {
          if (out.clipped.length < 15) out.clipped.push(`${describe(el)}${s.textOverflow === 'ellipsis' ? ' (ellipsis)' : ''}`);
        }
      }
      const r = el.getBoundingClientRect();
      if (ownText && (r.right > window.innerWidth + 1 || r.left < -1)) {
        let scroller = el.parentElement;
        let inScroller = false;
        while (scroller && scroller !== document.body) {
          const ps = getComputedStyle(scroller);
          if (ps.overflowX === 'auto' || ps.overflowX === 'scroll' || ps.overflowX === 'hidden' || ps.overflowX === 'clip') { inScroller = true; break; }
          scroller = scroller.parentElement;
        }
        if (!inScroller && out.offscreen.length < 15) out.offscreen.push(`${describe(el)} [${Math.round(r.left)}..${Math.round(r.right)}]`);
      }
    }
    return out;
  });
}

async function capture(ctx, state, { fullPage = false } = {}) {
  const { page, unit, manifest, consoleErrors } = ctx;
  const id = [unit.screen, state, unit.vp, unit.theme, unit.extra].filter(Boolean).join('__');
  const file = path.join(imgDir, `${id}.jpg`);
  const shot = { path: file, type: 'jpeg', quality: 82, animations: 'disabled', timeout: 20000 };
  if (fullPage) {
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    if (height > page.viewportSize().height) {
      shot.fullPage = true;
      shot.clip = { x: 0, y: 0, width: page.viewportSize().width, height: Math.min(height, FULL_PAGE_CAP) };
    }
  }
  let error = null;
  let auto = null;
  try {
    await page.screenshot(shot);
    auto = await checks(page);
  } catch (caught) {
    error = caught.message.split('\n')[0];
  }
  manifest.push({
    id,
    screen: unit.screen,
    route: unit.route,
    state,
    vp: unit.vp,
    theme: unit.theme,
    extra: unit.extra || null,
    file: error ? null : path.relative(outDir, file).replace(/\\/g, '/'),
    error,
    checks: auto,
    consoleErrors: consoleErrors.splice(0),
  });
}

async function attempt(ctx, state, fn) {
  try {
    await fn();
  } catch (caught) {
    ctx.manifest.push({
      id: [ctx.unit.screen, state, ctx.unit.vp, ctx.unit.theme, ctx.unit.extra].filter(Boolean).join('__'),
      screen: ctx.unit.screen, route: ctx.unit.route, state, vp: ctx.unit.vp, theme: ctx.unit.theme, extra: ctx.unit.extra || null,
      file: null, error: `state failed: ${caught.message.split('\n')[0]}`, checks: null, consoleErrors: ctx.consoleErrors.splice(0),
    });
  }
}

async function goto(page, route) {
  await page.goto(new URL(route, baseUrl).toString(), { waitUntil: 'domcontentloaded' });
  await page.locator('h1').first().waitFor({ timeout: 20000 }).catch(() => {});
  await settle(page, 600);
}

// ------------------------------------------------------------------ states

async function openersOf(page) {
  const openers = await page.locator('[aria-haspopup="dialog"][aria-controls]:visible').all();
  const out = [];
  for (const opener of openers.slice(0, 8)) {
    if (await opener.isDisabled().catch(() => true)) continue;
    const name = (await opener.getAttribute('aria-label')) || (await opener.innerText().catch(() => '')) || 'slot';
    out.push({ opener, name });
  }
  return out;
}

async function captureEditors(ctx, prefix) {
  const { page } = ctx;
  const openers = await openersOf(page);
  for (let i = 0; i < openers.length; i += 1) {
    const { opener, name } = openers[i];
    await attempt(ctx, `${prefix}${i + 1}-${slug(name)}`, async () => {
      const id = await opener.getAttribute('aria-controls');
      await opener.click({ timeout: 4000 });
      const region = page.locator(`[id="${id}"]`);
      await region.waitFor({ state: 'visible', timeout: 4000 });
      await page.waitForTimeout(250);
      await capture(ctx, `${prefix}${i + 1}-${slug(name)}`);
      await page.keyboard.press('Escape');
      await region.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {});
    });
  }
}

async function toolStates(ctx, tool) {
  const { page } = ctx;
  await attempt(ctx, 'empty', async () => {
    await goto(page, tool.route);
    await capture(ctx, 'empty');
  });
  const files = tool.files();
  if (!files.length) {
    // Form tools (invoice, receipt, quote) and native-only screens: the form is the screen.
    await attempt(ctx, 'form-scrolled', async () => capture(ctx, 'full', { fullPage: true }));
    await captureEditors(ctx, 'slot');
    return;
  }
  await attempt(ctx, 'loaded', async () => {
    await loadFiles(page, files, { perInput: tool.perInput });
    await settle(page, 1200);
    await capture(ctx, 'loaded');
  });
  await captureEditors(ctx, 'slot');
  const run = page.locator('button[data-run]').first();
  if ((await run.count()) && (await run.isEnabled().catch(() => false))) {
    await attempt(ctx, 'result', async () => {
      await run.click({ timeout: 5000 });
      await page.getByRole('button', { name: /^More actions for / }).first().waitFor({ timeout: 60000 });
      await page.waitForTimeout(500);
      await capture(ctx, 'result');
      const sheet = await openResultSheet(page);
      await page.waitForTimeout(300);
      await capture(ctx, 'result-sheet');
      await page.keyboard.press('Escape');
      await sheet.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {});
    });
  }
  if (usesQaPdf(tool)) {
    await attempt(ctx, 'error', async () => {
      await goto(page, tool.route);
      await loadFiles(page, [brokenPdf]);
      await settle(page, 800);
      await capture(ctx, 'error-not-a-pdf');
    });
    await attempt(ctx, 'locked', async () => {
      await goto(page, tool.route);
      await loadFiles(page, [fixtureFiles.locked]);
      await settle(page, 800);
      await capture(ctx, 'locked');
    });
    await attempt(ctx, 'loading', async () => {
      await goto(page, tool.route);
      await loadFiles(page, [largePdf]);
      await page.waitForTimeout(600);
      await capture(ctx, 'loading-large');
    });
  }
}

async function homeStates(ctx) {
  const { page } = ctx;
  await attempt(ctx, 'default', async () => {
    await goto(page, '/');
    await capture(ctx, 'default', { fullPage: true });
  });
  await attempt(ctx, 'search', async () => {
    await page.locator('input[type="search"]').first().fill('merge');
    await page.waitForTimeout(400);
    await capture(ctx, 'search-merge');
    await page.locator('input[type="search"]').first().fill('zzqq');
    await page.waitForTimeout(400);
    await capture(ctx, 'search-no-results');
    await page.locator('input[type="search"]').first().fill('');
  });
  await attempt(ctx, 'category', async () => {
    const categories = page.locator('button[aria-pressed]');
    const count = await categories.count();
    if (count > 1) {
      await categories.nth(1).click();
      await page.waitForTimeout(400);
      await capture(ctx, 'category-2', { fullPage: true });
    }
  });
}

async function recentStates(ctx) {
  const { page } = ctx;
  await attempt(ctx, 'empty', async () => {
    await goto(page, '/recent');
    await capture(ctx, 'empty');
  });
}

async function genericPage(ctx) {
  const { page, unit } = ctx;
  await attempt(ctx, 'default', async () => {
    await goto(page, unit.route);
    await capture(ctx, 'default', { fullPage: true });
  });
  if (unit.screen === 'settings') {
    await captureEditors(ctx, 'dialog');
    const buttons = await page.getByRole('button', { name: /delete|clear|reset/i }).all();
    for (let i = 0; i < Math.min(buttons.length, 4); i += 1) {
      await attempt(ctx, `confirm-${i + 1}`, async () => {
        const button = buttons[i];
        if (!(await button.isVisible()) || (await button.isDisabled())) return;
        const name = (await button.innerText()).trim();
        await button.scrollIntoViewIfNeeded();
        await button.click({ timeout: 3000 });
        const dialog = page.getByRole('dialog').last();
        if (await dialog.isVisible({ timeout: 1500 }).catch(() => false)) {
          await page.waitForTimeout(250);
          await capture(ctx, `confirm-${i + 1}-${slug(name)}`);
          await page.keyboard.press('Escape');
          await dialog.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {});
        }
      });
    }
  }
}

// ------------------------------------------------------------------ units

const appSource = await fs.readFile(path.join(root, 'App.tsx'), 'utf8');
const appRoutes = [...appSource.matchAll(/<Route path="([^"]+)"/g)].map((m) => m[1]).filter((p) => p !== '*');
const toolRoutes = new Set(tools.map((t) => t.route));
const aliases = { '/history': '/recent', '/privacy-policy': '/privacy', '/terms-and-conditions': '/terms' };
const pageRoutes = appRoutes.filter((r) => !toolRoutes.has(r) && !aliases[r] && r !== '/');

const screens = [
  { screen: 'home', route: '/', run: homeStates },
  { screen: 'recent', route: '/recent', run: recentStates },
  ...pageRoutes.filter((r) => r !== '/recent').map((route) => ({ screen: slug(route), route, run: genericPage })),
  ...tools.map((tool) => ({ screen: tool.id, route: tool.route, run: (ctx) => toolStates(ctx, tool) })),
];

const units = [];
const wanted = (s) => !only.length || only.includes(s.screen);
if (pass === 'main' || pass === 'all') {
  for (const s of screens.filter(wanted)) {
    for (const vp of Object.keys(VIEWPORTS)) {
      for (const theme of ['light', 'dark']) units.push({ ...s, vp, theme });
    }
  }
  // One-off states that need their own context.
  for (const vp of Object.keys(VIEWPORTS)) {
    for (const theme of ['light', 'dark']) {
      if (wanted({ screen: 'home' })) {
        units.push({ screen: 'home', route: '/', vp, theme, settings: { onboardingComplete: false }, run: async (ctx) => {
          await attempt(ctx, 'onboarding', async () => {
            await goto(ctx.page, '/');
            await ctx.page.getByRole('dialog').first().waitFor({ timeout: 5000 });
            await ctx.page.waitForTimeout(300);
            await capture(ctx, 'onboarding');
          });
        } });
      }
      if (vp === '360' && wanted({ screen: 'home' })) {
        units.push({ screen: 'home', route: '/', vp, theme, welcome: true, run: async (ctx) => {
          await attempt(ctx, 'app-welcome', async () => {
            await ctx.page.goto(new URL('/', baseUrl).toString(), { waitUntil: 'domcontentloaded' });
            await ctx.page.waitForTimeout(1500);
            await capture(ctx, 'app-welcome');
          });
        } });
      }
      if (wanted({ screen: 'recent' })) {
        units.push({ screen: 'recent', route: '/recent', vp, theme, settings: { keepLocalHistory: true }, run: async (ctx) => {
          await attempt(ctx, 'populated', async () => {
            // Tools whose main action always makes a copy of the QA file (Compress may keep the
            // original when it is already small; Rotate waits for a turn).
            for (const route of ['/page-numbers', '/watermark']) {
              await goto(ctx.page, route);
              await loadFiles(ctx.page, [qaPdf]);
              await settle(ctx.page, 600);
              await ctx.page.locator('button[data-run]').first().click({ timeout: 5000 });
              await ctx.page.getByRole('button', { name: /^More actions for / }).first().waitFor({ timeout: 30000 });
            }
            await goto(ctx.page, '/recent');
            await capture(ctx, 'populated', { fullPage: true });
          });
        } });
      }
    }
  }
}
if (pass === 'text' || pass === 'all') {
  for (const s of screens.filter(wanted)) {
    units.push({ ...s, vp: '360', theme: 'light', extra: 'text-larger', textScale: 'larger', run: s.run === homeStates || s.run === genericPage || s.run === recentStates
      ? genericPage
      : async (ctx) => {
        const tool = tools.find((t) => t.id === s.screen);
        await attempt(ctx, 'empty', async () => { await goto(ctx.page, tool.route); await capture(ctx, 'empty'); });
        if (tool.files().length) {
          await attempt(ctx, 'loaded', async () => {
            await loadFiles(ctx.page, tool.files(), { perInput: tool.perInput });
            await settle(ctx.page, 1200);
            await capture(ctx, 'loaded');
          });
        }
      } });
  }
}
if (pass === 'locales' || pass === 'all') {
  const compress = tools.find((t) => t.id === 'compress');
  for (const locale of LOCALES.filter((l) => l !== 'en-US')) {
    units.push({ screen: 'home', route: '/', vp: '360', theme: 'light', extra: locale, locale, run: genericPage });
    units.push({ screen: 'settings', route: '/settings', vp: '360', theme: 'light', extra: locale, locale, run: genericPage });
    units.push({ screen: 'compress', route: '/compress', vp: '360', theme: 'light', extra: locale, locale, run: async (ctx) => {
      await attempt(ctx, 'loaded', async () => {
        await goto(ctx.page, compress.route);
        await loadFiles(ctx.page, compress.files());
        await settle(ctx.page, 1200);
        await capture(ctx, 'loaded');
      });
    } });
  }
  for (const locale of ['ar-SA', 'de-DE']) {
    for (const vp of locale === 'ar-SA' ? ['360', '1280'] : ['360']) {
      for (const tool of tools.filter((t) => wanted({ screen: t.id }))) {
        units.push({ screen: tool.id, route: tool.route, vp, theme: 'light', extra: locale, locale, run: async (ctx) => {
          await attempt(ctx, 'empty', async () => { await goto(ctx.page, tool.route); await capture(ctx, 'empty'); });
          if (tool.files().length) {
            await attempt(ctx, 'loaded', async () => {
              await loadFiles(ctx.page, tool.files(), { perInput: tool.perInput });
              await settle(ctx.page, 1200);
              await capture(ctx, 'loaded');
            });
          }
        } });
      }
    }
  }
}

// ------------------------------------------------------------------ run

async function runUnit(browser, unit, manifest) {
  const vp = VIEWPORTS[unit.vp];
  const context = await browser.newContext({
    ...vp,
    colorScheme: unit.theme,
    reducedMotion: 'reduce',
    locale: unit.locale || 'en-US',
    acceptDownloads: true,
    serviceWorkers: 'block',
    userAgent: unit.welcome ? ANDROID_UA : undefined,
  });
  await context.addInitScript(([key, settings, locale, textScale, welcome]) => {
    try {
      localStorage.setItem(key, JSON.stringify({
        onboardingComplete: true, keepLocalHistory: false, autoDownload: false, confirmLargeJobs: false, ...settings,
      }));
      if (!welcome) sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
      if (locale) localStorage.setItem('pdfchef.locale.v1', locale);
      if (textScale) localStorage.setItem('pdfchef.appearance.text-scale.v1', textScale);
    } catch { /* storage unavailable: defaults */ }
  }, [settingsKey, unit.settings || {}, unit.locale || null, unit.textScale || null, Boolean(unit.welcome)]);
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 200)); });
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message.slice(0, 200)}`));
  const ctx = { page, unit, manifest, consoleErrors };
  try {
    await unit.run(ctx);
  } finally {
    await context.close().catch(() => {});
  }
}

await fs.mkdir(imgDir, { recursive: true });
await fs.writeFile(brokenPdf, 'This file is not a PDF. It is used to show the error state.\n');
const browser = await chromium.launch();
const manifest = [];
const started = Date.now();
let done = 0;
const queue = [...units];
console.log(`${units.length} units, ${workers} workers, ${baseUrl}`);
await Promise.all(Array.from({ length: workers }, async () => {
  while (queue.length) {
    const unit = queue.shift();
    try {
      await runUnit(browser, unit, manifest);
    } catch (caught) {
      manifest.push({ id: `${unit.screen}__unit__${unit.vp}__${unit.theme}`, screen: unit.screen, route: unit.route, state: 'unit', vp: unit.vp, theme: unit.theme, extra: unit.extra || null, file: null, error: `unit failed: ${caught.message.split('\n')[0]}` });
    }
    done += 1;
    if (done % 20 === 0 || done === units.length) {
      console.log(`${done}/${units.length} units, ${manifest.filter((m) => m.file).length} captures, ${Math.round((Date.now() - started) / 1000)} s`);
    }
  }
}));
await browser.close();
manifest.sort((a, b) => a.id.localeCompare(b.id));
await fs.writeFile(path.join(outDir, 'manifest.json'), JSON.stringify({ run, baseUrl, createdAt: new Date().toISOString(), captures: manifest }, null, 2));
const failed = manifest.filter((m) => !m.file);
console.log(`captures ${manifest.length - failed.length}, failed ${failed.length}, ${Math.round((Date.now() - started) / 1000)} s → ${path.relative(root, outDir)}`);
