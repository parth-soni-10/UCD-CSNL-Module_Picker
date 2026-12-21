/**
 * Sitemap tests for CSNL Module Picker.
 *
 *   node --test tests/sitemap.test.mjs
 *
 * The sitemap's <lastmod> must be the newest commit date among the files a page
 * loads. That list is read from the page's HTML, so these tests parse the HTML
 * again with their own code, compare it with the list the build uses, and read
 * the dates back from git. A forgotten script, a hand-typed date, a deploy date
 * or a timetable date fails here instead of in Google Search Console.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  PAGES,
  ROOT,
  collectDates,
  gitHistory,
  main,
  pageSources,
  renderSitemap,
  sitemapPlan,
  sourcesOf,
  todayIso,
} from "../tools/build-sitemap.mjs";

const sitemap = () => readFileSync(join(ROOT, "sitemap.xml"), "utf8");

/** `<lastmod>` for one URL, or null when the URL is absent. */
function lastmodFor(xml, loc) {
  const escaped = loc.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return xml.match(new RegExp(`<loc>${escaped}</loc>\\s*<lastmod>([^<]*)</lastmod>`))?.[1] ?? null;
}

/** The date git gives for a file, asked separately from the build script. */
function gitDate(file, cwd = ROOT) {
  return execFileSync("git", ["log", "-1", "--find-renames", "--format=%cs", "--", file], {
    cwd,
    encoding: "utf8",
  }).trim();
}

/**
 * A second, independent reading of a page's HTML: its stylesheet links and
 * script srcs. Deliberately not the build's parser, and deliberately shallow:
 * it checks that the tags are all seen, while the build's own tests below cover
 * what the scripts then import.
 */
