# CSNL Module Picker

**Live site:** https://ucdcsnlmodulepicker.pages.dev

A module picker for UCD Computer Science students that builds a clash-free weekly timetable, then keeps itself current: everything that can change year to year is fetched from UCD on every page load.

## What it does

- **Clash detection** - pick modules and see a weekly grid that flags overlaps, across Autumn, Spring or both
- **Plan by credits** - the planner finds clash-free combinations for a 5–120 credit target (for example 30, 60 or 90)
- **Live class times** - day, time, weeks and room come from UCD's General Reference Timetable for the target academic year, so a new year needs no code change
- **Live module list** - streams, core/optional flags, semester, credits and comments come from UCD's own CSNL page; modules UCD adds appear by themselves
- **Jump to a CSNL module by code** with the module-code box (codes outside the list are rejected)
- **Clear failure states** - a module with no published timetable says so, rather than showing last year's times
- **All / Autumn / Spring filter** on the grid and in clash detection
- **Suggestions** from a form that works with or without JavaScript

## Where the data comes from

Timings and offerings come from UCD's General Reference Timetable; the module list and its core/optional flags come from UCD's CSNL streams page. The catalogue is re-checked on every request and twice a month by a scheduled run, with a committed list as the last-resort fallback. The timetable proxy only fetches codes the live catalogue knows.

## For agents and crawlers

- `/llms.txt` is the compact guide: what the site is for, the JSON endpoints and their shapes, and the limits.
- `GET /` (and `/about`, `/contact`, `/privacy`) negotiates `text/markdown` and answers `Vary: Accept`; `/index.md`, `/about.md`, `/contact.md` and `/privacy.md` always return Markdown.
- An unknown path asked for Markdown gets a Markdown 404 that links the sitemap and `llms.txt`; browsers get the HTML [`404.html`](404.html).
- The homepage carries canonical, Open Graph/Twitter metadata and JSON-LD for the `Organization` (with `contactPoint` and `PostalAddress`), the `WebSite` and the `SoftwareApplication`.
- `og-image.png` is a committed image; its generator script is not in this repository.

```bash
node --test tests/sitemap.test.mjs tests/agent-surface.test.mjs tests/best-plan.test.mjs tests/csnl-core.test.mjs tests/site.test.mjs tests/functions.test.mjs tests/idempotency.test.mjs tests/redesign.test.mjs tests/design-tokens.test.mjs tests/performance.test.mjs
node tools/deploy-pages.mjs --assets . --out .pages-dist
node tests/local-agent-server.mjs 8789            # serve the staged upload
node tests/verify-agent-surface.mjs http://127.0.0.1:8789
node tests/verify-agent-surface.mjs https://ucdcsnlmodulepicker.pages.dev
```

## Notes

- Not an official UCD service. Sources: [General Reference Timetable](https://www.ucd.ie/students/course_search/generalreferencetimetable/) for timings, [CSNL streams](https://www.ucd.ie/cs/study/postgraduate/nlstreams/) for the module list.
- Selections, added module codes, the theme choice and cached timings are kept in your browser's `localStorage`.

## Built with

Vanilla **HTML / CSS / JavaScript** with a **service worker**, served by one **Cloudflare Pages** project whose functions proxy UCD and hold the catalogue in KV. No runtime dependencies.
