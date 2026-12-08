# Baseline scripts

Measurements and screenshots of the built web app, written to `output/` (git-ignored).
QA files only: the PDFs are made by `fixtures.mjs`, and the sweep uses `qa-sample.pdf` and
`tests/fixtures/`.

## Speed

```sh
npm run build
npm run baseline:fixtures                   # output/baseline/fixtures (small, large, scanned)
npm run baseline:serve                      # HTTP/2 + brotli on https://127.0.0.1:4443 (dist/ or $PDF_CHEF_DIST_DIR)
npm run preview -- --port 4173 --strictPort --host 127.0.0.1   # for the service-worker pass and the flows
npm run dev -- --port 4195 --strictPort     # for the operations benchmark
npm run baseline:routes -- --label <name>   # output/baseline/routes-<name>.json
npm run baseline:ops -- --label <name>      # output/baseline/ops-<name>.json
npm run baseline:flows -- --label <name>    # output/baseline/flows-<name>.json
node scripts/baseline/business-docs.mjs --url <preview> --label <name>
npm run baseline:chunks                     # needs a build with source maps
node scripts/baseline/report.mjs routes|ops|flows <before> [after]   # Markdown tables
```

Routes are measured over HTTP/2: vite preview's HTTP/1.1 six-connection limit distorts throttled runs.
To measure a change without touching `dist/`, build with `PDF_CHEF_DIST_DIR=output/after/dist` and
serve that folder on another port (`PDF_CHEF_DIST_DIR=output/after/dist npx vite preview --port 4174`).

## Screens

```sh
SCREENS_URL=http://127.0.0.1:4173 node scripts/baseline/screens.mjs --run <name> [--workers 4] [--only merge,home] [--pass main|text|locales|all]
node scripts/baseline/contact-sheets.mjs --run <name>
```

`screens.mjs` captures every route and state at 360, 768, 1280 and 1920 px in light and dark, and
records overflow, clipped text and console errors per capture. `contact-sheets.mjs` writes labelled
sheets and a coverage table to `output/screens/<name>/`. The comments at the top of each script list
the states and passes.