function listFromHtml(dir, pageFile) {
  const html = readFileSync(join(dir, pageFile), "utf8");
  const files = [pageFile];
  const add = (ref) => {
    if (!ref || /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(ref) || /^[a-z][a-z0-9+.-]*:/i.test(ref)) return;
    const file = ref.split(/[?#]/)[0].replace(/^\.?\//, "");
    if (/\.(?:css|js)$/i.test(file) && !files.includes(file)) files.push(file);
  };
  const refOf = (attrText) =>
    attrText.match(/\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/i)?.slice(1).find(Boolean);

  for (const [, attrs] of html.matchAll(/<link\b([^>]*)>/gi)) {
    if (!/\brel\s*=\s*["'][^"']*stylesheet/i.test(attrs)) continue;
    add(refOf(attrs));
  }
  for (const [, attrs] of html.matchAll(/<script\b([^>]*)>/gi)) add(refOf(attrs));
  return files;
}

test("every page's lastmod equals the newest git date among its sources", () => {
  const xml = sitemap();
  for (const page of PAGES) {
    const dated = sourcesOf(page)
      .map((file) => ({ file, date: gitDate(file) }))
      .filter((entry) => entry.date);
    assert.ok(dated.length, `${page.loc} has no commit in git for any of its sources`);
    const newest = dated.sort((a, b) => (a.date < b.date ? 1 : -1))[0];
    assert.equal(
      lastmodFor(xml, page.loc),
      newest.date,
      `${page.loc} lastmod should be ${newest.date} (newest of ${dated.length} source files, from ${newest.file})`
    );
  }
});

test("every file the page's HTML points at is counted", () => {
  for (const page of PAGES) {
    const sources = sourcesOf(page);
    for (const file of listFromHtml(ROOT, page.source)) {
      assert.ok(
        sources.includes(file),
        `${page.loc} loads ${file} from its HTML, but the build's list does not count it`
      );
    }
  }
});

test("the home page lists the files that decide what a visitor gets", () => {
  const home = sourcesOf(PAGES[0]);
  for (const file of ["index.html", "styles.css", "app.js", "best-plan.js", "switch-mode.js", "motion.js", "sw.js"]) {
    assert.ok(home.includes(file), `home should count ${file}`);
  }
  assert.ok(!home.includes("modules.json"), "catalogue data is not a page edit");
  assert.deepEqual(sourcesOf(PAGES[1]), ["about.html", "styles.css", "pages.css", "ui.css", "ui.js", "motion.js"]);
});

test("a commit that touches only app.js moves the date of every page that loads it", () => {
  const dir = mkdtempSync(join(tmpdir(), "sitemap-asset-"));
  try {
    git(dir, "init", "-q");
    writeFileSync(join(dir, "app.js"), "// v1");
    writeFileSync(join(dir, "styles.css"), "body {}");
    commit(dir, "app.js", "2026-01-05T12:00:00Z");
    commit(dir, "styles.css", "2026-02-09T12:00:00Z");
    writeFileSync(join(dir, "home.html"), '<link rel="stylesheet" href="styles.css"><script src="app.js"></script>');
    commit(dir, "home.html", "2026-03-01T12:00:00Z");
    writeFileSync(join(dir, "about.html"), '<link rel="stylesheet" href="styles.css">');
    commit(dir, "about.html", "2026-03-01T12:00:00Z");

    const pages = [
      { loc: "https://example.test/", source: "home.html", priority: "1.0" },
      { loc: "https://example.test/about", source: "about.html", priority: "0.6" },
    ];
    assert.deepEqual(
      collectDates({ root: dir, pages, today: "2026-12-11" }).map((page) => page.date),
      ["2026-03-01", "2026-03-01"],
      "before the asset-only commit"
    );

    // Only app.js changes: no page markup, no stylesheet.
    writeFileSync(join(dir, "app.js"), "// v2");
    commit(dir, "app.js", "2026-04-07T12:00:00Z");
    const dates = collectDates({ root: dir, pages, today: "2026-12-11" });

    assert.equal(dates[0].date, "2026-04-07", "home loads app.js, so its date moves");
    assert.equal(dates[0].from, "app.js");
    assert.equal(dates[1].date, "2026-03-01", "about does not load app.js, so its date stays");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a script that imports another file counts both files", () => {
  const dir = mkdtempSync(join(tmpdir(), "sitemap-import-"));
  try {
    git(dir, "init", "-q");
    mkdirSync(join(dir, "lib"));
    writeFileSync(join(dir, "planner.js"), 'import { fit } from "./lib/score.js";\n');
    writeFileSync(join(dir, "lib/score.js"), "export const fit = 1;\n");
    writeFileSync(join(dir, "app.js"), 'import "./planner.js";\n');
    commit(dir, "lib/score.js", "2026-01-05T12:00:00Z");
    commit(dir, "planner.js", "2026-02-09T12:00:00Z");
    commit(dir, "app.js", "2026-03-01T12:00:00Z");
    writeFileSync(join(dir, "home.html"), '<script type="module" src="app.js?v=2"></script>');
    commit(dir, "home.html", "2026-04-01T12:00:00Z");

    const page = { loc: "https://example.test/", source: "home.html", priority: "1.0" };
    assert.deepEqual(pageSources(page, { root: dir }), ["home.html", "app.js", "planner.js", "lib/score.js"]);

    // The imported file, one level down, still counts when it changes last.
    writeFileSync(join(dir, "planner.js"), 'import { fit } from "./lib/score.js";\nexport const x = 2;\n');
    commit(dir, "planner.js", "2026-05-11T12:00:00Z");
    const [dated] = collectDates({ root: dir, pages: [page], today: "2026-12-11" });
    assert.equal(dated.date, "2026-05-11");
    assert.equal(dated.from, "planner.js");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a nested import counts every file in the chain, and a loop stops", () => {
  const dir = mkdtempSync(join(tmpdir(), "sitemap-nested-"));
  try {
    git(dir, "init", "-q");
    mkdirSync(join(dir, "lib"));
    writeFileSync(join(dir, "app.js"), 'import { one } from "./lib/one.js";\n');
    writeFileSync(join(dir, "lib/one.js"), 'import { two } from "./two.js";\nexport const one = 1;\n');
    writeFileSync(join(dir, "lib/two.js"), 'export { three } from "./three.js";\n');
    // A loop back to a file already read, which must not run forever.
    writeFileSync(join(dir, "lib/three.js"), 'import "./two.js";\nexport const three = 3;\n');
    commit(dir, "app.js", "2026-01-05T12:00:00Z");
    commit(dir, "lib/one.js", "2026-01-06T12:00:00Z");
    commit(dir, "lib/two.js", "2026-01-07T12:00:00Z");
    commit(dir, "lib/three.js", "2026-01-08T12:00:00Z");
    writeFileSync(join(dir, "home.html"), '<script type="module" src="app.js"></script>');
    commit(dir, "home.html", "2026-01-09T12:00:00Z");

    const page = { loc: "https://example.test/", source: "home.html", priority: "1.0" };
    const sources = pageSources(page, { root: dir });
    assert.deepEqual(sources, [
      "home.html",
      "app.js",
      "lib/one.js",
      "lib/two.js",
      "lib/three.js",
    ]);

    // Three levels down still moves the page date: the deepest file is newest.
    writeFileSync(join(dir, "lib/three.js"), 'import "./two.js";\nexport const three = 4;\n');
    commit(dir, "lib/three.js", "2026-02-10T12:00:00Z");
    const [dated] = collectDates({ root: dir, pages: [page], today: "2026-12-11" });
    assert.equal(dated.date, "2026-02-10");
    assert.equal(dated.from, "lib/three.js");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a literal import() is followed, a computed one is not guessed at", () => {
  const dir = mkdtempSync(join(tmpdir(), "sitemap-dynamic-"));
  try {
    git(dir, "init", "-q");
    writeFileSync(join(dir, "app.js"), [
      'const lazy = () => import("./lazy.js");',
      'import(\'./panel.js\');',
      'const named = (name) => import(name);',
      'const built = (n) => import(`./parts/${n}.js`);',
      "",
    ].join("\n"));
    writeFileSync(join(dir, "lazy.js"), "export const lazy = 1;\n");
    writeFileSync(join(dir, "panel.js"), "export const panel = 1;\n");
    commit(dir, "app.js", "2026-01-05T12:00:00Z");
    commit(dir, "lazy.js", "2026-01-06T12:00:00Z");
    commit(dir, "panel.js", "2026-01-07T12:00:00Z");
    writeFileSync(join(dir, "home.html"), '<script src="app.js"></script>');
    commit(dir, "home.html", "2026-01-08T12:00:00Z");

    const page = { loc: "https://example.test/", source: "home.html", priority: "1.0" };
    assert.deepEqual(pageSources(page, { root: dir }), ["home.html", "app.js", "lazy.js", "panel.js"]);

    // A file that only a literal import() names still moves the page date.
    writeFileSync(join(dir, "lazy.js"), "export const lazy = 2;\n");
    commit(dir, "lazy.js", "2026-03-02T12:00:00Z");
    const [dated] = collectDates({ root: dir, pages: [page], today: "2026-12-11" });
    assert.equal(dated.date, "2026-03-02");
    assert.equal(dated.from, "lazy.js");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a built path from the page's own list, and the service worker shell, are counted", () => {
  const dir = mkdtempSync(join(tmpdir(), "sitemap-built-"));
  try {
    git(dir, "init", "-q");
    writeFileSync(join(dir, "app.js"), "// app\n");
    writeFileSync(join(dir, "sw.js"), [
      "const VERSION = '3';",
      "const SHELL = [",
      "  `/app.js?v=${VERSION}`,",
      '  "/offline.css",',
      '  "/modules.json",',
      '  "/icon.svg",',
      "];",
      "",
    ].join("\n"));
    writeFileSync(join(dir, "offline.css"), "body {}");
    writeFileSync(join(dir, "modules.json"), "[]");
    writeFileSync(join(dir, "icon.svg"), "<svg></svg>");
    commit(dir, "app.js", "2026-01-05T12:00:00Z");
    commit(dir, "sw.js", "2026-01-06T12:00:00Z");
    commit(dir, "offline.css", "2026-01-07T12:00:00Z");
    commit(dir, "modules.json", "2026-01-08T12:00:00Z");
    commit(dir, "icon.svg", "2026-01-08T12:00:00Z");
    writeFileSync(join(dir, "home.html"), '<script src="app.js"></script>');
    commit(dir, "home.html", "2026-01-09T12:00:00Z");

    // sw.js is named by no tag and no import: the page's own list is the only
    // way the build can know the code registers `/sw.js?v=<version>`.
    const page = { loc: "https://example.test/", source: "home.html", built: ["sw.js"], priority: "1.0" };
    const sources = pageSources(page, { root: dir });
    assert.deepEqual(sources, ["home.html", "app.js", "sw.js", "offline.css"]);
    assert.ok(!sources.includes("modules.json"), "data is not a page asset");
    assert.ok(!sources.includes("icon.svg"), "only css and js are page code");

    // A shell-only stylesheet still moves the page date.
    const [dated] = collectDates({ root: dir, pages: [page], today: "2026-12-11" });
    assert.equal(dated.date, "2026-01-09");
    writeFileSync(join(dir, "offline.css"), "body { color: black }", );
    commit(dir, "offline.css", "2026-04-03T12:00:00Z");
    const [after] = collectDates({ root: dir, pages: [page], today: "2026-12-11" });
    assert.equal(after.date, "2026-04-03");
    assert.equal(after.from, "offline.css");

    // Without the explicit list the build cannot see sw.js at all.
    assert.deepEqual(
      pageSources({ loc: "https://example.test/", source: "home.html" }, { root: dir }),
      ["home.html", "app.js"]
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a file the page loads but git has never seen fails and is named", () => {
  const dir = mkdtempSync(join(tmpdir(), "sitemap-untracked-"));
  try {
    git(dir, "init", "-q");
    writeFileSync(join(dir, "home.html"), '<script src="app.js"></script>');
    commit(dir, "home.html", "2026-01-05T12:00:00Z");
    // Present on disk, never committed: the page would keep an old date.
    writeFileSync(join(dir, "app.js"), "// new\n");

    const page = { loc: "https://example.test/", source: "home.html", priority: "1.0" };
    assert.throws(
      () => collectDates({ root: dir, pages: [page], today: "2026-12-11" }),
      /loads app\.js, but git has no commit/
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a page whose HTML is missing fails loudly instead of getting a date", () => {
  const dir = mkdtempSync(join(tmpdir(), "sitemap-empty-"));
  try {
    git(dir, "init", "-q");
    writeFileSync(join(dir, "home.html"), "<h1>home</h1>");
    commit(dir, "home.html", "2026-01-05T12:00:00Z");

    const missing = { loc: "https://example.test/gone", source: "gone.html", priority: "0.6" };
    assert.throws(() => pageSources(missing, { root: dir }), /cannot read gone\.html/);
    assert.throws(
      () => collectDates({ root: dir, pages: [missing], today: "2026-12-11" }),
      /cannot read gone\.html/
    );
    assert.throws(() => renderSitemap([{ loc: "https://example.test/x", date: "" }]), /no date/);

    // A local script the HTML loads but the repo does not have also stops the build.
    writeFileSync(join(dir, "broken.html"), '<script src="not-there.js"></script>');
    commit(dir, "broken.html", "2026-01-05T12:00:00Z");
    assert.throws(
      () => pageSources({ loc: "https://example.test/broken", source: "broken.html" }, { root: dir }),
      /not-there\.js is not in the repo/
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the committed sitemap is exactly what the build writes", () => {
  const expected = renderSitemap(collectDates());
  assert.equal(
    sitemap().replace(/\r\n/g, "\n"),
    expected,
    "sitemap.xml is out of date. Run: node tools/build-sitemap.mjs"
  );
});

test("lastmod is an ISO 8601 date, in the past, and never in the future", () => {
  const xml = sitemap();
  const today = todayIso();
  const dates = [...xml.matchAll(/<lastmod>([^<]*)<\/lastmod>/g)].map((match) => match[1]);
  assert.equal(dates.length, PAGES.length, "one lastmod per URL");
  for (const date of dates) {
    assert.match(date, /^\d{4}-\d{2}-\d{2}$/, `${date} is not an ISO 8601 date`);
    assert.ok(date <= today, `${date} is in the future (today is ${today})`);
  }
});

test("a page with no commit of its own takes the newest page date", () => {
  const dir = mkdtempSync(join(tmpdir(), "sitemap-fallback-"));
  try {
    git(dir, "init", "-q");
    writeFileSync(join(dir, "one.html"), "<h1>one</h1>");
    commit(dir, "one.html", "2026-01-05T12:00:00Z");
    writeFileSync(join(dir, "two.html"), "<h1>two</h1>");
    commit(dir, "two.html", "2026-02-09T12:00:00Z");
    // A new page that exists but has never been committed: no date of its own.
    writeFileSync(join(dir, "new.html"), "<h1>new</h1>");

    const pages = [
      { loc: "https://example.test/one", source: "one.html", priority: "0.6" },
      { loc: "https://example.test/new", source: "new.html", priority: "0.6" },
      { loc: "https://example.test/two", source: "two.html", priority: "0.6" },
    ];
    const dates = collectDates({ root: dir, pages, today: "2026-12-11" });

    assert.equal(dates[0].date, "2026-01-05");
    assert.equal(dates[1].date, "2026-02-09", "no commit of its own: use the newest page date");
    assert.equal(dates[1].shared, true);
    assert.equal(dates[2].date, "2026-02-09");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a commit dated in the future is clamped to today", () => {
  const dir = mkdtempSync(join(tmpdir(), "sitemap-future-"));
  try {
    git(dir, "init", "-q");
    writeFileSync(join(dir, "page.html"), "<h1>page</h1>");
    commit(dir, "page.html", "2030-01-01T12:00:00Z");

    const pages = [{ loc: "https://example.test/", source: "page.html", priority: "1.0" }];
    assert.equal(collectDates({ root: dir, pages, today: "2026-12-11" })[0].date, "2026-12-11");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a full clone still recomputes the dates from git", () => {
  const src = mkdtempSync(join(tmpdir(), "sitemap-full-src-"));
  const dir = join(src, "clone");
  try {
    git(src, "init", "-q");
    writeFileSync(join(src, "home.html"), '<script src="app.js"></script>');
    writeFileSync(join(src, "app.js"), "// app\n");
    const page = { loc: "https://example.test/", source: "home.html", priority: "1.0" };
    writeFileSync(join(src, "sitemap.xml"), renderSitemap([{ ...page, date: "2026-01-01" }]));
    commitAll(src, "2026-01-05T12:00:00Z");
    writeFileSync(join(src, "app.js"), "// app 2\n");
    commitAll(src, "2026-06-01T12:00:00Z");
    execFileSync("git", ["clone", "-q", `file://${src}`, dir], { stdio: ["ignore", "pipe", "ignore"] });

    assert.equal(gitHistory(dir).usable, true);
    const plan = sitemapPlan({ root: dir, pages: [page], today: "2026-12-13" });
    assert.equal(plan.keep, false);
    assert.match(plan.text, /<lastmod>2026-06-01<\/lastmod>/);

    // A stale committed date is caught by --check and fixed by a write.
    assert.equal(main(["--check"], { root: dir, pages: [page] }), 1);
    assert.equal(main(["--write"], { root: dir, pages: [page] }), 0);
    assert.match(readFileSync(join(dir, "sitemap.xml"), "utf8"), /<lastmod>2026-06-01<\/lastmod>/);
    assert.equal(main(["--check"], { root: dir, pages: [page] }), 0);
  } finally {
    rmSync(src, { recursive: true, force: true });
  }
});

test("a clone with one commit keeps the dates already in sitemap.xml", () => {
  const dir = mkdtempSync(join(tmpdir(), "sitemap-onecommit-"));
  try {
    git(dir, "init", "-q");
    writeFileSync(join(dir, "home.html"), '<script src="app.js"></script>');
    writeFileSync(join(dir, "app.js"), "// app\n");
    const page = { loc: "https://example.test/", source: "home.html", priority: "1.0" };
    const committed = renderSitemap([{ ...page, date: "2026-01-05" }]);
    writeFileSync(join(dir, "sitemap.xml"), committed);
    // One commit: every file would answer with this commit's date, 2026-12-13.
    commitAll(dir, "2026-12-13T12:00:00Z");

    const plan = sitemapPlan({ root: dir, pages: [page], today: "2026-12-13" });
    assert.equal(plan.history.usable, false);
    assert.equal(plan.history.reason, "one commit");
    assert.equal(plan.keep, true);
    assert.equal(plan.text, committed, "the kept file is the committed one, byte for byte");

    // Write mode must not touch the file, and check mode must not fail it.
    assert.equal(main(["--write"], { root: dir, pages: [page] }), 0);
    assert.equal(readFileSync(join(dir, "sitemap.xml"), "utf8"), committed);
    assert.equal(main(["--check"], { root: dir, pages: [page] }), 0);
    assert.equal(readFileSync(join(dir, "sitemap.xml"), "utf8"), committed);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a shallow clone keeps the dates already in sitemap.xml", () => {
  const src = mkdtempSync(join(tmpdir(), "sitemap-shallow-src-"));
  const dir = join(src, "clone");
  try {
    git(src, "init", "-q");
    writeFileSync(join(src, "home.html"), '<script src="app.js"></script>');
    writeFileSync(join(src, "app.js"), "// app\n");
    const page = { loc: "https://example.test/", source: "home.html", priority: "1.0" };
    const committed = renderSitemap([{ ...page, date: "2026-01-05" }]);
    writeFileSync(join(src, "sitemap.xml"), committed);
    commitAll(src, "2026-01-05T12:00:00Z");
    writeFileSync(join(src, "app.js"), "// app 2\n");
    commitAll(src, "2026-06-01T12:00:00Z");
    execFileSync("git", ["clone", "-q", "--depth", "1", `file://${src}`, dir], {
      stdio: ["ignore", "pipe", "ignore"],
    });

    const plan = sitemapPlan({ root: dir, pages: [page], today: "2026-12-13" });
    assert.equal(plan.history.usable, false);
    assert.equal(plan.history.reason, "shallow clone");
    assert.equal(plan.keep, true);
    assert.match(plan.text, /<lastmod>2026-01-05<\/lastmod>/, "keep 2026-01-05, not the clone's own date");
    assert.equal(main(["--write"], { root: dir, pages: [page] }), 0);
    assert.equal(readFileSync(join(dir, "sitemap.xml"), "utf8"), committed);
  } finally {
    rmSync(src, { recursive: true, force: true });
  }
});

test("a clone with no history and no sitemap.xml fails instead of inventing dates", () => {
  const dir = mkdtempSync(join(tmpdir(), "sitemap-nokeep-"));
  try {
    git(dir, "init", "-q");
    writeFileSync(join(dir, "home.html"), '<script src="app.js"></script>');
    writeFileSync(join(dir, "app.js"), "// app\n");
    commitAll(dir, "2026-12-13T12:00:00Z");

    const page = { loc: "https://example.test/", source: "home.html", priority: "1.0" };
    assert.throws(
      () => sitemapPlan({ root: dir, pages: [page], today: "2026-12-13" }),
      /no git history \(one commit\).*sitemap\.xml is missing/
    );
    assert.throws(() => main(["--write"], { root: dir, pages: [page] }), /sitemap\.xml is missing/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a clone with no history and an incomplete sitemap.xml fails and names the page", () => {
  const dir = mkdtempSync(join(tmpdir(), "sitemap-shortkeep-"));
  try {
    git(dir, "init", "-q");
    writeFileSync(join(dir, "home.html"), '<script src="app.js"></script>');
    writeFileSync(join(dir, "app.js"), "// app\n");
    const old = { loc: "https://example.test/old", date: "2026-01-05", priority: "0.6" };
    writeFileSync(join(dir, "sitemap.xml"), renderSitemap([old]));
    commitAll(dir, "2026-12-13T12:00:00Z");

    const page = { loc: "https://example.test/", source: "home.html", priority: "1.0" };
    assert.throws(
      () => sitemapPlan({ root: dir, pages: [page], today: "2026-12-13" }),
      /cannot stand in: it has no date for https:\/\/example\.test\//
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function git(dir, ...args) {
  execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

function commitAll(dir, date) {
  git(dir, "add", "-A");
  execFileSync(
    "git",
    [
      "-c", "user.name=Sitemap Test",
      "-c", "user.email=sitemap@example.test",
      "commit", "-q", "-m", "commit all",
    ],
    {
      cwd: dir,
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      stdio: ["ignore", "pipe", "ignore"],
    }
  );
}

function commit(dir, file, date) {
  git(dir, "add", file);
  execFileSync(
    "git",
    [
      "-c", "user.name=Sitemap Test",
      "-c", "user.email=sitemap@example.test",
      "commit", "-q", "-m", `add ${file}`,
    ],
    {
      cwd: dir,
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      stdio: ["ignore", "pipe", "ignore"],
    }
  );
}
