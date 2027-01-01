/**
 * Agent-surface tests for CSNL Module Picker.
 *
 *   node --test tests/agent-surface.test.mjs
 *
 * The router takes `env` as an argument, so the ASSETS stub below exercises the
 * real negotiation, alias, redirect and 404 contract without Wrangler or UCD.
 * Everything else here reads the files that actually get uploaded - metadata,
 * trust pages, sitemap, llms.txt, robots.txt and the social card - so a change
 * that would only fail in production fails here instead.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import {
  ABOUT_MARKDOWN,
  CONTACT_MARKDOWN,
  DOCUMENTS,
  HOME_MARKDOWN,
  HTML_ALIASES,
  MARKDOWN_ALIASES,
  PRIVACY_MARKDOWN,
  markdownResponse,
  mergeVary,
  negotiate,
  notFoundMarkdown,
} from "../functions/_agent-docs.js";
import router, { ROUTES } from "../functions/_router.js";
import site from "../site.js";

const ROOT = new URL("../", import.meta.url);
const SITE = "https://ucdcsnlmodulepicker.pages.dev";

const read = (name) => readFile(new URL(name, ROOT), "utf8");

/** Text a crawler sees, with scripts, styles and tags removed. */
function visibleText(html) {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const HTML_PAGE = (title, extra = "") =>
  new Response(
    `<!doctype html><html lang="en"><body><h1>${title}</h1>${extra}</body></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8" } }
  );

const NOT_FOUND_PAGE = '<!doctype html><html lang="en"><body><h1>Page not found</h1></body></html>';

/** The assets layer, deliberately resolving `/about` itself but not `/contact`,
 *  so both the direct hit and the `.html` fallback are covered. */
function assetsStub() {
  return {
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/" || path === "/index.html") return HTML_PAGE("CSNL Module Picker");
      if (path === "/about.html") return HTML_PAGE("About");
      if (path === "/contact") return HTML_PAGE("Contact");
      if (path === "/privacy.html") return HTML_PAGE("Privacy");
      // Pages resolves `/404` to 404.html with a 200 status; the router must
      // turn that into a real 404.
      if (path === "/404") {
        return new Response(NOT_FOUND_PAGE, {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }
      if (path === "/llms.txt") {
        return new Response("# CSNL Module Picker\n", {
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }
      return new Response(NOT_FOUND_PAGE, {
        status: 404,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    },
  };
}

const env = {
  ASSETS: assetsStub(),
  STORE_KV: {
    async get() {
      return null;
    },
    async put() {},
  },
};

const ctx = { waitUntil() {} };

const get = (path, accept, method = "GET") => {
  const headers = accept === undefined ? {} : { Accept: accept };
  return router.fetch(new Request(`${SITE}${path}`, { method, headers }), env, ctx);
};

/* ----------------------------------------------------------- negotiation */

test("negotiation keeps browsers and wildcards on HTML", () => {
  assert.equal(negotiate(null), "html");
  assert.equal(negotiate(""), "html");
  assert.equal(negotiate("*/*"), "html");
  assert.equal(negotiate("text/html,*/*;q=0.8"), "html");
  assert.equal(
    negotiate("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"),
    "html"
  );
  assert.equal(negotiate("text/markdown"), "markdown");
  assert.equal(negotiate("text/markdown, text/html;q=0.5"), "markdown");
  // Equal quality: an agent that names Markdown at all gets Markdown.
  assert.equal(negotiate("text/html, text/markdown"), "markdown");
  assert.equal(negotiate("text/html;q=1, text/markdown;q=0.8"), "html");
  assert.equal(negotiate("text/markdown;q=0.9, text/html;q=0.9"), "markdown");
  assert.equal(negotiate("application/pdf"), "not-acceptable");
  assert.equal(negotiate("text/markdown;q=0"), "not-acceptable");
});

test("negotiation on the homepage returns Markdown with Vary", async () => {
  const response = await get("/", "text/markdown");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Content-Type"), /^text\/markdown; charset=utf-8$/);
  assert.equal(response.headers.get("Vary"), "Accept");
  const body = await response.text();
  assert.ok(body.startsWith("# CSNL Module Picker"), body.slice(0, 60));
  assert.ok(body.includes("## When to use this"));
  assert.ok(body.length > 1500, `body too short: ${body.length}`);
});

test("negotiation on the homepage keeps HTML for browsers", async () => {
  const response = await get("/", "text/html,application/xhtml+xml,*/*;q=0.8");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Content-Type"), /^text\/html/);
  assert.match(response.headers.get("Vary"), /\bAccept\b/);
  assert.match(response.headers.get("Link") || "", /<\/index\.md>; rel="alternate"/);
  assert.match(response.headers.get("Link") || "", /llms\.txt/);
});

test("HEAD returns the Markdown type with no body", async () => {
  const response = await get("/", "text/markdown", "HEAD");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Content-Type"), /^text\/markdown/);
  assert.equal(await response.text(), "");
});

test("an unacceptable Accept is answered 406 as Markdown", async () => {
  const response = await get("/", "application/pdf");
  assert.equal(response.status, 406);
  assert.match(response.headers.get("Content-Type"), /^text\/markdown/);
  assert.match(await response.text(), /Not acceptable/);
});

/* --------------------------------------------------------------- aliases */

test("every .md alias returns Markdown without negotiation", async () => {
  for (const [path, document] of MARKDOWN_ALIASES) {
    const response = await get(path, "text/html");
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get("Content-Type"), /^text\/markdown/, path);
    assert.equal(await response.text(), document, path);
  }
});

test("the trust pages negotiate Markdown and serve HTML", async () => {
  for (const path of ["/about", "/contact", "/privacy"]) {
    const markdown = await get(path, "text/markdown");
    assert.equal(markdown.status, 200, path);
    assert.match(markdown.headers.get("Content-Type"), /^text\/markdown/, path);
    assert.ok((await markdown.text()).length > 500, path);

    const html = await get(path, "text/html");
    assert.equal(html.status, 200, path);
    assert.match(html.headers.get("Content-Type"), /^text\/html/, path);
    assert.equal(html.headers.get("Vary"), "Accept", path);
  }
});

test("the .html files redirect to their clean URL", async () => {
  for (const [alias, canonical] of HTML_ALIASES) {
    const response = await get(alias, "text/html");
    assert.equal(response.status, 308, alias);
    assert.equal(new URL(response.headers.get("Location")).pathname, canonical, alias);
  }
});

/* ------------------------------------------------------------------- 404 */

test("a missing path asked for Markdown returns 404 with a Markdown body", async () => {
  const response = await get("/__ora-404-probe-caf7e05q", "text/markdown");
  assert.equal(response.status, 404);
  assert.match(response.headers.get("Content-Type"), /^text\/markdown; charset=utf-8$/);
  assert.equal(response.headers.get("Vary"), "Accept");
  const body = await response.text();
  assert.ok(body.length > 60, `too short: ${body.length}`);
  assert.match(body, /__ora-404-probe-caf7e05q/);
  assert.match(body, /Page not found/);
  assert.match(body, /sitemap\.xml/);
  assert.match(body, /llms\.txt/);
  assert.doesNotMatch(body, /<html/i);
});

test("a missing path for a browser keeps the HTML 404", async () => {
  const response = await get("/__ora-404-probe-caf7e05q", "text/html");
  assert.equal(response.status, 404);
  assert.match(response.headers.get("Content-Type"), /^text\/html/);
  assert.equal(await response.text(), NOT_FOUND_PAGE);
});

test("the /404 address returns HTTP 404 with the real not-found page", async () => {
  const notFoundHtml = await read("404.html");
  const pageEnv = {
    ...env,
    ASSETS: {
      async fetch(request) {
        if (new URL(request.url).pathname === "/404") {
          return new Response(notFoundHtml, {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          });
        }
        return env.ASSETS.fetch(request);
      },
    },
  };
  const response = await router.fetch(
    new Request(`${SITE}/404`, { headers: { Accept: "text/html" } }),
    pageEnv,
    ctx
  );
  assert.equal(response.status, 404);
  assert.match(response.headers.get("Content-Type"), /^text\/html/);
  assert.equal(response.headers.get("Vary"), "Accept");
  const body = await response.text();
  assert.equal(body, notFoundHtml);
  assert.match(body, /That page does not exist/);
  assert.match(body, /noindex/);

  const markdown = await router.fetch(
    new Request(`${SITE}/404`, { headers: { Accept: "text/markdown" } }),
    pageEnv,
    ctx
  );
  assert.equal(markdown.status, 404);
  assert.match(markdown.headers.get("Content-Type"), /^text\/markdown/);
  assert.match(await markdown.text(), /^# Page not found/);
});

test("the 404 body is safe when the path contains backticks", () => {
  assert.match(notFoundMarkdown("/a`b"), /a'b/);
});

