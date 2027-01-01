// tests/idempotency.test.mjs - the write paths under a same-millisecond double fire.
//
// Server writes: the suggestion endpoint (shared list + rate bucket), the
// scheduled refresh route, and the catalogue/assessment full-state blobs.
// Client writes: localStorage setItem overwrites and the suggestion submit
// guard/Idempotency-Key. Each test fires the path twice concurrently where the
// runtime allows it and asserts the stored state has no duplicate.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const fixture = (name) => readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const read = (name) => readFile(new URL(`../${name}`, import.meta.url), "utf8");
const clone = (value) => (value == null ? value : JSON.parse(JSON.stringify(value)));

function sharedStore() {
  const map = new Map();
  return {
    map,
    async get(store, key) {
      await Promise.resolve();
      return clone(map.get(`${store}/${key}`));
    },
    async set(store, key, value) {
      await Promise.resolve();
      map.set(`${store}/${key}`, clone(value));
    },
  };
}

function freshSuggestions() {
  const path = require.resolve("../netlify/functions/suggestions.js");
  delete require.cache[path];
  return require(path);
}

const postEvent = (fields, { ip = "198.51.100.40", key } = {}) => ({
  httpMethod: "POST",
  headers: {
    "content-type": "application/x-www-form-urlencoded",
    "cf-connecting-ip": ip,
    ...(key ? { "idempotency-key": key } : {}),
  },
  body: new URLSearchParams(fields).toString(),
});

test("suggestions stores one record when the same Idempotency-Key is fired twice concurrently", async () => {
  const store = sharedStore();
  // Two separate module instances stand in for two isolates sharing KV.
  const a = freshSuggestions();
  const b = freshSuggestions();
  a.setStore(store);
  b.setStore(store);
  a._resetRateLimit();
  b._resetRateLimit();
  const fields = { name: "Student", email: "student@example.com", suggestion: "Please add COMP41730" };

  const [ra, rb] = await Promise.all([
    a.handler(postEvent(fields, { key: "attempt-1" })),
    b.handler(postEvent(fields, { key: "attempt-1" })),
  ]);
  assert.equal(ra.statusCode, 200);
  assert.equal(rb.statusCode, 200);
  const list = await store.get("csnl-suggestions", "list");
  assert.equal(list.length, 1, "two concurrent isolated handlers with the same key store one record");
  assert.equal(JSON.parse(ra.body).total, 1);
  assert.equal(JSON.parse(rb.body).total, 1);

  const retry = await a.handler(postEvent(fields, { key: "attempt-1" }));
  assert.equal(retry.statusCode, 200);
  assert.equal(JSON.parse(retry.body).total, 1);
  assert.equal((await store.get("csnl-suggestions", "list")).length, 1, "a sequential retry is a replay");

  // Two different keys in one isolate are both stored (the write queue
  // serialises them instead of losing one to a read-modify-write race).
  const [rc, rd] = await Promise.all([
    a.handler(postEvent({ ...fields, suggestion: "Distinct one" }, { key: "attempt-2" })),
    a.handler(postEvent({ ...fields, suggestion: "Distinct two" }, { key: "attempt-3" })),
  ]);
  assert.equal(rc.statusCode, 200);
  assert.equal(rd.statusCode, 200);
  const final = await store.get("csnl-suggestions", "list");
  assert.equal(final.length, 3, "distinct submissions are all kept");
});

test("a suggestion replay does not consume another rate-limit slot", async () => {
  const store = sharedStore();
  const s = freshSuggestions();
  s.setStore(store);
  s._resetRateLimit();
  for (let i = 0; i < 11; i++) {
    const res = await s.handler(postEvent({ suggestion: "Retry me" }, { key: "same-attempt" }));
    assert.equal(res.statusCode, 200, `retry ${i + 1}`);
  }
  assert.equal((await store.get("csnl-suggestions", "list")).length, 1);
  for (let i = 0; i < 7; i++) {
    const res = await s.handler(postEvent({ suggestion: `Distinct ${i}` }, { key: `distinct-${i}` }));
    assert.equal(res.statusCode, 200, `submission ${i + 1}`);
  }
  const blocked = await s.handler(postEvent({ suggestion: "One too many" }, { key: "distinct-7" }));
  assert.equal(blocked.statusCode, 429, "the original submission plus 7 distinct fills the 8-slot bucket");
});

