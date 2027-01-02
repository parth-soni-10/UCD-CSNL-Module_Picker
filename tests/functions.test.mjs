/**
 * Fixture tests for the five function handlers and their parsers.
 *
 *   node --test tests/functions.test.mjs
 *
 * Each parser is fed a small HTML fixture from tests/fixtures (shaped like the
 * UCD pages it reads), and the handlers are checked for validation, auth,
 * method handling and rate limits without touching the live UCD site.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const fixture = (name) => readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

const catalogue = require("../netlify/functions/catalogue.js");
const assessments = require("../netlify/functions/assessments.js");
const timetable = require("../netlify/functions/timetable.js");
const suggestions = require("../netlify/functions/suggestions.js");

function memoryStore() {
  const map = new Map();
  return {
    async get(store, key) {
      return map.has(`${store}/${key}`) ? map.get(`${store}/${key}`) : null;
    },
    async set(store, key, value) {
      map.set(`${store}/${key}`, value);
    },
  };
}

/* ------------------------------------------------------------- parsers */

test("parseNlStreams reads the streams table, title and duplicate rows", async () => {
  const html = await fixture("nlstreams.html");
  const { streams, pageUpdated } = catalogue.parseNlStreams(html);

  assert.equal(pageUpdated, "10/12/2026");
  assert.equal(streams.length, 2);
  assert.equal(streams[0].name, "Artificial Intelligence");
  assert.deepEqual(
    streams[0].modules.map((m) => [m.code, m.kind, m.credits, m.semester]),
    [
      ["COMP41760", "core", 5, "Autumn"],
      ["COMP47980", "optional", 5, "Spring"],
    ]
  );
  assert.equal(streams[0].modules[0].title, "Artificial/Human Intelligence");
  assert.equal(streams[0].modules[1].title, "Generative AI & Language Models");
  // The fixture has the same module twice in one stream; one row survives.
  assert.equal(streams[1].modules.length, 1);

  const built = catalogue.buildFromStreams(streams, pageUpdated);
  assert.equal(built.verified, true);
  assert.equal(built.themes[0].courses[0].name, "Artificial/Human Intelligence (COMP41760)");
  assert.equal(built.themes[0].courses[1].comments, "Optional note");
});

test("parseNlStreams reads a module linked through hub.ucd.ie and keeps its credits", () => {
  const html = `<!doctype html><html><body>
    <script>var settings = { 'page_last_update': '11/09/2026' };</script>
    <article class="accordion-item">
      <h2><button class="accordion-button">Software Engineering</button></h2>
      <div class="accordion-body">
        <p>Optional Modules</p>
        <table>
          <tr>
            <td><a href="https://hub.ucd.ie/usis/!W_HU_MENU.P_PUBLISH?p_tag=MODULE&amp;MODULE=COMP47480" target="_blank" rel="noopener" title="Go to 'Contemporary Software Development (COMP47480)' page">Contemporary Software Development (COMP47480)</a></td>
            <td>2</td>
            <td>5</td>
            <td>&nbsp;</td>
          </tr>
        </table>
      </div>
    </article>
  </body></html>`;
  const { streams, pageUpdated } = catalogue.parseNlStreams(html);
  assert.equal(pageUpdated, "11/09/2026");
  assert.equal(streams.length, 1);
  assert.deepEqual(streams[0].modules.map((m) => [m.code, m.title, m.kind, m.credits, m.semester]), [
    ["COMP47480", "Contemporary Software Development", "optional", 5, "2"],
  ]);
  const built = catalogue.buildFromStreams(streams, pageUpdated);
  assert.equal(built.verified, true);
  assert.equal(built.themes[0].courses[0].name, "Contemporary Software Development (COMP47480)");
});

test("a stored catalogue that misses a page code is rebuilt even when pageUpdated matches", async () => {
  const savedFetch = globalThis.fetch;
  const store = memoryStore();
  catalogue.setStore(store);
  const html = await fixture("nlstreams.html");
  const old = {
    v: 8,
    year: 9999,
    pageUpdated: "10/12/2026",
    verified: true,
    themes: [{
      theme: "Artificial Intelligence",
      courses: [
        { name: "Artificial/Human Intelligence (COMP41760)", credits: 5, kind: "core", semester: "Autumn" },
        { name: "Generative AI & Language Models (COMP47980)", credits: 5, kind: "optional", semester: "Spring" },
      ],
    }],
  };
  await store.set("csnl-catalogue", "modules", old);
  globalThis.fetch = async (url) => {
    if (String(url).includes("nlstreams")) return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
    return new Response("unavailable", { status: 500 });
  };
  try {
    const fresh = await catalogue.getCatalogue();
    const codes = fresh.themes.flatMap((t) => t.courses.map((c) => c.name));
    assert.ok(codes.some((name) => name.includes("COMP40370")), "the missing page module is added back");
    const saved = await store.get("csnl-catalogue", "modules");
    assert.ok(saved.themes.some((t) => t.courses.some((c) => c.name.includes("COMP40370"))), "the rebuilt list is stored");
  } finally {
    globalThis.fetch = savedFetch;
    catalogue.setStore(null);
  }
});

