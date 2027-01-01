// tests/performance.test.mjs - the staged speed budget.
//
// The first-load budget measures what the browser downloads for the home page:
// the two CSS bundles and the versioned JS files the staged index.html names.
// The build in tools/deploy-pages.mjs minifies, bundles and content-stamps them;
// this guard fails if the minified/stamped output or the byte budget regresses.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEPLOY = path.join(ROOT, "tools", "deploy-pages.mjs");

function stagedUpload() {
  const out = mkdtempSync(path.join(os.tmpdir(), "csnl-perf-"));
  execFileSync(process.execPath, [DEPLOY, "--assets", ROOT, "--out", out], { cwd: ROOT, stdio: "pipe" });
  return out;
}

function localRefs(html) {
  return [...html.matchAll(/(?:href|src)="([^"]+\.(?:css|js)(?:\?[^"]*)?)"/g)]
    .map((m) => m[1])
    .filter((ref) => !/^(?:https?:)?\/\//.test(ref));
}

test("the staged home page loads minified bundles with content-versioned URLs", () => {
  const out = stagedUpload();
  try {
    const html = readFileSync(path.join(out, "index.html"), "utf8");
    const refs = localRefs(html);
    assert.ok(refs.some((ref) => /^core\.[0-9a-f]{10}\.css$/.test(ref)), "one hashed core CSS bundle");
    assert.ok(refs.some((ref) => /^components\.[0-9a-f]{10}\.css$/.test(ref)), "one hashed deferred component CSS bundle");
    assert.ok(refs.some((ref) => /^components\.[0-9a-f]{10}\.js$/.test(ref)), "one hashed deferred component JS bundle");
    assert.match(html, /app\.js\?v=[0-9a-f]{10}/, "app.js carries the build stamp");
    assert.equal((html.match(/rel="stylesheet"/g) || []).length, 2, "home has two stylesheets: critical + deferred components");
    for (const ref of refs) {
      if (/\.(?:css|js)$/.test(ref.split("?")[0]) && !/^(?:core|components)\.[0-9a-f]{10}\.(?:css|js)$/.test(ref)) {
        assert.match(ref, /\?v=[0-9a-f]{10}$/, `${ref} is content-versioned`);
      }
    }
    const file = (ref) => readFileSync(path.join(out, ref.split("?")[0]));
    const app = file(refs.find((r) => r.startsWith("app.js?"))).toString("utf8");
    const sourceApp = readFileSync(path.join(ROOT, "app.js"), "utf8");
    assert.ok(Buffer.byteLength(app) < sourceApp.length * 0.7, "app.js is minified before upload");
    assert.ok(app.includes("waitForFirstPaint"), "minification keeps app behaviour");
    const coreName = refs.find((r) => r.startsWith("core."));
    assert.ok(file(coreName).length < readFileSync(path.join(ROOT, "styles.css")).length + readFileSync(path.join(ROOT, "ui.css")).length - 20000, "critical CSS is minified");
    const componentsName = refs.find((r) => r.startsWith("components.") && r.endsWith(".js"));
    const componentBundle = file(componentsName).toString("utf8");
    for (const global of ["GlideSelect", "JellyRadio", "RubberSegment", "SquishSwitch", "SwipeRow", "AnimatedCounter", "CometDial", "AnalyticsChart", "TimeUndo", "Stepper", "InlineMenu", "SwitchMode", "CSNLPolish"]) {
      assert.ok(componentBundle.includes(global), `component bundle still defines ${global}`);
    }

    // Budgets: script + stylesheet bytes for the staged home page.
    let raw = 0;
    let gzip = 0;
    for (const ref of new Set(refs)) {
      const bytes = file(ref);
      raw += bytes.length;
      gzip += gzipSync(bytes).length;
    }
    // Studio redesign adds the hero, plan-health/credits cards and Week/Day/List views.
    assert.ok(raw <= 415_000, `home CSS+JS raw ${raw} B is over the 415,000 B budget`);
    assert.ok(gzip <= 107_000, `home CSS+JS gzip ${gzip} B is over the 107,000 B budget`);

    const headers = readFileSync(path.join(out, "_headers"), "utf8");
    assert.match(headers, /\/\*\.css\s*\n\s+Cache-Control: public, max-age=31536000, immutable/);
    assert.match(headers, /\/\*\.js\s*\n\s+Cache-Control: public, max-age=31536000, immutable/);
    assert.match(headers, /\/sw\.js\s*\n\s+! Cache-Control\s*\n\s+Cache-Control: no-cache/);
    const sw = readFileSync(path.join(out, "sw.js"), "utf8");
    assert.match(sw, /app\\\.js\\\?v=/, "worker still reads the stamp");
    const site = readFileSync(path.join(out, "site.js"), "utf8");
    assert.ok(site.includes(coreName), "staged shell caches the core bundle");
    assert.ok(site.includes(componentsName), "staged shell caches the component bundle");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("document pages load the same hashed core bundle and versioned page assets", () => {
  const out = stagedUpload();
  try {
    for (const page of ["about.html", "contact.html", "privacy.html", "404.html"]) {
      const html = readFileSync(path.join(out, page), "utf8");
      const refs = localRefs(html);
      assert.ok(refs.some((r) => /^\/?core\.[0-9a-f]{10}\.css$/.test(r)), `${page} loads core.css`);
      assert.ok(refs.some((r) => /^\/?pages\.css\?v=[0-9a-f]{10}$/.test(r)), `${page} loads versioned pages.css`);
      assert.ok(!refs.some((r) => /\/?styles\.css/.test(r)), `${page} no longer loads unversioned styles.css`);
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
