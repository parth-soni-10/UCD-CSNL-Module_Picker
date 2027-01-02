// CSNL Module Picker - live timings from UCD, refreshed on every page load.

"use strict";

// Cache-busting version, read from this script's own <script src="app.js?v=…">
// tag while it is still executing - document.currentScript is null once the
// script has finished, and the service worker is registered from inside an
// async init that runs later. It names the worker's URL below, so bumping the
// one query in index.html installs a new worker *and* renames the cache it uses:
// the previous shell is dropped on activate rather than being served stale for
// one load after every deploy.
const APP_VERSION = (() => {
  try {
    const src = document.currentScript && document.currentScript.src;
    return src ? new URL(src, location.href).searchParams.get("v") || "1" : "1";
  } catch {
    return "1";
  }
})();

const FUNCTION_URL = "/.netlify/functions/timetable";
const CATALOGUE_URL = "/.netlify/functions/catalogue";
const BATCH_SIZE = 20; // modules per function call (fewer, bigger requests)
const PARALLEL_BATCHES = 4; // function calls run at once
const RETRY_PARALLEL = 3; // single-code retries run at once after a partial failure
// Auto-refresh cadence; matches the proxy's 30-min cache, so a background
// refresh only pulls new data from UCD once the server cache has expired.
const AUTO_REFRESH_MS = 30 * 60 * 1000;
// UCD's timetable uses Tue/Thu abbreviations
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const DAY_INDEX = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5 };
const HOUR_START = 8;
// Grid metrics live as CSS custom properties on .timetable-wrap (screen
// values here are fallbacks); the print stylesheet overrides them and
// app.js re-reads them on beforeprint so events stay aligned.
const FALLBACK_METRICS = { hourH: 62, headH: 44, timeW: 58 };
function gridMetrics() {
  const s = getComputedStyle(els.timetableWrap);
  const num = (name, fb) => {
    const v = parseFloat(s.getPropertyValue(name));
    return Number.isFinite(v) && v > 0 ? v : fb;
  };
  return {
    hourH: num("--hour-h", FALLBACK_METRICS.hourH),
    headH: num("--head-h", FALLBACK_METRICS.headH),
    timeW: num("--time-w", FALLBACK_METRICS.timeW),
  };
}

const LS_SELECTION = "csnlPicker:selection:v1";
const LS_ACTIVE = "csnlPicker:active:v1";
const LS_THEME = "csnlPicker:theme:v1";
const LS_TIMINGS = "csnlPicker:timings:v1"; // browser cache of fetched UCD timings
const LS_VIEW_TERM = "csnlPicker:viewTerm:v1";

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// ---------------------------------------------------------------------------
// state
// ---------------------------------------------------------------------------

const catalogue = []; // [{ theme, courses: [{ title, code, credits, kind, semester, comments }] }]
let catalogueLoaded = false;
const live = new Map(); // code -> timetable payload from the function
let selection = {}; // timetableName -> [{ code, offeringKey }]
let activeTimetable = "Default Timetable";
let timingFilter = "all"; // "all" | "live" | "none" | "failed" | "examfree" - module-list filter
let initialSideTab = ""; // side-panel tab read from ?tab=plans|saved|suggestions
let listFilters = CSNLCore.defaultListFilters(); // semester, kind, credits, level, non-COMP filter row
let viewTerm = "all"; // "all" | "1" | "2" - which semester the weekly grid shows
let ttView = "week"; // "week" | "day" | "list" - Studio timetable view
let ttDay = "Mon"; // day shown in the Studio Day view
let clashCount = 0; // number of clashing class pairs in the weekly grid
let examInfo = {}; // code -> { hasExam, label } - why a module is (not) exam-free
let lastTimingsAt = null; // when the live timetable payload was generated (freshness stamp)
let lastAssessAt = null; // when the exam map was generated (freshness stamp)
// Plan-builder preference filters ("avoid 9am", "no Friday", max modules/day)
let planPrefs = CSNLCore.defaultPlanPrefs();
let serviceHealth = null; // catalogue ?action=health payload (data-health line)
let comparePick = new Set(); // codes staged for the module comparison table
let assessRows = {}; // code -> assessment components from the module page scrape
let fullDescriptions = {}; // code -> full module description from the module page scrape
const descExpanded = new Set(); // codes whose full description is open on the card

// ---------------------------------------------------------------------------
// dom refs
// ---------------------------------------------------------------------------

const els = {
  courseList: document.getElementById("course-list"),
  search: document.getElementById("search"),
  moduleCount: document.getElementById("module-count"),
  listFilters: document.getElementById("list-filters"),
  filterClear: document.getElementById("filter-clear"),
  searchHint: document.getElementById("search-hint"),
  timingSummary: document.getElementById("timing-summary"),
  examFreeNote: document.getElementById("exam-free-note"),
  csnlBadge: document.getElementById("csnl-badge"),
  statusPill: document.getElementById("status-pill"),
  snapshotTotal: document.getElementById("snapshot-total"),
  snapshotLive: document.getElementById("snapshot-live"),
  snapshotNone: document.getElementById("snapshot-none"),
  snapshotClashes: document.getElementById("snapshot-clashes"),
  snapshotSemester: document.getElementById("snapshot-semester"),
  snapshotUpdated: document.getElementById("snapshot-updated"),
  statusText: document.getElementById("status-text"),
  refreshBtn: document.getElementById("refresh-btn"),
  progress: document.getElementById("fetch-progress"),
  progressFill: document.getElementById("fetch-progress-fill"),
  progressText: document.getElementById("fetch-progress-text"),
  totalCredits: document.getElementById("total-credits"),
  creditsBar: document.getElementById("credits-bar"),
  creditsBarTotal: document.getElementById("credits-bar-total"),
  creditsBarMarks: document.getElementById("credits-bar-marks"),
  summaryList: document.getElementById("summary-list"),
  creditsBreakdown: document.getElementById("credits-breakdown"),
  timetableSwitcher: document.getElementById("timetable-switcher"),
  newTimetableName: document.getElementById("new-timetable-name"),
  addTimetableBtn: document.getElementById("add-timetable-btn"),
  clearBtn: document.getElementById("clear-btn"),
  deleteTimetableBtn: document.getElementById("delete-timetable-btn"),
  timetableGrid: document.getElementById("timetable-grid"),
  timetableEvents: document.getElementById("timetable-events"),
  timetableWrap: document.querySelector(".timetable-wrap"),
  semSelector: document.getElementById("sem-selector"),
  timetableEmpty: document.getElementById("timetable-empty"),
  clashWarning: document.getElementById("clash-warning"),
  policyWarning: document.getElementById("policy-warning"),
  prereqWarning: document.getElementById("prereq-warning"),
  totalWarning: document.getElementById("total-warning"),
  printBtn: document.getElementById("print-btn"),
  printHeader: document.getElementById("print-header"),
  printModules: document.getElementById("print-modules"),
  shareBtn: document.getElementById("share-btn"),
  icsBtn: document.getElementById("ics-btn"),
  compareSel: document.getElementById("compare-sel"),
  comparePanel: document.getElementById("compare-panel"),
  toast: document.getElementById("toast"),
  freshness: document.getElementById("data-freshness"),
  prefNoEarly: document.getElementById("pref-no-early"),
  prefNoFriday: document.getElementById("pref-no-friday"),
  prefMaxPerDay: document.getElementById("pref-max-per-day"),
  exportSelBtn: document.getElementById("export-sel-btn"),
  importSelInput: document.getElementById("import-sel-input"),
  importSelBtn: document.getElementById("import-sel-btn"),
  compareBar: document.getElementById("compare-bar"),
  compareTable: document.getElementById("compare-table"),
  addCodeInput: document.getElementById("add-code-input"),
  addCodeSuggest: document.getElementById("add-code-suggest"),
  addCodeBtn: document.getElementById("add-code-btn"),
  addCodeError: document.getElementById("add-code-error"),
  themeToggle: document.getElementById("theme-toggle"),
  planTarget: document.getElementById("plan-target"),
  planSemester: document.getElementById("plan-semester"),
  planBtn: document.getElementById("plan-btn"),
  planNoExamBtn: document.getElementById("plan-noexam-btn"),
  planResults: document.getElementById("plan-results"),
  bestPlanBtn: document.getElementById("best-plan-btn"),
  bestPlanResults: document.getElementById("best-plan-results"),
  bestPlanSituation: document.getElementById("best-plan-situation"),
  bestPlanPassedInput: document.getElementById("best-plan-passed-input"),
  bestPlanPassedSuggest: document.getElementById("best-plan-passed-suggest"),
  bestPlanPassedNote: document.getElementById("best-plan-passed-note"),
  bestPlanPassedAdd: document.getElementById("best-plan-passed-add"),
  bestPlanPassedList: document.getElementById("best-plan-passed-list"),
  heroCreditPillText: document.getElementById("hero-credit-pill-text"),
  heroCreditPillTick: document.getElementById("hero-credit-pill-tick"),
  heroSummary: document.getElementById("hero-summary"),
  studioCreditsHeadingTotal: document.getElementById("studio-credits-heading-total"),
  studioCreditsRing: document.getElementById("studio-credits-ring"),
  studioCreditsStatus: document.getElementById("studio-credits-status"),
  studioCreditsLine: document.getElementById("studio-credits-line"),
  planHealth: document.getElementById("plan-health"),
  topSearchBtn: document.getElementById("top-search-btn"),
  topSearchLabel: document.getElementById("top-search-label"),
  ttViewSelector: document.getElementById("tt-view-selector"),
  ttDayPickWrap: document.getElementById("tt-day-pick-wrap"),
  ttDaySelect: document.getElementById("tt-day-select"),
  ttSemesterLabel: document.getElementById("tt-semester-label"),
  timetableList: document.getElementById("timetable-list"),
  mobileBestPlan: document.getElementById("studio-mobile-best-plan"),
  noTimesNotice: document.getElementById("no-times-notice"),
  noTimesNoticeText: document.getElementById("no-times-notice-text"),
  suggestForm: document.getElementById("suggest-form"),
  suggestSubmit: document.getElementById("suggest-submit"),
  suggestName: document.getElementById("suggest-name"),
  suggestEmail: document.getElementById("suggest-email"),
  suggestText: document.getElementById("suggest-text"),
  suggestError: document.getElementById("suggest-error"),
  suggestDone: document.getElementById("suggest-done"),
  bootScreen: document.getElementById("boot-screen"),
  bootFill: document.getElementById("boot-fill"),
  bootPercent: document.getElementById("boot-percent"),
  bootCountText: document.getElementById("boot-count-text"),
  bootSub: document.getElementById("boot-sub"),
  bootRetry: document.getElementById("boot-retry"),
};

// ---------------------------------------------------------------------------
// boot screen (full-screen loader during the initial live fetch)
// ---------------------------------------------------------------------------

function setAppInert(on) {
  // keep keyboard focus and interaction out of the app while the loader is up
  const topbar = document.querySelector(".topbar");
  const main = document.querySelector("main");
  if (topbar) topbar.inert = on;
  if (main) main.inert = on;
}

// Wait for the browser to paint the first frame after the real module list and
// timings render. The loader stays up until this resolves, so the student never
// sees an empty or half-built page.
function waitForFirstPaint() {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame !== "function" || document.hidden) {
      setTimeout(resolve, 0);
      return;
    }
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

function setBootLoading() {
  if (!els.bootScreen || els.bootScreen.classList.contains("done")) return;
  els.bootFill.style.width = "0%";
  els.bootPercent.textContent = "Loading";
  els.bootCountText.textContent = "Module list: loading… Timings: waiting";
}

function setBootTimings(done, total) {
  if (!els.bootScreen || els.bootScreen.classList.contains("done")) return;
  const safeTotal = Math.max(0, total);
  const pct = safeTotal ? Math.round((done / safeTotal) * 100) : 0;
  els.bootFill.style.width = `${pct}%`;
  els.bootPercent.textContent = `${done} / ${safeTotal}`;
  els.bootCountText.textContent = `Module list: ${safeTotal} module${safeTotal === 1 ? "" : "s"} · Timings fetched: ${done} of ${safeTotal}`;
}

function setBootCached(cached, total) {
  if (!els.bootScreen || els.bootScreen.classList.contains("done")) return;
  const safeTotal = Math.max(0, total);
  const safeCached = Math.min(Math.max(0, cached), safeTotal);
  const pct = safeTotal ? Math.round((safeCached / safeTotal) * 100) : 0;
  els.bootFill.style.width = `${pct}%`;
  els.bootPercent.textContent = `${safeCached} / ${safeTotal}`;
  els.bootCountText.textContent = `Module list: ${safeTotal} module${safeTotal === 1 ? "" : "s"} · Timings cached: ${safeCached} of ${safeTotal} · Checking UCD…`;
}

// Analytics is useful but never worth competing with the loader's first
// paint or the page becoming usable. Load it once the loader clears.
function loadDeferredAnalytics() {
  const tag = document.querySelector("script[data-defer-analytics][src]");
  if (!tag) return;
  const script = document.createElement("script");
  script.type = "module";
  script.src = tag.getAttribute("src");
  const beacon = tag.getAttribute("data-cf-beacon");
  if (beacon) script.setAttribute("data-cf-beacon", beacon);
  document.body.appendChild(script);
}

function finishBoot() {
  els.bootScreen.setAttribute("aria-busy", "false");
  els.bootScreen.classList.add("done");
  setAppInert(false);
  loadDeferredAnalytics();
  // visibility is not a compositor transition (Lighthouse flags it), so the
  // loader fades on opacity alone and becomes hidden once that fade ends.
  let hidden = false;
  let fallback = 0;
  const hideBoot = () => {
    if (hidden) return;
    hidden = true;
    els.bootScreen.classList.add("gone");
  };
  const onTransitionEnd = (e) => {
    if (e.target !== els.bootScreen || e.propertyName !== "opacity") return;
    els.bootScreen.removeEventListener("transitionend", onTransitionEnd);
    clearTimeout(fallback);
    hideBoot();
  };
  els.bootScreen.addEventListener("transitionend", onTransitionEnd);
  fallback = setTimeout(() => {
    els.bootScreen.removeEventListener("transitionend", onTransitionEnd);
    hideBoot();
  }, 400);
}

function failBoot(message) {
  els.bootSub.textContent = message;
  els.bootCountText.classList.add("error");
  els.bootCountText.textContent = "Timings unavailable. Retry";
  els.bootRetry.classList.remove("hidden");
  els.bootScreen.setAttribute("aria-busy", "false");
  setAppInert(false);
}

els.bootRetry.addEventListener("click", () => location.reload());

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const scrollBehavior = () =>
  matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";

// View Transitions API for in-page filter and section redraws. Where the
// browser does not support it, or the visitor prefers reduced motion, the same
// redraw runs at once with no transition.
function withViewTransition(update) {
  if (typeof update !== "function") return update;
  if (
    typeof document.startViewTransition !== "function" ||
    matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    return update();
  }
  try {
    const started = document.startViewTransition(update);
    if (started && started.updateCallbackDone && started.updateCallbackDone.catch) {
      started.updateCallbackDone.catch(() => {});
    }
    return started;
  } catch (err) {
    return update();
  }
}

// Shared with csnl-core.js and the timetable harness.
const offeringKey = CSNLCore.offeringKey;

// One selection entry for every class in the chosen offering of each required
// session (lecture, practical, ...). Applying a plan uses this so a module with
// more than one session keeps all of them.
function selectionEntriesFromPick(mods, picked) {
  const entries = [];
  const seen = new Set();
  mods.forEach((m, i) => {
    for (const cls of picked[i] || []) {
      const key = offeringKey(cls);
      const id = m.code + "|" + key;
      if (seen.has(id)) continue;
      seen.add(id);
      entries.push({ code: m.code, offeringKey: key });
    }
  });
  return entries;
}

// The first offering of every required session, used when a module is added
// without a solver (theme cores).
function defaultSelectionEntries(code, data) {
  const entries = [];
  const seen = new Set();
  // A module with no published class rows can still join the plan: one entry
  // with an empty offering key carries its credits and CSNL rules, and puts
  // nothing on the weekly grid.
  const classes = data && Array.isArray(data.classes) ? data.classes : [];
  if (!classes.length) return [{ code, offeringKey: "" }];
  for (const session of CSNLCore.classSessionGroups(classes)) {
    const option = session.options[0];
    if (!option) continue;
    for (const cls of option) {
      const key = offeringKey(cls);
      const id = code + "|" + key;
      if (seen.has(id)) continue;
      seen.add(id);
      entries.push({ code, offeringKey: key });
    }
  }
  return entries;
}

function loadState() {
  try {
    const s = JSON.parse(localStorage.getItem(LS_SELECTION) || "{}");
    // A plan saved by an older version is migrated, not rejected: a missing
    // offering key or a plain code entry is filled in.
    selection = CSNLCore.migrateSelection(s);
  } catch (e) {
    /* ignore - a broken saved plan starts empty */
  }
  try {
    const a = localStorage.getItem(LS_ACTIVE);
    if (a) activeTimetable = a;
  } catch (e) {
    /* ignore */
  }
  try {
    const v = localStorage.getItem(LS_VIEW_TERM);
    if (v === "1" || v === "2" || v === "all") viewTerm = v;
  } catch (e) {
    /* ignore */
  }
  if (!selection[activeTimetable]) selection[activeTimetable] = [];
}

function saveState() {
  localStorage.setItem(LS_SELECTION, JSON.stringify(selection));
  localStorage.setItem(LS_ACTIVE, activeTimetable);
}

// --- undo toast -------------------------------------------------------------
// A single toast element, reused for the Clear-Selection undo, link copies
// and ICS feedback. Auto-hides after `ms`; the undo action runs once.
let toastTimer = null;
let toastUndo = null;
function showToast(message, undo, ms) {
  if (!els.toast) return;
  toastUndo = undo || null;
  els.toast.innerHTML =
    `<span class="toast-msg">${esc(message)}</span>` +
    (toastUndo ? `<button class="toast-undo" type="button">Undo</button>` : "");
  els.toast.classList.add("show");
  els.toast.setAttribute("role", "status");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.classList.remove("show");
    toastUndo = null;
  }, ms || 6000);
}

document.addEventListener("click", (e) => {
  if (!e.target.closest(".toast-undo")) return;
  const fn = toastUndo;
  toastUndo = null;
  if (els.toast) els.toast.classList.remove("show");
  if (fn) fn();
});

// Snapshot the active selection so Clear / Use-this-plan can be undone.
function snapshotSelection() {
  return currentSelection().slice();
}
function restoreSelection(snapshot, label) {
  selection[activeTimetable] = snapshot;
  saveState();
  refreshUI();
  syncUrl();
  showToast(`${label} restored.`, null, 3000);
}

// --- browser cache of fetched UCD timings -----------------------------------
// The full `live` payloads are cached in localStorage so a returning visit
// renders instantly from the saved timetables, then refreshes in the
// background from UCD (stale-while-revalidate). Nothing here ever replaces
// the live fetch - the cache only makes the first paint immediate, and a
// cached timetable from any OTHER academic year is never restored (it would
// be stale).

// The academic year the site plans for (matches the proxy and catalogue):
// it advances on 1 August, when UCD publishes the next year's module set. The
// rule and its label live in csnl-core.js, so the page, the tests and the
// harness cannot disagree about which year they mean.
function currentCatalogueYear() {
  return CSNLCore.academicYear(new Date());
}
function targetYearString() {
  return CSNLCore.yearLabel((catalogueMeta && catalogueMeta.year) || currentCatalogueYear());
}

// A cached timetable is usable for the first paint only if it belongs to the
// current target year. "No timetable" entries carry no classes and stay (the
// live refresh replaces them once UCD publishes a schedule).
function cacheEntryUsable(data) {
  if (!data || typeof data !== "object") return false;
  if (!data.classes || !Array.isArray(data.classes) || !data.classes.length) return true;
  return !!data.year && data.year === targetYearString();
}

function loadTimingsCache() {
  try {
    const raw = localStorage.getItem(LS_TIMINGS);
    if (!raw) return 0;
    const { results } = JSON.parse(raw);
    if (!results || typeof results !== "object") return 0;
    let n = 0;
    let dropped = 0;
    for (const [code, data] of Object.entries(results)) {
      if (cacheEntryUsable(data)) {
        live.set(code, normalizeTimetable(data));
        n++;
      } else {
        dropped++;
        delete results[code]; // scrub stale-year entries so they can't resurface
      }
    }
    if (dropped) {
      try {
        localStorage.setItem(LS_TIMINGS, JSON.stringify({ savedAt: Date.now(), results }));
      } catch (e) {
        /* best-effort scrub */
      }
    }
    return n;
  } catch (e) {
    return 0; // private mode / quota - just fetch live as before
  }
}

// Shared with csnl-core.js and the timetable harness: merge class rows that
// share one offeringKey so weeks and date bounds cover all terms.
const normalizeTimetable = CSNLCore.normalizeTimetable;

function saveTimingsCache() {
  try {
    const keep = new Set(curatedCodes());
    const results = {};
    for (const [code, data] of live) {
      if (keep.has(code) && data) results[code] = data;
    }
    localStorage.setItem(
      LS_TIMINGS,
      JSON.stringify({ savedAt: Date.now(), results })
    );
  } catch (e) {
    /* quota exceeded / private mode - cache is best-effort */
  }
}

// deterministic per-module hue; the CSS turns it into theme-aware event colors
function hueFor(code) {
  let hash = 0;
  for (const ch of code) hash = ch.charCodeAt(0) + ((hash << 5) - hash);
  return Math.abs(hash) % 360;
}

// ---------------------------------------------------------------------------
// semester awareness
// ---------------------------------------------------------------------------

// UCD's academic year: Semester 1 (Autumn) = Aug-Dec, Semester 2 (Spring) = Jan-May
function getCurrentSemester() {
  const month = new Date().getMonth(); // 0-indexed
  // Aug(7) - Dec(11) = Semester 1
  // Jan(0) - May(4) = Semester 2
  // Jun(5) - Jul(6) = break (return null)
  if (month >= 7 || month <= 4) return month >= 7 ? "1" : "2";
  return null; // summer break
}

// ---------------------------------------------------------------------------
// theme (light / dark / system)
// ---------------------------------------------------------------------------

function systemPrefersDark() {
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === "dark" || theme === "light") {
    root.setAttribute("data-theme", theme);
  } else {
    root.removeAttribute("data-theme"); // follow the OS
  }
  const dark = theme === "dark" || (!theme && systemPrefersDark());
  els.themeToggle.setAttribute("aria-pressed", String(dark));
}

function initTheme() {
  let stored = null;
  try {
    stored = localStorage.getItem(LS_THEME);
  } catch (e) {
    /* ignore */
  }
  // A stored choice wins; otherwise the picker opens light. The OS preference
  // is deliberately not followed, so the page has one first impression.
  applyTheme(stored === "dark" ? "dark" : "light");

  els.themeToggle.addEventListener("click", () => {
    // first click makes the choice explicit; afterwards it's a plain toggle
    const explicit = document.documentElement.getAttribute("data-theme");
    const isDark = explicit === "dark" || (!explicit && systemPrefersDark());
    const next = isDark ? "light" : "dark";
    try {
      localStorage.setItem(LS_THEME, next);
    } catch (e) {
      /* ignore */
    }
    applyTheme(next);
  });

}

const timeToMinutes = CSNLCore.timeToMinutes;

function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// The trimester(s) a class runs in: the shared rule in csnl-core.js.
const classTerms = CSNLCore.classTerms;

// Do two class rows actually run at the same time? Same day + overlapping
// times + overlapping weeks. If either side lacks week data, fall back to
// treating an overlapping time as a clash. Shared by the timetable renderer
// and the clash-free plan builder, so both use identical rules.
// UCD publishes final sittings as timetable rows typed EXAM or EXM - but only
// for some modules. Others (e.g. GEOG40820) schedule the final exam outside the
// weekly timetable entirely, so this signal alone under-counts; the module
// page's Assessment Strategy table is the authoritative one (see isExamModule).
// Shared with csnl-core.js, best-plan.js and the timetable harness.
const isExamSitting = CSNLCore.isExamSitting;

function classesClash(a, b) {
  if (!a || !b || a.day !== b.day) return false;
  // A sitting is not a teaching session, so an exam row never clashes with a
  // class - COMP47790 carries both a TUT and an EXAM at Fri 11:00, and the
  // tutorial is not cancelled by the final. Two SITTINGS are different: a
  // student cannot sit two finals at once, so they clash like two classes do.
  const sittingA = isExamSitting(a);
  const sittingB = isExamSitting(b);
  if (sittingA !== sittingB) return false;
  // Classes in disjoint trimesters can never run at the same time (Autumn
  // weeks 1-12 vs Spring weeks 20-33 share no week), so they never clash -
  // this also covers the case where one side has no week data to compare.
  const ta = classTerms(a);
  const tb = classTerms(b);
  if (ta.length && tb.length && !ta.some((t) => tb.includes(t))) return false;
  const s1 = timeToMinutes(a.startTime);
  const e1 = timeToMinutes(a.endTime);
  const s2 = timeToMinutes(b.startTime);
  const e2 = timeToMinutes(b.endTime);
  if (Math.max(s1, s2) >= Math.min(e1, e2)) return false; // times don't overlap
  // Two finals: the day, the time and the trimester are the whole rule. Their
  // week labels belong to each module's own timetable (COMP40370 "week 6, week
  // 11" against COMP47970 "week 33", both Wed 13:00), so comparing them would
  // never match. This is the same rule the timetable harness uses.
  if (sittingA && sittingB) return true;
  const wa = a.weeks && a.weeks.length ? a.weeks : null;
  const wb = b.weeks && b.weeks.length ? b.weeks : null;
  if (wa && wb) return wa.some((w) => wb.includes(w));
  return true;
}

// Two rows of the same course sharing day, time and type but differing only by
// offering group are mutually-exclusive alternatives, not a conflict. The
// shared predicate lives in csnl-core.js.
const isAlternativeGroup = CSNLCore.isAlternativeGroup;

// ---------------------------------------------------------------------------
// fetching live timings
// ---------------------------------------------------------------------------