test("a stored catalogue backfills assessment rows for a course that has none yet", async () => {
  const savedFetch = globalThis.fetch;
  const store = memoryStore();
  catalogue.setStore(store);
  assessments.setStore(store);
  const html = await fixture("nlstreams.html");
  const old = {
    v: 8,
    year: 9999,
    pageUpdated: "10/12/2026",
    verified: true,
    themes: [{
      theme: "Artificial Intelligence",
      courses: [
        { name: "Artificial/Human Intelligence (COMP41760)", credits: 5, kind: "core", semester: "Autumn" },
        { name: "Generative AI & Language Models (COMP47980)", credits: 5, kind: "optional", semester: "Spring" },
        { name: "Data Mining (COMP40370)", credits: 5, kind: "optional", semester: "Spring" },
      ],
    }],
  };
  await store.set("csnl-catalogue", "modules", old);
  await store.set("csnl-assessments", "map", {
    v: 3,
    generatedAt: "2026-12-24T00:00:00.000Z",
    results: {
      COMP41760: {
        status: "ok",
        hasFinalExam: true,
        components: [{ description: "Exam (In-person): Final exam", timing: "End of trimester", weight: 60 }],
      },
      COMP40370: {
        status: "ok",
        hasFinalExam: false,
        components: [{ description: "Assignment: Report", timing: "Week 10", weight: 100 }],
      },
    },
  });
  globalThis.fetch = async (url) => {
    if (String(url).includes("nlstreams")) return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
    return new Response("unavailable", { status: 500 });
  };
  try {
    const served = await catalogue.getCatalogue();
    const courses = served.themes.flatMap((t) => t.courses);
    const byCode = new Map(courses.map((c) => [c.name.match(/\(([^)]+)\)$/)[1], c]));
    assert.equal(byCode.get("COMP41760").assessments.length, 1, "the stored map fills the missing rows");
    assert.equal(byCode.get("COMP41760").assessments[0].weight, 60);
    assert.equal(byCode.get("COMP40370").assessments.length, 1);
    assert.equal(byCode.get("COMP47980").assessments, undefined, "a module with no stored rows stays without rows");
    const saved = await store.get("csnl-catalogue", "modules");
    assert.equal(saved.themes[0].courses[0].assessments.length, 1, "the backfilled rows are stored");
  } finally {
    globalThis.fetch = savedFetch;
    catalogue.setStore(null);
    assessments.setStore(null);
  }
});

test("health counts each module once and takes its exam count from the real rows", async () => {
  const store = memoryStore();
  catalogue.setStore(store);
  assessments.setStore(store);
  await store.set("csnl-catalogue", "modules", {
    v: 8,
    year: 2026,
    generatedAt: "2026-12-23T00:00:00.000Z",
    verified: true,
    themes: [
      { theme: "Stream A", courses: [
        { name: "Artificial/Human Intelligence (COMP41760)", credits: 5, assessments: [{ description: "Exam: Final exam", timing: "End of trimester", weight: 60 }] },
      ] },
      { theme: "Stream B", courses: [
        { name: "Artificial/Human Intelligence (COMP41760)", credits: 5, assessments: [{ description: "Exam: Final exam", timing: "End of trimester", weight: 60 }] },
        { name: "Data Mining (COMP40370)", credits: 5, assessments: [{ description: "Assignment: Report", timing: "Week 10", weight: 100 }] },
      ] },
    ],
  });
  try {
    const res = await catalogue.handler({ queryStringParameters: { action: "health" } });
    const body = JSON.parse(res.body);
    assert.equal(body.modules, 2, "cross-listed modules are counted once");
    assert.equal(body.assessments.modules, 2);
    assert.equal(body.assessments.examModules, 1);
  } finally {
    catalogue.setStore(null);
    assessments.setStore(null);
  }
});

test("the exam-verdict audit takes its baseline from the live catalogue, not a recorded count", async () => {
  const audit = await readFile(new URL("../tools/audit-exam-verdicts.js", import.meta.url), "utf8");
  const harness = await readFile(new URL("../tools/test-timetables.js", import.meta.url), "utf8");
  assert.doesNotMatch(audit, /AUDIT_BASELINE/);
  assert.doesNotMatch(audit, /included:\s*\d+\s*,\s*excluded:\s*\d+/);
  assert.ok(audit.includes("audit.included.length + audit.excluded.length !== audit.codes.length"));
  assert.ok(harness.includes("servedIncluded") && harness.includes("servedExcluded"));
  assert.ok(!harness.includes("AUDIT_BASELINE"));
});

test("harness retry helper separates transient UCD errors from app findings", () => {
  const upstream = require("../tools/harness-upstream.js");
  assert.equal(upstream.isRetryableStatus(500), true);
  assert.equal(upstream.isRetryableStatus(503), true);
  assert.equal(upstream.isRetryableStatus(429), true);
  assert.equal(upstream.isRetryableStatus(408), true);
  assert.equal(upstream.isRetryableStatus(404), false);
  assert.equal(upstream.isRetryableMessage("UCD search failed (HTTP 500)"), true);
  assert.equal(upstream.isRetryableMessage("HTTP 404"), false);
  assert.equal(upstream.isRetryableMessage("UCD did not answer within 15s"), true);
  assert.equal(upstream.retryDelayMs(0), 1000);
  assert.equal(upstream.retryDelayMs(1), 2000);
  assert.equal(upstream.retryDelayMs(2), 4000);
  const classified = upstream.classifyErrors({
    A: "UCD search failed (HTTP 500)",
    B: "HTTP 404",
  });
  assert.equal(classified.upstream.length, 1);
  assert.equal(classified.other.length, 1);
  assert.deepEqual(classified.statusCounts, { "HTTP 500": 1 });
  assert.match(
    upstream.upstreamSummary(classified, "module(s)"),
    /upstream UCD returned HTTP 500 for 1 module\(s\).*source failure, not an app defect/i
  );
});

