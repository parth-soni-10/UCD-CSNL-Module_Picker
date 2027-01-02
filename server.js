// Zero-dependency local dev server for the module picker.
//
//   node server.js          -> http://localhost:8787
//   PORT=9000 node server.js
//
// Serves the static site and mounts the timetable function (and its siblings) at
// the same API paths production serves, so the frontend code is identical
// locally and deployed.

"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const site = require("./site.js");

const ROOT = __dirname;

// The same one route list the deployed router reads: every route's handler is
// loaded from the module that file names.
const handlers = {};
for (const route of site.ROUTES) {
  handlers[route.path] = require("./" + route.module).handler;
}
const PORT = parseInt(process.env.PORT || "8787", 10) || 8787;
// A request body is capped: the only body any endpoint here takes is a
// suggestion form, and this server is trusted by the nightly harness.
const MAX_BODY_BYTES = 64 * 1024;
// Local Node has no edge timeout to protect. The deployed functions answer a
// cold scrape with a fast snapshot ("warming" / "Timed out waiting for UCD")
// and finish in the background, but a local request and the nightly harness
// need the complete response. The budget is long enough for a full paced
// scrape; FUNCTION_BUDGET_MS can lower it to mimic production.
const LOCAL_FUNCTION_BUDGET_MS = 10 * 60 * 1000;
function functionBudgetMs(env = process.env) {
  const raw = env && env.FUNCTION_BUDGET_MS;
  if (raw === undefined || raw === null || String(raw).trim() === "") return LOCAL_FUNCTION_BUDGET_MS;
  const ms = Number(raw);
  return Number.isFinite(ms) && ms > 0 ? ms : LOCAL_FUNCTION_BUDGET_MS;
}
const FUNCTION_BUDGET_MS = functionBudgetMs(process.env);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".woff2": "font/woff2",
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  // Resolves the body, or null when it passes the cap (the rest of the upload
  // is drained but not kept, so memory stays bounded).
  function readBody(req) {
    return new Promise((resolve) => {
      let body = "";
      let over = false;
      req.on("data", (chunk) => {
        if (over) return;
        body += chunk;
        if (body.length > MAX_BODY_BYTES) {
          over = true;
          body = "";
        }
      });
      req.on("end", () => resolve(over ? null : body));
    });
  }

  async function serveFunction(handler) {
    try {
      const event = {
        httpMethod: req.method,
        queryStringParameters: Object.fromEntries(url.searchParams.entries()),
        __budgetMs: FUNCTION_BUDGET_MS,
        // `accept` travels too, because the suggestions endpoint answers a
        // navigation with a page and the app's fetch with JSON; dropping it
        // here would make the local server the one place a native submit looks
        // like a fetch.
        headers: {
          "content-type": req.headers["content-type"] || "",
          accept: req.headers.accept || "",
        },
      };
      // Only the suggestions endpoint reads a body, and reading it eagerly for
      // every request would leave the handlers that do not care waiting on it.
      if (req.method !== "GET" && req.method !== "HEAD") {
        const body = await readBody(req);
        if (body === null) {
          res.writeHead(413, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: "Request body too large" }));
          return;
        }
        event.body = body;
      }
      const result = await handler(event);
      res.writeHead(result.statusCode || 200, result.headers || {});
      res.end(result.body);
    } catch (e) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String(e && e.message ? e.message : e) }));
    }
  }

  // Functions mounted at the same paths production serves, from the one
  // route list. The suggestions form posts here exactly as it does in
  // production; with no store backend locally, its handler logs and accepts
  // the submission, so the flow is testable without a KV namespace.
  if (handlers[url.pathname]) {
    await serveFunction(handlers[url.pathname]);
    return;
  }

  // Static files
  const cleanPages = { "/about": "about.html", "/contact": "contact.html", "/privacy": "privacy.html" };
  const staticPath = url.pathname === "/" ? "index.html" : cleanPages[url.pathname] || url.pathname;
  let filePath = path.join(ROOT, staticPath);
  // basic traversal guard - the separator matters, or a sibling folder such as
  // `<root>only` would pass a bare prefix test
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  fs.stat(filePath, (err, stats) => {
    let status = 200;
    if (err || !stats.isFile()) {
      filePath = path.join(ROOT, "404.html");
      status = 404;
    }
    fs.readFile(filePath, (err2, data) => {
      if (err2) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not found");
        return;
      }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(status, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      // HTML must always revalidate (it references versioned scripts);
      // other assets may live briefly in the browser cache.
      "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=300",
    });
    res.end(data);
    });
  });
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Module picker running at http://localhost:${PORT}`);
    for (const route of site.ROUTES) {
      console.log(`Function: http://localhost:${PORT}${route.path}`);
    }
  });
}

module.exports = { functionBudgetMs, LOCAL_FUNCTION_BUDGET_MS };