/* --------------------------------------------------------------- routing */

test("the JSON endpoints still route past the agent layer", async () => {
  const response = await get("/.netlify/functions/timetable", "text/html");
  assert.equal(response.status, 400);
  assert.match(response.headers.get("Content-Type"), /^application\/json/);
  assert.match(await response.text(), /No module codes supplied/);
});

test("the markdown helper merges Vary instead of replacing it", () => {
  const headers = new Headers({ Vary: "Accept-Encoding" });
  mergeVary(headers);
  assert.equal(headers.get("Vary"), "Accept-Encoding, Accept");
  mergeVary(headers);
  assert.equal(headers.get("Vary"), "Accept-Encoding, Accept");
  const wildcard = new Headers({ Vary: "*" });
  mergeVary(wildcard);
  assert.equal(wildcard.get("Vary"), "*");
});

test("markdownResponse strips the body on HEAD", async () => {
  const response = markdownResponse("# hi\n", 200, "HEAD");
  assert.equal(await response.text(), "");
});

/* ------------------------------------------------------------------ docs */

test("the documents describe endpoints that exist in the router", async () => {
  const llms = await read("llms.txt");
  for (const route of site.ROUTES.filter((entry) => entry.public)) {
    const endpoint = route.path;
    assert.equal(typeof ROUTES[endpoint].handler, "function", `router is missing ${endpoint}`);
    assert.ok(HOME_MARKDOWN.includes(endpoint), `home Markdown is missing ${endpoint}`);
    assert.ok(llms.includes(endpoint), `llms.txt is missing ${endpoint}`);
  }
  assert.ok(HOME_MARKDOWN.includes("## When to use this"));
  assert.ok(llms.includes("## When to use this"));
});