test("runAudit retries a 500, keeps it out of nodata, and still flags a real missing table", async () => {
  const { runAudit } = require("../tools/audit-exam-verdicts.js");
  const htmlWithTable = await fixture("assessment.html");
  const calls = { AAA10010: 0, BBB20020: 0, CCC30030: 0, DDD40040: 0 };
  const catalogue = {
    themes: [
      {
        courses: [
          { name: "Module A (AAA10010)" },
          { name: "Module B (BBB20020)" },
          { name: "Module C (CCC30030)" },
          { name: "Module D (DDD40040)" },
        ],
      },
    ],
  };
  const audit = await runAudit({
    loadCatalogue: async () => catalogue,
    fetchPage: async (code) => {
      calls[code]++;
      if (code === "AAA10010") {
        const err = new Error("HTTP 500");
        err.status = 500;
        throw err;
      }
      if (code === "BBB20020") return "<html><body><h2>No assessment table here</h2></body></html>";
      if (code === "DDD40040") {
        const err = new Error("HTTP 404");
        err.status = 404;
        throw err;
      }
      return htmlWithTable;
    },
    sleep: async () => {},
  });
  assert.equal(calls.AAA10010, 3, "a 500 gets the initial request plus 2 retries");
  assert.equal(calls.DDD40040, 1, "a 404 is not retried");
  assert.equal(calls.BBB20020, 1, "a fetched page with no table is not retried");
  assert.deepEqual(audit.errors.sort(), ["AAA10010", "DDD40040"]);
  assert.equal(audit.errorDetails.get("AAA10010"), "HTTP 500");
  assert.equal(audit.errorDetails.get("DDD40040"), "HTTP 404");
  assert.deepEqual(audit.nodata, ["BBB20020"], "only a clean fetch with no table reaches nodata");
  assert.ok(audit.verdicts.has("CCC30030"), "a clean page still has a verdict");
  const classified = require("../tools/harness-upstream.js").classifyErrors(audit.errorDetails);
  assert.deepEqual(classified.upstream.map((x) => x.code), ["AAA10010"]);
  assert.deepEqual(classified.other.map((x) => x.code), ["DDD40040"]);
});

