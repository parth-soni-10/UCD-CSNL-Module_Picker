// tests/design-tokens.test.mjs - the design-system guard.
//
// Every colour, spacing, radius and font-size outside the token layer must come
// from a CSS custom property. Existing known gaps live in an explicit allowlist
// keyed by file|property|value; a new raw value fails, and fixing a gap removes
// its allowlist entry.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => readFile(path.join(ROOT, name), "utf8");

function parseCss(css, { includeCustomProps = false } = {}) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  const decls = [];
  const lineAt = (pos) => clean.slice(0, pos).split("\n").length;

  function parseBlock(start, end) {
    let i = start;
    while (i < end) {
      while (i < end && /[\s;]/.test(clean[i])) i++;
      if (i >= end) break;
      let j = i;
      let paren = 0;
      while (j < end) {
        const ch = clean[j];
        if (ch === "(") paren++;
        else if (ch === ")") paren--;
        else if ((ch === "{" || ch === ";") && paren === 0) break;
        j++;
      }
      if (j >= end) break;
      if (clean[j] === ";") {
        const seg = clean.slice(i, j);
        if (seg.trim() && !seg.trim().startsWith("@")) {
          const idx = seg.indexOf(":");
          if (idx > 0) {
            const prop = seg.slice(0, idx).trim().toLowerCase();
            const val = seg.slice(idx + 1).trim();
            if ((includeCustomProps || !prop.startsWith("--")) && prop && val) decls.push({ prop, val, line: lineAt(i) });
          }
        }
        i = j + 1;
        continue;
      }
      const sel = clean.slice(i, j).trim();
      let depth = 0;
      let k = j;
      for (; k < end; k++) {
        if (clean[k] === "{") depth++;
        else if (clean[k] === "}") {
          depth--;
          if (depth === 0) break;
        }
      }
      if (/^@/.test(sel)) {
        if (/^@(media|supports|layer|container)/.test(sel)) parseBlock(j + 1, k);
      } else if (!/^(:root|\[data-theme="dark"\]|:root:not\(\[data-theme\]\))$/.test(sel)) {
        let p = j + 1;
        while (p < k) {
          let q = p;
          let paren = 0;
          while (q < k) {
            const ch = clean[q];
            if (ch === "(") paren++;
            else if (ch === ")") paren--;
            else if ((ch === ";" || ch === "{") && paren === 0) break;
            q++;
          }
          const seg = clean.slice(p, q).trim();
          if (seg && !seg.startsWith("@")) {
            const idx = seg.indexOf(":");
            if (idx > 0) {
              const prop = seg.slice(0, idx).trim().toLowerCase();
              const val = seg.slice(idx + 1).trim();
              if ((includeCustomProps || !prop.startsWith("--")) && prop && val && !prop.includes("{")) {
                decls.push({ prop, val, line: lineAt(p) });
              }
            }
          }
          if (q < k && clean[q] === "{") {
            let d = 0;
            let z = q;
            for (; z < k; z++) {
              if (clean[z] === "{") d++;
              else if (clean[z] === "}") {
                d--;
                if (d === 0) break;
              }
            }
            q = z;
          }
          p = q + 1;
        }
      }
      i = k + 1;
    }
  }
  parseBlock(0, clean.length);
  return decls;
}

function stripVars(value) {
  let prev;
  let next = value;
  do {
    prev = next;
    next = next.replace(/var\([^()]*\)/g, "");
  } while (next !== prev);
  return next;
}

