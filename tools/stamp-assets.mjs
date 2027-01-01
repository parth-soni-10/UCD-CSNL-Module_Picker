#!/usr/bin/env node
/**
 * stamp-assets.mjs - content-stamp every local CSS/JS reference in the committed HTML.
 *
 *   node tools/stamp-assets.mjs          rewrite the committed HTML and site.js
 *   node tools/stamp-assets.mjs --check  fail when a committed stamp is stale
 *
 * Every top-level CSS/JS file gets a 10-hex sha256 content hash. app.js gets a
 * global build stamp over all of those files (plus the normalised site.js and
 * sw.js), so any code change shifts `app.js?v=` and the service worker shell
 * version with it. `site.js` SHELL_ASSETS gets the same per-file stamps as the
 * HTML, so the offline shell caches the exact URLs the pages request.
 *
 * The deployment build (tools/pack-assets.mjs) still minifies and bundles the
 * staged upload and writes staged stamps for the bundle filenames; this script
 * makes the source repository carry honest stamps too.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 10);
const isCodeAsset = (name) => /\.(?:css|js)$/.test(name);

export function stampText() {
  const files = readdirSync(ROOT).sort();
  const codeFiles = files.filter((name) => isCodeAsset(name) && name !== "site.js" && name !== "sw.js");
  const hashes = new Map(codeFiles.map((name) => [name, hash(readFileSync(join(ROOT, name), "utf8"))]));
  const siteText = readFileSync(join(ROOT, "site.js"), "utf8");
  const swText = readFileSync(join(ROOT, "sw.js"), "utf8");
  // A stamp rewrite only adds/replaces ?v=<hash>; normalising it makes this
  // script idempotent while still shifting when site.js code itself changes.
  const normalisedSite = siteText.replace(/\?v=[0-9a-f]{10}\b/g, "");
  const stamp = hash(
    [
      ...codeFiles.map((name) => `${name}:${hashes.get(name)}`),
      `site.js:${hash(normalisedSite)}`,
      `sw.js:${hash(swText)}`,
    ]
      .sort()
      .join("|")
  );
  return { hashes, stamp };
}

export function stampHtml(html, { hashes, stamp }) {
  return html.replace(
    /(\b(?:href|src)=")((?:\/|\.\/)?)([a-z0-9.-]+\.(?:css|js))(?:\?v=[0-9a-f]+)?(")/gi,
    (match, pre, slash, name, post) => {
      if (name === "site.js" || name === "sw.js") return match;
      if (name === "app.js") return `${pre}${slash}${name}?v=${stamp}${post}`;
      const fileHash = hashes.get(name);
      return fileHash ? `${pre}${slash}${name}?v=${fileHash}${post}` : match;
    }
  );
}

export function stampSite(siteJs, { hashes, stamp }) {
  return siteJs.replace(/"(\/[^"?#]+\.(?:css|js))(?:\?v=[0-9a-f]+)?(")/g, (match, path, post) => {
    const name = path.replace(/^\//, "");
    if (name === "site.js" || name === "sw.js") return match;
    const fileHash = name === "app.js" ? stamp : hashes.get(name);
    return fileHash ? `${match.slice(0, match.indexOf(path) + path.length)}?v=${fileHash}${post}` : match;
  });
}

export function planStamps() {
  const { hashes, stamp } = stampText();
  const files = readdirSync(ROOT).filter((name) => name.endsWith(".html")).sort();
  const expected = new Map();
  for (const file of files) {
    const current = readFileSync(join(ROOT, file), "utf8");
    expected.set(file, stampHtml(current, { hashes, stamp }));
  }
  const siteCurrent = readFileSync(join(ROOT, "site.js"), "utf8");
  expected.set("site.js", stampSite(siteCurrent, { hashes, stamp }));
  return { expected, stamp };
}

function main() {
  const check = process.argv.includes("--check");
  const { expected, stamp } = planStamps();
  const stale = [];
  for (const [file, next] of expected) {
    const current = readFileSync(join(ROOT, file), "utf8");
    if (current === next) continue;
    stale.push(file);
    if (!check) writeFileSync(join(ROOT, file), next);
  }
  if (check) {
    if (stale.length) {
      console.error(`stamp-assets: stale asset stamps in ${stale.join(", ")}`);
      console.error("Run `node tools/stamp-assets.mjs` (or `npm run build`) and commit the result.");
      process.exit(1);
    }
    console.log(`stamp-assets: OK (build stamp ${stamp})`);
    return;
  }
  console.log(
    stale.length
      ? `stamp-assets: updated ${stale.join(", ")} (build stamp ${stamp})`
      : `stamp-assets: already current (build stamp ${stamp})`
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
