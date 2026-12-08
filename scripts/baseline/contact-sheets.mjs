// Contact sheets (24 labelled captures per image) and a coverage report for a screenshot run.
//
//   node scripts/baseline/contact-sheets.mjs --run before
//
// Reads output/screens/<run>/manifest.json. Sheets are grouped by viewport and theme (and by
// extra pass: larger text, language), in screen/state order, and written to
// output/screens/<run>/sheets/. coverage.md lists every route and overlay found in the code
// (routes in App.tsx; Sheet, ConfirmSheet, dialogs, toasts and banners by call site) against the
// states captured, plus the automatic checks that flagged something.
import fs from 'node:fs/promises';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { root } from '../lib/tool-ui.mjs';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const run = arg('run', 'baseline');
const perSheet = 24;
const dir = path.join(root, 'output/screens', run);
const sheetDir = path.join(dir, 'sheets');
const { captures } = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
const ok = captures.filter((c) => c.file);

// ---------------------------------------------------------------- sheets
const groups = new Map();
for (const c of ok) {
  const key = [c.vp, c.theme, c.extra].filter(Boolean).join('-');
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(c);
}
await fs.rm(sheetDir, { recursive: true, force: true });
await fs.mkdir(sheetDir, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage();
const sheets = [];
for (const [key, list] of [...groups.entries()].sort()) {
  const phone = list[0].vp === '360';
  const cols = phone ? 8 : list[0].vp === '768' ? 6 : 4;
  const tileWidth = phone ? 220 : list[0].vp === '768' ? 290 : 440;
  for (let start = 0; start < list.length; start += perSheet) {
    const chunk = list.slice(start, start + perSheet);
    const index = Math.floor(start / perSheet) + 1;
    const name = `${key}-${String(index).padStart(2, '0')}.jpg`;
    const tiles = chunk.map((c, i) => {
      const flags = [];
      if (c.checks?.overflowX) flags.push('overflow-x');
      if (c.checks?.offscreen?.length) flags.push(`offscreen ${c.checks.offscreen.length}`);
      if (c.checks?.clipped?.some((x) => !x.endsWith('(ellipsis)'))) flags.push('clipped');
      const src = pathToFileURL(path.join(dir, c.file)).href;
      return `<figure><div class="n">${start + i + 1}</div><img src="${src}"><figcaption><b>${c.screen}</b> · ${c.state}<br>${c.vp} · ${c.theme}${c.extra ? ` · ${c.extra}` : ''}${flags.length ? `<br><span class="f">${flags.join(', ')}</span>` : ''}</figcaption></figure>`;
    }).join('');
    await page.setViewportSize({ width: cols * (tileWidth + 12) + 12, height: 800 });
    // A file page, not setContent: about:blank may not load file:// images.
    const sheetHtml = path.join(sheetDir, '_sheet.html');
    await fs.writeFile(sheetHtml, `<!doctype html><meta charset="utf-8"><style>
      body{margin:0;padding:6px;background:#2b2b2b;font:12px/1.3 system-ui,sans-serif;color:#eee}
      h1{font-size:14px;margin:2px 6px 8px}
      .g{display:grid;grid-template-columns:repeat(${cols},${tileWidth}px);gap:12px;padding:0 6px}
      figure{margin:0;position:relative;background:#111;border-radius:4px;overflow:hidden}
      img{width:100%;display:block;max-height:${phone ? 520 : 600}px;object-fit:cover;object-position:top}
      figcaption{padding:4px 6px}.f{color:#ff9b7a}.n{position:absolute;top:4px;left:4px;background:#000c;padding:1px 5px;border-radius:3px}
    </style><h1>${run} · ${key} · sheet ${index} (${chunk.length})</h1><div class="g">${tiles}</div>`);
    await page.goto(pathToFileURL(sheetHtml).href);
    await page.waitForFunction(() => [...document.images].every((img) => img.complete));
    await page.screenshot({ path: path.join(sheetDir, name), fullPage: true, type: 'jpeg', quality: 80 });
    sheets.push({ name, key, ids: chunk.map((c) => c.id) });
  }
}
await browser.close();
await fs.writeFile(path.join(sheetDir, 'index.json'), JSON.stringify(sheets, null, 2));

// ---------------------------------------------------------------- inventory and coverage
const appRoutes = [...readFileSync(path.join(root, 'App.tsx'), 'utf8').matchAll(/<Route path="([^"]+)"/g)].map((m) => m[1]).filter((p) => p !== '*');
const aliases = { '/history': '/recent', '/privacy-policy': '/privacy', '/terms-and-conditions': '/terms' };
const walk = (d) => readdirSync(d).flatMap((n) => {
  const p = path.join(d, n);
  return statSync(p).isDirectory() ? walk(p) : p.endsWith('.tsx') ? [p] : [];
});
const overlayKinds = ['Sheet', 'ConfirmSheet', 'PDFPreviewModal', 'LargePagePreview', 'ReadabilityPreview', 'StatusToast', 'EmptyState',
  'Onboarding', 'MobileAppWelcome', 'ProPaywall', 'SupportPrompt', 'RendererRecoveryNotice', 'SaveSeparately'];
const overlays = [];
for (const file of [...walk(path.join(root, 'components')), path.join(root, 'App.tsx')]) {
  const src = readFileSync(file, 'utf8');
  for (const kind of overlayKinds) {
    const count = [...src.matchAll(new RegExp(`<${kind}\\b`, 'g'))].length;
    if (count) overlays.push({ kind, file: path.relative(root, file).replace(/\\/g, '/'), count });
  }
}
const statesByRoute = new Map();
for (const c of ok) {
  if (!statesByRoute.has(c.route)) statesByRoute.set(c.route, new Set());
  statesByRoute.get(c.route).add(c.state.replace(/^(slot|dialog)(\d+)-.*/, '$1 $2').replace(/^confirm-(\d+)-.*/, 'confirm $1'));
}
// Overlay coverage: an overlay counts as captured when a state that shows it was captured.
const overlayStates = {
  Onboarding: ['onboarding'], MobileAppWelcome: ['app-welcome'], StatusToast: ['error-not-a-pdf', 'result'],
  EmptyState: ['search-no-results', 'empty'], ConfirmSheet: ['confirm'], Sheet: ['result-sheet', 'onboarding'],
  SaveSeparately: ['result-sheet'],
};
const captured = new Set(ok.map((c) => c.state.replace(/-\d.*$/, '').replace(/^confirm.*/, 'confirm')));
const overlayRows = overlays.map((o) => {
  const states = overlayStates[o.kind] || [];
  const hit = states.some((s) => [...captured].some((c) => c.startsWith(s)));
  return { ...o, covered: hit, via: states.join(', ') || '—' };
});
const routeRows = appRoutes.map((route) => {
  const target = aliases[route] || route;
  const states = statesByRoute.get(target);
  return { route, alias: aliases[route] || null, covered: Boolean(states?.size), states: states ? [...states].sort() : [] };
});
const covered = routeRows.filter((r) => r.covered).length + overlayRows.filter((o) => o.covered).length;
const total = routeRows.length + overlayRows.length;

const flagged = ok.filter((c) => c.checks && (c.checks.overflowX || c.checks.offscreen.length || c.checks.clipped.some((x) => !x.endsWith('(ellipsis)'))));
const failed = captures.filter((c) => !c.file);
const lines = [];
lines.push(`# Screenshot coverage: ${run}`, '');
lines.push(`${ok.length} captures (${failed.length} failed), ${sheets.length} contact sheets in \`output/screens/${run}/sheets/\`.`, '');
lines.push(`Coverage: ${covered}/${total} inventory items = ${((covered / total) * 100).toFixed(1)}% (routes from App.tsx, overlays by call site).`, '');
lines.push('## Routes', '', '| Route | States captured |', '|---|---|');
for (const r of routeRows) lines.push(`| \`${r.route}\`${r.alias ? ` (alias of \`${r.alias}\`)` : ''} | ${r.covered ? r.states.join(', ') : '**not captured**'} |`);
lines.push('', '## Overlays and status surfaces', '', '| Component | Call site | Captured via |', '|---|---|---|');
for (const o of overlayRows) lines.push(`| ${o.kind} ×${o.count} | \`${o.file}\` | ${o.covered ? o.via : `**not captured** (${o.via})`} |`);
lines.push('', '## Automatic checks that flagged a capture', '');
const byIssue = new Map();
for (const c of flagged) {
  const issues = [
    ...(c.checks.overflowX ? ['page scrolls sideways'] : []),
    ...c.checks.offscreen.map((x) => `off screen: ${x.replace(/ \[.*$/, '')}`),
    ...c.checks.clipped.filter((x) => !x.endsWith('(ellipsis)')).map((x) => `clipped: ${x}`),
  ];
  for (const issue of issues) {
    if (!byIssue.has(issue)) byIssue.set(issue, []);
    byIssue.get(issue).push(c.id);
  }
}
for (const [issue, ids] of [...byIssue.entries()].sort((a, b) => b[1].length - a[1].length)) {
  lines.push(`- ${issue.replace(/\|/g, '\\|')} — ${ids.length}× (e.g. \`${ids[0]}\`)`);
}
const consoleCounts = new Map();
for (const c of ok) for (const e of c.consoleErrors || []) {
  const k = e.split('\n')[0].slice(0, 120);
  consoleCounts.set(k, (consoleCounts.get(k) || 0) + 1);
}
lines.push('', '## Console errors', '');
for (const [k, n] of [...consoleCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)) lines.push(`- ${n}× ${k.replace(/\|/g, '\\|')}`);
if (failed.length) {
  lines.push('', '## Failed states', '');
  for (const f of failed.slice(0, 60)) lines.push(`- \`${f.id}\`: ${f.error}`);
}
await fs.writeFile(path.join(dir, 'coverage.md'), `${lines.join('\n')}\n`);
console.log(`${sheets.length} sheets, coverage ${covered}/${total}, flagged ${flagged.length}, failed ${failed.length}`);