test("each document is substantial and internally consistent", () => {
  for (const [path, doc] of DOCUMENTS) {
    assert.ok(doc.markdown.length > 500, path);
    assert.ok(doc.markdown.startsWith("# "), path);
    assert.equal(MARKDOWN_ALIASES.get(doc.alternate), doc.markdown, path);
  }
  for (const doc of [ABOUT_MARKDOWN, CONTACT_MARKDOWN, PRIVACY_MARKDOWN]) {
    assert.match(doc, /soni\.soni\.parth@gmail\.com/);
  }
});

/* -------------------------------------------------------------- metadata */

test("the homepage carries every metadata signal an agent checks", async () => {
  const html = await read("index.html");
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<link rel="canonical" href="https:\/\/ucdcsnlmodulepicker\.pages\.dev\/" \/>/);
  assert.match(html, /<meta property="og:type" content="website" \/>/);
  assert.match(html, /<meta property="og:image" content="https:\/\/ucdcsnlmodulepicker\.pages\.dev\/og-image\.png" \/>/);
  assert.match(html, /<meta property="og:image:width" content="1200" \/>/);
  assert.match(html, /<meta property="og:image:height" content="630" \/>/);
  assert.match(html, /<meta property="og:site_name" content="CSNL Module Picker" \/>/);
  assert.match(html, /<meta property="og:url" content="https:\/\/ucdcsnlmodulepicker\.pages\.dev\/" \/>/);
  assert.match(html, /<meta name="twitter:card" content="summary_large_image" \/>/);
  assert.match(html, /<link rel="alternate" type="text\/markdown" href="\/index\.md" \/>/);
  assert.match(html, /<title>CSNL Module Picker - UCD CS Timetable Builder<\/title>/);
});

