/**
 * One route list and one page list: guard tests.
 *
 *   node --test tests/site.test.mjs
 *
 * Every consumer of the site's addresses reads `site.js`: the router, the agent
 * documents, the local dev server, the service worker shell, the sitemap build
 * and the links in the pages. These tests fail when one of them keeps a copy
 * that can drift, or when a route or page is added in one place only.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import site from "../site.js";
import { PAGES as SITEMAP_PAGES, SITE as SITEMAP_SITE } from "../tools/build-sitemap.mjs";
import {
  DOCUMENTS,
  HTML_ALIASES,
  MARKDOWN_ALIASES,
  SITE as DOCS_SITE,
} from "../functions/_agent-docs.js";
import router, { ROUTES } from "../functions/_router.js";

const require = createRequire(import.meta.url);
const ROOT = new URL("../", import.meta.url);
const read = (name) => readFile(new URL(name, ROOT), "utf8");

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

test("one route list drives the router, the dev server and the function files", async () => {
  const paths = site.ROUTES.map((route) => route.path);
  assert.ok(paths.length >= 5, "the route list must not be empty");
  assert.equal(new Set(paths).size, paths.length, "route paths are unique");

  // The router's table is exactly the shared list, derived at load time.
  assert.deepEqual(Object.keys(ROUTES).sort(), [...paths].sort());
  const routerSource = await read("functions/_router.js");
  for (const route of site.ROUTES) {
    assert.match(route.path, /^(?:\/\.netlify\/functions\/|\/api\/)[a-z0-9-]+$/);
    assert.match(route.module, /^netlify\/functions\/[a-z0-9-]+\.js$/);
    assert.equal(typeof ROUTES[route.path].handler, "function", `${route.path} has a handler in the router`);
    const mod = require(`../${route.module}`);
    assert.equal(typeof mod.handler, "function", `${route.module} must export a handler`);
    assert.ok(
      routerSource.includes(`"../${route.module}"`),
      `functions/_router.js must import ${route.module}, so Pages bundles it`
    );
  }

  // A function module with a handler but no route is the other half of drift.
  const files = (await readdir(new URL("../netlify/functions/", import.meta.url))).filter(
    (name) => name.endsWith(".js") && !name.startsWith("_")
  );
  for (const file of files) {
    const mod = require(`../netlify/functions/${file}`);
    if (typeof mod.handler !== "function") continue;
    assert.ok(
      site.ROUTES.some((route) => route.module === `netlify/functions/${file}`),
      `${file} exports a handler but has no route in site.js`
    );
  }

  // The local dev server mounts the same list instead of naming paths itself.
  const server = await read("server.js");
  assert.match(server, /for \(const route of site\.ROUTES\)/, "server.js must read site.ROUTES");
  assert.ok(
    !/\/\.netlify\/functions\/[a-z-]+/.test(server),
    "server.js must not list an endpoint path of its own"
  );
});

test("the suggestion form posts to a live route, not a dead path", async () => {
  const html = await read("index.html");
  const app = await read("app.js");
  const sw = await read("sw.js");
  const form = html.match(/<form\b[^>]*\bid="suggest-form"[\s\S]*?>/);
  assert.ok(form, "the home page has the suggestion form");
  const action = form[0].match(/\baction="([^"]+)"/);
  assert.ok(action, "the suggestion form has an action");
  const path = action[1];
  assert.equal(path, "/api/suggestions", "the suggestion form posts to the live suggestion route");
  assert.ok(!/netlify/i.test(form[0]), "the suggestion form carries no old host wording");
  const route = site.ROUTES.find((r) => r.path === path);
  assert.ok(route, `${path} must be in site.ROUTES`);
  assert.equal(typeof ROUTES[path].handler, "function", `${path} must have a router handler`);
  assert.equal(route.module, "netlify/functions/suggestions.js");
  assert.ok(app.includes(`fetch("${path}"`), "app.js must submit to the same path as the form action");
  assert.ok(!app.includes("/.netlify/functions/suggestions"), "app.js must not call the old suggestion path");
  assert.ok(
    sw.includes('startsWith("/api/")'),
    "the service worker must leave the suggestion route network-only"
  );
});

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

test("one page list drives the build, the sitemap, the documents and the router aliases", async () => {
  // Every published HTML file is in the list, and every listed file exists.
  const htmlFiles = (await readdir(ROOT)).filter((name) => name.endsWith(".html")).sort();
  assert.deepEqual(site.PAGES.map((page) => page.file).sort(), htmlFiles);

  const routed = site.PAGES.filter((page) => page.path !== null);
  for (const page of routed) {
    assert.ok(page.path.startsWith("/"), `${page.file} needs a canonical path`);
    assert.match(page.priority, /^\d\.\d$/, `${page.path} needs a sitemap priority`);
  }

  // The sitemap build takes its pages from the one list.
  assert.equal(SITEMAP_SITE, site.SITE);
  assert.deepEqual(
    SITEMAP_PAGES.map((page) => page.loc),
    routed.map((page) => `${site.SITE}${page.path}`)
  );
  assert.deepEqual(
    SITEMAP_PAGES.map((page) => page.source),
    routed.map((page) => page.file)
  );
  assert.deepEqual(
    SITEMAP_PAGES.map((page) => page.priority),
    routed.map((page) => page.priority)
  );
  const sitemap = await read("sitemap.xml");
  const locations = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
  assert.deepEqual(locations, SITEMAP_PAGES.map((page) => page.loc));

  // The documents, Markdown aliases and clean-URL redirects follow the same list.
  const documented = site.PAGES.filter((page) => page.path !== null && page.markdown);
  assert.equal(DOCS_SITE, site.SITE);
  assert.deepEqual([...DOCUMENTS.keys()], documented.map((page) => page.path));
  assert.deepEqual([...MARKDOWN_ALIASES.keys()], documented.map((page) => page.markdown));
  assert.deepEqual(
    [...HTML_ALIASES.entries()],
    routed.map((page) => [`/${page.file}`, page.path])
  );
  for (const page of documented) {
    const doc = DOCUMENTS.get(page.path);
    assert.equal(doc.alternate, page.markdown, `${page.path} alternate link`);
    assert.equal(doc.file, `/${page.file}`, `${page.path} HTML fallback`);
    assert.ok(doc.markdown.length > 500, `${page.path} Markdown body`);
  }
});

test("the service worker shell derives its page URLs and assets from the one list", async () => {
  const sw = await read("sw.js");
  assert.match(sw, /importScripts\(`\/site\.js\?v=\$\{VERSION\}`\)/, "worker reads site.js");
  assert.match(sw, /self\.CSNLSite\.shellPageUrls\(\)/, "shell pages come from the page list");
  assert.match(sw, /self\.CSNLSite\.SHELL_ASSETS/, "shell assets come from the site list");
  assert.match(sw, /`\/app\.js\?v=\$\{stamp\}`/, "the shell still follows the stamp");
  assert.deepEqual(site.shellPageUrls(), ["/", "/about", "/contact", "/privacy"]);

  // The pages in the shell are exactly the pages marked `shell`.
  assert.ok(site.PAGES.some((page) => page.shell));
  for (const page of site.PAGES) {
    if (page.shell) assert.ok(page.path !== null, `${page.file} cannot be a shell page without a path`);
  }
  const shellPath = (asset) => asset.split("?")[0];
  assert.ok(site.SHELL_ASSETS.every((asset) => asset.startsWith("/")));
  assert.ok(site.SHELL_ASSETS.some((asset) => shellPath(asset) === "/csnl-core.js"));
  assert.ok(!site.SHELL_ASSETS.some((asset) => shellPath(asset) === "/app.js"), "app.js is added with the stamp");
});

test("the offline shell caches every local file the shell page loads", async () => {
  const shellPages = site.PAGES.filter((page) => page.shell);
  assert.ok(shellPages.length > 0, "at least one page must be in the shell");

  for (const page of shellPages) {
    const html = await read(page.file);
    const refs = [
      ...[...html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map((match) => match[1]),
      ...[
        ...html.matchAll(/<link[^>]*\srel="(?:stylesheet|preload|manifest|icon|apple-touch-icon)"[^>]*\shref="([^"]+)"/g),
      ].map((match) => match[1]),
    ];
    assert.ok(refs.length > 0, `${page.file} must load local assets`);
    for (const ref of refs) {
      if (/^(?:https?:)?\/\//.test(ref)) continue; // another origin is not part of this shell
      const path = "/" + ref.replace(/^\/+/, "").replace(/\?.*$/, "");
      if (path === "/app.js") {
        assert.match(html, /app\.js\?v=/, "app.js is added with the stamp by sw.js");
        continue;
      }
      assert.ok(
        site.SHELL_ASSETS.some((asset) => asset.split("?")[0] === path),
        `${page.file} loads ${path} but the offline shell does not cache it`
      );
    }
  }

  // Every font styles.css names must be in the shell too.
  const css = await read("styles.css");
  for (const match of css.matchAll(/url\("([^"]+\.woff2)"\)/g)) {
    const path = "/" + match[1].replace(/^\.?\/+/, "");
    assert.ok(site.SHELL_ASSETS.includes(path), `styles.css loads ${path} but the offline shell does not cache it`);
  }

  // Every cached shell asset is a real file, so install cannot fail on a typo.
  for (const asset of site.SHELL_ASSETS) {
    const info = await stat(new URL("." + asset.split("?")[0], ROOT));
    assert.ok(info.isFile(), `${asset} must be a file in the deploy`);
  }
});

test("the design rules hold: plain counts, static footnote dot, 12px floor", async () => {
  const cssFiles = (await readdir(ROOT)).filter((name) => name.endsWith(".css"));
  const rule = (css, selector) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
    return match ? match[1] : "";
  };
  const css = await read("styles.css");

  // S2: real filters are 6px, counts and badge are plain, status is dot + text.
  assert.match(css, /\n\.ts-chip\s*\{[^}]*border-radius:\s*var\(--radius-sm\)/);
  assert.match(await read("index.html"), /data-rs-radius="6"/);
  assert.doesNotMatch(rule(css, ".theme-count"), /border-radius|background/);
  assert.doesNotMatch(rule(css, ".csnl-badge"), /border-radius|background|border:/);
  assert.doesNotMatch(rule(css, ".status-pill"), /border-radius|background|border:/);

  // S3: the footnote dot is static.
  assert.doesNotMatch(rule(css, ".fn-dot"), /animation/);

  // S4: no visible text below 12px in any stylesheet.
  for (const file of cssFiles) {
    const source = await read(file);
    for (const match of source.matchAll(/font-size:\s*([0-9.]+)px/g)) {
      const size = Number(match[1]);
      assert.ok(size === 0 || size >= 12, `${file} sets font-size ${size}px`);
    }
  }
  assert.match(await read("index.html"), /data-dial-unit="Credits"/);
});

test("the tablet and phone controls keep a 44px minimum tap target", async () => {
  const css = await read("styles.css");
  const marker = "@media (max-width: 960px)";
  const start = css.lastIndexOf(marker);
  assert.ok(start >= 0, "styles.css must keep the <=960px tap-target block");
  const open = css.indexOf("{", start);
  let depth = 0;
  let end = -1;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  assert.ok(end > open, "the <=960px tap-target block must be closed");
  const block = css.slice(open + 1, end);
  assert.doesNotMatch(block, /@media/, "the tap-target block must not nest another media query");
  const clean = block.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [];
  for (const match of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const selector of match[1].split(",")) {
      rules.push({ selector: selector.trim(), body: match[2] });
    }
  }
  const bodyFor = (selector) => rules.filter((rule) => rule.selector === selector).map((rule) => rule.body);
  const floor = (selector, property) => {
    let value = 0;
    for (const body of bodyFor(selector)) {
      const match = new RegExp(`(?:^|[;\\s])${property}:\\s*([0-9.]+)px`).exec(body);
      if (match) value = Math.max(value, Number(match[1]));
    }
    return value;
  };
  const heightAtLeast = (selector, minimum = 44) => {
    const height = Math.max(floor(selector, "min-height"), floor(selector, "height"));
    assert.ok(height >= minimum, `${selector} must be at least ${minimum}px high in the <=960px block, got ${height}px`);
  };
  const widthAtLeast = (selector, minimum = 44) => {
    const width = Math.max(floor(selector, "min-width"), floor(selector, "width"));
    assert.ok(width >= minimum, `${selector} must be at least ${minimum}px wide in the <=960px block, got ${width}px`);
  };

  // Targets that must be 44px in both directions.
  for (const selector of [
    ".btn",
    ".icon-btn",
    ".ts-chip",
    ".timing-summary[data-rubber-segment] .ts-chip",
    ".swap-offering",
    ".toast-undo",
    ".add-core-btn",
    ".retry-module",
    ".fn-links a",
    ".csnl-source",
    ".doc-nav a",
    ".doc-card a.doc-cta",
    ".im-trigger",
    ".summary-item .s-x",
  ]) {
    heightAtLeast(selector);
    widthAtLeast(selector);
  }
  // The compare clear button is also a .btn, so its height comes from .btn;
  // its width needs its own floor because the label is only one character.
  widthAtLeast(".cmp-clear");
  // Jelly Radio shrinks its resting chip to 0.96; 46px becomes 44.16px.
  heightAtLeast(".sem-chip", 46);
  widthAtLeast(".sem-chip", 46);

  // Targets that span their row only need a height floor.
  for (const selector of [
    ".best-plan .btn",
    ".best-plan .bp-use",
    ".best-plan .bp-chip-x",
    ".cmp-pick",
    ".report-link",
    ".theme-toggle",
    ".input",
    ".search",
    "select.input",
    ".skip-link",
    ".doc-brand",
    ".im-item",
    ".sr-action",
    ".offering",
    ".glide-select__trigger",
    ".pref.squish-switch",
  ]) {
    heightAtLeast(selector);
  }
  // Component sizes that come from a token rather than a CSS box property.
  assert.match(rules.find((rule) => rule.selector === ".glide-select__menu")?.body || "", /--gs-row:\s*44px/);
  assert.match(rules.find((rule) => rule.selector === '.stp[data-stp-size="sm"]')?.body || "", /--stp-btn:\s*44px/);
});

test("the eight phone/tablet side-tab and timetable controls keep a 44px hit area", async () => {
  const html = await read("index.html");
  const tabs = ["side-tab-selection", "side-tab-plans", "side-tab-compare", "side-tab-suggest"];
  const buttons = ["shortcuts-btn", "ics-btn", "share-btn", "print-btn"];
  const sideTabs = html.slice(html.indexOf('class="side-tabs"'), html.indexOf('id="side-panel-selection"'));
  for (const id of tabs) {
    const tag = new RegExp(`<button[^>]*id="${id}"[^>]*>`).exec(html)?.[0] || "";
    assert.match(tag, /class="[^"]*\bui-tab\b/, `${id} must keep the ui-tab class`);
    assert.ok(sideTabs.includes(`id="${id}"`), `${id} must sit inside .side-tabs`);
  }
  const ttActions = html.slice(html.indexOf('class="tt-actions"'), html.indexOf('id="sem-selector"'));
  for (const id of buttons) {
    const tag = new RegExp(`<button[^>]*id="${id}"[^>]*>`).exec(html)?.[0] || "";
    assert.match(tag, /class="[^"]*\bbtn\b/, `${id} must keep the btn class`);
    assert.ok(ttActions.includes(`id="${id}"`), `${id} must sit inside .tt-actions`);
  }

  const css = await read("ui.css");
  const selectorAt = css.indexOf(".col-side .ui-tab::after");
  assert.ok(selectorAt > -1, "ui.css must define the side-tab hit area");
  const mediaAt = css.lastIndexOf("@media screen and (max-width: 960px)", selectorAt);
  assert.ok(mediaAt > -1, "the hit-area rules must sit in the <=960px media query");
  const bodyStart = css.indexOf("{", mediaAt);
  let depth = 0;
  let end = -1;
  for (let i = bodyStart; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) { end = i; break; }
    }
  }
  assert.ok(end > bodyStart, "the hit-area media query must close");
  const clean = css.slice(bodyStart + 1, end).replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [];
  for (const match of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const selector of match[1].split(",")) rules.push({ selector: selector.trim(), body: match[2] });
  }
  const bodyFor = (selector) => rules.filter((rule) => rule.selector === selector).map((rule) => rule.body).join(";");
  for (const selector of [".col-side .ui-tab", ".tt-actions .btn"]) {
    assert.match(bodyFor(selector), /position:\s*relative/, `${selector} must anchor its hit area`);
  }
  for (const selector of [".col-side .ui-tab::after", ".tt-actions .btn::after"]) {
    const body = bodyFor(selector);
    assert.match(body, /content:\s*""/, `${selector} must generate an invisible hit area`);
    assert.match(body, /position:\s*absolute/, `${selector} must be positioned`);
    assert.match(body, /left:\s*0/, `${selector} must cover the full width from the left`);
    assert.match(body, /right:\s*0/, `${selector} must cover the full width from the right`);
    assert.match(body, /top:\s*50%/, `${selector} must be centered vertically`);
    assert.match(body, /transform:\s*translateY\(-50%\)/, `${selector} must be centered vertically`);
    const height = Number((/height:\s*([0-9.]+)px/.exec(body) || [])[1] || 0);
    assert.ok(height >= 44, `${selector} must give at least a 44px tall hit area, got ${height}px`);
  }
});

test("the Credit details disclosure keeps a 44px hit area", async () => {
  const ui = await read("ui.css");
  assert.match(ui, /\.studio-credit-more summary\s*\{[^}]*position:\s*relative;/, "summary anchors its hit area");
  const hitArea = /\.studio-credit-more summary::after\s*\{([^}]*)\}/.exec(ui);
  assert.ok(hitArea, "summary has a generated hit area");
  assert.match(hitArea[1], /content:\s*"";/);
  assert.match(hitArea[1], /position:\s*absolute;/);
  assert.match(hitArea[1], /left:\s*0;[^]*right:\s*0;/);
  assert.match(hitArea[1], /top:\s*50%;[^]*transform:\s*translateY\(-50%\);/);
  const height = Number((/height:\s*([0-9.]+)px/.exec(hitArea[1]) || [])[1] || 0);
  assert.ok(height >= 44, `summary hit area must be at least 44px high, got ${height}px`);
});

test("every page carries the links and alternates its page-list entry names", async () => {
  const routed = site.PAGES.filter((page) => page.path !== null);
  for (const page of routed) {
    const html = await read(page.file);
    assert.ok(
      html.includes(`<link rel="canonical" href="${site.SITE}${page.path}" />`),
      `${page.file} canonical must match ${page.path}`
    );
    assert.ok(
      html.includes(`<link rel="alternate" type="text/markdown" href="${page.markdown}" />`),
      `${page.file} alternate must match ${page.markdown}`
    );
    for (const other of routed) {
      if (other.path === page.path) continue;
      assert.ok(
        html.includes(`href="${other.path}"`),
        `${page.file} must link ${other.path} from the one page list`
      );
    }
  }

  // The agent files name the same pages and public routes.
  const llms = await read("llms.txt");
  for (const page of routed) {
    assert.ok(llms.includes(`(${site.SITE}${page.path})`), `llms.txt must link ${page.path}`);
  }
  for (const route of site.ROUTES.filter((entry) => entry.public)) {
    assert.ok(llms.includes(route.path), `llms.txt must name ${route.path}`);
  }
});

test("the ui.css phone block raises the interactive controls that styles.css cannot reach", async () => {
  const css = await read("ui.css");
  const marker = "@media screen and (max-width: 960px)";
  const finding = css.indexOf("/* Finding 35:");
  const start = css.lastIndexOf(marker, finding);
  assert.ok(start > -1, "ui.css must keep the phone media block");
  const open = css.indexOf("{", start);
  let depth = 0;
  let end = -1;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) { end = i; break; }
    }
  }
  assert.ok(end > open, "the ui.css phone block must close");
  const clean = css.slice(open + 1, end).replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [];
  for (const match of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const selector of match[1].split(",")) rules.push({ selector: selector.trim(), body: match[2] });
  }
  const bodyFor = (selector) => rules.filter((r) => r.selector === selector).map((r) => r.body);
  const floor = (selector, property) => {
    let value = 0;
    for (const body of bodyFor(selector)) {
      const m = new RegExp(`(?:^|[;\\s])${property}:\\s*([0-9.]+)px`).exec(body);
      if (m) value = Math.max(value, Number(m[1]));
    }
    return value;
  };
  const heightAtLeast = (selector, minimum = 44) => {
    const h = Math.max(floor(selector, "min-height"), floor(selector, "height"));
    assert.ok(h >= minimum, `${selector} in ui.css must be at least ${minimum}px high, got ${h}px`);
  };
  const widthAtLeast = (selector, minimum = 44) => {
    const w = Math.max(floor(selector, "min-width"), floor(selector, "width"));
    assert.ok(w >= minimum, `${selector} in ui.css must be at least ${minimum}px wide, got ${w}px`);
  };
  // ui.css loads after styles.css, so these are the rules that actually win.
  for (const selector of [".btn", ".ui-dialog-close", ".ui-input", ".plan-target", ".theme-toggle", ".cmp-pick", ".module-link", ".footnote a", ".cmp-table a", ".ui-combobox-option", ".stp-value"]) {
    heightAtLeast(selector);
  }
  for (const selector of [".btn", ".ui-dialog-close", ".cmp-pick", ".footnote a", ".fn-links a", ".cmp-table a"]) {
    widthAtLeast(selector);
  }
  assert.match(bodyFor(".ui-dialog-close").join(""), /width:\s*44px;[^}]*height:\s*44px/);
  assert.match(bodyFor(".btn").join(""), /padding:\s*10px 14px/);
  assert.match(bodyFor(".module-link").join(""), /padding-block:\s*14px/);
  assert.match(bodyFor(".footnote a").join(""), /padding:\s*0 6px/);
});

test("mobile speed: component CSS stays off the render-blocking path", async () => {
  const html = await read("index.html");
  const app = await read("app.js");
  for (const file of [
    "glide-select.css", "jelly-radio.css", "analytics-chart.css", "rubber-segment.css",
    "squish-switch.css", "swipe-row.css", "animated-counter.css", "comet-dial.css",
    "time-undo.css", "stepper.css", "inline-menu.css", "switch-mode.css",
  ]) {
    assert.match(
      html,
      new RegExp(`<link rel="stylesheet" href="${file.replace(".", "\\.")}(?:\\?v=[0-9a-f]{10})?" media="print" />`),
      `${file} must not block first paint`
    );
  }
  assert.match(html, /<link rel="stylesheet" href="styles\.css(?:\?v=[0-9a-f]{10})?" \/>/);
  assert.match(html, /<link rel="stylesheet" href="ui\.css(?:\?v=[0-9a-f]{10})?" \/>/);
  assert.ok(app.includes('link[rel="stylesheet"][media="print"]'), "app.js finds the deferred stylesheets");
  assert.match(app, /afterFirstPaint\(enableDeferredStyles\);/);
  assert.match(app, /function afterFirstPaint\(callback\)/, "deferred work waits for the real first paint");
  assert.ok(app.includes('performance.getEntriesByType("paint")'), "uses the paint timing entry");
});

test("mobile speed: only two typefaces load, and their files stay subset", async () => {
  const styles = await read("styles.css");
  const ui = await read("ui.css");
  const html = await read("index.html");
  for (const weight of [400, 500, 600]) {
    assert.match(styles, new RegExp(`font-family: "Geist";[\\s\\S]*?font-weight: ${weight};`), `Geist ${weight} stays declared`);
  }
  const declared = new Set();
  for (const source of [styles, ui]) {
    for (const match of source.matchAll(/@font-face\s*\{([\s\S]*?)\}/g)) {
      const family = /font-family:\s*"([^"]+)";/.exec(match[1]);
      const webfont = /src:\s*url\("fonts\//.test(match[1]);
      if (family && webfont) declared.add(family[1]);
    }
  }
  assert.deepEqual([...declared].sort(), ["Geist", "Newsreader"], "only Geist and Newsreader load");
  for (const file of [
    "Geist-Regular.woff2", "Geist-Medium.woff2", "Geist-SemiBold.woff2", "Newsreader-SemiBold.woff2",
  ]) {
    const buf = await readFile(new URL(`fonts/${file}`, ROOT));
    assert.equal(buf.subarray(0, 4).toString("latin1"), "wOF2", `${file} is a woff2 font`);
    assert.ok(buf.length < (file.startsWith("Newsreader") ? 22000 : 20000), `${file} must stay subset (${buf.length} bytes)`);
  }
  assert.match(ui, /--font-mono:\s*"Geist",/, "codes and times use Geist, not a third face");
  assert.ok(!styles.includes("--font-mono:"), "the shadowed legacy token layer is gone");
  assert.ok(!html.includes("woff2") || !html.includes("GeistMono"), "the page does not preload Geist Mono");
  assert.ok(!styles.includes("Geist Mono") && !ui.includes("Geist Mono"), "no Geist Mono declaration or URL remains");
});

test("the dropped Geist Mono font stays out of source and the staged build", async () => {
  // The third face was dropped in the 10-point UI pass. No page loads it and the
  // file is gone from fonts/, yet an old edge cache can still answer 200 for it.
  // This guard fails if the font file or any reference to it comes back in the
  // source, in the service worker shell, or in the deploy staging output.
  const dropped = /Geist[\s_-]*Mono/i;
  const textFile = /\.(?:html|css|js|mjs|json|webmanifest|txt|xml|yml|toml|md)$|^(?:_headers|_redirects|_routes\.json|\.assetsignore|\.gitignore)$/;
  const skipDirs = new Set([".git", "node_modules", ".pages-dist", ".freebuff", ".wrangler", "tests", "ui-check-shots"]);

  const fonts = await readdir(new URL("../fonts/", import.meta.url));
  for (const file of fonts) assert.ok(!dropped.test(file), `fonts/${file} is a dropped Geist Mono file`);
  for (const asset of site.SHELL_ASSETS) assert.ok(!dropped.test(asset), `the shell still caches ${asset}`);

  async function scan(dir, prefix = "") {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      if (item.isDirectory()) {
        if (skipDirs.has(item.name)) continue;
        await scan(join(dir, item.name), prefix ? `${prefix}/${item.name}` : item.name);
        continue;
      }
      const rel = prefix ? `${prefix}/${item.name}` : item.name;
      if (!textFile.test(item.name)) continue;
      assert.ok(!dropped.test(item.name), `${rel}: dropped Geist Mono file name`);
      const source = await readFile(join(dir, item.name), "utf8");
      assert.ok(!dropped.test(source), `${rel} still references the dropped Geist Mono font`);
    }
  }
  await scan(fileURLToPath(ROOT));

  // Stage a real upload the same way tools/deploy-pages.mjs does and check the
  // result: neither the font nor a reference to it may reach the host.
  const out = await mkdtemp(join(tmpdir(), "csnl-pages-"));
  try {
    execFileSync(
      process.execPath,
      [
        fileURLToPath(new URL("../tools/deploy-pages.mjs", import.meta.url)),
        "--assets", fileURLToPath(ROOT),
        "--out", out,
      ],
      { stdio: "pipe" }
    );
    const stagedFonts = await readdir(join(out, "fonts"));
    for (const file of stagedFonts) assert.ok(!dropped.test(file), `staged fonts/${file} is a dropped Geist Mono file`);
    await assert.doesNotMatch(await readFile(join(out, "styles.css"), "utf8"), dropped);
    await assert.doesNotMatch(await readFile(join(out, "ui.css"), "utf8"), dropped);
    await assert.doesNotMatch(await readFile(join(out, "site.js"), "utf8"), dropped);
    await assert.doesNotMatch(await readFile(join(out, "index.html"), "utf8"), dropped);
    for (const page of ["about.html", "contact.html", "privacy.html", "404.html"]) {
      await assert.doesNotMatch(await readFile(join(out, page), "utf8"), dropped, `${page} preloads a dropped font`);
    }
    await assert.doesNotMatch(await readFile(join(out, "sw.js"), "utf8"), dropped);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("the UI review screenshots stay out of the deploy upload", async () => {
  // The before/after screenshots in ui-check-shots/ are review evidence in the
  // repository. Because the assets directory is the repository root, a missing
  // .assetsignore rule publishes all 60 PNGs at /ui-check-shots/.
  const ignore = await read(".assetsignore");
  const rules = ignore
    .split("\n")
    .map((line) => line.replace(/#.*$/, "").trim())
    .filter(Boolean);
  assert.ok(rules.includes("ui-check-shots/"), "ui-check-shots/ must be listed in .assetsignore");

  const out = await mkdtemp(join(tmpdir(), "csnl-pages-"));
  try {
    execFileSync(
      process.execPath,
      [
        fileURLToPath(new URL("../tools/deploy-pages.mjs", import.meta.url)),
        "--assets", fileURLToPath(ROOT),
        "--out", out,
      ],
      { stdio: "pipe" }
    );
    const entries = await readdir(out, { recursive: true });
    const first = (entry) => String(entry).split(/[\\/]/)[0];
    assert.ok(!entries.some((entry) => first(entry) === "ui-check-shots"), "the staged upload must not contain ui-check-shots/");
    for (const file of [
      "index.html", "about.html", "contact.html", "privacy.html", "404.html",
      "llms.txt", "sitemap.xml", "pages.css", "og-image.png", "styles.css", "ui.css",
    ]) {
      assert.ok(entries.includes(file), `${file} must still be staged`);
    }
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("mobile speed: component scripts load after the first frame", async () => {
  const html = await read("index.html");
  const app = await read("app.js");
  for (const file of [
    "glide-select.js", "jelly-radio.js", "rubber-segment.js", "squish-switch.js",
    "swipe-row.js", "animated-counter.js", "comet-dial.js", "analytics-chart.js",
    "time-undo.js", "stepper.js", "inline-menu.js", "switch-mode.js", "motion.js",
  ]) {
    assert.ok(
      new RegExp(`<script type="text/plain" src="${file.replace(".", "\\.")}(?:\\?v=[0-9a-f]{10})?" data-defer-component></script>`).test(html),
      `${file} must stay inert until app.js injects it`
    );
  }
  for (const file of ["ui.js", "csnl-core.js", "best-plan.js"]) {
    assert.ok(
      new RegExp(`<script src="${file.replace(".", "\\.")}(?:\\?v=[0-9a-f]{10})?" defer></script>`).test(html),
      `${file} stays a normal deferred script`
    );
  }
  assert.match(app, /querySelectorAll\("script\[data-defer-component\]\[src\]"\)/);
  assert.match(app, /document\.body\.appendChild\(script\)/);
  assert.match(app, /afterFirstPaint\(\(\) => \{\s*loadDeferredComponents\(\)\.then/);
  assert.ok(app.includes("function attachStepper()"), "stepper attach can run after the scripts arrive");
  assert.ok(app.includes("function mountTimeUndo()"), "undo mount can run after the scripts arrive");
  assert.ok(app.includes("if (timeUndoMounted || !window.TimeUndo) return;"), "undo mount waits for its script");
});

test("mobile speed: the loader paints before the catalogue request", async () => {
  const app = await read("app.js");
  const init = app.slice(app.indexOf("(async function init()"), app.indexOf("// Keep timings current from here on"));
  const paintAt = init.indexOf("await waitForFirstPaint();");
  const fetchAt = init.indexOf("await fetchCatalogueData();");
  assert.ok(paintAt > 0 && fetchAt > paintAt, "the loader frame waits before the catalogue fetch");
  assert.ok(
    init.includes('refreshUI();\n    await waitForFirstPaint();\n    finishBoot();\n    setLoadingStatus("Loading live timings from UCD.");\n    fetchAllTimings(false).catch'),
    "the catalogue paints before the timetable batches stream in"
  );
});

test("mobile speed: analytics loads after the loader clears", async () => {
  const html = await read("index.html");
  const app = await read("app.js");
  assert.ok(!html.includes("<script type='module' src='https://static.cloudflareinsights.com/beacon.min.js'"), "beacon is not an active head script");
  assert.match(html, /<script type="text\/plain" data-defer-analytics src="https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js" data-cf-beacon='/, "beacon markup keeps its token");
  assert.match(app, /function loadDeferredAnalytics\(\)/);
  assert.ok(app.includes('script.src = tag.getAttribute("src");'), "app.js loads the deferred beacon");
  const finish = app.slice(app.indexOf("function finishBoot()"), app.indexOf("function failBoot("));
  assert.ok(finish.includes("loadDeferredAnalytics();"), "beacon starts only after the loader clears");
});

// ---------------------------------------------------------------------------
// Audit pass: copy, target size, no-JS state and mobile header stability
// ---------------------------------------------------------------------------

test("UI quality pass: empty combobox is an option, icons share stroke 2 and long names wrap", async () => {
  const app = await read("app.js");
  assert.ok(
    app.includes('class="ui-combobox-empty" role="option" aria-disabled="true" aria-selected="false"'),
    "an empty listbox message must still be a valid option child"
  );
  const uiJs = await read("ui.js");
  assert.ok(uiJs.includes('empty.setAttribute("role", "option")'), "ui.js empty search suggestion is an option");
  assert.ok(uiJs.includes('empty.setAttribute("aria-disabled", "true")'), "ui.js empty suggestion is disabled");
  assert.ok(!app.includes('stroke-width="2.5"'), "app icons all use stroke 2");
  const glide = await read("glide-select.js");
  assert.ok(!glide.includes("stroke-width', '2.5'"), "glide icons use stroke 2");
  const ui = await read("ui.css");
  assert.match(ui, /--icon-size:\s*16px;/, "the action icon size token is 16px");
  assert.match(ui, /\.print-btn-glyph svg\s*\{[^}]*width:\s*var\(--icon-size\);[^}]*height:\s*var\(--icon-size\);/, "print glyph matches the 16px action icon size");
  assert.match(ui, /\.course-card h3\s*\{[^}]*overflow-wrap:\s*anywhere;/, "module titles wrap long words");
  assert.match(ui, /\.theme-label\s*\{[^}]*overflow-wrap:\s*anywhere;/, "theme labels wrap long words on narrow screens");
});

test("audit3: the h1 reads as one sentence with a space before the second line", async () => {
  const html = await read("index.html");
  const h1 = html.match(/<h1 id="masthead-title"[^>]*>([\s\S]*?)<\/h1>/)[1].replace(/<[^>]+>/g, "");
  assert.equal(h1.replace(/\s+/g, " ").trim(), "Make this week yours.");
});

test("audit3: the module panel explains the no-JavaScript state", async () => {
  const html = await read("index.html");
  const modStart = html.indexOf('<section id="modules" class="col-modules">');
  const panel = html.slice(modStart, html.indexOf("<!-- Module comparison table -->", modStart));
  assert.match(panel, /<noscript>\s*<p class="noscript-note">[^<]*JavaScript[^<]*<\/p>\s*<\/noscript>/);
  assert.match(await read("styles.css"), /\n\.noscript-note\s*\{[^}]*border:\s*1px dashed/);
});

test("audit3: desktop source link is at least 24px tall and the phone header reserves status height", async () => {
  const css = await read("styles.css");
  const base = css.slice(css.indexOf("\n.csnl-source {"), css.indexOf("\n.csnl-source svg {"));
  assert.match(base, /min-height:\s*24px;/);
  const marker = "@media (max-width: 640px)";
  const start = css.lastIndexOf(marker);
  const block = css.slice(start);
  const pill = block.slice(block.indexOf(".status-pill {"), block.indexOf(".status-pill {") + 500);
  assert.match(pill, /min-height:\s*52px;/);
});

test("audit4: de-slop rules keep one type system, no eyebrows, capped cards and a clear primary action", async () => {
  const html = await read("index.html");
  const ui = await read("ui.css");
  const pages = await read("pages.css");
  const docs = await Promise.all(["about.html", "contact.html", "privacy.html", "404.html"].map((f) => read(f)));
  // Rule 2: no eyebrow text above headings, no repeated programme subtitle.
  assert.ok(!html.includes("masthead-kicker"), "home has no masthead kicker");
  assert.ok(!html.includes("best-plan-programme"), "best plan has no repeated programme subline");
  assert.ok(!html.includes("CSNL &middot; Computer Science (Negotiated Learning)"), "no redundant programme subline on home");
  for (const page of docs) assert.ok(!page.includes("doc-eyebrow"), "docs pages have no eyebrow above the h1");
  assert.ok(!pages.includes("doc-eyebrow") && !ui.includes("doc-eyebrow"), "no dead eyebrow CSS");
  // Rule 3: the decorative masthead rule is gone.
  assert.ok(!html.includes("masthead-rule"), "no decorative masthead rule");
  // Layout rules: capped cards, 4px title/lede pair, masonry guide, content-hugging button.
  assert.match(ui, /\.topbar-inner\s*\{[^}]*max-width:\s*1200px;/);
  assert.match(ui, /\.masthead\s*\{[^}]*max-width:\s*1200px;/);
  assert.match(ui, /\.masthead-lede\s*\{[^}]*margin:\s*var\(--space-1\) 0 0;/);
  assert.match(ui, /\.doc-card h1\s*\{[^}]*margin:\s*0 0 var\(--space-1\);/);
  assert.match(ui, /\.guide-grid\s*\{[^}]*columns:\s*3;/);
  assert.match(ui, /\.best-plan-actions \.btn\s*\{[^}]*width:\s*auto;[^}]*min-width:\s*220px;/);
  // Rule 5: the small add action is no longer a primary button, and its label is exact.
  assert.match(html, /<button id="add-timetable-btn" class="btn btn-secondary"[^>]*>Add timetable<\/button>/);
});

test("audit5: 10-point UI check holds: no coloured left borders, plain copy, exception badges, row links and one skeleton", async () => {
  const html = await read("index.html");
  const app = await read("app.js");
  const ui = await read("ui.css");
  const css = await read("styles.css");
  const pages = await read("pages.css");
  const about = await read("about.html");
  const contact = await read("contact.html");
  const privacy = await read("privacy.html");
  const notFound = await read("404.html");

  // 1. No coloured left borders (1px neutral grid dividers in tables stay).
  for (const [name, text] of [["ui.css", ui], ["styles.css", css], ["pages.css", pages]]) {
    assert.doesNotMatch(text, /border-left\s*:\s*[23]px/, `${name} has a thick left border`);
    assert.doesNotMatch(text, /border-left-(?:width|color)/, `${name} has a left-border accent override`);
  }
  assert.match(ui, /\.card-note\s*\{[^}]*border:\s*1px solid var\(--border\)/);
  assert.match(ui, /\.timetable-event\s*\{[^}]*--ev-lt-line:\s*hsl\(var\(--ev-hue\) 28% 82%\);[^}]*border:\s*1px solid var\(--ev-lt-line\)/);
  assert.match(ui, /\.doc-card \.doc-note\s*\{[^}]*border:\s*1px solid var\(--border\)/);

  // 2 and 4. Extra text and plain copy.
  assert.ok(!html.includes("snapshot-kicker"), "no snapshot kicker");
  assert.ok(!ui.includes("snapshot-kicker"), "no dead snapshot kicker CSS");
  assert.ok(!contact.includes("genuinely useful"));
  assert.ok(!contact.includes("which\n          keeps the discussion next to the code"));
  assert.ok(!contact.includes("guaranteed response time; messages are"));
  assert.ok(!privacy.includes("so nothing about it is a surprise"));
  assert.ok(!notFound.includes("and they are all linked below"));
  assert.ok(!html.includes("fills the credits you still need"));
  assert.match(html, /Tick modules below and press Find my best plan\. It fills the rest from your ticked and passed modules/);
  assert.match(contact, /Suggestions<\/strong> tab in the side panel/);
  assert.match(about, /from 5 to 120 credits/);

  // 3. One dialog at most, never nested.
  assert.equal((html.match(/<dialog\b/g) || []).length, 1, "one dialog on the home page");
  assert.ok(!/<dialog\b[^>]*>[\s\S]*?<dialog\b/.test(html), "the dialog is not nested");
  for (const doc of [about, contact, privacy, notFound]) assert.ok(!doc.includes("<dialog"));

  // 6. Badges only for exceptions; normal module facts are plain text.
  assert.match(app, /meta\.push\(c\.kind === "core" \? "Core" : "Optional"\)/);
  assert.match(app, /meta\.push\(semester === "1, 2" \? "Both semesters" : "Semester " \+ semester\)/);
  assert.match(app, /meta\.push\(\{ text: CSNLCore\.levelLabel\(c\.code\), title:/);
  assert.match(app, /if \(c\.credits\) meta\.push/);
  assert.ok(!app.includes("badges.push({ text: c.kind"));
  assert.ok(!app.includes("badges.push(semester ==="));
  assert.ok(!app.includes("badges.push({ text: CSNLCore.levelLabel"));
  assert.ok(!app.includes("badges.push(`${c.credits} cr`)"));
  assert.match(app, /<div class="card-meta">/);
  assert.match(app, /<span class="card-code">\$\{esc\(c\.code\)\}<\/span>/);
  assert.match(app, /badges\.push\(\{ text: "Prerequisites", cls: "prereq", title: note \|\| c\.comments \}\);/);
  assert.match(app, /badges\.push\(\{ text: "No timetable yet", cls: "none" \}\);/);
  assert.match(app, /badges\.push\(\{ text: "Final Exam", cls: "exam" \}\);/);
  assert.match(app, /class="tt-row tt-meta"/);
  assert.ok(!app.includes('class="tt-badge ${esc(info.kind)}"'));
  assert.doesNotMatch(ui, /\.plan-badge\s*\{[^}]*background:/);
  assert.doesNotMatch(css, /\.plan-badge\s*\{[^}]*background:/);

  // 7. No layout shift: the desktop status box has a fixed width and reserved
  // height, and the best-plan situation line reserves its height before JS fills it.
  assert.match(ui, /@media \(min-width:\s*961px\)\s*\{[\s\S]*?\.topbar-actions \.status-pill\s*\{[^}]*width:\s*380px;[^}]*min-height:\s*35px;/);
  assert.match(ui, /\.best-plan-situation\s*\{[^}]*min-height:\s*20px;/);
  assert.match(ui, /@media \(max-width:\s*640px\)\s*\{[^}]*\.best-plan-situation\s*\{[^}]*min-height:\s*41px;/);

  // 8. Full-row links: 404 rows and contact fact rows are whole-row anchors.
  assert.match(notFound, /<ul class="doc-link-list">/);
  const list = notFound.slice(notFound.indexOf('<ul class="doc-link-list">'), notFound.indexOf("</ul>", notFound.indexOf('<ul class="doc-link-list">')));
  const rows = [...list.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => m[1].trim());
  assert.equal(rows.length, 5);
  for (const row of rows) assert.match(row, /^<a href="[^"]+">[\s\S]*<strong>[\s\S]*<\/strong><span>[\s\S]*<\/span><\/a>$/);
  const facts = [...contact.matchAll(/<a class="fact-link" href="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(facts.length, 4, "four contact fact rows are links");
  assert.ok(facts.includes("mailto:soni.soni.parth@gmail.com"));
  assert.ok(facts.includes("/#suggest-form"));
  assert.ok(facts.includes("https://discord.gg/6Jp2hVFYdt"));
  assert.ok(facts.includes("https://github.com/parth-soni-10/UCD-CSNL-Module_Picker/issues"));
  assert.match(pages, /\.doc-card \.doc-link-list a\s*\{[^}]*display:\s*flex;[^}]*min-height:\s*44px;/);
  assert.match(pages, /\.doc-facts li a\.fact-link\s*\{[^}]*display:\s*flex;[^}]*margin:\s*-12px -14px;/);
  assert.match(pages, /\.doc-link-list a::after,\s*\n\.doc-facts li a\.fact-link::after\s*\{[^}]*content:/);

  // 10. One skeleton style: boxes with one pulse. Loading text does not pulse.
  assert.ok(!css.includes("pulse-soft") && !ui.includes("pulse-soft"), "no second loading pulse");
  assert.equal((ui.match(/@keyframes skeleton-pulse/g) || []).length, 1);
  assert.doesNotMatch(ui, /\.note\.loading\s*\{[^}]*animation:/);
  assert.doesNotMatch(css, /\.note\.loading\s*\{/);
  assert.match(ui, /\.sk-line,\s*\n\.sk-pill\s*\{[^}]*animation:\s*skeleton-pulse/);
  const skTheme = ui.slice(ui.indexOf(".sk-theme {"), ui.indexOf(".sk-line,", ui.indexOf(".sk-theme {")));
  assert.match(skTheme, /display:\s*flex;[^}]*border-top:\s*1px solid var\(--border\);[^}]*padding:\s*var\(--space-4\) var\(--space-2\);[^}]*font-family:\s*var\(--font-display\);[^}]*font-size:\s*19px;/);
  assert.ok(!css.includes(".sk-theme"), "the skeleton is styled once, in ui.css");
});

// ---------------------------------------------------------------------------
// 25 UI-details audit: effects adopted in the site's own plain stack
// ---------------------------------------------------------------------------

test("UI details 24: an invalid form error shakes briefly, by transform only, and not with reduced motion", async () => {
  const ui = await read("ui.css");
  const app = await read("app.js");
  const frames = ui.match(/@keyframes error-shake\s*\{([\s\S]*?)\n\}/);
  assert.ok(frames, "the error-shake keyframes exist");
  assert.ok(!/translateY|scale|width|height|margin|padding/.test(frames[1]), "the shake moves sideways only, so it cannot shift layout");
  assert.match(ui, /@media \(prefers-reduced-motion: no-preference\)\s*\{\s*\.add-code-error\.shake\s*\{[^}]*animation:\s*error-shake 180ms/);
  assert.ok(!/@media \(prefers-reduced-motion: reduce\)[\s\S]{0,200}error-shake/.test(ui), "reduced motion leaves the animation rule out");
  assert.ok(app.includes("function shakeError(el)"), "app.js restarts the shake on each shown error");
  assert.ok(app.includes("void el.offsetWidth; // reflow so the animation can run again"));
  assert.ok(app.includes('if (msg) shakeError(els.addCodeError);'));
  assert.equal((app.match(/shakeError\(els\.suggestError\)/g) || []).length, 3, "every shown suggestion error shakes");
});

test("UI details 8, 15, 17, 18: disabled style, visible row menu, icon titles and the loading skeleton hold", async () => {
  const ui = await read("ui.css");
  const css = await read("styles.css");
  const app = await read("app.js");
  assert.match(ui, /\.btn:disabled,\s*\n\.btn\[disabled\]\s*\{[^}]*opacity:\s*0\.55;[^}]*cursor:\s*not-allowed;/);
  assert.match(ui, /\.summary-item \.im-trigger\.s-menu\s*\{[^}]*--muted:\s*var\(--text-2\);[^}]*--ink:\s*var\(--text\);[^}]*--bg-deep:\s*var\(--surface-2\);[^}]*color:\s*var\(--text-2\);/);
  assert.ok(app.includes('menuBtn.setAttribute("title", `Actions for ${moduleTitle(code)}`);'), "the row menu icon button has a title");
  assert.ok(app.includes('title="Remove ${esc(code)} from passed modules"'), "the passed-module remove icon button has a title");
  assert.ok(app.includes('title="${esc(themeObj.name)}"'), "a truncated stream name keeps its full name as a title");
  assert.ok(app.includes("let catalogueLoaded = false;"), "the catalogue has a loaded flag");
  assert.ok(app.includes("catalogueLoaded = true;"), "applyCatalogue marks the catalogue loaded");
  const render = app.slice(app.indexOf("function render() {"), app.indexOf("function render() {") + 1200);
  assert.ok(render.includes("if (!catalogueLoaded) return;"), "render leaves the skeleton in place before the catalogue loads");
  assert.ok(render.indexOf("if (!catalogueLoaded) return;") < render.indexOf('list.innerHTML = "";'), "the guard runs before the skeleton is cleared");
  const sk = ui.slice(ui.indexOf(".sk-theme {"), ui.indexOf(".sk-line {"));
  assert.match(sk, /display:\s*flex;/);
  assert.match(sk, /padding:\s*var\(--space-4\) var\(--space-2\);/);
  assert.match(ui, /@media \(max-width: 720px\)\s*\{\s*\.sk-line\s*\{[^}]*white-space:\s*normal;[^}]*line-height:\s*1\.3;/);
});

test("UI details 21 and 22: tab slide and staggered entrance stay within 120-250 ms and stop for reduced motion", async () => {
  const ui = await read("ui.css");
  const css = await read("styles.css");
  const pill = ui.slice(ui.indexOf(".ui-tabs.has-pill .ui-tabs-pill {"), ui.indexOf(".ui-tabs.has-pill .ui-tabs-pill {") + 220);
  assert.match(pill, /transition:\s*transform 200ms/);
  assert.match(pill, /width 200ms/);
  assert.match(ui, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.ui-tabs\.has-pill \.ui-tabs-pill,[\s\S]*?transition:\s*none;/);
  assert.match(ui, /@media \(prefers-reduced-motion: no-preference\)\s*\{[\s\S]*?\.course-card\s*\{[^}]*animation:\s*card-drop-in 240ms[^}]*animation-delay:\s*calc\(var\(--i, 0\) \* 22ms\);/);
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\)\s*\{[\s\S]*?\.course-card\s*\{[^}]*animation:\s*card-drop-in 240ms[^}]*animation-delay:\s*calc\(var\(--i, 0\) \* 28ms\);/);
  assert.match(css, /animation:\s*panel-float-in 240ms/);
});

// ---------------------------------------------------------------------------
// F5: composited-only animations on the two flagged elements
// ---------------------------------------------------------------------------

test("F5: boot screen and hidden native select do not animate non-composited properties", async () => {
  const css = await read("styles.css");
  const glide = await read("glide-select.css");
  const app = await read("app.js");

  const boot = css.match(/\.boot-screen\s*\{([\s\S]*?)\n\}/);
  assert.ok(boot, "the boot screen rule exists");
  const bootTransition = boot[1].match(/transition:\s*([^;]+);/);
  assert.ok(bootTransition, "the boot screen has a transition");
  assert.equal(bootTransition[1].replace(/\s+/g, " ").trim(), "opacity 0.35s ease",
    "boot screen fades opacity only; visibility is not transitioned");

  const done = css.match(/\.boot-screen\.done\s*\{([\s\S]*?)\n\}/);
  assert.ok(done, "the boot screen done rule exists");
  assert.match(done[1], /opacity:\s*0;/);
  assert.match(done[1], /pointer-events:\s*none;/);
  assert.ok(!/visibility/.test(done[1]), "the loader stays visible for the fade until .gone is added");
  assert.match(css, /\.boot-screen\.done\.gone\s*\{[^}]*visibility:\s*hidden;/,
    "the faded loader becomes hidden without a visibility transition");

  const finish = app.slice(app.indexOf("function finishBoot()"), app.indexOf("function failBoot("));
  assert.ok(finish.includes('els.bootScreen.classList.add("done");'));
  assert.ok(finish.includes('els.bootScreen.classList.add("gone");'),
    "finishBoot hides the loader once the opacity fade ends");
  assert.match(finish, /e\.target !== els\.bootScreen \|\| e\.propertyName !== "opacity"/,
    "only the boot screen's own opacity transition triggers the hidden state");
  assert.match(finish, /setTimeout\(/, "a timer fallback still hides the loader");

  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /transition-duration:\s*0\.01ms !important;/, "reduced motion keeps the near-instant transition");

  const native = glide.match(/\.glide-select-native\s*\{([\s\S]*?)\n\}/);
  assert.ok(native, "the hidden native select rule exists");
  const nativeTransitions = [...native[1].matchAll(/transition:\s*([^;]+);/g)]
    .map((m) => m[1].replace(/\s+/g, " ").trim());
  assert.deepEqual(nativeTransitions, ["none !important"],
    "the hidden native select disables .input's border-colour transition");
});

// ---------------------------------------------------------------------------
// Selection row controls stay clickable (SwipeRow pointer capture)
// ---------------------------------------------------------------------------

test("SwipeRow leaves presses on row controls alone so their click still fires", async () => {
  const swipe = await read("swipe-row.js");
  const down = swipe.slice(swipe.indexOf("function onDown(s, ev) {"), swipe.indexOf("function onMove(s, ev) {"));
  assert.match(swipe, /var INTERACTIVE = 'button, a\[href\], input, select, textarea, label, \[role="button"\]';/);
  assert.ok(down.includes("ev.target.closest(INTERACTIVE)"), "onDown checks the target for an interactive control");
  assert.ok(down.indexOf("closest(INTERACTIVE)") < down.indexOf("setPointerCapture"), "the check runs before the row captures the pointer");
  const guard = down.slice(down.indexOf("closest(INTERACTIVE)"));
  assert.match(guard, /^[^;]*\)\s*return;/, "a press on a control returns before capture");
});

test("Studio timetable events let the class-details tooltip escape the card", async () => {
  const ui = await read("ui.css");
  const app = await read("app.js");
  const studioRules = [...ui.matchAll(/^\.timetable-event\s*\{([^}]*)\}/gm)];
  assert.ok(studioRules.length >= 2, "ui.css keeps the base and Studio timetable-event rules");
  const studio = studioRules[studioRules.length - 1][1];
  assert.match(studio, /overflow:\s*visible;/, "the Studio event card must not clip its child tooltip");
  assert.doesNotMatch(studio, /overflow:\s*hidden;/, "the Studio event card must not hide overflowing children");
  assert.ok(app.includes('<div class="ev-tooltip"'), "events still render the class-details tooltip");
  const placeTip = app.slice(app.indexOf("const placeTip = () => {"), app.indexOf("const showTip = () => {"));
  assert.match(placeTip, /wrapEl\.clientWidth/, "placeTip keeps the tooltip inside the wrap width");
  assert.match(placeTip, /tip\.offsetHeight/, "placeTip measures the real tooltip height");
  assert.match(placeTip, /Math\.min\(Math\.max\(y, minTop\), maxTop\)/, "placeTip clamps the tooltip inside the wrap vertically");
  assert.match(placeTip, /querySelector\("\.studio-mobile-cta"\)/, "placeTip checks the sticky phone button");
  assert.match(placeTip, /Math\.min\(bottom, viewBottom\)/, "placeTip stops above the sticky phone button");
});

// ---------------------------------------------------------------------------
// Console silence: PSI Best Practices fails when browser errors are logged.
// ---------------------------------------------------------------------------

test("home runtime stays console-silent and third-party analytics stays deferred", async () => {
  const html = await read("index.html");
  const app = await read("app.js");
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  const executableInline = scripts.filter(([, attrs, body]) =>
    !/\bsrc\s*=/.test(attrs) &&
    !/type="(?:application\/ld\+json|text\/plain)"/.test(attrs) &&
    body.trim()
  );
  assert.equal(executableInline.length, 0, "no executable inline script can log a CSP or syntax error");

  const analytics = scripts.find(([, attrs]) => /data-defer-analytics/.test(attrs));
  assert.ok(analytics, "the Cloudflare Web Analytics tag stays in the page");
  assert.match(analytics[1], /type="text\/plain"/, "analytics does not execute during first paint");
  assert.match(analytics[1], /static\.cloudflareinsights\.com\/beacon\.min\.js/, "analytics keeps its existing beacon URL");
  assert.ok(app.includes("function loadDeferredAnalytics()"), "app.js loads analytics once the loader clears");
  assert.ok(app.includes('script.type = "module";'), "the beacon is injected as a module, not an inline script");

  const files = [
    "app.js", "ui.js", "site.js", "csnl-core.js", "best-plan.js", "sw.js", "motion.js",
    "glide-select.js", "jelly-radio.js", "rubber-segment.js", "squish-switch.js", "swipe-row.js",
    "animated-counter.js", "comet-dial.js", "analytics-chart.js", "time-undo.js", "stepper.js",
    "inline-menu.js", "switch-mode.js",
  ];
  // Only these caught-handler logs may exist; normal loads and feature paths stay silent.
  const allowed = new Map([
    ['app.js|console.error("Suggestion submit failed:", err)', 1],
    ["time-undo.js|console.error('TimeUndo onCommit failed', err)", 1],
    ["time-undo.js|console.error('TimeUndo onCancel failed', err)", 1],
    ["time-undo.js|console.error('TimeUndo onStart failed', err)", 2],
    ["stepper.js|console.error('Stepper onChange failed', err)", 1],
  ]);
  const found = new Map();
  for (const file of files) {
    const source = await read(file);
    for (const match of source.matchAll(/console\.(?:log|info|warn|error|debug|trace)\s*\([^\n;]*\)/g)) {
      const key = `${file}|${match[0].replace(/\s+/g, " ")}`;
      found.set(key, (found.get(key) || 0) + 1);
    }
  }
  assert.deepEqual(Object.fromEntries([...found].sort()), Object.fromEntries([...allowed].sort()),
    "no new console output calls in runtime scripts");
});