async function fetchBatch(codes, fresh) {
  const url = `${FUNCTION_URL}?codes=${encodeURIComponent(codes.join(","))}${
    fresh ? "&fresh=1" : ""
  }`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// Turn a raw fetch error into a human-readable, actionable reason.
function friendlyFailure(reason) {
  const r = String(reason || "");
  const m = r.match(/HTTP (\d{3})/);
  if (m) {
    const code = parseInt(m[1], 10);
    if (code === 429) return "UCD is rate-limiting requests. Wait a moment.";
    if (code === 408 || code === 504) return "UCD's timetable service timed out.";
    if (code >= 500) return `UCD's timetable service returned an error (HTTP ${code}).`;
    return `UCD rejected the request (HTTP ${code}).`;
  }
  if (/failed to fetch|networkerror|load failed|net::/i.test(r)) {
    return "No response from UCD. Check your internet connection, or UCD may be down.";
  }
  if (/abort|timeout/i.test(r)) return "The request timed out.";
  return r || "Unknown error.";
}

// Re-fetch a single module that failed to load, bypassing the server cache.
async function retryModule(code) {
  const btn = document.querySelector(`.retry-module[data-code="${CSS.escape(code)}"]`);
  if (btn) btn.textContent = "Retrying…";
  try {
    const json = await fetchBatch([code], true);
    const d = json.results && json.results[code];
    if (d) live.set(code, { ...normalizeTimetable(d), fetchedAt: json.generatedAt });
    else {
      const reason = (json.errors && json.errors[code]) || "Unavailable";
      live.set(code, { found: false, reason, failed: true });
    }
  } catch (e) {
    live.set(code, { found: false, reason: `Fetch error: ${e.message}`, failed: true });
  }
  updateStatus();
  refreshUI();
  saveTimingsCache();
}

// Codes whose timetable request failed (network/HTTP error, or a UCD error
// the proxy listed in `errors`). They are not "no timetable yet".
function failedTimingCodes(codes) {
  return codes.filter((code) => {
    const d = live.get(code);
    return !!(d && d.failed);
  });
}

// Retry failed codes once, one code per request. The first pass sends 20 codes
// at a time; if UCD fails a few of them (a timeout or a rate-limit burst) the
// proxy returns them in `errors` or leaves them out of `results`. Marking
// those as "no timetable yet" made the count wrong (one live load showed
// 47/69 modules instead of 56/69). The single-code retry uses fresh=1, so it
// asks UCD again and bypasses the edge cache, and the count settles on the
// real value before the loader clears.
async function retryFailedTimings(codes) {
  const queue = failedTimingCodes(codes);
  if (!queue.length) return 0;
  let cursor = 0;
  let recovered = 0;
  const workers = Array.from({ length: Math.min(RETRY_PARALLEL, queue.length) }, async () => {
    while (cursor < queue.length) {
      const code = queue[cursor++];
      try {
        const json = await fetchBatch([code], true);
        const d = json.results && json.results[code];
        if (d) {
          live.set(code, { ...normalizeTimetable(d), fetchedAt: json.generatedAt });
          recovered++;
        } else {
          const reason = (json.errors && json.errors[code]) || "No response from UCD for this module.";
          live.set(code, { found: false, reason, failed: true });
        }
      } catch (e) {
        live.set(code, { found: false, reason: `Fetch error: ${e.message}`, failed: true });
      }
    }
  });
  await Promise.all(workers);
  return recovered;
}

// fresh: bypass the server's 30-min cache and pull straight from UCD
// refreshAll: re-fetch every module even if we already have it (used for the
//             background refresh after restoring the browser cache)
let visibleRefreshTimer = null;
function scheduleVisibleRefresh() {
  if (visibleRefreshTimer) return;
  visibleRefreshTimer = setTimeout(() => {
    visibleRefreshTimer = null;
    refreshUI();
  }, 300);
}

async function fetchAllTimings(fresh, refreshAll) {
  const codes = [];
  for (const code of curatedCodes()) if (!live.has(code)) codes.push(code);

  if (codes.length === 0 && !fresh && !refreshAll) {
    refreshUI();
    return;
  }

  const toFetch = fresh || refreshAll ? curatedCodes() : codes;
  const total = toFetch.length;
  let done = 0;

  // The top progress bar sits in the flow between the header and <main>, so
  // showing it moves the whole page down by its height. During the first load
  // the boot overlay already shows this same progress and covers the bar, so
  // the bar is only revealed for a fetch the reader started after the overlay
  // is gone. Nothing visible changes; the page no longer jumps.
  const progressEl = els.progress;
  if (els.bootScreen.classList.contains("done")) {
    progressEl.classList.remove("hidden");
    els.progressFill.style.width = "0%";
    els.progressText.textContent = `${fresh || refreshAll ? "Reloading" : "Loading"} class timings from UCD… 0/${total}`;
  }

  const setProgress = () => {
    const pct = Math.round((done / total) * 100);
    els.progressFill.style.width = `${pct}%`;
    els.progressText.textContent = `${fresh || refreshAll ? "Reloading" : "Loading"} class timings from UCD… ${done}/${total}`;
    setBootTimings(done, total);
  };

  const batches = [];
  for (let i = 0; i < toFetch.length; i += BATCH_SIZE)
    batches.push(toFetch.slice(i, i + BATCH_SIZE));

  let cursor = 0;
  const workers = Array.from({ length: Math.min(PARALLEL_BATCHES, batches.length) }, async () => {
    while (cursor < batches.length) {
      const batch = batches[cursor++];
      try {
        const json = await fetchBatch(batch, fresh);
        const results = json.results || {};
        const errors = json.errors || {};
        for (const [code, data] of Object.entries(results)) {
          live.set(code, { ...normalizeTimetable(data), fetchedAt: json.generatedAt });
        }
        if (json.generatedAt) lastTimingsAt = Date.parse(json.generatedAt);
        // A code the proxy reported as an error (or left out of the response)
        // is a failed load, not "no timetable yet". It is retried below; if
        // the retry also fails it stays in the "failed to load" count.
        for (const code of batch) {
          if (results[code]) continue;
          live.set(code, {
            found: false,
            reason: errors[code] || "No response from UCD for this module.",
            failed: true,
          });
        }
      } catch (e) {
        for (const code of batch) {
          live.set(code, {
            found: false,
            reason: `Fetch error: ${e.message}`,
            failed: true, // network/proxy error - distinct from "no timetable"
          });
        }
      } finally {
        done += batch.length;
        setProgress();
        // The loader is gone once the catalogue paints, so timing batches
        // update the visible page. Coalesce quick batches into one render so
        // the full module list is not rebuilt four times in one frame.
        if (els.bootScreen.classList.contains("done")) scheduleVisibleRefresh();
        saveTimingsCache(); // keep the browser cache current as results land
      }
    }
  });

  await Promise.all(workers);
  // One retry pass for codes that failed in the first pass, so a transient
  // UCD failure does not leave the status count short. The boot loader is
  // still up on a fresh visit, so the reader only sees the settled numbers.
  await retryFailedTimings(toFetch);
  if (visibleRefreshTimer) {
    clearTimeout(visibleRefreshTimer);
    visibleRefreshTimer = null;
  }
  progressEl.classList.add("hidden");
  refreshUI();
  updateStatus();
  saveTimingsCache();
}

// Update the status pill text and re-enable its ticker only when the text
// overflows the pill. Two identical copies stay in the DOM so the CSS
// translateX(-50%) loop is seamless.
function setStatusText(text) {
  const copies = els.statusText.querySelectorAll(".status-text-copy");
  copies.forEach((el) => (el.textContent = text));
  els.statusPill.title = text;
  const track = els.statusText.querySelector(".status-text-track");
  const overflow = copies[0].offsetWidth > els.statusText.clientWidth;
  els.statusText.classList.toggle("scroll", overflow);
  if (overflow) {
    // Constant, readable scroll speed regardless of text length.
    const speed = 40; // px/s
    const gap = 48; // .status-text-copy padding-right
    track.style.setProperty(
      "--ticker-duration",
      `${Math.max((copies[0].offsetWidth + gap) / speed, 8)}s`
    );
  }
}

// Per-module timetable status: "live" (published classes), "none" (UCD
// hasn't published a timetable), "failed" (the fetch itself errored), or
// "pending" (still loading). Drives the timing-summary chips and filter.
function moduleStatus(code) {
  const d = live.get(code);
  if (!d) return "pending";
  if (d.failed) return "failed";
  if (d.found !== undefined && (d.found === false || !d.classes || d.classes.length === 0)) return "none";
  if (d.found === true && d.classes && d.classes.length) return "live";
  return "pending";
}

function timingStats() {
  const stats = { live: 0, none: 0, failed: 0, examfree: 0, pending: 0, total: curatedCodes().length };
  for (const code of curatedCodes()) stats[moduleStatus(code)]++;
  return stats;
}

// Module is exam-free per the module-page assessment map (or the timetable
// EXAM/EXM rows when the scrape hasn't settled). Mirrors isExamModule.
function isExamFreeModule(code) {
  const data = live.get(code);
  if (!examMapLoaded) return false;
  if (!examMapFailed && examMap && examMap[code]) return false;
  return !moduleHasExam(data);
}

// At-a-glance per-module status: how many modules have a live timetable,
// how many UCD hasn't published yet, how many failed to load. The chips are
// also the list filters (click a chip to show only those modules).
function renderTimingSummary() {
  const el = els.timingSummary;
  if (!el) return;
  const stats = timingStats();
  const year = targetYearString();
  for (const chip of el.querySelectorAll("[data-ts]")) {
    const name = chip.dataset.ts;
    chip.classList.toggle("active", timingFilter === name);
    chip.setAttribute("aria-pressed", String(timingFilter === name));
    const countEl = chip.querySelector(".ts-count");
    if (name === "examfree") {
      // Show a clear checking state until the UCD module-page check settles.
      // A failure keeps the real timetable-row signal but says it is partial.
      chip.classList.remove("hidden");
      chip.classList.toggle("checking", !examMapLoaded);
      chip.classList.toggle("partial", examMapLoaded && examMapFailed);
      if (!examMapLoaded) {
        countEl.textContent = "…";
        chip.title = "Checking UCD module pages for final exams…";
        chip.setAttribute("aria-label", "Exam-free, checking UCD module pages");
      } else {
        countEl.textContent = String(curatedCodes().filter(isExamFreeModule).length);
        chip.removeAttribute("aria-label");
        chip.title = examMapFailed
          ? "Exam data could not be fully checked. Showing modules with no timetable exam row only. Reload the page to try again."
          : `Modules with no final exam on their UCD module page (click to show only these)`;
      }
    } else {
      countEl.textContent = name === "all" ? stats.total : stats[name];
    }
    if (name === "live") {
      chip.title = `Modules with a published ${year} timetable (click to show only these)`;
    }
    if (name === "failed") {
      // only worth showing the chip once something actually failed
      chip.classList.toggle("hidden", stats.failed === 0 && timingFilter !== "failed");
    }
  }
  if (els.examFreeNote) {
    let note = "";
    if (!examMapLoaded) {
      note = "Checking UCD module pages for final exams… The Exam-free filter works when this check finishes.";
    } else if (examMapFailed) {
      note = "Could not check UCD module pages for final exams. Exam-free uses timetable exam rows only. Reload the page to try again.";
    }
    els.examFreeNote.textContent = note;
    els.examFreeNote.classList.toggle("hidden", !note);
  }
}

// Page-level notice for the state where UCD returns no weekly schedule for
// any CSNL module. It says only what the responses show, not why.
function renderTimingNotice() {
  const el = els.noTimesNotice;
  const text = els.noTimesNoticeText;
  if (!el || !text) return;
  const stats = timingStats();
  const pending = stats.total - stats.live - stats.failed - stats.none;
  if (!stats.total || stats.live > 0 || pending > 0) {
    el.classList.add("hidden");
    text.textContent = "";
    return;
  }
  const failedAll = stats.failed >= stats.total;
  text.textContent = failedAll
    ? `UCD's timetable could not be loaded for any of the ${stats.total} CSNL modules (${stats.failed} failed). You can still select modules below to check your credits, caps and CSNL rules. Class times and clash checks return when the timetable loads again.`
    : `UCD returned no weekly class schedule for any of the ${stats.total} CSNL modules right now. You can still select modules below to check your credits, caps and CSNL rules. Class times and clash checks work when UCD returns a schedule.`;
  el.classList.remove("hidden");
}

function updateStatus() {
  const stats = timingStats();
  const liveCount = stats.live;
  const failedCount = stats.failed;
  const noTtCount = stats.none;
  const total = stats.total;
  const ts = new Date();
  const time = ts.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  els.statusPill.classList.remove("loading", "error");
  const currentSem = getCurrentSemester();
  // The wording rule lives in csnl-core.js so a test can read it without a DOM.
  const status = CSNLCore.timingStatus(stats, { semester: currentSem, time });
  // Every request failed (for example the timetable endpoint returned 500):
  // flag the pill as an error too.
  if (total > 0 && liveCount === 0 && failedCount >= total) els.statusPill.classList.add("error");
  setStatusText(status);
  // The hero snapshot shows the same real counts in a wider, scannable form.
  if (els.snapshotTotal) {
    els.snapshotTotal.textContent = String(total);
    els.snapshotLive.textContent = String(liveCount);
    els.snapshotNone.textContent = String(noTtCount);
    if (els.snapshotClashes) els.snapshotClashes.textContent = String(clashCount);
    els.snapshotSemester.textContent = currentSem ? `Semester ${currentSem} now` : "Semester not set";
    els.snapshotUpdated.textContent = time;
  }
  if (els.search && total) els.search.placeholder = `Search ${total} modules`;
  if (els.topSearchLabel && total) els.topSearchLabel.textContent = `Search ${total} modules`;
}

function setLoadingStatus(text) {
  els.statusPill.classList.add("loading");
  els.statusPill.classList.remove("error");
  setStatusText(text);
}

function setErrorStatus(text) {
  els.statusPill.classList.add("error");
  els.statusPill.classList.remove("loading");
  setStatusText(text);
}

// ---------------------------------------------------------------------------
// rendering
// ---------------------------------------------------------------------------

// Self-check metadata from the catalogue function: whether the served list
// was re-verified against UCD's CSNL page on this load, and the page's own
// last-update stamp. `stale` means the list was served from the cache because
// the page could not be read, so `verified` belongs to an earlier check.
let catalogueMeta = null;

// The date (YYYY-MM-DD) of the last real check of the CSNL page, when the
// catalogue says the list it served was stale.
function catalogueLastChecked() {
  const at = catalogueMeta && catalogueMeta.lastCheckedAt;
  return typeof at === "string" && at ? at.slice(0, 10) : "";
}

function updateCsnlBadge() {
  if (!els.csnlBadge) return;
  if (catalogueMeta && catalogueMeta.stale) {
    const when = catalogueLastChecked();
    els.csnlBadge.classList.add("warn");
    els.csnlBadge.title =
      "Could not re-check UCD's CSNL page on this load. Showing the last known list" +
      (when ? `, last checked ${when}` : "") +
      ". Only modules on that list are offered.";
  } else if (catalogueMeta && catalogueMeta.verified) {
    els.csnlBadge.classList.remove("warn");
    els.csnlBadge.title =
      "Verified against UCD's CSNL streams page" +
      (catalogueMeta.pageUpdated ? ` (updated ${formatUcdDate(catalogueMeta.pageUpdated)})` : "") +
      ". Only modules on that list are offered.";
  } else {
    els.csnlBadge.classList.add("warn");
    els.csnlBadge.title =
      "Could not re-verify against UCD's CSNL page on this load. Showing the last known list. Only CSNL modules are offered.";
  }
}

// unique module codes (streams cross-list some modules, so dedupe)
function curatedCodes() {
  const codes = [];
  for (const t of catalogue) for (const c of t.courses) codes.push(c.code);
  return [...new Set(codes)];
}

let csnlSet = null;
function csnlCodes() {
  if (!csnlSet) csnlSet = new Set(curatedCodes());
  return csnlSet;
}

// Descriptions are UCD's own text and may reference modules outside the CSNL
// list (prerequisites etc). The site only offers CSNL modules, so scrub those
// mentions at the display boundary too.
function scrubNonCsnl(text) {
  return String(text).replace(/\b[A-Z]{2,5}\d{3,6}\b/g, (m) =>
    csnlCodes().has(m.toUpperCase()) ? m : "a related module"
  );
}

function moduleInfo(code) {
  for (const t of catalogue)
    for (const c of t.courses) if (c.code === code) return c;
  // defensive fallback - the picker only offers CSNL modules
  return { code, title: (live.get(code) || {}).title || code, credits: null };
}

function refreshUI() {
  render();
  renderSummary();
  renderSwitcher();
  renderTimetable();
  renderPolicyWarning();
  renderPrereqWarning();
  renderTotalWarning();
  renderPrintInfo();
  renderTimingSummary();
  renderTimingNotice();
  renderCompare();
  renderDataFreshness();
  renderBestPlanSituation();
  renderStudioCards();
}

// "How live is this data?" - one quiet line under the timetable footnote:
// when UCD's payload was generated and when the exam map was last built.
// UCD publishes its page date as DD/MM/YYYY. Show it with the month name so a
// reader never has to guess the order (11/09/2026 is 11 Sep 2026, not 9 Nov).
function formatUcdDate(text) {
  const raw = String(text || "").trim();
  const m = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return raw;
  const day = parseInt(m[1], 10);
  const month = parseInt(m[2], 10);
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  if (!day || !month || month > 12) return raw;
  return `${day} ${names[month - 1]} ${m[3]}`;
}

function renderDataFreshness() {
  const el = els.freshness;
  if (!el) return;
  const ago = (ts) => {
    const mins = Math.max(1, Math.round((Date.now() - ts) / 60000));
    if (mins < 60) return `${mins} min ago`;
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return `${hrs} hr${hrs > 1 ? "s" : ""} ago`;
    return `${Math.round(hrs / 24)} d ago`;
  };
  const bits = [];
  if (lastTimingsAt) bits.push(`timings fetched ${ago(lastTimingsAt)}`);
  if (catalogueMeta && catalogueMeta.stale) {
    const when = catalogueLastChecked();
    bits.push(`module list not re-checked at UCD${when ? ` since ${when}` : ""}`);
  }
  if (serviceHealth) {
    const a = serviceHealth.assessments || {};
    if (a.ok && a.generatedAt) bits.push(`exam data checked ${ago(Date.parse(a.generatedAt))}`);
    else if (a.ok === false) bits.push("exam data unavailable");
    if (serviceHealth.verified) bits.push(`UCD CSNL list updated ${formatUcdDate(serviceHealth.pageUpdated)}`.trim());
  } else if (lastAssessAt) {
    bits.push(`exam data checked ${ago(lastAssessAt)}`);
  }
  el.textContent = bits.join(" · ");
}

// --- selection export / import (JSON file) -----------------------------------
// A file survives "save my whole year" better than a URL: every timetable's
// selections in one artifact that can be moved between devices or kept as a
// backup. Structure: { app, version, savedAt, year, active, selection }.
function exportSelectionFile() {
  const payload = {
    app: "csnl-module-picker",
    version: 1,
    savedAt: new Date().toISOString(),
    year: targetYearString(),
    active: activeTimetable,
    selection,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `csnl-selection-${targetYearString().replace("/", "-")}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  showToast("Selection exported as JSON.", null, 3500);
}

function importSelectionFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(String(reader.result));
      if (!data || typeof data !== "object" || (data.app && data.app !== "csnl-module-picker")) {
        throw new Error("not a picker export");
      }
      // An older export may hold plain codes or no offering key; the one
      // migration fills those in, and only CSNL codes are kept.
      const csnl = new Set(curatedCodes());
      const incoming = CSNLCore.migrateSelection(data, (code) => csnl.has(code));
      if (!Object.keys(incoming).length) throw new Error("no timetables in the file");
      const snapshotAll = JSON.parse(JSON.stringify(selection));
      const had = new Set(Object.keys(selection));
      for (const [name, sel] of Object.entries(incoming)) selection[name] = sel;
      if (data.active && typeof data.active === "string" && selection[data.active]) {
        activeTimetable = data.active;
      } else if (!selection[activeTimetable]) {
        activeTimetable = Object.keys(selection)[0];
      }
      saveState();
      refreshUI();
      syncUrl();
      const n = Object.keys(incoming).length;
      showToast(
        `Imported ${n} timetable${n > 1 ? "s" : ""} from the file.`,
        () => {
          // Undo: drop timetables that were new and restore those that existed
          for (const name of Object.keys(selection)) if (!had.has(name)) delete selection[name];
          selection = snapshotAll;
          saveState();
          refreshUI();
          syncUrl();
        },
        7000
      );
    } catch (e) {
      showToast(`Couldn't import: ${e.message === "not a picker export" ? "that file wasn't exported by this site" : e.message}`, null, 5000);
    }
  };
  reader.readAsText(file);
}
if (els.exportSelBtn) els.exportSelBtn.addEventListener("click", exportSelectionFile);
if (els.importSelBtn) els.importSelBtn.addEventListener("click", () => els.importSelInput && els.importSelInput.click());
if (els.importSelInput) {
  els.importSelInput.addEventListener("change", () => {
    const f = els.importSelInput.files && els.importSelInput.files[0];
    if (f) importSelectionFile(f);
    els.importSelInput.value = ""; // allow re-importing the same file
  });
}

// --- compare modules ---------------------------------------------------------
// Stage 2-3 modules with the compare-toggle on their cards, then render a
// side-by-side table: credits, semester, kind, exam verdict, assessments.
function renderCompareBar() {
  if (!els.compareBar) return;
  if (!comparePick.size) {
    els.compareBar.classList.add("hidden");
    els.compareBar.innerHTML = "";
    syncStickyHeights();
    return;
  }
  els.compareBar.classList.remove("hidden");
  const ready = comparePick.size >= 2;
  els.compareBar.innerHTML =
    `<span>${comparePick.size} module${comparePick.size > 1 ? "s" : ""} picked to compare</span>` +
    (ready ? "" : `<span class="compare-hint">Pick at least 2 modules to compare.</span>`) +
    `<button class="btn btn-secondary btn-compare-go" type="button"${ready ? "" : " disabled"}>Compare modules</button>` +
    `<button class="btn btn-ghost btn-compare-clear" type="button">Clear comparison</button>`;
  syncStickyHeights();
}

// Stack the phone sticky bars with measured heights so the topbar, credits
// bar, compare bar and status chips never cover each other.
function syncStickyHeights() {
  const root = document.documentElement;
  const topbar = document.querySelector(".topbar");
  const heightOf = (el) => (el && !el.classList.contains("hidden") && el.offsetParent !== null ? el.offsetHeight : 0);
  if (topbar) root.style.setProperty("--topbar-h", `${topbar.offsetHeight}px`);
  root.style.setProperty("--credits-bar-h", `${heightOf(els.creditsBar)}px`);
  root.style.setProperty("--compare-bar-h", `${heightOf(els.compareBar)}px`);
}

function toggleComparePick(code, on) {
  if (on) comparePick.add(code);
  else comparePick.delete(code);
  if (comparePick.size > 3) {
    // keep the table readable: drop the oldest pick beyond three
    const first = comparePick.values().next().value;
    comparePick.delete(first);
    const card = document.querySelector(`.course-card[data-code="${CSS.escape(first)}"] .cmp-toggle`);
    if (card) card.checked = false;
  }
  renderCompareBar();
}

function renderCompareTable() {
  if (!els.compareTable) return;
  const codes = [...comparePick];
  if (codes.length < 2) {
    els.compareTable.innerHTML = "";
    els.compareTable.classList.add("hidden");
    return;
  }
  els.compareTable.classList.remove("hidden");
  const cell = (v) => `<td>${v}</td>`;
  const rows = [];
  rows.push(
    `<tr><th></th>${codes
      .map((c) => `<th><a href="${UCD_MODULE_BASE}${esc(c)}" target="_blank" rel="noopener">${esc(c)}</a></th>`)
      .join("")}</tr>`
  );
  rows.push(`<tr><th>Title</th>${codes.map((c) => cell(esc(moduleInfo(c).title || c))).join("")}</tr>`);
  rows.push(`<tr><th>Credits</th>${codes.map((c) => { const i = moduleInfo(c); return cell(i && i.credits ? i.credits + " cr" : "-"); }).join("")}</tr>`);
  rows.push(`<tr><th>Semester</th>${codes.map((c) => { const i = moduleInfo(c); const s = i && (i.semester || (live.get(c) || {}).semester); return cell(s ? esc(String(s).replace(",", "+")) : "-"); }).join("")}</tr>`);
  rows.push(`<tr><th>Level</th>${codes.map((c) => cell(esc(CSNLCore.levelLabel(c)))).join("")}</tr>`);
  rows.push(`<tr><th>Kind</th>${codes.map((c) => { const i = moduleInfo(c); return cell(i && i.kind ? esc(i.kind) : "-"); }).join("")}</tr>`);
  rows.push(`<tr><th>Final exam</th>${codes.map((c) => {
    const rows2 = moduleAssessments(c);
    const has = rows2 ? clientHasFinalExam(rows2) : isExamModule(c, live.get(c));
    const why = examInfo[c] ? examInfo[c].label : has ? "Has a final exam" : "No final-exam component";
    return cell(`<span class="cmp-exam ${has ? "yes" : "no"}">${has ? "Yes" : "No"}</span><span class="cmp-exam-why">${esc(why)}</span>`);
  }).join("")}</tr>`);
  rows.push(`<tr><th>Assessment</th>${codes.map((c) => {
    const list = moduleAssessments(c);
    return cell(list ? list.map((a) => {
      const d = String(a.description || "");
      const type = d.includes(":") ? d.slice(0, d.indexOf(":")).trim() : d.slice(0, 24).trim();
      return `<div class="cmp-assess">${esc(type)}<strong>${a.weight == null ? "" : " " + a.weight + "%"}</strong></div>`;
    }).join("") : "-");
  }).join("")}</tr>`);
  rows.push(`<tr><th>Timetable</th>${codes.map((c) => {
    const d = live.get(c);
    if (!d || !d.classes || !d.classes.length) return cell('<span class="muted">not published</span>');
    const days = [...new Set(d.classes.map((x) => x.day).filter((x) => DAYS.includes(x)))];
    return cell(days.length ? esc(days.join(" ")) : "-");
  }).join("")}</tr>`);
  els.compareTable.innerHTML =
    `<h2 class="cmp-table-title">Compare modules</h2>` +
    `<table class="cmp-table ui-table">${rows.join("")}</table>`;
}

if (els.compareBar) {
  els.compareBar.addEventListener("click", (e) => {
    if (e.target.closest(".btn-compare-go")) {
      renderCompareTable();
      if (!els.compareTable.classList.contains("hidden")) {
        els.compareTable.focus({ preventScroll: true });
        els.compareTable.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
      }
    } else if (e.target.closest(".btn-compare-clear")) {
      comparePick.clear();
      document.querySelectorAll(".cmp-toggle").forEach((t) => (t.checked = false));
      renderCompareBar();
      renderCompareTable();
    }
  });
}

// --- keyboard pass -----------------------------------------------------------
// "/" focuses search (like GitHub), Esc closes tooltips/compare bar, and
// [ / ] step through visible module cards. Skips when typing in a field.
document.addEventListener("keydown", (e) => {
  const tag = (e.target.tagName || "").toLowerCase();
  // A focused checkbox or radio is not a text field: C, / and [ ] still work there.
  const control = tag === "input" && ["checkbox", "radio", "button", "submit", "reset"].includes((e.target.type || "").toLowerCase());
  const typing = !control && (tag === "input" || tag === "textarea" || tag === "select" || e.target.isContentEditable);
  if (e.key === "/" && !typing) {
    e.preventDefault();
    els.search.focus();
    els.search.select();
    return;
  }
  if (e.key === "Escape") {
    document.querySelectorAll(".ev-tooltip.show").forEach((t) => t.classList.remove("show"));
    if (comparePick.size) {
      comparePick.clear();
      document.querySelectorAll(".cmp-toggle").forEach((t) => (t.checked = false));
      renderCompareBar();
    }
    if (!typing) els.search.blur();
    return;
  }
  if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "c") {
    const go = els.compareBar && els.compareBar.querySelector(".btn-compare-go");
    if (go && !go.disabled) {
      e.preventDefault();
      go.focus();
      return;
    }
  }
  if (typing || e.ctrlKey || e.metaKey || e.altKey || !(e.key === "[" || e.key === "]")) return;
  const cards = [...document.querySelectorAll(".course-card")].filter((c) => c.offsetParent);
  if (!cards.length) return;
  const activeCard = document.activeElement?.closest?.(".course-card");
  const current = cards.findIndex((c) => c === activeCard);
  const next =
    current < 0
      ? (e.key === "]" ? 0 : cards.length - 1)
      : e.key === "]"
        ? Math.min(cards.length - 1, current + 1)
        : Math.max(0, current - 1);
  const target = cards[next];
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "center" });
  target.classList.add("flash");
  setTimeout(() => target.classList.remove("flash"), 900);
});