test("every indexable page has one unique title, description, H1, self canonical and no noindex", async () => {
  const pages = [
    ["index.html", `${SITE}/`],
    ["about.html", `${SITE}/about`],
    ["contact.html", `${SITE}/contact`],
    ["privacy.html", `${SITE}/privacy`],
  ];
  const titles = new Set();
  const descriptions = new Set();
  const sitemap = await read("sitemap.xml");
  const robots = await read("robots.txt");
  assert.doesNotMatch(robots, /^Disallow:\s*\/\s*$/m, "robots.txt must allow the site");
  for (const [file, canonical] of pages) {
    const html = await read(file);
    const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]?.replace(/\s+/g, " ").trim() || "";
    const metas = [...html.matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]);
    const descTag = metas.find((tag) => /name="description"/i.test(tag)) || "";
    const desc = (descTag.match(/content="([^"]*)"/i) || [])[1]?.replace(/\s+/g, " ").trim() || "";
    const robotsMeta = metas.find((tag) => /name="robots"/i.test(tag)) || "";
    const h1s = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)]
      .map((m) => m[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim())
      .filter(Boolean);
    assert.ok(title.length >= 15, `${file} needs a real title`);
    assert.ok(desc.length >= 50 && desc.length <= 160, `${file} description length ${desc.length} should fit a search snippet`);
    assert.ok(!titles.has(title), `${file} title is duplicated`);
    assert.ok(!descriptions.has(desc), `${file} description is duplicated`);
    titles.add(title);
    descriptions.add(desc);
    assert.equal(h1s.length, 1, `${file} must have exactly one non-empty H1`);
    assert.ok(html.includes(`<link rel="canonical" href="${canonical}" />`), `${file} must self-canonicalise`);
    assert.ok(sitemap.includes(`<loc>${canonical}</loc>`), `${file} canonical must be in sitemap.xml`);
    assert.ok(!/noindex/i.test(robotsMeta), `${file} must be indexable`);
  }
  const notFound = await read("404.html");
  assert.match(notFound, /<meta name="robots" content="noindex/i, "404 must stay out of the index");
});

