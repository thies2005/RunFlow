# RunFlow Comprehensive Athlete Workflow, UI/UX, Analytics & Architecture Audit — 2026-12-18 / 2026-12-19

**Baseline commit:** `8d48a3dd6ebd2703df5ca464ed609fd34ebe82db` (`origin/master`)
**Branch:** `audit/athlete-workflows-2026-12-18`
**Companion documents:**
- [Defect ledger (41 Web findings + 1 Android finding = 42 total)](findings.md)
- [Architecture & local performance benchmark (1k / 5k / 10k rows)](performance.md)
- [Android static audit & JVM verification](android.md)
- [Route measurements and focused accessibility results](browser-results.md)
- [Visual evidence & before/after screenshots](screenshots/)
- Reusable browser E2E harness: [`Web/scripts/athlete-e2e.cjs`](../../../Web/scripts/athlete-e2e.cjs)

---

## 1. Executive summary

### Release assessment

The tested Web journeys are suitable for a wider pilot. Keep production sign-off open for device testing, cross-browser accessibility and recovery after partial writes. The most consequential failures were routine actions. A valid manual run returned 400, an earlier login could silently give the next athlete's consent, and Web account deletion could never satisfy its API. The production worker also retained personalized HTML locally.

The [ledger](findings.md) groups the changes into 42 findings, including issues found during review. It separates reproducible implementation errors from choices about physiology. The branch addresses all 15 identified P1s. None was rated P0.

### What still gets in the way

- The home dashboard moves as cards load. Its observed layout-shift sum reached 0.372. Weekly completion also takes a trip through an editor.
- Activity-heavy athletes can see server totals next to client-derived charts using only 500 activities. The coverage difference needs to be visible.
- A saved diary change can outlive a failed assistant message. A brand new request can repeat a prior write. There is no claim of exactly-once processing across crashes.
- Offline behavior is a recovery screen. Offline editing, Redis failover, process restarts and installed-worker upgrades need dedicated validation. The synthetic user had no linked provider account. Local background scans logged missing Strava credentials, so the HTTP sweep alone does not establish background success. The local server fell back to in-memory rate limiting. Parallel browser runs triggered a 429 with no health deletion until successful retry.
- Native testing reached the location filter on a JVM. Room migration, Health Connect revocation, actual recording and TalkBack remain release risks.

### Top ten improvements ranked by user impact and effort

| Rank | Improvement | Category | User impact | Effort |
|---:|---|---|---|---|
| 1 | Reserve async card/chart heights on Dashboard & Analytics (cut shift sum from `0.372` / `0.158` toward `< 0.1`) | Performance / UX | High | Low |
| 2 | Extend the verified foreground/button color separation to secondary surfaces | Accessibility / Design system | High | Low–Medium |
| 3 | Use reliable icons in Studio week headers and fit completion pills on tablets | UI/UX polish | Medium–High | Low |
| 4 | Label client-derived Analytics chart coverage (500-activity cap) or move long-range aggregations server-side | Data trust / Performance | High | Medium |
| 5 | Execute full Android device/emulator QA matrix (Room migration, Health Connect, GPS foreground recovery, TalkBack) | Cross-platform reliability | High | Medium |
| 6 | Check banners and dialogs with a software keyboard and 200% text scaling | Accessibility / Mobile UX | Medium | Low |
| 7 | Persist idempotency keys with AI Coach write receipts and unify chat message + tool write commit boundaries | Reliability | Medium–High | Medium |
| 8 | Add explicit unit-system & timezone indicator / preference sync across Dashboard, Calendar, Health, and Android | Coherence / Trust | Medium | Medium |
| 9 | Persist explicit combined daily training load alongside ATL/CTL closes to simplify replay | Architecture / Math | Medium | Medium |
| 10 | Profile and code-split Analytics chart transforms (`701 ms` long tasks at 10k rows) and virtualize long calendar ranges | Performance | Medium | Medium–High |

---

## 2. Audit coverage

### Coverage matrix against the five prior QA reports