// Fills the print-only header and module legend (visible only in print).
function renderPrintInfo() {
  const today = new Date().toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  const sem = viewTerm !== "all" ? viewTerm : getCurrentSemester();
  els.printHeader.innerHTML = `
    <div class="pi-title">CSNL Module Picker · ${esc(activeTimetable)}</div>
    <div class="pi-sub">${today}${sem ? ` · Semester ${sem} view` : ""}</div>
  `;
  const codes = [...new Set(currentSelection().map((s) => s.code))];
  const credits = selectedCredits();
  const rows = [];
  for (const code of codes) {
    const info = moduleInfo(code);
    rows.push(`<div class="pi-mod"><span class="pi-code">${esc(code)}</span><span class="pi-name">${esc(info.title)}</span><span class="pi-cred">${info.credits ? info.credits + " cr" : ""}</span></div>`);
  }
  els.printModules.innerHTML =
    rows.join("") +
    (rows.length
      ? `<div class="pi-total">Total: ${credits} credits</div>`
      : `<p class="muted">Nothing selected yet.</p>`);
}

// Does a module title match the search term? The rule lives in csnl-core.js,
// shared with the suggestion dropdown in ui.js.
function titleMatches(title, term) {
  return CSNLCore.titleMatches(title, term);
}

// Does this module match the search term? Checks the catalogue title, the
// code, the UCD description, and the stream page's comments - the same token+
// acronym matching used for titles, so "machine learning" and "ml" both hit.
function courseMatches(c, term) {
  return CSNLCore.searchMatches(
    {
      title: c.title || moduleTitle(c.code),
      code: c.code,
      description: c.description,
      comments: c.comments,
    },
    term
  );
}

// The suggestion dropdown in ui.js reads the same catalogue and the same
// matching rule from here, so it can never say "no match" while the list below
// shows matches.
window.CSNLSearch = {
  items: function () {
    const out = [];
    for (const t of catalogue) {
      for (const c of t.courses) {
        out.push({
          code: c.code,
          title: c.title || moduleTitle(c.code),
          stream: t.theme,
          description: c.description || "",
          comments: c.comments || "",
        });
      }
    }
    return out;
  },
  matches: function (item, term) {
    const q = String(term || "").toLowerCase().trim();
    if (!q) return false;
    if (titleMatches(item.stream || "", q)) return true;
    return CSNLCore.searchMatches(item, q);
  },
};

function render() {
  const rawTerm = els.search.value.toLowerCase().trim();
  // "no exam" and "exam free" mean the Exam-free filter, not a module name.
  const examFreeTerm = CSNLCore.isExamFreeSearch(rawTerm);
  const term = examFreeTerm ? "" : rawTerm;
  const list = els.courseList;
  // Keep the loading skeleton in place until the catalogue has arrived, so a
  // first load never shows "No modules found." or drops the reserved height.
  if (!catalogueLoaded) return;
  // remember which themes are expanded so re-renders (selection changes,
  // timing fetch progress) don't collapse them
  const expanded = new Set();
  for (const t of list.querySelectorAll(".theme-toggle:not(.collapsed)")) {
    expanded.add(t.querySelector("span").childNodes[0].textContent.trim());
  }
  list.innerHTML = "";

  if (els.searchHint) {
    if (examFreeTerm && !examMapLoaded) {
      els.searchHint.textContent = "Checking UCD module pages for final exams…";
      els.searchHint.classList.remove("hidden");
    } else if (examFreeTerm && examMapFailed) {
      els.searchHint.textContent = "Exam data could not be checked. Showing timetable exam rows only; reload the page to try again.";
      els.searchHint.classList.remove("hidden");
    } else if (examFreeTerm) {
      els.searchHint.textContent = 'Showing exam-free modules only - the same as the "Exam-free" chip.';
      els.searchHint.classList.remove("hidden");
    } else {
      els.searchHint.textContent = "";
      els.searchHint.classList.add("hidden");
    }
  }

  const filtersOn = CSNLCore.listFiltersActive(listFilters);
  const themes = catalogue.map((t) => {
    // a stream-name match shows the whole stream
    const streamMatch = term && titleMatches(t.theme, term);
    let courses = streamMatch
      ? t.courses
      : t.courses.filter((c) => !term || courseMatches(c, term));
    // the timing-summary chips filter to a status (live / not published / failed / exam-free)
    if (timingFilter !== "all") {
      courses = courses.filter((c) =>
        timingFilter === "examfree" ? isExamFreeModule(c.code) : moduleStatus(c.code) === timingFilter
      );
    }
    if (examFreeTerm && timingFilter !== "examfree") {
      courses = courses.filter((c) => isExamFreeModule(c.code));
    }
    if (filtersOn) courses = courses.filter((c) => CSNLCore.coursePassesFilters(c, listFilters));
    return { name: t.theme, courses };
  });
  const shownCodes = new Set();
  let shownCards = 0;
  const over = overLimitModules();
  // Every stream that lists each module, so a module in two streams can say so.
  const streamsByCode = new Map();
  for (const t of catalogue) {
    for (const c of t.courses) {
      const names = streamsByCode.get(c.code) || [];
      if (!names.includes(t.theme)) names.push(t.theme);
      streamsByCode.set(c.code, names);
    }
  }
  const firstStreamFor = new Map();
  for (const themeObj of themes) {
    if (themeObj.courses.length === 0) continue;
    for (const c of themeObj.courses) shownCodes.add(c.code);
    shownCards += themeObj.courses.length;

    const section = document.createElement("div");
    section.className = "theme";
    // a status filter, the filter row or a search term are meant for scanning -
    // show every matching stream open so the matching cards are visible
    const isExpanded =
      timingFilter !== "all" || !!term || examFreeTerm || filtersOn || expanded.has(themeObj.name);
    const coreCodes = themeObj.courses.filter((c) => c.kind === "core").map((c) => c.code);
    const selectedNow = selectedCodeSet();
    // "done" when every core module in this stream is selected. A module with
    // no timetable can be selected too (without times), so it still counts.
    const alreadyCore = coreCodes.length > 0 && coreCodes.every((code) => selectedNow.has(code));
    // Count the caps before the click too, so the button says up front how
    // many core modules fit and why it stops.
    section.innerHTML = `
      <button class="theme-toggle${isExpanded ? "" : " collapsed"}" aria-expanded="${isExpanded}" title="${esc(themeObj.name)}">
        <span class="theme-label">${esc(themeObj.name)}</span>
        <span class="theme-count">${themeObj.courses.length}</span>
        <span class="chev" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
        </span>
      </button>
      <div class="theme-body${isExpanded ? "" : " hidden"}"></div>
    `;
    const body = section.querySelector(".theme-body");
    if (coreCodes.length) {
      // One click adds the core modules of the theme that fit inside the CSNL
      // caps (the usual first move when planning a stream) instead of a dozen
      // search-and-tick rounds. It never adds past a cap.
      const corePlan = CSNLCore.coreAddPlan(coreCodes, [...selectedNow], (code) => moduleInfo(code));
      const stopText = corePlan.stopped ? `Stops before ${corePlan.stopped.code}: ${CSNLCore.coreAddStopText(corePlan.stopped)}` : "";
      const coreBtn = document.createElement("button");
      coreBtn.className = "add-core-btn" + (alreadyCore ? " done" : "");
      coreBtn.type = "button";
      const total = corePlan.total;
      const fit = corePlan.add.length;
      coreBtn.textContent = alreadyCore
        ? "✓ Core modules selected"
        : corePlan.stopped
          ? `+ Add ${fit} of ${total} core module${total === 1 ? "" : "s"}`
          : `+ Add ${total} core module${total === 1 ? "" : "s"}`;
      coreBtn.title = corePlan.stopped
        ? `Adds the ${fit} core ${themeObj.name} module${fit === 1 ? "" : "s"} that fit now. ${stopText}`
        : `Adds one offering of each core ${themeObj.name} module to “${activeTimetable}”`;
      if (!alreadyCore && corePlan.stopped && !fit) coreBtn.disabled = true;
      coreBtn.addEventListener("click", () => addThemeCores(themeObj.name, coreCodes));
      body.appendChild(coreBtn);
      if (!alreadyCore && corePlan.stopped) {
        const coreNote = document.createElement("p");
        coreNote.className = "add-core-note";
        coreNote.textContent = stopText;
        body.appendChild(coreNote);
      }
    }
    // Theme completion meter: how much of this stream's teaching is already
    // picked (cores + credits) - the picker acting as a degree tracker.
    const selCodes = selectedCodeSet();
    const themeSel = themeObj.courses.filter((c) => selCodes.has(c.code));
    if (themeSel.length) {
      const cr = themeSel.reduce((s, c) => s + (c.credits || 0), 0);
      const meter = document.createElement("div");
      meter.className = "theme-meter";
      meter.textContent = `${themeSel.length}/${themeObj.courses.length} selected · ${cr} cr`;
      body.insertBefore(meter, body.firstChild);
    }
    let cardIndex = 0;
    for (const c of themeObj.courses) {
      let card;
      const firstStream = firstStreamFor.get(c.code);
      if (firstStream) {
        // The same module already has its full card in another stream. Show a
        // compact cross-reference here, not a second full card.
        card = renderAlsoCard(c, firstStream);
      } else {
        firstStreamFor.set(c.code, themeObj.name);
        const alsoIn = (streamsByCode.get(c.code) || []).filter((n) => n !== themeObj.name);
        card = renderCourseCard(c, over, alsoIn);
      }
      card.style.setProperty("--i", cardIndex++);
      body.appendChild(card);
    }
    list.appendChild(section);
  }

  if (shownCodes.size === 0) {
    if ((examFreeTerm || timingFilter === "examfree") && !examMapLoaded) {
      list.innerHTML = `<p class="empty">Checking UCD module pages for final exams… This can take a few seconds.</p>`;
    } else if (timingFilter !== "all") {
      const msgs = {
        live: "No modules with a published timetable match your search.",
        none: "No modules without a published timetable. UCD has scheduled everything it lists.",
        failed: "No modules failed to load.",
        examfree: examMapFailed
          ? "No exam-free modules found in timetable exam rows. Exam data is partial; reload the page to try again."
          : "No exam-free modules match your search.",
      };
      list.innerHTML = `<p class="empty">${msgs[timingFilter]}</p>`;
    } else if (term) {
      list.innerHTML = `<p class="empty">No modules found matching “${esc(term)}”.${filtersOn ? " Try clearing a filter." : ""}</p>`;
    } else if (examFreeTerm) {
      list.innerHTML = `<p class="empty">No exam-free modules right now.</p>`;
    } else if (filtersOn) {
      list.innerHTML = `<p class="empty">No modules match these filters.</p>`;
    } else {
      list.innerHTML = `<p class="empty">No modules found.</p>`;
    }
  }
  // The count names both what is listed: unique modules and listing cards.
  const n = shownCodes.size;
  els.moduleCount.textContent =
    `${n} module${n === 1 ? "" : "s"}` + (shownCards !== n ? ` · ${shownCards} listings` : "");
  renderFilterChips();
}

// Paint the filter row from listFilters, and show Clear only when it is needed.
function renderFilterChips() {
  const wrap = els.listFilters;
  if (!wrap) return;
  for (const chip of wrap.querySelectorAll("[data-f]")) {
    const f = chip.dataset.f;
    const v = chip.dataset.v;
    const on =
      f === "sem" ? listFilters.sem === v :
      f === "kind" ? listFilters.kind === v :
      f === "cr" ? listFilters.credits === v :
      f === "lvl" ? listFilters.level === v :
      f === "nc" ? listFilters.nonComp && v === "1" : false;
    chip.classList.toggle("active", on);
    chip.setAttribute("aria-pressed", String(on));
  }
  if (els.filterClear) els.filterClear.classList.toggle("hidden", !CSNLCore.listFiltersActive(listFilters));
}

// Card and selection titles come from the CSNL catalogue title. The UCD Hub
// timetable title is only a fallback: the two spell some modules differently.
function moduleTitle(code) {
  const info = moduleInfo(code);
  if (info && info.title) return info.title;
  const data = live.get(code);
  return (data && data.title) || code;
}

const UCD_MODULE_BASE = "https://www.ucd.ie/modules/";

// Plain label for a module code with its title, when the catalogue knows it.
function prereqCodeLabel(code) {
  const info = moduleInfo(code);
  return code + (info && info.title && info.title !== code ? " (" + info.title + ")" : "");
}

// One plain-language prerequisite line for a card. Selected modules get a
// warning when a code prerequisite is not ticked or passed; modules whose
// prerequisite has no code say so plainly and invent nothing.
function prereqCardView(c, pre, selectedSet, passedSet) {
  const metSet = new Set([...selectedSet, ...passedSet]);
  const selected = selectedSet.has(c.code);
  const missing = pre.codes.filter((x) => !metSet.has(x));
  const codesText = (list) => list.map(prereqCodeLabel).join(", ");
  if (selected && missing.length) {
    return {
      cls: "warn",
      text: `Prerequisite needed: ${c.code} needs ${codesText(missing)}${pre.conditional ? " (or a related module)" : ""}. Add it to your selection or record it under “Modules I have already passed”. UCD makes the final call.`,
    };
  }
  if (selected && pre.codes.length) {
    const got = pre.codes
      .map((x) => `${prereqCodeLabel(x)} (${selectedSet.has(x) ? "selected" : "recorded as passed"})`)
      .join(", ");
    return {
      cls: "met",
      text: `Prerequisite met: ${got}${pre.conditional ? " or a related module" : ""}.${pre.detail ? ` Also check: ${pre.detail}.` : ""} UCD makes the final call.`,
    };
  }
  if (pre.codes.length) {
    return {
      cls: "",
      text: `Prerequisite: ${codesText(pre.codes)}${pre.conditional ? " (or a related module)" : ""}.${pre.detail ? ` Also check: ${pre.detail}.` : ""} UCD makes the final call.`,
    };
  }
  const detail = pre.detail || "a prerequisite";
  if (selected) {
    return {
      cls: "warn",
      text: `Check before you register: ${c.code} lists “${detail}” as a prerequisite. The CSNL list gives no module code, so check this on the UCD module page.`,
    };
  }
  return {
    cls: "",
    text: `Prerequisite: ${detail}. The CSNL list gives no module code, so check this on the UCD module page.`,
  };
}

function renderCourseCard(c, over, alsoIn) {
  const data = live.get(c.code);
  const card = document.createElement("div");
  card.className = "course-card";
  card.id = `card-${c.code}`;
  card.dataset.code = c.code;
  card.tabIndex = -1; // lets the [ and ] shortcuts move keyboard focus here

  // highlight if module matches current semester
  const currentSem = getCurrentSemester();
  const moduleSem = c.semester || (data && data.semester);
  if (currentSem && moduleSem && moduleSem.includes(currentSem)) {
    card.classList.add("current-semester");
  }

  // highlight if this module pushes the selection over a CSNL limit
  if (over) {
    const l3 = over.level3 && over.level3.has(c.code);
    const nc = over.nonComp && over.nonComp.has(c.code);
    if (l3 || nc) {
      card.classList.add("over-limit");
      if (l3 && nc) card.classList.add("over-both");
      else if (l3) card.classList.add("over-l3");
      else card.classList.add("over-nc");
    }
  }

  // Plain facts about the module stay as text. Badges are kept for exceptions
  // only: prerequisites, non-COMP, missing timings, load failure, final exam
  // and over-limit warnings.
  const meta = [];
  const badges = [];
  if (c.kind === "core" || c.kind === "optional") {
    meta.push(c.kind === "core" ? "Core" : "Optional");
  }
  const semester = c.semester || (data && data.semester);
  if (semester) {
    meta.push(semester === "1, 2" ? "Both semesters" : "Semester " + semester);
  }
  // Readable level and non-COMP mark, so the 20-credit Level 3 cap and the
  // 15-credit non-COMP cap are visible before a module is picked.
  const lvl = moduleLevel(c.code);
  meta.push({ text: CSNLCore.levelLabel(c.code), title: `UCD module level ${lvl}` });
  if (!String(c.code).startsWith("COMP")) {
    badges.push({ text: "non-COMP", cls: "nc", title: "Not COMP coded. At most 15 credits of non-COMP modules count toward CSNL." });
  }
  // Prerequisites from the CSNL streams page, shown up front instead of
  // buried in the note text so a bad pick is caught before it's made.
  const note = c.comments ? CSNLCore.noteText(c.comments) : "";
  if (c.comments && /prereq|pre-req|before taking|assumes/i.test(c.comments)) {
    badges.push({ text: "Prerequisites", cls: "prereq", title: note || c.comments });
  }
  const prereq = CSNLCore.prereqInfo(c);
  const prereqView = prereq.needs ? prereqCardView(c, prereq, selectedCodeSet(), new Set(passedModules)) : null;
  if (c.credits) meta.push(`${c.credits} cr`);
  if (data && data.found && data.year) {
    const terms =
      data.trimesters && data.trimesters.length > 1
        ? data.trimesters.join(" + ")
        : data.trimester || "";
    meta.push(`${data.year} · ${terms}`.trim());
  }
  const failed = data && data.failed;
  const noTimetable =
    !failed &&
    data &&
    data.found !== undefined &&
    (data.found === false || !data.classes || data.classes.length === 0);
  if (failed) badges.push({ text: "Load failed", cls: "fail" });
  if (noTimetable) badges.push({ text: "No timetable yet", cls: "none" });

  // "Final Exam" badge - same predicate the exam-free filter uses, so a
  // module flagged only via its timetable EXAM/EXM sitting (COMP47970) is
  // badged too. Shown once the map has settled - cards render before the
  // scrape returns, so late arrivals re-render via refreshUI.
  if (examMapLoaded && isExamModule(c.code, live.get(c.code))) {
    badges.push({ text: "Final Exam", cls: "exam" });
  }

  const overBadge =
    over && (over.level3.has(c.code) || over.nonComp.has(c.code))
      ? `<span class="badge ui-badge over-limit-badge" title="This module pushes your selection over the CSNL credit limits. Consider swapping it out.">⚠ Over limit</span>`
      : "";

  // Report-a-problem link (module-specific): prefills the suggestions form.
  const reportLink = `<a class="report-link" href="#suggest-text" data-report="${esc(c.code)}" title="Report a problem with this module's data">⚠ report</a>`;

  // Assessment breakdown, e.g. "Essay 10% · Group work 30% · Exam 60%" -
  // shown once the catalogue exports the scraped rows (cheap chips so the
  // whole mix fits on a card; weights sum to the module's credits).
  const assessments =
    moduleAssessments(c.code) || (Array.isArray(c.assessments) && c.assessments.length ? c.assessments : null);
  const assessHtml = assessments
    ? `<div class="assess-breakdown" title="Assessment components from ${esc(c.code)}'s UCD module page">` +
      assessments
        .map((a) => {
          const d = String(a.description || "");
          const type = d.includes(":") ? d.slice(0, d.indexOf(":")).trim() : d.slice(0, 26).trim();
          const isExam = clientHasFinalExam([a]);
          const isMidterm = /^\s*exam/i.test(d) && !isExam;
          return `<span class="assess-chip${isExam ? " final" : ""}${isMidterm ? " midterm" : ""}" title="${esc(d)} - ${esc(a.timing)}${a.weight == null ? "" : " · " + a.weight + "%"}">` +
            `${esc(type)}<strong>${a.weight == null ? "" : " " + a.weight + "%"}</strong></span>`;
        })
        .join("") +
      `</div>`
    : "";

  // Why is this module (not) exam-free - the exact question the exam filter
  // raises. Derived from the assessment scrape; "n/a" when data is pending.
  const examNote = examInfo[c.code]
    ? `<span class="exam-why">${esc(examInfo[c.code].label)}</span>`
    : "";

  // Description: the catalogue copy is the compact view. When the module page
  // scrape has the full UCD text, the card can expand to it; the open state is
  // kept per module code, so one card never opens another.
  const shortDesc = c.description ? scrubNonCsnl(c.description) : "";
  const fullDesc = fullDescriptions[c.code] ? scrubNonCsnl(fullDescriptions[c.code]) : "";
  const normDesc = (s) => String(s || "").replace(/\s+/g, " ").replace(/\s*(\.\.\.|…)\s*$/, "").trim();
  const canExpand = !!fullDesc && (!shortDesc || normDesc(fullDesc) !== normDesc(shortDesc));
  const descOpen = canExpand && descExpanded.has(c.code);
  let descHtml;
  if (shortDesc || fullDesc) {
    descHtml =
      `<p class="card-desc" id="desc-${esc(c.code)}">${esc(descOpen ? fullDesc : shortDesc || fullDesc)}</p>` +
      (canExpand
        ? `<button type="button" class="desc-toggle" data-code="${esc(c.code)}" aria-expanded="${descOpen}" aria-controls="desc-${esc(c.code)}">${descOpen ? "Show less" : "Show full description"}</button>`
        : "");
  } else {
    descHtml = `<p class="card-desc muted">No description on the UCD list</p>`;
  }
  const alsoHtml =
    alsoIn && alsoIn.length
      ? `<p class="also-listed">Also listed in ${alsoIn.map((n) => esc(n)).join(", ")}</p>`
      : "";

  card.innerHTML = `
    <div class="card-top">
      <div>
        <h3><a class="module-link" href="${UCD_MODULE_BASE}${esc(c.code)}" target="_blank" rel="noopener" title="View ${esc(c.code)} on ucd.ie">${esc(c.title || moduleTitle(c.code))}</a></h3>
        <div class="card-meta">
          ${meta.map((m) => typeof m === "string" ? `<span>${esc(m)}</span>` : `<span${m.title ? ` title="${esc(m.title)}"` : ""}>${esc(m.text)}</span>`).join(`<span class="meta-dot" aria-hidden="true">·</span>`)}
        </div>
        ${overBadge || badges.length ? `<div class="badges">
          ${overBadge}
          ${badges.map((b) => `<span class="badge ui-badge${b.cls ? " " + esc(b.cls) : ""}${data && data.found ? " live" : ""}"${b.title ? ` title="${esc(b.title)}"` : ""}>${esc(b.text !== undefined ? b.text : b)}</span>`).join("")}
        </div>` : ""}
      </div>
      <div class="card-code-col">
        <span class="card-code">${esc(c.code)}</span>
        <label class="cmp-pick" title="Add to compare modules"><input type="checkbox" class="cmp-toggle" data-code="${esc(c.code)}" aria-label="Compare ${esc(c.code)} ${esc(c.title || moduleTitle(c.code))}" ${comparePick.has(c.code) ? "checked" : ""} /> compare</label>
        ${reportLink}
      </div>
    </div>
    ${alsoHtml}
    ${descHtml}
    ${c.comments ? `<div class="card-note" title="From the UCD CSNL streams page">${esc(note)}</div>` : ""}
    ${prereqView ? `<p class="card-prereq${prereqView.cls ? " " + prereqView.cls : ""}"${prereqView.cls === "warn" ? ' role="note"' : ""}>${esc(prereqView.text)}</p>` : ""}
    ${examNote}
    ${assessHtml}
    <div class="offerings" data-code="${esc(c.code)}"></div>
  `;

  const descBtn = card.querySelector(".desc-toggle");
  if (descBtn) {
    descBtn.addEventListener("click", () => {
      const on = !descExpanded.has(c.code);
      if (on) descExpanded.add(c.code);
      else descExpanded.delete(c.code);
      descBtn.textContent = on ? "Show less" : "Show full description";
      descBtn.setAttribute("aria-expanded", String(on));
      const descEl = card.querySelector(".card-desc");
      if (descEl) descEl.textContent = on ? fullDesc : shortDesc || fullDesc;
    });
  }

  const offeringsEl = card.querySelector(".offerings");
  if (!data) {
    offeringsEl.innerHTML = `<div class="note loading">Loading live timetable…</div>`;
  } else if (data.failed) {
    // the fetch itself failed (network/UCD down) - explain why and offer a retry
    offeringsEl.innerHTML = `<div class="note warn fail">Couldn't load this timetable. ${esc(friendlyFailure(data.reason))} <button class="retry-module" data-code="${esc(c.code)}">Retry</button></div>`;
  } else if (data.found === false || !data.classes || data.classes.length === 0) {
    // Two different states look alike in the response but read differently:
    // a module UCD has not timetabled yet, and a module UCD knows but returns
    // no weekly schedule for right now (for example when its timetable page
    // carries contact hours only). Say which one happened and link to UCD.
    const ucdLink = `<a class="note-link" href="${UCD_MODULE_BASE}${esc(c.code)}" target="_blank" rel="noopener">Check this module on UCD</a>`;
    const noteHtml = `<div class="note warn">${esc(CSNLCore.timetableNote(data))} ${ucdLink}</div>`;
    // The module can still be selected for its credits and CSNL rules, with no
    // class times and no clash check.
    const withoutTimes = !data.failed && currentSelection().some((s) => s.code === c.code && !s.offeringKey);
    offeringsEl.innerHTML =
      noteHtml +
      `<label class="offering no-times${withoutTimes ? " checked" : ""}">
        <input type="checkbox" data-code="${esc(c.code)}" data-key="" ${withoutTimes ? "checked" : ""} />
        <div class="off-main">
          <div class="off-type">Select without times</div>
          <div class="off-meta">Counts toward your credits and CSNL rules. No class times, so no clash check.</div>
        </div>
      </label>`;
  } else {
    // Which offerings clash with the CURRENT selection? Computed live so a
    // conflicting pick is visible before it's made - the plan builder then
    // becomes the recovery tool, not the first line of defence.
    for (const cls of data.classes) {
      const key = offeringKey(cls);
      const checked = currentSelection().some(
        (s) => s.code === c.code && s.offeringKey === key
      );
      const clashWith = [...new Set(
        currentSelection()
          .filter((s) => {
            if (s.code === c.code) return false;
            const d = live.get(s.code);
            const other = d && d.classes ? d.classes.find((x) => offeringKey(x) === s.offeringKey) : null;
            return other && classesClash(cls, other);
          })
          .map((s) => s.code)
      )];
      const weeks = cls.weeks && cls.weeks.length ? `Weeks ${cls.weeks[0]}-${cls.weeks[cls.weeks.length - 1]}` : "";
      const loc = cls.location ? ` · ${esc(cls.location)}` : "";
      const div = document.createElement("label");
      div.className = "offering" + (checked ? " checked" : "") + (clashWith.length ? " clash-preview" : "");
      div.innerHTML = `
        <input type="checkbox" ${checked ? "checked" : ""} data-code="${esc(c.code)}" data-key="${esc(key)}" />
        <div class="off-main">
          <div class="off-type">${esc(cls.typeLabel)} ${cls.offering ? "· Offering " + esc(cls.offering) : ""}</div>
          <div class="off-time">${esc(cls.day)} ${esc(cls.startTime)}-${esc(cls.endTime)}</div>
          <div class="off-meta">${weeks}${loc}</div>
          ${clashWith.length ? `<div class="off-clash" title="Picking this would clash with your current selection">⚠ clashes with ${esc(clashWith.join(", "))}</div>` : ""}
        </div>
      `;
      offeringsEl.appendChild(div);
    }
  }
  return card;
}

