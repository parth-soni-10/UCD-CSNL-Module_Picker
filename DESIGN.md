# CSNL Module Picker — design system (Material 3)

The interface is a **calm printed timetable sheet**: warm stone paper, near-black ink,
one bottle-green accent, hairline rules, flat surfaces. It maps Material 3 roles onto the
site's CSS custom properties instead of Material's default purple palette.

## Token layer (source of truth)

`ui.css` is loaded after `styles.css` on every page, so its token blocks are the **effective**
values. `styles.css` still carries an older blue-token layer that `ui.css` shadows (known gap).

| Token group | Location | Values |
| --- | --- | --- |
| Semantic colour roles, light | `ui.css:22-76` | `--background #f3f0e8`, `--foreground #1a1c1a`, `--card #fbfaf6`, `--card-foreground #1a1c1a`, `--popover #fbfaf6`, `--popover-foreground #1a1c1a`, `--primary #1d5646`, `--primary-foreground #ffffff`, `--secondary #eae6da`, `--secondary-foreground #1a1c1a`, `--muted #e7e3d7`, `--muted-foreground #575c55`, `--accent #1d5646`, `--accent-foreground #ffffff`, `--destructive #a33224`, `--destructive-foreground #ffffff`, `--border #d7d2c4`, `--input #b9b4a4`, `--ring #1d5646`, `--radius 0.625rem` |
| Legacy aliases + status colours, light | `ui.css:48-76` | `--text var(--foreground)`, `--text-2/--text-3 var(--muted-foreground)`, `--placeholder #666b63`, `--border-strong #6c7169`, `--accent-hover #16463a`, `--accent-soft #e2ece5`, `--accent-ring rgba(29,86,70,.28)`, `--danger #a33224`, `--danger-bright #8f2a1e`, `--danger-soft #f8ece8`, `--danger-border #e2bdb4`, `--warn #6e4a00`, `--warn-soft #f8f1dd`, `--warn-border #dec98d`, `--ok #1d5646`, `--ok-soft #e2ece5`, `--ok-border #b9d3c6` |
| Shadow / elevation | `ui.css:78-82` | `--shadow 0 1px 2px rgba(24,28,24,.05)`, `--shadow-hover 0 1px 2px rgba(24,28,24,.06)`, `--shadow-panel none`, `--shadow-panel-hover none` |
| Shape scale | `ui.css:84-89` | `--radius-xs 4px`, `--radius-sm 6px`, `--radius-control 8px`, `--radius-card 10px`, `--radius-panel 12px`, `--radius-pill 999px` |
| Spacing scale | `ui.css:91-97` | `--space-1 4px`, `--space-2 8px`, `--space-3 12px`, `--space-4 16px`, `--space-5 20px`, `--space-6 24px`, `--space-7 32px` |
| Type scale | `ui.css:99-105` | `--text-xs 12px`, `--text-sm 12.5px`, `--text-md 13px`, `--text-base 14px`, `--text-lg 15px`, `--text-xl 18px`, `--text-2xl 20px` |
| Motion | `ui.css:107-117` | `--motion-press 100ms`, `--motion-quick 140ms`, `--motion-fast 180ms`, `--motion-base 220ms`, `--motion-slow 280ms`, `--motion-reveal 420ms`, `--motion-count 520ms`, `--ease-out/--ease-standard cubic-bezier(0.23,1,0.32,1)`, `--ease-in-out cubic-bezier(0.77,0,0.175,1)` |
| Fonts | `ui.css:119-121` | `--font-sans` Geist, `--font-mono` Geist (same stack; tabular numbers), `--font-display` Newsreader |
| Explicit dark theme | `ui.css:126-179` | `--background #101512`, `--foreground #e8e5dc`, `--card #171d19`, `--popover #232b24`, `--primary/--accent/--ring #84bda4`, `--primary-foreground/--accent-foreground #0c1712`, `--secondary #202720`, `--muted #273029`, `--muted-foreground #aeb6aa`, `--destructive #e28f7f`, `--destructive-foreground #1a0d0a`, `--border #333b34`, `--input #535f55`, `--border-strong #747d70`, `--warn #dcc183`, `--ok #84bda4`, `--nav-bg #0b100d`, `--card-edge #465046`, `--shadow none` |
| OS dark preference (no-JS/document pages) | `ui.css:182-236` | Mirrors the explicit dark roles above under `@media (prefers-color-scheme: dark) :root:not([data-theme])` |

The page's `<meta name="theme-color">` values in `index.html:7-8` (`#f3f0e8` light,
`#101512` dark) match `--background` in both themes.

### Material 3 role mapping