| Area / Feature | Prior reports | Coverage before this audit | This audit's coverage & evidence | Status |
|---|---|---|---|---|
| Strava & Intervals.icu sync, webhook, workout push | `sync-and-planning-audit.md` | Deeply audited & remediated | Not duplicated; verified integration test suite (57 tests) still passes | Covered (prior + regression) |
| Planning engine core, rebalance, undo | `sync-and-planning-audit.md`, `2026-12-04` roadmap | Audited in backend & plan engine | Tested planned-fitness projections, unlinked manual completions, race-day decay, CSV import confirmation | Extended & fixed (`MA02`, `MA03`, `FI01`) |
| Auth, registration, password reset, email verification | `2026-10-31` report (F15/F16) | Surface UI & placeholder audit | Full browser + local SMTP + PostgreSQL E2E: stale `pendingConsent`, password policy mismatch, verification modal accessibility | Audited & fixed (`AC01`, `AC04`, `AC05`) |
| Privacy, GDPR consent withdrawal, account deletion | Untested end-to-end | Untested in browser + DB | Browser and DB withdrawal, erasure and cleanup. Component and route tests for account switching | Newly audited & fixed (`AC01–AC03`) |
| Manual activity creation, deduplication, error recovery | Partially audited | Unit tests only; live form broken | Browser and DB for trail run, double click and 503 retry. Component tests for five activities | Newly audited & fixed (`AT01–AT03`) |
| Gear & component mileage tracking | Untested | Untested | Route & unit tests: wear flooring (`699/700`), retirement, primary selection, component ownership | Newly audited & fixed (`AT04`) |
| File import/export (FIT, GPX, TCX, ZWO, CSV, MyWhoosh local) | Mentioned in `2026-12-04` (F10) | Foundations only; no round-trip/malformed testing | Independent FIT encoder/CRC, 20 MB+1 limits, malformed TCX/GPX/ZWO, local MyWhoosh XML parser (zero network calls) | Newly audited & fixed (`FI01–FI05`) |
| Analytics & sports-science math (CTL/ATL/TSB, VDOT, VO2max, NP, zones) | `2026-10-31` (F03/F08) | Visual discrepancies noted | Independent deterministic reference math (`athleteMath.test.ts`, `athleteRoutes.test.ts`), sparse/DST/missing-FTP edge cases | Newly audited & fixed (`MA01–MA05`) |
| Health, morning check-in, readiness, nutrition, supplements, reminders | `2026-10-31` (F11/F21) | Prior layout and weight logging | Live multi-tab concurrent readiness edits in PostgreSQL, partial-data qualification, OpenFoodFacts units, fractional servings, copy/edit/validation | Newly audited & fixed (`HE01–HE05`) |
| AI Coach, BYOK settings, streaming, tool writes, MCP hints | `2026-10-31` (F05/F13), `2026-12-04` (F04/F07) | Auth/autofill & proposal contracts | Mocked provider streaming/EOF/save failure, privacy plan-access gating, BYOK endpoint-change key protection, meal/water intent & dedupe guards, Studio fake buttons, MCP safety hints | Newly audited & fixed (`AI01–AI07`) |
| Responsive UI/UX, themes, 200% zoom, WCAG 2.2 AA | `2026-10-31` + `STATUS.md` | Partial desktop/mobile check | 300-combination automated Chromium matrix (25 URL cases × 6 viewports × 2 themes) + `axe-core` WCAG 2.2 AA scan (light + dark) + visual screenshot review | Newly audited & fixed (`UX01–UX07`) |
| PWA service worker, offline cache privacy, reconnection | Untested | Untested | Production `sw.js` Cache Storage audit, API `503` offline, `/offline.html` fallback, `reloadOnOnline: false` recovery | Newly audited & fixed (`PW01`) |
| Performance & large activity histories (1k / 5k / 10k rows) | Untested | Untested | Reproducible loopback PostgreSQL 15.20 + Chromium 156 benchmark (`performance.md`) + duplicate settings request fix | Newly audited & fixed (`PF01`) |
| Android native app (Compose, Room, GPS, Health Connect) | `2026-12-04` cross-platform plan | Older revision source review | Bounded static audit against `8d48a3dd` + standalone JVM GPS and training load tests (22/22) | Static + JVM only (`AND-01`), device blocked |

### Routes inspected in the 300-cell browser sweep
25 URL cases × 6 viewports (`1920×1080`, `1366×768`, `768×1024`, `390×844`, `360×800`, and `683×384` representing 200% zoom of `1366×768`) × 2 themes (`light`, `dark`):
`/`, `/activities`, `/activity/[id]/analysis`, `/analytics`, `/calendar`, `/calendar-preview`, `/plan`, `/plan-advanced`, `/plan-advanced/[goalId]`, `/plan-generator`, `/onboarding`, `/chat`, `/health`, `/settings`, `/settings?tab=hr-zones`, `/settings?tab=gear`, `/settings?tab=connections`, `/settings?tab=app-settings`, `/support`, `/api-docs`, `/terms`, `/privacy`, `/impressum`, `/mcp/authorize`, `/~offline` (plus `/login` and `/register` in interactive flows).

The baseline covers 21 page templates plus four settings variants. The four remaining page templates were exercised separately. The desktop and mobile layouts were inspected through screenshots and selected interactions. Dark captures reused the corresponding loaded light document. The 683×384 viewport tests reflow. A separate Chromium extension used chrome.tabs.setZoom(2) at 1366×768 for a real dashboard zoom check. Browser screenshots use synthetic data only.

