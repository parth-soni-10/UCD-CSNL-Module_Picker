// tests/idempotency.test.mjs - the write paths under a same-millisecond double fire.
//
// Server writes: the suggestion endpoint (shared list + idempotency markers +
// rate bucket), the scheduled refresh route, the force=1 catalogue and
// assessment routes, the catalogue/assessment full-state blobs, and timetable
// batch cache entries. Client/cache writes: service-worker cache entries and
// localStorage fixed keys. Each test fires the path twice at the same millisecond
// and asserts the stored state has no duplicate rows or double counts.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const fixture = (name) => readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const read = (name) => readFile(new URL(`../${name}`, import.meta.url), "utf8");
const clone = (value) => (value == null ? value : JSON.parse(JSON.stringify(value)));

function sharedStore({ barrierList = false } = {}) {
  const map = new Map();
  const optionsLog = [];
  let listReads = 0;
  let releaseList;
  const listGate = new Promise((resolve) => {
    releaseList = resolve;
  });
  return {
    map,
    optionsLog,
    async get(store, key) {
      const value = clone(map.get(`${store}/${key}`));
      if (barrierList && store === "csnl-suggestions" && key === "list" && listReads < 2) {
        listReads++;
        if (listReads === 2) releaseList();
        await listGate;
      }
      await Promise.resolve();
      return value;
    },
    async set(store, key, value, options) {
      optionsLog.push({ store, key, options });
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

const postEvent = (fields, { ip = "198.51.100.40", key, accept } = {}) => ({
  httpMethod: "POST",
  headers: {
    "content-type": "application/x-www-form-urlencoded",
    "cf-connecting-ip": ip,
    ...(accept ? { accept } : {}),
    ...(key ? { "idempotency-key": key } : {}),
  },
  body: new URLSearchParams(fields).toString(),
});

test("suggestions stores one record when the same Idempotency-Key is fired twice concurrently across isolates", async () => {
  const store = sharedStore({ barrierList: true });
  // Two separate module instances stand in for two isolates sharing KV.
  const a = freshSuggestions();
  const b = freshSuggestions();
  a.setStore(store);
  b.setStore(store);
  a._resetRateLimit();
  b._resetRateLimit();
  const fields = { name: "Student", email: "student@example.com", suggestion: "Please add COMP41730" };

  // The barrier makes both isolates read the same empty list before either
  // writes, which is the real cross-isolate double-fire case.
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
  assert.ok(
    store.optionsLog.some((entry) => entry.store === "csnl-suggestions-idem" && entry.options?.ttlSeconds === 86400),
    "explicit-key replay markers keep the 24-hour TTL"
  );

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

test("suggestions stores one record for a no-key double POST, native form retry and repeated retry", async () => {
  const store = sharedStore();
  const s = freshSuggestions();
  s.setStore(store);
  s._resetRateLimit();
  const fields = { name: "Student", email: "student@example.com", suggestion: "Please add COMP41730" };

  // Double click from a client without an Idempotency-Key, same millisecond.
  const [a, b] = await Promise.all([s.handler(postEvent(fields)), s.handler(postEvent(fields))]);
  assert.equal(a.statusCode, 200);
  assert.equal(b.statusCode, 200);
  assert.equal(JSON.parse(a.body).total, 1);
  assert.equal(JSON.parse(b.body).total, 1);
  let list = await store.get("csnl-suggestions", "list");
  assert.equal(list.length, 1, "same content from the same IP without a key is stored once");
  assert.ok(list[0].id, "the stored record carries the replay id");

  // Native form submit (a navigation asking for HTML) with the same fields.
  const native = await s.handler(postEvent(fields, { accept: "text/html" }));
  assert.equal(native.statusCode, 200);
  assert.match(native.body, /1 stored so far/);
  assert.equal((await store.get("csnl-suggestions", "list")).length, 1);

  // Many sequential retries of the same request are replays, not new rate slots.
  for (let i = 0; i < 9; i++) {
    const retry = await s.handler(postEvent(fields));
    assert.equal(retry.statusCode, 200, `retry ${i + 1}`);
    assert.equal(JSON.parse(retry.body).total, 1);
  }
  assert.equal((await store.get("csnl-suggestions", "list")).length, 1);

  const distinct = await s.handler(postEvent({ ...fields, suggestion: "A different suggestion" }));
  assert.equal(distinct.statusCode, 200);
  assert.equal(JSON.parse(distinct.body).total, 2, "different content is a new suggestion");
  const otherIp = await s.handler(postEvent(fields, { ip: "198.51.100.99" }));
  assert.equal(otherIp.statusCode, 200);
  assert.equal(JSON.parse(otherIp.body).total, 3, "the content fallback is scoped to the IP");
  assert.ok(
    store.optionsLog.some((entry) => entry.store === "csnl-suggestions-idem" && entry.options?.ttlSeconds === 600),
    "content-fallback markers use the 10-minute replay window"
  );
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
    assert.deepEqual([a.statusCode, b.statusCode].sort((x, y) => x - y), [200, 429], "one refresh runs and the second is throttled");
    assert.equal(catCalls, 1, "catalogue is refreshed once");
    assert.equal(assCalls, 1, "assessments are refreshed once");
  } finally {
    catalogue.getCatalogue = realGetCatalogue;
    assessments.getAssessments = realGetAssessments;
    refresh.setStore(null);
    await refresh._resetInterval();
  }
});

test("force=1 on the catalogue runs one rebuild and stores unique rows under a double fire", async () => {
  const catalogue = require("../netlify/functions/catalogue.js");
  const savedFetch = globalThis.fetch;
  const store = sharedStore();
  const html = await fixture("nlstreams.html");
  let streamReads = 0;
  catalogue.setStore(store);
  catalogue._resetForceInterval();
  globalThis.fetch = async (url) => {
    if (String(url).includes("nlstreams")) {
      streamReads++;
      await new Promise((r) => setTimeout(r, 15));
      return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unavailable", { status: 500 });
  };
  const event = () => ({
    httpMethod: "POST",
    queryStringParameters: { force: "1" },
    headers: { "x-refresh-secret": "fixture-secret" },
    env: { REFRESH_SECRET: "fixture-secret" },
  });
  try {
    const [a, b] = await Promise.all([catalogue.handler(event()), catalogue.handler(event())]);
    assert.deepEqual([a.statusCode, b.statusCode].sort((x, y) => x - y), [200, 429], "one force request runs and one is throttled");
    assert.equal(streamReads, 1, "only one force request read the UCD streams page");
    const saved = await store.get("csnl-catalogue", "modules");
    assert.ok(saved && Array.isArray(saved.themes));
    const names = saved.themes.flatMap((t) => t.courses.map((c) => c.name));
    assert.equal(new Set(names).size, names.length, "no duplicate course rows after the concurrent force double fire");
  } finally {
    globalThis.fetch = savedFetch;
    catalogue.setStore(null);
    catalogue._resetForceInterval();
  }
});

test("force=1 on assessments runs one pass and stores one keyed map under a double fire", async () => {
  const catalogue = require("../netlify/functions/catalogue.js");
  const assessments = require("../netlify/functions/assessments.js");
  const savedFetch = globalThis.fetch;
  const store = sharedStore();
  const streams = await fixture("nlstreams.html");
  const assessmentHtml = await fixture("assessment.html");
  let moduleReads = 0;
  catalogue.setStore(store);
  assessments.setStore(store);
  catalogue._resetForceInterval();
  assessments._resetForceInterval();
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("nlstreams")) return new Response(streams, { status: 200, headers: { "content-type": "text/html" } });
    if (/ucd\.ie\/modules\//.test(u)) {
      moduleReads++;
      await new Promise((r) => setTimeout(r, 5));
      return new Response(assessmentHtml, { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unavailable", { status: 500 });
  };
  const event = () => ({
    httpMethod: "POST",
    queryStringParameters: { force: "1" },
    headers: { "x-refresh-secret": "fixture-secret" },
    env: { REFRESH_SECRET: "fixture-secret" },
    __budgetMs: 5000,
  });
  try {
    const [a, b] = await Promise.all([assessments.handler(event()), assessments.handler(event())]);
    assert.deepEqual([a.statusCode, b.statusCode].sort((x, y) => x - y), [200, 429], "one force request runs and one is throttled");
    assert.equal(moduleReads, 3, "one pass fetched each of the 3 fixture codes once");
    const saved = await store.get("csnl-assessments", "map");
    assert.ok(saved && saved.results);
    const keys = Object.keys(saved.results);
    assert.equal(new Set(keys).size, keys.length, "assessment map has one key per module code");
    assert.equal(keys.length, 3);
    assert.equal(saved.total, 3);
    assert.ok(keys.every((code) => saved.results[code].status === "ok"));

    // Two direct concurrent rebuilds still converge on one keyed map blob.
    moduleReads = 0;
    await Promise.all([assessments.getAssessments({ force: true }), assessments.getAssessments({ force: true })]);
    assert.equal(moduleReads, 6, "both direct rebuilds fetched the fixture codes");
    const again = await store.get("csnl-assessments", "map");
    const againKeys = Object.keys(again.results);
    assert.equal(new Set(againKeys).size, againKeys.length);
    assert.equal(againKeys.length, 3);
    assert.equal(again.total, 3);
  } finally {
    globalThis.fetch = savedFetch;
    catalogue.setStore(null);
    assessments.setStore(null);
    catalogue._resetForceInterval();
    assessments._resetForceInterval();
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

test("timetable batch cache writes converge to one keyed entry under a double fetch", async () => {
  const timetable = require("../netlify/functions/timetable.js");
  const savedFetch = globalThis.fetch;
  const streams = await fixture("nlstreams.html");
  const searchHtml = await fixture("timetable-search.html");
  const pageHtml = await fixture("timetable-page.html");
  const map = new Map();
  const store = {
    async get(name, key) {
      await Promise.resolve();
      return clone(map.get(`${name}/${key}`));
    },
    async set(name, key, value) {
      await Promise.resolve();
      map.set(`${name}/${key}`, clone(value));
    },
  };
  let searches = 0;
  let pages = 0;
  timetable.setStore(store);
  timetable.cache.clear();
  globalThis.fetch = async (url) => {
    const u = String(url);
    await new Promise((r) => setTimeout(r, 10));
    if (u.includes("nlstreams")) return new Response(streams, { status: 200, headers: { "content-type": "text/html" } });
    if (u.includes("p_report=CM802")) {
      searches++;
      return new Response(searchHtml, { status: 200, headers: { "content-type": "text/html" } });
    }
    if (u.includes("p_report=CM801")) {
      pages++;
      return new Response(pageHtml, { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unavailable", { status: 500 });
  };
  try {
    const event = () => ({ queryStringParameters: { codes: "COMP41760" }, headers: {}, env: {} });
    const [a, b] = await Promise.all([timetable.handler(event()), timetable.handler(event())]);
    assert.equal(a.statusCode, 200);
    assert.equal(b.statusCode, 200);
    assert.equal(searches, 2, "both cold requests fetched the timetable upstream");
    assert.equal(pages, 2);
    assert.equal(map.size, 1, "only one cache key exists after both writes");
    const key = [...map.keys()][0];
    assert.equal(key, "csnl-timetable/batch:COMP41760");
    const cached = map.get(key);
    assert.ok(cached.payload.results.COMP41760.found);
    assert.deepEqual(Object.keys(cached.payload.results), ["COMP41760"], "one result per requested module code");
    const bodyA = JSON.parse(a.body);
    const bodyB = JSON.parse(b.body);
    assert.deepEqual(Object.keys(bodyA.results), ["COMP41760"]);
    assert.deepEqual(Object.keys(bodyB.results), ["COMP41760"]);
  } finally {
    timetable.setStore(null);
    timetable.cache.clear();
    globalThis.fetch = savedFetch;
  }
});

test("service worker asset cache writes one entry per URL under a double fetch", async () => {
  const swSource = await read("sw.js");
  const cacheMap = new Map();
  class MockRequest {
    constructor(input, init) {
      this.url = typeof input === "string" ? new URL(input, "https://example.test/").href : input.url;
      this.method = (init && init.method) || (input && input.method) || "GET";
      this.mode = (init && init.mode) || (input && input.mode) || "cors";
      this.cache = init && init.cache;
    }
  }
  const cache = {
    async match(req) {
      const key = typeof req === "string" ? req : req.url;
      const hit = cacheMap.get(key);
      return hit ? hit.clone() : undefined;
    },
    async put(req, res) {
      await Promise.resolve();
      cacheMap.set(req.url, res);
    },
    async addAll() {},
  };
  const caches = {
    async open() {
      return cache;
    },
    async keys() {
      return ["csnl-picker-vtest"];
    },
    async delete() {
      return true;
    },
  };
  const listeners = {};
  let fetches = 0;
  const location = new URL("https://example.test/sw.js?v=test");
  const sandbox = {
    URL,
    Response,
    TextEncoder,
    TextDecoder,
    setTimeout,
    clearTimeout,
    console,
    Request: MockRequest,
    caches,
    fetch: async () => {
      fetches++;
      await Promise.resolve();
      return new Response("asset", { status: 200 });
    },
    importScripts: () => {},
    location,
    self: {
      location,
      CSNLSite: { shellPageUrls: () => ["/"], SHELL_ASSETS: [] },
      addEventListener(type, fn) {
        (listeners[type] || (listeners[type] = [])).push(fn);
      },
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
    },
  };
  vm.runInNewContext(swSource, sandbox, { filename: "sw.js" });
  const fetchHandler = listeners.fetch[0];
  const request = { url: "https://example.test/styles.css?v=1", method: "GET", mode: "cors" };
  const fire = () =>
    new Promise((resolve) => {
      fetchHandler({ request, respondWith: (promise) => Promise.resolve(promise).then(resolve) });
    });
  const [r1, r2] = await Promise.all([fire(), fire()]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(fetches, 2, "both cold asset fetches ran");
  assert.equal(cacheMap.size, 1, "both writes target the same URL key");
  assert.ok(cacheMap.has("https://example.test/styles.css?v=1"));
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
  assert.ok(app.includes("if (name && !(name in selection))"), "adding the same timetable name twice is a no-op guard");
  assert.ok(app.includes("if (passedModules.includes(code))"), "adding the same passed module twice is a no-op guard");
  assert.ok(app.includes("results[code] = data;"), "timings cache writes are keyed by module code");
  assert.ok(app.includes("compareData[slot] = { label: activeTimetable, codes, credits };"), "compare slots overwrite by slot key");
  const sw = await read("sw.js");
  assert.ok(sw.includes("cache.put(key, res.clone())"), "the service worker overwrites each cache URL key");
  const workflow = await read(".github/workflows/refresh-catalogue.yml");
  assert.match(workflow, /concurrency:/, "the scheduled refresh has a concurrency group");
  assert.match(workflow, /cancel-in-progress:\s*false/, "a running refresh is never cancelled by a second schedule");
});
