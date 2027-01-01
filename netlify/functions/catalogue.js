// Auto-refreshing module catalogue service - UCD-first.
//
// The module list comes from UCD's own CSNL page - "MSc Computer Science by
// Negotiated Learning" - which lists every module CSNL students can take,
// organized into the official streams with core/optional flags, semester,
// credits and comments:
//
//     https://www.ucd.ie/cs/study/postgraduate/nlstreams/
//
// This page is the authoritative, CSNL-only list, so there is no curated data
// to maintain and no auto-discovery to run: whatever UCD publishes there each
// year is exactly what the site offers. The page carries a `page_last_update`
// stamp, so the stored catalogue regenerates the moment UCD changes the list
// (new modules appear, retired ones disappear - with zero code changes).
//
// Fallback chain, in order:
//   1. the nlstreams page (parsed into the official streams);
//   2. UCD's generic current-year module catalogue (MODULESCURRENT), merged
//      with the committed seed - used only if the streams page is unreachable;
//   3. the committed modules.json (same data, frozen) - served if both are
//      unreachable. Timings stay live regardless of which list is served.
//
// Persistence: Cloudflare KV in production (wired by functions/_router.js);
// in-memory cache on the local dev server. Both are guarded, so the function
// works even without @netlify/blobs installed.

"use strict";

const FALLBACK = require("../../modules.json");

// The storage backend is injected by whichever host runs this module. The
// Netlify runtime used to supply @netlify/blobs automatically; the Cloudflare
// functions/_router.js now calls setStore() with a KV-backed reader/writer of
// the same shape - get(store, key) / set(store, key, value). With no backend
// the long-lived memory cache serves the instance, which is what the local
// dev server (server.js) relies on.
let storeBackend = null;

function setStore(backend) {
  storeBackend = backend;
}

const { fetchText, currentCatalogueYear } = require("./_ucd.js");
const guard = require("./_guard.js");
const forceInterval = guard.makeInterval(guard.FORCE_MIN_INTERVAL_MS);

const STORE_NAME = "csnl-catalogue";
const KEY = "modules";
const VERSION = 8; // bumped when the stored catalogue shape changes (8: + assessments)
const NL_STREAMS_URL = "https://www.ucd.ie/cs/study/postgraduate/nlstreams/";

// in-memory cache for the local dev server (long-lived process)
let memCache = null;

// ---------------------------------------------------------------------------
// Primary source: the official CSNL streams page
// ---------------------------------------------------------------------------