test("refresh-catalogue starts one refresh when two requests fire at the same millisecond", async () => {
  const catalogue = require("../netlify/functions/catalogue.js");
  const assessments = require("../netlify/functions/assessments.js");
  const realGetCatalogue = catalogue.getCatalogue;
  const realGetAssessments = assessments.getAssessments;
  let catCalls = 0;
  let assCalls = 0;
  catalogue.getCatalogue = async () => {
    catCalls++;
    await new Promise((r) => setTimeout(r, 25));
    return { year: 2026, themes: [], pageUpdated: "10/12/2026", source: "fixture" };
  };
  assessments.getAssessments = async () => {
    assCalls++;
    await new Promise((r) => setTimeout(r, 25));
    return { total: 0, okCount: 0, catalogueYear: 2026 };
  };
  const refreshPath = require.resolve("../netlify/functions/refresh-catalogue.js");
  delete require.cache[refreshPath];
  const refresh = require(refreshPath);
  const store = sharedStore();
  refresh.setStore(store);
  await refresh._resetInterval();
  const event = () => ({
    httpMethod: "POST",
    headers: { "x-refresh-secret": "fixture-secret" },
    env: { REFRESH_SECRET: "fixture-secret" },
  });
  try {
    const [a, b] = await Promise.all([refresh.handler(event()), refresh.handler(event())]);
    assert.deepEqual([a.statusCode, b.statusCode].sort(), [200, 429], "one refresh runs and the second is throttled");
    assert.equal(catCalls, 1, "catalogue is refreshed once");
    assert.equal(assCalls, 1, "assessments are refreshed once");
  } finally {
    catalogue.getCatalogue = realGetCatalogue;
    assessments.getAssessments = realGetAssessments;
    refresh.setStore(null);
    await refresh._resetInterval();
  }
});

test("catalogue full-state writes stay clean after a concurrent double fire", async () => {
  const catalogue = require("../netlify/functions/catalogue.js");
  const assessments = require("../netlify/functions/assessments.js");
  const savedFetch = globalThis.fetch;
  const html = await fixture("nlstreams.html");
  const store = sharedStore();
  catalogue.setStore(store);
  assessments.setStore(null);
  globalThis.fetch = async (url) => {
    if (String(url).includes("nlstreams")) return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
    return new Response("unavailable", { status: 500 });
  };
  try {
    const [a, b] = await Promise.all([catalogue.getCatalogue(), catalogue.getCatalogue()]);
    const saved = await store.get("csnl-catalogue", "modules");
    const names = saved.themes.flatMap((t) => t.courses.map((c) => c.name));
    assert.equal(new Set(names).size, names.length, "no duplicate course rows after concurrent writes");
    assert.equal(saved.themes.length, a.themes.length);
    assert.equal(saved.themes.length, b.themes.length);
  } finally {
    globalThis.fetch = savedFetch;
    catalogue.setStore(null);
  }
});

test("assessments writes stay a single keyed map with a synchronous force guard", async () => {
  const src = await read("netlify/functions/assessments.js");
  assert.match(src, /const slot = forceInterval\.check\(\);/, "force requests reserve the interval synchronously");
  assert.match(src, /merged\[code\] = \{ \.\.\.result, at: now \};/, "results are keyed by module code, not appended");
  assert.match(src, /await storeBackend\.set\(STORE_NAME, KEY, value\);/, "one map blob is overwritten in full");
});

test("client saves overwrite fixed keys and the suggestion form carries one idempotency key per attempt", async () => {
  const app = await read("app.js");
  for (const key of ["LS_SELECTION", "LS_ACTIVE", "LS_TIMINGS", "LS_THEME", "LS_ASSESS", "LS_PASSED", "LS_VIEW_TERM", "LS_COMPARE"]) {
    assert.match(app, new RegExp(`localStorage\\.setItem\\(\\s*${key}\\b`), `app.js writes ${key} with a fixed key`);
  }
  assert.ok(app.includes("let suggestSubmitting = false;"), "suggestion submit has an in-flight guard");
  assert.ok(app.includes("if (suggestSubmitting) return;"), "a second submit returns before fetching");
  assert.ok(app.includes('"Idempotency-Key": suggestAttemptKey'), "the submission sends its idempotency key");
  assert.ok(app.includes("if (!suggestAttemptKey) suggestAttemptKey = newSubmissionKey();"), "one key is reused for a retry of the same attempt");
  const sw = await read("sw.js");
  assert.ok(sw.includes("cache.put(key, res.clone())"), "the service worker overwrites each cache URL key");
  const workflow = await read(".github/workflows/refresh-catalogue.yml");
  assert.match(workflow, /concurrency:/, "the scheduled refresh has a concurrency group");
  assert.match(workflow, /cancel-in-progress:\s*false/, "a running refresh is never cancelled by a second schedule");
});
