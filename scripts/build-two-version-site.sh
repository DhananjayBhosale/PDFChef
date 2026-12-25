#!/bin/sh
# The website with the old and the new version side by side (owner, 25 Nov 2026). The new build
# (today's dist/, built first with `npm run build`) goes at the root; the old build, made from a
# git commit, puts its page and service worker in __old/ and its hashed files in assets/.
# functions/_middleware.js picks the version by cookie. Deploy the output folder, not dist/.
#
# Usage: sh scripts/build-two-version-site.sh <output folder> [old commit, default b138376] [previous site folder]
#
# One build per tab (owner, 26 Nov 2026):
# - The old build gets today's service worker (public/sw.js) with its own file list, so both
#   versions follow the same rules.
# - The hashed files of the previous deployment stay in assets/. A tab that was open before this
#   release, and has no complete service-worker cache, can still load its own lazy parts. The
#   previous site folder defaults to the output folder itself when it already holds a deployment
#   (a second deploy on the same day; it waits in <output>.previous until the run succeeds), else
#   to the newest other output/web/deploy-*/site.
# The old build uses today's node_modules, so it needs the same dependencies as that commit.
set -e
OUT=$1
REF=${2:-b138376}
[ -n "$OUT" ] || { echo "usage: build-two-version-site.sh <output folder> [old commit]" >&2; exit 1; }
ROOT=$(cd "$(dirname "$0")/.." && pwd)
# The new build is dist/, or the folder PDF_CHEF_DIST_DIR names (as for npm run build).
DIST=${PDF_CHEF_DIST_DIR:-$ROOT/dist}
[ -f "$DIST/index.html" ] || { echo "run npm run build first" >&2; exit 1; }
DIST=$(cd "$DIST" && pwd)
# The output folder is deleted and rebuilt: only a folder inside output/ that is new, empty or a
# previous site (it has sw.js) is accepted, so a mistyped path cannot remove source files.
OUT=$(node -e 'console.log(require("node:path").resolve(process.argv[1]))' "$OUT")
case "$OUT" in "$ROOT"/output/?*) ;; *) echo "refused: $OUT is not inside $ROOT/output/" >&2; exit 1 ;; esac
[ "$OUT" != "$DIST" ] || { echo "refused: $OUT is the build folder" >&2; exit 1; }
if [ -d "$OUT" ] && [ -n "$(ls -A "$OUT")" ] && [ ! -f "$OUT/sw.js" ]; then
  echo "refused: $OUT is not empty and is not a previous site" >&2; exit 1
fi
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
git -C "$ROOT" archive "$REF" | tar -x -C "$WORK"
ln -s "$ROOT/node_modules" "$WORK/node_modules"
cp "$ROOT/public/sw.js" "$WORK/public/sw.js"
(cd "$WORK" && env -u PDF_CHEF_DIST_DIR npm run build > "$WORK/build.log" 2>&1) || { cat "$WORK/build.log" >&2; exit 1; }
# A previous site in the same folder moves beside it and is deleted only at the very end, so a
# failed run keeps it; the next run picks it up again.
PREVIOUS=$3
if [ -z "$PREVIOUS" ] && [ -f "$OUT.previous/sw.js" ]; then
  PREVIOUS=$OUT.previous
elif [ -z "$PREVIOUS" ] && [ -f "$OUT/sw.js" ]; then
  rm -rf "$OUT.previous"
  mv "$OUT" "$OUT.previous"
  PREVIOUS=$OUT.previous
