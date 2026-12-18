// Shared guard for the maintainer-only refresh paths.
//
// The scheduled refresh and the `force=1` refresh flags used to be open GET
// endpoints: anyone could trigger scrapes of UCD. They now require a POST with
// a shared secret (Cloudflare Pages env var / GitHub secret REFRESH_SECRET) and
// leave a minimum interval between runs. The guard lives here so the refresh
// function, the catalogue and the assessments endpoint check the same way.

"use strict";

const FORCE_MIN_INTERVAL_MS = 15 * 1000;

function methodOf(event) {
  return String((event && event.httpMethod) || "GET").toUpperCase();
}

function headerOf(event, name) {
  const headers = (event && event.headers) || {};
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) return String(headers[key] || "");
  }
  return "";
}

function configuredSecret(event) {
  if (event && event.env && event.env.REFRESH_SECRET) return String(event.env.REFRESH_SECRET);
  if (typeof process !== "undefined" && process.env && process.env.REFRESH_SECRET) {
    return String(process.env.REFRESH_SECRET);
  }
  return "";
}

function safeEqual(a, b) {
  a = String(a || "");
  b = String(b || "");
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

/** Check the shared secret on a refresh request. 503 when the host has no
    secret configured, 401 when the request does not carry it. */
function secretStatus(event) {
  const secret = configuredSecret(event);
  if (!secret) return { ok: false, statusCode: 503, body: "Refresh is not configured" };
  const supplied = headerOf(event, "x-refresh-secret");
  if (!supplied || !safeEqual(supplied, secret)) {
    return { ok: false, statusCode: 401, body: "Unauthorized" };
  }
  return { ok: true };
}

function errorResponse(statusCode, message, extraHeaders) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...(extraHeaders || {}),
    },
    body: JSON.stringify({ error: message }),
  };
}

function methodNotAllowed() {
  return errorResponse(405, "Method not allowed", { Allow: "POST" });
}

function tooMany(retryAfter) {
  return errorResponse(429, "Too many refresh requests; try again later", {
    "Retry-After": String(retryAfter || 1),
  });
}

/** One in-memory minimum interval, with a reset hook for tests. */
function makeInterval(ms) {
  let last = 0;
  return {
    check() {
      const now = Date.now();
      const left = ms - (now - last);
      if (last && left > 0) return { ok: false, retryAfter: Math.ceil(left / 1000) };
      last = now;
      return { ok: true };
    },
    reset() {
      last = 0;
    },
  };
}

module.exports = {
  FORCE_MIN_INTERVAL_MS,
  methodOf,
  headerOf,
  configuredSecret,
  safeEqual,
  secretStatus,
  errorResponse,
  methodNotAllowed,
  tooMany,
  makeInterval,
};
