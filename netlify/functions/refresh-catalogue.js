// Scheduled catalogue refresh - runs twice a month, on the 1st and the 15th
// (one run in the workflow at .github/workflows/refresh-catalogue.yml, which
// calls this route on the deployed site three times with a short gap between
// passes; Pages has no cron triggers of its own). It was a daily schedule until
// 14 Oct 2026: UCD republishes the module list once a year, so checking it every
// day was ~365 scrapes to catch one change.
//
// Re-reads UCD's CSNL streams page on that schedule and updates the stored
// module list the moment UCD changes it (the page's `page_last_update` stamp is
// compared, so the blob is only rewritten when something actually changed).
// This keeps the offerings current even between the yearly publication cycle
// and with zero visitors. The GET endpoint (catalogue.js) also self-heals on
// every request, so the site never goes stale even if this ever fails.

"use strict";

const catalogueModule = require("./catalogue.js");
const assessmentsModule = require("./assessments.js");
const guard = require("./_guard.js");

// The workflow calls this route three times with a 20-second gap, so the
// minimum interval between runs stays below that while still stopping a loop
// of requests.
const REFRESH_MIN_INTERVAL_MS = 15000;

let storeBackend = null;
let lastRun = 0;

function setStore(backend) {
  storeBackend = backend;
}

async function readLast() {
  let stored = 0;
  if (storeBackend) {
    try {
      stored = Number(await storeBackend.get("csnl-refresh", "last")) || 0;
    } catch (e) {
      /* memory value still applies */
    }
  }
  return Math.max(stored, lastRun);
}

async function writeLast(value) {
  lastRun = value;
  if (storeBackend) {
    try {
      await storeBackend.set("csnl-refresh", "last", value);
    } catch (e) {
      /* memory value still applies */
    }
  }
}

// One return, at the end: the two refreshes run for their side effects and
// their logs, and the status is worked out once from what happened.
exports.handler = async (event) => {
  if (guard.methodOf(event) !== "POST") return guard.methodNotAllowed();
  const auth = guard.secretStatus(event);
  if (!auth.ok) return guard.errorResponse(auth.statusCode, auth.body);

  const now = Date.now();
  const last = await readLast();
  // Another request in this isolate may have reserved the slot while readLast
  // was awaiting the store. Re-check the in-memory value and reserve `lastRun`
  // synchronously before the next await so two same-millisecond calls cannot
  // both start a refresh pass.
  const latest = Math.max(last, lastRun);
  if (latest && now - latest < REFRESH_MIN_INTERVAL_MS) {
    return guard.tooMany(Math.ceil((REFRESH_MIN_INTERVAL_MS - (now - latest)) / 1000));
  }
  lastRun = now;
  await writeLast(now);

  let catalogueOk = true;
  try {
    // No `force`: the stamp-compare path re-reads the page and only rewrites
    // the blob when UCD has actually changed the module list.
    const catalogue = await catalogueModule.getCatalogue();
    console.log(
      `Catalogue checked: year=${catalogue.year}, themes=${catalogue.themes.length}, pageUpdated=${catalogue.pageUpdated}, source=${catalogue.source}`
    );
  } catch (e) {
    // Don't return early: the assessment scraper pulls its code list via
    // getCatalogue (which has its own fallbacks), so a streams-page hiccup
    // shouldn't leave the exam map stale for another day.
    catalogueOk = false;
    console.error("Catalogue refresh failed:", e);
  }

  let assessmentsOk = true;
  try {
    // Force one refresh pass so exam-assessment data stays current even with
    // zero visitors. Module pages change rarely, and a pass covers as much of
    // the map as the host's subrequest ceiling allows (see subrequestBudget in
    // assessments.js) - the three passes of one scheduled run together cover
    // the whole module list.
    const assessments = await assessmentsModule.getAssessments({ force: true });
    console.log(
      `Assessments refreshed: total=${assessments.total}, ok=${assessments.okCount}, year=${assessments.catalogueYear ?? "?"}`
    );
  } catch (e) {
    assessmentsOk = false;
    console.error("Assessments refresh failed:", e);
  }

  // 200 both fine, 207 one half failed, 500 both did. Same statuses as before.
  if (assessmentsOk) return { statusCode: catalogueOk ? 200 : 207, body: "ok" };
  return { statusCode: catalogueOk ? 207 : 500, body: catalogueOk ? "assessments failed" : "failed" };
};

exports.setStore = setStore;
// Exposed for tests.
exports._resetInterval = async () => {
  lastRun = 0;
  if (storeBackend) {
    try {
      await storeBackend.set("csnl-refresh", "last", 0);
    } catch (e) {
      /* ignore */
    }
  }
};