fi
rm -rf "$OUT"
mkdir -p "$(dirname "$OUT")"
cp -R "$DIST" "$OUT"
find "$OUT" -name .DS_Store -delete
rsync -a --ignore-existing "$WORK/dist/assets/" "$OUT/assets/"
mkdir -p "$OUT/__old"
cp "$WORK/dist/index.html" "$WORK/dist/sw.js" "$OUT/__old/"
# The old version's worker caches its whole list or nothing. Files on it that today's build no longer
# has (the OCR engines' .wasm twins since Dec 2026) come from the old build.
node -e '
  const { cpSync, existsSync, readFileSync } = require("node:fs");
  const [old, out] = process.argv.slice(1);
  const list = (worker) => JSON.parse(readFileSync(`${out}/${worker}`, "utf8").match(/const PRECACHE_ASSETS = (\[[^;]*\]);/)[1]);
  const file = (path) => path === "/" ? "/index.html" : path;
  const added = list("__old/sw.js").map(file).filter((path) => !existsSync(out + path) && existsSync(old + path));
  for (const path of added) cpSync(old + path, out + path);
  if (added.length) console.log(`added ${added.length} files only the old version uses`);
  const missing = ["sw.js", "__old/sw.js"].flatMap(list).map(file).filter((path) => !existsSync(out + path));
  if (missing.length) { console.error(`missing from the site: ${missing.join(", ")}`); process.exit(1); }
' "$WORK/dist" "$OUT"
OUT=$(cd "$OUT" && pwd)
[ -n "$PREVIOUS" ] || PREVIOUS=$(ls -d "$ROOT"/output/web/deploy-*/site 2>/dev/null | grep -v -x "$OUT" | sort | tail -1)
if [ -n "$PREVIOUS" ] && [ -f "$PREVIOUS/sw.js" ]; then
  # Only the files the previous deployment's own workers list, so the folder does not grow with every release.
  node -e '
    const { copyFileSync, existsSync, readFileSync } = require("node:fs");
    const [previous, out] = process.argv.slice(1);
    // Both of its workers: the new build at the root and the old one in __old/.
    const list = ["sw.js", "__old/sw.js"].filter((worker) => existsSync(`${previous}/${worker}`))
      .flatMap((worker) => JSON.parse(readFileSync(`${previous}/${worker}`, "utf8").match(/const PRECACHE_ASSETS = (\[[^;]*\]);/)[1]));
    const kept = [...new Set(list)].filter((path) => path.startsWith("/assets/") && !path.includes("..") && !existsSync(out + path) && existsSync(previous + path));
    for (const path of kept) copyFileSync(previous + path, out + path);
    console.log(`kept ${kept.length} hashed files of the previous deployment (${previous})`);
  ' "$PREVIOUS" "$OUT"
else
  echo "no previous deployment folder found: its hashed files are not kept"
fi
[ "$PREVIOUS" != "$OUT.previous" ] || rm -rf "$OUT.previous"
# Make Fillable's field detector and its WebAssembly runtime (Dec 2026): never in dist/ (precached,
# packaged into the apps), so they are copied from output/models/ (git-ignored; see its README.md).
# The names and SHA-256 are the ones services/formFieldModel.ts asks for. PDF_CHEF_SKIP_MODELS=1
# deploys without them: Detect fields then uses basic detection.
if [ "${PDF_CHEF_SKIP_MODELS:-}" != "1" ]; then
  mkdir -p "$OUT/models"
  node -e '
    const { copyFileSync, existsSync, readFileSync } = require("node:fs");
    const { createHash } = require("node:crypto");
    const { gunzipSync } = require("node:zlib");
    const [root, out] = process.argv.slice(1);
    const source = readFileSync(`${root}/services/formFieldModel.ts`, "utf8");
    const files = [...source.matchAll(/path: [\x27"]([^\x27"]+)[\x27"],\s*sha256: [\x27"]([0-9a-f]{64})[\x27"]/g)].map(([, path, sha]) => ({ path, sha }));
    if (files.length !== 2) throw new Error("could not read the detector file names from services/formFieldModel.ts");
    for (const { path, sha } of files) {
      const from = `${root}/output/models/${path}`;
      if (!existsSync(from)) { console.error(`missing ${from} (see output/models/README.md, or set PDF_CHEF_SKIP_MODELS=1)`); process.exit(1); }
      if (createHash("sha256").update(gunzipSync(readFileSync(from))).digest("hex") !== sha) { console.error(`${from} does not match its SHA-256`); process.exit(1); }
      copyFileSync(from, `${out}/models/${path}`);
    }
    console.log(`copied ${files.length} detector files into models/`);
  ' "$ROOT" "$OUT"
fi
echo "two-version site in $OUT (old: $REF)"