test("the homepage has real server-rendered text about the picker and its modules", async () => {
  const html = await read("index.html");
  const catalogue = JSON.parse(await read("modules.json"));
  const start = html.indexOf('id="how-it-works"');
  assert.ok(start > 0, "index.html must carry the static how-it-works section");
  const end = html.indexOf("</section>", start);
  assert.ok(end > start, "the how-it-works section must close");
  const raw = html.slice(start, end);
  const guide = visibleText(raw);

  // The guide is in the HTML itself, not in a script-rendered template.
  assert.ok(guide.length >= 700, `how-it-works has only ${guide.length} characters of text`);
  assert.ok(visibleText(html).length >= 950, "the home page still has too little HTML text");
  assert.match(guide, /General Reference Timetable/, "the guide must name the timetable source");
  assert.match(guide, /cannot register you for modules/i, "the guide must say it cannot register you");
  assert.equal((html.match(/Independent, not UCD/g) || []).length, 1, "the page must say it is independent once");
  assert.match(guide, /localStorage/, "the guide must explain where selections are kept");

  // Every stream in the committed catalogue is named.
  for (const theme of catalogue) {
    assert.ok(guide.includes(theme.theme), `the guide must name the ${theme.theme} stream`);
  }

  // Every module fact in the guide must match the committed module list.
  const byCode = new Map();
  for (const theme of catalogue) {
    for (const course of theme.courses) {
      const match = /\(([A-Z0-9]+)\)$/.exec(course.name);
      if (match) byCode.set(match[1], { ...course, theme: theme.theme });
    }
  }
  const facts = [...raw.matchAll(/<li data-module="([A-Z0-9]+)">([\s\S]*?)<\/li>/g)];
  assert.ok(facts.length >= 5, "the guide needs real module examples from the catalogue");
  for (const [, code, inner] of facts) {
    const course = byCode.get(code);
    assert.ok(course, `${code} in the guide is not in modules.json`);
    const fact = visibleText(inner);
    assert.ok(fact.includes(course.name), `${code} title must match modules.json`);
    assert.ok(fact.includes(course.theme), `${code} stream must match modules.json`);
    assert.match(fact, new RegExp(`\\b${course.credits} credits\\b`), `${code} credits must match modules.json`);
    assert.ok(fact.includes(course.kind), `${code} kind must match modules.json`);
    const semester =
      course.semester === "1" ? "Semester 1" : course.semester === "2" ? "Semester 2" : "Semesters 1 and 2";
    assert.ok(fact.includes(semester), `${code} semester must match modules.json`);
  }

  // Without scripting the loader must not cover the static page.
  const css = await read("styles.css");
  assert.match(css, /@media \(scripting: none\)\s*\{\s*\.boot-screen\s*\{\s*display:\s*none;/);
});

test("the homepage JSON-LD is valid and complete", async () => {
  const html = await read("index.html");
  const match = html.match(
    /<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/
  );
  assert.ok(match, "no JSON-LD block");
  const data = JSON.parse(match[1]);
  assert.equal(data["@context"], "https://schema.org");

  const nodes = data["@graph"];
  assert.ok(Array.isArray(nodes));

  const organization = nodes.find((node) => node["@type"] === "Organization");
  const website = nodes.find((node) => node["@type"] === "WebSite");
  const app = nodes.find((node) => node["@type"] === "SoftwareApplication");
  assert.ok(organization, "Organization missing");
  assert.ok(website, "WebSite missing");
  assert.ok(app, "SoftwareApplication missing");

  assert.equal(app.name, "CSNL Module Picker");
  assert.equal(app.url, `${SITE}/`);
  assert.ok(app.description.length > 40);
  assert.equal(app.applicationCategory, "EducationalApplication");
  assert.equal(app.isAccessibleForFree, true);
  // browserRequirements is a WebApplication property, so Schema.org's validator
  // reports it as an unknown field on SoftwareApplication.
  assert.ok(!("browserRequirements" in app), "browserRequirements is not valid on SoftwareApplication");
  assert.equal(app.offers.price, "0");

  assert.equal(organization.contactPoint["@type"], "ContactPoint");
  assert.match(organization.contactPoint.email, /@/);
  assert.ok(organization.contactPoint.contactType);
  assert.equal(organization.address["@type"], "PostalAddress");
  assert.ok(organization.address.addressCountry);
  assert.ok(organization.address.addressLocality);
  assert.ok(organization.sameAs.length >= 1);
});

test("the social card is a 1200x630 PNG", async () => {
  const png = await readFile(new URL("og-image.png", ROOT));
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 630);
  assert.ok(png.length > 20000, `card looks empty: ${png.length} bytes`);
});

/* ------------------------------------------------------------- analytics */

const BEACON_TOKEN = "8a9b7c164ec8444ab8e307624eebc57e";
const BEACON =
  "<!-- Cloudflare Web Analytics --><script type='module' src='https://static.cloudflareinsights.com/beacon.min.js' data-cf-beacon='{\"token\": \"" +
  BEACON_TOKEN +
  "\"}'></script><!-- End Cloudflare Web Analytics -->";

test("every HTML page carries the analytics beacon once, inside the head", async () => {
  const { readdir } = await import("node:fs/promises");
  const pages = (await readdir(ROOT)).filter((name) => name.endsWith(".html"));
  assert.ok(pages.length >= 5, `expected the five published pages, found ${pages.join(", ")}`);
  for (const file of pages) {
    const html = await read(file);
    const head = html.slice(0, html.indexOf("</head>"));
    assert.equal(
      html.split("data-cf-beacon").length - 1,
      1,
      `${file} must carry the beacon exactly once`
    );
    if (file === "index.html") {
      // The home page carries the same beacon markup, but app.js starts it
      // after the loader clears so it does not delay first paint.
      assert.ok(head.includes("data-defer-analytics"), `${file}: beacon is missing its deferred marker`);
      assert.ok(head.includes("https://static.cloudflareinsights.com/beacon.min.js"), `${file}: beacon is missing from <head>`);
      assert.ok(head.includes(`data-cf-beacon='{"token": "${BEACON_TOKEN}"}'`), `${file}: beacon token is missing`);
    } else {
      assert.ok(head.includes(BEACON), `${file}: beacon is missing from <head>`);
    }
  }
});

test("the CSP allows the beacon script and the endpoint it posts to", async () => {
  const headers = await read("_headers");
  const csp = (headers.match(/Content-Security-Policy:\s*([^\r\n]+)/) || [])[1];
  assert.ok(csp, "no Content-Security-Policy in _headers");
  assert.match(csp, /script-src [^;]*https:\/\/static\.cloudflareinsights\.com/, csp);
  assert.match(csp, /connect-src [^;]*https:\/\/cloudflareinsights\.com/, csp);
  assert.ok(!/unsafe-inline/.test(csp), "the policy must not need 'unsafe-inline'");
});

test("the privacy page, its Markdown copy and llms.txt describe the page-view count", async () => {
  const html = await read("privacy.html");
  const llms = await read("llms.txt");
  for (const [name, text] of [
    ["privacy.html", html],
    ["privacy.md", PRIVACY_MARKDOWN],
    ["llms.txt", llms],
  ]) {
    assert.match(text, /Cloudflare Web Analytics/, `${name} must name Cloudflare Web Analytics`);
    assert.match(text, /cookieless/i, `${name} must say the count is cookieless`);
    assert.doesNotMatch(text, /no analytics(?! cookies)/i, `${name} must not claim there is no analytics`);
  }
  assert.ok(html.includes("Last updated: 17 December 2026"));
  assert.match(PRIVACY_MARKDOWN, /Last updated: 17 December 2026\./);
});

/* ------------------------------------------------------- trust and files */

test("the trust pages carry real content and navigation", async () => {
  for (const [file, canonical, markdownAlias] of [
    ["about.html", `${SITE}/about`, "/about.md"],
    ["contact.html", `${SITE}/contact`, "/contact.md"],
    ["privacy.html", `${SITE}/privacy`, "/privacy.md"],
  ]) {
    const html = await read(file);
    assert.match(html, /<html lang="en">/, file);
    assert.ok(html.includes(`<link rel="canonical" href="${canonical}" />`), file);
    assert.ok(html.includes(`<link rel="alternate" type="text/markdown" href="${markdownAlias}" />`), file);
    assert.ok(html.includes('name="description"'), file);
    assert.ok(html.includes('property="og:image"'), file);
    assert.ok(visibleText(html).length >= 500, `${file} has too little text`);

    // Every trust page links the other two, so none is a dead end.
    for (const other of ["/about", "/contact", "/privacy"]) {
      assert.ok(html.includes(`href="${other}"`), `${file} does not link ${other}`);
    }
    assert.doesNotMatch(html, /\sstyle="/, file);
  }
});

test("the 404 page is real and points at the machine-readable files", async () => {
  const html = await read("404.html");
  assert.ok(visibleText(html).length > 300);
  assert.ok(html.includes('href="/sitemap.xml"'));
  assert.ok(html.includes('href="/llms.txt"'));
  assert.match(html, /noindex/);
});

test("the sitemap lists every published page", async () => {
  const sitemap = await read("sitemap.xml");
  const locations = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
  assert.deepEqual(locations.sort(), [
    `${SITE}/`,
    `${SITE}/about`,
    `${SITE}/contact`,
    `${SITE}/privacy`,
  ].sort());
  for (const html of ["about.html", "contact.html", "privacy.html"]) {
    const canonical = (await read(html)).match(/rel="canonical" href="([^"]+)"/)[1];
    assert.ok(locations.includes(canonical), `${html} canonical is not in the sitemap`);
  }
});

test("the security header set and installable manifest match the live pages", async () => {
  const rules = await read("_headers");
  for (const [name, value] of [
    ["Content-Security-Policy", /default-src 'self'; script-src 'self' https:\/\/static\.cloudflareinsights\.com; style-src 'self';/],
    ["X-Content-Type-Options", /nosniff/],
    ["Strict-Transport-Security", /max-age=31536000; includeSubDomains/],
    ["X-Frame-Options", /SAMEORIGIN/],
    ["Referrer-Policy", /strict-origin-when-cross-origin/],
    ["Permissions-Policy", /camera=\(\), microphone=\(\), geolocation=\(\), payment=\(\)/],
  ]) {
    const line = rules.split("\n").find((l) => l.trim().startsWith(`${name}:`)) || "";
    assert.match(line, value, `_headers must carry ${name}`);
  }
  const manifest = JSON.parse(await read("manifest.webmanifest"));
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.theme_color, "#101512");
  assert.equal(manifest.background_color, "#101512");
  for (const icon of ["icon.svg", "icon-192.png", "icon-512.png"]) {
    assert.ok(manifest.icons.some((i) => i.src === icon), `manifest lists ${icon}`);
    const bytes = await readFile(new URL(icon, ROOT));
    assert.ok(bytes.length > 100, `${icon} exists`);
  }
});

