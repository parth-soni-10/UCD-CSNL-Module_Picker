// CSNL Module Picker - the one list of API routes and the one list of pages.
//
// Every consumer reads these lists instead of keeping a copy:
//
//   - functions/_router.js     - the API routes answered by the Pages Function
//   - functions/_agent-docs.js - the Markdown documents, aliases and Link headers
//   - server.js                - the local dev server's function mounts
//   - sw.js                    - the offline shell's page URLs and assets
//   - tools/build-sitemap.mjs  - the sitemap's URLs, source files and priorities
//
// There are no dependencies and no DOM use, so it runs unchanged in the browser,
// in a service worker (importScripts), in Node and in a Cloudflare Pages Function.

(function (root, factory) {
  "use strict";
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.CSNLSite = api;
})(typeof self !== "undefined" ? self : typeof window !== "undefined" ? window : null, function () {
  "use strict";

  var SITE = "https://ucdcsnlmodulepicker.pages.dev";
  var API_PREFIX = "/.netlify/functions/";

  // One list of the API routes. `module` is the handler file, relative to the
  // repository root. `public` marks the routes named in the agent documents;
  // the scheduled refresh route is called by its workflow, not by visitors.
  // The suggestion form posts to /api/suggestions; the four data endpoints
  // keep the legacy /.netlify/functions/ prefix that their callers use.
  var ROUTES = [
    { path: API_PREFIX + "catalogue", module: "netlify/functions/catalogue.js", public: true },
    { path: API_PREFIX + "assessments", module: "netlify/functions/assessments.js", public: true },
    { path: API_PREFIX + "timetable", module: "netlify/functions/timetable.js", public: true },
    {
      path: API_PREFIX + "refresh-catalogue",
      module: "netlify/functions/refresh-catalogue.js",
      public: false,
    },
    { path: "/api/suggestions", module: "netlify/functions/suggestions.js", public: true },
  ];

  // One list of the published HTML pages. `path` is the canonical address
  // (null for the 404 document, which answers any missing address), `file` is
  // the HTML document, `markdown` is the .md alias, `priority` is the sitemap
  // priority (null for 404), `built` names files a page loads through a path
  // the sitemap build cannot see in its HTML, and `shell` marks a page the
  // offline shell caches.
  var PAGES = [
    {
      path: "/",
      file: "index.html",
      markdown: "/index.md",
      name: "Module picker",
      priority: "1.0",
      built: ["sw.js", "site.js"],
      shell: true,
    },
    {
      path: "/about",
      file: "about.html",
      markdown: "/about.md",
      name: "About",
      priority: "0.6",
      shell: true,
    },
    {
      path: "/contact",
      file: "contact.html",
      markdown: "/contact.md",
      name: "Contact",
      priority: "0.6",
      shell: true,
    },
    {
      path: "/privacy",
      file: "privacy.html",
      markdown: "/privacy.md",
      name: "Privacy",
      priority: "0.5",
      shell: true,
    },
    { path: null, file: "404.html", markdown: null, name: "Not found", priority: null },
  ];

  // Static files the offline shell holds in its cache: every local stylesheet,
  // script, icon, manifest and font the shell page loads. The pages come from
  // PAGES above; app.js is added with the page's version stamp by sw.js.
  var SHELL_ASSETS = [
    "/glide-select.css",
    "/jelly-radio.css",
    "/analytics-chart.css",
    "/rubber-segment.css",
    "/squish-switch.css",
    "/swipe-row.css",
    "/animated-counter.css",
    "/comet-dial.css",
    "/time-undo.css",
    "/stepper.css",
    "/inline-menu.css",
    "/switch-mode.css",
    "/styles.css",
    "/pages.css",
    "/ui.css",
    "/glide-select.js",
    "/jelly-radio.js",
    "/rubber-segment.js",
    "/squish-switch.js",
    "/swipe-row.js",
    "/animated-counter.js",
    "/comet-dial.js",
    "/analytics-chart.js",
    "/time-undo.js",
    "/stepper.js",
    "/inline-menu.js",
    "/switch-mode.js",
    "/motion.js",
    "/ui.js",
    "/csnl-core.js",
    "/best-plan.js",
    "/manifest.webmanifest",
    "/icon.svg",
    "/icon-180.png",
    "/icon-192.png",
    "/icon-512.png",
    "/modules.json",
    "/fonts/Geist-Regular.woff2",
    "/fonts/Geist-Medium.woff2",
    "/fonts/Geist-SemiBold.woff2",
    "/fonts/Geist-Bold.woff2",
    "/fonts/Newsreader-SemiBold.woff2",
  ];

  // The page addresses the offline shell caches: each marked page's canonical
  // path, in the page list's order.
  function shellPageUrls() {
    var urls = [];
    for (var i = 0; i < PAGES.length; i++) {
      if (!PAGES[i].shell) continue;
      urls.push(PAGES[i].path);
    }
    return urls;
  }

  return {
    SITE: SITE,
    API_PREFIX: API_PREFIX,
    ROUTES: ROUTES,
    PAGES: PAGES,
    SHELL_ASSETS: SHELL_ASSETS,
    shellPageUrls: shellPageUrls,
  };
});
