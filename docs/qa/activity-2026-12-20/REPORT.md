# Recording an activity and trusting the week

The starting point was `origin/master` at `0ba435d8` (1.1.6). The [training week audit](../week-2026-12-19/REPORT.md) checked large histories with precomputed training scores. This round entered activities through the forms, left scores blank and compared the browser, API and PostgreSQL. All accounts and files were synthetic.

## What changed

| Workflow | Reproduction on master | Result on this branch |
|---|---|---|
| Save after an account switch | Open a manual entry or choose a GPX file as A. Replace the session cookie with B's before the tab processes a session change. Both writes succeeded and B had three activities. | Both writes return 409. B keeps its one activity. Restoring A allows the same file to import once. A stale list refresh and six related reads also return 409. |
| Recover a manual entry | Hold the POST, edit the form or press Escape and return a non-JSON 503. Fields remained editable, the form could close and the error exposed a parsing failure. | The pending form stays locked. Retry preserves values across a cancelled reload, closing the dialog and changing an uncached source filter. Dropping the server response after commit and retrying left exactly one run. |
| Record a run without HR | Run 5 km in 25 min at a 300 s/km threshold. DailyFitness held 41.7 running TSS and 62.5 TRIMP. Dashboard and Calendar showed zero TSS. | Dashboard and Calendar show 42 combined TSS. Dashboard shows 63 TRIMP. The cache keeps fractional values. A 30-minute virtual ride without power brings combined TSS to 117 and appears under Rides. |
| Rename and retag | Rename that run to “Run to gym”. The list kept the old name. Calendar lost 5 km and counted 15 strength TSS. | The list refreshes. The Calendar retains 5 km and 42 TSS. Component tests also use conflicting workout tags. |
| Review a busy week | Add 2,000 short walks with tied timestamps after the run and ride. Dashboard showed 20,000 seconds and 2,000 TSS. Calendar lost both early sessions. | Dashboard counts 23,300 seconds and 2,117 TSS. Calendar agrees on TSS across three pages. Incomplete pages, duplicate rows and changing counts produce a retry state. Offline initial reads suppress totals. |
| Enter miles | With imperial units selected the form offered km and stored 5 as 5,000 m. | Five miles in 40 minutes stores 8,046.72 m before rounding. List and detail show miles and 8:00/mi. |
| Find race runs | The picker sent date parameters the API ignored. | The request covers both full local days seven days either side of race day. A New York test covers the spring clock change. |
| Read a high-load day | The first scan of the revised Calendar flagged weekday and TRIMP contrast on the strongest background in both themes. | The row uses the primary text color for both labels. |

## Decisions and limits

- Updated web clients send the expected athlete ID with activity writes and related reads. The server compares it with the authenticated identity before processing. Authorization still comes from the session. Older clients that omit the header retain existing behavior. The evidence is limited to the named workflows.
- Manual drafts stay in memory while the Activities page is mounted. A browser can warn before unloading. Confirmed navigation away, session changes and tab closure can discard the draft. No health data is added to persistent browser storage.
- The shared load calculation uses the DailyFitness fallbacks and marks estimates in Activities. A duration estimate contributes to combined load. The power-specific cycling metric still requires power. This change does not backfill stored measurements. Dashboard statistics retain a 180-day window. Calendar pages its own date window without a database snapshot across requests.
- Saves, imports, edits and deletes refresh the affected query groups in the background. A regression test releases an older initial response after the save. The import test holds a list refresh while checking that the dialog closes.
- The dependency audit reported two moderate findings associated with GHSA-rfgr-cjwv-66j6. The lockfile uses semver 6.3.2 for v6 consumers and the npm override keeps v7 consumers on 7.8.6, including the PWA plugin. The plugin and service worker configuration are unchanged.

## Android test isolation

Three prior CI reports showed the same intermittent missing restored user in `WorkspaceIsolationTest` at the original line 159. The settings collectors of earlier Robolectric clients could still react to a later test changing the server URL and clear shared auth data. This is a plausible cause based on code tracing. A new per-test JUnit rule cancels and joins both observers across nine suites, including after assertion failure. The profile recovery fixture disables the delayed push while inspecting queued changes. Android runtime behavior and signing are unchanged.

Antigravity (Gemini 4 Hydrogen) traced the Android failure. Independent Codex reviews covered Android test lifetimes and the web changes. The reviews found the delayed push, unbound reads, draft loss on filter changes, incomplete totals, a hook violation and stale or stalled refreshes. The implementation and regression tests address those findings. Reviews were static.

Local JDK 17 compiled the actual rule with a temporary StateFlow collector. All 100 alternating success and simulated failure cases finished with zero subscribers. The [standalone JVM checks](../week-2026-12-19/jvm.sh) passed 22 GPS and load tests in each of five runs. The Android Gradle verification stopped at SDK discovery. No Android SDK, emulator or KVM device was available. The standalone checks cannot establish whether the Robolectric failure is resolved. The Android CI workflow runs the full checks and connected tests.

## Reproduction

Use the [local setup](../week-2026-12-19/reproduction.md) through step 3 and the standalone build commands in step 4, skipping the earlier worker build. Use fresh directories, test credentials, the seed and both SQL triggers. The new script requires `QA_PGDATA` to match PostgreSQL's actual data directory and checks the database, port and host. It uses HTTPS at 127.0.0.1 port 3449. Run from Web. These fixtures write thousands of rows and belong only in the disposable cluster.

```sh
node scripts/athlete-e2e.cjs --journey
node scripts/activity-recovery.cjs
node scripts/week-history.cjs
node scripts/athlete-e2e.cjs --controls
node scripts/athlete-e2e.cjs --axe
TZ=America/New_York npm test -- --runInBand RaceActivityPicker CalendarView AthleteForms api/activities/__tests__
```

For baseline measurements run the new recovery script with `--baseline` against the starting build. The prior history script uses fixed 2026 sentinels. History ran on December 20 UTC using a separate local cluster on port 56439 and temporary copies of the loopback and history scripts with their directory checks adjusted to that cluster. The final activity journey also passed on December 21 UTC. Shut down the local processes and discard test credentials afterwards.

## Verification results

- Node 24.24.0, Next.js 15.5.29, Chromium 156.0.8078.149 and PostgreSQL 15. The production build, TypeScript and lint passed. Lint emitted 137 warnings. A fresh install and `npm ls semver --all` passed. `npm audit` reported zero vulnerabilities.
- Jest passed all 2,444 tests across 241 suites, including the 57 mocked integration tests. A separate New York run passed 53 tests across four suites. The clean copy initially lacked the sibling `contracts/fixtures` directory. Restoring those five fixtures and rerunning the whole suite resolved the five missing-file failures.
- Chromium and PostgreSQL verified account switches, the lost response, unit conversion, rename, dense weeks, source changes and the held import refresh. The existing activity journey also exercised double submit, analysis, cancel and confirm deletion, private cache exclusion, offline recovery and sign-out. The history fixture reported zero differences through 10,000 rows, deletion and a New York imperial view.
- Eighteen page scans in both themes and six additional control scans returned no axe violations under the selected WCAG tags after correction. The controls script found no horizontal overflow across the sampled views at 360, 390, 768, 1366 and 1920 px and verified 200% browser zoom. These checks cover Chromium. Screen readers, other browser engines and real athlete accounts were outside the run.