test("robots.txt and the machine-readable files agree on the sitemap", async () => {
  const robots = await read("robots.txt");
  assert.match(robots, /Sitemap: https:\/\/ucdcsnlmodulepicker\.pages\.dev\/sitemap\.xml/);
  assert.match(robots, /User-agent: \*/);
  const llms = await read("llms.txt");
  assert.ok(llms.startsWith("# CSNL Module Picker"));
  assert.ok(llms.includes("> "), "llms.txt needs the summary blockquote");
  assert.ok(llms.includes(`${SITE}/sitemap.xml`));
});

/**
 * The headers Cloudflare Pages sends for one path: every matching rule applies,
 * repeated headers are joined with a comma, and `! Name` removes what earlier
 * rules added.
 */
function headersFor(text, pathname) {
  const rules = [];
  let current = null;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (!line.startsWith(" ") && !line.startsWith("\t")) {
      current = { pattern: trimmed, headers: [] };
      rules.push(current);
      continue;
    }
    if (!current) continue;
    if (trimmed.startsWith("! ")) {
      current.headers.push({ name: trimmed.slice(2).trim(), detach: true });
      continue;
    }
    const index = trimmed.indexOf(":");
    if (index > 0) {
      current.headers.push({ name: trimmed.slice(0, index), value: trimmed.slice(index + 1).trim() });
    }
  }
  const hits = (pattern) => {
    if (pattern === "/*") return true;
    if (pattern.endsWith("/*")) return pathname.startsWith(pattern.slice(0, -1));
    if (pattern.includes("*")) {
      const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
      return new RegExp(`^${escaped}$`).test(pathname);
    }
    return pattern === pathname;
  };
  const headers = {};
  for (const rule of rules) {
    if (!hits(rule.pattern)) continue;
    for (const header of rule.headers) {
      const key = header.name.toLowerCase();
      if (header.detach) {
        delete headers[key];
        continue;
      }
      if (headers[key]) headers[key].value += `, ${header.value}`;
      else headers[key] = { name: header.name, value: header.value };
    }
  }
  const result = {};
  for (const header of Object.values(headers)) result[header.name] = header.value;
  return result;
}

