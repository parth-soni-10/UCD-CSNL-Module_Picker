# CSNL Module Picker — Studio design system (Material 3)

The interface is a **bright student planner**: warm cream paper, dark ink, chunky
2 px outlines, hard offset shadows with no blur, rounded 16–18 px panels, a yellow
sticky-note accent and three pastel class fills. Material 3 roles are mapped onto
the site's CSS custom properties. The approved direction is Studio (1 Jan mockup).

## Studio tokens (source of truth)

`ui.css` is loaded after `styles.css` on every page, so its token blocks are the
**effective** values. The Studio tokens live in the light `:root` block, and the
explicit dark and OS dark blocks redefine them for dark mode.

| Token group | Location | Values |
| --- | --- | --- |
| Studio palette, light | `ui.css:27-41` | `--studio-cream #f7f1e3`, `--studio-paper #fffdf7`, `--studio-ink #171919`, `--studio-yellow #f5c84c`, `--studio-yellow-ink #171919`, `--studio-yellow-soft #fbe7a5`, `--studio-blue #2454d8`, `--studio-blue-hover #1b43b6`, `--studio-blue-soft #dbe7fb`, `--studio-mint #cdebd9`, `--studio-peach #f8c9b4`, `--studio-red #a83225`, `--studio-red-soft #f9dcd4`, `--studio-green #1f6f52`, `--studio-green-soft #d9f0e2` |
| Studio outline + shadows | `ui.css:41-43` | `--studio-outline-width 2px`, `--studio-shadow 5px 5px 0 var(--studio-ink)`, `--studio-shadow-sm 3px 3px 0 var(--studio-ink)` |
| Semantic colour roles, light | `ui.css:46-67` | `--background #f7f1e3`, `--foreground #171919`, `--card #fffdf7`, `--card-foreground #171919`, `--popover #fffdf7`, `--popover-foreground #171919`, `--primary #2454d8`, `--primary-foreground #ffffff`, `--secondary #f1e8d4`, `--secondary-foreground #171919`, `--muted #eee6d5`, `--muted-foreground #55564e`, `--accent #2454d8`, `--accent-foreground #ffffff`, `--destructive #a83225`, `--destructive-foreground #ffffff`, `--border #171919`, `--input #171919`, `--ring #2454d8`, `--radius 0.625rem` |
| Legacy aliases + status colours, light | `ui.css:69-98` | `--text var(--foreground)`, `--text-2 var(--muted-foreground)`, `--text-3 var(--placeholder)`, `--placeholder #66665c`, `--border-strong #171919`, `--accent-hover #1b43b6`, `--accent-soft #dbe7fb`, `--accent-ring rgba(36,84,216,.28)`, `--danger #a83225`, `--danger-soft #f9dcd4`, `--danger-border #a83225`, `--warn #6e4a00`, `--warn-soft #fbe7a5`, `--warn-border #171919`, `--ok #1f6f52`, `--ok-soft #d9f0e2`, `--ok-border #171919` |
| Shadow / elevation | `ui.css:100-104` | `--shadow var(--studio-shadow-sm)`, `--shadow-panel var(--studio-shadow)`, `--shadow-hover var(--studio-shadow)`, `--shadow-panel-hover var(--studio-shadow)` |
| Shape scale | `ui.css:105-111` | `--radius-xs 4px`, `--radius-sm 8px`, `--radius-control 12px`, `--radius-card 16px`, `--radius-panel 18px`, `--radius-pill 999px` |
| Spacing scale | `ui.css:112-119` | `--space-1 4px`, `--space-2 8px`, `--space-3 12px`, `--space-4 16px`, `--space-5 20px`, `--space-6 24px`, `--space-7 32px` |
| Type scale | `ui.css:120-129` | `--text-xs 12px`, `--text-sm 12.5px`, `--text-md 13px`, `--text-base 14px`, `--text-lg 15px`, `--text-xl 18px`, `--text-2xl 20px`, `--text-section 22px`, `--text-stat 30px`, `--text-hero clamp(34px, 4.6vw, 58px)` |
| Icon size | `ui.css:130` | `--icon-size 16px`, used by every UI icon with a 2 px stroke |
| Motion | `ui.css:131-143` | `--motion-press 100ms`, `--motion-quick 140ms`, `--motion-fast 180ms`, `--motion-base 220ms`, `--motion-slow 280ms`, `--motion-reveal 420ms`, `--motion-count 520ms`, `--ease-out/--ease-standard cubic-bezier(0.23,1,0.32,1)`, `--ease-in-out cubic-bezier(0.77,0,0.175,1)` |
| Fonts | `ui.css:144-147` | `--font-sans` Geist, `--font-mono` Geist (same stack; tabular numbers), `--font-display` Newsreader |
| Explicit dark theme | `ui.css:230-300` | Studio dark roles: `--background #151410`, `--foreground #f6efdf`, `--card/--popover #201e19/#29261f`, `--primary/--accent #7ea6ff`, `--primary-foreground #10131c`, `--border/--input #f6efdf`, `--studio-yellow-ink #151410`, `--nav-bg #11100d`, `--card-edge #fff7e6`, `--card-top-edge inset 0 1px 0 var(--card-edge)`, `--studio-shadow` stays `5px 5px 0 var(--studio-ink)` |
| OS dark preference (no-JS/document pages) | `ui.css:303-374` | Mirrors the explicit dark Studio roles under `@media (prefers-color-scheme: dark) :root:not([data-theme])` |

