// Shared rules for telling a UCD source failure apart from an app defect.
//
// The nightly harness fetches hundreds of pages from UCD. When UCD itself
// answers HTTP 500 (or drops the connection), every fetch fails at once and
// the naive checks turn that one source failure into dozens of false findings:
// "no Assessment Strategy table", "verdicts cover 0 modules", "filter removed
// nothing". These helpers keep retryable upstream errors in their own bucket so
// the harness can retry them briefly and then report one clear source failure.

"use strict";

// Retry delays for a transient failure: 1s, then 2s, then 4s.
function retryDelayMs(attempt) {
  return 1000 * (2 ** attempt);
}

function isRetryableStatus(status) {
  const code = Number(status);
  return code === 408 || code === 425 || code === 429 || (code >= 500 && code <= 599);
}

function statusFromMessage(message) {
  const m = String(message || "").match(/\bHTTP\s+(\d{3})\b/);
  return m ? parseInt(m[1], 10) : null;
}

function isRetryableMessage(message) {
  const status = statusFromMessage(message);
  if (status !== null) return isRetryableStatus(status);
  return /did not answer|fetch failed|ECONNRESET|ETIMEDOUT|socket hang up|network|aborted/i.test(
    String(message || "")
  );
}

// The timetable handler returns this placeholder for a module when its own
// cold-response budget expires before UCD answers. It is not a UCD error: the
// scrape is still running in the background and the endpoint sent a snapshot.
function isHandlerTimeoutMessage(message) {
  return /Timed out waiting for UCD/i.test(String(message || ""));
}

// True when the assessments endpoint returned the real scraped map. A cold
// start returns { error: "warming", results: {} }; an empty map is not data
// that every module has no exam data.
function assessmentMapReady(payload) {
  return !!(
    payload &&
    payload.results &&
    Object.keys(payload.results).length > 0 &&
    payload.error !== "warming"
  );
}

function assessmentMapState(payload) {
  if (!payload) return "unavailable";
  if (payload.error === "warming") return "cold-build warming (empty results)";
  if (!payload.results || Object.keys(payload.results).length === 0) {
    return `empty results${payload.error ? ` (${payload.error})` : ""}`;
  }
  return "ready";
}

// errors is an object code -> message, or a Map code -> message.
// Returns { upstream, other, incomplete, statusCounts }.
// `incomplete` is the local handler's cold-budget snapshot, kept apart from a
// UCD source failure and from an app defect.
function classifyErrors(errors) {
  const entries =
    errors instanceof Map ? [...errors.entries()] : Object.entries(errors || {});
  const upstream = [];
  const other = [];
  const incomplete = [];
  const statusCounts = {};
  for (const [code, raw] of entries) {
    const message = String(raw == null ? "unknown" : raw);
    const status = statusFromMessage(message);
    const item = { code, message, status };
    if (isHandlerTimeoutMessage(message)) {
      incomplete.push(item);
    } else if (isRetryableMessage(message)) {
      upstream.push(item);
      const key = status !== null ? `HTTP ${status}` : "network error";
      statusCounts[key] = (statusCounts[key] || 0) + 1;
    } else {
      other.push(item);
    }
  }
  return { upstream, other, incomplete, statusCounts };
}

// One sentence for the log, e.g.
// "upstream UCD returned HTTP 500 for 69 module(s) — this is a source failure, not an app defect".
function upstreamSummary(classified, noun = "module(s)") {
  const parts = Object.entries(classified.statusCounts || {}).map(
    ([label, count]) => `${label} for ${count} ${noun}`
  );
  if (!parts.length) return "";
  return `upstream UCD returned ${parts.join(", ")} — this is a source failure, not an app defect`;
}

module.exports = {
  retryDelayMs,
  isRetryableStatus,
  isRetryableMessage,
  isHandlerTimeoutMessage,
  assessmentMapReady,
  assessmentMapState,
  statusFromMessage,
  classifyErrors,
  upstreamSummary,
};
