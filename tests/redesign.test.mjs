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
  assert.match(css, /\[data-theme="dark"\]\s*\{[\s\S]*--background:\s*#151410/);
  assert.match(css, /@media \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme\]\)\s*\{/);
  assert.match(css, /--radius:\s*0\.625rem/);
});

test("Studio: approved palette, outlines and hard shadows are tokens, not raw page values", async () => {
  const css = await read("ui.css");
  const design = await read("DESIGN.md");
  const start = css.indexOf("STUDIO REDESIGN");
  assert.ok(start > 0, "ui.css carries the Studio layer");
  const studio = css.slice(start);
  assert.match(studio, /var\(--studio-outline-width\)/);
  assert.match(studio, /var\(--studio-shadow\)/);
  assert.match(studio, /var\(--studio-shadow-sm\)/);
  assert.doesNotMatch(studio, /#[0-9a-f]{3,8}\b/i, "no raw hex colours in the Studio layer");
  for (const token of ["--studio-outline-width", "--studio-shadow", "--studio-shadow-sm", "--studio-yellow", "--studio-blue", "--studio-mint", "--studio-peach"]) {
    assert.ok(design.includes(token), `DESIGN.md documents ${token}`);
  }
});

test("Studio: home markup has the hero, stat cards, week/side cards and phone CTA", async () => {
  const html = await read("index.html");
  assert.match(html, /<h1 id="masthead-title"[^>]*>Make this week yours\.<\/h1>/);
  assert.ok(html.includes("CSNL Module Picker"));
  assert.equal((html.match(/class="studio-nav-link/g) || []).length, 4, "four topbar nav links");
  for (const id of ["hero-credit-pill-text", "hero-summary", "snapshot-total", "snapshot-live", "snapshot-clashes", "snapshot-none"]) {
    assert.ok(html.includes(`id="${id}"`), `hero has ${id}`);
  }
  for (const id of ["studio-credits-ring", "studio-credits-status", "studio-credits-line", "plan-health"]) {
    assert.ok(html.includes(`id="${id}"`), `sidebar cards have ${id}`);
  }
  for (const view of ["week", "day", "list"]) {
    assert.ok(html.includes(`data-tt-view="${view}"`), `view control has ${view}`);
  }
  for (const id of ["tt-view-selector", "timetable-list", "studio-mobile-best-plan"]) {
    assert.ok(html.includes(`id="${id}"`), `Studio timetable/phone hook ${id} exists`);
  }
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
  // The ticker mask is a functional edge fade token, not a decorative gradient.
  const decorative = css.replace(/--legacy-ticker-mask:\s*linear-gradient\([^;]+;/g, "");
  assert.doesNotMatch(decorative, /backdrop-filter\s*:\s*blur/);
  assert.doesNotMatch(decorative, /linear-gradient|radial-gradient|conic-gradient/);
  assert.doesNotMatch(css, /perspective\s*:|rotateX\(|rotateY\(|translateZ\(/);
  assert.doesNotMatch(css, /#(?:[0-9a-f]{2})?(?:[0-9a-f]{2})?(?:ff00ff|8b5cf6|a855f7|7c3aed)/i);
  assert.match(css, /prefers-reduced-motion/);
});

test("the homepage uses the new real markup and one h1", async () => {
  const html = await read("index.html");
  assert.match(html, /<link rel="stylesheet" href="ui\.css(?:\?v=[0-9a-f]{10})?" \/>/);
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
  const ui = html.search(/src="ui\.js(?:\?v=[0-9a-f]{10})?"/);
  const app = html.indexOf('src="app.js?v=');
  assert.ok(ui > 0 && app > ui, "ui.js runs before app.js");
  assert.match(html, /app\.js\?v=[0-9a-f]{10}/);

  const js = await read("ui.js");
  assert.match(js, /prefers-reduced-motion/);
  assert.match(js, /role="tab"/);
  assert.match(js, /aria-expanded/);
  assert.match(js, /showModal/);
  assert.match(js, /modules\.json/);
  assert.doesNotMatch(js, /innerHTML\s*=\s*[`"'][^`"']*<[a-z]/i, "no HTML string injection");
});

test("the hero and best-plan card are capped, and the primary action hugs its label", async () => {
  const html = await read("index.html");
  const css = await read("ui.css");
  const app = await read("app.js");

  const masthead = html.slice(html.indexOf('<section class="masthead"'), html.indexOf('<section id="no-times-notice"'));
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
  // Desktop cards stop at the 1200px page width instead of stretching.
  assert.match(css, /\.masthead\s*\{[^}]*max-width:\s*1200px;/);
  assert.match(css, /\.layout\s*\{[^}]*max-width:\s*1200px;/);
  // The primary action is sized to its label instead of filling the column.
  assert.match(css, /\.best-plan-actions \.btn\s*\{[^}]*width:\s*auto;[^}]*min-width:\s*220px;/);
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

test("waiting screen: Studio card look, states and composited-only motion stay", async () => {
  const html = await read("index.html");
  const ui = await read("ui.css");
  const css = await read("styles.css");
  const app = await read("app.js");

  // The waiting screen keeps every element and its copy.
  for (const token of [
    'id="boot-screen"', 'class="boot-card"', 'class="boot-mark"', 'class="boot-title"',
    'id="boot-sub"', 'class="boot-meter"', 'class="boot-track"', 'id="boot-fill"',
    'id="boot-percent"', 'id="boot-count-text"', 'id="boot-retry"',
  ]) {
    assert.ok(html.includes(token), `waiting screen keeps ${token}`);
  }

  const rule = (name) => {
    const match = ui.match(new RegExp("\\." + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*\\{([\\s\\S]*?)\\n\\}"));
    assert.ok(match, `.${name} rule exists`);
    return match[1];
  };

  // Studio look: paper card, ink outline, hard offset shadow, yellow mark,
  // heavy sans heading, yellow count pill and a dark-outlined track.
  const card = rule("boot-card");
  assert.match(card, /background:\s*var\(--card\);/);
  assert.match(card, /border:\s*var\(--studio-outline-width\)\s+solid\s+var\(--studio-ink\);/);
  assert.match(card, /border-radius:\s*var\(--radius-panel\);/);
  assert.match(card, /box-shadow:\s*var\(--studio-shadow\);/);

  const mark = rule("boot-mark");
  assert.match(mark, /background:\s*var\(--studio-yellow\);/);
  assert.match(mark, /color:\s*var\(--studio-yellow-ink\);/);
  assert.match(mark, /border:\s*var\(--studio-outline-width\)\s+solid\s+var\(--studio-ink\);/);
  assert.match(mark, /box-shadow:\s*var\(--studio-shadow-sm\);/);
  assert.match(mark, /animation:\s*none;/);

  const title = rule("boot-title");
  assert.match(title, /font-family:\s*var\(--font-sans\);/);
  assert.match(title, /font-weight:\s*700;/);
  assert.match(title, /color:\s*var\(--foreground\);/);

  const track = rule("boot-track");
  assert.match(track, /border:\s*var\(--studio-outline-width\)\s+solid\s+var\(--studio-ink\);/);
  assert.match(track, /background:\s*var\(--muted\);/);
  assert.match(track, /border-radius:\s*var\(--radius-pill\);/);
  assert.match(rule("boot-fill"), /background:\s*var\(--studio-yellow\);/);

  const percent = rule("boot-percent");
  assert.match(percent, /background:\s*var\(--studio-yellow\);/);
  assert.match(percent, /color:\s*var\(--studio-yellow-ink\);/);
  assert.match(percent, /border:\s*var\(--studio-outline-width\)\s+solid\s+var\(--studio-ink\);/);
  assert.match(percent, /box-shadow:\s*var\(--studio-shadow-sm\);/);

  const count = rule("boot-count");
  assert.match(count, /font-size:\s*var\(--text-xs\);/);
  assert.match(count, /color:\s*var\(--text-2\);/);
  assert.ok(ui.includes('[data-theme="dark"] .boot-card {'), "dark theme keeps the Studio top edge on the card");
  assert.ok(ui.includes(':root:not([data-theme]) .boot-card {'), "OS dark keeps the Studio top edge on the card");

  // The live states still use real progress, real timings text and the retry.
  assert.ok(app.includes('els.bootFill.style.width = `${pct}%`;'));
  assert.ok(app.includes('els.bootPercent.textContent = `${done} / ${safeTotal}`;'));
  assert.ok(app.includes('els.bootCountText.textContent = `Module list: ${safeTotal} module'));
  assert.ok(app.includes('els.bootCountText.textContent = "Timings unavailable. Retry";'));
  assert.ok(app.includes('els.bootCountText.classList.add("error");'));
  assert.ok(app.includes('els.bootRetry.classList.remove("hidden");'));
  assert.ok(app.includes('els.bootRetry.addEventListener("click", () => location.reload());'));

  // F5 stays fixed: the boot fade is opacity only, the mark has no animation,
  // and the waiting-screen style block adds no transition or keyframes.
  const boot = css.match(/\.boot-screen\s*\{([\s\S]*?)\n\}/);
  assert.ok(boot, "the boot screen rule exists");
  const transition = boot[1].match(/transition:\s*([^;]+);/);
  assert.equal(transition && transition[1].replace(/\s+/g, " ").trim(), "opacity 0.35s ease",
    "the boot screen transitions opacity only");
  const block = ui.slice(
    ui.indexOf("/* --------------------------------------------------------- boot screen */"),
    ui.indexOf("/* -------------------------------------------------------------- pages.css")
  );
  assert.ok(block.length > 0, "the Studio waiting-screen block exists");
  const cleaned = block.replace(/\/\*[\s\S]*?\*\//g, "").replace(/animation:\s*none;/g, "");
  assert.ok(!/(?:^|[\n;])\s*(?:transition|animation)\s*:/m.test(cleaned),
    "the waiting-screen style block adds no transition or animation");
  assert.ok(!/@keyframes/.test(block), "the waiting-screen style block adds no keyframes");
});

test("every page loads the new sheet and the shell caches the new files", async () => {
  for (const file of ["index.html", "about.html", "contact.html", "privacy.html", "404.html"]) {
    const html = await read(file);
    assert.ok(html.includes("ui.css"), `${file} loads ui.css`);
    assert.ok(html.includes("#f7f1e3"), `${file} light theme-color`);
    assert.ok(html.includes("#151410"), `${file} dark theme-color`);
    assert.ok(html.includes("Newsreader-SemiBold.woff2"), `${file} preloads or names the display font`);
    // ui.js only drives the module picker's tabs, combobox and dialog; the
    // document pages have none of those, so they do not load it.
    if (file === "index.html") assert.ok(html.includes("ui.js"), "the picker loads ui.js");
    else assert.ok(!html.includes("ui.js"), `${file} does not load unused ui.js`);
  }
  for (const asset of ["/ui.css", "/ui.js", "/fonts/Newsreader-SemiBold.woff2"]) {
    const shellAsset = site.SHELL_ASSETS.find((entry) => entry.split("?")[0] === asset);
    assert.ok(shellAsset, `shell caches ${asset}`);
    if (asset.endsWith(".css") || asset.endsWith(".js")) {
      assert.match(shellAsset, /\?v=[0-9a-f]{10}$/, `shell asset ${asset} carries a content stamp`);
    }
    const info = await stat(new URL("." + asset, ROOT));
    assert.ok(info.isFile(), `${asset} exists`);
  }
  const fontCss = await read("ui.css");
  for (const match of fontCss.matchAll(/url\("([^"]+\.woff2)"\)/g)) {
    const path = "/" + match[1].replace(/^\.?\/+/, "");
    assert.ok(site.SHELL_ASSETS.includes(path), `ui.css loads ${path} and the shell caches it`);
  }
});

test("the dark finish lifts popovers, dims the nav and adds a light card edge", async () => {
  const css = await read("ui.css");
  assert.match(css, /--nav-bg:\s*#11100d;/);
  assert.match(css, /--card-edge:\s*#fff7e6;/);
  assert.match(css, /--card-top-edge:\s*inset 0 1px 0 var\(--card-edge\);/);
  assert.match(css, /--studio-yellow-ink:\s*#151410;/);
  assert.match(css, /--popover:\s*#29261f;/);
  assert.match(css, /--foreground:\s*#f6efdf;/);
  assert.match(css, /\.topbar\s*\{\s*background:\s*var\(--nav-bg\);/);
  assert.match(css, /\.ui-card\s*\{[^}]*border-top-color:\s*var\(--card-edge\);/);
  assert.match(css, /\.ui-dialog\s*\{[^}]*background:\s*var\(--popover\);/);
  for (const selector of ['[data-theme="dark"] .im-menu', '[data-theme="dark"] img']) {
    assert.ok(css.includes(selector), `dark finish styles ${selector}`);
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

// ---------------------------------------------------------------------------
// UI component pass: pill tabs, stream accordion, credit usage meter
// ---------------------------------------------------------------------------

test("the sidebar tabs use a sliding pill and a faint pointer pill", async () => {
  const js = await read("ui.js");
  const css = await read("ui.css");
  // Two decorative spans, aria-hidden, behind the real tab buttons.
  assert.match(js, /pill\.className = "ui-tabs-pill"/);
  assert.match(js, /hover\.className = "ui-tabs-hover"/);
  assert.match(js, /pill\.setAttribute\("aria-hidden", "true"\)/);
  assert.match(js, /hover\.setAttribute\("aria-hidden", "true"\)/);
  assert.match(js, /list\.classList\.add\("has-pill"\)/);
  assert.match(js, /setProperty\("--pt-x", selected\.offsetLeft/);
  assert.match(js, /setProperty\("--pt-w", selected\.offsetWidth/);
  assert.match(js, /setProperty\("--pt-hx", tab\.offsetLeft/);
  assert.match(js, /setProperty\("--pt-hw", tab\.offsetWidth/);
  assert.match(js, /matchMedia\("\(hover: hover\)"\)/);
  assert.match(js, /prefers-reduced-motion: reduce/);
  assert.match(js, /list\.classList\.add\("is-instant"\)/);
  assert.doesNotMatch(js, /void list\.offsetWidth/, "the pill must not force a second layout");
  assert.match(js, /function schedulePlace\(\)/);
  assert.match(js, /doc\.getElementById\("boot-screen"\)/);
  assert.match(js, /attributeFilter: \["class"\]/);
  assert.match(js, /bootWatch\.observe\(boot, \{ attributes: true/);
  // The original ARIA and keyboard behaviour stays in ui.js.
  assert.match(js, /role="tab"/);
  assert.match(js, /t\.setAttribute\("aria-selected", selected \? "true" : "false"\)/);
  assert.match(js, /e\.key === "ArrowRight"/);
  assert.match(js, /panel\.hidden = !selected/);
  // Styling: pill behind the buttons, no pointer capture, reduced motion off.
  assert.match(css, /\.ui-tabs-pill,\s*\n\.ui-tabs-hover\s*\{[^}]*position:\s*absolute;[^}]*pointer-events:\s*none;[^}]*z-index:\s*0;/);
  assert.match(css, /\.ui-tabs-pill\s*\{[^}]*transform:\s*translateX\(var\(--pt-x/);
  assert.match(css, /\.ui-tabs\.has-pill \.ui-tabs-pill\s*\{[^}]*opacity:\s*1;[^}]*transition:\s*transform/);
  assert.match(css, /\.ui-tab\s*\{[^}]*position:\s*relative;[^}]*z-index:\s*1;/);
  assert.match(css, /\.ui-tab\[aria-selected="true"\]\s*\{[^}]*font-weight:\s*600;/);
  assert.match(css, /\.ui-tabs\.is-instant \.ui-tabs-pill,[\s\S]*?transition:\s*none;/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.ui-tabs\.has-pill \.ui-tabs-pill,[\s\S]*?\.ui-tabs\.is-hovering \.ui-tabs-hover\s*\{[^}]*opacity:\s*0;/);
});

function accordionHarness(appSrc, options) {
  const start = appSrc.indexOf("function setThemeBody(");
  assert.ok(start >= 0, "setThemeBody exists in app.js");
  const end = appSrc.indexOf("\n}\n", start) + 3;
  const source = appSrc.slice(start, end);
  const calls = [];
  const hidden = new Set(options.hidden ? ["hidden"] : []);
  const body = {
    style: {},
    scrollHeight: options.height,
    _accAnim: null,
    classList: {
      contains: (c) => hidden.has(c),
      add: (c) => hidden.add(c),
      remove: (c) => hidden.delete(c),
      toggle: (c, force) => {
        if (force === undefined) hidden.has(c) ? hidden.delete(c) : hidden.add(c);
        else if (force) hidden.add(c);
        else hidden.delete(c);
      },
    },
    animate(frames, opts) {
      const anim = {
        frames,
        opts,
        cancel() {
          if (this.oncancel) this.oncancel();
        },
        finish() {
          if (this.onfinish) this.onfinish();
        },
      };
      calls.push(anim);
      return anim;
    },
  };
  let reduce = !!options.reduce;
  const matchMedia = () => ({ matches: reduce });
  const fn = new Function("matchMedia", `${source}\nreturn setThemeBody;`)(matchMedia);
  return { fn, body, calls, hidden };
}

test("the stream accordion animates the measured height and skips motion when asked", async () => {
  const app = await read("app.js");
  assert.ok(app.includes("function setThemeBody(body, open, animate)"));
  assert.ok(app.includes('easing: "cubic-bezier(0.23, 1, 0.32, 1)"'), "opening uses the site ease-out");
  assert.ok(app.includes("setThemeBody(t.nextElementSibling, false, true)"), "an opened stream closes the others with motion");
  assert.ok(app.includes("setThemeBody(body, collapsed, true)"), "the clicked stream opens or closes with motion");
  assert.ok(app.includes('body.classList.add("hidden")'), "closing hides the panel once the height reaches zero");
  assert.ok(app.includes('matchMedia("(prefers-reduced-motion: reduce)")'), "reduced motion toggles instantly");

  const open = accordionHarness(app, { hidden: true, height: 240 });
  open.fn(open.body, true, true);
  assert.equal(open.hidden.has("hidden"), false, "opening shows the panel first");
  assert.equal(open.calls.length, 1, "opening animates once");
  assert.deepEqual(open.calls[0].frames, [
    { height: "0px", opacity: 0 },
    { height: "240px", opacity: 1 },
  ]);
  assert.equal(open.body.style.overflow, "hidden", "content is clipped while the height moves");
  open.calls[0].finish();
  assert.equal(open.body.style.overflow, "", "the clip is removed after opening");
  assert.equal(open.body._accAnim, null);

  const close = accordionHarness(app, { hidden: false, height: 240 });
  close.fn(close.body, false, true);
  assert.equal(close.hidden.has("hidden"), false, "the panel stays in flow while it shrinks");
  assert.equal(close.calls.length, 1, "closing animates once");
  assert.deepEqual(close.calls[0].frames, [
    { height: "240px", opacity: 1 },
    { height: "0px", opacity: 0 },
  ]);
  close.calls[0].finish();
  assert.equal(close.hidden.has("hidden"), true, "closing hides the panel after the animation");
  assert.equal(close.body.style.overflow, "", "the clip is removed after closing");

  const quiet = accordionHarness(app, { hidden: true, height: 240, reduce: true });
  quiet.fn(quiet.body, true, true);
  assert.equal(quiet.calls.length, 0, "reduced motion does not animate");
  assert.equal(quiet.hidden.has("hidden"), false, "reduced motion opens at once");
  quiet.fn(quiet.body, false, true);
  assert.equal(quiet.calls.length, 0);
  assert.equal(quiet.hidden.has("hidden"), true, "reduced motion closes at once");

  const css = await read("ui.css");
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\.theme-toggle \.chev\s*\{[^}]*transition:\s*none;/);
});

test("the credit progress is a labelled usage meter with a readable value line", async () => {
  const app = await read("app.js");
  const css = await read("ui.css");
  const render = app.slice(app.indexOf("function renderCreditProgress(credits)"), app.indexOf("// Live credit breakdown in the Selection panel"));
  assert.match(render, /role="meter"/);
  assert.match(render, /aria-label="Progress toward the \$\{TOTAL_YEAR_TARGET\}-credit year"/);
  assert.match(render, /aria-valuemin="0"/);
  assert.match(render, /aria-valuemax="\$\{TOTAL_YEAR_TARGET\}"/);
  assert.match(render, /aria-valuenow="\$\{Math\.min\(credits, TOTAL_YEAR_TARGET\)\}"/);
  assert.match(render, /aria-valuetext="\$\{esc\(spoken\)\}"/);
  assert.ok(render.includes('class="cp-head"'), "the percentage has its own line");
  assert.ok(render.includes('class="cp-value"'), "the value sits beside the label");
  assert.ok(render.includes('class="cp-note"'), "the plain-language line sits below the bar");
  assert.ok(render.includes('data-countup-key="cp-pct"'), "the percentage still counts up");
  assert.ok(!render.includes('class="cp-meta"'), "the old cramped meta row is gone");
  assert.ok(render.includes("fill.style.width = `${pct}%`;"), "the bar still grows through the CSSOM");

  assert.match(css, /\.credit-progress\s*\{[^}]*display:\s*grid;/);
  assert.match(css, /\.cp-head\s*\{[^}]*display:\s*flex;[^}]*flex-wrap:\s*wrap;/);
  assert.match(css, /\.cp-value\s*\{[^}]*white-space:\s*nowrap;/);
  assert.match(css, /\.cp-track\s*\{[^}]*height:\s*6px;[^}]*border-radius:\s*var\(--radius-pill\);/);
  assert.match(css, /\.cp-fill\s*\{[^}]*transition:\s*width var\(--motion-base\) var\(--ease-out\)/);
  assert.match(css, /\.cp-fill\.zone-near\s*\{[^}]*background:\s*var\(--warn\);/);
  assert.match(css, /\.cp-fill\.zone-good\s*\{[^}]*background:\s*var\(--ok\);/);
  assert.match(css, /\.cp-fill\.zone-over\s*\{[^}]*background:\s*var\(--danger\);/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.cp-fill\s*\{[^}]*transition:\s*none;/);
});

test("Studio: Day view header has no repeated Day label and compact header controls", async () => {
  const html = await read("index.html");
  const css = await read("ui.css");
  const wrapAt = html.indexOf('id="tt-day-pick-wrap"');
  const label = html.slice(wrapAt, html.indexOf("</label>", wrapAt));
  assert.ok(label.includes('<span class="sr-only">Day</span>'), "the day picker keeps its screen-reader label");
  assert.doesNotMatch(label.replace(/<[^>]*>/g, "").trim(), /^Day\b/, "the day picker shows no visible Day label");
  assert.match(css, /\.tt-view-btn\s*\{[^}]*padding:\s*var\(--space-1\) var\(--space-2\);/);
  assert.match(css, /\.tt-day-pick \.input\s*\{[^}]*padding:\s*var\(--space-1\);/);
  assert.match(css, /\.tt-actions \.btn\s*\{[^}]*padding:\s*var\(--space-1\) var\(--space-2\);/);
});