function currentSelection() {
  return selection[activeTimetable] || [];
}

// Codes already selected in the active timetable (each module once).
function selectedCodeSet() {
  return new Set(currentSelection().map((s) => s.code));
}

// Adds the given codes to the current timetable, auto-picking one offering
// per module (the first, since offerings are alternatives - the weekly grid
// makes swaps easy). Skips codes already selected. Undoable.
function addThemeCores(themeName, codes) {
  const plan = CSNLCore.coreAddPlan(codes, [...selectedCodeSet()], (code) => moduleInfo(code));
  if (!plan.total) return;
  if (plan.stopped && !plan.add.length) {
    showToast(
      `No core modules added. Stopped before ${plan.stopped.code}: ${CSNLCore.coreAddStopText(plan.stopped)}`,
      null,
      6000
    );
    return;
  }
  const sel = currentSelection().slice();
  const added = [];
  let withoutTimes = 0;
  for (const code of plan.add) {
    const data = live.get(code);
    if (!data || data.failed) continue;
    const entries = defaultSelectionEntries(code, data);
    if (!entries.length) continue;
    for (const entry of entries) sel.push(entry);
    added.push(code);
    if (!entries[0].offeringKey) withoutTimes++;
  }
  if (!added.length) {
    showToast(`No ${themeName} core module can be added right now.`, null, 4000);
    return;
  }
  const snapshot = snapshotSelection();
  selection[activeTimetable] = sel;
  saveState();
  withViewTransition(() => {
    refreshUI();
    syncUrl();
  });
  const stopText = plan.stopped
    ? `Stopped before ${plan.stopped.code}: ${CSNLCore.coreAddStopText(plan.stopped)}`
    : "";
  showToast(
    plan.stopped
      ? `Added ${added.length} of ${plan.total} core modules. ${stopText}`
      : withoutTimes === added.length
        ? `Added ${added.length} core module${added.length > 1 ? "s" : ""} without class times - credits and CSNL rules update now.`
        : `Added ${added.length} core module${added.length > 1 ? "s" : ""} - one offering each; swap offerings in the list if you prefer another group.`,
    () => restoreSelection(snapshot, "Previous selection"),
    plan.stopped ? 7000 : 6000
  );
}

function toggleOffering(code, key, checked) {
  key = key || "";
  let sel = currentSelection();
  if (checked) {
    if (!sel.some((s) => s.code === code && s.offeringKey === key)) {
      sel = sel.concat({ code, offeringKey: key });
    }
  } else {
    sel = sel.filter((s) => !(s.code === code && s.offeringKey === key));
  }
  selection[activeTimetable] = sel;
  saveState();
  // refreshUI() rebuilds the course list. Remember which offering checkbox
  // had focus so a keyboard pick keeps its place instead of dropping to body.
  const focused = document.activeElement;
  const restoreFocus =
    focused && els.courseList.contains(focused) && focused.matches('input[type="checkbox"]:not(.cmp-toggle)')
      ? { code: focused.dataset.code || "", key: focused.dataset.key || "" }
      : null;
  withViewTransition(() => {
    refreshUI();
    syncUrl();
    if (restoreFocus) {
      const target = els.courseList.querySelector(
        `input[type="checkbox"][data-code="${CSS.escape(restoreFocus.code)}"][data-key="${CSS.escape(restoreFocus.key)}"]:not(.cmp-toggle)`
      );
      if (target) target.focus({ preventScroll: true });
    }
  });
}

// ---------------------------------------------------------------------------
// summary + credits
// ---------------------------------------------------------------------------

// The one credit total for the active timetable: a module counts once, however
// many of its offerings are ticked. The summary, the print header and the year
// warning all ask here, so they cannot show different numbers.
function selectedCredits() {
  return CSNLCore.selectionCredits(currentSelection(), (code) => {
    const info = moduleInfo(code);
    return info && info.credits ? info.credits : 0;
  });
}

function renderSummary() {
  const sel = currentSelection();
  const list = els.summaryList;
  list.innerHTML = "";

  const byCode = new Map();
  for (const s of sel) {
    if (!byCode.has(s.code)) byCode.set(s.code, []);
    byCode.get(s.code).push(s.offeringKey);
  }

  const credits = selectedCredits();
  for (const [code, keys] of byCode) {
    const data = live.get(code);
    const info = moduleInfo(code);
    const classes = keys
      .map((k) => (data && data.classes ? data.classes.find((x) => offeringKey(x) === k) : null))
      .filter(Boolean);
    const first = classes[0];
    const detail = first
      ? `${first.day} ${first.startTime}-${first.endTime}${first.location ? " · " + first.location : ""}${classes.length > 1 ? ` +${classes.length - 1} more` : ""}`
      : (data && (!data.classes || !data.classes.length) ? "No class times yet" : "No class chosen yet");
    const item = document.createElement("div");
    item.className = "summary-item";
    // Swipe left for the remove action. The button keeps its handler; the
    // component mirrors it into the pane and leaves the row itself alone.
    item.setAttribute("data-swipe-row", "");
    item.setAttribute("data-swipe-label", "Selection actions");
    item.innerHTML = `
      <div class="s-main">
        <span class="s-code-chip">${esc(code)}</span>
        <div class="s-text">
          <div class="s-code">${esc(moduleTitle(code))}</div>
          <div class="s-detail">${esc(detail)}</div>
        </div>
      </div>
      <span class="s-credits">${info && info.credits ? esc(String(info.credits)) + " cr" : ""}</span>
      <button class="s-x" data-code="${esc(code)}" title="Remove from selection" aria-label="Remove ${esc(moduleTitle(code))} from selection" data-swipe-action data-swipe-label="Remove" data-swipe-tone="danger">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    `;
    // The ":" on the row: the swipe keeps its Remove source above (the component
    // hides it), and this opens the same two choices for a pointer or a
    // keyboard, where a sideways gesture is not available.
    const menuBtn = document.createElement("button");
    menuBtn.type = "button";
    menuBtn.className = "im-trigger s-menu";
    menuBtn.textContent = ":";
    menuBtn.setAttribute("aria-label", `Actions for ${moduleTitle(code)}`);
    menuBtn.setAttribute("title", `Actions for ${moduleTitle(code)}`);
    item.appendChild(menuBtn);
    if (window.InlineMenu) {
      InlineMenu.attach(menuBtn, {
        label: `Actions for ${moduleTitle(code)}`,
        items: [
          { id: "open", label: "Open on UCD", onSelect: () => window.open(UCD_MODULE_BASE + encodeURIComponent(code), "_blank", "noopener") },
          { id: "remove", label: "Remove from selection", destructive: true, confirmLabel: "Remove again", onSelect: () => {
            selection[activeTimetable] = currentSelection().filter((s) => s.code !== code);
            saveState();
            refreshUI();
            syncUrl();
          } },
        ],
      });
    }
    list.appendChild(item);
  }

  if (sel.length === 0) {
    list.innerHTML = `<p class="muted sel-empty">Nothing selected yet. Tick a module in the list.</p>`;
  }
  els.totalCredits.textContent = `${credits} credits`;
  // The badge is an Animated Counter when the kit is present: it rolls from the
  // digit on screen to this one. Without the kit the line above is the whole
  // behaviour, which is also what a reduced-motion visitor gets.
  if (window.AnimatedCounter) {
    try { AnimatedCounter.set(els.totalCredits, credits); } catch (err) { /* the badge still shows the number */ }
  }
  renderCreditsBar(credits);
  renderCreditsBreakdown();
  renderCreditProgress(credits);
  renderLevelChart();
  renderStudioCards();
}

// Studio side cards and hero pill: every value comes from the real selection,
// the real timetable clash check and the real exam check.
function renderStudioCards() {
  const sel = currentSelection();
  const seen = new Set();
  const codes = [];
  let comp = 0;
  let nonComp = 0;
  let level3 = 0;
  let allFive = true;
  for (const s of sel) {
    if (seen.has(s.code)) continue;
    seen.add(s.code);
    codes.push(s.code);
    const info = moduleInfo(s.code);
    if (!info || !info.credits) continue;
    if (info.credits !== 5) allFive = false;
    if (String(s.code).startsWith("COMP")) comp += info.credits;
    else nonComp += info.credits;
    if (moduleLevel(s.code) <= 3) level3 += info.credits;
  }
  const credits = selectedCredits();
  const limits = CSNLCore.LIMITS;
  const semNow = getCurrentSemester();
  const termName = semNow === "1" ? "Autumn" : semNow === "2" ? "Spring" : "this semester";
  const overCap = level3 > limits.maxLevel3 || nonComp > limits.maxNonComp;

  if (els.snapshotClashes) els.snapshotClashes.textContent = String(clashCount);
  if (els.heroCreditPillText) els.heroCreditPillText.textContent = `${credits} / 30 credits`;
  if (els.heroCreditPillTick) els.heroCreditPillTick.hidden = credits < 30;
  if (els.heroSummary) {
    const semLabel = semNow ? `Semester ${semNow}` : "Semester";
    const clashText = clashCount === 0 ? "zero clashes" : `${clashCount} clash${clashCount === 1 ? "" : "es"}`;
    els.heroSummary.textContent = `${semLabel} · ${credits} credits chosen · ${clashText}`;
  }
  if (els.studioCreditsHeadingTotal) els.studioCreditsHeadingTotal.textContent = `${credits} / 30 cr`;
  if (els.studioCreditsRing) els.studioCreditsRing.textContent = String(credits);
  if (els.studioCreditsStatus) {
    els.studioCreditsStatus.textContent =
      credits === 0 ? "No modules chosen"
        : credits === 30 ? `Full-time ${termName}`
          : credits > 30 ? `Overload · ${termName}`
            : `Part-time ${termName}`;
  }
  if (els.studioCreditsLine) {
    if (credits === 0) {
      els.studioCreditsLine.textContent = "Pick 30 credits for a full-time semester.";
    } else {
      const count = codes.length;
      const modText = allFive
        ? `All ${count} module${count === 1 ? " is" : "s are"} 5 credits`
        : `${count} module${count === 1 ? "" : "s"} selected`;
      els.studioCreditsLine.textContent = `${modText} and ${overCap ? "go over a CSNL cap." : "fit every CSNL cap."}`;
    }
  }
  if (els.planHealth) {
    const clashOk = clashCount === 0;
    const examCodes = codes.filter((code) => isExamModule(code, live.get(code)));
    let examClass = "good";
    let examText = "None selected";
    if (!examMapLoaded) {
      examClass = "neutral";
      examText = "Checking UCD…";
    } else if (examCodes.length) {
      examClass = "bad";
      examText = `${examCodes.join(", ")} ${examCodes.length === 1 ? "has" : "have"} a final exam`;
    }
    const row = (ok, label, value) =>
      `<li class="studio-rule-row"><span class="studio-rule-label">${ok === false ? '<span class="studio-rule-icon bad" aria-hidden="true">!</span>' : ""}${label}</span><span class="studio-rule-value">${esc(value)}</span></li>`;
    els.planHealth.innerHTML = [
      row(credits <= limits.taught, `${limits.taught} taught credits in the year`, `${credits} / ${limits.taught} cr`),
      row(level3 <= limits.maxLevel3, "Level 3 or below", `${level3} / ${limits.maxLevel3} cr`),
      row(nonComp <= limits.maxNonComp, "Non-COMP modules", `${nonComp} / ${limits.maxNonComp} cr`),
      row(clashOk, "No timetable clashes", clashOk ? "0 clashes" : `${clashCount} clash${clashCount === 1 ? "" : "es"}`),
      row(examClass === "neutral" ? null : examClass === "good", "Final exams", examText),
    ].join("");
  }
}

/* Credits by module level, in the Selection panel, as the design system's
   analytics-chart. moduleLevel() is the picker's own rule, so this cannot
   disagree with the policy warning the breakdown above already shows. */
function renderLevelChart() {
  const host = document.getElementById("level-chart");
  if (!host || !window.AnalyticsChart) return;
  const seen = new Set();
  const credits = { 1: 0, 2: 0, 3: 0, 4: 0 };
  let any = false;
  for (const s of currentSelection()) {
    if (seen.has(s.code)) continue;
    seen.add(s.code);
    const info = moduleInfo(s.code);
    if (!info || !info.credits) continue;
    const lvl = moduleLevel(s.code);
    if (!lvl) continue;
    credits[lvl] = (credits[lvl] || 0) + info.credits;
    any = true;
  }
  if (!any) {
    AnalyticsChart.render(host, [], { label: "credits by level", empty: "Pick a few modules and their level mix appears here." });
    return;
  }
  AnalyticsChart.render(host, [1, 2, 3, 4].map(l => ({
    label: "Level " + l,
    value: credits[l] || 0,
  })), {
    label: "credits by level",
    format: v => v + " cr",
  });
}

// Progress toward the ~90-credit CSNL year, shown as a bar next to the
// numeric breakdown so "how far along am I" needs no mental arithmetic.
let creditBarPainted = false;
function renderCreditProgress(credits) {
  const el = document.getElementById("credit-progress");
  if (!el) return;
  const pct = Math.max(0, Math.min(100, Math.round((credits / TOTAL_YEAR_TARGET) * 100)));
  const zone = credits > TOTAL_WARN_HIGH ? "over" : credits >= TOTAL_YEAR_TARGET ? "good" : credits >= TOTAL_WARN_LOW ? "near" : "low";
  const taught = CSNLCore.LIMITS.taught;
  const thesis = TOTAL_YEAR_TARGET - taught;
  const label =
    credits === 0
      ? `A full year is about ${TOTAL_YEAR_TARGET} credits: ${taught} taught plus a ${thesis}-credit thesis.`
      : credits > TOTAL_WARN_HIGH
        ? `${credits - TOTAL_YEAR_TARGET} credits over the ${TOTAL_YEAR_TARGET}-credit year. Consider removing a module.`
        : credits >= TOTAL_YEAR_TARGET
          ? `Full-year target reached. The thesis brings the total to about ${TOTAL_YEAR_TARGET} credits.`
          : `${TOTAL_YEAR_TARGET - credits} more credits to reach the ${TOTAL_YEAR_TARGET}-credit year.`;
  const spoken = `${credits} of ${TOTAL_YEAR_TARGET} credits`;
  el.innerHTML = `
    <div class="cp-head">
      <span>Progress to the year</span>
      <span class="cp-value"><span data-countup data-countup-key="cp-pct">${pct}%</span> of ${TOTAL_YEAR_TARGET}</span>
    </div>
    <div class="cp-track" role="meter" aria-label="Progress toward the ${TOTAL_YEAR_TARGET}-credit year" aria-valuemin="0" aria-valuemax="${TOTAL_YEAR_TARGET}" aria-valuenow="${Math.min(credits, TOTAL_YEAR_TARGET)}" aria-valuetext="${esc(spoken)}"><div class="cp-fill zone-${zone}"></div></div>
    <p class="cp-note">${esc(label)}</p>
  `;
  // Width through CSSOM rather than a style="…" attribute: the deployed CSP is
  // `style-src 'self'` with no 'unsafe-inline', which blocks style attributes
  // parsed out of markup. CSSOM writes are not governed by CSP, so the bar
  // still animates and the policy stays strict.
  const fill = el.querySelector(".cp-fill");
  if (!fill) return;
  // The bar grows from zero once on first paint; later updates set the width
  // at once so repeated redraws stay quiet.
  if (!creditBarPainted && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    fill.style.width = "0%";
    fill.getBoundingClientRect();
    requestAnimationFrame(() => {
      fill.style.width = `${pct}%`;
    });
  } else {
    fill.style.width = `${pct}%`;
  }
  creditBarPainted = true;
}

// Live credit breakdown in the Selection panel: COMP vs non-COMP, and
// Level 3-or-below vs Level 4, each counted once per module (not per
// offering). The same rules the policy warning enforces, shown while picking.
function renderCreditsBreakdown() {
  const el = els.creditsBreakdown;
  if (!el) return;
  const seen = new Set();
  let comp = 0;
  let nonComp = 0;
  let level3 = 0;
  let level4 = 0;
  for (const s of currentSelection()) {
    if (seen.has(s.code)) continue;
    seen.add(s.code);
    const info = moduleInfo(s.code);
    if (!info || !info.credits) continue;
    const cr = info.credits;
    const lvl = moduleLevel(s.code);
    if (String(s.code).startsWith("COMP")) comp += cr;
    else nonComp += cr;
    if (lvl <= 3) level3 += cr;
    else level4 += cr;
  }
  const cell = (label, value, over, key) =>
    `<div class="cb-cell${over ? " over" : ""}" title="${esc(label)}">` +
    `<span class="cb-val" data-countup data-countup-key="${key}">${value}</span><span class="cb-label">${esc(label)}</span></div>`;
  el.innerHTML = `
    ${cell("COMP", `${comp} cr`, false, "cb-comp")}
    ${cell("Non-COMP", `${nonComp} cr`, nonComp > POLICY_MAX_NON_COMP, "cb-noncomp")}
    ${cell("Level ≤3", `${level3} cr`, level3 > POLICY_MAX_LEVEL3, "cb-level3")}
    ${cell("Level 4+", `${level4} cr`, false, "cb-level4")}
  `;
}

// Phone credits bar: the same running total, pinned over the catalogue on a
// small screen, with a short mark when a CSNL limit is over.
function renderCreditsBar(credits) {
  if (!els.creditsBar || !els.creditsBarTotal) return;
  const seen = new Set();
  let nonComp = 0;
  let level3 = 0;
  for (const s of currentSelection()) {
    if (seen.has(s.code)) continue;
    seen.add(s.code);
    const info = moduleInfo(s.code);
    if (!info || !info.credits) continue;
    if (!String(s.code).startsWith("COMP")) nonComp += info.credits;
    if (moduleLevel(s.code) <= 3) level3 += info.credits;
  }
  const marks = [];
  if (credits > TOTAL_WARN_HIGH) marks.push(`over ${TOTAL_WARN_HIGH}-credit year`);
  if (level3 > CSNLCore.LIMITS.maxLevel3) marks.push("Level 3 limit");
  if (nonComp > CSNLCore.LIMITS.maxNonComp) marks.push("non-COMP limit");
  els.creditsBarTotal.textContent = `${credits} credits`;
  if (els.creditsBarMarks) els.creditsBarMarks.textContent = marks.length ? `Over ${marks.join(" · ")}` : "";
  els.creditsBar.classList.toggle("over", marks.length > 0);
  syncStickyHeights();
}

// ---------------------------------------------------------------------------
// weekly timetable
// ---------------------------------------------------------------------------

function createGrid() {
  els.timetableGrid.innerHTML = "";
  // The event layer lives inside the grid (not the wrap) so its percentage
  // positions resolve against the real grid width; rebuild it here because
  // the innerHTML wipe above removes the copy from index.html.
  const evLayer = document.createElement("div");
  evLayer.id = "timetable-events";
  evLayer.className = "timetable-events";
  els.timetableGrid.appendChild(evLayer);
  els.timetableEvents = evLayer;
  const todayName = DAY_NAMES[new Date().getDay()];
  DAYS.forEach((day, i) => {
    const h = document.createElement("div");
    h.className = "day-header" + (day === todayName ? " today" : "");
    h.textContent = day;
    h.style.gridColumn = `${i + 2} / ${i + 3}`;
    els.timetableGrid.appendChild(h);
  });
  for (let i = 0; i < 12; i++) {
    const hour = HOUR_START + i;
    const t = document.createElement("div");
    t.className = "time-slot";
    t.textContent = `${hour}:00`;
    t.style.gridRow = `${i + 2} / ${i + 3}`;
    els.timetableGrid.appendChild(t);
    for (let j = 0; j < 5; j++) {
      const cell = document.createElement("div");
      cell.className = "grid-cell";
      cell.style.gridRow = `${i + 2} / ${i + 3}`;
      cell.style.gridColumn = `${j + 2} / ${j + 3}`;
      els.timetableGrid.appendChild(cell);
    }
  }
}

// Hover tooltip for a timetable event: module metadata + class details.
function evTooltipMarkup(info, data, cls, code) {
  const meta = [];
  const badges = [];
  if (info.kind === "core" || info.kind === "optional") {
    meta.push(info.kind === "core" ? "Core" : "Optional");
  }
  if (info.credits) meta.push(`${info.credits} cr`);
  const sem = info.semester || (data && data.semester);
  if (sem) meta.push(`Sem ${sem.replace(",", "+")}`);
  if (examMapLoaded && isExamModule(code, data)) {
    badges.push(`<span class="tt-badge exam">Final Exam</span>`);
  }
  // The why-behind-the-badge, same source the exam-free filter uses.
  const why = examInfo[code] ? examInfo[code].label : null;
  // Alternative offerings of the same session type: one click swaps the
  // selected group straight from the grid, no need to find the card again.
  const key = offeringKey(cls);
  const swaps = (data && data.classes ? data.classes : []).filter(
    (x) => x.type === cls.type && offeringKey(x) !== key
  );
  const swapHtml = swaps.length
    ? `<div class="tt-row tt-swaps">${swaps
        .map(
          (x) =>
            `<button class="swap-offering" data-code="${esc(code)}" data-from="${esc(key)}" data-to="${esc(offeringKey(x))}" title="Switch to this offering">↔ ${esc(x.day)} ${esc(x.startTime)}${x.offering ? " · " + esc(x.offering) : ""}</button>`
        )
        .join("")}</div>`
    : "";
  const weeks = cls.weeks && cls.weeks.length ? `Weeks ${cls.weeks[0]}-${cls.weeks[cls.weeks.length - 1]}` : "";
  return `
    <div class="ev-tooltip" role="group" aria-label="Class details">
      <div class="tt-title">${esc(info.title)} <span class="mono">${esc(code)}</span></div>
      <div class="tt-sub">${data && data.year ? esc(data.year) + " · " : ""}${esc(cls.typeLabel)} ${esc(cls.day)} ${esc(cls.startTime)}-${esc(cls.endTime)}</div>
      <div class="tt-divider"></div>
      ${meta.length ? `<div class="tt-row tt-meta">${esc(meta.join(" · "))}</div>` : ""}
      ${badges.length ? `<div class="tt-row">${badges.join("")}</div>` : ""}
      ${why ? `<div class="tt-row tt-why">${esc(why)}</div>` : ""}
      ${swapHtml}
      ${weeks ? `<div class="tt-row">${esc(weeks)}</div>` : ""}
      ${cls.location ? `<div class="tt-row">Location: ${esc(cls.location)}</div>` : ""}
      ${cls.offering ? `<div class="tt-row">Offering ${esc(cls.offering)} · CRN ${esc(cls.crn || "-")}</div>` : ""}
    </div>`;
}

// Does a class belong in the currently selected semester view? Classes with
// an unknown term are shown in every view so they can never silently vanish.
function classInView(cls) {
  if (viewTerm === "all") return true;
  const t = classTerms(cls);
  if (!t.length) return true;
  return t.includes(viewTerm);
}

// Tiny "S1 / S2 / S1+S2" tag for the all-semesters view, so same-time slots
// from different semesters read as separate rather than as a clash.
function semTag(cls) {
  const t = classTerms(cls);
  if (t.length === 2) return " (S1+S2)";
  if (t.length === 1) return ` (S${t[0]})`;
  return "";
}

function renderSemSelector() {
  if (els.ttSemesterLabel) {
    els.ttSemesterLabel.textContent = viewTerm === "all" ? "· All semesters" : viewTerm === "1" ? "· Semester 1" : "· Semester 2";
  }
  if (!els.semSelector) return;
  for (const chip of els.semSelector.querySelectorAll("[data-sem]")) {
    const active = chip.dataset.sem === viewTerm;
    chip.classList.toggle("active", active);
    chip.setAttribute("aria-pressed", String(active));
  }
}

