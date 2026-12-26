// A conversion goes on while its tab is hidden. A hidden tab gets no screen frames, so work that
// waits for one stops until the person comes back. Playwright keeps every tab "visible", so this
// talks to Chromium directly. Needs the built app, not the dev server. Uses its own small PDF only.
//
//   PDF_CHEF_URL=http://127.0.0.1:4173 node scripts/verify-hidden-tab.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { chromium } from 'playwright';

const origin = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const pages = Number(process.env.PDF_CHEF_HIDDEN_PAGES || 6);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const folder = await mkdtemp(join(tmpdir(), 'pdfchef-hidden-tab-'));
const pdf = await PDFDocument.create();
for (let page = 1; page <= pages; page += 1) pdf.addPage([595, 842]).drawText(`Page ${page}`, { x: 40, y: 780, size: 24 });
const file = join(folder, 'pages.pdf');
await writeFile(file, await pdf.save());

const chrome = spawn(chromium.executablePath(), ['--headless=new', '--use-mock-keychain', '--remote-debugging-port=0', `--user-data-dir=${folder}/profile`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
try {
  let address;
  for (let tries = 0; !address && tries < 100; tries += 1) {
    await sleep(200);
    address = await readFile(`${folder}/profile/DevToolsActivePort`, 'utf8').catch(() => undefined);
  }
  assert.ok(address, 'Chromium did not start');
  const [port, path] = address.trim().split('\n');
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const answers = new Map();
  let last = 0;
  socket.onmessage = ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    answers.get(id)?.(error ? Promise.reject(new Error(error.message)) : result);
    answers.delete(id);
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve) => {
    answers.set(++last, resolve);
    socket.send(JSON.stringify({ id: last, method, params, sessionId }));
  });
  const { targetId } = await send('Target.createTarget', { url: `${origin}/robots.txt` });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true }, sessionId)).result.value;
  const until = async (expression, what, ms = 30_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await evaluate(expression)) return;
    assert.fail(`${what}. On screen: ${await evaluate("[...document.querySelectorAll('[role=status]')].map((e) => e.textContent.trim()).join(' | ')")}`);
  };

  await until("location.origin !== 'null' && document.readyState === 'complete'", 'The site did not open');
  await evaluate(`localStorage.setItem('pdfchef.locale.v1', 'en-US');
    localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({ onboardingComplete: true, keepLocalHistory: false, autoDownload: false, confirmLargeJobs: false }));
    sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true')`);
  await send('Page.navigate', { url: `${origin}/pdf-to-jpg` }, sessionId);
  await until("!!document.querySelector('input[type=file]')", 'PDF to JPG did not open');
  const { root } = await send('DOM.getDocument', { depth: 1 }, sessionId);
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' }, sessionId);
  await send('DOM.setFileInputFiles', { files: [file], nodeId }, sessionId);
  const convert = `[...document.querySelectorAll('button')].find((b) => /^Convert \\d+ pages?$/.test((b.getAttribute('aria-label') || b.textContent).trim()) && !b.disabled)`;
  await until(`!!${convert}`, 'The Convert button did not appear');
  await sleep(4000); // The preview finishes while the tab is still in front, also on a busy computer.

  const front = await send('Target.createTarget', { url: 'about:blank' });
  await send('Target.activateTarget', { targetId: front.targetId });
  await until('document.hidden', 'The tab was not hidden', 5000);
  const started = Date.now();
  await evaluate(`${convert}.click()`);
  await until("/More actions for/.test(document.body.innerHTML)", 'The conversion stopped in a hidden tab', 60_000);
  assert.equal(await evaluate('document.hidden'), true);
  console.log(`Hidden tab: PDF to JPG converted ${pages} pages in ${Date.now() - started} ms.`);
  socket.close();
} finally {
  const closed = new Promise((resolve) => chrome.once('exit', resolve));
  chrome.kill();
  await closed;
  await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
