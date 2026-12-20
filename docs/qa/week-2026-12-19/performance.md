# Dashboard and Analytics on 10,000 activities

Production Next.js over loopback HTTPS, local PostgreSQL 15.20 and headless Chromium 156 at 1366 × 768. These are lab observations on Linux arm64 with no artificial throttling, no service worker and no external network. They do not measure field Web Vitals.

The [profile harness](../../../Web/scripts/week-profile.cjs) signs in once, adds historical rows to the seeded runner to reach exactly 10,000, then removes only its own rows. The synthetic pattern includes runs, rides, swims and workouts. This tests UI load and refresh with a large table and an existing fitness cache. It excludes the first import and a full cache rebuild. The correctness fixture is separate.

Each row reports the median of five trials. At each stage, each route used five new browser contexts with a cold navigation, a second navigation in the same context with the HTTP cache enabled, then an interaction. The server and database stayed warm. Cold and warm end after network idle plus 300 ms. A Dashboard interaction focuses Customize, advances the page clock by two minutes and dispatches visibilitychange. Analytics switches 1M → 3M → 6M and verifies the selected button. Interaction includes a fixed one second wait. There are [120 observations across four stages](measurements.csv).

CLS takes the maximum session sum with gaps under one second and windows under five seconds. Raw sums all eligible shifts. Both exclude entries with recent input, so a zero during rapid clicks can still accompany visible changes. Each interaction starts a fresh measurement window. Long task time sums the full duration of observed main-thread tasks of at least 50 ms. LCP is the last observed candidate on load. The elapsed column includes harness waits. Root commits come from the React DevTools hook. API counts are completed API responses. SQL counts approximate Prisma statements using pg_stat_statements deltas for queries naming the public schema, excluding other SQL. JS counts transferred script bytes in KiB.

| Screen | Stage | Phase | CLS | CLS min–max | Raw | Long ms | LCP ms | JS KiB | Commits | API | SQL | Elapsed ms |
|---|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Dashboard | 3c364a87 | cold | 0.3715 | 0.3603–0.3717 | 0.3715 | 201 | 1174 | 421.1 | 15 | 8 | 80 | 2004 |
| Dashboard | 3c364a87 | warm | 0.3715 | 0.3714–0.3715 | 0.3715 | 0 | 483 | 0.0 | 13 | 6 | 67 | 1297 |
| Dashboard | 3c364a87 | interaction | 0.0000 | 0.0000–0.0000 | 0.0000 | 0 | — | — | 0 | 1 | 31 | 1077 |
| Dashboard | Intermediate | cold | 0.2174 | 0.2174–0.2252 | 0.2174 | 206 | 1197 | 422.0 | 14 | 8 | 80 | 2057 |
| Dashboard | Intermediate | warm | 0.2174 | 0.2174–0.2252 | 0.2174 | 0 | 469 | 0.0 | 11 | 6 | 67 | 1312 |
| Dashboard | Intermediate | interaction | 0.0000 | 0.0000–0.0000 | 0.0000 | 0 | — | — | 0 | 1 | 31 | 1076 |
| Dashboard | Before alignment | cold | 0.0001 | 0.0001–0.0001 | 0.0001 | 209 | 1282 | 422.2 | 16 | 8 | 80 | 2111 |
| Dashboard | Before alignment | warm | 0.0001 | 0.0001–0.0001 | 0.0001 | 0 | 546 | 0.0 | 13 | 6 | 67 | 1359 |
| Dashboard | Before alignment | interaction | 0.0000 | 0.0000–0.0000 | 0.0000 | 0 | — | — | 0 | 1 | 31 | 1077 |
| Dashboard | Final | cold | 0.0001 | 0.0001–0.0001 | 0.0001 | 188 | 1235 | 422.2 | 14 | 7 | 77 | 2059 |
| Dashboard | Final | warm | 0.0001 | 0.0001–0.0001 | 0.0001 | 0 | 549 | 0.0 | 12 | 5 | 67 | 1358 |
| Dashboard | Final | interaction | 0.0000 | 0.0000–0.0000 | 0.0000 | 0 | — | — | 0 | 1 | 31 | 1078 |
| Analytics | 3c364a87 | cold | 0.1582 | 0.1553–0.1582 | 0.1582 | 666 | 1387 | 422.5 | 21 | 7 | 73 | 2289 |
| Analytics | 3c364a87 | warm | 0.2137 | 0.2137–0.2176 | 0.2137 | 384 | 845 | 0.0 | 17 | 6 | 70 | 1687 |
| Analytics | 3c364a87 | interaction | 0.0000 | 0.0000–0.0000 | 0.0000 | 653 | — | — | 15 | 6 | 78 | 1782 |
| Analytics | Intermediate | cold | 0.0022 | 0.0022–0.0022 | 0.0022 | 586 | 1334 | 424.3 | 17 | 6 | 68 | 2157 |
| Analytics | Intermediate | warm | 0.0022 | 0.0022–0.0022 | 0.0022 | 442 | 753 | 0.0 | 16 | 5 | 65 | 1642 |
| Analytics | Intermediate | interaction | 0.0000 | 0.0000–0.0000 | 0.0000 | 524 | — | — | 13 | 6 | 78 | 1616 |
| Analytics | Before alignment | cold | 0.0023 | 0.0022–0.0023 | 0.0023 | 704 | 1527 | 424.6 | 17 | 6 | 68 | 2297 |
| Analytics | Before alignment | warm | 0.0850 | 0.0022–0.3523 | 0.0850 | 446 | 770 | 0.0 | 17 | 5 | 65 | 1606 |
| Analytics | Before alignment | interaction | 0.0000 | 0.0000–0.0000 | 0.0000 | 388 | — | — | 11 | 4 | 78 | 1444 |
| Analytics | Final | cold | 0.0022 | 0.0020–0.0023 | 0.0022 | 665 | 1095 | 424.6 | 18 | 6 | 68 | 2261 |
| Analytics | Final | warm | 0.0022 | 0.0022–0.2544 | 0.0022 | 452 | 773 | 0.0 | 17 | 5 | 65 | 1607 |
| Analytics | Final | interaction | 0.0000 | 0.0000–0.0000 | 0.0000 | 408 | — | — | 11 | 4 | 78 | 1444 |