function renderTimetable() {
  els.timetableEvents.innerHTML = "";
  let hasClash = false;
  clashCount = 0;
  let hiddenBySem = 0;
  const events = [];

  for (const s of currentSelection()) {
    const info = moduleInfo(s.code);
    const data = live.get(s.code);
    if (!info || !data || !data.classes) continue;
    const cls = data.classes.find((x) => offeringKey(x) === s.offeringKey);
    if (!cls) continue;
    if (!classInView(cls)) {
      hiddenBySem++;
      continue;
    }

    const m = gridMetrics();
    const start = timeToMinutes(cls.startTime);
    const end = timeToMinutes(cls.endTime);
    const top = (start / 60 - HOUR_START) * m.hourH + m.headH;
    const height = ((end - start) / 60) * m.hourH;
    const dayIndex = DAY_INDEX[cls.day];
    if (!dayIndex) continue;

    const el = document.createElement("div");
    el.className = "timetable-event";
    const isLecture = /lecture/i.test(cls.typeLabel || "");
    const altPractical = !isLecture && (parseInt(hueFor(s.code), 10) || 0) % 2 === 0;
    el.classList.add(isLecture ? "ev-lecture" : altPractical ? "ev-practical-alt" : "ev-practical");
    el.tabIndex = 0;
    el.style.top = `${top}px`;
    el.style.height = `${Math.max(height, 24)}px`;
    el.style.setProperty("--ev-hue", hueFor(s.code));
    el.innerHTML = `
      <div class="ev-time">${esc(cls.startTime)}-${esc(cls.endTime)}${semTag(cls)}</div>
      <div class="ev-code">${esc(s.code)}</div>
      <div class="ev-meta">${esc(cls.typeLabel)}${cls.location ? " · " + esc(cls.location) : ""}</div>
      <span class="sr-only">${esc(info.title)}</span>
      ${evTooltipMarkup(info, data, cls, s.code)}
    `;
    const tip = el.querySelector(".ev-tooltip");
    if (tip) {
      const placeTip = () => {
        // Keep the whole tooltip inside the timetable's scroll viewport so it
        // is never clipped by the event card or by the horizontal scroller.
        const wrapEl = els.timetableWrap;
        const wrapRect = wrapEl.getBoundingClientRect();
        const rect = el.getBoundingClientRect();
        const left = wrapRect.left + wrapEl.clientLeft;
        const top = wrapRect.top + wrapEl.clientTop;
        const right = left + wrapEl.clientWidth;
        const bottom = top + wrapEl.clientHeight;
        const gap = 8;
        const pad = 2;
        let viewTop = 0;
        let viewBottom = window.innerHeight || document.documentElement.clientHeight;
        const header = document.querySelector(".topbar");
        if (header) {
          const headerRect = header.getBoundingClientRect();
          if (headerRect.height > 0 && headerRect.bottom > viewTop) viewTop = headerRect.bottom;
        }
        const mobileCta = document.querySelector(".studio-mobile-cta");
        if (mobileCta) {
          const ctaRect = mobileCta.getBoundingClientRect();
          if (ctaRect.width > 0 && ctaRect.height > 0 && ctaRect.top > 0) {
            viewBottom = Math.min(viewBottom, ctaRect.top);
          }
        }
        const limitTop = Math.max(top, viewTop) + pad;
        const limitBottom = Math.min(bottom, viewBottom) - pad;
        // Pin the width to its content so changing left cannot resize the
        // shrink-to-fit tooltip while it is being clamped.
        tip.style.width = "max-content";
        tip.style.maxWidth = Math.max(120, Math.min(300, wrapEl.clientWidth - 4)) + "px";
        // Two passes: re-measure after setting the box so the clamp holds.
        for (let pass = 0; pass < 2; pass += 1) {
          const w = tip.offsetWidth;
          const h = tip.offsetHeight;
          const minLeft = left + pad;
          const maxLeft = Math.max(minLeft, right - pad - w);
          const minTop = limitTop;
          const maxTop = Math.max(minTop, limitBottom - h);
          let x = rect.left + rect.width / 2 - w / 2;
          x = Math.min(Math.max(x, minLeft), maxLeft);
          const below = rect.bottom + gap;
          const above = rect.top - gap - h;
          let y;
          if (below + h <= limitBottom) y = below;
          else if (above >= minTop) y = above;
          else if (limitBottom - rect.bottom >= rect.top - limitTop) y = below;
          else y = above;
          y = Math.min(Math.max(y, minTop), maxTop);
          tip.style.left = Math.round(x - (rect.left + el.clientLeft)) + "px";
          tip.style.top = Math.round(y - (rect.top + el.clientTop)) + "px";
          tip.style.bottom = "auto";
          tip.style.transform = "none";
          tip.setAttribute("data-side", y >= rect.bottom ? "below" : "above");
        }
      };
      const showTip = () => {
        placeTip();
        tip.classList.add("show");
      };
      const hideTip = () => tip.classList.remove("show");
      if (window.matchMedia("(pointer: coarse)").matches) {
        // Touch has no hover - a tap toggles the tooltip (tap elsewhere closes).
        el.addEventListener("click", (e) => {
          if (e.target.closest(".swap-offering")) return;
          e.stopPropagation();
          if (tip.classList.contains("show")) {
            hideTip();
          } else {
            document.querySelectorAll(".ev-tooltip.show").forEach((t) => t.classList.remove("show"));
            showTip();
          }
        });
      } else {
        el.addEventListener("mouseenter", showTip);
        el.addEventListener("mouseleave", () => {
          if (!el.contains(document.activeElement)) hideTip();
        });
      }
      el.addEventListener("focusin", (e) => {
        if (e.target.matches(":focus-visible") || el.matches(":focus-visible")) showTip();
      });
      el.addEventListener("focusout", (e) => {
        if (!el.contains(e.relatedTarget)) hideTip();
      });
    }
    events.push({ el, cls, code: s.code, dayIndex, start, end, order: events.length });
  }

  // Same-slot events (same day + overlapping time) used to stack pixel-perfectly
  // on top of each other: only the topmost card was visible or tappable, so a
  // cross-semester pair sharing a slot read as a single broken or conflicting
  // block - especially on a phone. Split every overlapping cluster into lanes
  // so each class is separately visible, tappable and tagged (S1)/(S2).
  const m = gridMetrics();
  const colW = `((100% - ${m.timeW}px) / 5)`;
  const byDay = new Map();
  for (const ev of events) {
    if (!byDay.has(ev.dayIndex)) byDay.set(ev.dayIndex, []);
    byDay.get(ev.dayIndex).push(ev);
  }
  for (const dayEvents of byDay.values()) {
    // Cluster events connected by time overlap, so lanes never mix unrelated
    // clusters and non-overlapping neighbours keep the full column width.
    const parent = dayEvents.map((_, i) => i);
    const find = (x) => {
      while (parent[x] !== x) {
        parent[x] = parent[parent[x]];
        x = parent[x];
      }
      return x;
    };
    for (let i = 0; i < dayEvents.length; i++) {
      for (let j = i + 1; j < dayEvents.length; j++) {
        if (
          Math.max(dayEvents[i].start, dayEvents[j].start) <
          Math.min(dayEvents[i].end, dayEvents[j].end)
        ) {
          parent[find(j)] = find(i);
        }
      }
    }
    const groups = new Map();
    for (let i = 0; i < dayEvents.length; i++) {
      const r = find(i);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push(dayEvents[i]);
    }
    for (const group of groups.values()) {
      group.sort((a, b) => a.start - b.start || b.end - a.end || a.order - b.order);
      const lanes = []; // lanes[i] = end (minutes) of the last event in lane i
      for (const ev of group) {
        let lane = -1;
        for (let i = 0; i < lanes.length; i++) {
          if (lanes[i] <= ev.start) {
            lane = i;
            break;
          }
        }
        if (lane === -1) {
          lane = lanes.length;
          lanes.push(0);
        }
        lanes[lane] = ev.end;
        ev.lane = lane;
      }
      const laneCount = lanes.length;
      for (const ev of group) ev.laneCount = laneCount;
    }
  }
  for (const ev of events) {
    const laneW = ev.laneCount > 1 ? `(${colW} / ${ev.laneCount})` : colW;
    const lane = ev.lane === undefined ? 0 : ev.lane;
    ev.el.style.left =
      `calc(${m.timeW}px + ${ev.dayIndex - 1} * ${colW} + ${lane} * ${laneW} + 3px)`;
    ev.el.style.width = `calc(${laneW} - 6px)`;
  }
  // Same-module rows that overlap but are alternative groups of one session
  // (same day/time/type, differing only by offering group, e.g. two parallel
  // practical groups in different rooms) are mutually-exclusive alternatives,
  // not a conflict - a course must never show as clashing with itself. Only
  // flag a same-course pair when it is NOT such an alternative (i.e. two
  // genuinely different sessions that overlap).
  for (let i = 0; i < events.length; i++) {
    for (let j = i + 1; j < events.length; j++) {
      if (!classesClash(events[i].cls, events[j].cls)) continue;
      if (
        events[i].code === events[j].code &&
        isAlternativeGroup(events[i].cls, events[j].cls)
      ) {
        continue;
      }
      hasClash = true;
      clashCount++;
      events[i].el.classList.add("clash");
      events[j].el.classList.add("clash");
    }
  }

  els.clashWarning.textContent = hasClash
    ? "Warning: you have timetable clashes. Clashing slots are highlighted in red."
    : "";
  els.clashWarning.classList.toggle("hidden", !hasClash);
  for (const ev of events) els.timetableEvents.appendChild(ev.el);
  if (els.timetableEmpty) {
    const selCount = currentSelection().length;
    els.timetableEmpty.classList.toggle(
      "hidden",
      !(selCount > 0 && events.length === 0)
    );
    if (hiddenBySem > 0 && events.length > 0) {
      els.timetableEmpty.classList.remove("hidden");
      els.timetableEmpty.textContent =
        `${hiddenBySem} class${hiddenBySem > 1 ? "es" : ""} from the other semester ` +
        `${hiddenBySem > 1 ? "are" : "is"} hidden in this view.`;
    } else if (selCount > 0 && events.length === 0) {
      els.timetableEmpty.textContent =
        viewTerm === "all"
          ? "Nothing selected yet, or the selected classes have no published timings."
          : `No selected classes run in ${viewTerm === "1" ? "Semester 1 (Autumn)" : "Semester 2 (Spring)"}.`;
    } else {
      // Clear the old message so applyTimetableView cannot re-show a stale empty box.
      els.timetableEmpty.textContent = "";
    }
  }
  renderSemSelector();
  renderTimetableList(events);
  applyTimetableView();
  renderStudioCards();
}

// Studio Day/List view uses the same real class rows as the weekly grid.
function renderTimetableList(events) {
  if (!els.timetableList) return;
  const rows = events
    .slice()
    .sort((a, b) => a.dayIndex - b.dayIndex || a.start - b.start || a.order - b.order);
  els.timetableList.dataset.all = "";
  els.timetableList.innerHTML = "";
  for (const ev of rows) {
    const row = document.createElement("div");
    row.className = "timetable-list-row";
    row.setAttribute("role", "listitem");
    row.dataset.day = DAYS[ev.dayIndex - 1] || "";
    const info = moduleInfo(ev.code);
    const room = ev.cls.location ? ` · ${ev.cls.location}` : "";
    row.innerHTML = `
      <span class="tt-list-time">${esc(ev.cls.day)} ${esc(ev.cls.startTime)}-${esc(ev.cls.endTime)}</span>
      <span class="tt-list-code">${esc(ev.code)}</span>
      <span class="tt-list-title">${esc((info && info.title) || ev.code)}</span>
      <span class="tt-list-meta">${esc(ev.cls.typeLabel)}${esc(room)}</span>
    `;
    els.timetableList.appendChild(row);
  }
  if (!rows.length) {
    const empty = document.createElement("p");
    empty.className = "timetable-list-empty";
    empty.textContent = "No selected classes have published timings for this view.";
    els.timetableList.appendChild(empty);
  }
}

function applyTimetableView() {
  if (els.ttViewSelector) {
    for (const btn of els.ttViewSelector.querySelectorAll("[data-tt-view]")) {
      const active = btn.dataset.ttView === ttView;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    }
  }
  const isWeek = ttView === "week";
  if (els.timetableWrap) els.timetableWrap.classList.toggle("hidden", !isWeek);
  if (els.timetableEmpty) els.timetableEmpty.classList.toggle("hidden", !isWeek || !els.timetableEmpty.textContent);
  if (els.timetableList) {
    els.timetableList.classList.toggle("hidden", isWeek);
    for (const row of els.timetableList.querySelectorAll(".timetable-list-row")) {
      row.hidden = ttView === "day" && row.dataset.day !== ttDay;
    }
    const old = document.getElementById("tt-day-empty");
    if (old) old.remove();
    if (ttView === "day") {
      const shown = els.timetableList.querySelectorAll(".timetable-list-row:not([hidden])").length;
      if (!shown && !els.timetableList.querySelector(".timetable-list-empty")) {
        const noDay = document.createElement("p");
        noDay.className = "timetable-list-empty";
        noDay.id = "tt-day-empty";
        noDay.textContent = `No selected classes on ${ttDay} in this view.`;
        els.timetableList.appendChild(noDay);
      }
    }
  }
  if (els.ttDayPickWrap) els.ttDayPickWrap.classList.toggle("hidden", ttView !== "day");
}

// Close any open event tooltip when tapping elsewhere on the page.
document.addEventListener("click", (e) => {
  if (e.target.closest(".timetable-event")) return;
  document.querySelectorAll(".ev-tooltip.show").forEach((t) => t.classList.remove("show"));
});

// "Switch offering" buttons inside an event's tooltip: swap the selected
// group without leaving the grid.
function switchOffering(code, fromKey, toKey) {
  const sel = currentSelection().filter((s) => !(s.code === code && s.offeringKey === fromKey));
  if (!sel.some((s) => s.code === code && s.offeringKey === toKey)) {
    sel.push({ code, offeringKey: toKey });
  }
  const snapshot = snapshotSelection();
  selection[activeTimetable] = sel;
  saveState();
  withViewTransition(() => {
    refreshUI();
    syncUrl();
  });
  showToast("Offering switched.", () => restoreSelection(snapshot, "Previous selection"), 3500);
}
document.addEventListener("click", (e) => {
  const swap = e.target.closest(".swap-offering");
  if (!swap) return;
  e.stopPropagation();
  switchOffering(swap.dataset.code, swap.dataset.from, swap.dataset.to);
  document.querySelectorAll(".ev-tooltip.show").forEach((t) => t.classList.remove("show"));
});

// ---------------------------------------------------------------------------
// URL state: reflect the view (?q=search & ?t=timetable & ?s=selection) so a
// link can be deep-linked and shared. replaceState keeps the back button free
// of noise.
// ---------------------------------------------------------------------------

// Selection -> compact, readable URL form: "CODE:day.start.type.offering,..."
// (the internal offeringKey's "|" becomes "." so URLs stay clean).
function encodeSelection(sel) {
  return sel.map((s) => `${s.code}:${s.offeringKey.replace(/\|/g, ".")}`).join(",");
}

function decodeSelection(raw) {
  const out = [];
  for (const part of String(raw).split(",")) {
    const idx = part.indexOf(":");
    // An older link carries the code alone; the migration fills the rest.
    const code = idx > 0 ? part.slice(0, idx) : part;
    const key = idx > 0 ? part.slice(idx + 1).replace(/\./g, "|") : "";
    const entry = CSNLCore.migrateSelectionEntry({ code, offeringKey: key });
    if (entry && /^[A-Z]{2,5}\d{3,6}$/.test(entry.code)) out.push(entry);
  }
  return out;
}

// Side-panel tab and URL mapping. "Selection" is the default view, so it is
// left out of the URL; the other three tabs round-trip as ?tab=plans|saved|suggestions.
function sideTabParam() {
  const selected = document.querySelector(".side-tabs .ui-tab[aria-selected='true']");
  if (!selected) return "";
  if (selected.id === "side-tab-plans") return "plans";
  if (selected.id === "side-tab-compare") return "saved";
  if (selected.id === "side-tab-suggest") return "suggestions";
  return "";
}

function sideTabPanelId(value) {
  if (value === "plans") return "side-panel-plans";
  if (value === "saved" || value === "compare") return "side-panel-compare";
  if (value === "suggestions" || value === "suggest") return "side-panel-suggest";
  if (value === "selection") return "side-panel-selection";
  return "";
}

function applyInitialSideTab() {
  if (!initialSideTab) return;
  const root = document.querySelector("[data-ui-tabs]");
  const panelId = sideTabPanelId(initialSideTab);
  if (root && typeof root.activateTab === "function" && panelId) {
    initialSideTab = "";
    root.activateTab(panelId);
  }
}

// One builder for this page's link. The address bar (syncUrl) and the copied
// share link both ask here, so the text on screen and the text you copy cannot
// differ.
function pageUrl() {
  const sel = currentSelection();
  const qs = CSNLCore.pageQuery({
    q: els.search.value.trim(),
    f: CSNLCore.filtersToParam(listFilters),
    t: activeTimetable !== "Default Timetable" ? activeTimetable : "",
    tm: viewTerm !== "all" ? viewTerm : "",
    ts: timingFilter !== "all" ? timingFilter : "",
    tab: sideTabParam(),
    s: sel.length ? encodeSelection(sel) : "",
    p: CSNLCore.passedToParam(passedModules),
  });
  return qs ? `${location.pathname}?${qs}` : location.pathname;
}

function syncUrl() {
  history.replaceState(null, "", pageUrl());
}

// Apply ?q= / ?f= / ?t= / ?s= / ?p= / ?tm= / ?ts= / ?tab= from a shared link before the first render.
function readUrlParams() {
  const params = new URLSearchParams(location.search);
  const q = (params.get("q") || "").trim();
  if (q) els.search.value = q;
  const f = params.get("f");
  if (f !== null) listFilters = CSNLCore.filtersFromParam(f);
  const t = (params.get("t") || "").trim();
  if (t) {
    activeTimetable = t;
    if (!selection[t]) selection[t] = [];
  }
  const s = params.get("s");
  if (s) {
    const sel = decodeSelection(s);
    if (sel.length) selection[activeTimetable] = sel;
  }
  const p = params.get("p");
  if (p !== null) {
    const passed = CSNLCore.passedFromParam(p);
    if (passed.length) passedModules = passed;
  }
  const tm = params.get("tm");
  if (tm === "1" || tm === "2" || tm === "all") viewTerm = tm;
  const ts = (params.get("ts") || "").trim().toLowerCase();
  if (ts === "live" || ts === "none" || ts === "failed" || ts === "examfree") timingFilter = ts;
  const tab = (params.get("tab") || "").trim().toLowerCase();
  if (tab === "plans" || tab === "saved" || tab === "compare" || tab === "suggestions" || tab === "suggest" || tab === "selection") {
    initialSideTab = tab;
  }
}

// ---------------------------------------------------------------------------
// CSNL programme credit rules
// ---------------------------------------------------------------------------
// CSNL students may take at most 20 credits at Level 3 or below, and at most
// 15 credits from modules that aren't COMP coded. Shown alongside the clash
// warning, listing the exact modules that push past each limit.

// The two caps, from the one list of programme limits in csnl-core.js.
const POLICY_MAX_LEVEL3 = CSNLCore.LIMITS.maxLevel3; // credits at Level 3 or below
const POLICY_MAX_NON_COMP = CSNLCore.LIMITS.maxNonComp; // credits from non-COMP modules

// The first digit of a code's number is UCD's module level (COMP30960 -> 3).
// One rule lives in csnl-core.js so cards, filters, Compare and the engine agree.
const moduleLevel = CSNLCore.moduleLevel;

// Which currently-selected modules push the selection over each CSNL rule.
// Returns { level3: Set<code>, nonComp: Set<code> } - empty unless the rule
// is actually exceeded, so the module list can highlight exactly what to
// swap out.
function overLimitModules() {
  const seen = new Map(); // code -> info (each module once, not per offering)
  for (const s of currentSelection()) {
    if (!seen.has(s.code)) seen.set(s.code, moduleInfo(s.code));
  }
  const level3 = [];
  const nonComp = [];
  let l3Total = 0;
  let ncTotal = 0;
  for (const [code, info] of seen) {
    if (!info || !info.credits) continue;
    const lvl = moduleLevel(code);
    if (lvl <= 3) {
      l3Total += info.credits;
      level3.push(code);
    }
    if (!code.startsWith("COMP")) {
      ncTotal += info.credits;
      nonComp.push(code);
    }
  }
  return {
    level3: l3Total > POLICY_MAX_LEVEL3 ? new Set(level3) : new Set(),
    nonComp: ncTotal > POLICY_MAX_NON_COMP ? new Set(nonComp) : new Set(),
  };
}

function renderPolicyWarning() {
  const el = els.policyWarning;
  const seen = new Map(); // code -> info (each module once, not per offering)
  for (const s of currentSelection()) {
    if (!seen.has(s.code)) seen.set(s.code, moduleInfo(s.code));
  }
  const level3 = [];
  const nonComp = [];
  let l3Total = 0;
  let ncTotal = 0;
  for (const [code, info] of seen) {
    if (!info || !info.credits) continue;
    const lvl = moduleLevel(code);
    if (lvl <= 3) {
      l3Total += info.credits;
      level3.push({ code, credits: info.credits, level: lvl, title: info.title });
    }
    if (!code.startsWith("COMP")) {
      ncTotal += info.credits;
      nonComp.push({ code, credits: info.credits, title: info.title });
    }
  }
  const chip = (m) =>
    `<span class="policy-mod" title="${esc(m.title)}">${esc(m.code)}${m.level ? " · Level " + m.level : ""} · ${m.credits} cr</span>`;
  const rules = [];
  if (l3Total > POLICY_MAX_LEVEL3) {
    rules.push(
      `<div class="policy-rule">` +
        `<strong>Level 3 or below: ${l3Total} / ${POLICY_MAX_LEVEL3} credits</strong>, ${l3Total - POLICY_MAX_LEVEL3} over the limit` +
        `<div class="policy-mods">${level3.map(chip).join("")}</div>` +
        `</div>`
    );
  }
  if (ncTotal > POLICY_MAX_NON_COMP) {
    rules.push(
      `<div class="policy-rule">` +
        `<strong>Non-COMP modules: ${ncTotal} / ${POLICY_MAX_NON_COMP} credits</strong>, ${ncTotal - POLICY_MAX_NON_COMP} over the limit` +
        `<div class="policy-mods">${nonComp.map(chip).join("")}</div>` +
        `</div>`
    );
  }
  if (!rules.length) {
    el.classList.add("hidden");
    el.innerHTML = "";
    return;
  }
  el.classList.remove("hidden");
  el.innerHTML =
    `<div class="policy-head">Your selection is over the CSNL programme credit limits:</div>` +
    `<div class="policy-note">Students may take no more than 20 credits at Level 3 or below, and no more than 15 credits from non-COMP modules.</div>` +
    rules.join("");
}

// Prerequisite check in the Selection summary. Uses only the prerequisite
// data the catalogue really has (comments and description); when no module
// code is listed, it says so instead of guessing one.
function renderPrereqWarning() {
  const el = els.prereqWarning;
  if (!el) return;
  const selected = [...new Set(currentSelection().map((s) => s.code))];
  const passed = new Set(passedModules);
  const metSet = new Set([...selected, ...passed]);
  const label = (code) => {
    const info = moduleInfo(code);
    return code + (info && info.title && info.title !== code ? " (" + info.title + ")" : "");
  };
  const lines = [];
  let any = false;
  for (const code of selected) {
    const pre = CSNLCore.prereqInfo(moduleInfo(code) || {});
    if (!pre.needs) continue;
    any = true;
    const missing = pre.codes.filter((x) => !metSet.has(x));
    if (missing.length) {
      lines.push(
        `<div class="policy-rule"><strong>${esc(code)} needs ${esc(missing.map(label).join(", "))}${pre.conditional ? " (or a related module)" : ""}.</strong> Add it to your selection or record it under “Modules I have already passed”.</div>`
      );
    } else if (pre.codes.length) {
      lines.push(
        `<div class="policy-rule">${esc(code)}: prerequisite met (${esc(pre.codes.map(label).join(", "))}${pre.conditional ? " or a related module" : ""}).${pre.detail ? " Also check: " + esc(pre.detail) + "." : ""}</div>`
      );
    } else {
      lines.push(
        `<div class="policy-rule"><strong>${esc(code)}:</strong> UCD lists “${esc(pre.detail || "a prerequisite")}”. The CSNL list gives no module code. Check this on the UCD module page.</div>`
      );
    }
  }
  if (!any) {
    el.classList.add("hidden");
    el.innerHTML = "";
    return;
  }
  el.classList.remove("hidden");
  el.innerHTML =
    `<div class="policy-head">Prerequisite check</div>` +
    `<div class="policy-note">UCD makes the final call on prerequisites.</div>` +
    lines.join("");
}

// Total-credit target: a full CSNL year is 90 credits (60 taught + 30
// thesis). Warn when the selection sits far from it - under means not
// enough modules picked, over means too many - so the banner reads like
// the clash and policy warnings.
// The year target and the two warning lines, from csnl-core.js.
const TOTAL_YEAR_TARGET = CSNLCore.LIMITS.yearTarget;
const TOTAL_WARN_LOW = CSNLCore.LIMITS.warnLow; // below this: clearly under the year's need
const TOTAL_WARN_HIGH = CSNLCore.LIMITS.warnHigh; // above this: clearly over-enrolled

function renderTotalWarning() {
  const el = els.totalWarning;
  if (!el) return;
  const total = selectedCredits();
  if (total === 0) {
    el.classList.add("hidden");
    el.innerHTML = "";
    return;
  }
  const under = total < TOTAL_WARN_LOW;
  const over = total > TOTAL_WARN_HIGH;
  const show = under || over;
  el.classList.toggle("hidden", !show);
  el.classList.toggle("over", over);
  if (!show) {
    el.innerHTML = "";
    return;
  }
  const taught = CSNLCore.LIMITS.taught;
  const thesis = TOTAL_YEAR_TARGET - taught;
  const yearText = `A full CSNL year is about ${TOTAL_YEAR_TARGET} credits: ${taught} taught plus a ${thesis}-credit thesis.`;
  if (under) {
    el.innerHTML =
      `<div class="tw-head">You have ${total} credits. This is under the ${TOTAL_YEAR_TARGET}-credit year target.</div>` +
      `<div class="tw-note">${esc(yearText)} You are ${TOTAL_YEAR_TARGET - total} credits short. Add more modules to stay on track.</div>`;
  } else if (over) {
    el.innerHTML =
      `<div class="tw-head">You have ${total} credits. This is ${total - TOTAL_YEAR_TARGET} credits over the ${TOTAL_YEAR_TARGET}-credit year target.</div>` +
      `<div class="tw-note">${esc(yearText)} Consider removing a module to keep the workload manageable.</div>`;
  }
}

// ---------------------------------------------------------------------------
// timetable manager
// ---------------------------------------------------------------------------

function renderSwitcher() {
  els.timetableSwitcher.innerHTML = "";
  for (const name of Object.keys(selection)) {
    const opt = document.createElement("option");
    opt.value = name;
    opt.textContent = name;
    if (name === activeTimetable) opt.selected = true;
    els.timetableSwitcher.appendChild(opt);
  }
}

// ---------------------------------------------------------------------------
// exam awareness (for the no-exam plan builder)
// ---------------------------------------------------------------------------

// Weak signal: UCD publishes final sittings as timetable rows typed EXAM or
// EXM - but only for some modules. Others (e.g. GEOG40820) schedule the final
// exam outside the weekly timetable entirely, so this alone under-counts.
// The shared check lives in csnl-core.js.
const moduleHasExam = CSNLCore.moduleHasExam;

// Authoritative signal: each module's own UCD page (ucd.ie/modules/<CODE>)
// carries an Assessment Strategy table; a row typed "Exam …" is a final exam
// when it is timed "End of trimester" OR explicitly described as a "final
// exam", while mid-terms ("Week 9") and low-weight in-term tests do not
// count. The assessments function scrapes all module pages and returns the
// map.
const ASSESSMENTS_URL = "/.netlify/functions/assessments";
// v3: the "end of trimester OR final exam" wording - invalidates older maps.
const LS_ASSESS = "csnlPicker:assessments:v4";
const ASSESS_TTL_MS = 24 * 60 * 60 * 1000;
let examMap = null; // code -> true when the module page lists a final exam
let examMapLoaded = false; // fetch settled (success or fallback applied)
let examMapFailed = false; // check failed: use timetable exam rows only and say so

// Why a module is (not) exam-free, from the assessment scrape: a human
// sentence for the card note / tooltip, so the filter is auditable in-app.
function examReasonLabel(code) {
  const data = live.get(code);
  if (!examMapLoaded) return null;
  if (examMapFailed) {
    return moduleHasExam(data)
      ? "Has a final exam sitting (timetable EXAM/EXM row)"
      : "No timetable exam row found; UCD module-page check did not load";
  }
  if (examMap && examMap[code]) return "Has a final exam (per UCD module page)";
  if (moduleHasExam(data)) return "Has a final exam sitting (timetable EXAM/EXM row)";
  const info = moduleInfo(code);
  return `Exam-free - assessed ${info && info.credits ? "across coursework (" + info.credits + " cr)" : "by coursework"}; no final-exam component listed`;
}

function refreshExamInfo() {
  examInfo = {};
  for (const code of curatedCodes()) {
    const label = examReasonLabel(code);
    if (label) examInfo[code] = { hasExam: isExamModule(code, live.get(code)), label };
  }
}

// Client-side exam verdict from the module's own assessment rows (exported
// by the catalogue function): an exam-typed component counts when it is sat
// "End of trimester" OR explicitly says "final exam" - the exact rule the
// server's hasFinalExam implements, so both always agree by construction.
function clientHasFinalExam(assessments) {
  if (!Array.isArray(assessments)) return false;
  return assessments.some(
    (c) =>
      /^\s*exam/i.test(c.description || "") &&
      (/end\s+of\s+(the\s+)?(trimester|semester)/i.test(c.timing || "") ||
        /\bfinal\s+exam/i.test(c.description || ""))
  );
}

// The assessment rows for a module: the module-page scrape when it has them,
// otherwise the catalogue copy; null when there are none (renderers show nothing).
function moduleAssessments(code) {
  const rows = assessRows[code];
  if (Array.isArray(rows) && rows.length) return rows;
  const info = moduleInfo(code);
  return info && Array.isArray(info.assessments) && info.assessments.length ? info.assessments : null;
}

