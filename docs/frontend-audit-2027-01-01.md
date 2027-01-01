# CSNL Module Picker — frontend checklist audit (2027-01-01)

**Target:** live site `https://ucdcsnlmodulepicker.pages.dev` (current `main`, base commit `a0d321a090e214f29beca4250c830a5535d8872d`)
**Repository:** `parth-soni-10/UCD-CSNL-Module_Picker`
**Mode:** measurement only. No site code, copy, data, behaviour or design was changed. Only this audit file is added.

## Method and tools

- **Live HTTP checks:** real requests to `/`, `/about`, `/contact`, `/privacy`, `/404`, linked pages/assets, `robots.txt`, `sitemap.xml`, `manifest.webmanifest`, Markdown aliases, service worker and hashed bundles.
- **Real browser profile:** Playwright Chromium, fresh contexts at **1440, 1280, 768 and 390 px** wide (900 px viewport height; mobile run at 390×844). Pages measured: home, about, contact, privacy and 404. Console messages, page errors, failed responses, DOM, headings, focus, overflow and touch boxes were collected live.
- **Clean mobile profile:** 412×823, DPR 2.625, touch, Android Moto G Power user agent, cold cache, CDP latency 150 ms, download 180,000 B/s, upload 84,375 B/s, **CPU throttle 4×**. This mirrors Lighthouse slow-4G / 4× CPU conditions.
- **Accessibility:** local `axe-core` injected into real live pages via Playwright with CSP bypass enabled only for the axe run. Light theme: all 5 pages at 1440 and 390. Dark theme: home at 1440 and 390 (stored dark theme), about/contact/privacy at 1440 with OS `prefers-color-scheme: dark`.
- **Mobile Lighthouse:** PageSpeed Insights web report, **Lighthouse 13.9.0**, emulated Moto G Power, captured **Jan 1, 2027, 9:54 AM EST** (`Report from Jan 1, 2027, 9:54:54 AM`). The public PSI API returned HTTP 429 (`quota_limit_value: 0`), so the PSI web UI was used for the real Lighthouse run.
- **Extras:** keyboard tab walk, dialog focus trap/return, print media emulation, `prefers-reduced-motion: reduce`, network host log, font/asset byte measurements, header checks, staged repo bundle measurement.

## Repo gates (real commands and output)

`package.json` has no lint script; the repo's CI gates are the JS/MJS parse loop, harness-file check, 11-suite `node --test`, build and sitemap check.

```text
$ npm run build
> csnl-module-picker@1.0.0 build
> node tools/build-sitemap.mjs
sitemap: wrote 4 page date(s) from git history to sitemap.xml
build_exit:0
```

```text
$ node tools/build-sitemap.mjs --check
ok   https://ucdcsnlmodulepicker.pages.dev/  2027-01-01 -> 2027-01-01  <- index.html (newest of 34 file(s))
ok   https://ucdcsnlmodulepicker.pages.dev/about  2027-01-01 -> 2027-01-01  <- about.html (newest of 5 file(s))
ok   https://ucdcsnlmodulepicker.pages.dev/contact  2027-01-01 -> 2027-01-01  <- contact.html (newest of 5 file(s))
ok   https://ucdcsnlmodulepicker.pages.dev/privacy  2027-01-01 -> 2027-01-01  <- privacy.html (newest of 5 file(s))
sitemap.xml matches the git dates
sitemap_exit:0
```

```text
$ CI parse gate: node --check on every git-tracked .js and .mjs, plus harness files
parse_fail=0 harness_files=ok   (exit 0)
```

```text
$ node --test tests/sitemap.test.mjs tests/agent-surface.test.mjs tests/best-plan.test.mjs tests/csnl-core.test.mjs tests/site.test.mjs tests/functions.test.mjs tests/idempotency.test.mjs tests/design-tokens.test.mjs tests/performance.test.mjs tests/redesign.test.mjs tests/ai-pattern-strip.test.mjs
ℹ tests 245
ℹ suites 0
ℹ pass 245
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
tests_exit:0
```

## 35-point checklist