test("a page document is never cached long, and the shell's assets are", async () => {
  const rules = await read("_headers");
  for (const page of ["/", "/index.html", "/about", "/contact", "/privacy", "/404.html"]) {
    const cache = headersFor(rules, page)["Cache-Control"] || "";
    assert.match(cache, /^no-cache\b/, `${page} must revalidate, got ${cache || "no Cache-Control"}`);
  }
  // A new worker must not wait for a cached copy of the old one.
  assert.match(headersFor(rules, "/sw.js")["Cache-Control"] || "", /^no-cache\b/);
  assert.match(headersFor(rules, "/modules.json")["Cache-Control"] || "", /^no-cache\b/);
  // Assets keep a long cache, because sw.js fetches them past it.
  for (const asset of ["/styles.css", "/app.js", "/best-plan.js"]) {
    assert.match(
      headersFor(rules, asset)["Cache-Control"] || "",
      /max-age=\d{5,}/,
      `${asset} should keep a long cache`
    );
  }
  assert.equal(
    headersFor(rules, "/fonts/Geist-Regular.woff2")["Cache-Control"],
    "public, max-age=31536000, immutable",
    "font cache header must not be duplicated"
  );
  assert.match(headersFor(rules, "/icon-512.png")["Cache-Control"] || "", /immutable/);
});

