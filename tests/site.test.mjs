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
import { readFile, readdir, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";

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
    assert.match(route.path, /^\/\.netlify\/functions\/[a-z0-9-]+$/);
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
  assert.ok(site.SHELL_ASSETS.every((asset) => asset.startsWith("/")));
  assert.ok(site.SHELL_ASSETS.includes("/csnl-core.js"));
  assert.ok(!site.SHELL_ASSETS.includes("/app.js"), "app.js is added with the stamp");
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
        site.SHELL_ASSETS.includes(path),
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
    const info = await stat(new URL("." + asset, ROOT));
    assert.ok(info.isFile(), `${asset} must be a file in the deploy`);
  }
});

test("the design rules hold: flat Discord card, plain counts, static footnote dot, 12px floor", async () => {
  const cssFiles = (await readdir(ROOT)).filter((name) => name.endsWith(".css"));
  const rule = (css, selector) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
    return match ? match[1] : "";
  };
  const css = await read("styles.css");

  // S1: flat card with a 1px rule, no gradient, glow or shadow.
  const cta = rule(css, ".discord-cta");
  assert.ok(cta, ".discord-cta must have a base rule");
  assert.match(cta, /border:\s*1px solid/);
  assert.doesNotMatch(cta, /gradient|box-shadow|text-shadow/);
  assert.doesNotMatch(css, /\.discord-cta-pill::before/);

  // S2: real filters are 6px, counts and badge are plain, status is dot + text.
  assert.match(css, /\n\.ts-chip\s*\{[^}]*border-radius:\s*6px/);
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
