/**
 * Sitemap tests for CSNL Module Picker.
 *
 *   node --test tests/sitemap.test.mjs
 *
 * The sitemap's <lastmod> must be the date of the last commit that changed the
 * page's own source file. These tests read the dates back from git and compare
 * them with the committed file, so a hand-typed date, a deploy date or a
 * timetable date that sneaks in fails here instead of in Google Search Console.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  PAGES,
  ROOT,
  collectDates,
  renderSitemap,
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

test("every page's lastmod equals the date git gives for that page", () => {
  const xml = sitemap();
  for (const page of PAGES) {
    const date = gitDate(page.source);
    assert.ok(date, `${page.source} has no commit in git`);
    assert.equal(
      lastmodFor(xml, page.loc),
      date,
      `${page.loc} lastmod should be ${date} (last commit that changed ${page.source})`
    );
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

function git(dir, ...args) {
  execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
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
