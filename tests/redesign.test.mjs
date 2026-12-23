/**
 * Redesign guard tests: the timetable sheet design system.
 *
 *   node --test tests/redesign.test.mjs
 *
 * Checks the semantic tokens, the shadcn-style primitives, the real markup that
 * uses them and the art-direction rules (no glass, no gradients, no 3D). These
 * are guards against drift, not visual tests.
 */
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { test } from "node:test";

import site from "../site.js";

const ROOT = new URL("../", import.meta.url);
const read = (name) => readFile(new URL(name, ROOT), "utf8");

test("ui.css defines the semantic tokens in light, explicit dark and OS dark", async () => {
  const css = await read("ui.css");
  const roles = [
    "--background",
    "--foreground",
    "--card",
    "--muted",
    "--muted-foreground",
    "--border",
    "--accent",
    "--ring",
  ];
  for (const role of roles) {
    const count = css.split(role + ":").length - 1;
    assert.ok(count >= 3, `${role} must be defined for light, explicit dark and OS dark (found ${count})`);
  }
  assert.match(css, /--radius:\s*0\.625rem/);
  assert.match(css, /\[data-theme="dark"\]\s*\{[\s\S]*--background:\s*#141613/);
  assert.match(css, /@media \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme\]\)\s*\{/);
  assert.match(css, /--radius:\s*0\.625rem/);
});

test("ui.css carries every requested component primitive", async () => {
  const css = await read("ui.css");
  for (const selector of [
    ".ui-card",
    ".ui-input",
    ".ui-label",
    ".ui-select",
    ".ui-combobox-list",
    ".ui-badge",
    ".ui-table",
    ".ui-tabs",
    ".ui-dialog",
    ".ui-toast",
    ".ui-skeleton",
  ]) {
    assert.ok(css.includes(selector), `ui.css must style ${selector}`);
  }
});

test("the art direction stays flat and calm: no glass, gradients or 3D", async () => {
  const css = await read("ui.css");
  assert.doesNotMatch(css, /backdrop-filter\s*:\s*blur/);
  assert.doesNotMatch(css, /linear-gradient|radial-gradient|conic-gradient/);
  assert.doesNotMatch(css, /perspective\s*:|rotateX\(|rotateY\(|translateZ\(/);
  assert.doesNotMatch(css, /#(?:[0-9a-f]{2})?(?:[0-9a-f]{2})?(?:ff00ff|8b5cf6|a855f7|7c3aed)/i);
  assert.match(css, /prefers-reduced-motion/);
});

test("the homepage uses the new real markup and one h1", async () => {
  const html = await read("index.html");
  assert.match(html, /<link rel="stylesheet" href="ui\.css" \/>/);
  assert.ok(html.includes('id="masthead-title"'), "masthead h1 exists");
  assert.equal((html.match(/<h1\b/g) || []).length, 1, "exactly one h1");
  assert.ok(html.includes('class="brand-name"'), "brand is not the h1");
  assert.match(html, /fonts\/Newsreader-SemiBold\.woff2/);

  // Real tabs: four triggers, each pointing at an existing tabpanel.
  const tabs = [...html.matchAll(/role="tab"[^>]*aria-controls="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(tabs.length, 4, "four sidebar tabs");
  for (const id of tabs) {
    assert.ok(html.includes(`id="${id}"`), `${id} panel exists`);
    assert.ok(html.includes(`role="tabpanel"`) && new RegExp(`id="${id}"[^>]*role="tabpanel"`).test(html), `${id} is a tabpanel`);
  }
  assert.ok(html.includes('role="tablist"'));

  // Combobox: the search input controls a real listbox.
  assert.match(html, /id="search"[\s\S]*?aria-controls="search-suggest"/);
  assert.match(html, /<ul id="search-suggest" class="ui-combobox-list" role="listbox"/);

  // Dialog: a named dialog, with the shortcuts button that opens it.
  assert.match(html, /<dialog id="shortcuts-dialog" class="ui-dialog" aria-labelledby="shortcuts-title">/);
  assert.ok(html.includes('id="shortcuts-title"'));
  assert.ok(html.includes('id="shortcuts-btn"'));

  // The primitives are actually used by the markup.
  for (const cls of ["ui-card", "ui-input", "ui-tabs", "ui-toast", "ui-skeleton", "ui-dialog", "ui-combobox"]) {
    assert.ok(html.includes(cls), `index.html uses ${cls}`);
  }
  assert.ok(!/\sstyle="/.test(html), "no inline style attributes");
});

test("ui.js loads before app.js and keeps its progressive hooks", async () => {
  const html = await read("index.html");
  const ui = html.indexOf('src="ui.js"');
  const app = html.indexOf('src="app.js?v=');
  assert.ok(ui > 0 && app > ui, "ui.js runs before app.js");
  assert.match(html, /app\.js\?v=39/);

  const js = await read("ui.js");
  assert.match(js, /prefers-reduced-motion/);
  assert.match(js, /role="tab"/);
  assert.match(js, /aria-expanded/);
  assert.match(js, /showModal/);
  assert.match(js, /modules\.json/);
  assert.doesNotMatch(js, /innerHTML\s*=\s*[`"'][^`"']*<[a-z]/i, "no HTML string injection");
});

test("the hero and best-plan card use the full desktop width", async () => {
  const html = await read("index.html");
  const css = await read("ui.css");
  const app = await read("app.js");

  const masthead = html.slice(html.indexOf('<section class="masthead"'), html.indexOf('<!-- Discord community banner -->'));
  assert.ok(masthead.includes('class="masthead-copy"'), "hero copy is its own column");
  assert.ok(masthead.includes('class="masthead-snapshot"'), "hero has a right-side snapshot");
  for (const id of ["snapshot-total", "snapshot-live", "snapshot-none", "snapshot-semester", "snapshot-updated"]) {
    assert.ok(masthead.includes(`id="${id}"`), `hero snapshot has ${id}`);
  }
  for (const id of ["snapshot-total", "snapshot-live", "snapshot-none", "snapshot-semester", "snapshot-updated"]) {
    assert.ok(app.includes(`getElementById("${id}")`), `app.js fills ${id}`);
  }
  assert.match(app, /snapshotTotal\.textContent = String\(total\)/);
  assert.match(app, /snapshotLive\.textContent = String\(liveCount\)/);
  assert.match(app, /snapshotNone\.textContent = String\(noTtCount\)/);
  // The static values are dashes, never invented counts.
  assert.doesNotMatch(masthead, /id="snapshot-(?:total|live|none)">\s*\d+/);

  const plan = html.slice(html.indexOf('id="best-plan"'), html.indexOf('id="best-plan-results"'));
  assert.ok(plan.includes('class="best-plan-grid"'), "plan card has a two-column grid");
  assert.ok(plan.includes('class="best-plan-intro"'), "plan copy sits in its own column");
  assert.ok(plan.includes('class="best-plan-controls"'), "plan controls sit in their own column");
  assert.ok(plan.indexOf('id="best-plan-situation"') < plan.indexOf('class="best-plan-controls"'));
  assert.ok(plan.indexOf('id="best-plan-btn"') > plan.indexOf('class="best-plan-controls"'));

  assert.match(css, /\.masthead\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*minmax\(0,\s*1\.35fr\)\s*minmax\(300px,\s*0\.75fr\)/);
  assert.match(css, /\.best-plan-grid\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*minmax\(0,\s*1\.25fr\)\s*minmax\(300px,\s*0\.75fr\)/);
  assert.match(css, /\.best-plan-actions \.btn\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*none;/);
  // Narrow screens go back to one clean column.
  assert.match(css, /\.masthead\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /\.best-plan-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
});

test("the header status wraps in full and never clips behind the dot", async () => {
  const css = await read("ui.css");
  const base = await read("styles.css");
  assert.match(css, /\.status-pill\s*\{[^}]*align-items:\s*flex-start;[^}]*overflow:\s*visible;/);
  assert.match(base, /\n\.status-pill \.dot\s*\{[^}]*flex-shrink:\s*0;/);
  assert.match(css, /\.status-text\s*\{[^}]*overflow:\s*visible;/);
  assert.match(css, /\.status-text-track\s*\{[^}]*display:\s*block;[^}]*white-space:\s*normal;/);
  assert.match(css, /\.status-text-copy\s*\{[^}]*padding-right:\s*0;/);
  assert.match(css, /\.status-text\.scroll \.status-text-track\s*\{[^}]*animation:\s*none;/);
});

test("the loading screen is one centered column", async () => {
  const html = await read("index.html");
  const from = html.indexOf('<div id="boot-screen"');
  const to = html.indexOf('<header class="topbar">', from);
  assert.ok(from > 0 && to > from, "the boot screen markup exists");
  const boot = html.slice(from, to);

  // One column, top to bottom, with the real count outside the bar so it
  // sits on the same center axis in normal flow.
  assert.match(
    boot,
    /<div class="boot-meter">\s*<div class="boot-track">\s*<div id="boot-fill" class="boot-fill"><\/div>\s*<\/div>\s*<div id="boot-percent" class="boot-percent" aria-hidden="true">Loading<\/div>\s*<\/div>/
  );
  assert.match(boot, /<span id="boot-count-text">Module list: loading… Timings: waiting<\/span>/);
  const order = [
    'class="boot-mark"',
    'class="boot-title"',
    'id="boot-sub"',
    'class="boot-meter"',
    'class="boot-count mono"',
    'id="boot-retry"',
  ];
  let last = -1;
  for (const part of order) {
    const at = boot.indexOf(part);
    assert.ok(at > last, `${part} comes next in the boot column`);
    last = at;
  }

  const css = await read("ui.css");
  assert.match(css, /\.boot-card\s*\{[^}]*width:\s*100%;[^}]*align-items:\s*center;[^}]*text-align:\s*center;/);
  assert.match(css, /\.boot-sub\s*\{[^}]*max-width:\s*300px;[^}]*margin-inline:\s*auto;[^}]*text-align:\s*center;/);
  assert.match(css, /\.boot-meter\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*align-items:\s*center;/);
  assert.match(css, /\.boot-track\s*\{[^}]*width:\s*100%;/);
  assert.match(css, /\.boot-percent\s*\{[^}]*position:\s*static;[^}]*transform:\s*none;[^}]*text-align:\s*center;/);
  assert.match(css, /\.boot-count\s*\{[^}]*text-align:\s*center;/);
});

test("every page loads the new sheet and the shell caches the new files", async () => {
  for (const file of ["index.html", "about.html", "contact.html", "privacy.html", "404.html"]) {
    const html = await read(file);
    assert.ok(html.includes("ui.css"), `${file} loads ui.css`);
    assert.ok(html.includes("ui.js"), `${file} loads ui.js`);
    assert.ok(html.includes("#f3f0e8"), `${file} light theme-color`);
    assert.ok(html.includes("#141613"), `${file} dark theme-color`);
    assert.ok(html.includes("Newsreader-SemiBold.woff2"), `${file} preloads or names the display font`);
  }
  for (const asset of ["/ui.css", "/ui.js", "/fonts/Newsreader-SemiBold.woff2"]) {
    assert.ok(site.SHELL_ASSETS.includes(asset), `shell caches ${asset}`);
    const info = await stat(new URL("." + asset, ROOT));
    assert.ok(info.isFile(), `${asset} exists`);
  }
  const fontCss = await read("ui.css");
  for (const match of fontCss.matchAll(/url\("([^"]+\.woff2)"\)/g)) {
    const path = "/" + match[1].replace(/^\.?\/+/, "");
    assert.ok(site.SHELL_ASSETS.includes(path), `ui.css loads ${path} and the shell caches it`);
  }
});

test("dark document pages follow the OS preference through the semantic tokens", async () => {
  const css = await read("ui.css");
  const start = css.indexOf("@media (prefers-color-scheme: dark)");
  assert.ok(start > 0);
  const block = css.slice(start, css.indexOf("/* --------------------------------------------------------------- base */", start));
  for (const role of ["--background", "--card", "--foreground", "--border", "--accent", "--muted"]) {
    assert.ok(block.includes(role + ":"), `OS dark block sets ${role}`);
  }
});
