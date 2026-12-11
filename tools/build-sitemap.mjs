#!/usr/bin/env node
/**
 * Write sitemap.xml from git history.
 *
 *   node tools/build-sitemap.mjs           rewrite sitemap.xml
 *   node tools/build-sitemap.mjs --check   exit 1 if sitemap.xml is out of date
 *   node tools/build-sitemap.mjs --print   print the date computed for each page
 *
 * Each <lastmod> is the newest committer date among the files that page really
 * loads. That list is read from the page's own HTML, not typed here: every
 * `<link rel="stylesheet" href>` and `<script src>`, plus one level of static
 * `import` inside each of those scripts, plus the page's own HTML file. The home
 * page adds sw.js, because the service worker decides what a visitor gets.
 * Dates come from `git log -1 --format=%cs -- <file>`, so no date is typed by
 * hand and a change to app.js or styles.css moves every page that loads it.
 *
 * A page with no commit of its own (a new page, or a shallow clone that has no
 * history for it) takes the newest date among the page files: the last commit
 * that changed any page or its assets. Pages that fall back share that one date.
 *
 * The date is an ISO 8601 calendar date (YYYY-MM-DD) and is never in the
 * future; a commit dated ahead of today's UTC date is clamped to today.
 *
 * An empty source list, a page whose HTML cannot be read, or a local script the
 * page loads but the repo does not have is a hard error: the build stops instead
 * of writing a sitemap that has no date.
 *
 * `tools/deploy-pages.mjs` runs this before it stages an upload, so the file
 * that ships always matches the history it was built from.
 * `tests/sitemap.test.mjs` fails when the committed file disagrees with git.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const SITE = "https://ucdcsnlmodulepicker.pages.dev";

/**
 * The published pages, in sitemap order: URL, its own HTML file, extra files the
 * HTML does not name, priority. Everything else is read from the HTML.
 * Data feeds (modules.json) stay out on purpose: a catalogue or timetable
 * refresh is not an edit to the page.
 */
export const PAGES = [
  { loc: `${SITE}/`, source: "index.html", extra: ["sw.js"], priority: "1.0" },
  { loc: `${SITE}/about`, source: "about.html", priority: "0.6" },
  { loc: `${SITE}/contact`, source: "contact.html", priority: "0.6" },
  { loc: `${SITE}/privacy`, source: "privacy.html", priority: "0.5" },
];

/** The value of one attribute in a tag, or "". Handles single and double quotes. */
function attr(tag, name) {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
  return match ? (match[1] ?? match[2]) : "";
}

/**
 * The same-origin .css or .js file a reference points at, as a repo-relative
 * path, or "" for anything else (a CDN, a font, a data URL, a missing path).
 */
export function localFile(fromFile, ref) {
  if (!ref || /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(ref)) return "";
  if (/^(?:data|mailto|tel|blob):/i.test(ref)) return "";
  const clean = ref.split(/[?#]/)[0].replace(/\\/g, "/").trim();
  if (!clean) return "";
  const base = clean.startsWith("/") ? "" : posix.dirname(fromFile);
  const path = posix.normalize(posix.join(base, clean.replace(/^\/+/, "")));
  if (path.startsWith("..")) return "";
  return /\.(?:css|js)$/i.test(path) ? path : "";
}

/** Every stylesheet and script the page's HTML loads, in document order. */
export function assetsInHtml(html, pageFile = "index.html") {
  const files = [];
  const seen = new Set();
  const add = (ref) => {
    const file = localFile(pageFile, ref);
    if (file && !seen.has(file)) {
      seen.add(file);
      files.push(file);
    }
  };
  for (const [tag] of html.matchAll(/<(?:link|script)\b[^>]*>/gi)) {
    if (/^<link\b/i.test(tag)) {
      if (!/\bstylesheet\b/i.test(attr(tag, "rel"))) continue;
      add(attr(tag, "href"));
    } else {
      add(attr(tag, "src"));
    }
  }
  return files;
}

/** Static `import` targets of one script: `import "./a.js"` and `import x from "./a.js"`. */
export function scriptImports(root, file) {
  const text = readFileSync(join(root, file), "utf8");
  const files = [];
  const seen = new Set();
  for (const [, spec] of text.matchAll(/\bimport\s+(?:[^"'`;()]*?\bfrom\s+)?["']([^"']+)["']/g)) {
    const target = localFile(file, spec);
    if (target && !seen.has(target)) {
      seen.add(target);
      files.push(target);
    }
  }
  return files;
}

/**
 * The full source list for one page: its HTML, the assets the HTML loads, the
 * scripts those assets import, then anything in `page.extra`.
 * Throws rather than return an empty list or skip a file the repo does not have.
 */
export function pageSources(page, { root = ROOT } = {}) {
  let html;
  try {
    html = readFileSync(join(root, page.source), "utf8");
  } catch {
    throw new Error(`sitemap: cannot read ${page.source} for ${page.loc}, so it has no date`);
  }

  const files = [page.source];
  const seen = new Set(files);
  const add = (file) => {
    if (file && !seen.has(file)) {
      seen.add(file);
      files.push(file);
    }
  };

  for (const asset of assetsInHtml(html, page.source)) {
    add(asset);
    if (!asset.endsWith(".js")) continue;
    let imported;
    try {
      imported = scriptImports(root, asset);
    } catch {
      throw new Error(`sitemap: ${page.source} loads ${asset}, but ${asset} is not in the repo`);
    }
    imported.forEach(add);
  }
  for (const extra of page.extra ?? []) add(extra);

  if (!files.length) throw new Error(`sitemap: no source files for ${page.loc}, so it has no date`);
  return files;
}

/** The list the build uses for a page: the given one, or a fresh read of the HTML. */
export const sourcesOf = (page, { root = ROOT } = {}) =>
  page.sources ?? pageSources(page, { root });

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

/**
 * One date per page: the newest commit across the files that page loads. Pages
 * with no commit at all take the newest page date, so they share it.
 */
export function collectDates({ root = ROOT, pages = PAGES, today = todayIso() } = {}) {
  const dates = pages.map((page) => {
    const sources = pageSources(page, { root });
    let newest = null;
    for (const file of sources) {
      const date = lastCommitDate(root, file);
      if (date && (!newest || date > newest.date)) newest = { date, file };
    }
    return { ...page, sources, date: newest?.date ?? "", from: newest?.file ?? "", shared: false };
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
    .map((page) => {
      if (!page.date) throw new Error(`sitemap: no date for ${page.loc}`);
      return `  <url>
    <loc>${page.loc}</loc>
    <lastmod>${page.date}</lastmod>
    <priority>${page.priority}</priority>
  </url>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- Generated by tools/build-sitemap.mjs. Do not type these dates by hand: each
     <lastmod> is the newest commit date among the files that page loads. The
     list is read from the page's HTML (stylesheets, scripts and one level of
     import, plus sw.js on the home page), so a change to app.js or styles.css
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
      console.log(
        `${mark} ${page.loc}  ${before ?? "(none)"} -> ${page.date}  <- ${page.from} (newest of ${page.sources.length} file(s))` +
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
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