function loadAssessmentsCache() {
  try {
    const raw = localStorage.getItem(LS_ASSESS);
    if (!raw) return null;
    const { savedAt, map, rows, descriptions, catalogueYear } = JSON.parse(raw);
    if (!map || typeof map !== "object") return null;
    if (!savedAt || Date.now() - savedAt > ASSESS_TTL_MS) return null;
    // Yearly rollover: a map saved against last year's catalogue must not
    // survive into the new academic year (UCD publishes the new module set
    // around 1 August - the same rule currentCatalogueYear() encodes).
    if (catalogueYear && catalogueYear !== currentCatalogueYear()) return null;
    return {
      map,
      rows: rows && typeof rows === "object" ? rows : {},
      descriptions: descriptions && typeof descriptions === "object" ? descriptions : {},
    };
  } catch (e) {
    return null;
  }
}

// Loads the exam map: blob-cached server side, localStorage-cached client
// side. If UCD's module pages are unreachable, degrades gracefully - codes
// the scraper couldn't answer keep the weaker timetable-row heuristic.
async function loadAssessments() {
  const cached = loadAssessmentsCache();
  if (cached) {
    examMap = cached.map;
    assessRows = cached.rows;
    fullDescriptions = cached.descriptions;
    examMapFailed = false;
    examMapLoaded = true;
    refreshExamInfo();
    return;
  }
  try {
    const res = await fetch(ASSESSMENTS_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (!json || !json.results || !Object.keys(json.results).length) throw new Error("empty assessment map");
    const map = {};
    const rows = {};
    const descriptions = {};
    for (const [code, r] of Object.entries(json.results)) {
      if (!r) continue;
      if (r.status === "ok") {
        if (r.hasFinalExam) map[code] = true;
      } else if (moduleHasExam(live.get(code))) {
        map[code] = true; // scraper couldn't read the page - keep the weak signal
      }
      if (Array.isArray(r.components) && r.components.length) rows[code] = r.components;
      if (typeof r.description === "string" && r.description) descriptions[code] = r.description;
    }
    examMap = map;
    assessRows = rows;
    fullDescriptions = descriptions;
    lastAssessAt = json.generatedAt ? Date.parse(json.generatedAt) : null;
    examMapFailed = false;
    examMapLoaded = true;
    try {
      localStorage.setItem(
        LS_ASSESS,
        JSON.stringify({ savedAt: Date.now(), map, rows, descriptions, catalogueYear: currentCatalogueYear() })
      );
    } catch (e) {
      /* private mode / quota - cache is best-effort */
    }
  } catch (e) {
    // Service unavailable: keep the real timetable-row signal only. The read
    // side checks moduleHasExam() dynamically, because timings can arrive after
    // this failure; the note next to the chip says the data is partial.
    examMap = null;
    assessRows = {};
    fullDescriptions = {};
    examMapFailed = true;
    examMapLoaded = true;
    refreshExamInfo();
  }
}

// Has this module a final exam? Either the module-page assessment table or
// an EXAM/EXM timetable sitting is enough to count it as having one.
function isExamModule(code, data) {
  if (examMap && examMap[code]) return true;
  return moduleHasExam(data);
}

// ---------------------------------------------------------------------------
// clash-free plan builder
// ---------------------------------------------------------------------------
// Suggests combinations of modules whose live timetables can coexist (no
// class clashes, using the same rules as the weekly timetable), close to a
// target credit total. Pure client-side over the already-fetched live data.

function planModuleSemesters(info, data) {
  // "1", "2", or "1, 2" from the catalogue; fall back to live trimesters
  const sem = (info && info.semester) || (data && data.semester) || "";
  if (sem) return sem.split(",").map((s) => s.trim()).filter(Boolean);
  const trims = (data && data.trimesters) || [];
  return trims.map((t) => (/autumn/i.test(t) ? "1" : /spring/i.test(t) ? "2" : null)).filter(Boolean);
}

function planPool(sem, noExam) {
  // Modules with live classes + known credits, matching the chosen semester,
  // then the user's preference filters (avoid 9am / no Friday / max per day)
  // applied at module granularity: a module is only droppable if ALL its
  // classes could break the preference (otherwise filtering happens on the
  // clash-free assignment, which we check below).
  const pool = [];
  for (const code of curatedCodes()) {
    const data = live.get(code);
    const info = moduleInfo(code);
    const credits = info && info.credits ? info.credits : 0;
    if (!credits) continue;
    const sems = planModuleSemesters(info, data);
    // One rule decides whether a module can be taken: full, not running, the
    // wrong semester or no published timetable. It lives in csnl-core.js and
    // the plan engine asks the same function.
    const unavailable = CSNLCore.moduleUnavailableReason(
      {
        classes: data && data.found !== false && Array.isArray(data.classes) ? data.classes : [],
        sems,
        full: !!(data && data.full),
        running: !data || data.running !== false,
      },
      sem
    );
    if (unavailable) continue;
    if (noExam && isExamModule(code, data)) continue;
    // Hard preference filters: drop modules that CANNOT satisfy them.
    // "no 9am" = the module must not require any attendance before 10:00,
    // so anything with an 8am/9am sitting (lecture, lab, whatever) is out.
    if (planPrefs.noEarly && data.classes.some((cls) => timeToMinutes(cls.startTime) < 10 * 60)) continue;
    if (planPrefs.noFriday && data.classes.every((cls) => cls.day === "Fri")) continue;
    if (planPrefs.maxPerDay > 0) {
      const perDay = {};
      let possible = true;
      for (const cls of data.classes) {
        perDay[cls.day] = (perDay[cls.day] || 0) + 1;
      }
      // A module breaks "max per day" only when every one of its class days
      // is already at the cap with the current selection counted in.
      for (const day of Object.keys(perDay)) {
        const selectedOnDay = currentSelection().filter((s) => {
          if (s.code === code) return false;
          const d = live.get(s.code);
          const other = d && d.classes ? d.classes.find((x) => offeringKey(x) === s.offeringKey) : null;
          return other && other.day === day;
        }).length;
        if (perDay[day] + selectedOnDay > planPrefs.maxPerDay) possible = false;
      }
      if (!possible) continue;
    }
    pool.push({ code, credits, sems, info, data });
  }
  return pool;
}

// Can these two modules be taken together? Every required session of each
// must get an offering, and no chosen classes may clash.
function modulesCompatible(a, b) {
  return !!clashFreeAssignment([a, b]);
}

// Picks one offering per required session (LEC, PRA, TUT, ...) across the
// modules so that no two chosen classes clash. Returns one array of classes
// per module (aligned with `mods`), or null if impossible. Backtracking is
// needed because pairwise compatibility is not enough: a set of modules can be
// pairwise-compatible yet have no single clash-free assignment (e.g. two
// modules whose only classes both land at Thu 10:00), which would make "Use
// this plan" produce a clashing timetable.
function clashFreeAssignment(mods) {
  const sessions = [];
  mods.forEach((m, i) => {
    for (const session of CSNLCore.classSessionGroups(m.data.classes)) {
      sessions.push({ modIndex: i, options: session.options });
    }
  });
  const chosen = [];
  const perMod = mods.map(() => []);
  function tryAssign(i) {
    if (i === sessions.length) return true;
    for (const option of sessions[i].options) {
      let ok = true;
      for (const cls of option) {
        if (chosen.some((c) => classesClash(c, cls))) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      for (const cls of option) {
        chosen.push(cls);
        perMod[sessions[i].modIndex].push(cls);
      }
      if (tryAssign(i + 1)) return true;
      for (const cls of option) {
        chosen.pop();
        perMod[sessions[i].modIndex].pop();
      }
    }
    return false;
  }
  return tryAssign(0) ? perMod : null;
}

const PLAN_BATCH = 6; // plans suggested per search, and added per "Show more" click
const PLAN_MAX_SHOWN = 240; // stop offering "Show more" after this many unique plans
const PLAN_MAX_COMBOS = 4000; // DFS budget per randomized restart
const PLAN_RESTARTS = 6; // DFS restarts with shuffled pool orders
const PLAN_GREEDY = 900; // randomized greedy constructions (finds large plans)

// A suggested plan must be valid under the CSNL programme rules (same limits
// enforced by the policy warning), so applying it never lands the student in
// a rule violation right away.
function planViolatesPolicy(modules) {
  let l3 = 0;
  let nonComp = 0;
  for (const m of modules) {
    if (moduleLevel(m.code) <= 3) l3 += m.credits;
    if (!String(m.code).startsWith("COMP")) nonComp += m.credits;
  }
  return l3 > POLICY_MAX_LEVEL3 || nonComp > POLICY_MAX_NON_COMP;
}

// Workload ranking: plans with equal credit fit are compared by how they'd
// actually feel - fewer distinct days on campus first (a 4-day week beats a
// 5-day week at the same credits), then a lighter total of back-to-back
// sessions. Computed on the module set (offerings may still change).
function planWorkload(modules) {
  const days = new Set();
  let sessions = 0;
  let hours = 0;
  for (const m of modules) {
    for (const cls of m.data.classes) {
      if (DAY_INDEX[cls.day]) days.add(cls.day);
      sessions++;
      const mins = timeToMinutes(cls.endTime) - timeToMinutes(cls.startTime);
      if (Number.isFinite(mins) && mins > 0) hours += mins / 60;
    }
  }
  return { days: days.size, sessions, hours: Math.round(hours), score: days.size * 1000 + sessions };
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// Suggests combinations of modules whose live timetables can coexist, close
// to a target credit total. Combines an exhaustive DFS (several randomized
// pool orders) with randomized greedy constructions, so it finds small
// near-exact plans AND large full-year plans the DFS alone would never reach
// within its node budget. Every returned plan is verified clash-free via
// clashFreeAssignment (the same check "Use this plan" relies on).
// limit caps how many NEW plans one call returns; skip holds plan keys
// (sorted code lists) that must not be returned again - the "Show more"
// button re-searches with the already-shown keys so every click surfaces
// genuinely different combinations until the search space runs dry.
function findPlans(target, sem, noExam, limit, skip) {
  limit = limit || PLAN_BATCH;
  const known = skip instanceof Set ? skip : new Set();
  const pool = planPool(sem, noExam);
  if (pool.length < 2) return [];

  const tolerance = 5; // accept totals within ±5 credits of the target
  const found = new Map(); // sorted code list -> plan (dedupe across passes)

  // Pairwise compatibility matrix, computed once and shared by every pass.
  const n = pool.length;
  const compatMat = Array.from({ length: n }, () => new Array(n).fill(false));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      compatMat[i][j] = compatMat[j][i] = modulesCompatible(pool[i], pool[j]);
    }
  }

  // clashFreeAssignment is the expensive check, so it runs at most once per
  // unique module set: dedupe first, then memoize the result.
  const cfaMemo = new Map(); // sorted code key -> clash-free or not
  const addPlan = (mods) => {
    if (mods.length < 2) return;
    const total = mods.reduce((s, m) => s + m.credits, 0);
    if (Math.abs(total - target) > tolerance) return;
    if (planViolatesPolicy(mods)) return;
    // A "Both semesters" plan must actually span both: an all-Autumn or
    // all-Spring combo is a single-semester plan and doesn't match the label.
    if (sem === "all") {
      const hasS1 = mods.some((m) => m.sems.includes("1"));
      const hasS2 = mods.some((m) => m.sems.includes("2"));
      if (!hasS1 || !hasS2) return;
    }
    const key = mods.map((m) => m.code).sort().join(",");
    if (found.has(key) || known.has(key)) return;
    if (!cfaMemo.has(key)) cfaMemo.set(key, !!clashFreeAssignment(mods));
    if (!cfaMemo.get(key)) return;
    found.set(key, { key, modules: mods.slice(), total, diff: Math.abs(total - target) });
  };

  // For big targets the exhaustive DFS floods its budget with mid-range
  // combos (each needing the expensive clash check); the randomized greedy
  // pass reliably builds those full-year plans on its own. The DFS stays for
  // small/medium targets where it finds exact matches cheaply.
  const useDfs = target <= 45;

  for (let r = 0; r < PLAN_RESTARTS; r++) {
    if (found.size >= limit) break; // enough plans - stop searching
    // The first pass keeps the credit-descending order (deterministic and
    // well-pruned); later passes shuffle so different regions of the search
    // space get explored and hard-to-reach plans are found.
    const order =
      r === 0 ? [...pool].sort((a, b) => b.credits - a.credits) : shuffle([...pool]);

    // 1) exhaustive DFS over this order, with suffix-sum credit pruning
    if (useDfs) {
      const suffixMax = new Array(order.length + 1).fill(0);
      for (let i = order.length - 1; i >= 0; i--) suffixMax[i] = suffixMax[i + 1] + order[i].credits;
      const combo = [];
      let explored = 0;

      function search(startIdx, total) {
        if (found.size >= limit) return;
        if (explored >= PLAN_MAX_COMBOS) return;
        explored++;
        if (combo.length >= 2 && Math.abs(total - target) <= tolerance) {
          addPlan(combo);
        }
        for (let i = startIdx; i < order.length; i++) {
          const m = order[i];
          if (total + m.credits > target + tolerance) continue; // don't overshoot
          if (total + suffixMax[i] < target - tolerance) break; // can't reach the target
          let ok = true;
          for (const cm of combo) {
            if (!compatMat[pool.indexOf(cm)][pool.indexOf(m)]) {
              ok = false;
              break;
            }
          }
          if (!ok) continue;
          combo.push(m);
          search(i + 1, total + m.credits);
          combo.pop();
        }
      }

      search(0, 0);
    }

    // 2) randomized greedy constructions - keeps adding compatible modules in
    //    a shuffled order, which reliably builds the big full-year plans.
    //    The fill cap is jittered between the target and target+tolerance so
    //    some attempts land exactly on the target (diff 0) rather than always
    //    at the top of the tolerance band.
    for (let a = 0; a < Math.ceil(PLAN_GREEDY / PLAN_RESTARTS); a++) {
      if (found.size >= limit) break;
      const ord = shuffle([...pool]);
      const cap = target + tolerance - Math.floor(Math.random() * (tolerance + 1));
      const g = [];
      let gt = 0;
      for (const m of ord) {
        if (gt + m.credits > cap) continue;
        let ok = true;
        for (const cm of g) {
          if (!compatMat[pool.indexOf(cm)][pool.indexOf(m)]) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        g.push(m);
        gt += m.credits;
      }
      addPlan(g);
    }
  }

  const results = [...found.values()]
    .map((p) => ({ ...p, workload: planWorkload(p.modules) }))
    .sort(
      (a, b) =>
        a.diff - b.diff ||
        a.workload.score - b.workload.score || // fewer days on campus wins ties
        a.modules.length - b.modules.length
    );
  return results.slice(0, limit);
}

// Session state for "Show more plans": remembers the search parameters and
// every plan already rendered, so each "Show more" click re-searches while
// skipping duplicates. Any parameter change resets the session.
let planSession = null;

function planSessionKey(target, sem, noExam) {
  return `${target}|${sem}|${noExam ? 1 : 0}`;
}

function renderPlans(noExam, append) {
  const target = parseInt(els.planTarget.value, 10);
  const semChoice = els.planSemester.value;
  const sem = semChoice === "current" ? getCurrentSemester() || "1" : semChoice;
  const resultsEl = els.planResults;

  if (!target || target < 5) {
    resultsEl.innerHTML = `<p class="muted">Enter a target credit total (e.g. 30) to get suggestions.</p>`;
    planSession = null;
    return;
  }
  if (live.size < curatedCodes().length) {
    resultsEl.innerHTML = `<p class="muted">Timings are still loading. Try again in a moment.</p>`;
    planSession = null;
    return;
  }
  // With no class rows anywhere, a clash-free search has nothing to compare.
  // Say the real reason and point at the No timetable yet chip.
  if (timingStats().live === 0) {
    resultsEl.innerHTML = `<p class="muted">No clash-free plans can be made: no CSNL module has a published timetable right now (see the No timetable yet chip). You can still select modules below to check your credits and CSNL rules.</p>`;
    planSession = null;
    return;
  }

  // New search (or parameters changed since the last one): forget shown plans.
  const sessionKey = planSessionKey(target, sem, noExam);
  if (!append || !planSession || planSession.key !== sessionKey) {
    planSession = { key: sessionKey, shown: new Set() };
  }

  const plans = findPlans(target, sem, noExam, PLAN_BATCH, planSession.shown);
  const semLabel = sem === "1" ? "Semester 1" : sem === "2" ? "Semester 2" : "both semesters";
  const kindLabel = noExam ? "exam-free clash-free" : "clash-free";

  if (!planSession.shown.size && !plans.length) {
    resultsEl.innerHTML = `<p class="muted">No ${kindLabel} ${semLabel} plans found within 5 credits of ${target} credits.${noExam ? " Modules with a final exam were left out." : ""}</p>`;
    planSession = null;
    return;
  }

  // Append mode keeps the already-rendered plans and adds below them.
  if (!append) resultsEl.innerHTML = "";
  const moreBtn = resultsEl.querySelector(".plan-more");
  if (moreBtn) moreBtn.parentElement.remove();

  // Searching for yet another batch after a few hundred unique plans gets
  // slow (most greedy attempts produce already-shown sets), so stop politely
  // instead of making the user wait through a doomed search.
  if (append && planSession.shown.size >= PLAN_MAX_SHOWN) {
    resultsEl.insertAdjacentHTML(
      "beforeend",
      `<p class="muted plan-exhausted">You've seen ${planSession.shown.size} plans - that's plenty. Change the target or semester for different suggestions.</p>`
    );
    return;
  }

  if (!plans.length) {
    resultsEl.insertAdjacentHTML(
      "beforeend",
      `<p class="muted plan-exhausted">That is every ${kindLabel} ${semLabel} plan within 5 credits of ${target} credits that I could find.</p>`
    );
    return;
  }

  if (!planSession.shown.size) {
    resultsEl.insertAdjacentHTML(
      "beforeend",
      `<p class="plan-results-head">${kindLabel[0].toUpperCase() + kindLabel.slice(1)} ${semLabel} plans near ${target} credits: <span class="plan-kind-note">fewest days on campus first</span>${noExam ? " <span class=\"plan-kind-note\">no final exam</span>" : ""}</p>`
    );
  }
  for (const plan of plans) {
    planSession.shown.add(plan.key);
    const item = document.createElement("div");
    item.className = "plan-item";
    const rows = plan.modules
      .map((m) => `<div class="plan-mod"><span class="plan-credits">${m.credits} cr</span> ${esc(m.info.title || m.code)} <span class="mono">${esc(m.code)}</span></div>`)
      .join("");
    const badge =
      plan.diff === 0
        ? `<span class="plan-badge exact">exact</span>`
        : `<span class="plan-badge">±${plan.diff}</span>`;
    const wl = plan.workload || planWorkload(plan.modules);
    const wlBadge = `<span class="plan-badge wl" title="Fewer days on campus at the same credits ranks higher">${wl.days} day${wl.days === 1 ? "" : "s"}/wk · ~${wl.hours} contact hrs</span>`;
    const planCodes = JSON.stringify(plan.modules.map((m) => m.code));
    item.innerHTML = `
      <div class="plan-item-head">
        <strong class="plan-total" data-countup>${plan.total} credits</strong>
        ${badge}
        ${wlBadge}
        <button class="btn btn-ghost plan-locate" data-plan="${esc(planCodes)}" title="Scroll to these modules in the list">Show in list</button>
        <button class="btn btn-ghost plan-use" data-plan="${esc(planCodes)}">Use this plan</button>
      </div>
      <div class="plan-mods">${rows}</div>
    `;
    resultsEl.appendChild(item);
  }
  resultsEl.insertAdjacentHTML(
    "beforeend",
    `<div class="row plan-more-row"><button class="btn btn-ghost grow plan-more">Show more plans</button></div>`
  );
}

function applyPlan(codes) {
  // Replace the current timetable's selection with a genuinely clash-free
  // offering pick for each module in the plan. Undoable via the toast.
  const mods = [];
  for (const code of codes) {
    const data = live.get(code);
    if (data && data.classes) mods.push({ code, data });
  }
  const picked = clashFreeAssignment(mods);
  const sel = picked ? selectionEntriesFromPick(mods, picked) : [];
  const snapshot = snapshotSelection();
  selection[activeTimetable] = sel;
  saveState();
  withViewTransition(() => {
    refreshUI();
    syncUrl();
  });
  showToast(`Plan applied - ${sel.length} class${sel.length === 1 ? "" : "es"}.`, () => restoreSelection(snapshot, "Previous selection"));
  els.planResults.scrollIntoView({ behavior: scrollBehavior(), block: "nearest" });
}

els.planBtn.addEventListener("click", () => withViewTransition(() => renderPlans(false)));
els.planNoExamBtn.addEventListener("click", async () => {
  if (!examMapLoaded) {
    els.planResults.innerHTML = `<p class="muted">Checking UCD module pages for final exams…</p>`;
    await loadAssessments();
  }
  withViewTransition(() => renderPlans(true));
});

// Preference filters re-run the current plan search with the new constraints
function readPlanPrefs() {
  const field = els.prefMaxPerDay;
  // The kit keeps every character typed, so a word can reach this field where a
  // native number input refused it. Put back the last whole number instead of
  // quietly reading 0, which here means "no limit".
  if (field && field.value.trim() && !/^-?\d+(\.\d+)?$/.test(field.value.trim())) {
    field.value = String(planPrefs.maxPerDay);
    if (field.__numberInput) field.__numberInput.refresh();
  }
  planPrefs = {
    noEarly: !!(els.prefNoEarly && els.prefNoEarly.checked),
    noFriday: !!(els.prefNoFriday && els.prefNoFriday.checked),
    maxPerDay: field ? parseInt(field.value, 10) || 0 : 0,
  };
}
for (const el of [els.prefNoEarly, els.prefNoFriday, els.prefMaxPerDay]) {
  if (!el) continue;
  el.addEventListener("change", () => {
    readPlanPrefs();
    if (planSession) {
      // re-run the active search with the new preferences
      const [, , noExamStr] = planSession.key.split("|");
      planSession = null;
      withViewTransition(() => renderPlans(noExamStr === "1"));
    }
  });
}
// max/day is a four-value preference, not a number to type: the stepper keeps
// it one gesture and leaves the hidden input as the value the planner reads.
function attachStepper() {
  if (window.Stepper && els.prefMaxPerDay) {
    Stepper.attach(els.prefMaxPerDay, {
      min: 0,
      max: 4,
      label: "Max modules per day",
      unit: "module",
      size: "sm"
    });
  }
}
attachStepper();
readPlanPrefs();
els.planResults.addEventListener("click", (e) => {
  const more = e.target.closest(".plan-more");
  if (more) {
    // Defer the search a tick so the "Searching…" state paints before the
    // synchronous solver blocks the tab.
    more.disabled = true;
    more.textContent = "Searching…";
    setTimeout(() => {
      const noExam = planSession ? planSession.key.endsWith("|1") : false;
      withViewTransition(() => renderPlans(noExam, true));
    }, 30);
    return;
  }
});
els.planTarget.addEventListener("keydown", (e) => {
  if (e.key === "Enter") withViewTransition(() => renderPlans());
});

// Quick targets for the clash-free plan builder: 30 (one full-time semester)
// and 60 (both semesters). The dial and the typed field stay the same control;
// a preset just writes the value and dispatches the input event they listen to.
function syncPlanPresets() {
  const current = els.planTarget ? parseInt(els.planTarget.value, 10) : NaN;
  for (const btn of document.querySelectorAll(".plan-preset")) {
    btn.setAttribute("aria-pressed", String(Number(btn.dataset.target) === current));
  }
}
for (const btn of document.querySelectorAll(".plan-preset")) {
  btn.addEventListener("click", () => {
    if (!els.planTarget) return;
    els.planTarget.value = btn.dataset.target;
    els.planTarget.dispatchEvent(new Event("input", { bubbles: true }));
    els.planTarget.dispatchEvent(new Event("change", { bubbles: true }));
    syncPlanPresets();
  });
}
els.planTarget.addEventListener("input", syncPlanPresets);
syncPlanPresets();
els.planResults.addEventListener("click", (e) => {
  const locate = e.target.closest(".plan-locate");
  if (locate) {
    try {
      const noExam = planSession ? planSession.key.endsWith("|1") : false;
      locatePlanModules(JSON.parse(locate.dataset.plan), noExam);
    } catch (err) {
      /* ignore malformed plans */
    }
    return;
  }
  const btn = e.target.closest(".plan-use");
  if (!btn) return;
  try {
    applyPlan(JSON.parse(btn.dataset.plan));
  } catch (err) {
    /* ignore malformed plans */
  }
});

// ---------------------------------------------------------------------------
// events
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Find my best plan
// ---------------------------------------------------------------------------
// Reads the student's situation from this page instead of asking for it again:
// CSNL is the only programme the picker covers, the semester is the one chosen
// in the Clash-Free Plans panel, the modules ticked in the current timetable are
// the ones still needed, and the modules already passed are kept in
// localStorage so they are entered once and read on every later visit.

const LS_PASSED = "csnlPicker:passed:v1";
const BEST_PLAN_TAUGHT = CSNLCore.LIMITS.taught; // taught credits in a CSNL year (plus 30 thesis)

function loadPassedModules() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_PASSED) || "[]");
    return Array.isArray(raw) ? raw.filter((c) => typeof c === "string") : [];
  } catch (e) {
    return [];
  }
}

let passedModules = loadPassedModules();

function savePassedModules() {
  try {
    localStorage.setItem(LS_PASSED, JSON.stringify(passedModules));
  } catch (e) {
    /* private mode - passing modules is still used for this visit */
  }
}

// The plan semester is the one the student already chose for the other builder,
// so it is read here rather than asked a second time.
function bestPlanSemester() {
  const choice = els.planSemester ? els.planSemester.value : "current";
  return choice === "current" ? getCurrentSemester() || "1" : choice;
}

function bestPlanPassedCredits() {
  let total = 0;
  for (const code of passedModules) {
    const info = moduleInfo(code);
    if (info && info.credits) total += info.credits;
  }
  return total;
}