test("the worker gets one revalidation instruction and no max-age", async () => {
  const rules = await read("_headers");
  const cache = headersFor(rules, "/sw.js")["Cache-Control"] || "";
  assert.equal(
    cache,
    "no-cache",
    `/sw.js must get Cache-Control: no-cache alone, got "${cache}"`
  );
  assert.doesNotMatch(cache, /max-age/i, "the worker must not carry a max-age");
  assert.ok(!cache.includes(","), "the worker must not get joined caching instructions");
  // Detaching the broad /*.js value for the worker leaves every other script alone.
  for (const script of ["/app.js", "/site.js", "/best-plan.js"]) {
    assert.equal(
      headersFor(rules, script)["Cache-Control"],
      "public, max-age=31536000, immutable",
      `${script} must keep the long asset cache`
    );
  }
});

test("the page names the shell version, and the worker refills the shell on it", async () => {
  const html = await read("index.html");
  const stamp = /<script src="app\.js\?v=([^"&]+)"/.exec(html)?.[1];
  assert.ok(stamp, "index.html must load app.js with a ?v= stamp");

  const sw = await read("sw.js");
  // The worker reads the same stamp out of the fresh page...
  assert.match(sw, /app\\\.js\\\?v=/, "sw.js must read the page's app.js?v= stamp");
  // ...and refills a shell cache named after it.
  assert.match(sw, /csnl-picker-v\$\{stamp\}/);
  assert.match(sw, /`\/app\.js\?v=\$\{stamp\}`/, "the shell list must follow the page's stamp");
  // Both sides bypass the browser's long cache, which is what makes the long
  // cache in _headers safe.
  assert.match(sw, /cache: "reload"/);
  assert.match(sw, /cache: "no-cache"/);
  // A navigation is the request that decides the deploy, so it never answers
  // from the cache first.
  assert.match(sw, /req\.mode === "navigate"/);
  assert.ok(
    sw.indexOf("async function navigate") < sw.indexOf('cache.match(key)'),
    "the navigation path must ask the network before the cache"
  );
  assert.match(sw, /fill\(cacheName, version, false\)/, "install should use the normal HTTP cache");
  assert.match(sw, /await cache\.match\("\/"\)/, "the offline shell fallback must stay");
});

test("the trust pages are not excluded from the upload", async () => {
  const ignore = await read(".assetsignore");
  const rules = ignore
    .split("\n")
    .map((line) => line.replace(/#.*$/, "").trim())
    .filter(Boolean);
  for (const file of ["about.html", "contact.html", "privacy.html", "404.html", "llms.txt", "og-image.png", "pages.css"]) {
    assert.ok(!rules.includes(file), `${file} would not be uploaded`);
  }
  assert.ok(rules.includes("tests/"), "tests/ must not be uploaded");
});
