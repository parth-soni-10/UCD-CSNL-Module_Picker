#!/usr/bin/env node
"use strict";

// Per-module exam-verdict audit — the permanent record behind hasFinalExam.
//
// For EVERY module in the CSNL catalogue (all NL themes) it fetches the
// module page's Assessment Strategy table and derives a three-way verdict:
//
//   INCLUDED   hasFinalExam() = true, with the exact triggering row, the
//              reason (end-of-trimester timing and/or "final exam" wording),
//              timing and weight;
//   EXCLUDED   hasFinalExam() = false, with every exam-typed row the module
//              lists and why each one was rejected (mid-term wording,
//              in-term week numbers, presentation component, …);
//   NO DATA    the page had no Assessment Strategy table (parse failed) —
//              the module is then judged only by its timetable EXAM/EXM rows.
//
// Usage:
//   node tools/audit-exam-verdicts.js            # print the full verdict list
//   node tools/audit-exam-verdicts.js --check    # exit 1 on count drift
//
// tools/test-timetables.js runs the same audit as section [7]: it compares
// every fresh verdict with the assessment map the site actually serves, module
// by module. There is no recorded count to go stale when UCD edits the CSNL
// list (it replaced EEEN40280 with COMP47480 in December 2026, which moved the
// real total from 40 to 41 included modules). The check here uses the live
// catalogue list itself: every current module must have a clean verdict.

const { getCatalogue } = require("../netlify/functions/catalogue.js");
const { parseAssessment, hasFinalExam } = require("../netlify/functions/assessments.js");
const { fetchText } = require("../netlify/functions/_ucd.js");
const {
  retryDelayMs,
  isRetryableStatus,
  isRetryableMessage,
  classifyErrors,
  upstreamSummary,
} = require("./harness-upstream.js");

// The initial attempt plus 2 retries for a transient upstream failure (HTTP 500,
// timeout, dropped connection). A missing table or HTTP 404 is never retried,
// and is still reported as a real finding.
const FETCH_ATTEMPTS = 3;

const REASON_END = /end\s+of\s+(the\s+)?(trimester|semester)/i;
const REASON_FINAL = /\bfinal\s+exam/i;
const EXAM_TYPED = /^\s*exam/i;

// Why does this row count (or, if exam-typed, why was it rejected)?
function classify(comp) {
  if (!EXAM_TYPED.test(comp.description || "")) return null;
  const timing = comp.timing || "";
  const reasons = [];
  if (REASON_END.test(timing)) reasons.push("end-of-trimester timing");
  if (REASON_FINAL.test(comp.description || "")) reasons.push('"final exam" wording');
  if (reasons.length) return { included: true, reasons };
  let why = "no end-of-trimester timing or final-exam wording";
  if (/mid-?term/i.test(comp.description || "")) why = "mid-term (description says mid-term)";
  else if (/present|interview/i.test(comp.description || "")) why = "presentation/interview component, not an exam sitting";
  else if (/in[- ]class/i.test(comp.description || "")) why = "in-class test inside the trimester";
  else {
    const weeks = [...timing.matchAll(/week\s*(\d{1,2})/gi)].map((m) => parseInt(m[1], 10)).filter((w) => w >= 1 && w <= 15);
    if (weeks.length && Math.max(...weeks) <= 11) why = `in-term sitting (week ${Math.min(...weeks)}-${Math.max(...weeks)}, before the final week)`;
  }
  return { included: false, why };
}

// Uses the shared UCD fetch helper so the audit is paced alongside the rest of
// the harness and handles gzip bodies the same way the functions do.
async function fetchPage(code) {
  return fetchText(`https://www.ucd.ie/modules/${code}`, {
    accept: "text/html,application/xhtml+xml",
  });
}

// Fetches every catalogue module page once and returns:
//   { codes, included, excluded, nodata, errors, verdicts, comps }
// where verdicts is a Map(code -> boolean) for every module with assessment
// data and comps is a Map(code -> parsed rows). Quiet — prints nothing.
async function runAudit(options = {}) {
  const loadCatalogue = options.loadCatalogue || getCatalogue;
  const getPage = options.fetchPage || fetchPage;
  const sleep = options.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const cat = await loadCatalogue();
  const seen = new Set();
  const codes = [];
  for (const t of cat.themes) {
    for (const c of t.courses) {
      const code = c.code || String(c.name).match(/\(([^)]+)\)\s*$/)?.[1];
      if (code && !seen.has(code)) { seen.add(code); codes.push(code); }
    }
  }

  const included = [];
  const excluded = [];
  const nodata = [];
  const errors = [];
  const errorDetails = new Map();
  const verdicts = new Map();
  const comps = new Map();
  let i = 0;
  async function worker() {
    while (i < codes.length) {
      const code = codes[i++];
      let rows = null;
      let failed = false;
      let lastError = null;
      for (let attempt = 0; attempt < FETCH_ATTEMPTS; attempt++) {
        try {
          rows = parseAssessment(await getPage(code));
          break;
        } catch (e) {
          lastError = e;
          const message = e && e.message ? e.message : String(e);
          const retryable = isRetryableStatus(e && e.status) || isRetryableMessage(message);
          if (attempt === FETCH_ATTEMPTS - 1 || !retryable) {
            failed = true;
            break;
          }
          await sleep(retryDelayMs(attempt));
        }
      }
      if (!rows) {
        if (failed) {
          // A fetch failure is not evidence that the page has no table. Keep
          // it in errors only, so an upstream 500 cannot become a false
          // "no Assessment Strategy table" finding for every module.
          errors.push(code);
          errorDetails.set(code, lastError && lastError.message ? lastError.message : String(lastError));
          continue;
        }
        nodata.push(code);
        continue;
      }
      comps.set(code, rows);
      const verdict = hasFinalExam(rows);
      verdicts.set(code, verdict);
      (verdict ? included : excluded).push(code);
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));

  return { codes, included, excluded, nodata, errors, errorDetails, verdicts, comps };
}

