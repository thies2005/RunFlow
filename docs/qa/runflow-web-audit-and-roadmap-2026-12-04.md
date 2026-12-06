# RunFlow Web: master audit and redesign roadmap

Date: 4 December 2026. Audited source: `1090f5b3a64bcd929043f00fa8e351ea7f01a744`. Locally recorded `origin/master`: `4946dd1f5ec5da748d117ec68a6dcd09dcf7598d`, three commits ahead. No fetch, checkout change, account action, production request, commit, or push was performed. This document is the only repository change.

## Decision

RunFlow has enough implemented capability to become an athlete's primary planning and review workspace. It does not yet justify a general claim that it replaces TrainingPeaks Premium, Runalyze, and Intervals.icu. Its largest gaps are consistency and recoverability across existing features: a calendar can show incomplete history as complete, different load implementations produce different conclusions, and a plan snapshot does not recover everything a coach can change.

Prioritize a trustworthy weekly workflow before another dashboard redesign or more analytics cards. The athlete should be able to inspect a complete week, understand the source of its numbers, review a proposed change, apply it once, and undo it without losing intervening work. Make that same workflow available to the Web UI, in-app coach, and external MCP clients.

The defensible product direction is **an understandable, configurable training workspace with evidence-backed and reversible coaching**. MCP availability alone is no longer distinctive: reachable official pages advertise Runalyze's read-only Premium MCP and Intervals.icu's Supporter MCP connector. RunFlow's writable planning tools offer an opportunity, but their current safety and recovery limitations are central product defects, not minor protocol polish.

## Scope, evidence, and review provenance

This is a source audit, focused in-memory verification, competitor documentation review, and design roadmap. It is not a new authenticated browser audit, a physiological validation study, or a certification of deployed behavior.

