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
 * `<link rel="stylesheet" href>` and `<script src>`, then everything those
 * scripts import - static `import`, `export ... from` and a literal `import()` -
 * followed to a depth limit and without revisiting a file, so a chain or a loop
 * cannot run away. A service worker's shell list is followed too, because those
 * files are loaded at run time and no page tag names them. A path the code
 * builds at run time cannot be read from a tag or an import, so each page names
 * its own in `built`, next to the page.
 * Dates come from `git log -1 --format=%cs -- <file>`, so no date is typed by
 * hand and a change to app.js or styles.css moves every page that loads it.
 *
 * A page with no commit of its own (a new page, or a shallow clone that has no
 * history for it) takes the newest date among the page files: the last commit
 * that changed any page or its assets. Pages that fall back share that one date.
 * A file a page loads that git has never seen is a hard error instead: it would
 * silently add no date.
 *
 * The date is an ISO 8601 calendar date (YYYY-MM-DD) and is never in the
 * future; a commit dated ahead of today's UTC date is clamped to today.
 *
 * A clone with no usable history - shallow, or a single commit - cannot date a
 * page: `git log` would answer with the deploy's own date for every file, and
 * every page would look changed on every deploy. Pages builds on exactly such a
 * clone. There the build keeps the dates already committed in sitemap.xml and
 * never writes new ones. If it cannot keep them (no sitemap.xml, or the file is
 * missing a page, has an extra page, a changed priority or a lastmod that is not
 * a date), it stops with a clear message: a wrong date is worse than no build.
 * A full clone is unaffected and recomputes as before.
 *
 * An empty source list, a page whose HTML cannot be read, a local script the
 * page loads but the repo does not have, or a loaded file git has no commit for
 * is a hard error: the build stops instead of writing a sitemap that has no date.
 *
 * `tools/deploy-pages.mjs` runs this before it stages an upload, so the file
 * that ships always matches the history it was built from.
 * `tests/sitemap.test.mjs` fails when the committed file disagrees with git.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import site from "../site.js";

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const SITE = site.SITE;

/**
 * The published pages, in sitemap order: URL, its own HTML file, the files it
 * loads through a path the code builds at run time, priority. They come from
 * the one page list in site.js; the HTML is still read for the rest of each
 * page's assets, so a new stylesheet or script cannot be forgotten.
 *
 * `built` names the files a page loads through a path no tag or import shows.
 * The home page registers `/sw.js?v=<version>` at run time and sw.js reads
 * site.js to build its shell, so both belong to the home page.
 *
 * Deliberately absent: modules.json and the `/.netlify/functions/*` endpoints.
 * app.js fetches both at run time, but they are data and server code, not the
 * page's own assets - a catalogue or timetable refresh is not an edit to the
 * page, and dating every page on a server edit would be a lie the other way.
 */
export const PAGES = site.PAGES.filter((page) => page.path !== null && page.priority).map(
  (page) => ({
    loc: `${SITE}${page.path}`,
    source: page.file,
    ...(page.built ? { built: page.built } : {}),
    priority: page.priority,
  })
);

/** How deep an import chain is followed before it stops. */
export const MAX_IMPORT_DEPTH = 8;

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

/**
 * The local files one script loads, in source order:
 *   - a static `import "./a.js"`, `import x from "./a.js"` or
 *     `export ... from "./a.js"`;
 *   - `import("./a.js")` with a literal path.
 * A computed path - `import(name)`, a template with a variable - cannot be
 * known here, so it is not guessed at; a page that builds a path names it in
 * `built` instead.
 */
