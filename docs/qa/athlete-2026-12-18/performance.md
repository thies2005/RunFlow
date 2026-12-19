# 6. Architecture and local performance

Baseline production Next.js, Chromium 156.0.8078.149, 1366×768 desktop, no emulated throttling. One observation per cell on this shared machine. These are exploratory lab values. Use repeat runs, representative streams, physical mobile CPUs and field percentiles for release targets.

## Method

1. Seed the disposable PostgreSQL 15.20 database on loopback. Keep the 18 existing fixture activities. For each target N add N−18 MANUAL rows via generate_series(1,N−18), starting 30 days before now and stepping back 12 hours. Cycle RUN, RIDE, SWIM, WORKOUT, RUN with 6,000/22,000/1,300/0/8,000 m, 2,400 s moving, 2,450 s elapsed, 135 bpm, TRIMP 40 and 45 running TSS for runs. No extra streams or fitness precomputation. ANALYZE Activity after each batch. Remove only generated rows between sizes and after testing.
2. Run in table order, with the local Next server and DB warm. Fresh context per row, synthetic authentication state, service workers blocked, local TLS and off-origin requests blocked. Reset pg_stat_statements only on this private cluster before navigating. Count calls and sum total_exec_time for this database with quoted public schema in query text. This includes background work and misses unqualified SQL. It is not endpoint tracing.
3. Observe largest-contentful-paint, layout-shift without recent input and longtask from document initialization. At network idle (15 s ceiling), collect navigation responseStart, last observed LCP, **sum** of layout shifts (a proxy, without CLS session windows), sum of long-task durations, elapsed time, script resource transferSize and CDP Runtime.getHeapUsage usedSize without forced GC. Durations in ms. Heap is JS only. No interaction-to-next-paint field estimate. No HTTP 4xx/5xx in these samples.

| Rows | Route | TTFB | LCP | Shift sum | Long tasks | Idle | JS KiB | Heap MiB | SQL calls | SQL ms |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1000 | /activities | 48 | 945 | 0 | 311 | 1750 | 344 | 6 | 56 | 22.1 |
| 1000 | /analytics | 46 | 1474 | 0.158 | 608 | 1965 | 422 | 17 | 81 | 16.9 |
| 1000 | /calendar | 75 | 492 | 0.085 | 327 | 1785 | 386 | 7 | 47 | 4.3 |
| 1000 | / | 60 | 1293 | 0.372 | 323 | 1791 | 420 | 8 | 80 | 5.9 |
| 5000 | /activities | 40 | 871 | 0 | 232 | 1426 | 344 | 5 | 43 | 6.9 |
| 5000 | /analytics | 42 | 1439 | 0.158 | 634 | 2037 | 422 | 17 | 81 | 35.5 |
| 5000 | /calendar | 59 | 548 | 0.085 | 240 | 1747 | 386 | 7 | 47 | 4.7 |
| 5000 | / | 51 | 1248 | 0.372 | 167 | 1749 | 420 | 8 | 80 | 7.8 |
| 10000 | /activities | 51 | 943 | 0 | 272 | 1513 | 344 | 5 | 43 | 9.0 |
| 10000 | /analytics | 44 | 1586 | 0.155 | 701 | 2091 | 422 | 17 | 81 | 39.7 |
| 10000 | /calendar | 74 | 493 | 0.085 | 268 | 1775 | 386 | 7 | 47 | 6.5 |
| 10000 | / | 46 | 1164 | 0.372 | 185 | 1664 | 420 | 8 | 83 | 15.2 |

## Architectural priorities

1. **Reserve loaded card and chart geometry.** Dashboard shift sum was consistently about 0.372 and Analytics 0.155–0.158. Capture layout-shift source nodes before attributing these totals to any one component. Retain the previous chart while ranges change and give loading placeholders the measured card heights. Test focus retention during background refresh.
2. **Reduce client work.** The production build reported 106 kB shared first load, Home 405 kB, Activities 248 kB, Analytics 200 kB, Calendar and Health 291 kB each, Chat 197 kB and Studio 268 kB in the first post-fix build. Runtime script bytes include dynamic chunks. Analytics occupied 17 MiB and accumulated 701 ms of long tasks at 10k. Profile chart transforms, lazy imports and repeated React renders before replacing chart libraries. No unused package removal justified from these samples.
3. **Make query identity and range explicit.** PF01 removes one duplicate settings read. The activity list virtualizes rows and gear uses a grouped query. SQL call counts did not grow proportionally with history here. That does not clear other routes of N+1 risks. Analytics SQL time rose from 16.9 to 39.7 ms. At hooks/useAnalyticsPageData.ts:33 the client list is capped at 500. Label the coverage of client-derived charts and compare each with server aggregates before treating it as lifetime history.
4. **Prefer an explicit combined daily load.** The projection now recovers it from successive unrounded ATL closes, preserving the cache’s strength and swim contributions. This relies on a shared decay coefficient and complete daily closes. Persist provenance and the input load if introducing a different recurrence, rounding or backfill. Run the independent replays during any change.
5. **Protect retries across processes.** Activity intake and withdrawal use transactional locking. Chat diary writes and message persistence remain separate commits. A lost connection can leave a logged meal without a saved reply. Per-request deduplication cannot protect a fresh request after a crash. Persist an action identifier with each receipt if extending automation. Reconcile pending work before retrying. No worker-crash, job throughput, Redis failover, multi-instance preview retention or production queue claim is made.
6. **Keep the PWA fallback intentionally small.** A disconnected user gets clear status and a retry path. Offline chart data, draft saving and background synchronization need a separate retention and account-switch design. Test an installed old worker transitioning to the new bundle on each browser family.

### Interaction latency sample

On the post-fix synthetic history (24 existing activities plus one new trail run), the 390×844 activity flow recorded six PerformanceEventTiming interaction groups at 16, 16, 32, 32, 24 and 24 ms. The --journey harness observes events at the browser's 16 ms floor, taking the maximum duration per nonzero interactionId. It starts after reload and runs through sport/source filtering, selection, cancel and opening detail. Values are rounded by Chromium, exclude faster interactions and stop before the analysis navigation. This small sample cannot predict field INP or latency for 10k records.