// Cells from the CSNL streams table. Tags are removed with no space, and
// entities are decoded twice (the page double-encodes `&amp;amp;`). The
// assessment scraper has its own cell cleaner with different rules - do not
// swap one for the other (see assessments.js `cleanCellTagsSpaced`).
function cleanCellTagsTight(s) {
  return s
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;amp;/g, "&")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function parseStreamTable(tbl, stream, kind) {
  if (!tbl) return;
  const rows = tbl.split(/<tr[^>]*>/).slice(1);
  for (const row of rows) {
    // Most rows link to ucd.ie/modules/CODE; a few only have a hub.ucd.ie
    // link whose code sits in the MODULE= query parameter.
    const codeM = row.match(/ucd\.ie\/modules\/([A-Za-z0-9]+)/i) ||
      row.match(/[?&](?:amp;)?MODULE=([A-Za-z0-9]+)/i);
    if (!codeM) continue;
    const tds = row.split(/<td[^>]*>/).slice(1).map(cleanCellTagsTight);
    const linkM = row.match(/title="Go to '([^']+)'/);
    // link titles can be double-encoded (e.g. &amp;amp;), so clean them too
    let title = linkM ? cleanCellTagsTight(linkM[1]) : tds[0];
    title = title.replace(/\s*\(([A-Z0-9]+)\)\s*$/, "").trim();
    const comments = (tds[3] || "").replace(/^&nbsp;?\s*$/, "");
    stream.modules.push({
      code: codeM[1].toUpperCase(),
      title,
      semester: tds[1] || "",
      credits: parseInt(tds[2] || "0", 10) || 0,
      comments,
      kind,
    });
  }
}

// Parses the nlstreams page into [{ name, modules: [{ code, title, semester,
// credits, comments, kind }] }]. Returns { streams, pageUpdated }.
function parseNlStreams(html) {
  const pageUpdatedM = html.match(/'page_last_update':\s*'([0-9]{2}\/[0-9]{2}\/[0-9]{4})'/);
  const pageUpdated = pageUpdatedM ? pageUpdatedM[1] : null;

  const items = html.split(/<article class="accordion-item"/).slice(1);
  if (!items.length) throw new Error("no stream panels found on the CSNL page");
  const streams = [];

  for (const item of items) {
    const nameM = item.match(/accordion-button[^>]*>([^<]+)</);
    if (!nameM) continue;
    const stream = { name: nameM[1].trim(), modules: [] };
    // Streams either split into Core/Optional sections, or have one flat table
    const coreM = item.match(/Core Modules<\/p>([\s\S]*?)<\/table>/);
    const optM = item.match(/Optional Modules<\/p>([\s\S]*?)<\/table>/);
    if (coreM || optM) {
      parseStreamTable(coreM && coreM[1], stream, "core");
      parseStreamTable(optM && optM[1], stream, "optional");
    } else {
      const body = item.match(/<div class="accordion-body">([\s\S]*)$/)[1];
      const tables = body.split(/<\/table>/);
      for (const t of tables) parseStreamTable(t, stream, "core");
    }
    streams.push(stream);
  }

  if (!streams.length) throw new Error("no streams parsed from the CSNL page");

  // Drop duplicate module rows within a stream (same code + semester)
  for (const s of streams) {
    const seen = new Set();
    s.modules = s.modules.filter((m) => {
      const k = m.code + "|" + m.semester;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }
  return { streams, pageUpdated };
}

// Self-check: do the served course codes exactly match the codes parsed from
// the CSNL page? Catches parser regressions (if UCD changes the page markup
// and rows silently drop) as well as fallback data, and is surfaced to the
// frontend so visitors can see the list was re-verified on load.
function verifyCatalogue(themes, pageCodes) {
  const served = new Set();
  for (const t of themes) for (const c of t.courses) served.add(parenCodeAsWritten(c.name).toUpperCase());
  const page = new Set(pageCodes.map((c) => String(c).toUpperCase()));
  const extra = [...served].filter((c) => !page.has(c));
  const missing = [...page].filter((c) => !served.has(c));
  return { verified: extra.length === 0 && missing.length === 0, extra, missing };
}

function buildFromStreams(streams, pageUpdated) {
  const themes = streams.map((s) => ({
    theme: s.name,
    courses: s.modules.map((m) => ({
      name: `${m.title} (${m.code})`,
      credits: m.credits,
      kind: m.kind,
      semester: m.semester,
      comments: m.comments || undefined,
    })),
  }));
  const check = verifyCatalogue(
    themes,
    streams.flatMap((s) => s.modules.map((m) => m.code))
  );
  return {
    source: "ucd.ie/cs/study/postgraduate/nlstreams",
    pageUpdated,
    generatedAt: new Date().toISOString(),
    themes,
    verified: check.verified,
  };
}

// ---------------------------------------------------------------------------
// Fallback: UCD's generic module catalogue (used if the streams page is down)
// ---------------------------------------------------------------------------

// Fetches UCD's official current-year module catalogue and normalizes it to
// a map keyed by module code. Returns { termYear, byCode }.
async function fetchUcdCatalogue() {
  const page = await fetchText(
    "https://hub.ucd.ie/usis/!W_HU_MENU.P_PUBLISH?p_tag=MODULESCURRENT"
  );
  const tokenMatch = page.match(
    /W_HU_REPORTING\.P_JSON_QUERY\?p_format=ARRAY&p_query=CB470-1&p_parameters=([A-F0-9]+)/
  );
  if (!tokenMatch) throw new Error("module catalogue token not found");
  const jsonText = await fetchText(
    `https://hub.ucd.ie/usis/W_HU_REPORTING.P_JSON_QUERY?p_format=ARRAY&p_query=CB470-1&p_parameters=${tokenMatch[1]}`,
    { timeoutMs: 30000 }
  );
  const json = JSON.parse(jsonText);
  const rows = Array.isArray(json) ? json : json.data;
  if (!Array.isArray(rows) || rows.length === 0) throw new Error("empty module catalogue");

  const byCode = new Map();
  let termYear = null;
  for (const r of rows) {
    if (!Array.isArray(r) || r.length < 8) continue;
    const codeMatch = r[0].match(/MODULE=([A-Z0-9]{5,9})/);
    if (!codeMatch) continue;
    const code = codeMatch[1];
    if (!termYear) {
      const term = r[0].match(/TERMCODE=([0-9]{6})/);
      if (term) termYear = parseInt(term[1].slice(0, 4), 10);
    }
    const titleMatch = r[1].match(/<strong><a[^>]*>([^<]*)<\/a><\/strong>/);
    const title = (titleMatch ? titleMatch[1] : r[1].replace(/<[^>]*>/g, "")).trim();
    if (!title) continue;
    // the module descriptor (short description) follows the title in the cell
    const descRaw = r[1].match(/<div class="col-12 d-none d-sm-inline">([\s\S]*)$/);
    const description = descRaw ? cleanCellTagsTight(descRaw[1]) : "";
    const creditsMatch = r[6].match(/>([0-9.]+)</);
    byCode.set(code, {
      title,
      credits: creditsMatch ? parseFloat(creditsMatch[1]) : null,
      description,
    });
  }
  if (byCode.size === 0) throw new Error("no modules parsed from catalogue");
  return { termYear: termYear || currentCatalogueYear(), byCode };
}

// UCD's own descriptors sometimes reference module codes outside the CSNL
// list (e.g. prerequisites). The site only offers CSNL modules, so scrub
// those mentions to keep non-CSNL code strings off the page.
const CODE_RE = /\b[A-Z]{2,5}\d{3,6}\b/g;
function scrubNonCsnl(text, csnl) {
  return String(text).replace(CODE_RE, (m) => (csnl.has(m.toUpperCase()) ? m : "a related module"));
}

// Adds each module's short description (from the generic catalogue) to the
// stream courses. Best-effort: modules without a published descriptor keep
// none, and the frontend simply doesn't show one.
function attachDescriptions(themes, byCode) {
  if (!byCode) return themes;
  const csnl = new Set(themes.flatMap((t) => t.courses.map((c) => parenCodeAsWritten(c.name))));
  for (const t of themes) {
    for (const c of t.courses) {
      const entry = byCode.get(parenCodeAsWritten(c.name));
      if (entry && entry.description) c.description = scrubNonCsnl(entry.description, csnl);
    }
  }
  return themes;
}

// Attaches short descriptions to a freshly built catalogue object.
async function withDescriptions(cat) {
  try {
    const ucd = await fetchUcdCatalogue();
    cat.themes = attachDescriptions(cat.themes, ucd.byCode);
  } catch (e) {
    /* descriptions are a nice-to-have */
  }
  return cat;
}

// The code in "Title (CODE)", with its case left as written. The timetable
// proxy has its own, upper-casing copy - see `parenCodeUpper` there.
function parenCodeAsWritten(name) {
  const m = String(name).match(/\(([^)]+)\)\s*$/);
  return m ? m[1].trim() : name;
}

// One assessment row shape for every catalogue course: the frontend reads
// these three fields, so both attach paths build them the same way.
function assessmentRows(components) {
  return components.map((x) => ({
    description: x.description || "",
    timing: x.timing || "",
    weight: typeof x.weight === "number" ? x.weight : null,
  }));
}

// Attaches the scraped assessment components to each course, keyed by code:
// c.assessments = [{ description, timing, weight }]. The frontend renders
// the breakdown and derives the exam verdict itself from these rows (the
// weights are also the raw material for the exam rule, so the client and
// the server always agree by construction).
function attachAssessments(themes, assess) {
  if (!assess || !assess.results) return themes;
  for (const t of themes) {
    for (const c of t.courses) {
      const code = parenCodeAsWritten(c.name).toUpperCase();
      const r = assess.results[code];
      if (r && r.status === "ok" && Array.isArray(r.components) && r.components.length) {
        c.assessments = assessmentRows(r.components);
      }
    }
  }
  return themes;
}

// Fills in the assessment rows for any course that has none yet, from the
// stored assessment map (peek only - never triggers a scrape). This picks up
// a module that joined the CSNL list after the catalogue's rows were attached,
// so every course in the served catalogue carries its real assessment rows.
// Returns true when at least one course was filled in.
function attachMissingAssessments(themes, assess) {
  if (!assess || !assess.results) return false;
  let changed = false;
  for (const t of themes || []) {
    for (const c of t.courses || []) {
      if (Array.isArray(c.assessments) && c.assessments.length) continue;
      const code = parenCodeAsWritten(c.name).toUpperCase();
      const r = assess.results[code];
      if (r && r.status === "ok" && Array.isArray(r.components) && r.components.length) {
        c.assessments = assessmentRows(r.components);
        changed = true;
      }
    }
  }
  return changed;
}

// Merges the committed seed with UCD's generic catalogue, refreshing credits
// and attaching descriptions.
function buildFromGenericCatalogue(curated, ucd) {
  const csnl = new Set(curated.flatMap((t) => t.courses.map((c) => parenCodeAsWritten(c.name))));
  const themes = curated.map((t) => ({
    theme: t.theme,
    courses: t.courses.map((c) => {
      const u = ucd.byCode.get(parenCodeAsWritten(c.name));
      const course = { name: c.name, credits: u && u.credits != null ? u.credits : c.credits };
      if (u && u.description) course.description = scrubNonCsnl(u.description, csnl);
      return course;
    }),
  }));
  return {
    source: "ucd.ie module catalogue (fallback)",
    generatedAt: new Date().toISOString(),
    themes,
  };
}

// ---------------------------------------------------------------------------
// storage + orchestration
// ---------------------------------------------------------------------------

async function readStored() {
  if (storeBackend) {
    try {
      return await storeBackend.get(STORE_NAME, KEY);
    } catch (e) {
      /* fall through to memory cache */
    }
  }
  return memCache;
}

async function writeStored(value) {
  memCache = value;
  if (storeBackend) {
    try {
      await storeBackend.set(STORE_NAME, KEY, value);
    } catch (e) {
      /* memory cache still serves this instance */
    }
  }
}

// A stored list served because UCD's page could not be read must not look like
// it was checked just now. `verified` still says the list matched the page when
// it was built; `stale` says it was not re-read on this load, and
// `lastCheckedAt` says when that last real read was. Set on that path only.
function markStale(stored) {
  return {
    ...stored,
    stale: true,
    lastCheckedAt: stored.lastCheckedAt || stored.generatedAt || null,
  };
}

function catalogueCodeSet(themes) {
  const set = new Set();
  for (const t of themes || []) {
    for (const c of t.courses || []) {
      if (!c || !c.name) continue;
      set.add(parenCodeAsWritten(c.name).toUpperCase());
    }
  }
  return set;
}

async function getCatalogue(opts) {
  const force = opts && opts.force;
  const targetYear = currentCatalogueYear();
  const stored = await readStored();

  // The CSNL page is small and cheap; always re-check it so the list is fresh
  // the moment UCD edits it (the page_last_update stamp changes). The stored
  // blob still protects us when the page is temporarily unreachable.
  if (!force && stored && stored.v === VERSION && stored.year >= targetYear) {
    try {
      const html = await fetchText(NL_STREAMS_URL);
      const { streams, pageUpdated } = parseNlStreams(html);
      // Compare the actual codes too: UCD can add or remove a row without
      // changing the page_last_update stamp, and a stored list that misses a
      // row must be rebuilt rather than trusted just because the stamp matched.
      const storedCodes = catalogueCodeSet(stored.themes);
      const pageCodes = new Set(streams.flatMap((s) => s.modules.map((m) => m.code.toUpperCase())));
      const sameCodes = storedCodes.size === pageCodes.size && [...pageCodes].every((code) => storedCodes.has(code));
      if (stored.pageUpdated === pageUpdated && sameCodes) {
        // Page unchanged - but the stored catalogue may predate the assessment
        // export, or a module may have joined the list after its rows were
        // attached. Fill in any course that has no rows yet from the stored
        // assessment map (peek only) instead of serving it without them.
        try {
          const { peekStored } = require("./assessments.js");
          if (attachMissingAssessments(stored.themes, await peekStored())) {
            await writeStored(stored);
          }
        } catch (e) {
          /* nice-to-have */
        }
        return stored; // unchanged since we last looked
      }
      let fresh = await withDescriptions(buildFromStreams(streams, pageUpdated));
      try {
        // peek only - never trigger the multi-second assessment scrape here
        const { peekStored } = require("./assessments.js");
        fresh.themes = attachAssessments(fresh.themes, await peekStored());
      } catch (e) {
        /* assessments are a nice-to-have */
      }
      fresh.year = targetYear;
      fresh.v = VERSION;
      await writeStored(fresh);
      return fresh;
    } catch (e) {
      // Streams page down - serve what we have, marked stale so the page can
      // say the list was not re-checked on this load.
      if (stored) return markStale(stored);
    }
  }

  try {
    const html = await fetchText(NL_STREAMS_URL);
    const { streams, pageUpdated } = parseNlStreams(html);
    let fresh = await withDescriptions(buildFromStreams(streams, pageUpdated));
    try {
      // peek only - never trigger the multi-second assessment scrape here
      const { peekStored } = require("./assessments.js");
      fresh.themes = attachAssessments(fresh.themes, await peekStored());
    } catch (e) {
      /* assessment data is a nice-to-have - the catalogue still serves */
    }
    fresh.year = targetYear;
    fresh.v = VERSION;
    await writeStored(fresh);
    return fresh;
  } catch (e) {
    // streams page unreachable or unparseable - try UCD's generic catalogue
    try {
      const ucd = await fetchUcdCatalogue();
      const merged = buildFromGenericCatalogue(FALLBACK, ucd);
      merged.year = ucd.termYear;
      merged.v = VERSION;
      merged.verified = false; // couldn't re-read the CSNL page
      await writeStored(merged);
      return merged;
    } catch (e2) {
      // both unreachable - serve the committed seed
      return {
        v: VERSION,
        year: null,
        source: "committed modules.json (fallback)",
        themes: FALLBACK,
        verified: false, // couldn't re-read the CSNL page
      };
    }
  }
}

exports.handler = async (event) => {
  try {
    // Health/action endpoint: ?action=health returns service metadata -
    // catalogue and assessment freshness and counts - without the full
    // payload, so the site can show a data-health line and tooling can
    // monitor the scraper without downloading the catalogue.
    const params = (event && event.queryStringParameters) || {};
    if (params.force === "1") {
      if (guard.methodOf(event) !== "POST") return guard.methodNotAllowed();
      const auth = guard.secretStatus(event);
      if (!auth.ok) return guard.errorResponse(auth.statusCode, auth.body);
      const slot = forceInterval.check();
      if (!slot.ok) return guard.tooMany(slot.retryAfter);
    }
    if (params.action === "health") {
      // Health reads ONLY already-stored data - it never triggers a rebuild
      // (a cold health check would have to fetch the streams page, the UCD
      // catalogue and up to 68 module pages, ~15-30s - no basis for a status
      // line the page loads on every visit). Absence of stored data is the
      // signal itself; the first normal visit warms everything up.
      const stored = await readStored();
      const cat = stored || {};
      const themes = cat.themes || [];
      // Streams cross-list some modules, so count each module code once: the
      // health numbers must match the real module list (69 modules), not the
      // 76 rows with repeats. A stored list that misses assessment rows is
      // counted from its own rows, which is why the catalogue backfills them.
      const byCode = new Map();
      for (const c of themes.flatMap((t) => t.courses || [])) {
        const code = parenCodeAsWritten(c.name).toUpperCase();
        if (!byCode.has(code) || (!byCode.get(code).assessments && c.assessments)) byCode.set(code, c);
      }
      const courses = [...byCode.values()];
      const withAssess = courses.filter((c) => Array.isArray(c.assessments) && c.assessments.length);
      const { peekStored } = require("./assessments.js");
      const assessStore = await peekStored().catch(() => null);
      // The final-exam rule is written once, in assessments.js, so this count
      // cannot drift from the verdict the site actually uses. Required here,
      // inside the handler: assessments.js requires this module at load time,
      // so a top-level require would close a cycle.
      const { hasFinalExam } = require("./assessments.js");
      const examCount = withAssess.filter((c) => hasFinalExam(c.assessments)).length;
      return {
        statusCode: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=60" },
        body: JSON.stringify({
          ok: hasStoredData(stored),
          warmed: hasStoredData(stored),
          year: cat.year ?? null,
          generatedAt: cat.generatedAt || null,
          pageUpdated: cat.pageUpdated || null,
          verified: !!cat.verified,
          source: cat.source || null,
          themes: themes.length,
          modules: courses.length,
          assessments: {
            ok: withAssess.length > 0,
            modules: withAssess.length,
            examModules: examCount,
            generatedAt: (assessStore && assessStore.generatedAt) || null,
          },
        }),
      };
    }
    const catalogue = await getCatalogue({ force: params.force === "1" });
    return {
      statusCode: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=60",
      },
      body: JSON.stringify(catalogue),
    };
  } catch (e) {
    console.error("Catalogue handler failed:", (e && e.stack) || e);
    return {
      statusCode: 500,
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ error: "Internal server error" }),
    };
  }
};

exports.getCatalogue = getCatalogue; // used by the scheduled refresh function
exports.parenCodeAsWritten = parenCodeAsWritten; // shared with the timetable proxy
exports.attachAssessments = attachAssessments; // exposed for tests
exports.setStore = setStore; // used by functions/_router.js to inject the KV-backed store
exports.parseNlStreams = parseNlStreams; // exposed for tests
exports.buildFromStreams = buildFromStreams; // exposed for tests
exports.verifyCatalogue = verifyCatalogue; // exposed for tests
exports.cleanCellTagsTight = cleanCellTagsTight; // exposed for tests
exports._resetForceInterval = () => forceInterval.reset();

// A stored catalogue counts as "warmed" only when it's a real payload.
function hasStoredData(stored) {
  return !!(stored && Array.isArray(stored.themes) && stored.themes.length);
}