test("the timetable harness retries transient errors and does not blame the app for an empty upstream pool", async () => {
  const harness = await readFile(new URL("../tools/test-timetables.js", import.meta.url), "utf8");
  assert.match(harness, /TIMETABLE_RETRIES = 2/);
  assert.match(harness, /fetchTimetables\(codes, q\)/);
  assert.match(harness, /UPSTREAM FAILURE — \$\{upstreamSummary/);
  assert.match(harness, /the semester 1 timetable pool is empty because timetable data is unavailable/);
  assert.match(harness, /upstreamErrorCount > 0 && !appFailed/);
  assert.match(harness, /RESULT: UPSTREAM FAILURE/);
});

test("harness helpers keep the cold-response snapshot apart from UCD failures and data drift", () => {
  const upstream = require("../tools/harness-upstream.js");
  assert.equal(upstream.isHandlerTimeoutMessage("Timed out waiting for UCD"), true);
  assert.equal(upstream.isHandlerTimeoutMessage("UCD did not answer within 15s"), false);
  const classified = upstream.classifyErrors({
    A: "Timed out waiting for UCD",
    B: "UCD search failed (HTTP 500)",
    C: "HTTP 404",
  });
  assert.deepEqual(classified.incomplete.map((x) => x.code), ["A"]);
  assert.deepEqual(classified.upstream.map((x) => x.code), ["B"]);
  assert.deepEqual(classified.other.map((x) => x.code), ["C"]);
  assert.deepEqual(classified.statusCounts, { "HTTP 500": 1 });

  const warming = { v: 3, error: "warming", results: {}, total: 0, okCount: 0 };
  const ready = { v: 3, results: { COMP41760: { status: "ok", hasFinalExam: true } } };
  assert.equal(upstream.assessmentMapReady(warming), false);
  assert.equal(upstream.assessmentMapReady({ v: 3, results: {} }), false);
  assert.equal(upstream.assessmentMapReady(ready), true);
  assert.equal(upstream.assessmentMapState(warming), "cold-build warming (empty results)");
  assert.equal(upstream.assessmentMapState({} ), "empty results");
  assert.equal(upstream.assessmentMapState(null), "unavailable");
  assert.equal(upstream.assessmentMapState(ready), "ready");
});

test("the harness reports a cold snapshot clearly and still fails real served-map drift", async () => {
  const harness = await readFile(new URL("../tools/test-timetables.js", import.meta.url), "utf8");
  assert.match(harness, /isHandlerTimeoutMessage/);
  assert.match(harness, /INCOMPLETE RESPONSE/);
  assert.match(harness, /cold-start timing failure of the local harness server, not data drift/);
  assert.match(harness, /not an export defect/);
  assert.match(harness, /RESULT: INCOMPLETE — local server answered before UCD finished; not data drift/);
  assert.match(harness, /if \(servedReady\) \{[\s\S]*?served map disagrees with the fresh scrape/);
  assert.match(harness, /if \(servedReady\) \{[\s\S]*?verdict counts disagree with the served assessment map/);
});

test("the dev server gives cold scrapes time to finish, and the nightly harness sets that budget", async () => {
  const { functionBudgetMs, LOCAL_FUNCTION_BUDGET_MS } = require("../server.js");
  assert.ok(LOCAL_FUNCTION_BUDGET_MS >= 300000, "local cold scrapes are not cut off by the production budget");
  assert.equal(functionBudgetMs({}), LOCAL_FUNCTION_BUDGET_MS);
  assert.equal(functionBudgetMs({ FUNCTION_BUDGET_MS: "600000" }), 600000);
  assert.equal(functionBudgetMs({ FUNCTION_BUDGET_MS: "not-a-number" }), LOCAL_FUNCTION_BUDGET_MS);
  assert.equal(functionBudgetMs({ FUNCTION_BUDGET_MS: "0" }), LOCAL_FUNCTION_BUDGET_MS);

  const server = await readFile(new URL("../server.js", import.meta.url), "utf8");
  assert.match(server, /__budgetMs: FUNCTION_BUDGET_MS/);
  const workflow = await readFile(new URL("../.github/workflows/nightly-harness.yml", import.meta.url), "utf8");
  assert.match(workflow, /UCD_MIN_REQUEST_GAP_MS: "1000"/);
  const budget = /FUNCTION_BUDGET_MS:\s*"(\d+)"/.exec(workflow);
  assert.ok(budget, "the nightly workflow sets FUNCTION_BUDGET_MS");
  assert.ok(Number(budget[1]) >= 300000, "the nightly budget covers a paced cold scrape");
});

test("parseSearchResults and parseTimetable read the CM802/CM801 fixtures", async () => {
  const searchHtml = await fixture("timetable-search.html");
  const parsed = timetable.parseSearchResults(searchHtml);
  assert.deepEqual(parsed.years, ["2025/26", "2026/27"]);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].code, "COMP41760");
  assert.equal(parsed.rows[0].title, "Artificial/Human Intelligence");
  assert.match(parsed.rows[0].links[1], /p_report=CM801&p_parameters=A1B2C3D4/);
  assert.equal(parsed.titlesByCode.COMP41760, "Artificial/Human Intelligence");
  assert.equal(parsed.notTimetabled, false);

  const notTimetabled = timetable.parseSearchResults(
    '<table id="CM802-1Q"><tr><td>x</td><td>y</td></tr><tr><td colspan="2">This module is currently not timetabled</td></tr></table>'
  );
  assert.equal(notTimetabled.notTimetabled, true);

  const pageHtml = await fixture("timetable-page.html");
  const tt = timetable.parseTimetable(pageHtml, "COMP41760", "2026/27");
  assert.deepEqual(tt.trimesters, ["Autumn"]);
  assert.equal(tt.trimester, "Autumn");
  assert.equal(tt.classes.length, 2);

  const [lec, pra] = tt.classes;
  assert.equal(lec.type, "LEC");
  assert.equal(lec.day, "Thu");
  assert.equal(lec.startTime, "11:00");
  assert.equal(lec.endTime, "11:50");
  assert.equal(lec.location, "G-08.AG");
  assert.equal(lec.termCode, "202600");
  assert.equal(lec.crn, "40136");
  assert.deepEqual(lec.weeks, [1, 2]);
  assert.equal(lec.term, "1");

  assert.equal(pra.type, "PRA");
  assert.equal(pra.startTime, "12:00");
  assert.equal(pra.endTime, "12:50");
  assert.equal(pra.location, "L1.04-LEA");
  // The row lists two years; the current page year's term and CRN win.
  assert.equal(pra.termCode, "202600");
  assert.equal(pra.crn, "40137");
  assert.deepEqual(pra.weeks, [1]);
});

test("parseAssessment and hasFinalExam read the assessment fixture", async () => {
  const html = await fixture("assessment.html");
  const components = assessments.parseAssessment(html);
  assert.equal(components.length, 2);
  assert.equal(components[0].description, "Exam (In-person): 120 minutes final exam");
  assert.equal(components[0].timing, "End of trimester 2 hr");
  assert.equal(components[0].weight, 60);
  assert.equal(components[1].weight, 40);
  assert.equal(assessments.hasFinalExam(components), true);

  const midterm = assessments.parseAssessment(
    '<table id="CB100-30Q"><tr><td>In-class test</td><td>Week 9</td><td>No</td><td>No</td><td>20</td></tr></table>'
  );
  assert.equal(assessments.hasFinalExam(midterm), false);
  assert.equal(assessments.parseAssessment("<html><body>none</body></html>"), null);
});

test("parseDescription reads the full module description from the module page fixture", async () => {
  const html = await fixture("module-page.html");
  const full = assessments.parseDescription(html);
  assert.match(full, /^This course aims is to cover how text analytics/);
  assert.match(full, /Students will be expected to work offline on the lecture and practical materials\.$/);
  assert.ok(full.length > 1000, `expected the full text, got ${full.length} chars`);
  assert.doesNotMatch(full, /<[a-z/]/i, "no HTML tags survive");
  assert.doesNotMatch(full, /About this Module|Curricular information/);
  // A page with no description block yields an empty string, never invented text.
  assert.equal(assessments.parseDescription("<html><body>no descriptor</body></html>"), "");
  assert.equal(assessments.parseDescription(""), "");
  // Paragraph tags become spaces, entities decode, comments are dropped.
  const mini = assessments.parseDescription(
    '<p class="fw-bold fst-italic mt-3 text-center">Curricular information is subject to change.</p>' +
      '<section><div class="component-18__content component__content"><!-- note -->First &amp; second<br>line.</div></section>' +
      '<h2 class="heading-xl">About this Module</h2>'
  );
  assert.equal(mini, "First & second line.");
});

/* --------------------------------------------------------- suggestions */

test("suggestions validates input and stores one record", async () => {
  const store = memoryStore();
  suggestions.setStore(store);
  suggestions._resetRateLimit();

  const post = (fields, { ip = "198.51.100.21", type = "application/x-www-form-urlencoded", raw } = {}) =>
    suggestions.handler({
      httpMethod: "POST",
      headers: { "content-type": type, "cf-connecting-ip": ip },
      body: raw != null ? raw : new URLSearchParams(fields || {}).toString(),
    });

  const wrongMethod = await suggestions.handler({ httpMethod: "GET", headers: {} });
  assert.equal(wrongMethod.statusCode, 405);

  const empty = await post({});
  assert.equal(empty.statusCode, 400);
  assert.match(JSON.parse(empty.body).error, /Write a suggestion first/);

  const badEmail = await post({ suggestion: "Add a module", email: "not-an-email" });
  assert.equal(badEmail.statusCode, 400);
  assert.match(JSON.parse(badEmail.body).error, /email address/);

  const tooLarge = await post({}, { raw: "x".repeat(9000), ip: "198.51.100.22" });
  assert.equal(tooLarge.statusCode, 413);

  const bot = await post({ suggestion: "spam", "bot-field": "filled" }, { ip: "198.51.100.23" });
  assert.equal(bot.statusCode, 200);
  assert.equal(await store.get("csnl-suggestions", "list"), null, "a honeypot hit is dropped");

  const ok = await post(
    { name: "Student", email: "student@example.com", suggestion: "Please add COMP41730" },
    { ip: "198.51.100.24" }
  );
  assert.equal(ok.statusCode, 200);
  const body = JSON.parse(ok.body);
  assert.equal(body.ok, true);
  assert.equal(body.total, 1);
  const saved = await store.get("csnl-suggestions", "list");
  assert.equal(saved.length, 1);
  assert.equal(saved[0].suggestion, "Please add COMP41730");

  const asJson = await post(
    { suggestion: "JSON body works" },
    { ip: "198.51.100.25", type: "application/json", raw: JSON.stringify({ suggestion: "JSON body works" }) }
  );
  assert.equal(asJson.statusCode, 200);
  suggestions.setStore(null);
});

test("suggestions does not log the visitor's email or message when no store is wired", async () => {
  suggestions.setStore(null);
  suggestions._resetRateLimit();
  const logged = [];
  const original = console.log;
  console.log = (...args) => logged.push(args.map(String).join(" "));
  try {
    const res = await suggestions.handler({
      httpMethod: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "198.51.100.31" },
      body: new URLSearchParams({ name: "Student Name", email: "private.student@example.com", suggestion: "Please fix my private note" }).toString(),
    });
    assert.equal(res.statusCode, 200);
  } finally {
    console.log = original;
  }
  const text = logged.join("\n");
  assert.ok(text.includes("no store backend wired"), "the warning still says the store is missing");
  assert.ok(!text.includes("private.student@example.com"), "email must not be logged");
  assert.ok(!text.includes("Please fix my private note"), "suggestion text must not be logged");
  assert.ok(!text.includes("Student Name"), "name must not be logged");
});

