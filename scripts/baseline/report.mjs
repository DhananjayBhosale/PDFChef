// Markdown tables from the baseline JSON files, optionally as before → after.
//
//   node scripts/baseline/report.mjs routes before [after]
//   node scripts/baseline/report.mjs ops before [after]
//   node scripts/baseline/report.mjs flows before [after]
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { root } from '../lib/tool-ui.mjs';

const [kind, before, after] = process.argv.slice(2);
const load = (prefix, label) => {
  const file = path.join(root, 'output/baseline', `${prefix}-${label}.json`);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
};
const kb = (b) => (b == null ? '–' : `${(b / 1024).toFixed(0)}`);
const ms = (v) => (v == null ? '–' : `${Math.round(v)}`);
const pair = (a, b, fmt) => (b === undefined ? fmt(a) : `${fmt(a)} → ${fmt(b)}`);

if (kind === 'routes') {
  const a = load('routes', before);
  const b = after ? load('routes', after) : null;
  console.log('| Route | JS gz KB | CSS gz | Font KB | Req | Mobile FCP | Mobile LCP | Mobile TBT | Mobile CLS | Mobile h1 | Desktop FCP | Desktop LCP | Desktop CLS |');
  console.log('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const [route, r] of Object.entries(a.routes)) {
    const m = r.mobile;
    const d = r.desktop;
    const rb = b?.routes[route];
    const v = (p, key) => pair(r[p]?.vitals[key], rb ? rb[p]?.vitals[key] : undefined, ms);
    const bytes = (key) => pair(d.bytes[key], rb ? rb.desktop.bytes[key] : undefined, kb);
    console.log(`| \`${route}\` | ${bytes('js_gzip')} | ${bytes('css_gzip')} | ${bytes('font_raw')} | ${d.bytes.requests} | ${v('mobile', 'FCP')} | ${v('mobile', 'LCP')} | ${v('mobile', 'TBT')} | ${(m.vitals.CLS ?? 0).toFixed(3)} | ${v('mobile', 'h1')} | ${v('desktop', 'FCP')} | ${v('desktop', 'LCP')} | ${(d.vitals.CLS ?? 0).toFixed(3)} |`);
  }
  if (a.serviceWorkerFirstVisit) {
    const s = a.serviceWorkerFirstVisit;
    console.log(`\nService worker, first visit to Home: ${s.requestsWithin20s} requests, ${(s.rawBytesWithin20s / 1048576).toFixed(1)} MB (raw) in the first 20 s; caches: ${s.caches.map((c) => `${c.name} (${c.entries})`).join(', ')}`);
  }
} else if (kind === 'ops') {
  const a = load('ops', before);
  const b = after ? load('ops', after) : null;
  console.log('| Operation | Fixture | Time ms | Main thread blocked ms | Longest task ms | Output KB |');
  console.log('|---|---|---:|---:|---:|---:|');
  for (const [key, o] of Object.entries(a.operations)) {
    const ob = b?.operations[key];
    if (b && !ob) continue;
    console.log(`| ${o.op} | ${o.fixture} | ${pair(o.durationMs, ob?.durationMs, ms)} | ${pair(o.blockedMs, ob?.blockedMs, ms)} | ${pair(o.longestTaskMs, ob?.longestTaskMs, ms)} | ${o.outputBytes == null ? (o.error ? 'error' : '–') : kb(o.outputBytes)} |`);
  }
} else if (kind === 'flows') {
  const a = load('flows', before);
  const b = after ? load('flows', after) : null;
  console.log('| Tool | File | Ready ms | First page drawn ms | Result ms |');
  console.log('|---|---|---:|---:|---:|');
  for (const [key, f] of Object.entries(a.flows)) {
    const fb = b?.flows[key];
    const [tool, fixture] = key.split(' | ');
    console.log(`| ${tool} | ${fixture} | ${pair(f.ready, fb?.ready, ms)} | ${pair(f.preview, fb?.preview, ms)} | ${pair(f.result, fb?.result, ms)} |`);
  }
} else {
  console.error('usage: report.mjs routes|ops|flows <before> [after]');
  process.exit(1);
}