function rawKinds(prop, val) {
  const kinds = [];
  if (/#[0-9a-f]{3,8}\b/i.test(val) || /\b(?:rgba?|hsla?)\(/i.test(val)) kinds.push("color");
  if (prop === "font-size") {
    if (!/^var\(/.test(val.trim()) && !/^0(?:px)?$/i.test(val.trim())) kinds.push("font-size");
  }
  if (/^border-(top-|bottom-)?(left-|right-)?radius$/.test(prop)) {
    if (/(\d+(?:\.\d+)?)(px|rem|em|%)/i.test(stripVars(val))) kinds.push("radius");
  }
  if (/^(margin|padding)(-(top|right|bottom|left|inline|block))?$|^(gap|row-gap|column-gap)$/.test(prop)) {
    if (/(\d+(?:\.\d+)?)(px|rem|em|%)/i.test(stripVars(val))) kinds.push("spacing");
  }
  return kinds;
}

test("the design tokens cover the Material 3 roles and DESIGN.md names the token layer", async () => {
  const ui = await read("ui.css");
  const design = await read("DESIGN.md");
  for (const token of ["--background", "--foreground", "--card", "--primary", "--accent", "--border", "--ring", "--destructive", "--radius-card", "--space-4", "--text-base"]) {
    assert.ok(ui.includes(token + ":"), `ui.css defines ${token}`);
    assert.ok(design.includes(token), `DESIGN.md names ${token}`);
  }
  for (const token of [
    "--studio-cream", "--studio-paper", "--studio-ink", "--studio-yellow", "--studio-blue",
    "--studio-blue-soft", "--studio-mint", "--studio-peach", "--studio-outline-width",
    "--studio-shadow", "--studio-shadow-sm", "--studio-green", "--studio-red",
  ]) {
    assert.ok(ui.includes(token + ":"), `ui.css defines the Studio token ${token}`);
    assert.ok(design.includes(token), `DESIGN.md names the Studio token ${token}`);
  }
  assert.match(ui, /:root\s*\{[\s\S]*--radius-xs:\s*4px;[\s\S]*--space-1:\s*4px;[\s\S]*--text-xs:\s*12px;/);
  assert.match(ui, /\[data-theme="dark"\]\s*\{[\s\S]*--background:\s*#151410;/);
  assert.match(ui, /--studio-outline-width:\s*2px;/);
  assert.match(ui, /--studio-shadow:\s*5px 5px 0 var\(--studio-ink\);/);
  assert.match(ui, /--studio-shadow-sm:\s*3px 3px 0 var\(--studio-ink\);/);
  assert.match(ui, /@media \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme\]\)\s*\{/);
});

function rawColourViolations(css, file = "(snippet)") {
  const out = [];
  for (const decl of parseCss(css, { includeCustomProps: true })) {
    if (!rawKinds(decl.prop, decl.val).includes("color")) continue;
    // Event fills are derived from the per-event hue token set by app.js, not
    // a raw palette colour; every fixed fallback still has to be a token.
    if (/^hsl\(\s*var\(--ev-hue\)\s/i.test(decl.val.trim())) continue;
    out.push(`${file}:${decl.line} raw colour ${decl.prop}: ${decl.val}`);
  }
  return out;
}

test("no raw colour values remain outside the token layer", async () => {
  const allow = JSON.parse(await read("tests/design-token-allowlist.json"));
  const colours = Object.entries(allow).filter(([, kind]) => kind === "color");
  assert.deepEqual(colours, [], "colour declarations must use tokens; no colour allowlist entries may return");
});

test("no raw colour values remain in legacy, print or component CSS, including custom-property fallbacks", async () => {
  const cssFiles = (await readdir(ROOT)).filter((name) => name.endsWith(".css")).sort();
  const violations = [];
  for (const file of cssFiles) {
    violations.push(...rawColourViolations(await read(file), file));
  }
  assert.deepEqual(
    violations,
    [],
    `Raw colour values found in component defaults, print rules or var() fallbacks:\n${violations.join("\n")}`
  );

  // The guard itself must fail on a raw colour in each of those places.
  for (const snippet of [
    ".component { --chip-bg: #123456; }",
    "@media print { body { background: #fff; } }",
    "@media print { .event { --ev-print-bg: rgb(1 2 3); } }",
    ".component { color: var(--ink, rgba(1, 2, 3, 0.5)); }",
  ]) {
    assert.equal(rawColourViolations(snippet).length, 1, `guard catches raw colour in: ${snippet}`);
  }
  assert.equal(
    rawColourViolations(".timetable-event { --ev-lt-bg: hsl(var(--ev-hue) 26% 94%); }").length,
    0,
    "event fills derived from the --ev-hue token are not raw palette values"
  );
});

test("no new raw colour, spacing, radius or font-size values outside the token layer", async () => {
  const cssFiles = (await readdir(ROOT)).filter((name) => name.endsWith(".css")).sort();
  const allow = JSON.parse(await read("tests/design-token-allowlist.json"));
  const found = new Set();
  const violations = [];
  for (const file of cssFiles) {
    const css = await read(file);
    for (const decl of parseCss(css)) {
      const kinds = rawKinds(decl.prop, decl.val);
      if (!kinds.length) continue;
      const key = `${file}|${decl.prop}|${decl.val.replace(/\s+/g, " ")}`;
      found.add(key);
      if (!(key in allow)) {
        violations.push(`${file}:${decl.line} raw ${kinds.join("/")} ${decl.prop}: ${decl.val}`);
      }
    }
  }
  assert.deepEqual(
    violations,
    [],
    `Raw values found outside the token layer (add a token or update the allowlist only for a documented gap):\n${violations.join("\n")}`
  );
  const stale = Object.keys(allow).filter((key) => !found.has(key));
  assert.deepEqual(stale, [], `Stale design-token allowlist entries (fixed gaps must be removed):\n${stale.join("\n")}`);
});