- The authoring pass used **GPT-6 Astra, high reasoning effort, through Codex in T3 Code**, working solo. No further agents were started. The parent reported two later GPT-6.2 Astra High review attempts ending at the ChatGPT usage limit before findings; they are not counted as completed reviews.
- Completed earlier GPT-6.2 Astra audits were read through `t3_thread_read`: [Wave 1B: UX, IA & React/Next.js Audit (Astra High)](t3-thread://v2/09e26efb-6795-4526-b0dc-c13db6068153/thread:delegated-task:command%3Amcp%3A02fec01a-0e6d-4415-97d9-f54a1c9da40f%3Adelegate-task%3Aab46aae0-d698-48fe-bc53-a8e3d6e1b216) and [Wave 2B: AI-Assisted Planning & MCP Audit (Astra High)](t3-thread://v2/09e26efb-6795-4526-b0dc-c13db6068153/thread:delegated-task:command%3Amcp%3A02fec01a-0e6d-4415-97d9-f54a1c9da40f%3Adelegate-task%3A91787826-3060-4ce4-bd29-a06f4c2eb7c6). Their findings were leads; the consequential paths below were inspected again. Their numeric readiness scores are not treated as measured benchmarks.
- Applied [frontend-design](/root/.agents/skills/frontend-design/SKILL.md), [Web Interface Guidelines](/root/.agents/skills/web-design-guidelines/SKILL.md), [React best practices](/root/.agents/skills/vercel-react-best-practices/SKILL.md), and [mcp-builder](/root/.agents/skills/mcp-builder/SKILL.md), including the bundled interface guidelines and MCP best-practice reference. RunFlow uses a handwritten MCP implementation; an SDK migration is not assumed necessary for this roadmap.
- Historical browser evidence comes from the [31 October report](/workspace/RunFlow/docs/qa/product-design-audit-2026-10-31/REPORT.md), revision `74aaace4`. The [dashboard capture](/workspace/RunFlow/docs/qa/product-design-audit-2026-10-31/screenshots/08-dashboard-desktop.jpg), [mobile editor capture](/workspace/RunFlow/docs/qa/product-design-audit-2026-10-31/screenshots/31-mobile-editor-confirmation.jpg), and [analytics capture](/workspace/RunFlow/docs/qa/product-design-audit-2026-10-31/screenshots/15-analytics-desktop.jpg) were visually inspected in this pass. They establish historical behavior and visual density, not current pixel-level defects.
- Source links below refer to the checked-out baseline. Where a newer local upstream revision matters, it is explicitly named. Official public documentation was fetched without signing in on the audit date; advertised functionality is distinguished from independently exercised behavior.

### Baseline versus newer local upstream

The three newer commits are `fbfaf888` (security remediation), `aaaeb973` (Jest environment defaults), and `4946dd1f` (quota refunds, sync retries, workout idempotency). Read-only diffs were checked before assigning backlog items.

| Area | Baseline finding | What local `origin/master` already changes |
|---|---|---|
| Sample calendar, biometrics, calendar history and calendar load formula | Findings F01–F03 below | Relevant UI/calculation files are unchanged; these findings still apply to the inspected upstream source. |
| MCP safety forecast | F04 | Safety evaluator unchanged. Post-write advisory and rest-day omissions remain. |
| Snapshot scope | F05 | `snapshot.ts:4` upstream accepts a transaction client, improving atomic composition. It still captures workout rows rather than goal metadata or athlete thresholds. Do not prescribe the transaction-client parameter as missing upstream. |
| Related-record ownership | Baseline MCP permits insufficiently checked related identifiers | Upstream adds linked-activity checks and `resolveOwnedBatchGoalId` (`workouts.ts:135`). That helper checks the supplied goal's ownership; batch modification still snapshots one primary goal (`workouts.ts:729`) without proving all affected workouts share it. The remaining cross-plan recovery problem must be tested separately from the already-addressed ownership issues. |
| OAuth and errors | Earlier audit found broad grants and raw exceptions | Upstream adds `mcp:read` dispatch enforcement (`server.ts:178`), scope propagation and safe error handling. Do not report read-only OAuth as wholly absent on upstream. Per-domain grants, proposal approval, and capability discovery still need work. |

Implement against an explicitly chosen updated base and rerun acceptance tests. This report does not imply the running service uses either local revision.

## Findings that should control delivery order

P0 means fix before expanding mutation exposure or positioning the product as a dependable replacement. P1 means a significant correctness, workflow, or access gap. P2 means an improvement after the core contract is reliable. These are product priorities, not security severity classifications.

### F01 · P0 · “Sample” is an authenticated live editor

[calendar-preview/page.tsx:19](/workspace/RunFlow/Web/src/app/calendar-preview/page.tsx:19) mounts the same live `CalendarView` under a [Sample badge](/workspace/RunFlow/Web/src/app/calendar-preview/components/CalendarPreviewHeader.tsx:27). The component fetches the athlete's active goal and real workouts, then sends authenticated PATCH requests for [rescheduling](/workspace/RunFlow/Web/src/components/views/CalendarView.tsx:261) and [completion](/workspace/RunFlow/Web/src/components/views/CalendarView.tsx:283). The [workout endpoint](/workspace/RunFlow/Web/src/app/api/plan-advanced/[goalId]/workouts/[workoutId]/route.ts:129) snapshots and persists them; completing a workout can also trigger adaptation.

**Validation:** traced route → live data → UI handler → persistent endpoint. No live PATCH was sent. The code establishes the write path; it does not establish that an athlete has already lost data.

**Smallest correction:** redirect this legacy entry to the clearly labeled live calendar, or supply an explicitly isolated read-only sample model with no mutation handlers. Acceptance must intercept every write from the sample surface while signed in, including keyboard drag and drawer actions, and verify zero application-data mutations.

### F02 · P0 · Imperial biometrics do not preserve physical values

[BiometricsSubPage.tsx:29](/workspace/RunFlow/Web/src/components/settings/BiometricsSubPage.tsx:29) loads canonical weight and height unchanged. [Input labels](/workspace/RunFlow/Web/src/components/settings/BiometricsSubPage.tsx:110) switch to pounds/inches, while numbers and metric bounds remain the same. Inputs use `parseInt`, and the [save payload](/workspace/RunFlow/Web/src/components/settings/BiometricsSubPage.tsx:45) sends those raw values. The [profile API](/workspace/RunFlow/Web/src/app/api/settings/profile/route.ts:98) stores them without unit conversion; [validation](/workspace/RunFlow/Web/src/lib/validation/schemas.ts:83) only requires positive numbers. Settings GET returns the stored values.

For 70 kg / 175 cm, the correct display is approximately 154.32 lb / 68.90 in. The current label toggle displays 70 lb / 175 in. Entering `154.3` and `68.9` produces integer values `154` and `68` in the UI state and outgoing payload; the inch input also retains a minimum of 100. That can corrupt or obstruct the workflow rather than merely round a display.

**Validation:** source contract and in-memory arithmetic reproduced the conversion and truncation mismatch. A mounted form → database → reload round trip was not run. Store canonical kg/cm, convert only at input/display boundaries, retain decimals, and validate converted ranges. The “Display choices update immediately” text also disagrees with this toggle's save behavior.

### F03 · P0 · Calendar history and load cannot be trusted as a complete record

[CalendarView.tsx:171](/workspace/RunFlow/Web/src/components/views/CalendarView.tsx:171) builds a fixed six-month lookback and three-month lookahead, but the activity request is just `?limit=100`, independent of the visible dates. There is no pagination loop. The [API](/workspace/RunFlow/Web/src/app/api/activities/route.ts:48) supports offset and returns a total; contrary to the component's comment, its cap is **1,000**, not 100. Increasing the single limit would postpone the problem, not solve it. An account with 101 sessions already has one omitted from this request; older dates can therefore look empty or have understated totals.

The calendar then [seeds CTL/ATL at 50/55](/workspace/RunFlow/Web/src/components/views/CalendarView.tsx:322), independent of the athlete. Its [fitness calculation](/workspace/RunFlow/Web/src/components/Calendar/metrics.ts:206) uses `2/(N+1)` smoothing, whereas the [shared PMC calculation](/workspace/RunFlow/Web/src/lib/metrics/fitness.ts:47) uses `1-exp(-1/N)`. With the same starting CTL/ATL of 30/30 and one 150-load day, executing the actual functions in memory produced:

| Implementation | CTL | ATL | TSB |
|---|---:|---:|---:|
| Calendar `fillFitness` | 35.58 | 60.00 | −24.42 |
| Shared `stepPmcState` | 32.82 | 45.97 | −13.15 |

These are deterministic software differences, not uncertainty in exercise science. The calendar additionally [estimates TSS from TRIMP and strength duration](/workspace/RunFlow/Web/src/components/Calendar/metrics.ts:119), then labels TSB as [fresh/fatigued](/workspace/RunFlow/Web/src/components/Calendar/SummaryStats.tsx:67). Those labels overstate what incomplete, differently normalized data establishes.

**Correction:** one dated, sport-aware load service with explicit method, coverage, seed date, thresholds, missingness and estimate status. Fetch the visible interval completely, return coverage metadata, and distinguish no training from unavailable history. Navigation beyond a preloaded range must fetch that range. Never silently add raw TRIMP and TSS under one unit label.

### F04 · P0 · MCP safety checks the wrong temporal model after mutation

The [batch tool](/workspace/RunFlow/Web/src/lib/mcp/tools/workouts.ts:695) snapshots, commits its workout transaction, and only then calls `evaluatePlanSafety`. The [evaluator](/workspace/RunFlow/Web/src/lib/mcp/safety.ts:243) starts with the latest fitness row, includes all goal workouts, and advances only on dates with workout rows. It neither anchors the forecast after the fitness measurement nor inserts unscheduled recovery days.

**Executed reproduction:** actual TypeScript evaluator with an in-memory database double; starting CTL/ATL 30/30 on 30 November, three 150-TSS rides on 1, 8 and 15 December. It returned `critical / projected_tsb_overload`, reporting TSB **−34 on 15 December**. Advancing the same shared formula over all fifteen calendar days produced a minimum **−13.1513**. No real data was touched. An incorrect critical warning can induce an unnecessary plan change.

The [Studio projection](/workspace/RunFlow/Web/src/lib/metrics/plannedTss.ts:410) already iterates contiguous days, but is not a finished replacement: `actualTss > 0` selects actual over planned, conflating a genuine recorded zero with absent data. The [planned-fitness route](/workspace/RunFlow/Web/src/app/api/plan-advanced/[goalId]/planned-fitness/route.ts:151) can seed from a row on the first projected day, or fall back to the latest row if none precedes it. Both need an explicit start-of-day/end-of-day contract. Its [manual-completion fallback](/workspace/RunFlow/Web/src/app/api/plan-advanced/[goalId]/planned-fitness/route.ts:97) adds an estimate only while the day's actual is zero, so multiple manual completions on one day require specific coverage.

Run advisories against the proposed state before apply. Include zero-load days, exclude already-accounted history, and label heuristic rules as advisories. A universal TSB “safe threshold” is too strong: even [TrainingPeaks' explanation](https://www.trainingpeaks.com/learn/articles/what-is-the-performance-management-chart/) says there is no single Form value for every athlete and defines Form using yesterday's values. Formula name alone does not establish numerical or clinical equivalence.

### F05 · P0 · Undo protects workouts, not the whole operation

[createSnapshot](/workspace/RunFlow/Web/src/lib/plans/snapshot.ts:4) selects a broad and useful set of workout fields, including structured steps and completion links. It does not capture goal phase blocks, targets, active-goal state, athlete thresholds, or all effects of adaptation. [Phase changes](/workspace/RunFlow/Web/src/lib/mcp/tools/plans.ts:533) mutate goal metadata; [threshold recalibration](/workspace/RunFlow/Web/src/lib/mcp/tools/plans.ts:842) updates the athlete before taking the workout snapshot. [Restore](/workspace/RunFlow/Web/src/lib/plans/snapshot.ts:86) replaces the entire workout set and suppresses failure of the requested pre-restore backup. Permanent goal deletion also removes the recovery path through snapshot cascade relations in [schema.prisma:1252](/workspace/RunFlow/Web/prisma/schema.prisma:1252).

**Executed reproduction:** actual create/restore functions against an in-memory persistence double. Workout TSS restored from 90 to 50, while changed phase `BUILD` and FTP 250 remained rather than returning to `BASE` and 200. This verifies snapshot scope, not database transaction isolation or relation behavior.

Use an operation receipt with before/after values for every changed entity, atomic snapshot/mutation/receipt, and revision checks. Undo must refuse or preview conflicts with later edits rather than overwrite them. Preserve completed activity links and historical thresholds. Do not promise universal rollback for permanent deletion; prefer archival, with the destructive boundary explicitly described.

### F06 · P1 · Navigation loses the athlete's working context

The calendar drawer [links to `?workoutId=…`](/workspace/RunFlow/Web/src/components/Calendar/CalendarWorkoutDetailDrawer.tsx:229), but Studio [initializes selection to null](/workspace/RunFlow/Web/src/components/PlanEditor/PlanEditorLayout.tsx:141) and [reads only import intent](/workspace/RunFlow/Web/src/components/PlanEditor/PlanEditorLayout.tsx:173). The chosen workout is not resolved at the destination.

On mobile, [tab navigation replaces browser history](/workspace/RunFlow/Web/src/components/navigation/MobileSwipeLayout.tsx:65), and a keyed active panel remounts local view state. The [mobile guard](/workspace/RunFlow/Web/src/app/mobile-layout.tsx:161) treats missing goal data after loading as onboarding eligibility without checking `dashboardError`. A request failure can therefore become a wrong navigation decision. Health is now included in the mobile tabs; the historical absence is not a blanket current finding.

Persist current date, sport, range, workout and originating route in the URL. Resolve the selected workout after its owned plan loads; missing/deleted IDs need a useful fallback. Return from activity analysis and Studio to the previous filtered context. Redirect to onboarding only after a successful response establishes no suitable plan. Use one route-driven shell across desktop and mobile.

### F07 · P0/P1 · Coach proposals are not one coherent preview/apply contract

Three experiences exist:

| Surface | Implemented capability | Limit affecting the athlete |
|---|---|---|
| General in-app chat | Streams advice using selected context, history and health; can persist food/water widgets | [Chat pipeline](/workspace/RunFlow/Web/src/lib/ai/chatPipeline.ts:533) is not a general plan-tool execution loop. The athlete should not infer that advice has changed the plan. |
| Studio AI | Analysis and inspectable workout suggestion cards with explicit apply | [Import all](/workspace/RunFlow/Web/src/app/plan-advanced/[goalId]/components/AI/AiChatPanel.tsx:214) makes sequential per-workout POSTs. A failure can leave a partial block; whole-batch retry has no shared operation receipt. [Start New Plan](/workspace/RunFlow/Web/src/app/plan-advanced/[goalId]/components/AI/AiChatPanel.tsx:514) announces cleared workouts after query invalidation without a clearing request. |
| Personal MCP | 31 registered tools across telemetry, plans and workouts; structured edits, batch moves, custom plans, threshold updates and snapshot restore | No durable read-only plan proposal binds evidence, exact diff, forecast and approval to a revision. Post-write advice and incomplete rollback remain F04–F05. |

Do not describe preview as entirely absent: Studio's suggestion cards are a useful beginning. The missing feature is a reliable, shared operation boundary across every entry point.

There is also a permission inconsistency requiring targeted tests before expanding coach writes. [Activity-specific context](/workspace/RunFlow/Web/src/lib/ai/chatPipeline.ts:511) includes average HR and planned-workout text under activity access flags, while [streamed widget persistence](/workspace/RunFlow/Web/src/lib/ai/chatPipeline.ts:603) is called without a nutrition-write permission check at that point. Inspect the complete permission contract and enforce it at provider serialization and mutation boundaries. This is source evidence; no provider request or unauthorized account write was attempted.

### F08 · P1 · Customization exists, but does not reliably follow the athlete

Keep the implemented options: four status layouts, selected running/cycling metrics, display presets, workout-card styles, calendar span and primary load choices. [AppSettingsSubPage.tsx:99](/workspace/RunFlow/Web/src/components/settings/AppSettingsSubPage.tsx:99) implements presets; [layout/metric selectors](/workspace/RunFlow/Web/src/components/settings/AppSettingsSubPage.tsx:133) write browser-local storage. Some other preferences [attempt server sync](/workspace/RunFlow/Web/src/components/dashboard/TrainingStatusCard.tsx:245), without checking HTTP success. The [profile merge](/workspace/RunFlow/Web/src/app/api/settings/profile/route.ts:79) reads and writes JSON separately, allowing concurrent preference updates to overwrite one another.

The problem is not “no customization.” It is mixed persistence, opaque save state, fixed widget composition and local chart state. Introduce a versioned per-account preference contract and acknowledged patching; separate saved defaults from the currently viewed URL.

### F09 · P1 · Keyboard and focus behavior are uneven in core training flows

- [WeeklyView.tsx:214](/workspace/RunFlow/Web/src/components/Calendar/WeeklyView.tsx:214): completed activity is a clickable `div`, without native keyboard activation.
- [MonthlyView.tsx:149](/workspace/RunFlow/Web/src/components/Calendar/MonthlyView.tsx:149): equivalent activity-entry pattern needs the same correction.
- [CalendarWorkoutDetailDrawer.tsx:67](/workspace/RunFlow/Web/src/components/Calendar/CalendarWorkoutDetailDrawer.tsx:67): modal role is present, but the custom wrapper does not supply the shared dialog's focus containment, Escape and focus-return behavior.
- [BiometricsSubPage.tsx:244](/workspace/RunFlow/Web/src/components/settings/BiometricsSubPage.tsx:244): units toggle lacks the accessible switch state/name used by the cross-training toggle above it.
- [SummaryStats.tsx:85](/workspace/RunFlow/Web/src/components/Calendar/SummaryStats.tsx:85): decision labels use 10px text; readability needs measured verification rather than a claimed contrast failure.

Reuse the [shared Modal behavior](/workspace/RunFlow/Web/src/components/ui/Modal.tsx:89), native actions/links, and named switch/tab states. No screen-reader or contrast conformance claim is made from this source review.

### F10 · P1/P2 · Portability and performance have foundations, not proven parity

The [user export](/workspace/RunFlow/Web/src/app/api/user/export/route.ts:28) includes many useful categories, but selected workout fields omit structured steps and several target types; selected activities omit raw streams. It is not a lossless reconstruction of the training workspace. A privacy export, workout export and restorable backup are different products and need different completeness contracts.

[ActivityList.tsx:394](/workspace/RunFlow/Web/src/components/ActivityList.tsx:394) disables virtualization when selection callbacks are supplied, as the archive does. [AdaptiveLayout](/workspace/RunFlow/Web/src/app/adaptive-layout.tsx:28) waits for client device detection, and the mobile shell loads dashboard context even on other destinations. Secondary chart code is statically imported despite viewport-delayed rendering. Apply React best practices through route ownership, conditional modal/chart loading, lean server projections and shared query keys. Do not infer measured latency or bundle savings from source alone.

## What changed since the October browser audit

| Historical evidence | Current source assessment |
|---|---|
| Mobile Studio overflow, screenshot 31 | The [mini-calendar now collapses below `md`](/workspace/RunFlow/Web/src/components/PlanEditor/PlanEditorLayout.tsx:602), with Show/Hide control. Mark source-remediated, browser recheck pending. Do not reuse the old screenshot as proof of current clipping. |
| Calendar date mismatch | A [date-only helper](/workspace/RunFlow/Web/src/lib/plans/calendar-date.ts:1) and local date formatting are now used in relevant paths. This is progress, not proof of timezone parity across every API, DST boundary and drag operation. |
| Hidden import destination | [Calendar Import plan](/workspace/RunFlow/Web/src/components/views/CalendarView.tsx:389) now carries `import=csv`, which Studio consumes. Source-remediated; actual upload/preview/commit still needs testing. |
| Unannounced 250 W FTP fallback | [Cycling zone copy](/workspace/RunFlow/Web/src/components/Analytics/CyclingAnalyticsSection.tsx:576) now names manual/estimated FTP, acknowledges older stored zones and gives a missing-FTP setup state. W/kg and FTP still come from separately resolved fields, so cross-surface reconciliation remains a test, not a confirmed repeat of the old visual contradiction. |
| Missing Health navigation | Mobile now includes Health and Coach. Retest desktop/mobile route consistency, especially independent settings and Studio routes. |
| Dense rows, tiny secondary text, inconsistent metric colors | Historical captures motivate the visual direction below. Current overlap, exact contrast ratios and focus appearance remain unmeasured. |

## Eight-pillar capability comparison

Vendor sources V1–V8 are listed below. “Unknown” means not established by the reached official material or exercised in this audit; it does not mean absent. RunFlow implementation evidence is not a claim that every route or device integration has passed end-to-end testing.

| Pillar | RunFlow at the audited source | TrainingPeaks Premium | Runalyze | Intervals.icu | Product implication |
|---|---|---|---|---|---|
| **1. Training load** | TRIMP, run/bike load, CTL/ATL/TSB and projections exist. F03–F04 show incompatible calendar/forecast semantics. | PMC, fitness/fatigue/form, ramp rates and planned-versus-actual season load documented [V1–V3]. | HR-based training load, acute/chronic load and shape plots documented [V4–V5]. | Fitness/fatigue/form, sport settings, HR-based estimates and power load advertised [V8]. | Unify definitions and provenance first; matching labels are insufficient for parity. |
| **2. Physiology** | [Effective VO2max and marathon shape](/workspace/RunFlow/Web/src/lib/metrics/runalyze.ts:66), race predictions/calibration; [NP, IF, VI, bike TSS, power curves, eFTP and decoupling](/workspace/RunFlow/Web/src/lib/metrics/power.ts:129). | Threshold-relative TSS and peak performances documented; detailed model/analysis parity beyond reached sources is unknown [V1–V2]. | Effective VO2max, individual correction, marathon-shape weighting, prognosis and deeper historical analysis documented [V4–V6]. | eFTP, power curves, interval detection, decoupling and submaximal fatigue testing advertised [V8]. | Preserve separate running VDOT/effective VO2max and cycling estimates; expose method, source, validity date and confidence. No laboratory equivalence claim. |
| **3. Structured workouts and compliance** | [V2 structured trees](/workspace/RunFlow/Web/src/lib/plans/structured.ts:71) support pace/HR/power/RPE, repeats and limits. Completion/activity links, FIT/ZWO and editing exist. Rich interval-level execution compliance is not established by inspected paths. | Workout library, calendar planning and TSS compliance documented [V1,V3]; detailed builder export/device rules not verified because support article was blocked. | Quality-session analysis and best segments documented [V5]. Prospective structured prescription and device delivery parity unknown. | Text workout builder, power/HR/pace/cadence targets, ZWO/FIT/MRC/ERG import/export, device sync and interval analysis advertised [V8]. | Make planned/linked/manual/partial/substituted/missed states explicit, then align recorded intervals with intended steps. |
| **4. Season planning** | [Parent goals, race priority and phase blocks](/workspace/RunFlow/Web/prisma/schema.prisma:555), sub-goal taper generation and week editing exist. Full season scenario comparison is not established. | ATP plans by weekly TSS or event CTL, A/B target events, ramp limits and planned-versus-actual tracking [V3]. | Planned/historical races exposed via MCP [V7]; comparable annual plan construction unknown. | Annual training plan builder listed for Supporters [V8]. | Build a season timeline over existing goal hierarchy; add availability, race conflicts and saved scenarios instead of a second plan engine. |
| **5. Multisport** | [Triathlon generator](/workspace/RunFlow/Web/src/lib/plans/generators/triathlon.ts:96), running/cycling analytics, swim CSS/pace and strength workout representation. Uneven presentation and cross-sport load assumptions remain. | Endurance plus strength/cross-training and health/fueling features advertised [V1]; discipline-specific depth not exhaustively checked. | Manufacturer-independent endurance analysis, sport-separated maps and configurable sports [V4–V5]. | Separate sport zones/settings for cycling, running, swimming, rowing and more [V8]. | Treat sport and units as core fields. Support two sessions/brick days without ambiguous completion matching; retain discipline-specific loads beside combined views. |
| **6. Health/readiness** | Health/nutrition/body records and readiness views exist. [Web adaptation GET](/workspace/RunFlow/Web/src/app/api/health/readiness/adaptation/route.ts:53) consumes rows produced by mobile sync; [daily readiness GET](/workspace/RunFlow/Web/src/app/api/health/readiness/daily/route.ts:20) returns stored scores. Web-only adaptive computation is not established. | Health metrics, strength and Fueling Insights advertised [V1]; comparable readiness algorithm unknown. | Health, historic HRV, sleep and multiple health trends accessible through read-only MCP [V5,V7]. | Wellness-aware submax testing and recovery examples advertised [V8]; sensor support and calculations not exercised. | Show sync time, baseline coverage and missing data; distinguish missing adaptation from “no change recommended.” Keep recommendations explainable and optional. |
| **7. Data portability** | [FIT export](/workspace/RunFlow/Web/src/lib/plans/fit-export.ts:406), [ZWO export](/workspace/RunFlow/Web/src/lib/plans/zwo-export.ts:295), CSV plan import/export, external API/MCP, Strava sync and partial user JSON export. Full archive round trip unknown. | Partner ecosystem documented [V1 and official partners directory]; exact bulk-export fidelity and current device matrix unverified. | Broad device compatibility links and API exist in official navigation [V4]; archive/export format fidelity unknown from reached pages. | Open REST API, OAuth/API keys, activity/wellness/workout operations, webhooks and multiple workout formats advertised [V8]. | Prove complete import/export and duplicate handling. File generation does not establish automatic delivery to a watch or trainer. |
| **8. Customization** | Four status layouts, metric selectors, presets, some synced preferences. Widget composition/chart defaults not consistently portable (F08). | Workout library and planning flexibility documented [V1,V3]; arbitrary dashboard/programmatic customization not established. | Individual calibration, configurable marathon-shape parameters, sports/tags/equipment and analysis views [V4–V6]. | Custom charts, JavaScript-computed fields/streams, Plotly extensions and Supporter custom zones advertised [V8]. | Prioritize reliable saved views and sport presets. Arbitrary scripting is a later product choice, not necessary for the first useful replacement workflow. |

### Subscription replacement boundaries

**A self-coached runner** could use RunFlow for plan creation, weekly scheduling, completion, basic load review, race prediction and manual health logging. This can replace the planning/review portion of a paid service once F01–F05 and the acceptance gate pass. It does not establish equivalence to Runalyze's best-segment, quality-session, route exploration or long-history tooling. Those remain reasons to retain Runalyze if used regularly.

**A cyclist with reliable power data** can use existing NP/IF/VI, eFTP, power curves, bike load and structured ZWO/FIT workouts. RunFlow can cover a substantial self-coaching workflow. Intervals.icu still has documented interval detection/correction, highly customizable analytics, custom streams and a broad device/API ecosystem; TrainingPeaks Premium also includes its Virtual riding product. RunFlow does not replace those execution environments merely by exporting a workout.

**A coached triathlete or athlete planning several priority races** should not be advised to cancel TrainingPeaks on the present evidence. Coach collaboration, availability/communication, season-wide scenarios and verified delivery to the athlete's devices are part of the subscription's utility. Existing RunFlow goal hierarchy and triathlon generation are valuable building blocks, not proof of full workflow replacement.

**An athlete using AI for weekly decisions** can already read data and mutate plans through personal MCP, subject to entitlement and client configuration. General in-app chat has different capabilities. Runalyze's read-only MCP is a credible analysis alternative, and Intervals.icu advertises MCP too. RunFlow can differentiate through exact, inspectable and recoverable plan edits after the shared proposal contract is complete.

**Cost is workflow-dependent.** Intervals.icu advertises a substantial free tier; its Supporter additions include MCP and ATP. Runalyze also offers common analytics free, with deeper analysis and MCP in Premium. RunFlow requires hosting/operations and possibly AI provider spend; its personal MCP route itself checks paid-premium eligibility. Do not claim a net saving without the athlete's subscriptions, provider usage and actual integration requirements.

Strava remains a source/sync dependency in many RunFlow workflows. Health Connect and mobile readiness production remain Android-dependent where used. Watches, trainers, third-party file importers, AI providers and coaching relationships remain separate services. MyWhoosh work stays strictly within local file import, offline catalog matching and `.zwo` export: no login, tokens, calendar pull, cloud push, unofficial HTTP API or MyWhoosh-specific database models. No MyWhoosh host was contacted in this audit.

## Athlete workflows and information architecture

Use five consistent primary destinations: **Today, Calendar, Analyze, Health, Coach**. Put Activities under Analyze with a direct archive link; make **Plan Studio** a contextual advanced workspace reachable from Calendar/Season, using one label. Put profile, units, thresholds, display, integrations, AI access and data export in a dedicated Settings destination. Preserve deep links and the existing public plan-generator use case.

| Athlete job | Proposed flow and visible result |
|---|---|
| Decide today's session | Today → planned session + readiness evidence → keep or preview adaptation → apply → complete/link. Show what changed and why; missing sleep/HRV is “insufficient data,” not a green readiness score. |
| Move a hard session after poor recovery | Calendar → selected workout → Move → compare the affected week and next key session → apply once → immediate Undo receipt. Coach invokes the same proposal, not a separate write path. |
| Review last week | Analyze → saved sport/range → planned versus actual duration/load and compliance → inspect mismatches → weekly coaching summary with linked evidence → optional next-week proposal. |
| Build a race season | Calendar → Season → priority races, available days, travel and recovery weeks → compare scenarios → review plan diff → apply. Preserve completed history and existing manual overrides. |
| Start without a connected platform | Sign in → choose manual history/no history or Strava → resumable goal/schedule draft → preview plan. Do not force an empty account through an analysis step implying history is required. |
| Import an existing plan | Import plan → choose supported file → validate units, dates and step limits → compare duplicates/replacements → preview → atomic apply. Export again to verify retained targets. |
| Move to another device | Sign in → same metric/layout defaults and unit choices → open shared calendar date or saved analysis preset. A failed preference save stays visibly unsynced and retryable. |

Use “Open workout,” “Review changes,” “Apply changes,” and “Undo changes” consistently. Distinguish coach advice, proposed edits, applied edits, measured data, estimates and missing values in the content itself. A plan's implementation mode does not need to be the athlete's first decision.

## Visual direction: training week first

The October dashboard divides attention among equally weighted panels, small tiles and progress decorations. Keep the recognizable RunFlow identity but make the week's training sequence the defining visual element. A selected session should remain recognizable from Today through Calendar, Studio, analysis and a coach proposal.

**Proposed token system, subject to contrast measurement:** canvas `#F7F9FC`, surface `#FFFFFF`, ink `#183047`, secondary ink `#50677B`, action blue `#2458A6`, existing-brand coral accent `#C84A32`. Coral is a sparing brand/action accent, not the universal training-risk color. Keep dark mode with mapped semantic roles, not a second information hierarchy. Existing theme preference must survive migration.

Use **Source Sans 3**, self-hosted, for headings, controls and body; use its tabular numerals for comparable metrics. Suggested scale: 12px auxiliary text, 14px dense rows, 16px body, 20px section, 28px page title. Decision-critical content must not depend on 10px labels. Avoid decorative monospace and all-caps microheadings. Use left alignment and explainable units. Keep dense layouts optional without shrinking touch targets.

Desktop: a stable navigation rail, full-width period controls, a broad week/agenda region and a narrower selected-workout/evidence panel. The weekly load strip aligns with the days it describes; planned is outlined, completed solid, proposed dashed, and missing data hatched or text-labeled. Status always has a word/icon in addition to color. Use one consistent mapping for CTL/ATL/TSB across charts, distinct from sport colors.

Mobile: compact header with date/sport, full-width agenda, selected workout as a full-screen sheet, and persistent bottom navigation. Studio's mini-calendar becomes an optional date selector. Show the proposed changes before the Apply action; the keyboard and safe-area inset must not hide that action. A horizontal week chart may scroll inside its own labeled region, but the document and essential forms must reflow.

Text wireframe for the first slice:

```text
Desktop
Today      Calendar · 7–13 Dec · All sports             Settings
Calendar   Planned 5h20 | Done 2h10 | Coverage complete
Analyze    Mon  Tue  Wed  Thu  Fri  Sat  Sun       Selected session
Health     Session rows / linked activities       Targets and evidence
Coach      Planned and actual load by day         Move / Edit / Export
           Review changes: 2 sessions, same load  Apply changes

Phone
Calendar                  7–13 Dec  [Date]
Planned 5h20 · Done 2h10 · Coverage complete
Monday     Easy run        Linked
Tuesday    Intervals       Planned
[Selected workout → Review changes → Apply]
Today | Calendar | Analyze | Health | Coach
```

This is a proposed composition, not a rendered or usability-tested mockup. The visual design's distinctive move is the connected week/session/proposal, not a decorative hero. Use restrained motion only to explain a user change; honor reduced motion. Avoid creating a parallel decorative dashboard while the underlying calendar contract remains inconsistent.

## Synced preferences and frontend architecture

Extend the existing profile contract rather than build a competing settings store. A versioned preference record should contain default sport, units, week start, timezone policy, ordered visible widget IDs, per-widget metric IDs, density, theme and named analysis presets. A preset can store sport, date-window rule and series; the URL stores the current concrete date/range/selection. Health data visibility and AI permissions are authorization settings, not presentation preferences.

Migrate existing browser keys once per account with a clear precedence rule: explicit server choices win; eligible local choices fill missing fields. Scope caches by account and clear account-specific state on logout. Use a revision or atomic field patch so one device changing units cannot erase another device's metric choices. Optimistic changes need Pending, Saved and Retry states; HTTP failures must not look saved. Preserve sensible defaults and offer preview plus Restore defaults.

Start a small widget registry with Today's workout, Week progress, Training status and Recent activities. Each widget declares stable IDs, supported sports/metrics and data requirements. Reuse shared summary queries; fetch expensive detail only when opened. Support move-up/down and show/hide controls before drag reordering. Existing athletes retain their chosen metrics and recognizable layout on migration.

Render the active route once and adapt navigation using responsive CSS. Keep auth, active plan and shared query definitions centralized. Conditionally load chart families, scanner/provider settings and modals; select only client-needed fields server-side. Restore virtualization with selection keyed by activity ID. Measure before assigning performance savings: proposed production budgets are p75 LCP ≤2.5s, INP ≤200ms and CLS ≤0.1 on an agreed representative device/network, plus a bounded DOM for a 1,000-activity archive. These are acceptance targets, not current measurements.

## Shared MCP and coach preview/apply/undo contract

The registry already offers 8 telemetry tools, 11 plan tools and 12 workout tools. Preserve useful low-level reads and batch operations; do not replace them with one opaque “coach” action. Add a common service boundary that both the UI and MCP call.

1. **Read evidence.** Return owned profile/zones, complete period activities, plan revision, compliance, readiness coverage and provenance. Pagination must expose continuation and coverage, not silently cap the coaching context. Minimize provider-bound fields according to grants.
2. **Preview.** A proposed `preview_plan_change` validates the goal, all related IDs, units, structured step limits and allowed fields; computes an exact before/after diff, contiguous-day forecast and advisories without changing training data. Return a signed or hashed proposal bound to athlete, client/grants, goal/base revision, affected records, expiry and calculation version. Any optional saved draft must be separately explicit.
3. **Review.** UI or MCP client shows changed dates/targets, preserved completed sessions, weekly deltas, rationale, assumptions and unresolved data gaps. Distinguish generated rationale from deterministic calculations. A vague “looks good” for an earlier proposal must not authorize a later different diff.
4. **Apply.** A proposed `apply_plan_change` receives the exact approved proposal and idempotency key. Recheck authorization, ownership and revision; persist before-images, changes and receipt atomically. Stale state requires a new preview. Retry returns the same receipt without duplicating workouts. External export/sync side effects need their own tracked, retryable delivery state.
5. **Undo.** A proposed `undo_plan_change` identifies the receipt, previews conflicts, and restores every affected field that can safely be restored. Reject or rebase when later edits intersect. Preserve subsequent unrelated edits. Display a durable history entry and honest limits for external delivery or permanent deletion.

Keep plan safety distinct from permissions: an athlete may knowingly accept a load advisory, while cross-tenant access or malformed units must always fail. Thresholds should be configurable, documented heuristics rather than universal guarantees against injury. Illness/injury inputs should produce conservative choices and uncertainty, not a diagnosis.

Protocol repairs are also concrete. The [server advertises resources/prompts](/workspace/RunFlow/Web/src/lib/mcp/server.ts:106), but the actual dispatcher returned `-32601` for `resources/list`, `resources/templates/list` and `prompts/list` during this audit. Implement those capabilities or stop advertising them; neither resources nor prompts is mandatory merely because a server uses MCP. Add typed input/output schemas, accurate destructive/idempotent/open-world hints, concise structured output and actionable safe errors. Swapping two workouts twice is not idempotent. Imports that can replace workouts must disclose that behavior.

Useful future resources are dated profile/zones, active-plan revision and load coverage; useful prompts are weekly review, taper trade-off and return after illness. Carry client identity and domain grants through authorization. Upstream's `mcp:read` is a useful starting point; it does not replace separate plan-write and health-write policy. Validate transport/version/origin handling against the declared protocol and run a real client smoke test before claiming interoperability.

Evaluate both coaching surfaces on the same frozen cases: missed key session, substituted ride, double-session day, sparse HRV, stale threshold, race taper conflict, 101+ activities, unknown load, cross-goal edit and concurrent athlete change. A correct answer cites the right records and uncertainty; a correct mutation additionally satisfies preview/apply/undo invariants.

## Staged delivery roadmap

Stages are dependency gates, not calendar estimates. Scope and estimates should be set after implementation-base selection and test-environment setup.

| Stage | Functional delivery | Visual delivery | Exit gate |
|---|---|---|---|
| **0 — Integrity guardrails** | Resolve F01/F02; carry forward upstream security fixes; unify load/date contracts and expose history coverage; repair misleading success/capability claims. | Source/estimate/missing labels, understandable errors and explicit save state. | No sample writes; canonical-unit round trips; agreed PMC fixture parity; no fake clear/success state. |
| **1 — Trustworthy training week (first slice)** | Date-bounded complete calendar, preserved workout handoff, shared preview/apply/undo for moving or resizing a week's unfinished workouts. Wire Calendar/Studio and one MCP workflow to the same service. | Week-first calendar/agenda and selected-workout panel/sheet; preview diff and persistent receipt. | Acceptance tests T01–T10 pass on isolated data, including database/concurrency and desktop/mobile keyboard flows. |
| **2 — Consistent daily workspace** | Shared route shell; reliable onboarding/error recovery; saved settings and analysis presets; unified completion/link states. | Today hierarchy, accessible settings pages, stable tokens and responsive controls. | Preferences survive two devices; Back/deep links preserve context; empty/error/loading states distinct; accessibility gate passes. |
| **3 — Evidence-based analysis and coaching** | Shared compliance service; interval target/actual matching; readiness-aware proposals; provider permission tests; richer MCP reads/resources/prompts. | Progressive detail, chart data tables, evidence links and uncertainty labels; configurable widgets. | General coach and external MCP explain the same frozen scenarios and create equivalent proposals. No unsupported readiness claim. |
| **4 — Season, multisport and portability depth** | Race/availability scenarios, discipline-specific load and thresholds, import/export fidelity, backup restore, explicit delivery integrations. | Season timeline, comparison views, sport presets and import review. | Season conflicts are surfaced; two-session/brick cases work; archive round trip preserves agreed data; device delivery is tested per integration. |

### Concrete first slice and boundaries

Ship **“Review and safely change this training week.”** For an athlete with an existing plan, open the correct week and session, move an unfinished workout or reduce its duration, see the changed dates/targets and load effect, apply once, then undo. Show actual/estimated/missing load and prove the week's history is complete. Address Sample and imperial corruption before exposing this workflow more widely.

Primary implementation targets: [CalendarView](/workspace/RunFlow/Web/src/components/views/CalendarView.tsx:141), [activity query API](/workspace/RunFlow/Web/src/app/api/activities/route.ts:47), [workout drawer](/workspace/RunFlow/Web/src/components/Calendar/CalendarWorkoutDetailDrawer.tsx:229), [Studio selection](/workspace/RunFlow/Web/src/components/PlanEditor/PlanEditorLayout.tsx:141), [shared PMC](/workspace/RunFlow/Web/src/lib/metrics/fitness.ts:71), [safety evaluator](/workspace/RunFlow/Web/src/lib/mcp/safety.ts:243), [snapshot service](/workspace/RunFlow/Web/src/lib/plans/snapshot.ts:4) and [MCP batch mutations](/workspace/RunFlow/Web/src/lib/mcp/tools/workouts.ts:695). Introduce the common proposal service beside existing plan services, with adapters rather than copied logic.

The first slice need not rebuild season planning, implement arbitrary dashboard scripting, add provider integrations or replace the web plan engine. Preserve completed workouts and manual targets. Default to the existing web engine; do not restore the classic Daniels engine.

## Data integrity and interaction acceptance suite

Run these against isolated synthetic accounts and a real disposable database when persistence is involved. Mock tests alone cannot establish rollback, concurrency, provider interoperability or device delivery.

| ID | Test | Required outcome |
|---|---|---|
| **T01 Sample isolation** | Signed-in and signed-out sample; drag, complete, edit and export navigation | No real mutation from any sample action; clearly live destinations are labeled before editing. |
| **T02 Units** | 70 kg/175 cm and fractional values → imperial → edit → save → reload → metric; repeated toggles, blank/boundary/error cases | Canonical values within agreed precision; no integer loss; unit-appropriate ranges; failed save visibly unsaved. Include W/kg dependency refresh. |
| **T03 Complete history** | 0, 100, 101 and 1,000+ sessions; old month, next month, concurrent insert while paging | All selected-interval records included once; totals match source; stable ordering/cursor; unavailable coverage never rendered as confirmed rest. |
| **T04 Date identity** | Date-only plans; timestamped activities near midnight; UTC−12/UTC+14; DST; month/year boundary; drag | Same intended training day across Today, Calendar, Studio, completion and export. Distinguish schedule date from activity instant. |
| **T05 Load contract** | Sparse weekly 150-TSS rides, known zero, unknown load, historical seed gap, completed/manual/linked sessions and mixed sport | Contiguous daily stepping; exactly-once loads; explicit seed date and method. Same output across UI/MCP for the same contract; correct handling of multiple manual completions. |
| **T06 Preview** | Propose move/resize/regeneration/import, then cancel; inspect DB before/after | No training-data writes before apply; exact affected range and before/after targets; completed history preserved; proposed safety calculated before change. |
| **T07 Apply** | Retry same request; timeout after commit; forced failure mid-batch; concurrent athlete edit | One atomic operation/receipt; no duplicates or partial block; stale revision rejected with a new preview path. |
| **T08 Undo** | Undo workout edit, phase/threshold operation, multi-goal request and later unrelated/overlapping edit | Restore all supported affected fields, preserve unrelated work, detect conflicts and scope mismatch; failed backup does not silently destroy recovery. |
| **T09 Ownership/grants** | Foreign goal/workout/activity IDs; same-user multiple goals; read-only token; disabled health write; provider field permissions | Reject unauthorized related records before writes; snapshot every supported goal or reject cross-goal batches; no disallowed provider fields or health persistence. |
| **T10 Handoff and failure** | Calendar session → Studio → Back; deleted session; dashboard 500; expired session; reload deep link | Correct selection/date/filter; honest retry without onboarding misroute; return path preserved; no spinner-only failure. |
| **T11 Preferences** | Two devices edit disjoint/same fields; offline/retry; account switch; legacy migration | No lost disjoint updates or account leakage; deterministic conflict handling; visible sync state and portable presets. |
| **T12 Workout/file fidelity** | Nested repeats, pace/HR/power/RPE, swim units, bike FTP changes; CSV/FIT/ZWO export/import | Supported targets/duration/sport preserved; unsupported fields explicitly reported; no false device-delivery claim. |
| **T13 Readiness/compliance** | Missing mobile sync, sparse HRV, subjective fatigue, double sessions, partial/substitute/unlinked activity | Explain coverage and match confidence; missing is not healthy; the athlete can correct matching and review adaptation before apply. |
| **T14 Portability** | Export and reconstruct agreed archive in a clean disposable account | Activities/streams, structured plans, thresholds, preferences, health and links meet a published completeness manifest; no secrets included; omissions visible. |

Responsive/accessibility acceptance applies throughout: 320, 390, 768 and 1280px; 200% zoom and narrow reflow; long session names; software keyboard and safe areas; light/dark themes; reduced motion. No essential control or label is clipped. Use at least 44px primary touch targets as the product target, visible focus, native keyboard activation, alternative controls for drag, named dialogs with focus return, associated input errors and polite live save announcements. Measure WCAG AA text contrast (4.5:1 normal text, 3:1 large text) and 3:1 meaningful non-text controls. Charts need distinguishable line patterns and accessible tables/summaries. Run keyboard-only and screen-reader journeys; automated scans supplement them.

## Checks actually performed and remaining limits

| Check | Result and boundary |
|---|---|
| Repository/instructions | Read root AGENTS and README, checked for ancestor guidance, confirmed clean starting tree and both revisions. Inspected newer local upstream diffs without integrating them. |
| Historical research | Read the completed UX and AI/MCP thread results and October report; visually inspected three historical screenshots. No new browser session or screenshot was represented as current validation. |
| Consequential code paths | Traced sample writes, biometric load/save, history pagination, mobile guards, deep-link consumption, suggestion apply, forecast and snapshot restore. Source-confirmed failures are distinguished above from runtime checks. |
| Actual pure-code checks | Node 22.23.5 `stripTypeScriptTypes` loaded repository functions in memory after replacing dependency imports. Executed safety/PMC, calendar PMC, MCP discovery and snapshot/restore with synthetic inputs and persistence doubles. No temporary source files or database changes. Results reproduced F03–F05 and capability mismatch. |
| Contract examples | Evaluated unit conversion/truncation arithmetic and 101-versus-100 pagination example. These are not mounted React or real API round-trip tests. |
| Official research | Successful read-only HTTP fetches of V1–V8 and the MCP resource specification. Some guessed vendor URLs returned 404; TrainingPeaks builder support returned 403; Intervals deep paths returned a generic JavaScript shell. Only useful reached content supports comparison claims. |
| Build/unit checks | **Not run.** `Web/node_modules` is absent, no global TypeScript compiler was available, and installed Node 22 is below `package.json`'s Node ≥24 requirement. No dependencies were installed for this documentation-only audit. No passing Jest/lint/type/build result is implied. |
| Browser/database/provider checks | **Not run in this pass.** No authenticated browser, real persistence round trip, concurrent DB test, external MCP-client OAuth flow, AI inference request or paid provider call. These remain required implementation/release gates. |
| Independent review | Earlier completed Astra audits supplied independent findings. This combined document received a solo evidence/consistency pass; the two usage-limited later reviews produced no findings and are not represented as a successful review. |

When implementing, use the repository Web checks under the supported Node version: `npm run lint`, `npx tsc --noEmit`, `npm test`, `npm run build`, plus relevant integration and Playwright coverage. Resolve any tooling incompatibility explicitly rather than calling an unrun command a pass. Browser screenshots must state revision, viewport and fixture. Android/device QA becomes relevant only for changed native/shared flows; none was claimed here.

## Official source register

All reached on 4 December 2026 using public read-only HTTP requests. Vendor marketing is evidence of advertised capabilities, not independent proof of accuracy, availability for every account, or integration reliability.

- **V1 — TrainingPeaks Premium:** https://www.trainingpeaks.com/premium/ — HTTP 200; planning/library, PMC/peak performance, strength/health/fueling, coaching experience and included Virtual. No price comparison inferred.
- **V2 — TrainingPeaks PMC:** https://www.trainingpeaks.com/learn/articles/what-is-the-performance-management-chart/ — HTTP 200; TSS basis, 42/7-day EWMA and yesterday-based Form; individual variation emphasized.
- **V3 — TrainingPeaks ATP:** https://www.trainingpeaks.com/learn/articles/a-look-at-planning-by-tss-with-the-new-atp/ — HTTP 200; annual TSS/event-fitness planning, A/B events, ramp rates and actual-versus-planned. It is a dated educational article, not an exhaustive current feature specification.
- **V4 — Runalyze feature overview:** https://runalyze.com/start — HTTP 200; effective VO2max, prognosis, training load, equipment, visual statistics, health and manufacturer-independent analysis.
- **V5 — Runalyze Premium:** https://runalyze.com/premium — HTTP 200; quality sessions, best segments, route/tiles/maps, history comparisons, HRV and MCP; common free versus Premium distinction.
- **V6 — Runalyze physiology:** https://runalyze.com/help/article/vo2max and https://runalyze.com/help/article/marathon-shape — HTTP 200; estimation/correction, activity exclusion, long-run and mileage weighting, configurable windows. Its marathon-shape documentation excludes other sports; RunFlow's cross-training option should therefore not be described as exact Runalyze parity.
- **V7 — Runalyze MCP:** https://runalyze.com/features/mcp — HTTP 200; read-only tools for activity/training/races/health, OAuth PKCE, scopes/revocation and Premium requirement. Scripted examples on that page are not live coaching evidence.
- **V8 — Intervals.icu official overview:** https://intervals.icu/ — HTTP 200; fitness, sport settings, intervals/power/decoupling, structured workout formats, calendar, coaching, API, custom JavaScript/charts and free/Supporter split, including MCP and ATP. Linked `/connector/` and `/features/…` requests returned generic app-shell fallback content, so fine-grained connector write/approval/undo semantics remain unknown.
- **Additional official context:** https://www.trainingpeaks.com/partners/ — HTTP 200, partner directory; https://modelcontextprotocol.io/specification/2025-06-18/server/resources — HTTP 200, advertised resource capability and discovery contract. TrainingPeaks' structured-builder support URL returned 403; Runalyze guessed backup/export URLs and Intervals' guessed Swagger URL returned 404 and were not used as evidence of absent functionality.