test("suggestions limits one IP to 8 submissions per 10 minutes", async () => {
  suggestions.setStore(memoryStore());
  suggestions._resetRateLimit();
  const post = (ip, n) =>
    suggestions.handler({
      httpMethod: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": ip },
      body: new URLSearchParams({ suggestion: `A valid suggestion ${n}` }).toString(),
    });

  for (let i = 0; i < 8; i++) {
    assert.equal((await post("203.0.113.5", i)).statusCode, 200, `submission ${i + 1}`);
  }
  // Simulate the next request landing on another Worker isolate: the in-memory
  // list is empty, but the stored bucket must still refuse the 9th submission.
  suggestions._resetRateLimit();
  const blocked = await post("203.0.113.5", 8);
  assert.equal(blocked.statusCode, 429);
  assert.match(JSON.parse(blocked.body).error, /Too many suggestions/);

  // Another address still works.
  assert.equal((await post("203.0.113.6", 9)).statusCode, 200);
  suggestions.setStore(null);
  suggestions._resetRateLimit();
});

/* ------------------------------------------------------------- guard */

test("the refresh route requires POST, the shared secret and a minimum interval", async () => {
  const realGetCatalogue = catalogue.getCatalogue;
  const realGetAssessments = assessments.getAssessments;
  let catCalls = 0;
  let assCalls = 0;
  catalogue.getCatalogue = async () => {
    catCalls++;
    return { year: 2026, themes: [], pageUpdated: "10/12/2026", source: "fixture" };
  };
  assessments.getAssessments = async () => {
    assCalls++;
    return { total: 0, okCount: 0, catalogueYear: 2026 };
  };
  const refresh = require("../netlify/functions/refresh-catalogue.js");
  const savedSecret = process.env.REFRESH_SECRET;
  delete process.env.REFRESH_SECRET;

  try {
    await refresh._resetInterval();
    const request = (method, secret, env = { REFRESH_SECRET: "fixture-secret" }) => ({
      httpMethod: method,
      headers: secret ? { "x-refresh-secret": secret } : {},
      env,
    });

    assert.equal((await refresh.handler(request("GET", "fixture-secret"))).statusCode, 405);
    assert.equal((await refresh.handler(request("POST"))).statusCode, 401);
    assert.equal((await refresh.handler(request("POST", "wrong"))).statusCode, 401);
    assert.equal(
      (await refresh.handler(request("POST", "fixture-secret", {}))).statusCode,
      503,
      "no configured secret refuses the request"
    );

    const ok = await refresh.handler(request("POST", "fixture-secret"));
    assert.equal(ok.statusCode, 200);
    assert.equal(catCalls, 1);
    assert.equal(assCalls, 1);

    const soon = await refresh.handler(request("POST", "fixture-secret"));
    assert.equal(soon.statusCode, 429);
    assert.ok(soon.headers["Retry-After"], "a throttled refresh says when to retry");
    assert.equal(catCalls, 1);
  } finally {
    catalogue.getCatalogue = realGetCatalogue;
    assessments.getAssessments = realGetAssessments;
    refresh.setStore(null);
    await refresh._resetInterval();
    if (savedSecret !== undefined) process.env.REFRESH_SECRET = savedSecret;
  }
});

test("force=1 on the catalogue is POST-only, secret-guarded and throttled", async () => {
  const savedFetch = globalThis.fetch;
  const savedSecret = process.env.REFRESH_SECRET;
  delete process.env.REFRESH_SECRET;
  const store = memoryStore();
  catalogue.setStore(store);
  catalogue._resetForceInterval();
  const html = await fixture("nlstreams.html");

  try {
    const request = (method, secret, query = { force: "1" }) => ({
      httpMethod: method,
      queryStringParameters: query,
      headers: secret ? { "x-refresh-secret": secret } : {},
      env: { REFRESH_SECRET: "fixture-secret" },
    });

    assert.equal((await catalogue.handler(request("GET", "fixture-secret"))).statusCode, 405);
    assert.equal((await catalogue.handler(request("POST"))).statusCode, 401);

    globalThis.fetch = async (url) => {
      if (String(url).includes("nlstreams")) {
        return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
      }
      return new Response("unavailable", { status: 500 });
    };

    const ok = await catalogue.handler(request("POST", "fixture-secret"));
    assert.equal(ok.statusCode, 200);
    const body = JSON.parse(ok.body);
    assert.equal(body.themes.length, 2);

    const soon = await catalogue.handler(request("POST", "fixture-secret"));
    assert.equal(soon.statusCode, 429);

    // A normal public request is not affected by the force guard.
    const normal = await catalogue.handler({
      httpMethod: "GET",
      queryStringParameters: {},
      headers: {},
      env: {},
    });
    assert.equal(normal.statusCode, 200);
  } finally {
    globalThis.fetch = savedFetch;
    catalogue.setStore(null);
    catalogue._resetForceInterval();
    if (savedSecret !== undefined) process.env.REFRESH_SECRET = savedSecret;
  }
});