| # | Point | Result | Real measurement / reason |
|---:|---|---|---|
| 1 | Title tags unique and descriptive | **PASS** | Home `CSNL Module Picker - UCD CS Timetable Builder`; About `About - CSNL Module Picker`; Contact `Contact - CSNL Module Picker`; Privacy `Privacy - CSNL Module Picker`; 404 `Page not found - CSNL Module Picker`. All 5 live pages checked. |
| 2 | Meta descriptions present and unique | **PASS** | Live description lengths: home 128, about 142, contact 123, privacy 143, 404 88 characters; all present and distinct. |
| 3 | Canonical URLs, robots, sitemap and 404 handling | **PASS** | Canonical present on home/about/contact/privacy; `/404` returns HTTP 404 with `<meta name="robots" content="noindex,follow">` and no canonical; `robots.txt` allows crawling and names the sitemap; `sitemap.xml` HTTP 200 and `node tools/build-sitemap.mjs --check` exits 0 with all 4 pages matching git dates. |
| 4 | Social metadata, theme-color and structured data | **PASS** | Home has 11 `og:*`, 5 `twitter:*`, `theme-color #f7f1e3`; docs pages have 7/4 tags and same theme-color; home JSON-LD parses as valid `Organization`, `WebSite`, `SoftwareApplication`; JSON-LD contains no stale Discord link (`sameAs` lists GitHub only). |
| 5 | `lang` and viewport metadata | **PASS** | All 5 live pages: `<html lang="en">`, `viewport=width=device-width, initial-scale=1.0`. |
| 6 | Single H1 and heading hierarchy | **PASS** | Exactly 1 visible H1 on each of the 5 pages. Home hierarchy: H1 `Make this week yours.`, H2 sections, H3 subsections; no skipped heading levels. |
| 7 | Landmarks and semantic regions | **PASS** | Live home: 1 `header`, 1 `nav`, 1 `main`, 2 `aside`, 9 `section`; axe light = 0 violations. No `<footer>` landmark observed. |
| 8 | No duplicate IDs; named interactive controls | **PASS** | 0 duplicate IDs on all 5 pages at 1440 and 390. Axe light = 0 violations; all 246 home form controls except the `hidden` file input (`#import-sel-input`, not focusable) have labels/accessible names. |
| 9 | Visual order follows DOM and focus order | **FAIL** | See **F1**. H2 DOM order is Best plan → Available Modules → Credits → Your plan → Selected modules → My week, while visual order at 1440 starts My week at y=394 and puts Best plan at y=2128; keyboard focus jumps between top, bottom and middle sections at both 1440 and 390. |
| 10 | Skip link and full keyboard reachability | **PASS** | 0 positive `tabindex` values. First Tab focuses `Skip to content` at y=0, height 38 (visible); Tab reaches brand, nav, search, build, theme, reload, passed-modules summary, best plan, source, module search/input/open and module filters. |
| 11 | Visible focus indicator on every tab stop | **PASS** | All 16 tab stops walked at 1440 have a computed `solid 1.6px rgb(36, 84, 216)` outline; inputs also have a focus shadow. No tab stop had `outline: none`. |
| 12 | Dialog focus containment and return | **PASS** | Keyboard shortcuts dialog opens, 12 consecutive Tabs all stay inside the dialog (`allInside: true`), Escape closes it (`open: false`) and focus returns to `#shortcuts-btn`. |
| 13 | Light-theme colour contrast | **PASS** | axe-core light theme: 0 violations on home, about, contact, privacy and 404 at both 1440 and 390. |
| 14 | Dark-theme colour contrast | **FAIL** | See **F2**. Home dark at 1440 and 390: 3 `color-contrast` violations at 1.38:1; about/contact/privacy dark at 1440: 1 each on `.brand-mark`. Expected 4.5:1. |
| 15 | Touch target size on phone/tablet | **FAIL** | See **F3**. At 390 and 768, 8 visible controls are 36 px high (short of the repo's own 44 px phone/tablet tap-target requirement): side tabs Selection/Plans/Compare/Suggestions, Keyboard shortcuts, Export .ics, Share link, Print / PDF. |
| 16 | Form labels and control naming | **PASS** | Home DOM: 246 form controls inspected; the only unlabeled non-type-hidden control is `#import-sel-input` with the `hidden` attribute. All visible inputs/selects/textareas/module checkboxes have labels or accessible names; axe light = 0 violations. |
| 17 | Live form validation and error announcements | **NOT CHECKED** | Did not submit the live suggestion form (it writes a real server-side report/email) or trigger server-side validation. Static labels and control names were checked; live error copy/ARIA announcements were not exercised. |
| 18 | Images, icons and alt text | **PASS** | 0 `<img>` elements on all 5 pages; no missing-alt content images. `og-image.png` is 1200×630 PNG; `icon-180.png` 180×180, `icon-192.png` 192×192, `icon-512.png` 512×512, `icon.svg` valid SVG; all icons served 200. Axe finds 0 image/name issues. |
| 19 | Lazy/deferred loading of non-critical assets | **PASS** | Home has 2 stylesheets (critical core + deferred components CSS), 4 deferred app scripts, `components.4804d0340e.js` deferred via `type="text/plain" data-defer-component`, and Cloudflare analytics deferred via `type="text/plain" data-defer-analytics`; 0 content images. Mobile Lighthouse TBT 0 ms, LCP 1.4 s. |
| 20 | Third-party requests and privacy hosts | **PASS** | Clean mobile load contacted only `ucdcsnlmodulepicker.pages.dev`, `static.cloudflareinsights.com` and `cloudflareinsights.com`; fonts are self-hosted; no other third-party host appeared. |
| 21 | Responsive layout: no horizontal page overflow | **PASS** | 20 page/width combinations (5 pages × 1440/1280/768/390): `documentElement.scrollWidth === clientWidth` every time (1425/1265/753/375 after scrollbar). On 390 the timetable grid scrolls inside its own container; the document does not overflow (375 = 375). |
| 22 | Mobile Lighthouse scores and Core Web Vitals | **PASS** | PSI mobile 9:54 AM EST, Lighthouse 13.9.0, Moto G Power: **Performance 99, Accessibility 100, Best Practices 100, SEO 100**; FCP 1.4 s, LCP 1.4 s, TBT 0 ms, CLS 0.011, Speed Index 2.8 s. |
| 23 | Home CSS+JS bundle budget | **PASS** | Staged home CSS+JS: **411,878 B raw / 105,855 B gzip** across 7 files vs repo budgets **415,000 B raw / 107,000 B gzip**; repo performance test passes. |
| 24 | Old queue item: scripts/stylesheets count, minification, hashed long cache | **PASS — FIXED** | The old 18-script / 14-stylesheet / ~678,760 B compressed finding is **not reproducible today**. Live home has 6 external scripts (4 deferred app scripts, deferred component bundle, deferred analytics) + 1 inline JSON-LD, and 2 stylesheets. See "Old finding re-measured" below. |
| 25 | Unused CSS/JS | **FAIL** | See **F4**. PSI mobile diagnostic: `Reduce unused CSS — Est savings of 13 KiB`. No unused-JavaScript diagnostic was shown in that run. |
| 26 | Exact unused JavaScript byte coverage | **NOT CHECKED** | Lighthouse mobile did not surface an unused-JavaScript diagnostic; a separately validated unused-JS byte total was not obtained. |
| 27 | Cache headers | **PASS** | `/` HTTP 200 `cache-control: no-cache`; `/sw.js` and `/modules.json` `no-cache`; `/404` `public, max-age=0, must-revalidate`; hashed CSS/JS/fonts/og-image `public, max-age=31536000, immutable`; expected content types; `nosniff` present. |
| 28 | Fonts | **PASS** | 4 woff2 faces requested live: Geist Regular 11,528 B, Geist SemiBold 11,844 B, Geist Bold 41,080 B, Newsreader SemiBold 21,672 B = **86,124 B raw**, all self-hosted, all `font-display: swap`, Regular + Newsreader preloaded, 1-year immutable cache, no external font hosts. |
| 29 | Console errors, page errors and failed requests | **PASS** | Home/about/contact/privacy at 1440/1280/768/390: 0 console errors, 0 page errors, 0 failed requests. Clean throttled mobile 412×823 4× CPU: 0 console errors, 0 page errors, 0 failed responses, snapshot 69 modules / 56 live / 0 clashes, 69 cards. `/404` logs the expected HTTP 404 for its own document response. |
| 30 | Broken links | **PASS** | 28 unique HTTP(S) links across all 5 pages returned **200**, including internal pages/Markdown aliases/assets, UCD page and timetable page, GitHub repo/issues, Discord and portfolio. 3 `mailto:` links are syntactically present but cannot be delivery-tested over HTTP. |
| 31 | Print layout | **PASS** | Print emulation: `.topbar`, `.studio-utility-bar`, `.studio-mobile-cta`, `.tt-view-selector`, `.tt-day-pick` are `display: none`; `.col-timetable`, `.timetable-wrap`, `#how-it-works` remain `display: block`; print `scrollWidth === clientWidth` (1425 = 1425); `matchMedia('print')` true. |
| 32 | Reduced motion | **PASS** | `prefers-reduced-motion: reduce` matched; running animations = 0; `.course-card` animation `none 0s`; transitions `none 0s` (status track effectively 0.00001 s). |
| 33 | Animation compositing | **FAIL** | See **F5**. PSI mobile diagnostic: `Avoid non-composited animations — 2 animated elements found`. |
| 34 | Security headers and CSP | **PASS** | Live headers include narrow CSP (`default-src 'self'`, script limited to self + Cloudflare Insights, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`), `X-Content-Type-Options: nosniff`, HSTS, `X-Frame-Options: SAMEORIGIN`, Referrer-Policy and Permissions-Policy. PSI Best Practices 100. |
| 35 | PWA manifest and icons | **PASS** | `/manifest.webmanifest` HTTP 200 `application/manifest+json`, valid JSON: name/short_name/description, `start_url: /`, `scope: /`, `display: standalone`, background/theme `#151410`, icons `icon.svg` (any), 192×192 and 512×512 PNG; all icon files served 200 with valid dimensions. |

## Failing findings (separate items, no fixes applied)

### F1 — Visual section order does not match DOM/focus order

**Point:** 9. **Severity:** accessibility (keyboard and screen-reader order), WCAG 1.3.2 / 2.4.3 concern.

**Evidence:**
- At 1440, DOM H2 order is `Best plan`, `Available Modules`, `Credits`, `Your plan`, `Selected modules`, `My week · All semesters`, `How this picker works`.
- Visual H2 positions at 1440: `My week` y=394, `Credits` y=389, `Your plan` y=644, `Selected modules` y=986, `Available Modules` y=1459, `Best plan` y=2128, `How this picker works` y=2526. At 390: `My week` y=649, `Credits` y=1952, `Your plan` y=2207, `Selected modules` y=2656, `Available Modules` y=3167, `Best plan` y=4489, `How this picker works` y=5155.
- Keyboard Tab walk at 1440: focus moves from module search at y=485 to passed-modules summary at y=1590, then `Find my best plan` at y=672, then `UCD CSNL page` at y=125, then back to `Search modules` at y=485.
- Keyboard Tab walk at 390: after top controls, focus goes from `Modules I have already passed` at y=4918 → `Find my best plan` at y=4974 → `UCD CSNL page` at y=3238 → `Search modules` at y=3285 → `Find a module...` y=3337, then module filters.

Keyboard focus order therefore jumps bottom → top → middle instead of following the visual order. No site change made.

### F2 — Dark-theme accent text fails colour contrast at 1.38:1

**Point:** 14. **Severity:** serious colour-contrast accessibility failure.

**Evidence (axe-core, dark theme):**
- Home at 1440 and 390: 3 `color-contrast` violations (serious):
  - `.brand-mark` — foreground `#f6efdf` on background `#f5c84c`, contrast **1.38:1**; expected 4.5:1 for 13 px bold text.
  - `#hero-credit-pill-text` — same colours, **1.38:1**; expected 4.5:1 for 14 px bold text.
  - `<small>cr</small>` — same colours, **1.38:1**; expected 4.5:1 for 12 px normal text.
- Dark about, contact and privacy at 1440 (`prefers-color-scheme: dark`): 1 violation each, `.brand-mark`, same contrast issue.
- Light-theme axe runs are clean (0 violations), so the failure is specific to the dark-theme token pairing used on yellow accent elements. No fix applied.

### F3 — Eight visible phone/tablet controls are 36 px high instead of 44 px

**Point:** 15. **Severity:** touch-usability failure against the repo's own 44 px phone/tablet tap-target requirement.

**Evidence (live Playwright boxes, 390 and 768):**
- Side tabs `Selection`, `Plans`, `Compare`, `Suggestions`: 83×36 px at 390; 177×36 px at 768.
- `Keyboard shortcuts`: 308×36 px at 390; 142×36 px at 768.
- `Export .ics`: 90×36 px at both widths.
- `Share link`: 86×36 px at both widths.
- `Print / PDF`: 116×36 px at both widths.
- Total: **8 visible controls at 36 px height** at 390 and again at 768.
- The hidden 1×44 `Current timetable` select was excluded as not visible/tappable. Inline prose links were not counted against the controls requirement; the repo's `site.test.mjs` 44 px guard passes, but these 8 live controls are still under 44 px. No fix applied.

### F4 — Unused CSS reported by Lighthouse

**Point:** 25. **Severity:** performance diagnostic.

**Evidence:** PSI mobile report (Jan 1, 2027, 9:54 AM EST, Lighthouse 13.9.0) diagnostics section: `Reduce unused CSS — Est savings of 13 KiB`. No unused-JavaScript diagnostic was shown in the same report. Exact unused-JS bytes remain unchecked (point 26). No fix applied.

### F5 — Two non-composited animated elements found

**Point:** 33. **Severity:** rendering-performance diagnostic.

**Evidence:** PSI mobile report (same run) diagnostics section: `Avoid non-composited animations — 2 animated elements found`. The report does not name the two elements in the captured summary. No fix applied.

## Old finding re-measured — fixed

The older queue item said the home page loads **18 scripts and 14 stylesheets**, about **678,760 B compressed**, with unminified whitespace and a 7-day cache, and asked for minification, splitting, dropped unused component scripts/CSS, hashed names and a long cache.

Current live and staged measurements on `main`:

- **Scripts/stylesheets:** live home has **6 external scripts** (4 deferred app scripts + deferred `components.4804d0340e.js` + deferred Cloudflare analytics) plus **1 inline JSON-LD**, and **2 stylesheets** (`core.a92c7dfa59.css` critical + `components.b69ca0183c.css` deferred). This is not 18 scripts / 14 stylesheets.
- **Minification:** staged `app.js` is 123,613 B vs source 222,334 B; staged core CSS is 134,863 B vs source `styles.css` 83,078 B + `ui.css` 103,809 B. Bundle names are content-hashed (`core.<hash>.css`, `components.<hash>.css`, `components.<hash>.js`); app scripts carry `?v=<hash>`.
- **Budget:** staged home CSS+JS = **411,878 B raw / 105,855 B gzip**, within **415,000 B raw / 107,000 B gzip**.
- **Cache:** hashed CSS/JS/fonts/og-image respond `cache-control: public, max-age=31536000, immutable`; HTML `/` and `/sw.js` respond `no-cache`.

Point 24 is marked **PASS — FIXED**.

## Final count

- **Passed:** 28
- **Failed:** 5 (F1 visual/focus order; F2 dark contrast; F3 touch targets; F4 unused CSS; F5 non-composited animations)
- **Not checked:** 2 (live form validation/error announcements; exact unused-JS byte count)

## Limits

- Lighthouse was run through PageSpeed Insights web UI (Lighthouse 13.9.0, emulated Moto G Power) because the public PSI API returned HTTP 429; no physical phone was used.
- Dark-theme axe runs covered home at 1440/390 and about/contact/privacy at 1440 (OS dark); document pages at 390 dark were not separately run.
- Form submission and mailto delivery were not exercised; live suggestion submission would create a real report.
- No site files were modified; only `docs/frontend-audit-2027-01-01.md` was added.