// Human-readable verdict detail for one module from its parsed rows.
function explain(code, rows) {
  const typed = rows.map((c) => ({ comp: c, res: classify(c) })).filter((x) => x.res);
  const verdict = hasFinalExam(rows);
  if (verdict) {
    const trig = typed.find((x) => x.res.included);
    return {
      verdict,
      lines: [
        `Exam-typed row that counts: "${(trig.comp.description || "").slice(0, 60)}" | ${trig.comp.timing} | ${trig.comp.weight == null ? "?" : trig.comp.weight + "%"} — ${trig.res.reasons.join(" + ")}`,
      ],
    };
  }
  const lines = typed.length
    ? typed.map((x) => `· "${(x.comp.description || "").slice(0, 70)}" | ${x.comp.timing} | ${x.comp.weight == null ? "?" : x.comp.weight + "%"} — excluded: ${x.res.why}`)
    : ["no exam-typed rows"];
  return { verdict, lines };
}

async function main() {
  const check = process.argv.includes("--check");
  const cat = await getCatalogue();
  console.log(`Auditing ${cat.themes.reduce((n, t) => n + t.courses.length, 0)} catalogue entries across ${cat.themes.length} NL themes (target year ${cat.year || "?"})\n`);

  const audit = await runAudit();
  for (const code of audit.codes) {
    if (audit.errors.includes(code)) { console.log(`  [ERROR]     ${code} — could not fetch the module page`); continue; }
    if (audit.nodata.includes(code)) { console.log(`  [NO DATA]   ${code} — no Assessment Strategy table on the page`); continue; }
    const { verdict, lines } = explain(code, audit.comps.get(code));
    if (verdict) console.log(`  [INCLUDED]  ${code} — ${lines[0]}`);
    else { console.log(`  [EXCLUDED]  ${code}`); for (const l of lines) console.log(`    ${l}`); }
  }

  console.log("\n================ EXAM-VERDICT AUDIT ================");
  console.log(`INCLUDED (final exam): ${audit.included.length} — ${audit.included.sort().join(", ")}`);
  console.log(`EXCLUDED (exam-free):  ${audit.excluded.length} — ${audit.excluded.sort().join(", ")}`);
  console.log(`NO DATA (no table):    ${audit.nodata.length}${audit.nodata.length ? " — " + audit.nodata.sort().join(", ") : ""}`);
  if (audit.errors.length) {
    const classified = classifyErrors(audit.errorDetails);
    if (classified.upstream.length) {
      console.log(`UPSTREAM FAILURE:      ${upstreamSummary(classified, "module page(s)")} — ${classified.upstream.map((x) => x.code).sort().join(", ")}`);
    }
    if (classified.other.length) {
      console.log(`FETCH ERRORS:          ${classified.other.map((x) => x.code).sort().join(", ")}`);
    }
  }

  if (check) {
    // The baseline is the real live catalogue: every module on UCD's current
    // CSNL list must have a clean verdict from its own page (no fetch error,
    // no missing assessment table). Counts follow the real list, so a module
    // swap upstream cannot leave a recorded number behind.
    const problems = [];
    if (audit.errors.length) {
      const classified = classifyErrors(audit.errorDetails);
      if (classified.upstream.length) problems.push(upstreamSummary(classified, "module page(s)"));
      if (classified.other.length) problems.push(`${classified.other.length} module page(s) could not be fetched: ${classified.other.map((x) => x.code).sort().join(", ")}`);
    }
    if (audit.nodata.length) problems.push(`${audit.nodata.length} module page(s) have no Assessment Strategy table: ${audit.nodata.sort().join(", ")}`);
    if (audit.included.length + audit.excluded.length !== audit.codes.length) {
      problems.push(`included ${audit.included.length} + excluded ${audit.excluded.length} does not cover the ${audit.codes.length} catalogue modules`);
    }
    if (problems.length) {
      console.log(`\nCHECK FAILED — the live catalogue has ${audit.codes.length} modules, but the audit is incomplete:\n  - ${problems.join("\n  - ")}`);
      process.exitCode = 1;
    } else {
      console.log(
        `\nCHECK OK — all ${audit.codes.length} live catalogue modules have a verdict from their UCD page (included ${audit.included.length}, excluded ${audit.excluded.length}).\nThe served assessment map is compared with this fresh scrape module by module in tools/test-timetables.js section [7].`
      );
    }
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error("Audit failed:", e);
    process.exit(1);
  });
}

module.exports = { runAudit, explain, classify };