test("force=1 on assessments is POST-only and secret-guarded", async () => {
  const savedSecret = process.env.REFRESH_SECRET;
  delete process.env.REFRESH_SECRET;
  assessments._resetForceInterval();
  try {
    const request = (method, secret) => ({
      httpMethod: method,
      queryStringParameters: { force: "1" },
      headers: secret ? { "x-refresh-secret": secret } : {},
      env: { REFRESH_SECRET: "fixture-secret" },
    });
    assert.equal((await assessments.handler(request("GET", "fixture-secret"))).statusCode, 405);
    assert.equal((await assessments.handler(request("POST"))).statusCode, 401);
  } finally {
    assessments._resetForceInterval();
    if (savedSecret !== undefined) process.env.REFRESH_SECRET = savedSecret;
  }
});

/* ----------------------------------------------------------- timetable */

test("ucdGet reports a redirect and times out a slow UCD response", async () => {
  const savedFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response(null, { status: 302, headers: { location: "https://hub.ucd.ie/login" } });
    await assert.rejects(
      () => timetable.ucdGet("W_HU_REPORTING.P_LAUNCH_REPORT"),
      /UCD redirected \(HTTP 302 to https:\/\/hub\.ucd\.ie\/login\)/
    );

    globalThis.fetch = (url, options) =>
      new Promise((resolve, reject) => {
        options.signal.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      });
    await assert.rejects(
      () => timetable.ucdGet("W_HU_REPORTING.P_LAUNCH_REPORT", 20),
      /did not answer within/
    );
  } finally {
    globalThis.fetch = savedFetch;
  }
});

test("the timetable handler caps codes at 20 and serves a fixture timetable", async () => {
  const savedFetch = globalThis.fetch;
  const searchHtml = await fixture("timetable-search.html");
  const pageHtml = await fixture("timetable-page.html");
  timetable.cache.clear();

  try {
    const requested = [];
    for (let i = 0; i < 25; i++) requested.push(`FAKE${String(i).padStart(5, "0")}`);
    globalThis.fetch = async () => new Response("unavailable", { status: 500 });
    const rejected = await timetable.handler({
      queryStringParameters: { codes: requested.join(",") },
      headers: {},
      env: {},
    });
    assert.equal(rejected.statusCode, 200);
    const rejectedBody = JSON.parse(rejected.body);
    assert.equal(timetable.MAX_CODES, 20);
    assert.equal(Object.keys(rejectedBody.results).length, 20, "only 20 codes are accepted");

    let calls = 0;
    globalThis.fetch = async (url) => {
      calls++;
      const u = String(url);
      if (u.includes("p_report=CM802")) {
        return new Response(searchHtml, { status: 200, headers: { "content-type": "text/html" } });
      }
      if (u.includes("p_report=CM801")) {
        return new Response(pageHtml, { status: 200, headers: { "content-type": "text/html" } });
      }
      return new Response("unavailable", { status: 500 });
    };
    const response = await timetable.handler({
      queryStringParameters: { codes: "COMP41760" },
      headers: {},
      env: {},
    });
    assert.equal(response.statusCode, 200);
    const payload = JSON.parse(response.body);
    assert.equal(payload.errors && Object.keys(payload.errors).length, 0);
    const result = payload.results.COMP41760;
    assert.equal(result.found, true);
    assert.equal(result.classes.length, 2);
    assert.equal(result.classes[0].location, "G-08.AG");
    assert.equal(calls, 2, "one search and one timetable request");

    // fresh=1 inside the cooldown reuses the cached copy instead of asking UCD.
    const fresh = await timetable.fetchModuleWithCache("COMP41760", true);
    assert.equal(fresh.classes.length, 2);
    assert.equal(calls, 2, "fresh=1 must be throttled inside the cooldown");
    assert.ok(timetable.FRESH_COOLDOWN_MS >= 1000);
  } finally {
    globalThis.fetch = savedFetch;
    timetable.cache.clear();
  }
});

test("the timetable handler reports UCD failures in errors and never caches that response", async () => {
  const savedFetch = globalThis.fetch;
  const searchHtml = await fixture("timetable-search.html");
  const pageHtml = await fixture("timetable-page.html");
  timetable.cache.clear();
  try {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("p_report=CM802") && u.includes("COMP47980")) {
        return new Response("down", { status: 500 });
      }
      if (u.includes("p_report=CM802")) return new Response(searchHtml, { status: 200, headers: { "content-type": "text/html" } });
      if (u.includes("p_report=CM801")) return new Response(pageHtml, { status: 200, headers: { "content-type": "text/html" } });
      return new Response("unavailable", { status: 500 });
    };
    const res = await timetable.handler({ queryStringParameters: { codes: "COMP41760,COMP47980" }, headers: {}, env: {} });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(body.results.COMP41760, "the working module is still served");
    assert.equal(body.results.COMP47980, undefined, "a failed module is not in results");
    assert.match(body.errors.COMP47980, /HTTP 500|search failed/);
    assert.equal(res.headers["Cache-Control"], "no-store", "a partial response with errors must not be cached");

    timetable.cache.clear();
    const clean = await timetable.handler({ queryStringParameters: { codes: "COMP41760" }, headers: {}, env: {} });
    assert.equal(clean.headers["Cache-Control"], "public, max-age=60, s-maxage=1800", "a clean response keeps its browser cache and lets the edge keep it for 30 minutes");
  } finally {
    globalThis.fetch = savedFetch;
    timetable.cache.clear();
  }
});