The page `<meta name="theme-color">` values in every HTML page are `#f7f1e3`
(light) and `#151410` (dark), matching `--background` in both themes. The web
manifest uses `#151410` for `background_color` and `theme_color`.

### Material 3 role mapping

| Material 3 role | Site token |
| --- | --- |
| Primary / on-primary | `--primary` / `--primary-foreground` (alias `--accent` / `--accent-foreground`, Studio blue) |
| Secondary / on-secondary-container | `--studio-yellow` / `--studio-yellow-ink` (sticky-note accents, credit ring; dark ink stays dark on yellow in both themes) |
| Surface / on-surface | `--card` / `--foreground` (alias `--surface` / `--text`) |
| Surface container / surface variant | `--background`, `--secondary`, `--muted` (aliases `--bg`, `--surface-2`, `--surface-3`) |
| Outline / outline variant | `--studio-outline-width` with `--studio-ink`; aliases `--border`, `--border-strong`, `--input` |
| Class fills | `--studio-blue-soft` (lecture), `--studio-mint` and `--studio-peach` (practical) |
| Error / on-error | `--destructive` / `--destructive-foreground` (alias `--danger`) |
| Focus ring | `--ring` |
| Elevation | `--studio-shadow` for panels, `--studio-shadow-sm` for controls and small cards |
| Shape scale | `--radius-xs` through `--radius-panel`, `--radius-pill` |
| Type scale | `--text-xs` through `--text-hero` + `--font-display` for headings |
| Spacing | `--space-1` through `--space-7` |
| Motion | `--motion-*`, `--ease-out`, `--ease-standard`, `--ease-in-out` |

## Rules the code follows (keep these)

1. **Studio look**: warm cream page, paper cards, 2 px ink outlines, hard offset
   shadows with no blur, rounded 16–18 px panels and a yellow sticky accent.
   In dark mode the page stays warm near-black, the topbar steps one shade
   darker, cards gain a thin light top edge, and yellow accents use dark ink.
2. **One primary action colour**: Studio blue (`--primary` / `--accent`) for the
   Build plan button, Find my best plan and the phone sticky button; yellow is a
   sticky-note accent, not the main button fill.
3. **Class fills are semantic**: lectures use `--studio-blue-soft`; practicals use
   `--studio-mint` or `--studio-peach`; clashes keep the red error roles.
4. **Two typefaces only**: Newsreader for display headings and Geist for body,
   UI, codes, times and counts. Neutral text uses three shades: `--text`,
   `--text-2` and `--text-3` (mapped to `--placeholder`).
5. **Tokens over raw values** for colour, spacing, radius, font-size and icon size
   outside the token layer. Icons use `--icon-size` (16 px) and a 2 px stroke.
   This is enforced by `tests/design-tokens.test.mjs`; existing known gaps are
   listed in `tests/design-token-allowlist.json`. No raw hex value is added to
   pages or component rules.
6. **Accessibility**: body text uses `--foreground` on `--background`/`--card`;
   muted text is `--muted-foreground`; focus is always visible via `:focus-visible`
   and `--ring`; phone/tablet targets are at least 44 px
   (`csnl-core.test.mjs` tap-target test); motion respects `prefers-reduced-motion`.
7. **No inline styles** on pages; components are styled from stylesheets only
   (CSP `style-src 'self'` in `_headers`).
8. **Themes**: explicit `data-theme="dark"` and OS dark both use the Studio dark
   roles; the default is light (`ui.css` tokens, `ui.js`).
9. **Print**: `@media print` keeps white paper and hides interactive chrome,
   including the Studio topbar, utility strip, view switch and sticky phone button.

## Known gaps (allowlisted in `tests/design-token-allowlist.json`)

- **Shadowed legacy token layer** — `styles.css` still defines an older blue token
  set that `ui.css` overrides because it loads later. No live page loses the
  effective Studio values; the duplicate layer should be deleted in a later cleanup.
- **Raw colours outside the token layer** — colour declarations are guarded to
  zero allowlist entries; if a legacy component file still has a raw colour it is
  fixed with a token. The colour allowlist must stay empty.
- **One-off spacing, type and radii** — remaining declarations outside the
  `--space-*`, `--text-*` and `--radius-*` scales are listed in the allowlist.
  New Studio rules use tokens only; the allowlist fails on stale entries.
- **Component stylesheet defaults** — the deferred component stylesheets keep
  their built-in defaults until their token pass; the Studio layer overrides the
  visible surfaces with site tokens.
- **`--font-mono` is Geist**, not a separate monospace face (`ui.css`); tabular
  figures are enabled on `body`. This is deliberate for the current visual
  language, not a raw-value gap.

## Guard

`tests/design-tokens.test.mjs` checks that `ui.css` defines the Material 3 roles
and the Studio palette/outline/shadow tokens, and that `DESIGN.md` names them. It
parses every `*.css` file in the repository root, skips the token blocks, and fails
on any raw colour, spacing, radius or font-size value not present in
`tests/design-token-allowlist.json`. `tests/redesign.test.mjs` guards the Studio
markup and the outline/shadow art direction.
