#!/usr/bin/env node
/**
 * pack-assets.mjs - minify, bundle and content-version the staged upload.
 *
 * Runs inside tools/deploy-pages.mjs on `.pages-dist` only; source files in the
 * repository stay readable. The build:
 *   - minifies every top-level .js and .css with esbuild;
 *   - bundles the home page's critical stylesheets into one hashed core CSS
 *     file and the deferred component stylesheets/scripts into one hashed CSS
 *     and one hashed JS file (same order as the HTML);
 *   - gives every local CSS/JS reference a content stamp (`?v=<hash>`) and sets
 *     the app.js stamp to the build stamp the service worker reads;
 *   - rewrites the staged site.js shell list to the versioned bundle URLs;
 *   - raises CSS/JS cache to one year immutable in the staged _headers.
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const require = createRequire(import.meta.url);
let esbuild = null;
try {
  esbuild = require("esbuild");
} catch {
  esbuild = null;
}

export const COMPONENT_CSS = [
  "glide-select.css",
  "jelly-radio.css",
  "analytics-chart.css",
  "rubber-segment.css",
  "squish-switch.css",
  "swipe-row.css",
  "animated-counter.css",
  "comet-dial.css",
  "time-undo.css",
  "stepper.css",
  "inline-menu.css",
  "switch-mode.css",
];

export const COMPONENT_JS = [
  "glide-select.js",
  "jelly-radio.js",
  "rubber-segment.js",
  "squish-switch.js",
  "swipe-row.js",
  "animated-counter.js",
  "comet-dial.js",
  "analytics-chart.js",
  "time-undo.js",
  "stepper.js",
  "inline-menu.js",
  "switch-mode.js",
  "motion.js",
];

export function minifyText(code, loader) {
  if (!esbuild) {
    console.warn("pack-assets: esbuild is not installed; shipping unminified assets");
    return code;
  }
  const result = esbuild.transformSync(code, {
    loader,
    minify: true,
    charset: "utf8",
    legalComments: "none",
    ...(loader === "js" ? { target: "es2020" } : {}),
  });
  return result.code;
}

const hashOf = (text) => createHash("sha256").update(text).digest("hex").slice(0, 10);

/** Rewrite local stylesheet/script refs in one HTML document. */
export function rewriteHtml(html, { coreFile, componentsCssFile, componentsJsFile, assetHashes, stamp }) {
  let out = html;
  // Index: twelve component stylesheet links -> one deferred bundle.
  const componentLinks = new RegExp(
    COMPONENT_CSS.map((f) => `\\s*<link\\s+rel="stylesheet"\\s+href="/?${f.replace(".", "\\.")}(?:\\?[^"]*)?"\\s+media="print"\\s*/>`).join("") + "\\s*",
    "i"
  );
  const componentScripts = new RegExp(
    COMPONENT_JS.map((f) => `\\s*<script\\s+type="text/plain"\\s+src="/?${f.replace(".", "\\.")}(?:\\?[^"]*)?"\\s+data-defer-component></script>`).join("") + "\\s*",
    "i"
  );
  if (componentLinks.test(out) && componentScripts.test(out)) {
    out = out.replace(componentLinks, `\n    <link rel="stylesheet" href="${componentsCssFile}" media="print" />\n`);
    out = out.replace(componentScripts, `\n    <script type="text/plain" src="${componentsJsFile}" data-defer-component></script>\n`);
    // Critical pair -> one core stylesheet.
    out = out
      .replace(/\s*<link\s+rel="stylesheet"\s+href="styles\.css(?:\?[^"]*)?"\s*\/>\s*<link\s+rel="stylesheet"\s+href="ui\.css(?:\?[^"]*)?"\s*\/>/, `\n    <link rel="stylesheet" href="${coreFile}" />`);
    // Stamp app.js with the build stamp (the service worker reads it).
    out = out.replace(/(<script\s+src=")app\.js(?:\?v=[^"]*)?(")/, `$1app.js?v=${stamp}$2`);
  } else {
    // Document pages: styles.css + pages.css + ui.css -> core + pages.
    const links = /(\s*<link\s+rel="stylesheet"\s+href=")(\/?)styles\.css(?:\?[^"]*)?("\s*\/>)\s*(<link\s+rel="stylesheet"\s+href=")(\/?)pages\.css(?:\?[^"]*)?("\s*\/>)\s*(<link\s+rel="stylesheet"\s+href=")(\/?)ui\.css(?:\?[^"]*)?("\s*\/>)/;
    if (links.test(out)) {
      const abs = /href="\/styles\.css"/.test(out) ? "/" : "";
      out = out.replace(
        links,
        (m, a, s1, b, c, s2, d, e, s3, f) =>
          `${a}${abs}${coreFile}${b}\n    ${c}${abs}pages.css?v=${assetHashes.get("pages.css")}${d}`
      );
    }
  }
  // Any remaining local CSS/JS reference gets its own content stamp.
  out = out.replace(/\b(href|src)="(\/?)([a-z0-9.-]+\.(?:css|js))(?:\?[^"]*)?"/gi, (match, attr, slash, name) => {
    if (name === coreFile || name === componentsCssFile || name === componentsJsFile) return match;
    if (name === "app.js") return `${attr}="${slash}app.js?v=${stamp}"`;
    const hash = assetHashes.get(name);
    return hash ? `${attr}="${slash}${name}?v=${hash}"` : match;
  });
  return out;
}

