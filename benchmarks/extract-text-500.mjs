// Extract Text on a 500-page text PDF in the web build: time until "Showing 500 pages.", peak
// memory of the browser (all its processes, sampled every 100 ms) and how many page pictures were
// drawn. Runs the same file `PDF_CHEF_RUNS` times (default 3), each in a fresh browser.
//
// Memory is the resident set summed over the browser's processes, listed once before the file is
// chosen: shared pages count more than once and processes started later are missed. Compare two
// builds with it; do not read it as the browser's real footprint. Desktop Chromium only.
//
//   npm run build && npm run preview -- --port 4173 --strictPort --host 127.0.0.1
//   PDF_CHEF_URL=http://127.0.0.1:4173 node benchmarks/extract-text-500.mjs
import { execFileSync, spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const origin = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const runs = Number(process.env.PDF_CHEF_RUNS || 3);
const PAGES = 500;

const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
for (let n = 1; n <= PAGES; n += 1) {
  const page = pdf.addPage([595, 842]);
  for (let line = 0; line < 40; line += 1) {
    page.drawText(`Page ${n}, line ${line + 1}. The committee reviewed the quarterly figures and agreed the accounts.`, { x: 40, y: 800 - line * 19, size: 10, font });
  }
}
const file = { name: 'text-500.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) };

/** The browser process and everything it started. */
const processTree = (pid) => {
  const table = process.platform === 'win32'
    ? execFileSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'], { encoding: 'utf8' })
      .trim().split(/\r?\n/).map((row) => row.trim().split(/\s+/).map(Number))
    : execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n').map((row) => row.trim().split(/\s+/).map(Number));
  const children = new Map();
  for (const [child, parent] of table) children.set(parent, [...(children.get(parent) ?? []), child]);
  const tree = [];
  const stack = [pid];
  while (stack.length) {
    const next = stack.pop();
    tree.push(next);
    stack.push(...(children.get(next) ?? []));
  }
  return tree;
};

/**
 * Samples the memory in use by `pids` every 100 ms (resident set on macOS and Linux, working set
 * on Windows) and keeps the peak, in MB.
 */
const memorySampler = (pids) => {
  let peak = 0;
  let last = 0;
  if (process.platform === 'win32') {
    // One PowerShell loop: starting a process per sample would itself take longer than 100 ms.
    const loop = spawn('powershell', ['-NoProfile', '-Command',
      `while ($true) { $s = (Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum; [Console]::Out.WriteLine($s); Start-Sleep -Milliseconds 100 }`]);
    loop.stdout.on('data', (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        const mb = Number(line) / 1024 / 1024;
        if (mb > 0) { last = mb; peak = Math.max(peak, mb); }
      }
    });
    return { now: () => last, stop: () => { loop.kill(); return peak; } };
  }
  const sample = () => {
    const rows = execFileSync('ps', ['-o', 'rss=', '-p', pids.join(',')], { encoding: 'utf8' }).trim().split('\n');
    last = rows.reduce((sum, row) => sum + (Number(row) || 0), 0) / 1024;
    peak = Math.max(peak, last);
  };
  sample();
  const timer = setInterval(sample, 100);
  return { now: () => { sample(); return last; }, stop: () => { clearInterval(timer); sample(); return peak; } };
};

const results = [];
const failures = [];
for (let run = 1; run <= runs; run += 1) {
  // Started as a server so its process id is known: memory is that process and its children.
  const server = await chromium.launchServer();
  const pid = server.process().pid;
  const browser = await chromium.connect(server.wsEndpoint());
  let sampler = null;
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block', permissions: ['clipboard-read', 'clipboard-write'] });
    await context.addInitScript(() => {
      localStorage.setItem('pdfchef.locale.v1', 'en-US');
      localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({ onboardingComplete: true, keepLocalHistory: false, autoDownload: false, confirmLargeJobs: false }));
      sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
      window.__pictures = 0;
      const make = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (blob) => { if (blob?.type === 'image/jpeg') window.__pictures += 1; return make(blob); };
    });
    const page = await context.newPage();
    page.setDefaultTimeout(600_000);
    await page.goto(`${origin}/ocr`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1000);
    sampler = memorySampler(processTree(pid));
    await page.waitForTimeout(500);
    const idleMb = sampler.now();
    const started = performance.now();
    await page.locator('input[type=file]').first().setInputFiles(file);
    await page.getByText(`Showing ${PAGES} pages.`, { exact: true }).waitFor();
    const doneMs = Math.round(performance.now() - started);
    // Pictures drawn for the cards on screen arrive just after; let them land before counting.
    await page.waitForTimeout(1500);
    const peakMb = Math.max(sampler.stop(), idleMb);
    const pictures = await page.evaluate(() => window.__pictures);
    const shownPictures = await page.locator('main img[src^="blob:"]').count();
    // Every page's words are copied, not only the pages whose cards are drawn.
    await page.getByRole('button', { name: /Copy all/ }).click();
    const copied = await page.waitForFunction(() => navigator.clipboard.readText().then((text) => (text.length > 0 ? text : null)), null, { timeout: 10_000 })
      .then((handle) => handle.jsonValue());
    const allText = copied.includes('Page 1, line 1.') && copied.includes(`Page ${PAGES}, line 40.`);
    // Scrolling down draws the next cards, with their pictures.
    for (let step = 0; step < 6; step += 1) {
      await page.locator('main article').last().scrollIntoViewIfNeeded();
      await page.waitForTimeout(700);
    }
    const picturesAfterScroll = await page.locator('main img[src^="blob:"]').count();
    const result = { run, doneMs, idleMb: Math.round(idleMb), peakMb: Math.round(peakMb), peakOverIdleMb: Math.round(peakMb - idleMb), pictures, shownPictures, picturesAfterScroll, copiedAllPages: allText };
    console.log(JSON.stringify(result));
    results.push(result);
    if (!allText) failures.push(`run ${run}: Copy all did not hold every page's words`);
    if (picturesAfterScroll <= shownPictures) failures.push(`run ${run}: scrolling drew no more pictures (${shownPictures} → ${picturesAfterScroll})`);
  } finally {
    // The browser may have died, and ps then fails: that must not hide the run's own error.
    try { sampler?.stop(); } catch { /* already stopped */ }
    await browser.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  }
}
const median = (key) => results.map((r) => r[key]).sort((a, b) => a - b)[Math.floor(results.length / 2)];
console.log(`median: done ${median('doneMs')} ms, peak ${median('peakMb')} MB (${median('peakOverIdleMb')} MB over idle), ${median('pictures')} page pictures drawn`);
if (failures.length) {
  console.error(`FAIL\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