| Additional journey | Observed behavior and persistence evidence |
|---|---|
| /register and /login | Local SMTP sink received signup and recovery codes. A second new account had four grants after signup and a single named verification dialog. Password reset and subsequent login succeeded. Database tokenVersion advanced to 1. |
| First plan | Skip external sync, Intermediate, three runs per week, winter 5K, start Dec 21 and race Feb 12. Browser returned 201. PostgreSQL held 24 workouts from Dec 22 through Feb 12. An empty dashboard displayed missing metrics as dashes. |
| Returning athlete | Complete → prechecked editor → Save returned 200. The weekly count rose from 4/6 to 5/6 and isCompleted was true. Enter opened the calendar TEMPO drawer. [Move to Dec 20](screenshots/moved.png) returned 200, with the original 68 TSS and new noon date in PostgreSQL. This fixture used the legacy revision mode. |
| Profile and health | 70 kg rendered as 154.32 lb. Saving 160 lb persisted 72.5747792 kg and reloaded as 160. Energy 4 alone produced 75/100 with partial confidence. Separate tabs added sleep quality 4 and HRV 38.74 concurrently. Both returned 201 and stored the two ratings with 38.7 ms. Back and forward returned to settings and health. A new one-pill supplement and its taken log survived the write. |
| Privacy | The local JSON download contained 4,660 bytes. [Active grant](screenshots/grant.png) and [withdrawn state](screenshots/withdrawn.png) match the latest consent rows. After withdrawal the account-management link allowed deletion without a fresh health grant. |
| /admin/login and /admin | Local admin authentication and logout returned 200. Opened dashboard, users, analytics, workout templates, AI settings, feedback queue, performance, audit trail, migration and backups read-only. No backup restore, migration, provider or user changes. |
| Redirects and boundaries | /plan and /calendar-preview resolved to /calendar. /plan-advanced opened the active goal. /mcp/authorize showed the invalid-request state without a grant. The 25 cases are page URLs, excluding API-only handlers. |

New in this branch are the static fallback, consent failure recovery, account-bound destructive confirmations, corrected diary receipts and the E2E harness. No prior-browser evidence was assumed for cases described as untested. The historical comparison uses [sync](../sync-and-planning-audit.md), [October design](../product-design-audit-2026-10-31/REPORT.md), [October remediation](../web-audit-remediation-2026-10-31/STATUS.md), [December roadmap](../runflow-web-audit-and-roadmap-2026-12-04.md) and [cross-platform plan](../runflow-cross-platform-implementation-plan-2026-12-04.md).

### Explicitly unverified or blocked scenarios
- The sweep verifies entry states. It does not cover every modal, keyboard sequence, chart tooltip, drawer, form or save/reset combination. Unverified browser journeys include multiple active plans and triathlon blocks, full structured copy/export/undo, missed-plan rebalance, stream-rich maps and laps, activity restoration and recalculation, all notification/language/timezone settings, recovery of unsaved Studio edits and time-based session expiry.
- Mocked tests cover subsets of diary edits, hydration, reminders, provider controls, SSE, history and plan proposals. No end-to-end live coaching quality or Android/MCP action parity verdict. Testing did not establish all custom-food, macro-target, energy-balance, cancellation, undo or repeated-request cases.
- No full same-athlete numeric reconciliation across every Web and Android view, monthly/yearly records, sport filters, distance/elevation conversions or all timezone boundaries. Cross-surface checks focused on shared projection, power and readiness fixtures.
- Matrix logs recorded 156 TypeErrors and six additional Error events on Connections. Blocking service workers in the harness produced the next-pwa waiting-property error. A worker-enabled direct visit isolated the separate Connections hydration mismatch (UX07). The matrix retained error names only, so attribution for every TypeError remains uncertain.
- **Android Gradle build/lint/instrumentation & device QA**: Blocked by missing Android SDK (`ANDROID_HOME` / `sdk.dir`), emulator, and physical hardware. No APK/AAB was built and no rendered Android UI was verified.
- **External live third-party APIs**: No calls were made to production Strava, Intervals.icu, OpenAI/Anthropic/Gemini paid endpoints, OpenFoodFacts live servers (mocked in tests), or MyWhoosh domains (strictly forbidden by `AGENTS.md`).
- **Multi-instance / production infrastructure**: Redis failover, distributed rate limiting, background worker crashes mid-job, and real SMTP deliverability were not exercised.
- **Field Core Web Vitals & assistive technology**: Lab measurements only (single observation per cell on shared Linux host; no INP field data, no NVDA/VoiceOver/TalkBack screen-reader sessions).

---

## 3. What works correctly

Verified directly against local PostgreSQL 15.20, production Next.js 15.5.29, Chromium 156, and automated test suites:

- **Zero horizontal overflow across all 300 viewport/route/theme combinations**: Every tested route stayed at `scrollWidth - innerWidth === 0` from `360×800` through `1920×1080` and 200% zoom (`683×384`).
- **No recorded API 4xx/5xx responses across the 25-route authenticated sweep** when backed by realistic seeded athlete data (`seed-design-qa.ts` + 18–22 activities, 14 planned workouts, 30 days of health/readiness logs).
- **Automated accessibility checks**: Re-running `axe-core` (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`) on the rebuilt app across `/`, `/activities`, `/analytics`, `/calendar`, `/chat`, `/health`, `/onboarding`, `/plan-generator`, and `/settings` returned **0 violations and 0 unnamed buttons** on all 9 routes in light mode, and **0 unnamed buttons** on all 9 routes in dark mode.
- **End-to-end consent, registration, recovery, withdrawal, and erasure**:
  - Stale `pendingConsent` in `localStorage` no longer leaks consents to the next signed-in athlete (verified via PostgreSQL `UserConsent` counts).
  - Concurrent readiness updates from two browser tabs (`sleepQuality` and `hrv` in parallel) both persisted cleanly in `daily_readiness_records` without overwriting prior `energy` values.
  - Withdrawing `HEALTH_DATA` consent removed the test athlete's readiness and supplement records in PostgreSQL while leaving other accounts untouched.
  - Cancelling account deletion preserves data; confirming deletion removes the target user, signs them out, and leaves peer accounts intact.
- **Manual activity entry & resilience**: Creating a trail run (`5.25 km`, `31 min`, `145 bpm`) with double-click protection persisted exactly **one** PostgreSQL row (`type: 'RUN'`, `sportType: 'TRAIL_RUN'`, `distance: 5250`, `movingTime: 1860`, `averageHr: 145`) and survived reload. Intercepting `/api/activities` with `503` showed a `Retry` state instead of `"No activities yet"`, and recovered cleanly once the intercept was removed.
- **Activity management and session loss**. Switched to Rides, All and Manual, selected the synthetic trail entry, cancelled deletion, verified its ID in PostgreSQL, opened detail and [analysis](screenshots/analysis.png) (5:54/km and explicit missing stream state), returned and confirmed deletion. The database no longer held that ID. A title-only draft dialog did not reopen after refresh. No durable draft recovery is promised. Clearing cookies and refreshing redirected to login.
- **Production PWA cache isolation & offline recovery**: With `sw.js` active, neither `/` nor `/~offline` was stored in Cache Storage; offline `/api/user/consent` returned `503`; navigating to `/calendar` offline displayed the static PII-free `/offline.html`; reconnecting and clicking `Try again` returned cleanly to `/calendar` with `"Status & Rebalance"` visible.
- **File parsing & export fidelity**: Independent FIT CRC-16 validation, 20 MB+1 boundary rejection, malformed TCX/GPX/ZWO rejection, CSV round-trips, and local-only MyWhoosh XML parsing all pass in `fileFidelity.test.ts`, `csv-parser.test.ts`, `zwo-export.test.ts`, and `parser.test.ts`.
- **Training math & query efficiency**: Independent deterministic convolution checks for CTL/ATL/TSB (including sparse histories and repeated DST hours), brute-force Normalized Power and peak-power verification, Runalyze historical lookback anchoring, and single-request `/api/settings/update-vdot` sharing on `/analytics` all pass.
- **Android GPS date-line filtering**: Standalone JVM JUnit 4 harness verified 16/16 tests in `LocationFilterTest`, including ±180° crossings in both directions and post-gap re-anchoring. Six additional JVM training-load tests passed. The [zone-only estimator comparison](android.md#local-math-comparison) found a methodology difference (15 Web vs 7.87 Android).

---

## 4. Confirmed bugs

All **42 confirmed defects** (15 P1, 25 P2, 2 P3; 0 P0) — including exact `file:line` references, reproduction steps, expected vs. actual behavior, root cause, user impact, fix, and regression strategy — are documented in full in:
- **[`docs/qa/athlete-2026-12-18/findings.md`](findings.md)** (41 Web findings across Identity/PWA, Activities/Files/Gear, Fitness/Health/Nutrition, AI Coach/MCP, and UI/UX/Performance)
- **[`docs/qa/athlete-2026-12-18/android.md`](android.md)** (`AND-01` P2: GPS anti-meridian date-line spike rejection)

### Summary by domain and severity

| Domain | P0 | P1 | P2 | P3 | IDs |
|---|---:|---:|---:|---:|---|
| Identity, data rights & PWA | 0 | 4 | 3 | 0 | `AC01–AC06`, `PW01` |
| Activities, files & gear | 0 | 3 | 6 | 0 | `AT01–AT04`, `FI01–FI05` |
| Fitness, analytics, health & nutrition | 0 | 4 | 6 | 0 | `MA01–MA05`, `HE01–HE05` |
| AI Coach, BYOK & MCP | 0 | 4 | 3 | 0 | `AI01–AI07` |
| Interaction, accessibility & perf | 0 | 0 | 6 | 2 | `UX01–UX07`, `PF01` |
| Android (static + JVM) | 0 | 0 | 1 | 0 | `AND-01` |
| **Total** | **0** | **15** | **25** | **2** | **42 findings (all fixed)** |

### Mathematical bugs vs. scientific assumptions & methodology improvements
Per audit guidelines, we explicitly separated **implementation defects** (fixed in this branch) from **modeling assumptions / methodology trade-offs** (left intact and documented):

- **Confirmed mathematical bugs (fixed):**
  - `MA01`: Replacing a recorded zero with planned load and overwriting same-day sessions on repeated DST timestamps. Sparse rest-day decay was also checked.
  - `MA02`: Dropping unlinked completed workouts from planned-fitness replay, double-counting linked activities, erasing today's pending load on a zero close row, and omitting swim/strength from summed sport columns.
  - `MA03`: Treating 100% FTP structured power targets as ~56.3 TSS instead of 100 TSS when athlete FTP wasn't forwarded.
  - `MA04`: Anchoring historical VO2max/Marathon Shape lookbacks to "today" instead of the historical week date and mixing pace vs. HR calibration factors.
  - `MA05`: Computing Normalized Power/peak power by sample count rather than timestamps, substituting default body mass when weight is unknown, and misclassifying power samples at exact integer zone boundaries.
  - `HE04–HE05`: OpenFoodFacts kJ-to-kcal / gram-to-mg sodium conversions and zero-serving fallback coercion.
- **Scientific assumptions & methodology choices (not bugs; future enhancements):**
  - Banister exponential time constants (`CTL = 42 days`, `ATL = 7 days`) are common defaults. Customizable athlete-specific decay constants would be a feature request.
  - Combining running TRIMP/rTSS, cycling TSS, swimming, and strength into a single composite CTL assumes 1:1 physiological equivalence across modalities; exposing per-sport scaling weights or provenance badges is a methodology improvement.
  - Readiness composite weighting and the `< 65` adaptation threshold are heuristic; qualifying partial-data scores (`HE01–HE02`) addresses honesty without inventing new physiology weights.
  - Jack Daniels VDOT tables and Runalyze Marathon Shape penalty curves rely on steady-state aerobic assumptions that naturally degrade for trail/ultra elevation or uncalibrated optical HR.

---

## 5. UI/UX and accessibility

### Visual observations from rendered screenshots

| Screenshot | Viewport / Theme | Specific visual observation | Disposition |
|---|---|---|---|
| [1366-3-dark.png](screenshots/1366-3-dark.png) | 1366×768 Dark (`/analytics`) | KPI cards (`24 CTL`, `182.8 km`, `60.9 km`, `20.4 hrs`), readable Multi-Sport PMC chart and race marker line. | Confirmed strength |
| [1920-4-dark.png](screenshots/1920-4-dark.png) | 1920×1080 Dark (`/calendar`) | Clean weekly agenda and summary strip; on ultra-wide screens activity pills sit left-aligned with large empty right-hand space; muted `TRIMP` text was dim (improved via `UX03`). | Fixed (`UX03`) + layout polish suggestion |
| [360-0-light.png](screenshots/360-0-light.png) | 360×800 Light (`/`) | Zero overflow and clear hierarchy, but narrow 2-column KPI headers truncate (`"Race countd..."`, `"Run fitne..."`) next to inline badges (`Active`, `13% shape`). | Usability recommendation (allow short labels or stacked badge on `< 380px`) |
| [390-12-light.png](screenshots/390-12-light.png) | 390×844 Light (`/health`) | Clear tab bar (`Today`, `Trends & Body`, `Insights`), actionable fueling card, well-spaced 2×2 `Quick log` grid. | Confirmed strength |
| [768-8-light.png](screenshots/768-8-light.png) | 768×1024 Light (`/plan-advanced/[goalId]`) | Three visible tablet polish defects: (1) `"Current plan week 6"` pointer line passes through its own label; (2) missing-glyph boxes (`▯`) appear where emoji icons render on Linux without emoji fonts; (3) `"Week 6"` wraps onto 2 lines and the completed/planned pill wraps awkwardly. | [The new marker label](screenshots/timeline.png) has an opaque backing. Icons and pill wrapping remain follow-ups. |
| [zoom.png](screenshots/zoom.png) | 683×384 (200% zoom) Light (`/`) | Page reflows cleanly without horizontal scroll, but the fixed cookie notice overlaps the mobile bottom navigation tabs (`Calendar`, `Analytics`, `Health`, `Coach`) until dismissed. | [200% zoom retest](screenshots/zoom-after.png) and [683 px check](screenshots/reflow.png) show all tabs clear |
| [firstgoal.png](screenshots/firstgoal.png) | 360×800 Light (`/onboarding`) | `"Step 5 of 5"` wraps the trailing `"5"` onto a second line next to `"Previous Step"`; `"Intermediate"` nearly touches its button border. | Step count now stays together and header can wrap. |
| [password.png](screenshots/password.png) → [pwd-after.png](screenshots/pwd-after.png) | 1366×768 → 360×800 Light (`/register`) | Before: 9-char password showed `"At least 8 characters — met"` then failed with server `"must be at least 12 characters"`. After: shows `"At least 12 characters — needed"` and keeps `Create Account` disabled until valid. | Fixed (`AC05`) |
| [verified-after.png](screenshots/verified-after.png) | 360×800 Light (`/register` verification modal) | Named six-character inputs work, but on short viewports the modal top text (`"We sent a 6-character code to"`) sits flush against the top edge, and the disabled `Verify` button has low visual clarity. | Usability recommendation (add `my-auto max-h-[90dvh] overflow-y-auto` centering) |
| [failed.png](screenshots/failed.png) → [manual-saved.png](screenshots/manual-saved.png) | 360×800 → 390×844 Light (`/activities`) | Before: 503 failure rendered `"No activities yet"` and 16 px checkboxes. After: explicit `Retry` error state, 24 px selection targets, and newly logged manual trail run (`5.3 km`, `31:00`, `145 bpm`) persisted cleanly. | Fixed (`AT01`, `AT03`, `UX01`) |
| [privacy.png](screenshots/privacy.png) | 360×800 Light (`/settings?tab=app-settings`) | Before: active `HEALTH_DATA` consent showed `"Withdrawn"` with no revocation action. After: displays live scoped grant status and working account-bound withdrawal flow. | Fixed (`AC02`, `AC03`) |
| [offline.png](screenshots/offline.png) | Desktop Light (offline `/calendar`) | Clean static `/offline.html` fallback with zero PII and working `Try again` recovery to `/calendar`. | Fixed (`PW01`) |

### Accessibility findings (WCAG 2.2 AA)
- **Light mode (post-fix, verified via `axe-core`):** **0 violations** and **0 unnamed buttons** across all 9 audited routes (`/`, `/activities`, `/analytics`, `/calendar`, `/chat`, `/health`, `/onboarding`, `/plan-generator`, `/settings`). Fixes covered `UX01` (24 px activity selection targets, consistent accessible names, mobile `Prompts` button naming), `UX02` (removing nested interactive buttons in `WeeklyView` draggable pills and revealing `.FIT`/`.ZWO` exports on focus/touch), `UX03` (light-mode contrast on `WorkoutScheduleCard` badges/adaptation banner, `WeeklyView` activity chips/load badges, and `SyncPlatformSelector`), `AC04` (native `<dialog>` focus containment on `ReconsentBanner`), and `AC06` (labeling the tracking toggle in `BiometricsSubPage`).
- The first dark-mode scan flagged one fatigued TSB value and five settings elements. The orange text contrast measured 3.38:1 and white-on-cyan controls 2.1:1. The affected text now uses a separate foreground token and buttons use the primary button pair. Retain the numeric value and status alongside colors. Keep other chart legends and keyboard alternatives in the manual accessibility backlog.
- Automated results apply to the sampled states and tags. They do not certify WCAG conformance.

## 6. Architecture and performance

Full reproducible methodology, 12-cell benchmark table (1,000 / 5,000 / 10,000 synthetic activities across `/`, `/activities`, `/analytics`, `/calendar`), and ranked architectural priorities are in **[`docs/qa/athlete-2026-12-18/performance.md`](performance.md)**.

### Key measured takeaways (Chromium 156, 1366×768, PostgreSQL 15.20, production Next.js 15.5.29)
- **Scaling behavior**: Virtualized `/activities` stayed flat from 1k to 10k rows (`LCP 871–945 ms`, `0` layout shift, `5–6 MiB` JS heap, `43–56` SQL calls). `/calendar` remained fast (`LCP 492–548 ms`, `4.3–6.5 ms` SQL time).
- **Hotspots**:
  - **Dashboard (`/`)**: Highest cumulative layout-shift sum (`0.372` across all sizes) and largest route bundle (`405 kB` first-load JS).
  - **Analytics (`/analytics`)**: Highest JS heap (`17 MiB`), largest cumulative long-task duration (`608 → 701 ms`), highest LCP (`1,439 → 1,586 ms`), SQL execution time more than doubled from 1k to 10k (`16.9 → 39.7 ms`), and client fetch caps at 500 activities (`useAnalyticsPageData.ts:33`).
- **Implemented quick win (`PF01`)**: Aligned `/api/settings/update-vdot` query keys between `UnitProvider` and `useAnalyticsPageData`, eliminating duplicate settings fetches on cold `/analytics` loads (verified in `athlete-e2e.cjs`).

---

## 7. Implementation summary

The implementation covers 42 findings, retaining the existing navigation and training engine.
- **Identity, consent & PWA**: Removed cross-account `PendingConsentHandler` / `localStorage` replay; bound consent withdrawal and account deletion confirmations to the opening user ID; unified 12-char password policy; hardened `ReconsentBanner` as a focus-contained dialog with retry; moved PWA offline fallback to static PII-free `Web/public/offline.html`, disabled `cacheStartUrl`/`reloadOnOnline`, and evicted legacy `start-url` caches.
- **Activities, files & gear**: Fixed manual activity form typing/ISO timestamps/trail-treadmill subtypes, transactional duplicate detection, 503 retry state, gear wear flooring; hardened FIT CRC/boundaries/export, GPX/TCX validation, ZWO interval rest & local MyWhoosh XML parsing (offline file-only, zero network access), and CSV boolean confirmation & literal key preservation.
- **Fitness, analytics, health & nutrition**: Fixed sparse/DST CTL/ATL decay, planned-fitness replay of unlinked manual workouts & race-day decay, structured % FTP TSS, historical Runalyze lookback anchoring, timestamp-based NP/peaks & exact zone boundaries; fixed single-field morning check-in patching, partial-readiness qualification, measured-zero REST handling, daily health/reminder validation, OpenFoodFacts kJ/sodium conversions, and fractional serving snapshots.
- **AI Coach & MCP**: Enforced plan-access privacy gating in chat/feedback context, blocked silent BYOK secret carryover on endpoint changes, tightened meal/water write-intent and per-request deduplication guards, accurate water-cap receipts, persisted both turns with incomplete-stream warnings, removed fictitious Studio save/new actions, and corrected MCP tool safety hints.
- **UI/UX, accessibility & Android**: Fixed touch targets, accessible names, nested interactive calendar controls, light-mode contrast across Dashboard/Calendar/Onboarding, duplicate Analytics settings requests, and Android GPS anti-meridian longitude wrapping (`LocationFilter.kt`).

### Regression tests added/updated
- **Reusable browser E2E harness:** `Web/scripts/athlete-e2e.cjs` (runs against local seeded PostgreSQL + production HTTPS server + Chromium, testing consent isolation, 503 recovery, Analytics single-fetch, mobile Prompts naming, privacy withdrawal cancellation, manual trail run double-click + DB assertion, and live Service Worker cache privacy + offline `/calendar` fallback + online recovery).
- **New automated test suites:**
  - `Web/src/lib/metrics/__tests__/athleteMath.test.ts` (independent reference convolution, DST, NP, zones, Runalyze)
  - `Web/src/lib/metrics/__tests__/athleteRoutes.test.ts` (planned-fitness & analytics history routes)
  - `Web/src/lib/activities/__tests__/fileFidelity.test.ts` (FIT encoder/CRC, 20 MB+1, GPX/TCX/ZWO fidelity)
  - `Web/src/components/__tests__/AthleteForms.test.tsx` (registration, manual activity, account-switch confirmation isolation)
  - `Web/src/components/__tests__/HealthEntries.test.tsx` (partial check-in, zero REST score, fractional nutrition)
  - `Web/src/app/api/health/__tests__/athleteEntries.test.ts` (OpenFoodFacts units, validation, copy/reminders)
  - `Web/src/app/api/ai/settings/__tests__/route.test.ts` (BYOK endpoint change secret guard)
  - `Web/src/app/api/gear/__tests__/route.test.ts` (wear flooring, retirement, ownership)
- **Extended existing suites:** `activities`, `activities/[id]`, `ai/chat`, `auth/register`, `auth/reset-password`, `csv/import`, `settings/update-vdot`, `user/consent`, `user/delete`, `mcp`, `calendar`, `AiChatPanel`, `AiChatComposer`, `AiSettingsModal`, `HandoffAndVirtualization`, `BiometricsSubPage`, `context-builder`, `tools`, `plannedTss`, `mywhoosh/parser`, `csv-parser`, `zwo-export`, `authCacheEviction`, and `LocationFilterTest.kt` plus `TrainingLoadExtendedTest.kt`.

---

## 8. Verification record

### Environment
- **Node.js:** `v24.24.0`
- **Next.js:** `15.5.29` (production build)
- **Database:** Disposable local PostgreSQL `15.20` (`runflow_qa` on `127.0.0.1:55321`)
- **Browser / Automation:** Chromium `156.0.8078.149` + Playwright `1.66.1` + `axe-core`
- **JDK:** OpenJDK `17.0.21` (Android SDK not installed locally)

### Exact verification results (post-final-edit)

| Check | Command | Outcome | Evidence / Notes |
|---|---|---|---|
| Whitespace / patch hygiene | `git diff --check` | **PASS (0)** | Clean across all modified & new files |
| Web lint | `cd Web && npm run lint` | **PASS (0)** | 138 warnings, 0 errors |
| Web typecheck | `cd Web && npx tsc --noEmit` | **PASS (0)** | 0 errors |
| Web unit & component tests | `cd Web && npm test -- --maxWorkers=2` | **PASS (0)** | **235/235 suites, 2,416/2,416 tests passed** Jest warned that a worker was force-exited during teardown. Integration suites overlap this count and use mocks. |
| Web integration tests | `cd Web && npm run test:integration -- --runInBand` | **PASS (0)** | **4/4 suites, 57/57 tests passed** |
| Web production build | `cd Web && npm run build` | **PASS (0)** | Shared first-load JS `106 kB`, static `/offline.html` precached in `sw.js` |
| Live Chromium + PostgreSQL E2E | `cd Web && node scripts/athlete-e2e.cjs --journey` | **PASS (0)** | Passed consent, retries, self-hosted Connections, manual entry, worker isolation and recovery, filters, analysis, cancel, deletion and session loss |
| Automated WCAG A/AA scan | `node scripts/athlete-e2e.cjs --axe` | **PASS (0)** | All 18 settled states across nine routes in light and dark had zero detected violations. Initial dark contrast findings are in UX04. An intermediate 300 ms scan sampled animated colors. The final harness waits for transitions. |
| Android standalone JVM test | Kotlin 2.0.21 `K2JVMCompiler` + JUnit 4.13.2 `LocationFilterTest` and `TrainingLoadExtendedTest` | **PASS (0)** | **22/22 tests passed** across GPS (16) and training load (6) |
| Android Gradle compile/unit/lint | `./gradlew :app:compileDebugKotlin testDebugUnitTest lintDebug :app:compileDebugAndroidTestKotlin` | **BLOCKED** | `SDK location not found` (no local Android SDK) |
| Android emulator / device QA | — | **BLOCKED** | No emulator or physical Android device available; rendered Android UI not verified |

---

### Reproducing the browser run

Use an isolated machine-local database named runflow_qa. Set DATABASE_URL on loopback, TZ=UTC, a disposable QA_PASSWORD, local-only auth and encryption secrets, a loopback SMTP sink, NEXTAUTH_URL=https://localhost:3443 and CHROMIUM_PATH pointing to Chromium. Never reuse live keys. From Web run npm ci --legacy-peer-deps, npx prisma generate, npx prisma db push, then npx tsx scripts/seed-design-qa.ts. Use a fresh cluster. The seed and E2E mutate data. Set QA_OUT outside the checkout. Install playwright@1.66.1 under a temporary npm prefix and add its node_modules to NODE_PATH. Use the Web installation of axe-core 4.11.0 for --axe.

Build and start the production server on 127.0.0.1:3417. Terminate local TLS on port 3443 with forwarded host and HTTPS protocol. Supply the certificate's base64 SHA-256 public-key pin as QA_CERT_SPKI to enable the service-worker test. Without it the harness skips that phase. Run these separately so the local rate limiter can recover.

```sh
node scripts/athlete-e2e.cjs
node scripts/athlete-e2e.cjs --axe
node scripts/athlete-e2e.cjs --journey
node scripts/athlete-e2e.cjs --matrix
```

The journey option deletes only the activity it just created. Browser session loss is simulated by clearing cookies. The matrix emits JSON lines and PNGs. The baseline sweep predated the fix assertions. The subsequent focused runs verify the changed states. SMTP, admin, two-tab health, destructive account checks and the true zoom replay were separate interactive Playwright sessions.

## 9. Delivery and Android validation

Two independent Codex reviews covered workflow changes and account/worker safety. Their corrections included open-day projections, mixed loads, cycling targets, HRV precision, diary normalization, FIT dates, account-switch confirmation, consent retry and signup audit metadata. Four earlier topic workers stopped at usage limits. Their edits were integrated and tested centrally. Antigravity contributed the reconnection diagnosis, accessibility retest and report preparation. No additional completed independent review is assumed. The branch targets master. No deployment, merge or Android publication was requested.


Full inventory, `AND-01` reproduction/fix, and hardware validation checklist are in **[`docs/qa/athlete-2026-12-18/android.md`](android.md)**.

**Explicit boundary:** No rendered Android UI, instrumentation test, or APK runtime behavior was verified on this machine. Before any Android release, device/emulator QA must validate:
1. Date-line (±180°) GPS replay and foreground recording service recovery after process kill.
2. Populated Room upgrade migrations (`<= v22 → v23`) and interrupted workspace handoff.
3. Health Connect permission denial, partial revocation, and overlapping readiness conflict resolution.
4. Configuration changes / rotation in `PlanWizardScreen` and structured workout editor.
5. TalkBack screen-reader traversal, large-font scaling, and dark/light contrast across all Compose destinations.

---

## 10. Comparison and product proposals

The [December public source register](../runflow-web-audit-and-roadmap-2026-12-04.md#official-source-register) documents vendor pages retrieved December 4. This comparison uses published capabilities, with no competitor login or usability benchmark. It provides no basis for ranking signup speed, mobile reliability or exports by subscription tier.

| Workflow | Public reference | RunFlow opportunity |
|---|---|---|
| Onboarding and daily use | [TrainingPeaks Premium](https://www.trainingpeaks.com/premium/) advertises coaching, planning and a workout library. | Lead with the next workout and one optional connection step. Keep the existing manual route. |
| Calendar and creation | [TrainingPeaks ATP](https://www.trainingpeaks.com/learn/articles/a-look-at-planning-by-tss-with-the-new-atp/) ties event priorities to planned load. [Intervals.icu](https://intervals.icu/) documents calendar and structured training. | Keep one recognizable entry to the calendar and make week copying and subsequent Studio editing discoverable from there. |
| Analysis and recovery | [TrainingPeaks PMC](https://www.trainingpeaks.com/learn/articles/what-is-the-performance-management-chart/) describes prior-day Form. [Runalyze](https://runalyze.com/start) and its [shape model](https://runalyze.com/help/article/marathon-shape) describe calibrated predictions. [Premium](https://runalyze.com/premium) includes HRV and history comparisons. | Name the day boundary and sport mix for TSB. Show the data window and exclusions. RunFlow can include cross-training in shape, so exact numerical agreement is not an acceptance criterion. |
| Coaching and ownership | [Runalyze MCP](https://runalyze.com/features/mcp) describes scoped read-only access. Intervals.icu advertises APIs and custom charts. | Clearly label read access, proposals and committed writes. Add verification of the account export manifest and durable per-action receipts. |
| Mobile and coherence | Vendor feature lists cannot establish tap accuracy or perceived effort. | Compare the same sequence on a phone in a future usability study. Measure taps to start, complete and correct a workout, plus time to identify why load changed. |

**Usability follow-ups** include KPI wrapping, chart placeholders, marker icon portability, focus order and small-screen dialog spacing. **Feature proposals** include week copying from the calendar, optional shorthand workout entry, athlete-specific decay constants and long-range server aggregation. These require design and product decisions separate from the [defect ledger](findings.md).