// The catalogue + live timings, in the shape the solver takes.
function bestPlanModules() {
  return curatedCodes().map((code) => {
    const info = moduleInfo(code) || {};
    const data = live.get(code) || {};
    return {
      code,
      title: info.title || data.title || code,
      credits: info.credits || 0,
      level: moduleLevel(code),
      core: info.kind === "core",
      sems: String(info.semester || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      classes: data.found && Array.isArray(data.classes) ? data.classes : [],
      // No capacity feed exists, so "full" is honoured only when the data
      // carries that flag; a module with no timetable is reported as such.
      full: data.full === true,
      running: data.running !== false,
    };
  });
}

// Accessible combobox for module fields (passed modules and add-by-code).
// Lists matching CSNL modules as the student types. Keyboard: ArrowDown/Up
// move, Enter picks the highlighted option (or submits free text when none is
// highlighted), Escape closes. No HTML from untrusted text reaches innerHTML.
function attachModuleCombobox(input, list, opts) {
  if (!input || !list) return { close() {} };
  let matches = [];
  let active = -1;
  const close = () => {
    matches = [];
    active = -1;
    list.hidden = true;
    list.innerHTML = "";
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  };
  const paint = () => {
    if (!matches.length) {
      list.innerHTML = '<li class="ui-combobox-empty" role="option" aria-disabled="true" aria-selected="false">No CSNL module matches. You can still type a valid code.</li>';
      list.hidden = false;
      input.setAttribute("aria-expanded", "true");
      input.removeAttribute("aria-activedescendant");
      return;
    }
    list.innerHTML = matches
      .map(
        (item, i) =>
          `<li class="ui-combobox-option" id="${esc(list.id)}-opt-${i}" role="option" aria-selected="${i === active ? "true" : "false"}" data-code="${esc(item.code)}">` +
          `<span class="cb-title">${esc(item.title)}</span><span class="cb-code">${esc(item.code)}${item.credits ? " · " + item.credits + " cr" : ""}</span></li>`
      )
      .join("");
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    if (active >= 0) input.setAttribute("aria-activedescendant", `${list.id}-opt-${active}`);
    else input.removeAttribute("aria-activedescendant");
  };
  const open = (term) => {
    const q = String(term || "").trim().toLowerCase();
    if (!q) {
      close();
      return;
    }
    const all = curatedCodes().map((code) => {
      const info = moduleInfo(code) || {};
      return { code, title: info.title || code, credits: info.credits || 0 };
    });
    matches = all
      .filter((item) => item.code.toLowerCase().includes(q) || item.title.toLowerCase().includes(q))
      .sort((a, b) => {
        const ap = a.code.toLowerCase().startsWith(q) ? 0 : 1;
        const bp = b.code.toLowerCase().startsWith(q) ? 0 : 1;
        return ap - bp || a.code.localeCompare(b.code);
      })
      .slice(0, 8);
    active = matches.length ? 0 : -1;
    paint();
  };
  list.addEventListener("mousedown", (e) => {
    const li = e.target.closest(".ui-combobox-option");
    if (!li) return;
    e.preventDefault();
    const code = li.dataset.code;
    close();
    if (typeof opts.onPick === "function") opts.onPick(code);
  });
  input.addEventListener("input", () => open(input.value));
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (list.hidden) {
        if (input.value.trim()) open(input.value);
        return;
      }
      if (matches.length) {
        active = (active + 1) % matches.length;
        paint();
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (list.hidden) return;
      if (matches.length) {
        active = (active - 1 + matches.length) % matches.length;
        paint();
      }
    } else if (e.key === "Enter") {
      if (!list.hidden && active >= 0 && matches[active]) {
        e.preventDefault();
        e.stopPropagation();
        const code = matches[active].code;
        close();
        if (typeof opts.onPick === "function") opts.onPick(code);
      } else if (typeof opts.onSubmit === "function") {
        e.preventDefault();
        e.stopPropagation();
        close();
        opts.onSubmit(input.value);
      }
    } else if (e.key === "Escape" && !list.hidden) {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });
  input.addEventListener("blur", () => {
    window.setTimeout(() => {
      if (document.activeElement !== input && !list.contains(document.activeElement)) close();
    }, 120);
  });
  return { close };
}

function setPassedNote(message, isError) {
  const el = els.bestPlanPassedNote;
  if (!el) return;
  el.textContent = message || "";
  el.classList.toggle("hidden", !message);
  el.classList.toggle("error", !!isError);
}

// Add a module code to "already passed". A code from the current catalogue is
// checked against it. A valid code that is not in the catalogue is still kept
// as free text, and the page says plainly that its credits are unknown.
function addPassedModule(rawCode) {
  const raw = String(rawCode == null ? "" : rawCode).trim();
  const code = raw.toUpperCase();
  if (!raw) {
    setPassedNote("Enter a module code or pick a module from the list.", true);
    if (els.bestPlanPassedInput) els.bestPlanPassedInput.focus();
    return;
  }
  if (!CSNLCore.isModuleCode(code)) {
    setPassedNote(`“${raw}” is not a module code. Enter a code like COMP30940, or pick a module from the list.`, true);
    if (els.bestPlanPassedInput) els.bestPlanPassedInput.focus();
    return;
  }
  if (passedModules.includes(code)) {
    setPassedNote(`${code} is already in your passed modules.`, true);
    if (els.bestPlanPassedInput) els.bestPlanPassedInput.focus();
    return;
  }
  passedModules.push(code);
  savePassedModules();
  syncUrl();
  if (els.bestPlanPassedInput) els.bestPlanPassedInput.value = "";
  const known = curatedCodes().includes(code);
  setPassedNote(
    known ? "" : `${code} is not in the current catalogue. It is saved as passed, but its credits are unknown.`,
    false
  );
  refreshUI();
}

function renderPassedChips() {
  const el = els.bestPlanPassedList;
  if (!el) return;
  if (!passedModules.length) {
    el.innerHTML = '<p class="muted">Nothing recorded.</p>';
    return;
  }
  const curated = new Set(curatedCodes());
  const unknown = [];
  const chips = passedModules
    .slice()
    .sort()
    .map((code) => {
      const known = curated.has(code);
      if (!known) unknown.push(code);
      return (
        `<span class="bp-chip">${esc(code)}${known ? "" : ' <em class="bp-chip-tag">not in current catalogue</em>'} ` +
        `<button type="button" class="bp-chip-x" data-code="${esc(code)}" aria-label="Remove ${esc(code)} from passed modules" title="Remove ${esc(code)} from passed modules">&times;</button></span>`
      );
    })
    .join("");
  el.innerHTML =
    chips +
    (unknown.length
      ? `<p class="passed-note">Not in the current catalogue: ${esc(unknown.join(", "))}. Saved as passed, but credits are unknown.</p>`
      : "");
}

// What the button will use, written where the student can see it.
function renderBestPlanSituation() {
  const el = els.bestPlanSituation;
  if (!el) return;
  if (!catalogue.length) {
    el.textContent = "Reading the module list from UCD...";
    return;
  }
  const semester = bestPlanSemester();
  const ticked = new Set(currentSelection().map((s) => s.code));
  const passedCredits = bestPlanPassedCredits();
  const target = Math.max(0, BEST_PLAN_TAUGHT - passedCredits);
  const parts = [
    `CSNL`,
    semester === "all" ? "both semesters" : `Semester ${semester}`,
    `${ticked.size} module${ticked.size === 1 ? "" : "s"} ticked`,
    `${passedCredits} credit${passedCredits === 1 ? "" : "s"} passed`,
    `${target} taught credits to fill`,
  ];
  el.textContent = parts.join(" · ") + ".";
  renderPassedChips();
}

function fmtHours(mins) {
  const h = mins / 60;
  return (Number.isInteger(h) ? h : h.toFixed(1)) + " class hour" + (h === 1 ? "" : "s");
}

// One plain sentence fragment per strength, so the page can read as short
// sentences instead of a jargon list.
function bestPlanWins(report) {
  const wins = [];
  // Only a complete plan meets every CSNL credit rule. An incomplete plan
  // shows "No full plan exists" right below, so it must not claim the rules.
  if (report.complete) wins.push("meets every CSNL credit rule");
  const ticked = report.needed.length;
  if (ticked) {
    const fitted = report.plan.modules.filter((m) => report.needed.includes(m.code)).length;
    const noun = ticked === 1 ? "module" : "modules";
    wins.push(fitted === ticked ? `fits ${ticked === 1 ? "the" : "all"} ${ticked} ${noun} you ticked` : `fits ${fitted} of the ${ticked} ${noun} you ticked`);
  }
  wins.push(
    report.plan.clashes === 0
      ? "has no timetable clashes"
      : `has ${report.plan.clashes} timetable clash${report.plan.clashes === 1 ? "" : "es"} (the fewest I could find)`
  );
  wins.push(`has ${fmtHours(report.plan.minutes)} a week${report.plan.clashes === 0 ? " (the fewest I could find)" : ""}`);
  wins.push("uses only modules that are running and not full");
  return wins;
}

// The semester each module runs in, for the plan rows. "Semester not listed"
// is used when the catalogue has no semester for the module.
function planSemesterText(sems) {
  return CSNLCore.semesterLabel(sems);
}

function bestPlanCard(plan, label, report) {
  const rows = plan.modules
    .map(
      (m) => `<li class="bp-mod">
        <span class="bp-credits">${m.credits} cr</span>
        <span class="bp-sem">${esc(planSemesterText(m.sems))}</span>
        <span class="bp-title">${esc(m.title || m.code)}</span>
        <span class="bp-code mono">${esc(m.code)}</span>
        <span class="bp-why">${esc(m.reason || "In the plan.")}</span>
      </li>`
    )
    .join("");
  // Prerequisite check for this plan: a prerequisite counts as met when it is
  // ticked, already passed, or in the plan itself. Uses only catalogue text.
  const metSet = new Set([
    ...currentSelection().map((s) => s.code),
    ...passedModules,
    ...plan.modules.map((m) => m.code),
  ]);
  const preLines = [];
  for (const m of plan.modules) {
    const pre = CSNLCore.prereqInfo(moduleInfo(m.code) || {});
    if (!pre.needs) continue;
    const missing = pre.codes.filter((x) => !metSet.has(x));
    if (missing.length) {
      preLines.push(`${m.code} needs ${missing.map(prereqCodeLabel).join(", ")}${pre.conditional ? " (or a related module)" : ""}.`);
    } else if (!pre.codes.length) {
      preLines.push(`${m.code} lists “${pre.detail || "a prerequisite"}”. The CSNL list gives no module code.`);
    } else if (pre.detail) {
      preLines.push(`${m.code} also lists “${pre.detail}” as a prerequisite. Check this on the UCD module page.`);
    }
  }
  const preHtml = preLines.length
    ? `<div class="bp-prereq"><strong>Prerequisite check:</strong> ${esc(preLines.join(" "))} UCD makes the final call.</div>`
    : "";
  return `<div class="bp-card"${label ? ` aria-label="${esc(label)}"` : ""}>
    ${label ? `<p class="bp-plan-label">${esc(label)}</p>` : ""}
    <ul class="bp-mods">${rows || '<li class="bp-mod"><span class="bp-why">No module fits.</span></li>'}</ul>
    ${preHtml}
    <p class="bp-totals"><span data-countup>${plan.credits} credits</span> · <span data-countup>${fmtHours(plan.minutes)}</span> a week · <span data-countup>${plan.days} day${plan.days === 1 ? "" : "s"}</span> on campus</p>
    ${
      plan.modules.length
        ? `<div class="row bp-card-actions">
      <button class="btn btn-secondary bp-use" type="button" data-plan="${esc(JSON.stringify(plan.modules.map((m) => m.code)))}">Use this plan</button>
    </div>`
        : ""
    }
  </div>`;
}

// A plan can hold two modules whose finals are at the same time. Say so in the
// panel's own words and name the pair, next to the clash count it already
// shows, so a final clash reads like any other clash and nothing new has to be
// learned. Accepts the normalised best-plan modules and the app's own ones.
function finalClashNote(modules) {
  const classesOf = (m) => (m && m.data && m.data.classes) || (m && m.classes) || [];
  const lines = [];
  for (let i = 0; i < modules.length; i++) {
    for (let j = i + 1; j < modules.length; j++) {
      const a = modules[i];
      const b = modules[j];
      for (const ca of classesOf(a)) {
        if (!isExamSitting(ca)) continue;
        for (const cb of classesOf(b)) {
          if (!isExamSitting(cb) || !classesClash(ca, cb)) continue;
          lines.push(`Timetable clash: ${a.code} and ${b.code} both sit a final at ${ca.day} ${ca.startTime}.`);
        }
      }
    }
  }
  return [...new Set(lines)].join(" ");
}

function renderBestPlan(report, ctx) {
  const el = els.bestPlanResults;
  if (!el) return;
  const p = report.plan;
  // A plan with no modules is not a plan: show one clear sentence instead of
  // a 0-credit card with a Use button and a list of "wins".
  if (!p.modules.length) {
    const why = timingStats().live === 0
      ? "UCD has returned no weekly class times for any CSNL module right now."
      : (report.blockingRule || "No available module can join a plan right now.");
    el.innerHTML = `<p class="bp-block">No plan can be built: ${esc(why.replace(/\.$/, ""))}.</p>`;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ behavior: scrollBehavior(), block: "nearest" });
    return;
  }
  const tie = report.tie && report.alternate;
  const notFit = report.missing.map((m) => `${m.code} ${m.reason}.`);
  if (p.credits < report.target) {
    notFit.push(
      `You need ${report.target} credits. The closest plan has ${p.credits}, so ${report.target - p.credits} are missing.`
    );
  }
  const stat = `${p.clashes === 0 ? "no clashes" : `${p.clashes} clash${p.clashes === 1 ? "" : "es"}`}, ${fmtHours(p.minutes)} a week`;
  const headline = report.complete
    ? `Best plan: ${p.credits} credits, ${stat}.`
    : p.credits < report.target
      ? `Closest plan: ${p.credits} of ${report.target} credits, ${stat}.`
      : `Best plan I can build: ${p.credits} credits, ${stat}.`;

  const block = report.complete
    ? `<p class="bp-ok">This plan is complete. It meets every CSNL rule and fits every module you ticked.</p>`
    : `<p class="bp-block"><strong>No full plan exists.</strong> ${esc(report.blockingRule || "The rules cannot all be met with these modules.")}</p>`;
  // Which modules put the finals at the same time, for whichever plan is shown.
  const clashNote =
    finalClashNote(p.modules) || (tie ? finalClashNote(report.alternate.modules) : "");

  el.innerHTML = `
    <p class="bp-headline">${esc(headline)}</p>
    <p class="bp-wins">This plan ${esc(bestPlanWins(report).join(". It "))}.</p>
    ${clashNote ? `<p class="bp-wins">${esc(clashNote)}</p>` : ""}
    ${tie ? '<p class="bp-tie">Two plans are equally good. They have the same clashes and the same class hours. Pick one:</p>' : ""}
    ${bestPlanCard(p, tie ? "Plan A" : "", report)}
    ${tie ? bestPlanCard(report.alternate, "Plan B", report) : ""}
    ${block}
    <p class="bp-notfit">${notFit.length ? "Could not fit: " + esc(notFit.join(" ")) : "Nothing was left out. Every module you ticked fitted."}</p>
    <p class="bp-src muted">Using: ${esc(ctx.semester === "all" ? "both semesters" : `Semester ${ctx.semester}`)} · ${ctx.ticked} module${ctx.ticked === 1 ? "" : "s"} ticked · ${ctx.passedCredits} credit${ctx.passedCredits === 1 ? "" : "s"} passed. The semester is set in Clash-free plans. Change any of these and press the button again.</p>
  `;
  el.focus({ preventScroll: true });
  el.scrollIntoView({ behavior: scrollBehavior(), block: "nearest" });
}

function runBestPlan() {
  const el = els.bestPlanResults;
  if (!el) return;
  if (!window.CSNLBestPlan) {
    el.innerHTML = '<p class="muted">The planner did not load. Reload the page and try again.</p>';
    return;
  }
  if (live.size < curatedCodes().length) {
    el.innerHTML = '<p class="muted">Timings are still loading. Try again in a moment.</p>';
    return;
  }
  // With no class rows, the planner has nothing clash-free to choose from.
  // Stop with one clear sentence instead of a 0-credit plan.
  if (timingStats().live === 0) {
    el.innerHTML = '<p class="bp-block">No plan can be made: UCD has returned no weekly class times for any CSNL module right now.</p>';
    el.focus({ preventScroll: true });
    el.scrollIntoView({ behavior: scrollBehavior(), block: "nearest" });
    return;
  }
  const semester = bestPlanSemester();
  const ticked = [...new Set(currentSelection().map((s) => s.code))];
  const passedCredits = bestPlanPassedCredits();
  const target = Math.max(0, BEST_PLAN_TAUGHT - passedCredits);
  // A module already passed is not still needed. Ticking one anyway used to
  // plan it a second time, so its credits counted once in "passed" and again
  // in the target; it is left out here and counted once.
  const passedSet = new Set(passedModules);
  const needed = ticked.filter((code) => !passedSet.has(code));
  const report = window.CSNLBestPlan.findBestPlan({
    programme: "CSNL",
    semester,
    targetCredits: target,
    needed,
    passed: passedModules,
    passedModules: passedModules.map((code) => ({
      code,
      credits: (moduleInfo(code) || {}).credits || 0,
      level: moduleLevel(code),
    })),
    modules: bestPlanModules(),
  });
  renderBestPlan(report, { semester, ticked: needed.length, passedCredits });
}

function applyBestPlan(codes) {
  const mods = [];
  for (const code of codes) {
    const data = live.get(code);
    if (data && data.classes) mods.push({ code, data });
  }
  const picked = clashFreeAssignment(mods);
  const sel = picked ? selectionEntriesFromPick(mods, picked) : [];
  const snapshot = snapshotSelection();
  selection[activeTimetable] = sel;
  saveState();
  withViewTransition(() => {
    refreshUI();
    syncUrl();
  });
  showToast(`Plan applied - ${sel.length} class${sel.length === 1 ? "" : "es"}.`, () => restoreSelection(snapshot, "Previous selection"));
}

if (els.bestPlanBtn) els.bestPlanBtn.addEventListener("click", () => withViewTransition(runBestPlan));
if (els.bestPlanPassedAdd) {
  els.bestPlanPassedAdd.addEventListener("click", () => addPassedModule(els.bestPlanPassedInput ? els.bestPlanPassedInput.value : ""));
}
if (els.bestPlanPassedInput) {
  attachModuleCombobox(els.bestPlanPassedInput, els.bestPlanPassedSuggest, {
    onPick: (code) => addPassedModule(code),
    onSubmit: (value) => addPassedModule(value),
  });
  els.bestPlanPassedInput.addEventListener("input", () => {
    if (els.bestPlanPassedNote && els.bestPlanPassedNote.classList.contains("error")) setPassedNote("", false);
  });
}
if (els.bestPlanPassedList) {
  els.bestPlanPassedList.addEventListener("click", (e) => {
    const btn = e.target.closest(".bp-chip-x");
    if (!btn) return;
    passedModules = passedModules.filter((c) => c !== btn.dataset.code);
    savePassedModules();
    syncUrl();
    setPassedNote("", false);
    refreshUI();
  });
}
if (els.bestPlanResults) {
  els.bestPlanResults.addEventListener("click", (e) => {
    const btn = e.target.closest(".bp-use");
    if (!btn) return;
    try {
      applyBestPlan(JSON.parse(btn.dataset.plan));
    } catch (err) {
      /* ignore malformed plans */
    }
  });
}
if (els.planSemester) els.planSemester.addEventListener("change", renderBestPlanSituation);

// Semester selector on the weekly timetable: show Autumn, Spring, or all
// classes. Clash detection runs over the visible events only, so classes in
// the other semester can't be misread as colliding.
els.semSelector.addEventListener("click", (e) => {
  const chip = e.target.closest("[data-sem]");
  if (!chip) return;
  viewTerm = chip.dataset.sem;
  try {
    localStorage.setItem(LS_VIEW_TERM, viewTerm);
  } catch (err) {
    /* ignore */
  }
  withViewTransition(() => {
    syncUrl();
    refreshUI();
  });
});

// Timing-summary chips double as list filters: click to show only modules
// with a timetable / without one / that failed; click again to clear.
els.timingSummary.addEventListener("click", (e) => {
  const chip = e.target.closest("[data-ts]");
  if (!chip) return;
  const f = chip.dataset.ts;
  timingFilter = timingFilter === f ? "all" : f;
  withViewTransition(() => {
    render();
    renderTimingSummary();
    syncUrl();
  });
});

// The filter row: one group is single-choice (a second click clears it), and
// non-COMP is a plain on/off. The state goes into the URL through pageUrl.
if (els.listFilters) {
  els.listFilters.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-f]");
    if (!chip) return;
    const f = chip.dataset.f;
    const v = chip.dataset.v;
    if (f === "sem") listFilters.sem = v;
    else if (f === "kind") listFilters.kind = listFilters.kind === v ? "all" : v;
    else if (f === "cr") listFilters.credits = listFilters.credits === v ? "all" : v;
    else if (f === "lvl") listFilters.level = listFilters.level === v ? "all" : v;
    else if (f === "nc") listFilters.nonComp = !listFilters.nonComp;
    withViewTransition(() => {
      render();
      syncUrl();
    });
  });
}
if (els.filterClear) {
  els.filterClear.addEventListener("click", () => {
    listFilters = CSNLCore.defaultListFilters();
    withViewTransition(() => {
      render();
      syncUrl();
    });
  });
}

els.search.addEventListener("input", () => {
  withViewTransition(() => {
    render();
    syncUrl();
  });
});

// Studio topbar search pill jumps to the real module search and focuses it.
if (els.topSearchBtn) {
  els.topSearchBtn.addEventListener("click", () => {
    const modules = document.getElementById("modules");
    if (modules) modules.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    if (els.search) els.search.focus({ preventScroll: true });
  });
}

// Studio Week / Day / List control for the real timetable events.
if (els.ttViewSelector) {
  els.ttViewSelector.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-tt-view]");
    if (!btn) return;
    ttView = btn.dataset.ttView;
    applyTimetableView();
  });
}
if (els.ttDaySelect) {
  els.ttDaySelect.addEventListener("change", () => {
    ttDay = els.ttDaySelect.value;
    applyTimetableView();
  });
}

// The sticky phone button runs the same real best-plan action and reveals it.
if (els.mobileBestPlan) {
  els.mobileBestPlan.addEventListener("click", () => {
    const plan = document.getElementById("best-plan");
    if (plan) plan.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    if (els.bestPlanBtn) els.bestPlanBtn.click();
  });
}

els.courseList.addEventListener("change", (e) => {
  if (e.target.type === "checkbox" && e.target.dataset.code) {
    if (e.target.classList.contains("cmp-toggle")) {
      toggleComparePick(e.target.dataset.code, e.target.checked);
      return;
    }
    toggleOffering(e.target.code || e.target.dataset.code, e.target.dataset.key || "", e.target.checked);
  }
});

// Compact cross-reference for a module already shown as a full card in another
// stream. The stream keeps its module entry; the full card stays one click away.
function renderAlsoCard(c, firstStream) {
  const el = document.createElement("div");
  el.className = "also-card";
  el.dataset.code = c.code;
  const kind = c.kind === "core" ? "Core" : c.kind === "optional" ? "Optional" : "";
  const meta = [kind, c.credits ? `${c.credits} cr` : ""].filter(Boolean).join(" · ");
  el.innerHTML = `
    <div class="also-main">
      <a class="module-link also-title" href="${UCD_MODULE_BASE}${esc(c.code)}" target="_blank" rel="noopener" title="View ${esc(c.code)} on ucd.ie">${esc(c.title || moduleTitle(c.code))}</a>
      <div class="also-meta">
        <span class="card-code">${esc(c.code)}</span>
        ${meta ? `<span class="also-kind">${esc(meta)}</span>` : ""}
        <span>Also listed in ${esc(firstStream)}. <a href="#card-${esc(c.code)}" class="also-jump" data-code="${esc(c.code)}">Full card</a></span>
      </div>
    </div>
  `;
  return el;
}

// Stream accordion: opens and closes a stream panel by its measured height so
// the rows slide instead of jumping. Reduced motion, an old browser without
// Element.animate or the first render gets the plain hidden toggle.
function setThemeBody(body, open, animate) {
  if (!body) return;
  const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (body._accAnim) {
    body._accAnim.cancel();
    body._accAnim = null;
  }
  if (!animate || reduce || typeof body.animate !== "function") {
    body.style.overflow = "";
    body.classList.toggle("hidden", !open);
    return;
  }
  if (open) {
    body.classList.remove("hidden");
    const h = body.scrollHeight;
    // A very tall stream (the 28-module one) opens at once: sliding thousands
    // of pixels for a quarter second is not worth the layout work on a phone.
    if (!h || h > 5000) {
      body.style.overflow = "";
      return;
    }
    body.style.overflow = "hidden";
    const anim = body.animate(
      [
        { height: "0px", opacity: 0 },
        { height: `${h}px`, opacity: 1 },
      ],
      { duration: 240, easing: "cubic-bezier(0.23, 1, 0.32, 1)" }
    );
    body._accAnim = anim;
    anim.onfinish = () => {
      if (body._accAnim !== anim) return;
      body._accAnim = null;
      body.style.overflow = "";
    };
    anim.oncancel = () => {
      if (body._accAnim === anim) body._accAnim = null;
    };
    return;
  }
  const h = body.scrollHeight;
  if (h > 5000) {
    body.style.overflow = "";
    body.classList.add("hidden");
    return;
  }
  body.style.overflow = "hidden";
  const anim = body.animate(
    [
      { height: `${h}px`, opacity: 1 },
      { height: "0px", opacity: 0 },
    ],
    { duration: 200, easing: "cubic-bezier(0.77, 0, 0.175, 1)" }
  );
  body._accAnim = anim;
  anim.onfinish = () => {
    if (body._accAnim !== anim) return;
    body._accAnim = null;
    body.style.overflow = "";
    body.classList.add("hidden");
  };
  anim.oncancel = () => {
    if (body._accAnim === anim) body._accAnim = null;
  };
}

els.courseList.addEventListener("click", (e) => {
  const jump = e.target.closest(".also-jump");
  if (jump) {
    e.preventDefault();
    const code = jump.dataset.code;
    const card = document.querySelector(`.course-card[data-code="${CSS.escape(code)}"]`);
    if (!card) return;
    const toggle = card.closest(".theme") && card.closest(".theme").querySelector(".theme-toggle");
    if (toggle && toggle.classList.contains("collapsed")) toggle.click();
    card.classList.add("flash");
    setTimeout(() => card.classList.remove("flash"), 1500);
    card.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
    return;
  }
  const toggle = e.target.closest(".theme-toggle");
  if (toggle) {
    const body = toggle.nextElementSibling;
    const collapsed = toggle.classList.contains("collapsed");
    for (const t of document.querySelectorAll(".theme-toggle")) {
      if (t !== toggle && !t.classList.contains("collapsed")) {
        t.classList.add("collapsed");
        t.setAttribute("aria-expanded", "false");
        setThemeBody(t.nextElementSibling, false, true);
      }
    }
    toggle.classList.toggle("collapsed", !collapsed);
    toggle.setAttribute("aria-expanded", String(collapsed));
    setThemeBody(body, collapsed, true);
  }
});

els.summaryList.addEventListener("click", (e) => {
  const btn = e.target.closest(".s-x");
  if (!btn) return;
  const code = btn.dataset.code;
  selection[activeTimetable] = currentSelection().filter((s) => s.code !== code);
  saveState();
  withViewTransition(() => {
    refreshUI();
    syncUrl();
  });
});

els.addTimetableBtn.addEventListener("click", () => {
  const name = els.newTimetableName.value.trim();
  if (name && !(name in selection)) {
    selection[name] = [];
    activeTimetable = name;
    els.newTimetableName.value = "";
    saveState();
    withViewTransition(() => {
      refreshUI();
      syncUrl();
    });
  }
});

els.timetableSwitcher.addEventListener("change", (e) => {
  activeTimetable = e.target.value;
  saveState();
  withViewTransition(() => {
    refreshUI();
    syncUrl();
  });
});

