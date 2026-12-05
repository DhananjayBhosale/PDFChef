import assert from 'node:assert/strict';
import test from 'node:test';

import { onRequest } from '../../functions/_middleware.js';

// Both builds get today's link-preview image, although the old build's page names the 1024x500 one.
const oldPage = `<!doctype html><html><head><title>t</title>
<meta property="og:image" content="https://pdfchef.dhananjaytech.app/og-image.png" />
<meta property="og:image:type" content="image/png" />
<meta property="og:image:width" content="1024" />
<meta property="og:image:height" content="500" />
<meta property="og:image:alt" content="PDF Chef original red app logo" />
<meta property="twitter:image" content="https://pdfchef.dhananjaytech.app/og-image.png" />
<meta property="twitter:image:alt" content="PDF Chef original red app logo" />
</head><body>old build</body></html>`;

test('the old build serves the 1200x630 share image', async () => {
  const html = { 'content-type': 'text/html; charset=UTF-8' };
  const response = await onRequest({
    // The old build is chosen in Settings (owner, 2 Dec 2026), so it is the one with the cookie.
    request: new Request('https://pdfchef.dhananjaytech.app/merge', { headers: { cookie: 'pdfchef_version=old' } }),
    env: { ASSETS: { fetch: async () => new Response(oldPage, { headers: html }) } },
    next: async () => new Response('new build', { headers: html }),
  });
  const body = await response.text();
  for (const property of ['og:image', 'twitter:image']) {
    assert.match(body, new RegExp(`<meta property="${property}" content="https://pdfchef\\.dhananjaytech\\.app/og-image\\.png\\?v=2" />`));
  }
  assert.match(body, /<meta property="og:image:width" content="1200" \/>/);
  assert.match(body, /<meta property="og:image:height" content="630" \/>/);
  assert.match(body, /<meta property="og:image:type" content="image\/png" \/>/);
  assert.doesNotMatch(body, /original red app logo|content="1024"|content="500"/);
});