| Material 3 role | Site token |
| --- | --- |
| Primary / on-primary | `--primary` / `--primary-foreground` (alias `--accent` / `--accent-foreground`) |
| Surface / on-surface | `--card` / `--foreground` (alias `--surface` / `--text`) |
| Surface container / surface variant | `--background`, `--secondary`, `--muted` (aliases `--bg`, `--surface-2`, `--surface-3`) |
| Outline / outline variant | `--border`, `--border-strong`, `--input` |
| Error / on-error | `--destructive` / `--destructive-foreground` (alias `--danger`) |
| Focus ring | `--ring` |
| Shape scale | `--radius-xs` through `--radius-panel`, `--radius-pill` |
| Type scale | `--text-xs` through `--text-2xl` + `--font-display` for headings |
| Spacing | `--space-1` through `--space-7` |
| Motion | `--motion-*`, `--ease-out`, `--ease-standard`, `--ease-in-out` |

## Rules the code follows (keep these)

1. **One accent** (`--primary` / `--accent`, bottle green) for the primary action and current
   selection; the solid button fill is `--accent-solid` in dark and `--primary` in light.
2. **Flat paper**: no gradients, glass (`backdrop-filter: blur`), 3D transforms or panel
   shadows; borders and spacing carry hierarchy (`ui.css:1-11`, guarded by `tests/redesign.test.mjs`).
3. **Two typefaces only**: Newsreader for display headings and Geist for body/UI/code.
4. **Tokens over raw values** for colour, spacing, radius and font-size outside the token
   layer. This is enforced by `tests/design-tokens.test.mjs`; existing known gaps are listed
   in `tests/design-token-allowlist.json`.
5. **Accessibility**: body text uses `--foreground` on `--background`/`--card`; muted text is
   `--muted-foreground`; focus is always visible via `:focus-visible` and `--ring`
   (`ui.css:272-276`); phone/tablet targets are at least 44px (`csnl-core.test.mjs` tap-target
   test); motion respects `prefers-reduced-motion` (`ui.css:1534`, `ui.css:3052`, `ui.js`).
6. **No inline styles** on pages; components are styled from stylesheets only (CSP
   `style-src 'self'` in `_headers`).
7. **Themes**: explicit `data-theme="dark"` and OS dark both use the same dark token roles;
   the default is light (`ui.css:22-238`, `ui.js`).
8. **Print**: `@media print` keeps white paper and hides interactive chrome
   (`ui.css:3404-3425`, `styles.css:3467`, `pages.css:365`).

## Known gaps (allowlisted in `tests/design-token-allowlist.json`)

- **Shadowed legacy token layer** — `styles.css:52-247` still defines an older blue token set
  (`--accent #1d4ed8`, radii 6/8/10/12/16px, motion 80–520ms) that `ui.css` overrides
  because it loads later. It also contains a self-referential
  `--ease-standard: var(--ease-standard)` at `styles.css:127`. No live page loses the
  effective values, but the duplicate layer should be deleted in a later cleanup.
- **Raw colours outside the token layer** — 172 declarations remain in the allowlist:
  component fallback variables (`comet-dial.css:41-59`, `glide-select.css:18-31`,
  `inline-menu.css:10-16`, `squish-switch.css:21-24`, `rubber-segment.css:19-33`,
  `swipe-row.css:13-57`), legacy component/dark overrides in `styles.css:753-757`,
  `styles.css:960`, `styles.css:1250-1251`, `styles.css:1399`, print rules in
  `ui.css:3416-3424` (`#ffffff`, `#111111`) and `styles.css:3467+`, and document-page
  raw colours in `pages.css:322-352`.
- **One-off spacing values** — 375 declarations in the allowlist do not match the
  4/8/16/24 spacing scale (e.g. `ui.css` `.topbar-inner` `gap: 18px`, `.masthead`
  `padding: 40px 32px 28px`, `pages.css` nav padding `7px 11px`). Matching values were
  already replaced with `--space-*`; the rest stay as known gaps until the spacing pass.
- **One-off type sizes** — 44 declarations use sizes outside `--text-*` (e.g. `16px`,
  `14.5px`, `13.5px`, `clamp(...)` headings in `ui.css`, `pages.css`). Values matching
  `--text-*` were tokenised; the rest are allowlisted so a new raw size fails the guard.
- **One-off radii** — 13 declarations use `7px`, `9px`, `16px`, `50%` (e.g.
  `pages.css:31` `.doc-card` `border-radius: 16px`, `pages.css:52` `.doc-brand .brand-mark`
  `9px`, `inline-menu.css` `7px`). Matching 4/6/8/10/12px radii are tokenised.
- **Component stylesheet defaults** — the 12 component stylesheets load with
  `media="print"` and are switched on after first frame (`index.html:142-153`, `ui.js`);
  their built-in dark/fallback defaults are kept as component fallbacks until the
  component-token pass.
- **`--font-mono` is Geist**, not a separate monospace face (`ui.css:120`); tabular
  figures are enabled on `body` (`ui.css:257-259`). This is deliberate for the current
  visual language, not a raw-value gap.

## Guard

`tests/design-tokens.test.mjs` parses every `*.css` file in the repository root, skips the
`ui.css`/`styles.css` token blocks, and fails on any raw colour, spacing, radius or
font-size value not present in `tests/design-token-allowlist.json`. The allowlist is keyed
by `file|property|value`; it also fails if an allowlist entry no longer exists (remove stale
entries when a gap is fixed).
