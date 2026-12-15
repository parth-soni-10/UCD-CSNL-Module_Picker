// Shared UCD helpers for the function half of the site.
//
// This module has no routes and is never loaded by functions/_router.js: it is
// a plain Node module required by the three UCD-facing functions -
// catalogue.js, assessments.js and timetable.js - so each of them does not
// carry its own copy of the same HTTP and calendar rules.
//
// `netlify/` is listed in .assetsignore, so this file is never uploaded and
// never served.

"use strict";

// The year rule is the page's year rule: csnl-core.js holds the one copy, and
// the catalogue, the timetable proxy and the frontend all read it from there.
const { academicYear } = require("../../csnl-core.js");

// The node:zlib-free browser identity UCD answers without a challenge. The
// timetable proxy keeps its own (older Chrome) string on purpose: it talks to
// hub.ucd.ie, not www.ucd.ie, and that is what is measured to work there.
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

const DEFAULT_TIMEOUT_MS = 20000;

/**
 * GET a UCD page as text.
 *
 * `timeoutMs` aborts a slow page so one unreachable module page cannot hold a
 * request open. `accept` is omitted from the headers when it is empty, so a
 * caller that never sent an Accept header still does not send one.
 *
 * The body is read as bytes and gunzipped by hand when it starts with the gzip
 * magic: UCD sometimes answers with a gzip body that fetch() has not decoded
 * (no matching Content-Encoding). DecompressionStream is the portable form of
 * this - it exists in Node 18+ (the local dev server) and in the Workers
 * runtime, where node:zlib may not.
 */
async function fetchText(url, { timeoutMs = DEFAULT_TIMEOUT_MS, accept = "" } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: accept ? { "User-Agent": UA, Accept: accept } : { "User-Agent": UA },
      redirect: "follow",
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
      return await new Response(stream).text();
    }
    return new TextDecoder("utf-8").decode(bytes);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The academic year the site targets: it advances on 1 August, when UCD
 * publishes the next year's module set. The rule itself lives once, in
 * csnl-core.js, so the server functions and the page cannot disagree.
 */
function currentCatalogueYear() {
  return academicYear(new Date());
}

module.exports = { fetchText, currentCatalogueYear, DEFAULT_TIMEOUT_MS, UA };
