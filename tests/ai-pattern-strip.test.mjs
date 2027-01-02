/**
 * AI-pattern strip guards for the live site.
 *
 *   node --test tests/ai-pattern-strip.test.mjs
 *
 * Pins the concrete fixes from the strip pass: exact action labels and one term
 * per concept, one filled primary action, grouped controls, token-driven
 * heights/spacing, flattened nested cards and removed shadows, URL-synced tabs
 * and status filters, one layout-matched skeleton, and dead CSS/import removal.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const ROOT = new URL("../", import.meta.url);
const read = (name) => readFile(new URL(name, ROOT), "utf8");

function rule(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  return match ? match[1] : "";
}

test("buttons name their exact action and one term is used per concept", async () => {
  const html = await read("index.html");
  const app = await read("app.js");

  for (const label of [
    "Add module", "Add timetable", "Open module", "Clear filters", "Clear selection",
    "Delete timetable", "Export JSON", "Import JSON", "Find clash-free plans",
    "Build exam-free plan", "Send suggestion", "Keyboard shortcuts",
  ]) {
    assert.ok(html.includes(`>${label}</button>`), `button label: ${label}`);
  }
  for (const old of [
    ">Go to</button>", ">Add</button>", ">Export</button>", ">Import</button>",
    ">Clear</button>", ">Clear Selection</button>", ">Delete Timetable</button>",
    ">Send Suggestion</button>", ">Shortcuts</button>", ">Find Clash-Free Plans</button>",
    ">Build No-Exam Plan</button>", ">Suggest</button>", "Current sem.",
  ]) {
    assert.ok(!html.includes(old), `old label removed: ${old}`);
  }
  assert.ok(html.includes('aria-controls="side-panel-suggest">Suggestions</button>'));
  assert.match(html, /<h2>Clash-free plans<\/h2>/);
  assert.match(html, /<h2>Compare selections<\/h2>/);
  assert.ok(html.includes("<strong>Clash-free plans</strong>"));
  assert.ok(html.includes("<strong>Build exam-free plan</strong>"));
  assert.ok(!html.includes("Compare Plans") && !html.includes("Build No-Exam Plan"));

  // Dynamic labels and slot wording follow the same terms.
  assert.ok(app.includes('btn btn-secondary btn-compare-go'));
  assert.ok(app.includes('btn btn-secondary bp-use'));
  assert.ok(app.includes("Save the current selection in a slot, load it later, or compare slots."));
  assert.ok(app.includes("Loaded slot ${slot} - offering picks re-solved clash-free."));
  assert.ok(app.includes("Slot ${slot}"));
  assert.ok(app.includes('aria-label="Empty slot ${slot}"'));
  assert.ok(!app.includes("Loaded plan ${slot}"));
  assert.ok(!app.includes("Compare plans - park"));
  assert.ok(!app.includes("Clash-Free Plans. Change"));
});

test("one filled primary action is shipped in the markup and none is added dynamically", async () => {
  const html = await read("index.html");
  const app = await read("app.js");
  const primaries = html.match(/class="btn btn-primary[^"]*"/g) || [];
  assert.equal(primaries.length, 2, "only boot-retry and Find my best plan are filled primaries");
  assert.match(html, /id="boot-retry" class="btn btn-primary hidden"/);
  assert.match(html, /id="best-plan-btn" class="btn btn-primary grow"[^>]*>Find my best plan<\/button>/);
  assert.ok(!/id="plan-btn" class="btn btn-primary/.test(html));
  assert.ok(!/id="suggest-submit" class="btn btn-primary/.test(html));
  assert.ok(!app.includes("btn-primary"), "no result/action template adds another filled primary");
});

test("related controls are grouped and heights, spacing and radii use the token layer", async () => {
  const html = await read("index.html");
  const ui = await read("ui.css");
  const css = await read("styles.css");
  const pages = await read("pages.css");

  for (const label of ["Semester", "Kind", "Credits", "Level", "Code"]) {
    assert.ok(html.includes(`<span class="filter-label" aria-hidden="true">${label}</span>`), label);
  }
  assert.equal((html.match(/class="tool-group"/g) || []).length, 2);
  assert.ok(html.includes('aria-labelledby="tool-timetable-label"'));
  assert.ok(html.includes('aria-labelledby="tool-selection-label"'));
  assert.ok(html.includes('class="tt-actions-group" role="group" aria-label="Export and share"'));

  assert.match(rule(ui, ".btn"), /min-height:\s*40px;/);
  assert.match(rule(ui, ".btn"), /padding:\s*var\(--space-2\) var\(--space-3\);/);
  assert.match(rule(ui, ".icon-btn"), /width:\s*40px;[^}]*height:\s*40px;/);
  assert.match(rule(ui, ".ui-input"), /min-height:\s*40px;/);
  assert.match(rule(ui, ".ui-dialog-close"), /width:\s*40px;[^}]*height:\s*40px;/);
  assert.match(rule(ui, ".ui-tab"), /min-height:\s*40px;/);
  assert.match(ui, /\.panel,\s*\n\.ui-card\s*\{[^}]*padding:\s*var\(--space-6\);/);
  assert.match(rule(ui, ".panel-head"), /margin-bottom:\s*var\(--space-4\);[^}]*padding-bottom:\s*var\(--space-3\);/);
  assert.match(rule(ui, ".masthead"), /padding:\s*var\(--space-7\) var\(--space-7\) var\(--space-6\);/);
  assert.match(rule(ui, ".topbar-inner"), /gap:\s*var\(--space-4\);/);
  assert.match(rule(ui, ".guide-grid"), /column-gap:\s*var\(--space-7\);/);

  // The old one-off overrides are gone; every select trigger is 40px.
  assert.ok(!css.includes("#best-plan-btn {"));
  assert.ok(!css.includes(".plan-presets .btn {"));
  assert.ok(!css.includes(".btn-compare-go {"));
  assert.match(rule(css, ".timetable-tools > .glide-select .glide-select__trigger"), /height:\s*40px;/);
  assert.match(rule(css, ".plan-controls > .glide-select .glide-select__trigger"), /height:\s*40px;/);
  assert.match(rule(pages, ".doc-card"), /border-radius:\s*var\(--radius-panel\);/);
  assert.match(rule(pages, ".doc-brand .brand-mark"), /border-radius:\s*var\(--radius-sm\);/);
});

test("nested cards are flattened and panel/overlay glows are removed", async () => {
  const app = await read("app.js");
  const ui = await read("ui.css");
  assert.ok(app.includes('card.className = "course-card";'));
  assert.ok(!app.includes('className = "course-card ui-card"'));

  for (const selector of [".theme", ".course-card", ".offering", ".cmp-row", ".cb-cell"]) {
    const block = rule(ui, selector);
    assert.match(block, /border:\s*0;/, `${selector} has no box border`);
    assert.match(block, /border-top:\s*1px solid var\(--border\);/, `${selector} is rule-separated`);
    assert.match(block, /border-radius:\s*0;/, `${selector} is not a nested card`);
    assert.match(block, /background:\s*transparent;/, `${selector} has no card fill`);
  }
  const planCard = /\.plan-item,\s*\n\.bp-card\s*\{([^}]*)\}/.exec(ui);
  assert.ok(planCard, "plan results are flat rule-separated rows");
  for (const [name, re] of [["box border", /border:\s*0;/], ["rule", /border-top:\s*1px solid var\(--border\);/], ["radius", /border-radius:\s*0;/], ["fill", /background:\s*transparent;/]]) {
    assert.match(planCard[1], re, `plan results: ${name}`);
  }

  for (const selector of [".ui-dialog", ".ev-tooltip", ".glide-select__menu", ".ui-tabs-pill"]) {
    assert.match(rule(ui, selector), /box-shadow:\s*none;/, `${selector} has no glow`);
  }
  assert.match(ui, /\.toast,\s*\n\.ui-toast\s*\{[^}]*box-shadow:\s*none;/);
  const creditsBar = ui.slice(ui.indexOf("  .credits-bar {"), ui.indexOf("  .credits-bar.over"));
  assert.match(creditsBar, /box-shadow:\s*none;/);
});

test("side-panel tabs and timing filters sync to the URL", async () => {
  const app = await read("app.js");
  const ui = await read("ui.js");
  const pageUrl = app.slice(app.indexOf("function pageUrl()"), app.indexOf("function syncUrl()"));
  assert.match(pageUrl, /ts:\s*timingFilter !== "all" \? timingFilter : ""/);
  assert.match(pageUrl, /tab:\s*sideTabParam\(\)/);
  const readParams = app.slice(app.indexOf("function readUrlParams()"), app.indexOf("CSNL programme credit rules"));
  assert.match(readParams, /params\.get\("ts"\)/);
  assert.match(readParams, /timingFilter = ts/);
  assert.match(readParams, /params\.get\("tab"\)/);
  assert.match(readParams, /initialSideTab = tab/);
  assert.match(app, /root\.activateTab\(panelId\)/);
  assert.match(app, /addEventListener\("csnl:tabchange", syncUrl\)/);
  const chip = app.slice(app.indexOf('els.timingSummary.addEventListener("click"'), app.indexOf("// The filter row:"));
  assert.match(chip, /renderTimingSummary\(\);\s*syncUrl\(\);/);
  assert.match(ui, /new window\.CustomEvent\("csnl:tabchange"/);
});

test("there is one layout-matched skeleton for the five stream rows", async () => {
  const html = await read("index.html");
  const ui = await read("ui.css");
  const css = await read("styles.css");
  const raw = JSON.parse(await read("modules.json"));
  const streams = raw.map((s) => s.theme);

  assert.equal((html.match(/class="course-skeleton"/g) || []).length, 1);
  const rows = [...html.matchAll(/<div class="sk-theme ui-skeleton"><span class="sk-line">([^<]+)<\/span><span class="sk-pill"><\/span><\/div>/g)].map((m) => m[1]);
  assert.deepEqual(rows, streams, "skeleton rows name the same five streams so wrapping matches");
  assert.equal(rows.length, 5);
  assert.ok(!html.includes('class="course-skeleton ui-skeleton"'), "the wrapper does not add a second border");

  const skTheme = rule(ui, ".sk-theme");
  assert.match(skTheme, /border:\s*0;[^}]*border-top:\s*1px solid var\(--border\);[^}]*border-radius:\s*0;[^}]*background:\s*transparent;/);
  assert.match(skTheme, /padding:\s*var\(--space-4\) var\(--space-2\);/);
  assert.match(skTheme, /font-family:\s*var\(--font-display\);/);
  assert.match(skTheme, /font-size:\s*19px;/);
  assert.match(skTheme, /font-weight:\s*600;/);
  assert.match(skTheme, /gap:\s*var\(--space-2\);/);
  assert.match(rule(ui, ".sk-line"), /color:\s*transparent;/);
  assert.match(ui, /@media \(max-width: 720px\)\s*\{\s*\.sk-line\s*\{[^}]*white-space:\s*normal;[^}]*line-height:\s*1\.3;/);
  assert.ok(!css.includes(".sk-theme"), "skeleton styles live in ui.css only");
  assert.ok(!css.includes("height: 57px") && !css.includes("height: 50px"), "no fixed skeleton-only heights");
});

test("dead CSS, decorative eyebrows and unused document-page imports are gone", async () => {
  const css = await read("styles.css");
  const ui = await read("ui.css");
  const pages = await read("pages.css");
  const html = await read("index.html");

  assert.ok(!css.includes("--ease-standard: var(--ease-standard)"), "no self-referential token");
  assert.ok(!css.includes("--bg: #f4f5f7"), "old blue light token layer removed");
  assert.ok(!css.includes("#1d4ed8") && !css.includes("#60a5fa"), "old blue tokens removed");
  assert.ok(!css.includes(".cp-meta") && !ui.includes(".cp-meta"), "unused cp-meta removed");
  assert.ok(!css.includes(".ev-title") && !ui.includes(".ev-title"), "unused ev-title removed");
  assert.ok(!rule(ui, ".credits-bar-label").includes("text-transform"));
  assert.ok(!rule(pages, ".doc-facts .fact-label").includes("text-transform"));
  assert.ok(!pages.includes("text-transform: uppercase"), "document fact labels are not eyebrows");

  const docs = await Promise.all(["about.html", "contact.html", "privacy.html", "404.html"].map((f) => read(f)));
  for (const [i, doc] of docs.entries()) {
    assert.ok(!doc.includes("ui.js"), `document page ${i + 1} does not load unused ui.js`);
    assert.ok(doc.includes("motion.js"), "document pages keep the motion reveal");
  }
  assert.ok(html.includes("ui.js"), "the picker still loads ui.js");
});

test("audit F4: stale site selectors stay removed", async () => {
  const css = await read("styles.css");
  const ui = await read("ui.css");
  const pages = await read("pages.css");
  const removed = [
    ["styles.css", css, [
      ".brand h1",
      '.pref input[type="number"]',
      ".badge.core",
      ".badge.optional",
      ".badge.level",
    ]],
    ["ui.css", ui, [
      ".masthead-title span",
      ".doc-card h3",
      ".badge.core",
      ".badge.optional",
      ".glide-select.ui-select",
      ".ui-label:first-of-type",
    ]],
    ["pages.css", pages, [".doc-card h3"]],
  ];
  for (const [name, text, selectors] of removed) {
    for (const selector of selectors) {
      assert.ok(!text.includes(selector), `${name} must not bring back unused selector ${selector}`);
    }
  }
});

test("UI icons use one size token and one stroke width", async () => {
  const ui = await read("ui.css");
  const css = await read("styles.css");
  const glide = await read("glide-select.css");
  const html = await read("index.html");
  const app = await read("app.js");
  const glideJs = await read("glide-select.js");
  const design = await read("DESIGN.md");
  assert.match(ui, /--icon-size:\s*16px;/);
  assert.ok(design.includes("--icon-size"), "DESIGN.md names --icon-size");
  const iconSelectors = [
    ".icon-btn svg",
    ".refresh-btn-glyph svg",
    ".print-btn-glyph svg",
    ".csnl-source svg",
    ".theme-toggle .chev svg",
    ".summary-item .s-x svg",
    ".glide-select__chevron svg",
  ];
  let checked = 0;
  for (const [name, text] of [["styles.css", css], ["ui.css", ui], ["glide-select.css", glide]]) {
    for (const match of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = match[1].replace(/\/\*[\s\S]*?\*\//g, "").trim().replace(/^[}\s]+/, "");
      if (!selector || selector.startsWith("@")) continue;
      const parts = selector.split(",").map((s) => s.trim());
      const isIconRule = parts.some((part) => iconSelectors.some((sel) => part === sel || part.endsWith(" " + sel)));
      if (!isIconRule) continue;
      for (const decl of match[2].matchAll(/(?:^|;)\s*(width|height)\s*:\s*([^;]+)/g)) {
        assert.equal(decl[2].trim(), "var(--icon-size)", `${name} ${selector} uses the icon size token`);
        checked++;
      }
    }
  }
  assert.ok(checked >= 14, `icon size declarations checked (${checked})`);
  const svgTags = [...html.matchAll(/<svg[\s\S]*?>/g), ...app.matchAll(/<svg[\s\S]*?>/g)].map((m) => m[0]);
  assert.ok(svgTags.length >= 7, "inline icons found");
  for (const tag of svgTags) assert.match(tag, /stroke-width="2"/, "icon stroke width is 2");
  assert.match(glideJs, /setAttribute\('stroke-width', '2'\)/);
});

test("narrow screens keep summary text and timetable empty copy inside their boxes", async () => {
  const ui = await read("ui.css");
  assert.match(ui, /@media screen and \(max-width: 640px\)\s*\{\s*\.summary-item\s*\{\s*flex-wrap:\s*wrap;\s*row-gap:\s*var\(--space-2\);\s*\}\s*\.summary-item \.s-main\s*\{\s*flex:\s*1 1 100%;\s*\}\s*\.summary-item \.s-credits\s*\{\s*margin-right:\s*auto;\s*\}/);
  assert.match(ui, /\.timetable-empty\s*\{\s*position:\s*sticky;\s*left:\s*0;\s*\}/);
});

test("neutral text uses three distinct shades", async () => {
  const ui = await read("ui.css");
  const design = await read("DESIGN.md");
  assert.equal((ui.match(/--text-3:\s*var\(--placeholder\);/g) || []).length, 3, "light, explicit dark and OS dark define --text-3");
  assert.ok(!ui.includes("--text-3: var(--muted-foreground);"));
  assert.match(design, /--text-3 var\(--placeholder\)/);
});

test("timetable empty state clears when classes are shown", async () => {
  const app = await read("app.js");
  const start = app.indexOf("if (els.timetableEmpty) {");
  const block = app.slice(start, app.indexOf("renderSemSelector();", start));
  assert.match(block, /els\.timetableEmpty\.textContent = "";/);
});

test("hero status is plain status and plan rules show icons only for exceptions", async () => {
  const html = await read("index.html");
  const app = await read("app.js");
  const ui = await read("ui.css");

  assert.ok(!html.includes("Real UCD classes, ready for your calendar."), "no marketing tail in the static hero status");
  assert.ok(!app.includes("ready for your calendar"), "no marketing tail in the live hero status");
  assert.ok(!html.includes("studio-rule-icon"), "no default-state plan icons in the initial markup");
  const plan = app.slice(app.indexOf("if (els.planHealth) {"), app.indexOf("/* Credits by module level", app.indexOf("if (els.planHealth) {")));
  assert.ok(plan.includes('studio-rule-icon bad'), "a broken plan rule shows an exception icon");
  assert.ok(!plan.includes("✓"), "a plan rule does not show a success check");
  assert.ok(!plan.includes("studio-rule-icon good") && !plan.includes("studio-rule-icon neutral"), "plan rules have no default or success badge");
  assert.ok(!ui.includes(".studio-rule-icon.good") && !ui.includes(".studio-rule-icon.neutral"), "unused good/neutral rule icon styles removed");
  assert.match(rule(ui, ".studio-rule-icon.bad"), /background:\s*var\(--studio-red-soft\);/);
});

test("Studio: plan rule labels keep their column and long exam lists wrap", async () => {
  const ui = await read("ui.css");
  assert.match(rule(ui, ".studio-rule-row"), /grid-template-columns:\s*auto minmax\(0,\s*1fr\);/);
  const value = rule(ui, ".studio-rule-value");
  assert.match(value, /white-space:\s*normal;/);
  assert.match(value, /overflow-wrap:\s*anywhere;/);
});

test("Studio: selected module rows keep their full height so the list scrolls", async () => {
  const css = await read("styles.css");
  const list = rule(css, ".summary-list");
  assert.match(list, /display:\s*flex;/);
  assert.match(list, /flex-direction:\s*column;/);
  assert.match(list, /overflow-y:\s*auto;/);
  assert.match(rule(css, ".summary-list > .sr-row"), /flex:\s*0 0 auto;/);
});

test("phone view keeps one filled primary and document pages have a header primary", async () => {
  const ui = await read("ui.css");
  const pages = await read("pages.css");
  const docs = await Promise.all(["about.html", "contact.html", "privacy.html", "404.html"].map((f) => read(f)));

  const phoneStart = ui.indexOf("@media screen and (max-width: 960px)");
  const phone = ui.slice(phoneStart, ui.indexOf("@media screen and (max-width: 640px)", phoneStart));
  assert.match(phone, /\.studio-build-btn\s*\{\s*display:\s*none;\s*\}/, "the phone header drops the duplicate Build plan primary");
  assert.match(phone, /\.studio-mobile-btn\s*\{[^}]*background:\s*var\(--primary\);/, "the sticky phone button is the one filled primary");

  for (const [i, doc] of docs.entries()) {
    assert.match(doc, /<a class="doc-nav-cta" href="\/" title="Open the timetable builder">Picker<\/a>/, `document page ${i + 1} has a header picker action`);
  }
  const navCta = rule(pages, ".doc-nav a.doc-nav-cta");
  assert.match(navCta, /background:\s*var\(--primary\);/);
  assert.match(navCta, /color:\s*var\(--primary-foreground\);/);
  const bodyCta = rule(pages, ".doc-card a.doc-cta");
  assert.match(bodyCta, /background:\s*var\(--card\);/);
  assert.match(bodyCta, /min-height:\s*44px;/);
  assert.ok(!bodyCta.includes("var(--primary)"), "the document body CTA is secondary to the header primary");
  assert.ok(!ui.includes(".doc-card a.doc-cta {\n  border-radius"), "ui.css does not override the document body CTA after pages.css");
});