export function scriptImportsIn(text, fromFile) {
  const files = [];
  const seen = new Set();
  const add = (spec) => {
    const target = localFile(fromFile, spec);
    if (target && !seen.has(target)) {
      seen.add(target);
      files.push(target);
    }
  };
  // `import ... from "x"`, `import "x"`, `export ... from "x"`. Requiring
  // whitespace after the keyword keeps `import(` and `import.meta` out.
  for (const [, spec] of text.matchAll(/\b(?:import|export)\s+(?:[^"'`;]*?\bfrom\s+)?["']([^"']+)["']/g)) {
    add(spec);
  }
  for (const [, spec] of text.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) add(spec);
  return files;
}

/** Static and literal dynamic import targets of one script in the repo. */
export function scriptImports(root, file) {
  return scriptImportsIn(readFileSync(join(root, file), "utf8"), file);
}

/**
 * The assets a service worker caches at install time, from its `SHELL = [...]`
 * list. Those files are loaded at run time, so no page tag names them; the list
 * itself is the load. Only same-origin .css/.js files are returned (the shell
 * also names the manifest and the icons, which are not page code).
 */
export function serviceWorkerShellIn(text, fromFile) {
  const block = text.match(/\bSHELL\s*=\s*\[([\s\S]*?)\]/);
  if (!block) return [];
  const files = [];
  const seen = new Set();
  for (const [, ref] of block[1].matchAll(/["'`]([^"'`]+)["'`]/g)) {
    const target = localFile(fromFile, ref);
    if (target && !seen.has(target)) {
      seen.add(target);
      files.push(target);
    }
  }
  return files;
}

/**
 * The full source list for one page: its HTML, the assets the HTML loads, the
 * files those assets import (to a depth limit, never twice), the service
 * worker's shell list, then the page's own `built` list.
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
  const queued = new Set();
  const queue = [];
  const add = (file) => {
    if (!file || seen.has(file)) return false;
    seen.add(file);
    files.push(file);
    return true;
  };
  // A script is read once, at the shallowest depth that reached it: the `seen`
  // set is the loop stop, and the depth limit is the second guard.
  const queueScript = (file, depth) => {
    if (!file || !file.endsWith(".js") || queued.has(file)) return;
    queued.add(file);
    queue.push({ file, depth });
  };

  for (const asset of assetsInHtml(html, page.source)) {
    add(asset);
    queueScript(asset, 0);
  }
  // The explicit list: paths the code builds at run time, which no tag and no
  // import names. Kept next to the page so nothing is guessed.
  for (const built of page.built ?? []) {
    add(built);
    queueScript(built, 0);
  }

  while (queue.length) {
    const { file, depth } = queue.shift();
    let text;
    try {
      text = readFileSync(join(root, file), "utf8");
    } catch {
      throw new Error(`sitemap: ${page.source} loads ${file}, but ${file} is not in the repo`);
    }
    if (depth < MAX_IMPORT_DEPTH) {
      for (const target of scriptImportsIn(text, file)) {
        if (add(target)) queueScript(target, depth + 1);
      }
    }
    // A service worker loads its shell itself, so its list is a load too.
    if (posix.basename(file) === "sw.js") {
      for (const target of serviceWorkerShellIn(text, file)) {
        if (add(target)) queueScript(target, depth + 1);
      }
    }
  }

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
      // A file the page loads that git has never seen would add no date and keep
      // an old one silently. The page's own HTML may be new (it takes the shared
      // fallback below); anything it loads must be tracked.
      if (!date && file !== page.source) {
        throw new Error(
          `sitemap: ${page.loc} loads ${file}, but git has no commit for it - commit it or stop loading it`
        );
      }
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

/**
 * What git history this clone holds. A shallow clone, or a clone with a single
 * commit, has none to date a page from: every file would answer with HEAD's
 * date. `reason` names the case for the message the build prints.
 */
export function gitHistory(root = ROOT) {
  const git = (args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  try {
    if (git(["rev-parse", "--is-shallow-repository"]) === "true") {
      return { usable: false, commits: 0, reason: "shallow clone" };
    }
    const commits = Number(git(["rev-list", "--count", "HEAD"]));
    if (!Number.isFinite(commits) || commits < 2) {
      return { usable: false, commits: Number.isFinite(commits) ? commits : 0, reason: "one commit" };
    }
    return { usable: true, commits, reason: "" };
  } catch {
    return { usable: false, commits: 0, reason: "no git" };
  }
}

/** The pages a sitemap lists, with their dates: what it claims to publish. */
function pageList(xml) {
  return [
    ...xml.matchAll(/<loc>([^<]*)<\/loc>\s*<lastmod>([^<]*)<\/lastmod>\s*<priority>([^<]*)<\/priority>/g),
  ].map((match) => ({ loc: match[1], lastmod: match[2], priority: match[3] }));
}

/**
 * What the build should do with sitemap.xml: recompute every date from git, or -
 * when this clone has no history - keep the file exactly as committed.
 * Throws instead of returning a file it cannot stand behind.
 */
export function sitemapPlan({ root = ROOT, pages = PAGES, today = todayIso() } = {}) {
  const history = gitHistory(root);
  const file = join(root, "sitemap.xml");
  let committed = null;
  try {
    committed = readFileSync(file, "utf8");
  } catch {
    committed = null;
  }

  if (history.usable) {
    const dates = collectDates({ root, pages, today });
    return { history, file, committed, dates, keep: false, text: renderSitemap(dates) };
  }

  if (committed === null) {
    throw new Error(
      `sitemap: this clone has no git history (${history.reason}), so no page can be dated, and sitemap.xml is missing - there is nothing to keep. Fetch the history with "git fetch --unshallow" or commit sitemap.xml.`
    );
  }

  // The kept file must describe the pages this build publishes. A page added,
  // removed or re-prioritised cannot be dated here, so it stops the build rather
  // than ship a file that is wrong in a new way.
  const listed = pageList(committed);
  const wanted = pages.map((page) => ({ loc: page.loc, priority: page.priority }));
  const has = (entry) => listed.some((item) => item.loc === entry.loc && item.priority === entry.priority);
  const missing = wanted.filter((entry) => !has(entry));
  const extra = listed.filter(
    (entry) => !wanted.some((page) => page.loc === entry.loc && page.priority === entry.priority)
  );
  const undated = listed.filter((entry) => !/^\d{4}-\d{2}-\d{2}$/.test(entry.lastmod));
  if (missing.length || extra.length || undated.length) {
    const what = missing.length
      ? `no date for ${missing.map((entry) => entry.loc).join(", ")}`
      : extra.length
        ? `an entry for ${extra.map((entry) => entry.loc).join(", ")}, which is no longer a page`
        : `an entry without a valid date (${undated.map((entry) => entry.loc).join(", ")})`;
    throw new Error(
      `sitemap: this clone has no git history (${history.reason}), so the dates cannot be worked out, and the committed sitemap.xml cannot stand in: it has ${what}. Fetch the history with "git fetch --unshallow", then run this again.`
    );
  }

  return { history, file, committed, dates: [], keep: true, text: committed };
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
     list is read from the page's HTML (stylesheets and scripts), then everything
     those scripts import (static import, export ... from, a literal import()) and
     a service worker's shell list, plus each page's own 'built' list for a path
     the code builds at run time. So a change to app.js or styles.css moves every
     page that loads it. Pages without a commit of their own take the newest page
     date and share it. The .md aliases are deliberately absent - they are
     alternates of these URLs, advertised by Link headers and
     <link rel="alternate">, not separate destinations. -->
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
}

const normalise = (text) => text.replace(/\r\n/g, "\n");

export function main(argv, { root = ROOT, pages = PAGES } = {}) {
  const mode = argv.includes("--check") ? "check" : argv.includes("--print") ? "print" : "write";
  const plan = sitemapPlan({ root, pages });
  const current = normalise(plan.committed ?? "");

  if (plan.keep) {
    const kept = pageList(current);
    if (mode === "print") {
      for (const entry of kept) {
        console.log(`kept ${entry.loc}  ${entry.lastmod}  (no git history: ${plan.history.reason})`);
      }
    }
    if (mode === "check") {
      console.log(
        `sitemap.xml kept as committed: this clone has no git history (${plan.history.reason}), so the dates cannot be checked against git`
      );
    }
    if (mode === "write") {
      console.log(
        `sitemap: this clone has no git history (${plan.history.reason}); kept the ${kept.length} date(s) already in sitemap.xml instead of writing the deploy date`
      );
    }
    return 0;
  }

  if (mode === "print" || mode === "check") {
    for (const page of plan.dates) {
      const before = current.match(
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
    if (current !== normalise(plan.text)) {
      console.error("sitemap.xml does not match the git dates. Run: node tools/build-sitemap.mjs");
      return 1;
    }
    console.log("sitemap.xml matches the git dates");
    return 0;
  }

  if (mode === "write") {
    writeFileSync(plan.file, plan.text, "utf8");
    console.log(`sitemap: wrote ${plan.dates.length} page date(s) from git history to sitemap.xml`);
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