// The timetable is deleted at once, and the button that deleted it becomes the
// undo window. Six seconds is long enough to catch a wrong click and short
// enough that the sidebar is not permanently in a half-deleted state. This
// replaces the old slide-to-confirm: the action is no longer delayed, and the
// restore is the same snapshot the clear-selection path already used.
const deleteTimetableBtn = els.deleteTimetableBtn;
let timeUndoMounted = false;
function mountTimeUndo() {
  if (timeUndoMounted || !window.TimeUndo) return;
  timeUndoMounted = true;
  TimeUndo.mount(deleteTimetableBtn, {
    seconds: 6,
    onStart: () => {
      if (Object.keys(selection).length <= 1) {
        showToast("Keep at least one timetable.", null, 3000);
        return false;
      }
      const snapshot = { key: activeTimetable, picks: snapshotSelection() };
      delete selection[activeTimetable];
      activeTimetable = Object.keys(selection)[0];
      saveState();
      refreshUI();
      syncUrl();
      deleteTimetableBtn.__tuSnapshot = snapshot;
      return true;
    },
    onCancel: () => {
      const snapshot = deleteTimetableBtn.__tuSnapshot;
      if (!snapshot) return;
      selection[snapshot.key] = snapshot.picks;
      activeTimetable = snapshot.key;
      saveState();
      refreshUI();
      syncUrl();
      showToast("Timetable restored.", null, 3000);
    },
    onCommit: () => {
      delete deleteTimetableBtn.__tuSnapshot;
      showToast("Timetable deleted.", null, 3000);
    }
  });
}
mountTimeUndo();

els.clearBtn.addEventListener("click", () => {
  const n = currentSelection().length;
  if (n === 0) return;
  // No confirm dialog - an undo toast is faster to act on and just as safe.
  const snapshot = snapshotSelection();
  selection[activeTimetable] = [];
  saveState();
  withViewTransition(() => {
    refreshUI();
    syncUrl();
  });
  showToast(`Cleared ${n} selected class${n > 1 ? "es" : ""}.`, () => restoreSelection(snapshot, "Selection"));
});

async function reloadModuleListAndTimings() {
  if (els.refreshBtn.disabled) return;
  const hadFocus = document.activeElement === els.refreshBtn;
  setLoadingStatus("Reloading module list and timings from UCD…");
  els.refreshBtn.disabled = true;
  try {
    const data = await fetchCatalogueData();
    applyCatalogue(data);
    purgeNonCsnl();
    refreshUI();
    await fetchAllTimings(true);
    lastAutoRefresh = Date.now();
  } catch (e) {
    setErrorStatus(`Reload failed: ${e.message}`);
  } finally {
    els.refreshBtn.disabled = false;
    // Disabling a focused button drops keyboard focus to the body. Give it
    // back on completion, unless the visitor has already moved somewhere else.
    if (hadFocus && (document.activeElement === document.body || document.activeElement === null)) {
      els.refreshBtn.focus({ preventScroll: true });
    }
  }
}

els.refreshBtn.addEventListener("click", () => reloadModuleListAndTimings());

els.printBtn.addEventListener("click", () => window.print());

// --- shareable link ---------------------------------------------------------
// The link is built by pageUrl, the same builder syncUrl puts in the address
// bar, so the text copied here is exactly the link the student sees.
async function copyShareLink() {
  // A plan with no selected classes and no passed modules has nothing to
  // share. Say what is missing and what to do instead of copying an empty link.
  if (!currentSelection().length && !passedModules.length) {
    showToast("Nothing to share yet - select a module in Available Modules or add a module you have passed, then try again.", null, 5000);
    return;
  }
  syncUrl();
  const url = new URL(pageUrl(), location.href).href;
  let ok = false;
  try {
    await navigator.clipboard.writeText(url);
    ok = true;
  } catch (e) {
    // Clipboard API needs HTTPS or a user gesture; fall back for plain http.
    try {
      const ta = document.createElement("textarea");
      ta.value = url;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand("copy");
      ta.remove();
    } catch (e2) {
      ok = false;
    }
  }
  if (ok) showToast("Link copied - it opens this exact plan.", null, 3500);
  else showToast("Couldn't copy automatically - copy the address bar link instead.", null, 5000);
}
els.shareBtn.addEventListener("click", copyShareLink);

// --- ICS calendar export -----------------------------------------------------
// One-click .ics of the selected classes so they land in Google Calendar /
// Outlook without transcribing the grid. Timetable weeks map to real dates
// via each class's own firstDate/lastDate from UCD, so multi-week classes
// become weekly recurring events that end on time.
function downloadIcs() {
  const events = [];
  const now = new Date();
  for (const s of currentSelection()) {
    const info = moduleInfo(s.code);
    const data = live.get(s.code);
    if (!data || !data.classes) continue;
    const cls = data.classes.find((x) => offeringKey(x) === s.offeringKey);
    if (!cls) continue;
    // UCD's first/last dates and weekday are turned into real dates by
    // CSNLCore.icsEvent, which is unit-tested against real UCD dates.
    const vevent = CSNLCore.icsEvent(cls, { title: info.title || s.code, code: s.code }, now);
    if (vevent) events.push(vevent);
  }
  if (!events.length) {
    showToast("Nothing to export - select some classes first.", null, 4000);
    return;
  }
  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//CSNL Module Picker//EN",
    "CALSCALE:GREGORIAN",
    ...events,
    "END:VCALENDAR",
  ].join("\r\n");
  const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `csnl-timetable-${activeTimetable.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  showToast(`Exported ${events.length} class${events.length === 1 ? "" : "es"} to .ics.`, null, 4000);
}
els.icsBtn.addEventListener("click", downloadIcs);

// --- compare plans -----------------------------------------------------------
// Saves the active selection under a letter slot so two candidate plans can
// be kept side by side and restored with one click.
const LS_COMPARE = "csnlPicker:compare:v1";
const COMPARE_SLOTS = ["A", "B", "C"];
let compareData = { A: null, B: null, C: null }; // slot -> { label, codes, credits } | null

function loadCompare() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_COMPARE) || "null");
    if (raw && typeof raw === "object") {
      for (const slot of COMPARE_SLOTS) {
        const v = raw[slot];
        if (v && Array.isArray(v.codes)) compareData[slot] = v;
      }
    }
  } catch (e) {
    /* ignore */
  }
}

function saveCompare() {
  try {
    localStorage.setItem(LS_COMPARE, JSON.stringify(compareData));
  } catch (e) {
    /* quota / private mode - best-effort */
  }
}

function comparisonCodes(slot) {
  const v = compareData[slot];
  return v ? v.codes : [];
}

function diffLabel(slot) {
  const a = new Set(currentSelection().map((s) => s.code));
  const b = comparisonCodes(slot);
  if (!b.length) return "";
  const onlyHere = [...a].filter((c) => !b.includes(c));
  const onlyThere = b.filter((c) => !a.has(c));
  if (!onlyHere.length && !onlyThere.length) return "identical to current";
  const parts = [];
  if (onlyHere.length) parts.push(`+${onlyHere.length} here`);
  if (onlyThere.length) parts.push(`+${onlyThere.length} in ${slot}`);
  return parts.join(" · ");
}

function renderCompare() {
  if (!els.comparePanel) return;
  const activeCodes = [...new Set(currentSelection().map((s) => s.code))];
  const rows = COMPARE_SLOTS.map((slot) => {
    const v = compareData[slot];
    const n = v ? v.codes.length : 0;
    const diff = diffLabel(slot);
    return `
      <div class="cmp-row" data-slot="${slot}">
        <span class="cmp-slot">${slot}</span>
        <span class="cmp-info" title="${v ? esc(v.codes.join(", ")) : "Empty slot"}">${
          v ? `${esc(v.label || `Slot ${slot}`)} · ${n} modules · ${v.credits || 0} cr${diff ? ` · <em>${esc(diff)}</em>` : ""}` : "Empty - save the current selection here"
        }</span>
        <span class="cmp-actions">
          <button class="cmp-save btn btn-ghost" data-slot="${slot}" title="Overwrite slot ${slot} with the current selection">Save</button>
          <button class="cmp-load btn btn-ghost" data-slot="${slot}" ${n ? "" : "disabled"} title="Replace the current selection with slot ${slot}">Load</button>
          <button class="cmp-clear btn btn-ghost" data-slot="${slot}" ${n ? "" : "disabled"} title="Empty slot ${slot}" aria-label="Empty slot ${slot}">×</button>
        </span>
      </div>`;
  });
  els.comparePanel.innerHTML =
    `<div class="cmp-head">Save the current selection in a slot, load it later, or compare slots.</div>` +
    rows.join("");
  els.compareSel.textContent = `${activeCodes.length} module${activeCodes.length === 1 ? "" : "s"} in selection`;
}

function saveComparison(slot) {
  const sel = currentSelection();
  if (!sel.length) {
    showToast("Nothing to save - select some classes first.", null, 3500);
    return;
  }
  const codes = [...new Set(sel.map((s) => s.code))];
  const credits = selectedCredits();
  const had = !!compareData[slot];
  compareData[slot] = { label: activeTimetable, codes, credits };
  saveCompare();
  renderCompare();
  showToast(`Saved to slot ${slot}${had ? " (overwritten)" : ""}.`, null, 3000);
}

function loadComparison(slot) {
  const v = compareData[slot];
  if (!v) return;
  const snapshot = snapshotSelection();
  // Stored comparisons keep codes only; re-pick offerings clash-free (the
  // same thing "Use this plan" does), so a loaded slot is always valid.
  const mods = [];
  for (const code of v.codes) {
    const data = live.get(code);
    if (data && data.classes) mods.push({ code, data });
  }
  const picked = clashFreeAssignment(mods);
  selection[activeTimetable] = picked
    ? selectionEntriesFromPick(mods, picked)
    : mods.map((m) => ({ code: m.code }));
  saveState();
  withViewTransition(() => {
    refreshUI();
    syncUrl();
  });
  showToast(`Loaded slot ${slot} - offering picks re-solved clash-free.`, () => restoreSelection(snapshot, "Previous selection"), 5000);
}

function clearComparison(slot) {
  compareData[slot] = null;
  saveCompare();
  renderCompare();
}

els.comparePanel.addEventListener("click", (e) => {
  const save = e.target.closest(".cmp-save");
  if (save) return withViewTransition(() => saveComparison(save.dataset.slot));
  const load = e.target.closest(".cmp-load");
  if (load) return withViewTransition(() => loadComparison(load.dataset.slot));
  const clr = e.target.closest(".cmp-clear");
  if (clr) return withViewTransition(() => clearComparison(clr.dataset.slot));
});
// Re-render the events with the print stylesheet's compact grid metrics
// (read from the CSS variables), then restore the screen layout.
window.addEventListener("beforeprint", () => renderTimetable());
window.addEventListener("afterprint", () => renderTimetable());

// A short shake on an error message that has just become visible. The text is
// still the real feedback; the shake only restarts the CSS animation when the
// same error is shown again. CSS skips it under prefers-reduced-motion.
function shakeError(el) {
  if (!el || el.hidden) return;
  el.classList.remove("shake");
  void el.offsetWidth; // reflow so the animation can run again
  el.classList.add("shake");
}

// Inline error next to the add-by-code field (kept in sync with aria-describedby).
function showAddCodeError(msg) {
  els.addCodeError.textContent = msg || "";
  els.addCodeError.hidden = !msg;
  if (msg) shakeError(els.addCodeError);
}

// From a plan card: bring the plan's modules into view in the module list.
// No-exam plans land in the Exam-free filter (every plan module is exam-free,
// so all of them stay visible); regular plans reset to All, since they can
// include exam modules the Exam-free filter would hide.
function locatePlanModules(codes, noExam) {
  timingFilter = noExam ? "examfree" : "all";
  els.search.value = "";
  render();
  renderTimingSummary();
  const cards = [];
  for (const code of codes) {
    const found = document.querySelectorAll(`.course-card[data-code="${CSS.escape(code)}"]`);
    found.forEach((card) => {
      const toggle = card.closest(".theme") && card.closest(".theme").querySelector(".theme-toggle");
      if (toggle) {
        toggle.classList.remove("collapsed");
        toggle.setAttribute("aria-expanded", "true");
        toggle.nextElementSibling.classList.remove("hidden");
      }
      cards.push(card);
    });
  }
  if (!cards.length) return;
  cards.forEach((card, i) => {
    setTimeout(() => {
      card.classList.add("flash");
      setTimeout(() => card.classList.remove("flash"), 1500);
    }, 120 * i);
  });
  cards[0].scrollIntoView({ behavior: scrollBehavior(), block: "center" });
}

// Every CSNL module is already listed, so a valid code just jumps to its card.
function revealModule(code) {
  els.search.value = "";
  render();
  syncUrl();
  const card = document.querySelector(`.course-card[data-code="${CSS.escape(code)}"]`);
  if (!card) return;
  const toggle = card.closest(".theme") && card.closest(".theme").querySelector(".theme-toggle");
  if (toggle) {
    toggle.classList.remove("collapsed");
    toggle.setAttribute("aria-expanded", "true");
    toggle.nextElementSibling.classList.remove("hidden");
  }
  card.classList.add("flash");
  setTimeout(() => card.classList.remove("flash"), 1500);
  card.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
}

function addModuleByCode(rawCode) {
  const code = String(rawCode || "").trim().toUpperCase();
  if (!code) return; // empty field - nothing to do
  if (!CSNLCore.isModuleCode(code)) {
    showAddCodeError(`“${String(rawCode || "").trim()}” is not a valid module code. Use letters and 5 digits, for example COMP30960.`);
    els.addCodeInput.focus();
    return;
  }
  if (!curatedCodes().includes(code)) {
    // A valid code outside the current CSNL catalogue has no card to open, so
    // say so plainly and change nothing.
    showAddCodeError(
      `${code} is not on UCD's CSNL module list, so its card is not shown. Check the code or search by title.`
    );
    els.addCodeInput.focus();
    return;
  }
  els.addCodeInput.value = "";
  showAddCodeError("");
  revealModule(code);
}

els.addCodeBtn.addEventListener("click", () => addModuleByCode(els.addCodeInput.value));
if (els.addCodeInput && els.addCodeSuggest) {
  attachModuleCombobox(els.addCodeInput, els.addCodeSuggest, {
    onPick: (code) => addModuleByCode(code),
    onSubmit: (value) => addModuleByCode(value),
  });
}
els.addCodeInput.addEventListener("input", () => showAddCodeError(""));

els.courseList.addEventListener("click", (e) => {
  const retry = e.target.closest(".retry-module");
  if (retry) {
    retryModule(retry.dataset.code);
    return;
  }
  const report = e.target.closest(".report-link");
  if (report) {
    e.preventDefault();
    const code = report.dataset.report;
    els.suggestText.value = `Problem with ${code}: `;
    els.suggestText.focus();
    els.suggestText.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
    return;
  }
});

// Suggestions - posts to this repo's own endpoint via AJAX (no page reload).
// It used to be posted to "/" for the platform to intercept; nothing intercepts
// "/" now, so the same URL is used by the deployed Worker and by
// `node server.js` locally, and neither needs a form to be "detected" first.
let suggestSubmitting = false;
let suggestAttemptKey = null;
function newSubmissionKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}
els.suggestForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (suggestSubmitting) return;
  if (!els.suggestText.value.trim()) {
    els.suggestError.textContent = "Write a suggestion before sending.";
    els.suggestError.hidden = false;
    shakeError(els.suggestError);
    els.suggestText.focus();
    return;
  }
  const email = els.suggestEmail.value.trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    els.suggestError.textContent = "That email address doesn't look right. Leave it blank if you'd rather not share it.";
    els.suggestError.hidden = false;
    shakeError(els.suggestError);
    els.suggestEmail.focus();
    return;
  }
  els.suggestError.hidden = true;
  suggestSubmitting = true;
  if (!suggestAttemptKey) suggestAttemptKey = newSubmissionKey();
  els.suggestSubmit.disabled = true;
  els.suggestSubmit.textContent = "Sending\u2026";
  try {
    // URL-encoded, which is the shape the endpoint reads (it also accepts JSON).
    // The same Idempotency-Key travels on retries of this attempt, so a double
    // submit or a response lost on the wire is stored once.
    const res = await fetch("/api/suggestions", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Idempotency-Key": suggestAttemptKey,
      },
      body: new URLSearchParams(new FormData(els.suggestForm)).toString(),
    });
    // The endpoint answers JSON, and says why when it refuses one.
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { reason: payload.error });
    suggestAttemptKey = null;
    els.suggestForm.reset();
    els.suggestDone.classList.remove("hidden");
  } catch (err) {
    console.error("Suggestion submit failed:", err);
    els.suggestError.textContent = err && err.reason
      ? err.reason
      : "Couldn't send your suggestion. Check your connection and try again.";
    els.suggestError.hidden = false;
    shakeError(els.suggestError);
  } finally {
    suggestSubmitting = false;
    els.suggestSubmit.disabled = false;
    els.suggestSubmit.textContent = "Send suggestion";
  }
});
// hide the success note again once the visitor starts typing a new one
els.suggestForm.addEventListener("input", () => {
  suggestAttemptKey = null;
  els.suggestDone.classList.add("hidden");
});

// The picker only offers modules from the CSNL streams list - drop anything
// else (codes added before this restriction, stale cache entries, selections)
// so no non-CSNL module is ever fetched or shown.
function purgeNonCsnl() {
  const csnl = new Set(curatedCodes());
  for (const name of Object.keys(selection)) {
    const sel = selection[name].filter((s) => csnl.has(s.code));
    if (sel.length !== selection[name].length) selection[name] = sel;
  }
  for (const code of [...live.keys()]) if (!csnl.has(code)) live.delete(code);
  // The same rule for the modules recorded as passed. A code from an older
  // catalogue year - or a duplicate - would sit in the picker as a chip that
  // counts nothing, and keep "credits passed" wrong after a deploy. Dropping
  // it here is the storage side of the cache rule: after a deploy the page
  // holds only what the current catalogue still offers.
  // Passed modules a student typed by hand stay when the code is valid, even if
  // it is not in this year's catalogue: the page marks it as unknown instead of
  // deleting it. Only malformed or duplicate entries are dropped.
  const seenPassed = new Set();
  const keptPassed = [];
  for (const code of passedModules) {
    const clean = typeof code === "string" ? code.trim().toUpperCase() : "";
    if (!CSNLCore.isModuleCode(clean) || seenPassed.has(clean)) continue;
    seenPassed.add(clean);
    keptPassed.push(clean);
  }
  if (keptPassed.length !== passedModules.length || keptPassed.some((code, i) => code !== passedModules[i])) {
    passedModules = keptPassed;
    savePassedModules();
    syncUrl();
  }
  // Comparison slots keep codes too, and a saved slot can outlive a module.
  let compareChanged = false;
  for (const slot of COMPARE_SLOTS) {
    const saved = compareData[slot];
    if (!saved) continue;
    const codes = saved.codes.filter((code) => csnl.has(code));
    if (codes.length === saved.codes.length) continue;
    compareData[slot] = {
      label: saved.label,
      codes,
      credits: codes.reduce((sum, code) => sum + ((moduleInfo(code) || {}).credits || 0), 0),
    };
    compareChanged = true;
  }
  if (compareChanged) saveCompare();
  saveState();
}

// Read the module list from the catalogue service and fall back to the
// committed modules.json if the service is unavailable.
async function fetchCatalogueData() {
  let data = null;
  try {
    const res = await fetch(CATALOGUE_URL);
    if (res.ok) {
      const json = await res.json();
      if (Array.isArray(json)) {
        data = json;
      } else {
        data = json.themes;
        catalogueMeta = {
          verified: !!json.verified,
          stale: !!json.stale,
          lastCheckedAt: json.lastCheckedAt || null,
          pageUpdated: json.pageUpdated,
          year: json.year,
        };
      }
    }
  } catch (e) {
    /* fall through to modules.json */
  }
  if (!data) {
    const res = await fetch("modules.json");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
    // committed fallback - CSNL-only but not live-verified this load
    catalogueMeta = { verified: false, pageUpdated: null, year: null };
  }
  return data;
}

// Both shapes - the committed array and the service's { themes } - are read by
// the one parser in csnl-core.js. Replacing the list resets the cached code set.
function applyCatalogue(data) {
  catalogue.length = 0;
  for (const t of CSNLCore.parseCatalogue(data)) catalogue.push(t);
  catalogueLoaded = true;
  csnlSet = null;
  updateCsnlBadge();
}

// ---------------------------------------------------------------------------
// boot
// ---------------------------------------------------------------------------

let autoRefreshing = false;
let lastAutoRefresh = 0;

// Periodic background refresh so timings stay current without the manual
// button. Skips when a refresh is already running, the tab is hidden, or
// we refreshed moments ago (background-tab timers get throttled, so the
// visibility handler catches up when the tab is shown again).
async function autoRefresh() {
  if (autoRefreshing || document.hidden) return;
  if (Date.now() - lastAutoRefresh < AUTO_REFRESH_MS) return;
  autoRefreshing = true;
  try {
    setLoadingStatus("Reloading live timings from UCD…");
    await fetchAllTimings(false, true); // respect the server cache; updates the browser cache too
    lastAutoRefresh = Date.now();
  } catch (e) {
    setErrorStatus(`Auto-reload failed: ${e.message}`);
  } finally {
    autoRefreshing = false;
  }
}

// Register the offline shell. Deliberately tolerant: a browser without
// service-worker support, a blocked registration or a failed fetch must never
// affect the picker itself, which keeps its data caches in localStorage.
//
// This lives here rather than in an inline <script> in index.html because the
// deployed CSP is `script-src 'self'`, which blocks inline scripts outright.
// The registration used to be inline, so it never ran in production - the
// trailing .catch() hid the violation - and the offline shell in sw.js was dead
// on the deployed site while working locally, where server.js sends no CSP.
function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  // Absolute path: a deep link such as /?s=COMP30960 must resolve sw.js at the
  // site root, not relative to the current directory. The ?v= is what carries
  // the app's version into sw.js, which names its cache after it.
  navigator.serviceWorker.register(`/sw.js?v=${APP_VERSION}`).catch(() => {});
}

function startAutoRefresh() {
  setInterval(autoRefresh, AUTO_REFRESH_MS);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) autoRefresh();
  });
}

// Run after the browser has actually painted its first frame. A plain rAF
// callback runs before paint, so switching CSS or adding scripts there can
// still land on the critical path when the main thread is busy. Poll the
// paint timing entry instead, with a bounded fallback for old browsers.
function afterFirstPaint(callback) {
  const hasPaint = () => typeof performance !== "undefined" &&
    typeof performance.getEntriesByType === "function" &&
    performance.getEntriesByType("paint").length > 0;
  if (hasPaint()) {
    setTimeout(callback, 0);
    return;
  }
  let tries = 0;
  const check = () => {
    if (hasPaint() || ++tries > 120) {
      setTimeout(callback, 0);
      return;
    }
    requestAnimationFrame(check);
  };
  requestAnimationFrame(check);
}

// Component stylesheets are fetched with media="print" so they do not block
// the loader's first paint. Switch them on after that first paint, while the
// loader still covers the page, so the revealed page is fully styled.
function enableDeferredStyles() {
  for (const link of document.querySelectorAll('link[rel="stylesheet"][media="print"]')) {
    link.media = "all";
  }
}
if (document.querySelector('link[rel="stylesheet"][media="print"]')) {
  afterFirstPaint(enableDeferredStyles);
}

// The small component scripts are marked inert in index.html and injected
// after the first paint, while the loader still covers the page. Their load
// promises let the stepper and undo behaviour mount before the loader clears.
function loadDeferredComponents() {
  const tags = [...document.querySelectorAll("script[data-defer-component][src]")];
  if (!tags.length) return Promise.resolve();
  return Promise.all(tags.map((tag) => new Promise((resolve) => {
    const script = document.createElement("script");
    script.src = tag.getAttribute("src");
    script.async = false;
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  })));
}
if (document.querySelector("script[data-defer-component][src]")) {
  afterFirstPaint(() => {
    loadDeferredComponents().then(() => {
      attachStepper();
      mountTimeUndo();
      refreshUI();
    });
  });
}

(async function init() {
  loadState();
  readUrlParams();
  const tabsRoot = document.querySelector("[data-ui-tabs]");
  if (tabsRoot) tabsRoot.addEventListener("csnl:tabchange", syncUrl);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", applyInitialSideTab);
  else applyInitialSideTab();
  initTheme();
  loadCompare();
  setAppInert(true);
  setBootLoading();
  // Let the static loader paint before the catalogue request and its render
  // work begin, so a slow catalogue call never delays the first frame.
  await waitForFirstPaint();
  applyInitialSideTab();
  try {
    // Prefer the catalogue service (it auto-refreshes the module list each
    // 1 August); fall back to the committed modules.json if it's unavailable.
    const data = await fetchCatalogueData();
    applyCatalogue(data);
  } catch (e) {
    setErrorStatus("Could not load module list");
    failBoot("Could not load the module list.");
    return;
  }

  createGrid();
  const totalModules = curatedCodes().length;
  setBootTimings(0, totalModules);

  // Restore saved timetables from the browser cache so the page is usable
  // instantly on repeat visits, then reload from UCD in the background.
  const cachedCount = loadTimingsCache();
  purgeNonCsnl();
  // With saved timetables the page paints at once. On a fresh visit the
  // catalogue paints first and timings stream in behind it (init below).
  if (cachedCount > 0) refreshUI();
  // Pull the module-page exam map without blocking first paint; when it
  // arrives (or a cached copy exists) refreshUI() adds the Final Exam badges.
  loadAssessments().then(() => refreshUI()).catch(() => {});
  if (cachedCount > 0) {
    setBootCached(cachedCount, totalModules);
    els.bootSub.textContent = `Loaded ${cachedCount} saved timetables. Checking UCD for changes…`;
    await waitForFirstPaint();
    finishBoot();
    setLoadingStatus("Reloading live timings from UCD…");
    try {
      await fetchAllTimings(false, true);
    } catch (e) {
      setErrorStatus(`Reload failed: ${e.message}`);
    }
  } else {
    // Paint the module list as soon as the catalogue arrives and let timings
    // stream in from UCD behind the visible page. The loader no longer waits
    // for the slowest timetable scrape; the fixed progress panel reports it.
    refreshUI();
    await waitForFirstPaint();
    finishBoot();
    setLoadingStatus("Loading live timings from UCD.");
    fetchAllTimings(false).catch((e) => {
      setErrorStatus(`Failed to fetch timings: ${e.message}`);
    });
  }

  // Keep timings current from here on; also self-heals a failed initial load.
  lastAutoRefresh = Date.now();
  startAutoRefresh();

  // Measure the sticky bars so the phone stack sits in its own rows at any
  // wrap width (see the Batch F phone block in ui.css).
  syncStickyHeights();
  if ("ResizeObserver" in window) {
    const ro = new ResizeObserver(syncStickyHeights);
    for (const el of [document.querySelector(".topbar"), els.creditsBar, els.compareBar, document.getElementById("timing-summary")].filter(Boolean)) {
      ro.observe(el);
    }
  }
  window.addEventListener("resize", syncStickyHeights);

  // Service health (catalogue + assessment freshness) for the data line -
  // non-critical: the page works fine without it.
  fetch("/.netlify/functions/catalogue?action=health")
    .then((r) => (r.ok ? r.json() : null))
    .then((h) => {
      serviceHealth = h;
      renderDataFreshness();
    })
    .catch(() => {});

  registerServiceWorker();
})();
