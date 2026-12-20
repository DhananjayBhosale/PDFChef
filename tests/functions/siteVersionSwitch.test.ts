import assert from 'node:assert/strict';
import test from 'node:test';

import { onRequest } from '../../functions/_middleware.js';

// Old and new version side by side (owner, 25 Nov 2026): a cookie picks the build.
const page = (name: string) => `<!doctype html><html><head><title>t</title></head><body>${name}</body></html>`;
const html = { 'content-type': 'text/html; charset=UTF-8' };
const js = { 'content-type': 'text/javascript' };

const assets = {
  fetch: async (request: Request) => {
    const path = new URL(request.url).pathname;
    if (path === '/__old/') return new Response(page('old build'), { headers: html });
    if (path === '/__old/sw.js') return new Response('// old worker', { headers: js });
    return new Response('missing', { status: 404 });
  },
};

const run = (url: string, { cookie, withOld = true }: { cookie?: string; withOld?: boolean } = {}) => onRequest({
  request: new Request(url, { headers: cookie ? { cookie } : {} }),
  env: withOld ? { ASSETS: assets } : {},
  next: async (request: Request) => (new URL(request.url).pathname === '/sw.js'
    ? new Response('// new worker', { headers: js })
    : new Response(page('new build'), { headers: html })),
});

test('a visitor without the cookie gets the new build, marked so its Settings shows the switch', async () => {
  // Owner, 2 Dec 2026: the new version is the default; the old one is chosen only in Settings.
  const body = await (await run('https://pdfchef.dhananjaytech.app/merge')).text();
  assert.match(body, /new build/);
  assert.match(body, /<meta name="pdfchef-version-switch" content="new" \/>/);
  assert.doesNotMatch(body, /switch\.js/);
  assert.equal(await (await run('https://pdfchef.dhananjaytech.app/sw.js')).text(), '// new worker');
  const chosenNew = await (await run('https://pdfchef.dhananjaytech.app/', { cookie: 'pdfchef_version=new' })).text();
  assert.match(chosenNew, /new build/);
});

test('the old cookie picks the old build, with the switch back to the new one on its page', async () => {
  const cookie = 'theme=dark; pdfchef_version=old';
  const body = await (await run('https://pdfchef.dhananjaytech.app/', { cookie })).text();
  assert.match(body, /old build/);
  assert.match(body, /<script src="\/__version\/switch\.js" defer><\/script>/);
  assert.doesNotMatch(body, /pdfchef-version-switch/);
  assert.equal(await (await run('https://pdfchef.dhananjaytech.app/sw.js', { cookie })).text(), '// old worker');
});

test('a deployment without the old build serves the root build to everyone, with no switch', async () => {
  const body = await (await run('https://pdfchef.dhananjaytech.app/', { withOld: false })).text();
  assert.match(body, /new build/);
  assert.doesNotMatch(body, /switch|pdfchef-version-switch/);
});

test('switching sets the cookie and returns only to a page on this site', async () => {
  const toNew = await run('https://pdfchef.dhananjaytech.app/__version/new?to=%2Fmerge');
  assert.equal(toNew.status, 303);
  assert.equal(toNew.headers.get('location'), '/merge');
  assert.match(toNew.headers.get('set-cookie') ?? '', /^pdfchef_version=new; Path=\/; Max-Age=31536000; SameSite=Lax; Secure$/);
  const toOld = await run('https://pdfchef.dhananjaytech.app/__version/old?to=%2F%2Fevil.example');
  assert.equal(toOld.headers.get('location'), '/');
  assert.match(toOld.headers.get('set-cookie') ?? '', /^pdfchef_version=old;/);
  const script = await run('https://pdfchef.dhananjaytech.app/__version/switch.js');
  assert.match(script.headers.get('content-type') ?? '', /javascript/);
  assert.match(await script.text(), /__version\/new\?to=\//);
});

// Review C-4 / F-1: "/\evil.example" passed the check and the browser then left the site.
test('the version switch only returns to a path on this site', async () => {
  const location = async (to: string) => (await run(`https://pdfchef.dhananjaytech.app/__version/new?to=${encodeURIComponent(to)}`)).headers.get('location');
  for (const outside of ['/\\evil.example', '/\\/evil.example', '/\t/evil.example', '/\n/evil.example', '//evil.example', 'https://evil.example', '/%5Cevil.example/..', '/__version/old', 'merge']) {
    const target = await location(outside);
    assert.ok(target === '/' || !/evil/.test(new URL(target!, 'https://pdfchef.dhananjaytech.app').host), `${JSON.stringify(outside)} -> ${target}`);
    assert.equal(new URL(target!, 'https://pdfchef.dhananjaytech.app').origin, 'https://pdfchef.dhananjaytech.app', JSON.stringify(outside));
  }
  assert.equal(await location('/\\evil.example'), '/');
  assert.equal(await location('/\t/evil.example'), '/');
  // A dot segment collapses to "//" only when the path is resolved: check the resolved path.
  for (const dotted of ['/.//evil.example', '/a/..//evil.example', '/%2e//evil.example', '/./__version/old']) {
    assert.equal(await location(dotted), '/', JSON.stringify(dotted));
  }
  assert.equal(await location('/merge?x=1#top'), '/merge?x=1#top');
});

// Review F-24: the old build's response was fetched only to see that it exists, and left unread.
test('checking for the old build cancels the response it does not read', async () => {
  let cancelled = 0;
  const counting = {
    fetch: async (request: Request) => {
      const response = await assets.fetch(request);
      const body = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(response.status === 200 ? page('old build') : 'missing')); }, cancel() { cancelled += 1; } });
      return new Response(body, { status: response.status, headers: response.headers });
    },
  };
  const response = await onRequest({
    request: new Request('https://pdfchef.dhananjaytech.app/merge'),
    env: { ASSETS: counting },
    next: async () => new Response(page('new build'), { headers: html }),
  });
  assert.match(await response.text(), /new build/);
  assert.equal(cancelled, 1);
});

// Review F-2: the site could be framed by other sites.
test('pages tell browsers not to show them in another site\'s frame', async () => {
  const response = await run('https://pdfchef.dhananjaytech.app/merge');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.equal(response.headers.get('content-security-policy'), "frame-ancestors 'none'");
  const { readFileSync } = await import('node:fs');
  assert.match(readFileSync(new URL('../../public/_headers', import.meta.url), 'utf8'), /^\/\*\n  X-Frame-Options: DENY\n  Content-Security-Policy: frame-ancestors 'none'\n/);
});
