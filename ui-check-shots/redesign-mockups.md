# CSNL Module Picker: five redesign directions

Mockups only. Nothing in the live site or application code was changed for this document;
the screenshots below are saved in `ui-check-shots/` (excluded from the Cloudflare Pages
upload by `.assetsignore`) and were rendered from standalone plain HTML/CSS/JS with the
site's self-hosted Geist and Newsreader files.

## Data used

Real live data was read from `https://ucdcsnlmodulepicker.pages.dev` on 31 Dec 2026:
the catalogue function (69 modules, 76 listings across 5 CSNL streams) and the timetable
function (real classes for 26 CSNL modules, 54 class rows in these mockups). The plan
shown is a real Semester 1 selection of 30 credits:

- COMP41760 Artificial / Human Intelligence, 5 cr, Thu 11:00-11:50 lecture (G-08.AG), Thu 12:00-12:50 practical (L1.04-LEA)
- COMP41400 Multi-Agent Systems, 5 cr, Mon 16:00-17:50 lecture, Wed 16:00-17:50 practical (LG.06-LEA)
- COMP47750 Machine Learning w/ Python, 5 cr, Tue 09:00-09:50, Thu 10:00-10:50 (VIL-Aud, E0.08SCE)
- COMP40370 Data Mining, 5 cr, Tue 13:00-13:50, Thu 09:00-09:50, Fri 11:00-12:50, Wed 13:00-14:50
- COMP40610 Information Visualisation, 5 cr, Wed 11:00-12:50, Fri 13:00-14:50 (L0.05-LEA)
- COMP41390 Connectionist Computing, 5 cr, Wed 10:00-10:50 lecture (G-24.AG), Thu 17:00-17:50 lecture (E-H1.26SCH)

Other modules shown in stream and search surfaces include COMP47980 Generative AI: Language
Models, COMP47700 Speech and Audio, COMP47990 Machine Learning w/ Python (online), COMP47650
Deep Learning, COMP47590 Advanced Machine Learning, COMP47790 Optimisation, COMP47470 Big Data
Programming, COMP47670 Data Science in Python, COMP47460 Machine Learning (blended delivery),
COMP41740 Human-Centred Artificial Intelligence, COMP30960 Human Computer Interaction,
SOC41130 AI and Society, MIS30010 Decision Analytics, STAT40400 and EEEN40680 Intro. to
Quantum Computing.

## Verification of the mockups

All ten screens (5 directions x desktop 1440x1000 and phone 390x900) were rendered in real
Chrome at 1x, screenshotted, and checked with axe-core (WCAG 2 A/AA, 2.1 AA, best practice):

- axe violations: 0 across all 10 screens
- horizontal overflow: 0 on all 10 screens
- console errors: 0 across all 10 screens
- local fonts only; no external CSS, fonts, images or JavaScript libraries
- Material 3 roles, tonal surfaces, shape and state language rebuilt in plain HTML/CSS

## 1. Ledger

**One-line rationale:** Ledger makes the live weekly timetable the hero while keeping the
site's calm printed-sheet identity, filling the canvas with real classes, filters, rules
and the 30-credit selection.

![Ledger desktop](redesign-mockups/01-ledger-desktop.png)
![Ledger phone](redesign-mockups/01-ledger-phone.png)

## 2. Signal

**One-line rationale:** Signal turns the planner into a dark timetable operations cockpit,
with a high-density timetable matrix, live plan-health gauges and rule checks readable at a
glance.

![Signal desktop](redesign-mockups/02-signal-desktop.png)
![Signal phone](redesign-mockups/02-signal-phone.png)

## 3. Atlas

**One-line rationale:** Atlas uses a Material 3 tonal bento canvas to make streams, real
module codes, the weekly grid, credit progress and the next class feel like one explorable
map instead of separate panels.

![Atlas desktop](redesign-mockups/03-atlas-desktop.png)
![Atlas phone](redesign-mockups/03-atlas-phone.png)

## 4. Studio

**One-line rationale:** Studio is a bright student planner with chunky outlines, sticky-note
accents and a real week timeline that makes planning feel personal and quick to scan on a
phone.

![Studio desktop](redesign-mockups/04-studio-desktop.png)
![Studio phone](redesign-mockups/04-studio-phone.png)

## 5. Grid

**One-line rationale:** Grid is a Swiss-style dense matrix that puts the real timetable,
stream index, filters and rule checks on one strict grid for students who want maximum
information per screen.

![Grid desktop](redesign-mockups/05-grid-desktop.png)
![Grid phone](redesign-mockups/05-grid-phone.png)

## References and ideas

The five directions borrow interaction patterns from best-in-class calendar and timetable
tools (week matrix scanning, agenda lists, command search, plan-health summaries, compact
mobile day strips, inline rule checks) and rebuild them in the repository's own plain stack
rather than importing a UI framework. The directions pair Material 3 tonal surfaces and
state layers with editorial typography, monospace data labels, CSS timetable grids,
segmented controls, pills and floating mobile actions. Each direction was kept clearly
different in layout, tone and density: warm paper three-column (Ledger), dark cockpit
(Signal), tonal bento (Atlas), playful studio notebook (Studio) and strict Swiss matrix
(Grid).