export function packDirectory(dir) {
  const files = readdirSync(dir).filter((name) => /\.(?:js|css|html)$/.test(name));
  const originals = new Map(files.map((name) => [name, readFileSync(join(dir, name), "utf8")]));
  const minified = new Map();
  for (const name of files) {
    if (name.endsWith(".html")) continue;
    minified.set(name, minifyText(originals.get(name), name.endsWith(".css") ? "css" : "js"));
  }

  // Bundles: critical CSS, deferred component CSS and deferred component JS.
  const coreCss = minifyText(
    `${originals.get("styles.css")}\n${originals.get("ui.css")}`,
    "css"
  );
  const componentsCss = minifyText(
    COMPONENT_CSS.map((f) => originals.get(f) || "").join("\n"),
    "css"
  );
  const componentsJs = minifyText(
    COMPONENT_JS.map((f) => originals.get(f) || "").join("\n;\n"),
    "js"
  );
  const coreFile = `core.${hashOf(coreCss)}.css`;
  const componentsCssFile = `components.${hashOf(componentsCss)}.css`;
  const componentsJsFile = `components.${hashOf(componentsJs)}.js`;
  minified.set(coreFile, coreCss);
  minified.set(componentsCssFile, componentsCss);
  minified.set(componentsJsFile, componentsJs);

  // Per-file content hashes for versioned query stamps.
  const assetHashes = new Map();
  for (const [name, text] of minified) {
    if (name === coreFile || name === componentsCssFile || name === componentsJsFile) continue;
    if (/\.(?:css|js)$/.test(name)) assetHashes.set(name, hashOf(text));
  }
  assetHashes.set(coreFile, hashOf(coreCss));
  assetHashes.set(componentsCssFile, hashOf(componentsCss));
  assetHashes.set(componentsJsFile, hashOf(componentsJs));
  const stamp = hashOf(
    [...minified.entries()]
      .filter(([name]) => /\.(?:css|js)$/.test(name))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, text]) => `${name}:${hashOf(text)}`)
      .join("|")
  );

  // Write minified individual files (kept for source-name compatibility) and bundles.
  for (const [name, text] of minified) writeFileSync(join(dir, name), text);

  // Rewrite HTML documents.
  for (const name of files.filter((f) => f.endsWith(".html"))) {
    const html = rewriteHtml(originals.get(name), {
      coreFile,
      componentsCssFile,
      componentsJsFile,
      assetHashes,
      stamp,
    });
    writeFileSync(join(dir, name), html);
  }

  // Rewrite the staged site.js shell list to the versioned bundle URLs before
  // minifying it (esbuild renames local variables, so do it on the source text).
  const siteSource = originals.get("site.js") || "";
  const shellMatch = /var SHELL_ASSETS\s*=\s*\[[\s\S]*?\];/.exec(siteSource);
  if (shellMatch) {
    const original = /var SHELL_ASSETS\s*=\s*\[([\s\S]*?)\];/.exec(siteSource)[1];
    const base = [...original.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    const keep = base.filter((path) => !/\.(?:css|js)$/.test(path.split("?")[0]));
    const shell = [
      `/${coreFile}`,
      `/${componentsCssFile}`,
      `/pages.css?v=${assetHashes.get("pages.css")}`,
      `/${componentsJsFile}`,
      `/ui.js?v=${assetHashes.get("ui.js")}`,
      `/motion.js?v=${assetHashes.get("motion.js")}`,
      `/csnl-core.js?v=${assetHashes.get("csnl-core.js")}`,
      `/best-plan.js?v=${assetHashes.get("best-plan.js")}`,
      ...keep,
    ];
    const unique = [...new Set(shell)];
    const replacement = `var SHELL_ASSETS = ${JSON.stringify(unique)};`;
    const site = siteSource.replace(shellMatch, replacement);
    writeFileSync(join(dir, "site.js"), minifyText(site, "js"));
  }

  // Long immutable cache for versioned CSS/JS; the worker override stays no-cache.
  const headersPath = join(dir, "_headers");
  const headers = readFileSync(headersPath, "utf8");
  const cached = headers
    .replace(/(\/\*\.css\n\s+Cache-Control:\s*)public, max-age=604800, must-revalidate/g, "$1public, max-age=31536000, immutable")
    .replace(/(\/\*\.js\n\s+Cache-Control:\s*)public, max-age=604800, must-revalidate/g, "$1public, max-age=31536000, immutable");
  writeFileSync(headersPath, cached);

  return { coreFile, componentsCssFile, componentsJsFile, stamp, assetHashes };
}