test("the timetable handler reuses a clean batch from the KV-backed store and bypasses it for fresh or failing reads", async () => {
  const savedFetch = globalThis.fetch;
  const searchHtml = await fixture("timetable-search.html");
  const pageHtml = await fixture("timetable-page.html");
  timetable.cache.clear();
  const stored = new Map();
  const store = {
    async get(name, key) {
      return stored.has(`${name}/${key}`) ? stored.get(`${name}/${key}`) : null;
    },
    async set(name, key, value, options) {
      stored.set(`${name}/${key}`, value);
      assert.equal(options.ttlSeconds, 86400);
    },
  };
  timetable.setStore(store);
  try {
    let calls = 0;
    globalThis.fetch = async (url) => {
      calls++;
      const u = String(url);
      if (u.includes("p_report=CM802")) return new Response(searchHtml, { status: 200, headers: { "content-type": "text/html" } });
      if (u.includes("p_report=CM801")) return new Response(pageHtml, { status: 200, headers: { "content-type": "text/html" } });
      return new Response("unavailable", { status: 500 });
    };
    const first = await timetable.handler({ queryStringParameters: { codes: "COMP41760" }, headers: {}, env: {} });
    assert.equal(first.statusCode, 200);
    assert.equal(calls, 2, "first request reads UCD");
    assert.equal(stored.size, 1, "one clean batch is stored");

    timetable.cache.clear(); // prove the second response comes from the store, not the Map
    const second = await timetable.handler({ queryStringParameters: { codes: "COMP41760" }, headers: {}, env: {} });
    assert.equal(second.statusCode, 200);
    assert.equal(calls, 2, "second request is a store hit");
    assert.equal(JSON.parse(second.body).results.COMP41760.found, true);
    assert.deepEqual(second.headers, first.headers);

    timetable.cache.clear();
    const fresh = await timetable.handler({ queryStringParameters: { codes: "COMP41760", fresh: "1" }, headers: {}, env: {} });
    assert.equal(calls, 4, "fresh=1 bypasses the store and reads UCD again");
    assert.equal(fresh.headers["Cache-Control"], "no-store");

    // A response with errors is never written to the store.
    stored.clear();
    timetable.cache.clear();
    globalThis.fetch = async () => new Response("down", { status: 500 });
    const broken = await timetable.handler({ queryStringParameters: { codes: "COMP41760" }, headers: {}, env: {} });
    assert.equal(broken.headers["Cache-Control"], "no-store");
    assert.equal(stored.size, 0);
  } finally {
    timetable.setStore(null);
    timetable.cache.clear();
    globalThis.fetch = savedFetch;
  }
});

test("a timetable batch past its freshness window is served stale at once and refreshed in the background", async () => {
  const savedFetch = globalThis.fetch;
  const searchHtml = await fixture("timetable-search.html");
  const pageHtml = await fixture("timetable-page.html");
  timetable.cache.clear();
  const map = new Map();
  const store = {
    async get(name, key) {
      return map.has(`${name}/${key}`) ? map.get(`${name}/${key}`) : null;
    },
    async set(name, key, value, options) {
      map.set(`${name}/${key}`, value);
      assert.equal(options.ttlSeconds, 86400);
    },
  };
  timetable.setStore(store);
  const key = "csnl-timetable/batch:COMP41760";
  const savedAt = Date.now() - timetable.CACHE_TTL_MS - 5 * 60 * 1000;
  map.set(key, {
    savedAt,
    payload: {
      generatedAt: new Date(savedAt).toISOString(),
      source: "stale fixture",
      results: { COMP41760: { found: true, title: "Stale batch", classes: [] } },
      errors: {},
    },
  });
  let calls = 0;
  globalThis.fetch = async (url) => {
    calls++;
    await new Promise((resolve) => setTimeout(resolve, 5));
    const u = String(url);
    if (u.includes("p_report=CM802")) return new Response(searchHtml, { status: 200, headers: { "content-type": "text/html" } });
    if (u.includes("p_report=CM801")) return new Response(pageHtml, { status: 200, headers: { "content-type": "text/html" } });
    return new Response("unavailable", { status: 500 });
  };
  try {
    const res = await timetable.handler({ queryStringParameters: { codes: "COMP41760" }, headers: {}, env: {} });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.results.COMP41760.title, "Stale batch", "the cached batch answers immediately");
    assert.equal(body.refreshing, true);
    assert.equal(res.headers["Cache-Control"], "no-store", "the stale response is not edge-cached");
    assert.equal(calls, 0, "no UCD request blocks the response");
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.ok(calls >= 2, "the background pass starts after the response");
    const updated = map.get(key);
    assert.ok(updated.savedAt > savedAt, "the background pass replaces the stale KV copy");
    assert.equal(updated.payload.results.COMP41760.title, "Artificial/Human Intelligence", "the refreshed batch is stored");
  } finally {
    timetable.setStore(null);
    timetable.cache.clear();
    globalThis.fetch = savedFetch;
  }
});

