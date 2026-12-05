// Renders the link-preview image (WhatsApp, iMessage, social) to public/og-image.png, 1200x630,
// from the logo and tool icons as they are (never redrawn). After changing it, raise ?v= in
// index.html and SHARE_IMAGE in functions/_middleware.js so apps fetch the new image.
// Usage: node scripts/render-share-image.mjs [output.png] [--dark]
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(process.argv.slice(2).find((arg) => !arg.startsWith('--')) ?? join(root, 'public/og-image.png'));
const url = (path) => pathToFileURL(join(root, path)).href;
const tools = [['merge_pdf', 'Merge'], ['split_pdf', 'Split'], ['compress_pdf', 'Compress'], ['edit_pdf', 'Edit'], ['sign_pdf', 'Sign'], ['protect_pdf', 'Protect']];
// Brand colours (docs/brand-guidelines.md): paper, ink-50 glow, raised, paper-200 line, paper-900 text, accent.
const t = process.argv.includes('--dark')
  ? { canvas: '#14120f', glow: '#3a2018', card: '#f2ede5', line: '#34302a', ink: '#f4eee4', soft: '#d3c9ba', accent: '#ff8a70', chip: '#24201b' }
  : { canvas: '#faf7f2', glow: '#fbe9e3', card: '#ffffff', line: '#e6dfd4', ink: '#1d1a16', soft: '#57504a', accent: '#c23a22', chip: '#f2ede5' };

const html = `<!doctype html><meta charset="utf-8"><style>
@font-face{font-family:Inter;src:url(${url('node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2')}) format('woff2');font-weight:100 900}
*{box-sizing:border-box;margin:0}
body{width:1200px;height:630px;overflow:hidden;background:${t.canvas};font-family:Inter,system-ui,sans-serif;color:${t.ink};
  background-image:radial-gradient(circle at 24% 30%,${t.glow} 0,transparent 46%)}
.wrap{display:flex;height:100%;padding:64px 64px 60px 72px;gap:40px;align-items:center}
.left{flex:1 1 0;display:flex;flex-direction:column}
.brand{display:flex;align-items:center;gap:20px}
.brand img{width:120px;height:120px;object-fit:contain}
h1{font-family:"Iowan Old Style",Charter,Georgia,serif;font-weight:600;font-size:90px;line-height:1;letter-spacing:-1px;white-space:nowrap}
p{font-size:44px;line-height:1.16;font-weight:650;letter-spacing:-.6px;margin-top:34px}
p b{color:${t.accent};font-weight:750}
small{display:block;margin-top:10px;font-size:25px;font-weight:600;color:${t.soft};letter-spacing:.1px}
.chips{display:flex;flex-wrap:wrap;gap:12px;margin-top:34px}
.chips span{font-size:27px;font-weight:600;color:${t.soft};background:${t.chip};border-radius:999px;padding:10px 20px}
.grid{flex:0 0 444px;display:grid;grid-template-columns:repeat(3,1fr);gap:16px}
.tool{background:${t.card};border:2px solid ${t.line};border-radius:26px;height:224px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px}
.tool img{width:118px;height:118px}
.tool span{font-size:24px;font-weight:700;color:#1d1a16}
</style><div class="wrap"><div class="left">
<div class="brand"><img src="${url('public/pdf-chef-logo-exact.png')}" alt=""><div><h1>PDF Chef</h1><small>Made by Dhananjay_tech</small></div></div>
<p>The best private PDF tools.<br><b>Files stay on your device.</b></p>
<div class="chips"><span>No uploads</span><span>No account</span><span>Web · Android · iPhone</span></div>
</div><div class="grid">${tools.map(([icon, name]) => `<div class="tool"><img src="${url(`public/tool-icons/tool_icon_${icon}.png`)}" alt=""><span>${name}</span></div>`).join('')}</div></div>`;

const work = mkdtempSync(join(tmpdir(), 'share-image-'));
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  writeFileSync(join(work, 'card.html'), html);
  await page.goto(pathToFileURL(join(work, 'card.html')).href, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: out });
  console.log(`wrote ${out}`);
} finally {
  await browser.close();
  rmSync(work, { recursive: true, force: true });
}