## What moved

- In the first baseline Dashboard trace, the KPI strip displaced the widget grid from y184 to y310. The chart and lower widgets shifted again as data arrived. Reserving the KPI area alone still left a median near 0.22, including a performance chart appearing at y393 and a moving footer. The final build also reserves the schedule area and keeps the performance card mounted but hides its incomplete contents during the initial fetch. This costs temporary blank space and depends on the selected widget layout.
- Analytics initially rendered the next chart near y324, then pushed it to y766 as the dynamic fitness chart loaded. A chart-sized loading state keeps that space available from the start. In the intermediate run the remaining shifts included KPI text. Deferring the 500-row picker until calibration removes one API response from cold and warm Analytics. Range changes can still start two server calculations per selection. Cancelling obsolete client requests cannot reclaim database work already running.
- The intermediate build included the initial space reservations and history corrections. The next build included the extra Dashboard reservations, account and receipt corrections, and tablet edits. One warm Analytics run reached 0.3523. The next chart moved from y766 to y674 and back to y764 as the module loaded before the history response. The final change aligns that inner 320 px loading panel with the outer 410 px placeholder. This last round ran on December 20 UTC after the day changed, using the same seeded week and table size. Earlier rounds ran on December 19. The measurements compare whole builds. Small timing differences may reflect CPU scheduling or query cache state. Timing costs cannot be assigned to any individual change from these samples.

## Interpretation

All five cold and warm Dashboard runs and all five cold Analytics runs finished below 0.1 CLS. Four of five warm Analytics runs also met the target. The remaining warm observation reached 0.2544. The trace attributed 0.2522 to a full-width div moving from y0 to y764. It did not repeat the intermediate shrink to y674. The class alone does not establish which component caused this remaining shift. Repeat with component-specific DOM markers before pursuing that outlier.

The delayed-response check measured 410 px in both chart states. Analytics range interaction long-task time fell from 653 to 408 ms and median commits fell from 15 to 11. Median SQL calls stayed at 78. Cold Analytics long-task time was essentially unchanged at 665 ms versus 666 ms. Warm load rose from 384 to 452 ms despite fewer API responses. Dashboard cold LCP increased from 1,174 to 1,235 ms. These measurements support improved visual stability and less main-thread work during rapid range changes. They do not establish a general load-time improvement.