test("a cold timetable batch answers within its budget and finishes in the background", async () => {
  const savedFetch = globalThis.fetch;
  const searchHtml = await fixture("timetable-search.html");
  const pageHtml = await fixture("timetable-page.html");
  timetable.cache.clear();
  const map = new Map();
  const store = {
    async get(name, key) {
      return map.has(`${name}/${key}`) ? map.get(`${name}/${key}`) : null;
    },
    async set(name, key, value) {
      map.set(`${name}/${key}`, value);
    },
  };
  timetable.setStore(store);
  let calls = 0;
  globalThis.fetch = async (url) => {
    calls++;
    await new Promise((resolve) => setTimeout(resolve, 40));
    const u = String(url);
    if (u.includes("p_report=CM802")) return new Response(searchHtml, { status: 200, headers: { "content-type": "text/html" } });
    if (u.includes("p_report=CM801")) return new Response(pageHtml, { status: 200, headers: { "content-type": "text/html" } });
    return new Response("unavailable", { status: 500 });
  };
  try {
    const res = await timetable.handler({
      queryStringParameters: { codes: "COMP41760" },
      headers: {},
      env: {},
      __budgetMs: 10,
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.match(body.errors.COMP41760, /Timed out waiting for UCD/);
    assert.equal(res.headers["Cache-Control"], "no-store");
    await new Promise((resolve) => setTimeout(resolve, 160));
    assert.ok(calls >= 2);
    assert.ok(map.has("csnl-timetable/batch:COMP41760"), "the background pass still warms the KV cache");
    const warmed = map.get("csnl-timetable/batch:COMP41760").payload;
    assert.equal(warmed.results.COMP41760.found, true);
  } finally {
    timetable.setStore(null);
    timetable.cache.clear();
    globalThis.fetch = savedFetch;
  }
});

test("the cold assessments handler answers a fast warming payload instead of blocking past its budget", async () => {
  const savedFetch = globalThis.fetch;
  assessments.setStore(null);
  globalThis.fetch = async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
    return new Response("<html><body>slow</body></html>", { status: 500 });
  };
  try {
    const before = Date.now();
    const res = await assessments.handler({ queryStringParameters: {}, headers: {}, env: {}, __budgetMs: 10 });
    const elapsed = Date.now() - before;
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.error, "warming");
    assert.equal(body.results && Object.keys(body.results).length, 0);
    assert.ok(elapsed < 100, `the handler returned in ${elapsed}ms instead of waiting for the scrape`);
    assert.ok(assessments.COLD_RESPONSE_BUDGET_MS <= 5000, "cold budget stays race-safe");
  } finally {
    assessments.setStore(null);
    globalThis.fetch = savedFetch;
  }
});

test("the router edge cache serves a clean public API response twice and skips no-store replies", async () => {
  const router = (await import("../functions/_router.js")).default;
  const { ROUTES } = await import("../functions/_router.js");
  const path = Object.keys(ROUTES).find((p) => p.endsWith("/timetable"));
  assert.ok(path, "the timetable route is registered");
  const original = ROUTES[path].handler;
  const savedCaches = globalThis.caches;
  const stored = new Map();
  const fakeCache = {
    async match(request) {
      const hit = stored.get(request.url);
      return hit ? hit.clone() : undefined;
    },
    async put(request, response) {
      stored.set(request.url, response.clone());
    },
  };
  globalThis.caches = { default: fakeCache };
  const calls = [];
  ROUTES[path].handler = async (event) => {
    calls.push(event);
    const fresh = event.queryStringParameters.fresh === "1";
    return {
      statusCode: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": fresh ? "no-store" : "public, max-age=60, s-maxage=1800",
      },
      body: JSON.stringify({ ok: true, codes: event.queryStringParameters.codes }),
    };
  };
  const env = {
    STORE_KV: { async get() { return null; }, async put() {} },
    ASSETS: { async fetch() { return new Response(""); } },
  };
  try {
    const pending = [];
    const ctx = { waitUntil(p) { pending.push(p); } };
    const make = (query) => new Request(`https://ucdcsnlmodulepicker.test${path}?${query}`);
    const first = await router.fetch(make("codes=A,B"), env, ctx);
    await Promise.all(pending);
    assert.equal(first.status, 200);
    assert.equal(calls.length, 1);

    const second = await router.fetch(make("codes=A,B"), env, ctx);
    assert.equal(second.status, 200);
    assert.equal(calls.length, 1, "second request is answered from the edge cache");
    assert.deepEqual(await second.json(), { ok: true, codes: "A,B" });

    const fresh = await router.fetch(make("codes=A,B&fresh=1"), env, ctx);
    assert.equal(fresh.headers.get("Cache-Control"), "no-store");
    assert.equal(calls.length, 2, "fresh=1 bypasses the cache and is not stored");
    await Promise.all(pending);
    assert.equal(stored.size, 1, "only the clean shared-cache URL is stored");
  } finally {
    ROUTES[path].handler = original;
    if (savedCaches === undefined) delete globalThis.caches;
    else globalThis.caches = savedCaches;
  }
});

/* ------------------------------------------------------ public errors */

test("public handlers return a fixed error message, not raw exception text", async () => {
  const router = await readFile(new URL("../functions/_router.js", import.meta.url), "utf8");
  const cat = await readFile(new URL("../netlify/functions/catalogue.js", import.meta.url), "utf8");
  const ass = await readFile(new URL("../netlify/functions/assessments.js", import.meta.url), "utf8");
  for (const [name, text] of [
    ["functions/_router.js", router],
    ["catalogue.js", cat],
    ["assessments.js", ass],
  ]) {
    assert.ok(text.includes('"Internal server error"'), `${name} must return a fixed message`);
    assert.doesNotMatch(
      text,
      /error:\s*String\(\([a-z]+ && [a-z]+\.message\) \|\| [a-z]+\)/,
      `${name} must not echo an exception message`
    );
  }
});

test("agent docs name the real timetable fields and the 20-code cap", async () => {
  const llms = await readFile(new URL("../llms.txt", import.meta.url), "utf8");
  const docs = await readFile(new URL("../functions/_agent-docs.js", import.meta.url), "utf8");
  for (const [name, text] of [
    ["llms.txt", llms],
    ["functions/_agent-docs.js", docs],
  ]) {
    assert.match(text, /up to 20/, `${name} must state the 20-code cap`);
    assert.match(text, /location/, `${name} must name the location field`);
    assert.doesNotMatch(text, /endTime, room/, `${name} must not name a room field`);
    assert.match(text, /typeLabel/, `${name} must list the real class fields`);
    assert.match(text, /X-Refresh-Secret/, `${name} must describe the refresh guard`);
  }
});
