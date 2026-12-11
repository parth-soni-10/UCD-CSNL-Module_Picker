#!/usr/bin/env node
/**
 * Write sitemap.xml from git history.
 *
 *   node tools/build-sitemap.mjs           rewrite sitemap.xml
 *   node tools/build-sitemap.mjs --check   exit 1 if sitemap.xml is out of date
 *   node tools/build-sitemap.mjs --print   print the date computed for each page
 *
 * Each <lastmod> is the newest committer date among the files that page really
 * loads: its own HTML file, then the stylesheets, scripts and page-only JSON in
 * that page's `assets` list (`git log -1 --format=%cs -- <file>`). It is never
 * typed by hand, so a deploy or a timetable refresh cannot move a date, but a
 * change to app.js or styles.css moves every page that loads it.
 *
 * A page with no commit of its own (a new page, or a shallow clone that has no
 * history for it) takes the newest date among the page files: the last commit
 * that changed any page or its assets. Pages that fall back share that one date.
 *
 * The date is an ISO 8601 calendar date (YYYY-MM-DD) and is never in the
 * future; a commit dated ahead of today's UTC date is clamped to today.
 *
 * `tools/deploy-pages.mjs` runs this before it stages an upload, so the file
 * that ships always matches the history it was built from.
 * `tests/sitemap.test.mjs` fails when the committed file disagrees with git.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const SITE = "https://ucdcsnlmodulepicker.pages.dev";

/**
 * The published pages, in sitemap order: URL, its own HTML file, the assets the
 * page loads, priority. Data feeds (modules.json) are deliberately absent: a
 * catalogue or timetable refresh is not an edit to the page.
 * `tests/sitemap.test.mjs` checks that every stylesheet and script a page's HTML
 * references is in its list, so this cannot drift from the markup.
 */
export const PAGES = [
  {
    loc: `${SITE}/`,
    source: "index.html",
    assets: [
      "glide-select.css",
      "jelly-radio.css",
      "analytics-chart.css",
      "rubber-segment.css",
      "squish-switch.css",
      "slide-commit.css",
      "swipe-row.css",
      "animated-counter.css",
      "comet-dial.css",
      "number-input.css",
      "time-undo.css",
      "stepper.css",
      "inline-menu.css",
      "switch-mode.css",
      "styles.css",
      "glide-select.js",
      "jelly-radio.js",
      "rubber-segment.js",
      "squish-switch.js",
      "slide-commit.js",
      "swipe-row.js",
      "animated-counter.js",
      "comet-dial.js",
      "number-input.js",
      "analytics-chart.js",
      "time-undo.js",
      "stepper.js",
      "inline-menu.js",
      "switch-mode.js",
      "state-machine.js",
      "app-machines.js",
      "best-plan.js",
      "app.js",
    ],
    priority: "1.0",
  },
  {
    loc: `${SITE}/about`,
    source: "about.html",
    assets: ["styles.css", "pages.css"],
    priority: "0.6",
  },
  {
    loc: `${SITE}/contact`,
    source: "contact.html",
    assets: ["styles.css", "pages.css"],
    priority: "0.6",
  },
  {
    loc: `${SITE}/privacy`,
    source: "privacy.html",
    assets: ["styles.css", "pages.css"],
    priority: "0.5",
  },
];

/** Every file a page depends on: its own HTML first, then its assets. */
export const sourcesOf = (page) => [page.source, ...(page.assets ?? [])];

/** Today as YYYY-MM-DD in UTC, so the clamp cannot depend on the machine's zone. */
export function todayIso(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

/** Committer date (YYYY-MM-DD) of the last commit that touched `file`, or "". */
export function lastCommitDate(root, file) {
  try {
    return execFileSync("git", ["log", "-1", "--find-renames", "--format=%cs", "--", file], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

/** The newest commit among a page's sources: `{date, file}`, or null if none. */
export function newestSource(root, page) {
  let newest = null;
  for (const file of sourcesOf(page)) {
    const date = lastCommitDate(root, file);
    if (date && (!newest || date > newest.date)) newest = { date, file };
  }
  return newest;
}

/**
 * One date per page: the newest commit across the page's own files. Pages with
 * no commit at all take the newest page date, so they share it.
 */
export function collectDates({ root = ROOT, pages = PAGES, today = todayIso() } = {}) {
  const dates = pages.map((page) => {
    const newest = newestSource(root, page);
    return { ...page, date: newest?.date ?? "", from: newest?.file ?? "", shared: false };
  });
  const newest = dates
    .map((page) => page.date)
    .filter(Boolean)
    .sort()
    .at(-1) ?? "";

  // Last resort when git has no history at all (for example an exported tree):
  // today, which is true at worst about the build and is never in the future.
  const fallback = newest || today;
  return dates.map((page) => {
    let date = page.date || fallback;
    const shared = !page.date;
    if (date > today) date = today;
    return { ...page, date, shared };
  });
}

/** The sitemap exactly as it should be committed and served. */
export function renderSitemap(pages) {
  const urls = pages
    .map(
      (page) => `  <url>
    <loc>${page.loc}</loc>
    <lastmod>${page.date}</lastmod>
    <priority>${page.priority}</priority>
  </url>`
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- Generated by tools/build-sitemap.mjs. Do not type these dates by hand: each
     <lastmod> is the newest commit date among the files that page loads (its
     HTML plus its stylesheets and scripts), so a change to app.js or styles.css
     moves every page that loads it. Pages without a commit of their own take the
     newest page date and share it. The .md aliases are
     deliberately absent - they are alternates of these URLs, advertised by Link
     headers and <link rel="alternate">, not separate destinations. -->
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
}

const normalise = (text) => text.replace(/\r\n/g, "\n");

function main(argv) {
  const mode = argv.includes("--check") ? "check" : argv.includes("--print") ? "print" : "write";
  const pages = collectDates();
  const next = renderSitemap(pages);
  const file = join(ROOT, "sitemap.xml");
  const current = readFileSync(file, "utf8");

  if (mode === "print" || mode === "check") {
    for (const page of pages) {
      const before = normalise(current).match(
        new RegExp(`<loc>${page.loc.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</loc>\\s*<lastmod>([^<]*)</lastmod>`)
      )?.[1];
      const mark = before === page.date ? "ok  " : "DIFF";
      const sources = sourcesOf(page).length;
      console.log(
        `${mark} ${page.loc}  ${before ?? "(none)"} -> ${page.date}  <- ${page.from} (newest of ${sources} file(s))` +
          (page.shared ? " (shared fallback)" : "")
      );
    }
  }

  if (mode === "check") {
    if (normalise(current) !== next) {
      console.error("sitemap.xml does not match the git dates. Run: node tools/build-sitemap.mjs");
      return 1;
    }
    console.log("sitemap.xml matches the git dates");
    return 0;
  }

  if (mode === "write") {
    writeFileSync(file, next, "utf8");
    console.log(`sitemap: wrote ${pages.length} page date(s) from git history to sitemap.xml`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
