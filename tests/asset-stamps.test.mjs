// tests/asset-stamps.test.mjs - committed HTML and site.js stamps stay honest.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const run = (cwd) =>
  spawnSync(process.execPath, ["tools/stamp-assets.mjs", "--check"], { cwd, encoding: "utf8" });

test("committed HTML and site.js carry current content stamps", () => {
  const check = run(ROOT);
  assert.equal(check.status, 0, `stamp-assets --check failed:\n${check.stderr || check.stdout}`);
  assert.match(check.stdout, /stamp-assets: OK \(build stamp [0-9a-f]{10}\)/);

  const index = readFileSync(path.join(ROOT, "index.html"), "utf8");
  assert.match(index, /<script src="app\.js\?v=[0-9a-f]{10}" defer><\/script>/);
  assert.ok(!index.includes("app.js?v=50"), "the old hard-coded app.js stamp is gone");

  for (const file of readdirSync(ROOT).filter((name) => name.endsWith(".html"))) {
    const html = readFileSync(path.join(ROOT, file), "utf8");
    const refs = [...html.matchAll(/\b(?:href|src)="([^"]+\.(?:css|js)(?:\?[^"]*)?)"/g)].map((m) => m[1]);
    for (const ref of refs) {
      if (/^(?:https?:)?\/\//.test(ref)) continue;
      assert.match(ref, /\?v=[0-9a-f]{10}$/, `${file} loads ${ref} with a content stamp`);
    }
  }

  const site = readFileSync(path.join(ROOT, "site.js"), "utf8");
  const shell = /var SHELL_ASSETS = \[([\s\S]*?)\];/.exec(site);
  assert.ok(shell, "site.js keeps SHELL_ASSETS");
  for (const asset of [...shell[1].matchAll(/"([^"]+)"/g)].map((m) => m[1])) {
    if (/\.(?:css|js)$/.test(asset.split("?")[0])) {
      assert.match(asset, /\?v=[0-9a-f]{10}$/, `shell asset ${asset} is stamped`);
    }
  }
});

test("stamp-assets --check fails when CSS changes without re-stamping", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "csnl-stamp-"));
  try {
    mkdirSync(path.join(dir, "tools"));
    copyFileSync(path.join(ROOT, "tools", "stamp-assets.mjs"), path.join(dir, "tools", "stamp-assets.mjs"));
    writeFileSync(path.join(dir, "styles.css"), "body { color: black; }\n");
    writeFileSync(path.join(dir, "app.js"), "console.log('app');\n");
    writeFileSync(path.join(dir, "sw.js"), "// worker\n");
    writeFileSync(path.join(dir, "site.js"), 'var SHELL_ASSETS = ["/styles.css", "/icon.svg"];\n');
    writeFileSync(
      path.join(dir, "index.html"),
      '<link rel="stylesheet" href="styles.css" /><script src="app.js"></script>\n'
    );

    const write = spawnSync(process.execPath, ["tools/stamp-assets.mjs"], { cwd: dir, encoding: "utf8" });
    assert.equal(write.status, 0, write.stderr);
    const stamped = readFileSync(path.join(dir, "index.html"), "utf8");
    assert.match(stamped, /styles\.css\?v=[0-9a-f]{10}/);
    assert.match(stamped, /app\.js\?v=[0-9a-f]{10}/);
    assert.equal(run(dir).status, 0, "freshly stamped files pass the check");

    writeFileSync(path.join(dir, "styles.css"), "body { color: navy; }\n");
    const stale = run(dir);
    assert.notEqual(stale.status, 0, "a changed asset without re-stamping fails");
    assert.match(stale.stderr, /stale asset stamps in index\.html, site\.js/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
