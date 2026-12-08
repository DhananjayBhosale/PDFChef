// A small HTTP/2 + brotli static server for dist/, so throttled measurements see what the
// website's host serves (HTTP/2, compressed text) instead of vite preview's HTTP/1.1, whose
// six-connections-per-host limit queues a route's chunks behind each other on a slow network.
//
//   node scripts/baseline/serve-h2.mjs [--port 4443] [--dir dist]
//
// It makes a throwaway self-signed certificate with the openssl that ships with Git (or any
// openssl on PATH) in output/baseline/cert/. Clients must ignore certificate errors
// (Playwright: ignoreHTTPSErrors: true). Paths without an extension fall back to index.html,
// like the site's single-page routing.
import http2 from 'node:http2';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { brotliCompressSync, constants as zlib } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const port = Number(arg('port', '4443'));
const dir = path.resolve(root, arg('dir', process.env.PDF_CHEF_DIST_DIR || 'dist'));

const certDir = path.join(root, 'output/baseline/cert');
const keyFile = path.join(certDir, 'key.pem');
const certFile = path.join(certDir, 'cert.pem');
if (!fs.existsSync(certFile)) {
  fs.mkdirSync(certDir, { recursive: true });
  const candidates = ['openssl', 'C:/Program Files/Git/usr/bin/openssl.exe'];
  let made = false;
  for (const bin of candidates) {
    try {
      execFileSync(bin, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyFile, '-out', certFile,
        '-days', '30', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
      made = true;
      break;
    } catch { /* try the next openssl */ }
  }
  if (!made) throw new Error('openssl not found; cannot make a local certificate');
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm', '.txt': 'text/plain',
  '.xml': 'application/xml', '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream',
  '.traineddata': 'application/octet-stream', '.pdf': 'application/pdf',
};
const COMPRESS = new Set(['.html', '.js', '.mjs', '.css', '.json', '.webmanifest', '.svg', '.txt', '.xml', '.wasm', '.ttf', '.otf', '.traineddata', '.pfb']);
const cache = new Map();

function load(urlPath) {
  let rel = decodeURIComponent(urlPath.split('?')[0]);
  let file = path.join(dir, rel);
  if (!file.startsWith(dir)) return null;
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    if (path.extname(rel)) return null;
    file = path.join(dir, 'index.html');
  }
  if (cache.has(file)) return cache.get(file);
  const ext = path.extname(file).toLowerCase();
  const body = fs.readFileSync(file);
  const entry = { type: TYPES[ext] || 'application/octet-stream', body, br: null };
  if (COMPRESS.has(ext) && body.length > 1024) {
    entry.br = brotliCompressSync(body, { params: { [zlib.BROTLI_PARAM_QUALITY]: 5 } });
  }
  cache.set(file, entry);
  return entry;
}

const server = http2.createSecureServer({
  key: fs.readFileSync(keyFile),
  cert: fs.readFileSync(certFile),
  allowHTTP1: true,
});
server.on('request', (req, res) => {
  const entry = load(req.url);
  if (!entry) {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
    return;
  }
  const acceptsBr = /\bbr\b/.test(req.headers['accept-encoding'] || '');
  const headers = { 'content-type': entry.type, 'cache-control': 'no-store' };
  if (entry.br && acceptsBr) {
    headers['content-encoding'] = 'br';
    headers['content-length'] = entry.br.length;
    res.writeHead(200, headers);
    res.end(entry.br);
  } else {
    headers['content-length'] = entry.body.length;
    res.writeHead(200, headers);
    res.end(entry.body);
  }
});
server.listen(port, '127.0.0.1', () => {
  console.log(`serving ${path.relative(root, dir) || '.'} on https://127.0.0.1:${port} (HTTP/2, brotli)`);
});
