const CACHE_NAME = 'pdf-chef-shell-__PDF_CHEF_CACHE_VERSION__';
const APP_SHELL = [
  '/',
  '/site.webmanifest',
  '/pdf-chef-app-icon-512.png',
  '/pdf-chef-logo-exact.webp',
];
const PRECACHE_ASSETS = /*__PDF_CHEF_PRECACHE__*/ [];
const isHtmlResponse = (response) => (response.headers.get('content-type') || '').toLowerCase().includes('text/html');
// OCR has three engine files, about 1.3 MB each to download, and a browser only ever loads the best
// one it can run. Cache that one. The two checks are those of wasm-feature-detect, which
// tesseract.js picks with; a file left out here still loads from the network and is cached then.
const OCR_ENGINE = /^\/vendor\/tesseract\/core\/tesseract-core-.*lstm\.wasm\.js$/;
const SIMD = [0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11];
const RELAXED_SIMD = [0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15, 1, 13, 0, 65, 1, 253, 15, 65, 2, 253, 15, 253, 128, 2, 11];
// Some strict browser modes have no WebAssembly at all. The rest of the app must still install there.
const runsWasm = (bytes) => typeof WebAssembly === 'object' && WebAssembly.validate(new Uint8Array(bytes));
const ownOcrEngine = () => `/vendor/tesseract/core/tesseract-core-${runsWasm(RELAXED_SIMD) ? 'relaxedsimd-' : runsWasm(SIMD) ? 'simd-' : ''}lstm.wasm.js`;
const filesToPrecache = () => {
  const engine = ownOcrEngine();
  return [...new Set([...APP_SHELL, ...PRECACHE_ASSETS.filter((path) => !OCR_ENGINE.test(path) || path === engine)])];
};
const precache = () => caches.open(CACHE_NAME).then((cache) => cache.addAll(filesToPrecache()));
const ownCache = () => caches.open(CACHE_NAME);

// One build per tab. After a release, or after the old/new switch, the website answers a load with
// another build than this worker's. That tab gets every file from the network, so it never pairs
// its page with this build's files that keep their URL (/vendor/, icons). Tabs of this build keep
// this cache. A page is of this build when its entry script is one this worker precaches. The marks
// are kept in the cache too, because the browser stops an idle worker and the tab outlives it.
const OTHER_BUILD = '/__other-build/';
const otherBuildTabs = new Map();
const isOwnShell = (html) => (html.match(/<script\b[^>]*>/gi) || []).some((tag) => /\btype="module"/i.test(tag)
  && PRECACHE_ASSETS.includes((/\bsrc="([^"]+)"/i.exec(tag) || [])[1]));
const markOtherBuild = (id) => {
  if (!id) return Promise.resolve();
  otherBuildTabs.set(id, true);
  return ownCache().then((cache) => cache.put(OTHER_BUILD + id, new Response('')));
};
const isOtherBuild = async (id) => {
  if (!id) return false;
  if (!otherBuildTabs.has(id)) otherBuildTabs.set(id, Boolean(await (await ownCache()).match(OTHER_BUILD + id)));
  return otherBuildTabs.get(id);
};

const loadPage = async (event) => {
  let response;
  try {
    response = await fetch(event.request);
  } catch {
    return (await (await ownCache()).match('/')) || Response.error();
  }
  // A redirect, such as the old/new switch, is followed by another load.
  if (!isHtmlResponse(response)) return response;
  if (!isOwnShell(await response.clone().text())) event.waitUntil(markOtherBuild(event.resultingClientId));
  else if (response.ok) event.waitUntil(ownCache().then((cache) => cache.put('/', response.clone())));
  return response;
};

const loadFile = async (event) => {
  const request = event.request;
  if (await isOtherBuild(event.clientId)) {
    // A worker started by that tab is of its build too.
    if (request.destination === 'worker' || request.destination === 'sharedworker') event.waitUntil(markOtherBuild(event.resultingClientId));
    return fetch(request);
  }
  const cache = await ownCache();
  const cached = await cache.match(request, { ignoreVary: true });
  // Precached WASM and OCR model fetches have an empty request destination, so any exact
  // cache hit must win before applying the runtime-cache allowlist.
  if (cached && !isHtmlResponse(cached)) return cached;
  const url = new URL(request.url);
  const cacheable = ['script', 'style', 'font', 'worker', 'image'].includes(request.destination)
    || url.pathname.startsWith('/assets/')
    || url.pathname.startsWith('/vendor/tesseract/');
  if (!cacheable) return fetch(request);
  try {
    const response = await fetch(request);
    // Missing static files can receive the SPA HTML fallback. Never persist or
    // serve that fallback as a script, font, image or PDF runtime asset.
    if (isHtmlResponse(response)) return Response.error();
    if (response.ok) event.waitUntil(cache.put(request, response.clone()));
    return response;
  } catch {
    return Response.error();
  }
};

self.addEventListener('install', (event) => {
  event.waitUntil(precache());
  // Let updates wait until the previous worker's tabs close. Those tabs still
  // import the previous build's lazy chunks, whose cache activation removes.
  // A first installation activates normally and claims its initial tab below.
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((name) => name.startsWith('pdf-chef-shell-') && name !== CACHE_NAME).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(request.mode === 'navigate' ? loadPage(event) : loadFile(event));
});
