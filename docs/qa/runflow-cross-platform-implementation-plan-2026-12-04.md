# RunFlow Android integration evaluation and cross-platform implementation plan

Date: 4 December 2026. **Document-only design/source evaluation. Runtime unverified.** This plan extends, and does not replace or edit, the [Web master audit](/workspace/RunFlow/docs/qa/runflow-web-audit-and-roadmap-2026-12-04.md). Its F01–F10, T01–T14, eight capability pillars and staged roadmap remain the traceability baseline.

## Decision and scope

Ship a bounded first version C1 with **reliable sync and a revision-checked single-workout Move with targeted Undo** in six reviewable PRs total. Bulk, AI and MCP Diff + Apply follow in Slice 2 after the C1 cut line. The full roadmap still covers complete history, load provenance, structured reduction and cross-surface recovery. Those are staged promises rather than C1 completion claims. Correct Web sample writes and biometric units first. Preserve native recording, local planning, existing personalization and explicit upload consent.

The shared product centers on consistent data and operation contracts across native and Web screens. Android should be a phone-first execution and daily decision tool. Web remains the broad calendar, analysis and season workspace. Both need exact review/apply/undo, canonical units, date identity, account isolation and honest sync state. Preserve the public Web plan generator and manual/no-history onboarding. Neither should acquire a new account requirement as a side effect of this work. Preserve the Web engine and its Kotlin on-device port. Do not fork another engine or restore Daniels.

**Evidence labels.** “Observed” below means inspected source, not a runtime reproduction. “Risk” is an inference that requires the named test. “Proposed” describes future behavior, not an available feature. All new Android findings and all proposed UI are runtime unverified. The Web audit's earlier pure-function reproductions remain that report's evidence. They were not repeated here.

Authoring provider is **GPT-6 Astra, high reasoning effort, through Codex in T3 Code**, solo as the assigned design worker. The original draft recorded frontend-design guidance. This continuation checks the existing native theme directly. No child agents, browser/device sessions, external model calls, deployment, release, commit, push or application-code edits occurred in this continuation. This is a solo evidence/consistency review, not an independently completed Android QA audit. Future independent review is a delivery gate, not a result claimed here.

## Baseline and review method

This revision inspected **`4946dd1f5ec5da748d117ec68a6dcd09dcf7598d`** with `git show` and `git grep`. The worktree remains at `1090f5b3a64bcd929043f00fa8e351ea7f01a744`. No fetch, checkout or ref change is part of this task. Source citations below pin the inspected commit. Absolute document links open the existing worktree. The sibling Web audit remains unchanged, including its original baseline findings and earlier reproduction limits.

Read root [AGENTS.md](/workspace/RunFlow/AGENTS.md), [README](/workspace/RunFlow/README.md) and [Android README](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/README.md#L1). No `../AGENTS.md` is present. This continuation uses GPT-6 Astra High through Codex in T3 Code, solo, with no additional agents. Neon feedback is an input to source review. It is not runtime evidence. Implementation and device acceptance below remain future work.

Retain upstream security, quota/refund and retry changes. Workout create already accepts `Idempotency-Key` and derives `wk_<sha256>` from goal ID and key in [workout create](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/src/app/api/plan-advanced/[goalId]/workouts/route.ts#L120). [markAttemptStarted](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/db/AppDatabase.kt#L467) persists attempted-create state without a Room version change. [create reconciliation](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/sync/SyncManager.kt#L777) acknowledges/remaps creates atomically and retries remote cleanup when the local row has disappeared. [readBoundedUtf8](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/core/export/LocalBackupManager.kt#L167) already bounds the direct backup stream path to 25 MiB. These are existing protections to extend to remaining entry points.

## Slice 0 corrections grounded in pinned source

Each item includes the minimal change and its regression requirement. These are observed code paths and proposed fixes. No live corruption, device failure or passing test is claimed.

| Item | Observed behavior and qualification | Minimal correction and regression |
|---|---|---|
| S0-F01 | [calendar-preview](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/src/app/calendar-preview/page.tsx#L19) mounts the live CalendarView. Its authenticated move/completion handlers persist workouts. The sample label does not isolate data. | Redirect the legacy sample entry to the clearly labeled live calendar, or supply an isolated read-only fixture. T01 must intercept every sample-origin write, including keyboard/drag/drawer actions. No native sample defect is inferred. |
| S0-F02 | [BiometricsSubPage](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/src/components/settings/BiometricsSubPage.tsx#L29) relabels raw kg/cm and uses integer input parsing. [profile writes](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/src/app/api/settings/profile/route.ts#L98) persist the submitted canonical values. Android's explicit kg/cm editor has a different usability gap. | Convert at display/input boundaries, retain decimals and validate canonical ranges. T02 round-trips 70 kg/175 cm through imperial input, save and both clients. Do not automatically rescale stored profiles without known source or user confirmation. |
| S0-A | [undoLastEdit removal branch](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/repo/RunFlowRepository.kt#L673) clears queued updates only when no create is pending. With a pending create it marks **all** creates complete at line 691, ignoring `lastAttemptAt`, then deletes the workout. Thus attempted creates can lose reconciliation and queued `TYPE_WORKOUT_UPDATE` rows can survive. [deleteWorkout](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/repo/RunFlowRepository.kt#L979) already clears updates in both branches and cancels only never-attempted creates. | Share that cancellation logic inside the undo transaction. Always remove obsolete updates. Keep attempted creates pending so retry with the same key resolves the server ID and deletes the remote row if locally removed. T07/T08 cover never-sent, in-flight, committed/lost-response and restart, with no orphan or dangling update. A possible race is source-inferred, not a reproduced deadlock. |
| S0-B | [Settings restore](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/screens/SettingsScreen.kt#L154) calls `bufferedReader().readText()` before `prepareImport`, bypassing the bounded helper. | Add a bounded **prepare-from-stream** entry point using the existing reader, then keep validate → disconnect/restore marker → apply → finish ordering. Do not switch directly to `importFrom` and apply before disconnect. T14 accepts the limit and rejects limit+1 byte before any mutation, including a provider with unknown content length. |
| S0-C | [linked activity dependency](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/sync/SyncManager.kt#L759) throws `IOException` when a queued workout references an activity without a server ID. [outbox drain](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/sync/SyncManager.kt#L523) increments retry and breaks on IOException at lines 572–575. If the activity create follows that workout in the batch, repeated drains can starve the dependency. | Return a typed dependency-deferred outcome without charging a network retry. Continue eligible rows and prioritize eligible activity creates, including dependencies outside the first batch. Keep genuine transport failure/backoff behavior. If consent forbids uploading the activity, show a blocked link with explicit unlink/consent choices. Never override consent or drop the link silently. T07 uses a linked update before its create, a full batch, denied upload and unrelated rows. |
| S0-D | [detachRemoteState](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/repo/RunFlowRepository.kt#L1488) clears queue/cursors and chat, but retains activity/profile/workout/health/snapshot data and sets goals `isLocalOnly=1`. This is cache retention and possible later account contamination. It is not proof of an automatic upload to account B. | Choose **per-account database files**, scoped by normalized server origin + stable authenticated user ID, plus a separate guest file. Fence requests and database handles during transitions. Preserve A's unsynced work in A's closed file and never relabel it guest. Details below. T09 verifies A → guest → B and origin switch during an in-flight response. |
| S0-E | [syncReadiness](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/sync/SyncManager.kt#L655) pulls history only when `readinessLastPushAt == 0`. First push sets it at [pushDirtyReadiness](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/sync/SyncManager.kt#L601), so later Web edits are not pulled. [readiness mapper](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/sync/ReadinessSync.kt#L24) uses row dirty state and timestamps. Simply pulling after a push can still overwrite or miss same-day intent. | Pull an overlapping dated window every allowed sync, keep independent pull progress and reconcile dirty days before pushing. Use base/current/local field comparison with conditional server writes and canonical acknowledgments, described below. T13 tests Web subjective data + Android sleep on the same day, overlapping manual edits, clock skew and an edit during upload. |
| S0-F | [mobile PATCH allowlist](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/src/app/api/mobile/v1/workouts/[id]/route.ts#L100) omits `adaptationType`, while lines 141–166 upsert `AdaptedWorkout` and line 194 echoes the submitted type. [Workout model](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/prisma/schema.prisma#L604) has **no `adaptationType` column** at this commit. Neon is correct about the missing round trip but an allowlist-only fix cannot work. | Add nullable `Workout.adaptationType` with reviewed migration, validated omitted/null/value semantics, serializer/mappers and snapshot support. Commit the workout change and AdaptedWorkout history together. Return persisted state rather than a request echo. T13/T08 cover REDUCE/RESCHEDULE, clear, failed transaction, later GET and undo. Do not imply this fixes structured REDUCE itself. |
| S0-G | [createPlanOffline](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/repo/RunFlowRepository.kt#L1066) deactivates goals and writes a new goal before generation/workout persistence, without one transaction. [plan import](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/src/app/api/plans/import/route.ts#L118) already hashes user + sorted workout local IDs, persists `importIdMap` in a transaction and handles the unique-key race at line 214. It lacks an explicit request key/payload binding. [updateCyclingFtp](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/repo/RunFlowRepository.kt#L1522) queues a full profile update and also sends a direct FTP request. | Generate/validate first, then deactivate/create/workouts in one Room transaction. Add a stable import `Idempotency-Key` and canonical payload hash to the existing Goal import metadata, preserving legacy ID-set dedupe and ID maps. Same key/same body replays, changed body returns 422 `IDEMPOTENCY_KEY_REUSED`, and different keys cannot bypass source-ID dedupe. Bind the initial snapshot atomically. Use only the durable profile outbox for FTP, coalescing only unsent writes. T07 checks failure rollback, concurrent duplicate import, edited retry, lost response and one logical FTP update. |
| S0-H | [GET /api/plans](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/src/app/api/plans/route.ts#L40) includes only the earliest 400 workouts per goal, while `_count.workouts` exposes the total. [plan pull pruning](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/sync/SyncManager.kt#L844) treats successfully mapped returned rows as complete and can prune clean omitted rows. The cap is per goal, not 400 plans. | For the existing unversioned contract remove this silent cap so old APKs continue receiving complete lists. Add explicit completeness/count metadata for new readers. Introduce opt-in stable pagination for large histories later, and never prune from partial pages. T03 includes 399/400/401/500 workouts, equal-date ties, interrupted reads and an old APK. Do not merely add a cursor that old clients ignore. |
| S0-I | [mobile completion](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/src/app/api/mobile/v1/workouts/[id]/route.ts#L177) launches `void adaptPlanAfterCompletion`. [adapt.ts](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/src/lib/plans/adapt.ts#L177) opens a transaction callback but passes no transaction client to [recalculateWorkoutPaces](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/src/lib/plans/recalculate-paces.ts#L81), which writes through global Prisma, including raw SQL at line 150 and Goal VDOT at line 159. It checks for a future workout before recalculation, but the writer filters all incomplete workouts, not only future dates. | In Slice 0 remove implicit completion-triggered mutation. Mobile and Web launch it asynchronously, while MCP awaits it and return explicit adaptation-available advice. Existing explicit recalculation must receive a transaction client and use the declared future/incomplete scope. Do not add a global ledger here. Slice 1 makes every remaining writer revision-aware before enabling Move. T07 races completion/recalculation with Move and confirms no hidden mutation after success/Undo. |
| S0-J | [bulk](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/src/app/api/plan-advanced/[goalId]/workouts/bulk/route.ts#L14), [undo](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/src/app/api/plan-advanced/[goalId]/undo/route.ts#L12) and [planned-fitness](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/src/app/api/plan-advanced/[goalId]/planned-fitness/route.ts#L36) call Web `auth()` only. Current mobile JWT access is not established by API declarations. | Use the existing `getAuthenticatedUser(request)` identity boundary on these specific routes, preserve rate limits, goal/related-record ownership and deleted-plan policy, and test session + valid JWT + expired/foreign credentials. Do not enable blanket route access. The legacy whole-plan undo endpoint is still unsuitable for C1 Snackbar Undo. T09 tests both authentication mechanisms and cross-goal IDs. |

## Android evaluation: source evidence and prioritized gaps

The IDs A01–A10 below are document evidence anchors used by the backlog and acceptance matrix. They distinguish useful existing behavior from remaining risk.

### A01 — Navigation, Today and process restoration (P1)

**Observed.** [RunFlowRoot:82](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/RunFlowRoot.kt#L82) defines native destinations and workout/activity detail routes. The five tabs at line 112 are Today, Plan, Record, Analytics, Athlete. Coach and settings are secondary routes. There is no primary Health destination in this graph. Tab switching at line 220 uses `popUpTo`/`launchSingleTop` without `saveState`/`restoreState`. [PlanScreen:122](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/screens/PlanScreen.kt#L122) remembers today's date and selected workout in composition. [PlanWizardScreen:176](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/screens/PlanWizardScreen.kt#L176) keeps the wizard step/data in `remember`. [RunFlowRoot:326](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/RunFlowRoot.kt#L326) passes a pending workout through the recording controller. [RunFlowApp:77](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/RunFlowApp.kt#L77) uses an in-memory analytics section target. [DashboardScreen:523](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/screens/DashboardScreen.kt#L523) derives today's sessions and offers completion/start/adaptation actions.

**Risk/proposal.** Selection, draft and return context need durable route/SavedStateHandle ownership, and date refresh at midnight/timezone change. These are source-visible restoration gaps, not a claimed reproduced crash or lost recording. Preserve an active recording independently of navigation. Add owned plan/date/workout/return-context arguments and deleted-ID fallback. Do not merely rename tabs.

### A02 — Canonical physical values and date identity (P0 for shared corruption. P1 native usability/migration)

**Observed.** Room stores `weightKg`/`heightCm`, activity meters and seconds, workout kilometers and seconds-per-km ([AppDatabase:25](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/db/AppDatabase.kt#L25), [AppDatabase:133](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/db/AppDatabase.kt#L133), [AppDatabase:185](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/db/AppDatabase.kt#L185)). [Format:51](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/core/util/Format.kt#L51) converts weight/height display. [EditProfileScreen:135](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/screens/EditProfileScreen.kt#L135) explicitly labels editing kg/cm even in imperial mode and saves doubles at line 186. This native editor presents an inconsistent editing experience, with invalid text falling back to the old value rather than a field error.

Schedule dates and race dates are epoch millis. Workout documentation says midnight local. [PlanMappers:47](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/sync/PlanMappers.kt#L47) correctly preserves the day when importing server UTC-midnight strings, but stores local midnight and serializes through the **current** system timezone at line 59. [Format:121](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/core/util/Format.kt#L121) also uses the current timezone. **Risk.** Changing timezone after storage can change the scheduled day. Propose a `LocalDate`/ISO date-only persisted field, explicit activity `Instant`, and a separate training timezone. The wire mapper's existing date fix is useful but does not solve persisted-zone travel.

### A03 — Generation path and parity ownership (P1)

**Observed.** The wizard calls `createPlanOffline(spec)` unconditionally ([PlanWizardScreen:365](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/screens/PlanWizardScreen.kt#L365)). [RunFlowRepository:1066](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/repo/RunFlowRepository.kt#L1066) uses the Kotlin WebPlanEngine, while a server generation method exists at line 1150. [WebPlanEngine:19](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/domain/plan/WebPlanEngine.kt#L19) identifies its Web source and JS-compatible rounding. Existing [WebPlanEngineParityTest](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/test/java/com/runflow2/app/domain/plan/WebPlanEngineParityTest.kt#L1) and fixtures are a foundation, not a current passing result. Local plan upload remaps IDs, snapshots and queued edits transactionally ([RunFlowRepository:1182](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/repo/RunFlowRepository.kt#L1182)).

**Proposal.** Restore the documented policy through one orchestration boundary: authenticated, connected and authorized → server Web engine. Guest/disconnected → its on-device port. Signed-in connection failure must leave a resumable draft and offer an explicit local preview. Do not silently create a second plan after a server timeout. In a follow-on generation change add engine/config schema versions and a client request ID so status can be resolved before fallback/import. C1 repairs import request binding and local creation atomicity. Retain the exact local plan on upload, with reviewed changes if newer server rules differ. Never regenerate it silently.

### A04 — Completion, adaptation and undo (P0 operation integrity)

**Observed.** [CompleteWorkoutSheet:78](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/screens/CompleteWorkoutSheet.kt#L78) supports linking/relinking, a ±1-day/±7-day activity window and already-linked filtering. [RunFlowRepository:778](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/repo/RunFlowRepository.kt#L778) handles completion and link reassignment. Suggestions are not automatic completion. [PlanScreen:250](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/screens/PlanScreen.kt#L250) exposes real local undo. [RunFlowRepository:587](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/repo/RunFlowRepository.kt#L587) restores workout snapshots by ID diff in a Room transaction and queues server writes. Preserve this existing local undo while fixing its cancellation and scope gaps.

The snapshot contains workout rows ([AppDatabase:253](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/db/AppDatabase.kt#L253)). It is not a revision-bound, cross-entity server receipt. `saveWorkout` snapshots before calling its separate persistence transaction at lines 746–749. Whole-plan undo can restore intervening changes without a shared conflict preview. Its removal branch at lines 673–695 cancels every pending create, including an attempted create. The pinned source fixes `deleteWorkout` but leaves this undo branch unchanged. **Risk to test.** Create commits server-side, response is lost, then undo cancels the only reconciliation item and leaves an orphan remotely.

[RunFlowRepository:834](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/repo/RunFlowRepository.kt#L834) REDUCE multiplies top-level distance/duration by 0.75 while copying the workout's existing structured steps and planned TSS. **Source mismatch.** The reduction does not itself transform interval targets or recompute load. Test guided execution/export before claiming actual user impact. C1 gates inconsistent structured reduction and implements targeted Move. Slice 2 supplies validated REDUCE and bulk/AI/MCP Diff + Apply, with the affected structured prescription explicit.

### A05 — Sync is substantial, but dirty flags are not conflict resolution (P0)

**Observed.** [SyncManager:913](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/sync/SyncManager.kt#L913) pulls activity change cursors scoped to origin/user, checkpoints atomically, reconciles snapshots and preserves dirty rows. Older servers use paged offset fallback at line 1002, avoiding deletion after an unstable/partial scan. Android activity sync already pages beyond 100 items. [SyncWorker:35](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/sync/SyncWorker.kt#L35) schedules network-constrained 30-minute work with exponential backoff. This is not a delivery-time guarantee.

[RunFlowRepository:711](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/repo/RunFlowRepository.kt#L711) queues full-state workout PATCHes, replacing earlier pending payloads. [PlanMappers:200](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/sync/PlanMappers.kt#L200) preserves dirty local workouts. [SyncManager:837](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/sync/SyncManager.kt#L837) merges plans. The inspected [mobile workout route:31](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/src/app/api/mobile/v1/workouts/[id]/route.ts#L31) checks ownership and applies allowed fields, but has no base-revision comparison. A pending local full state can overwrite a concurrent Web edit. Preserving dirty rows alone does not detect this conflict.

[SyncManager:523](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/sync/SyncManager.kt#L523) handles 401, Retry-After/429, retry counts and dead letters. A future 409 revision conflict must get its own recoverable state, rather than fall through the current permanent-4xx branch. [RunFlowRoot:184](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/RunFlowRoot.kt#L184) shows pending count. This should lead to actionable per-operation status, not imply every local change has synced. Never replace this system with an in-memory retry loop.

### A06 — DTO compatibility and load provenance (P0/P1)

**Observed.** [Api:31](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/net/Api.kt#L31) tolerates unknown fields and omits defaults/nulls. [Api:509](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/net/Api.kt#L509) defines workout fields. Its explicit JSON patch adapter at line 543 distinguishes cleared links. The client mixes `/api/mobile/v1` with Web `/api/plans` and `/api/plan-advanced` routes ([Api:886](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/net/Api.kt#L886)). There is no operation capability negotiation in these inspected DTOs. Tolerance for additive JSON does not make changed units, enum meanings or null semantics compatible.

[TrainingLoad:75](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/core/math/TrainingLoad.kt#L75) steps every day with exponential 42/7 constants, a zero seed and optional warmup. Its effective-TSS resolver at line 198 uses positive-value fallbacks. Thus Android does not share the calendar's `2/(N+1)` formula, but known zero versus missing and estimate provenance remain shared gaps. [RunFlowRepository:1576](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/repo/RunFlowRepository.kt#L1576) overlays fresh server VDOT/aerobic values on local analytics, with offline fallback. Report calculation version, origin, timestamp, seed and coverage. Do not equate server-preferred values with all analytics being server-computed.

### A07 — Room, account transition and backup (P0 migration safety / P1 portability)

**Observed.** [AppDatabase:640](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/db/AppDatabase.kt#L640) is Room v18, `exportSchema = false`, with explicit migrations through 17→18 at line 927. The inspected tables do not carry a general account-owner column. Account isolation depends on lifecycle coordination. [SettingsRepository:345](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/repo/SettingsRepository.kt#L345) binds hydrated profile provenance to account and origin. [SyncManager:288](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/sync/SyncManager.kt#L288) restores a Web profile with a backup. [RunFlowRepository:1488](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/repo/RunFlowRepository.kt#L1488) detaches remote state. Distinguish keeping local data from deleting it. Upstream adds chat/export/recovery-cache cleanup, not general multi-account row ownership.

[LocalBackupManager:105](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/core/export/LocalBackupManager.kt#L105) exports version 2 profile, activities, workouts, goals, daily entries, snapshots, chat and selected analytics settings. It is considerably broader than baseline Web privacy export, but does not include every dashboard/theme preference. Restore validates first, clears outbox/cursors, makes goals local and strips activity server IDs in a transaction ([LocalBackupManager:191](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/core/export/LocalBackupManager.kt#L191), [LocalBackupManager:295](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/core/export/LocalBackupManager.kt#L295)). DataStore settings follow separately. Settings uses a durable restore marker and disables connection ([SettingsScreen:154](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/screens/SettingsScreen.kt#L154)). Preserve this sequencing and test interruption, rather than calling restore wholly atomic across Room/DataStore.

**Proposal.** Export schema history, migrate without destructive fallback and use the per-account database decision in S0-D for pending operations and imported data. Guest-to-account import must be reviewed and consented, with stable source IDs. Never infer upload consent from sign-in or backup restoration. Publish separate manifests for privacy export, workout files and a restorable archive.

### A08 — Coach and provider boundaries (P1, P0 before expanding writes)

**Observed.** [AiCoachRepository:101](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/ai/AiCoachRepository.kt#L101) is authenticated server chat with incremental Room cache and offline rereading. [AiCoachScreen:281](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/screens/AiCoachScreen.kt#L281) sends chat text/activity context. This is not a native plan-proposal review/apply surface. Shared Web provider permission and mutation concerns F07 affect Android through the backend even though Android has no MCP client editor.

**Proposal.** Slice 2 native typed change cards carry the same stateless diff and acknowledged receipt as Web/MCP. Advice cannot appear applied. Offline chat has an explicit unavailable-send state. Do not make a model responsible for calculating authoritative units, revisions, load or permission checks. Tests use a deterministic fake provider by default. Real provider QA is separately authorized and records actual provider/model/fallback, cost boundary and grant selection.

### A09 — Health Connect and readiness (P1)

**Observed.** [HealthConnectManager:43](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/health/HealthConnectManager.kt#L43) separates activity and recovery read permissions. Per-metric daily import and permission handling exist at lines 136/175/353, with optional history/background support at line 456. [SettingsScreen:691](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/screens/SettingsScreen.kt#L691) requests categories independently and reports unavailable provider/import errors. Upload consent is separate at line 880. [SettingsRepository:548](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/repo/SettingsRepository.kt#L548) gates historic health upload by consent date. [ReadinessSync:24](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/sync/ReadinessSync.kt#L24) preserves dirty rows, otherwise accepts strictly newer server timestamps and maps unavailable to null. [ReadinessScoring:216](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/domain/readiness/ReadinessScoring.kt#L216) has an explicit unavailable state.

**Proposal.** Expose these states consistently in Today, Health and Web. Preserve per-metric source/manual ownership across sync. A generic `sync` source loses original provenance. A clock timestamp and a row-wide dirty flag are insufficient for two devices editing different daily fields. Separate local read permission, local import toggle, server upload consent/history scope and provider sharing. Revocation stops future reads/uploads/provider inclusion as applicable. Explain retained records and offer separate deletion, never silently delete existing data or equate revocation with consent to upload elsewhere. Web-only readiness needs an explicit computation path later. Missing Android sync is not “ready to train.”

### A10 — Settings, theme, exports and native performance (P1/P2)

**Observed.** [SettingsRepository:50](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/repo/SettingsRepository.kt#L50) and setters at line 510 maintain meaningful local layout/widget/metric choices. [Theme:29](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/theme/Theme.kt#L29) supplies native light/dark/dynamic/AMOLED roles. [Type:14](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/theme/Type.kt#L14) uses bundled Google Sans Flex. Preserve them. Web's proposed Source Sans 3 is not a requirement to replace Android typography.

[PlanScreen:868](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/screens/PlanScreen.kt#L868) exports ZWO with active FTP and FIT at line 901. [Api:892](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/net/Api.kt#L892) describes server PDF/CSV and local fallback. Fallback parity and unsupported target loss need fixtures. Activity DAO exposes all rows ([AppDatabase:297](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/db/AppDatabase.kt#L297)). List/analytics memory and main-thread work need profiling with large synthetic history, not copied React bundle fixes. No native performance or accessibility measurement was made.

## Web finding disposition and staged acceptance

All original F01–F10 remain open until their named acceptance passes. The sibling audit owns its original evidence and full roadmap. This document narrows C1 without dropping later work.

| ID | Android disposition and source qualification | Stage and acceptance |
|---|---|---|
| F01 | Web sample is a live editor. Native shares affected backend data, with no equivalent sample route established. | Slice 0, C1-1, P01, T01. |
| F02 | Web label/input conversion can change physical values. Native edits explicitly in kg/cm and has a separate imperial usability gap. | Canonical Web fix in Slice 0 C1-1, P02, T02. Native imperial editor follows without changing metric wire units. |
| F03 | Native activity cursors/paged fallback and exponential daily load already exist. Web fixed history and load formulas differ. Native plan completeness also fails at the 400-workout service cap. | Cap/partial-prune repair in Slice 0 C1-4 and T03. Date identity C1-5/T04. Full history coverage, load provenance, zero/missing and formula unification remain P05 after C1, T03–T05. |
| F04 | Post-write MCP safety/forecast and structured native REDUCE require validated proposed-state calculation. | Explicit adaptation effects and REDUCE gate in C1. Stateless reviewed transforms in Slice 2 P06/P08/T06–T07. Load forecast unification P05/T05 follows separately. No “safe load” claim before its gate. |
| F05 | Native local snapshot undo exists. Attempted-create cancellation, full-plan overwrite and cross-entity scope remain gaps. | S0-A C1-2, targeted Move inverse in C1-5/6, T07/T08. Bulk/AI/MCP receipts in Slice 2. Phase/threshold/multi-goal recovery P14 stays gated. |
| F06 | Native composition state/drafts and Web URL/handoff handling lose context by different mechanisms. | Move selection/date/process restoration C1-6, T10. Broader route shell/wizard/onboarding fixes P09 in C2. Record remains top-level. |
| F07 | Existing chat/provider plumbing does not provide reviewed exact mutation across surfaces. Upstream MCP read-only scopes and ownership improvements are retained. | Dual-auth repair C1-4/T09. General coach/native/MCP Diff + Apply and receipts Slice 2, P06/P12, T06–T09. Domain grants and weekly evidence review C2, T13. |
| F08 | Native local DataStore layouts/metrics/theme options exist. Shared revisioned preferences remain missing. | P10 in C2, T11. C1 preserves local choices and states their device scope. |
| F09 | Web DOM keyboard/focus defects require Web fixes. Native Compose needs its own accessibility evidence. | Changed C1 controls get keyboard/TalkBack/large-font checks. Remaining Web/native access work P01/P09/P11 in C2, T10 and accessibility gates. No native reproduction claimed. |
| F10 | Native backup v2 is broad. Updated Web export and native file paths still need fidelity/performance checks. | Bounded restore C1-2 and migration/upgrade protection C1-3/5/6, T14. Profiling P11 in C2. Archive/workout interoperability P13/P16 in C3, T12/T14. |

## Pinned implementation anchors

- Models are [Goal](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/prisma/schema.prisma#L515), [Workout](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/prisma/schema.prisma#L604), [PlanSnapshot](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/prisma/schema.prisma#L1259), [DailyFitness](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/prisma/schema.prisma#L431), [DailyHealthLog](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/prisma/schema.prisma#L499) and [DailyReadinessRecord](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/prisma/schema.prisma#L1167). [User](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/prisma/schema.prisma#L11) has no trainingTimezone at this baseline.
- [snapshot helper](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/src/lib/plans/snapshot.ts#L4) already accepts a transaction client. Its [undo selection](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/src/lib/plans/snapshot.ts#L88) excludes coaching summaries. C1 targeted Move must not invoke its whole-plan restore.
- [Room definition](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/db/AppDatabase.kt#L640) declares version 18 and exportSchema=false. [offline generation](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/repo/RunFlowRepository.kt#L1066) supplies the actual 09:00 race, 00:00 start and 07:30 workout pattern. [PlanMappers](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/data/sync/PlanMappers.kt#L41) supplies the server-midnight behavior.
- [readiness POST](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/src/app/api/mobile/v1/readiness/daily/route.ts#L70) currently upserts by owned date without a conditional version. [mobile authentication](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/src/lib/mobile/auth.ts#L146) is the existing shared identity helper, whose session/JWT behavior must be retained.
- [AddWorkout DatePickerDialog](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/screens/PlanScreen.kt#L1045), [MaterialExpressiveTheme and AMOLED](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/theme/Theme.kt#L158), [SegmentedCardShapes](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/theme/Theme.kt#L132), [semanticColors](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/theme/Color.kt#L139) and [typography](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/ui/theme/Type.kt#L14) establish the native reuse points.
- [StructuredWorkoutV2](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/domain/plan/structured/StructuredWorkoutV2.kt#L14) defines the fixture tree. The [player flattening](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/main/java/com/runflow2/app/domain/plan/structured/StructuredWorkoutV2.kt#L125) inserts setRest between repeat iterations. [modify_workouts_batch](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/src/lib/mcp/tools/workouts.ts#L637) is the existing MCP tool extended in Slice 2.

## C1 delivery boundary and reviewable PR sequence

C1 is **six PRs total**, including Slice 0. P00–P16 below are retained roadmap traceability labels, not additional C1 PRs. Each PR carries its focused tests and review. Later capability/load/receipt work is excluded from these six PRs. The source baseline remains pinned until implementation chooses an updated base explicitly.

| PR | Slice and bounded scope | Acceptance gate |
|---|---|---|
| C1-1 | Slice 0 Web sample isolation and canonical biometric input/validation, S0-F01/F02. Preserve public generation and no-history onboarding. | T01/T02 and keyboard access for changed controls. No mass profile correction. |
| C1-2 | Slice 0 Android cancellation/dependency/backup repairs S0-A/B/C, transactional offline plan creation and outbox-only FTP from S0-G. | Lost-response/restart regressions, transaction rollback, bounded restore through Settings, dependency scheduling with consent off. Retain upstream create IDs and attempt markers. |
| C1-3 | Slice 0 account database isolation S0-D and ongoing same-day readiness reconciliation S0-E, including the narrow conditional readiness server contract. Own the sole additive Room v18→v19 migration, including prepared date/revision/queue fields needed by C1-5. | A/guest/B/origin isolation, old database recovery, Web + Android same-day merge and upload-ack race. Keep the existing health consent boundary. |
| C1-4 | Slice 0 server adaptation persistence S0-F, import request binding S0-G, complete legacy plan lists S0-H, explicit adaptation effects S0-I and scoped dual auth S0-J. | Later GET matches persisted adaptation, atomic import with retries, 401-workout plan list, no background completion mutation, JWT/session ownership tests. |
| C1-5 | Slice 1 additive Goal/Workout revisions, date-only adapters and `User.trainingTimezone`, Prisma Migrate SQL, activation of the v19 date/revision/queue fields prepared in C1-3, legacy writer coverage and conditional PATCH/409. | Concurrency, old APK contract, date fixtures, migration rollback protection, replay before revision checks and targeted inverse patch. No new UI gate opens until every writer participates. |
| C1-6 | Slice 1 native Material 3 Move, optimistic edits and targeted Snackbar Undo using existing snapshots/outbox, plus Web single-workout revision adapter and changed-control accessibility. | T04/T07/T08/T10, 5–8 focused androidTests, API 29 smoke, existing API 35 CI, one physical prior-signed APK upgrade. Recording stays one tap away. |

**C1 cut line is after C1-6.** C1 supports safe single-workout Move on the candidate client/server contract. It does not claim complete load parity, arbitrary bulk recovery, receipt-backed coaching or safe concurrent writes from an APK that supplies no revision. The strict-plan compatibility rule below closes that limitation explicitly. Structured REDUCE is gated on correctness and remains outside the new C1 Move promise. Suppress the existing one-tap structured REDUCE affordance where top-level and interval targets disagree until Slice 2 supplies its validated transform. Do not silently flatten or export contradictory prescriptions.

Slice 2 starts stateless preview/apply, `PlanOperationReceipt`, receipt-scoped undo for bulk, AI and MCP, and the structured REDUCE fixture below. Load-engine unification and capability negotiation are separately scoped follow-ons. C2 then adds the daily workspace, shared preferences, health provenance and weekly review. C3 adds interval compliance, season scenarios, analysis depth and portable archive interoperability. Keep Record as a top-level tab in every stage.

## Slice 0 account and readiness contracts

### Per-account database choice

Use one Room file per `(normalized origin, authenticated user ID)` and an independent guest file. A deterministic opaque filename may hash that pair. The hash is a routing identifier, not encryption. A persisted workspace manifest outside those files records scope and migration stage. Scope DataStore profile hydration, readiness timestamps, server metrics, upload grants and AI session metadata with the same workspace. Theme/AMOLED/voice preferences can remain device-local. Do not add owner columns across every existing table.

On sign-out or origin change, first disable sync and increment a session generation. Cancel/join worker and repository operations, close observers and the old database, then clear credentials and activate the intended file. Every response validates captured origin, user and generation before applying to its captured database. Cancellation alone cannot undo a server commit. Leave attempted operations in A's file and reconcile them with their original keys only after A reconnects. Never replay them with B's credentials. In-memory analytics, chat, exported files and recovery caches follow the active scope.

Preserve unsynced and dead-letter work in A's closed file. Sign-out does not silently erase it or copy it to guest. Guest-to-account import is a separate consented action with counts and stable source IDs. On the first split, fence sync and checkpoint/close the v18 database, make a recovery copy and atomically move it under a trustworthy stored account/origin identity using a durable manifest. If identity is unknown, or the database may contain previously detached mixed-account data, quarantine it for explicit local recovery/export. Do not infer ownership from a goal name, `isLocalOnly`, or the currently signed-in account. A fresh guest/B file contains none of those rows. Resume an interrupted file move deterministically before opening Room. Do not delete the recovery copy until migration and user-visible data checks complete. Backup restore targets the selected guest/local recovery workspace with uploads disabled.

### Readiness reconciliation without a new load engine

The existing models have different jobs. `DailyHealthLog` stores dated raw health fields such as steps/weight. `DailyReadinessRecord` stores component/override JSON and derived score/state. `DailyFitness` stores load aggregates. Do not rename them to invented health/fitness models or use readiness transport as authority to replace all three.

Maintain a last-acknowledged readiness base per day and a local changed-field mask. Read the current server day before pushing a dirty row and compare base/local/server per editable input field. Disjoint edits merge. Equal edits converge. Competing edits to the same field retain local intent and require explicit resolution. Example base `{sleepMinutes:420, stressLevel:2}`, Android `{sleepMinutes:450, stressLevel:2}`, Web `{sleepMinutes:420, stressLevel:4}` merges to `{sleepMinutes:450, stressLevel:4}`. Missing and explicit null remain distinct. Preserve manual override and input provenance. Treat derived score/components as one coherent recomputed set with method/coverage, or invalidate the cache and show unavailable until recomputation. Never combine a new input with an old score and present it as fresh.

Add a narrow conditional readiness write using a server-issued row version/ETag. All Web and mobile readiness writers advance it. The comparison and update occur in one transaction. A stale conditional write returns a real 409 with the owned current day and requires remerge. Legacy unconditioned writes still advance that version, so new clients detect their changes. This improves convergence but cannot reconstruct old clients' absent field intent. Avoid claiming perfect merge for a blind legacy full-day overwrite.

Pull a bounded overlapping history window every allowed sync, independently of first push, and retain separate pull progress. Push only consent-eligible dates/fields. On success merge the canonical response and mark clean only if the local generation/mask still matches the sent version. An edit made during upload remains dirty. Do not set `dirty=false` for an entire list of days after concurrent local edits. No score engine unification or health provider scope expansion is needed for this repair.

## Slice 1 data, PATCH and Undo contract

### Actual models and migrations

Extend existing `Goal` with monotonic `planRevision` and existing `Workout` with monotonic `revision`. Keep `PlanSnapshot.snapshot` compatible with its workout-array readers. Add nullable metadata for a targeted edit's request key/hash, actor, target workout IDs, changed fields and base/result revisions. C1 reuses PlanSnapshot for narrow replay/undo metadata, including a stored canonical response and its request hash. Add an explicit scope distinguishing legacy whole-plan snapshots from targeted edits. Legacy latest-snapshot queries and restore-by-ID must reject targeted records, in both Web and Room. A one-workout before-image must never enter a restore routine that replaces an entire goal. Targeted history uses its own snapshot ID and field mask. `PlanOperationReceipt` begins in Slice 2. Existing `operation='coaching_summary'` records are never undo candidates, including lookup by explicit ID. The existing snapshot helper already excludes them. Do not describe that filter or its transaction-client parameter as missing.

Add nullable `User.trainingTimezone` as an explicit IANA zone in C1-5, together with date-only schedule/race/start fields and compatibility adapters. Obtain or confirm the timezone from the athlete's known setting. Unknown remains unknown. Do not backfill a timezone from IP, a midnight timestamp or the server's environment. Activities retain their actual start/completion instants. Daily health dates use the declared training timezone for new observations and preserve source dates for old records. Migrate each actual model deliberately, including `DailyReadinessRecord`'s mapped `_date` and `daily_readiness_records` names and `DailyHealthLog.date` already being `@db.Date`.

Use reviewed **Prisma Migrate SQL**, including backfill, constraints, index/locking impact and staging verification. `npm run db:push` exists but is not the migration procedure. Preserve legacy columns during old APK support. Export Room schemas, create explicit `MIGRATION_18_19`, validate synthetic and actual prior-APK databases, and never use destructive fallback. C1-3 owns the one immutable v18→v19 migration and includes the date fixtures plus nullable revision/snapshot/queue/readiness-base fields needed by C1-5. The per-account file split preserves schema v18 until each selected file is upgraded to v19. C1-5 activates strict server revision/date behavior without editing an already released migration. Gate operations on incomplete migration or ambiguous dates.

### Monotonic revisions and all writers

Use nonnegative integer revisions, initialized to 0 for existing rows and advanced by the server, never by wall-clock time or a client-supplied new value. The mutation transaction locks the owned Goal and checks required revisions before applying a minimal field patch. Workout changes advance Workout.revision. Creation/deletion/membership and Goal metadata changes advance Goal.planRevision. A batch can advance the goal multiple times, with the final value returned. Monotonicity is required, not consecutive operation numbering.

Inventory all writers before the feature gate opens with pinned-source searches for Prisma Goal/Workout create/update/delete/upsert/updateMany and raw SQL. This includes Web Calendar/Studio, mobile PATCH/create/delete/import, bulk/copy-week/regeneration/progression, snapshot restore, MCP workout/goal/phase/threshold tools and explicit pace recalculation. Route them through transaction-aware helpers. Reviewed PostgreSQL revision triggers provide a backstop for legacy and raw-SQL writes, with tests for Goal bumps on Workout insert/update/delete and membership changes. Define trigger ownership so the helper does not also double-increment the same row. The Goal trigger must not recurse. Serialize multi-goal changes in stable goal-ID order and retry transaction deadlocks without reporting partial success. Existing automatic completion adaptation is disabled in Slice 0. Any future background mutation needs an explicit base and the same revision path.

A field-only patch must not run unrelated target derivation on a date-only Move. Preserve structured steps, completion/activity links, thresholds and other workouts. Snapshot-before-image, canonical mutation, revision advance and replay result commit together. Cache invalidation follows commit. Failure of an external notification/cache refresh does not convert an already committed edit into an untracked retry.

### Concrete mobile PATCH contract

Proposed `PATCH /api/mobile/v1/workouts/{id}` accepts a minimal body plus `Idempotency-Key`. C1 Move supports the following request and success shape. The IDs are synthetic.

```json
{
  "request": {
    "headers": {"Idempotency-Key": "move-7d86e0"},
    "body": {
      "expectedPlanRevision": 12,
      "expectedWorkoutRevision": 4,
      "scheduledDate": "2026-12-06"
    }
  },
  "success": {
    "id": "w1", "goalId": "g1", "scheduledDate": "2026-12-06", "revision": 5,
    "planRevision": 13,
    "snapshotId": "s1",
    "replayed": false
  }
}
```

Keep the existing flat workout response shape and add metadata fields, so legacy readers keep their contract. The revision fields are required nonnegative integers for strict editing, `scheduledDate` is a validated ISO date-only string, and the key is 1–128 allowed identifier characters. Ownership and grants are checked before returning any stored replay or canonical state. Scope key uniqueness to actor + mutation family and bind canonical normalized body + goal/workout IDs. Check for an existing same-key/same-body committed result **before** checking today's revision. Otherwise a lost-response retry becomes a false conflict. Reusing the key for a different body returns 422 `IDEMPOTENCY_KEY_REUSED`. Concurrent same-key calls resolve to the one committed snapshot/result. Exclude request-bound PlanSnapshot rows from legacy 50-snapshot pruning so their replay metadata and before-images remain available. Bind each to its actor and request key, and return the stored result snapshot even if later edits changed the live workout. This is narrow C1 request dedupe, with no global operation ledger or expiration scheme.

A real revision mismatch returns HTTP **409**, never success with a warning and never the current generic permanent-4xx dead-letter behavior. The proposed response schema and fixture are below. Only the authenticated owner's permitted canonical fields appear. No profile, health record, foreign ID, internal exception or token enters the response.

```json
{
  "type": "object",
  "required": ["error", "workoutId", "goalId", "expected", "current", "canonical", "resolution"],
  "additionalProperties": false,
  "properties": {
    "error": {"const": "REVISION_CONFLICT"},
    "workoutId": {"type": "string"},
    "goalId": {"type": "string"},
    "expected": {"$ref": "#/$defs/revisions"},
    "current": {"$ref": "#/$defs/revisions"},
    "canonical": {
      "type": "object",
      "additionalProperties": false,
      "required": ["scheduledDate", "isCompleted", "revision"],
      "properties": {
        "scheduledDate": {"type": "string", "format": "date"},
        "isCompleted": {"type": "boolean"},
        "revision": {"type": "integer", "minimum": 0}
      }
    },
    "resolution": {"const": "REVIEW_CURRENT_STATE"}
  },
  "$defs": {
    "revisions": {
      "type": "object", "additionalProperties": false,
      "required": ["planRevision", "workoutRevision"],
      "properties": {
        "planRevision": {"type": "integer", "minimum": 0},
        "workoutRevision": {"type": "integer", "minimum": 0}
      }
    }
  }
}
```

```json
{
  "error": "REVISION_CONFLICT",
  "workoutId": "w1",
  "goalId": "g1",
  "expected": {"planRevision": 12, "workoutRevision": 4},
  "current": {"planRevision": 14, "workoutRevision": 6},
  "canonical": {"scheduledDate": "2026-12-07", "isCompleted": false, "revision": 6},
  "resolution": "REVIEW_CURRENT_STATE"
}
```

401 remains authentication, 403 a disallowed operation, 404 hides a missing/foreign entity, 422 invalid input or key reuse, and 428 `REVISION_REQUIRED` is an old-client upgrade requirement on a strict plan. Only a genuine competing state uses 409 Conflict UI. Network failures remain pending/retryable with the original key. 429 respects Retry-After. A plan-only mismatch may conservatively require review even when the workout itself is unchanged. The UI can fetch the owned change summary rather than disclosing unrelated workouts in the error body.

### Existing PlanSnapshot and sync_queue support targeted Undo

In one Room transaction save the selected workout's before-image/changed-field mask into the existing snapshot system, update the local row optimistically and enqueue the exact minimal patch with expected revisions, key, workspace generation and snapshot ID. Preserve unsent local intent across process death. Local-only plans use local revision counters and the same inverse-patch rules, with no server claim. Do not call whole-plan `undoLastEdit(goalId)` for a single-workout Snackbar action. The existing generic Undo action must skip targeted snapshots so it cannot consume a partial before-image as a whole plan.

For **never-attempted** Move, Undo removes just that queue item and reverses only its fields if the local revision still matches its after-image. Leave unrelated workouts and later same-workout edits intact. For **attempted or acknowledged** Move, resolve/retry the original key first, then enqueue a new keyed inverse patch using the acknowledged after revision. If another edit has changed the target, return a real conflict and let the athlete inspect current state. Do not cancel an in-flight request as proof that no commit happened. For unrelated later plan changes, reread the current owned Goal, verify the target workout's after revision/field mask and submit the inverse against the current plan revision. A race during that check produces 409. No full-plan snapshot replacement occurs.

Extend the existing durable attempt marker to update/profile sends before issuing HTTP, so cancellation/coalescing can distinguish never-sent work from an uncertain commit. Queued edits to the same workout preserve order. Coalesce only never-attempted requests with a known common base, producing matching snapshot metadata. Keep attempted payload/key pairs immutable. Do not silently replace an attempted full-state payload and reuse its key. Acknowledge a queue item without clearing dirty state if a later item exists. Legacy full-state rows that lack a known base remain exportable/reviewable and do not acquire a guessed revision. The athlete must choose the desired changed fields against canonical state before they enter strict editing.

## Native interaction design

Retain **Today, Plan, Record, Analytics, Athlete**, with Record a one-tap top-level start/resume destination in every release. Coach and Health remain directly accessible from Today/Athlete and contextual sessions. There is no later migration that hides Record behind another destination.

C1 adds **Move** to the workout action surface in `PlanScreen.kt`, using Material 3 `DatePickerDialog`. The screen already uses that dialog for AddWorkout, so reuse its UTC picker-millis → LocalDate conversion and extend it for Move. Quick day choices can apply in 1–2 taps. A calendar date selection confirms once and updates the row optimistically. Show “Saved on this device” or “Waiting for connection” until acknowledgment, with Snackbar **Undo** and a persistent pending/error entry. Do not add a generic confirmation screen to every single-workout edit.

Multi-workout, AI and MCP changes use **Diff + Apply** in Slice 2, showing exact before/after fields and affected structured targets. Advice remains advice until applied. Cancel/back preserves the draft without changing training rows. Real 409 responses show local intent and current owned state with explicit “Keep server version” or “Review and apply” choices. Reapply uses the reviewed current base and a new key. Empty, loading, unavailable, stale and error are distinct states. A timeout does not imply failure to commit.

Use existing `MaterialExpressiveTheme`, `MaterialTheme.colorScheme`, `MaterialTheme.semanticColors`, `MaterialTheme.typography`, `SegmentedCardShapes` and `withAmoledBlack`. Preserve Google Sans Flex, dynamic color and AMOLED choices. No copied hex colors or new hard-coded sp scale. Status meaning uses text/shape as well as semantic color. Use stable-key lists, route arguments/SavedStateHandle for date/workout/selection and durable drafts, system/IME insets, TalkBack focus return and at least 48dp touch targets. Date refresh handles midnight and timezone change. Recording state is independent of navigation. Web continues to own dense season/bulk authoring and wide analysis, with owned context in native handoff links.

## Room v18→v19 LocalDate backfill fixture

Observed inputs are mixed. Server UTC-midnight strings are converted to local midnight by `PlanMappers.serverDateToEpochMillis`. `createPlanOffline` stores plan start at 00:00, generated workouts at **07:30**, and race date at **09:00**. A migration that assumes every persisted timestamp is UTC or local midnight is incorrect.

Add nullable ISO `scheduledDateLocal`, `raceDateLocal` and `planStartDateLocal` fields, alongside preserved legacy millis and migration provenance/status. A known clean server date wins. Dirty/local records use a **known original storage zone**, not the device's timezone at migration. A saved migration-zone guess can produce a suggested day but cannot make unknown historical provenance resolved. If neither source is reliable, retain legacy data, set canonical date null and show date review before sync/edit. Do not replace a dirty local date with the server date merely because it is available. Transform before-images and queued date payloads using the same evidence, keeping original payloads until review/replay is resolved. Activity instants never pass through this backfill.

The fixture envelope has `field` in `scheduledDate|raceDate|planStartDate`, integer `legacyEpochMillis`, nullable IANA `originalStorageZone`, nullable `serverDate`, boolean `dirty`, and output `{date: ISO-date|null, status: resolved|needs_review, source: server|known_zone|unknown}`. `legacyEpochMillis` stays unchanged in storage. The values below are synthetic source-pattern fixtures, not a sampled user database.

```json
[
  {
    "case": "server-clean",
    "field": "scheduledDate",
    "legacyEpochMillis": 1774742400000,
    "originalStorageZone": null,
    "serverDate": "2026-03-29",
    "dirty": false,
    "expected": {
      "date": "2026-03-29",
      "status": "resolved",
      "source": "server"
    }
  },
  {
    "case": "local-midnight",
    "field": "planStartDate",
    "legacyEpochMillis": 1774738800000,
    "originalStorageZone": "Europe/Berlin",
    "serverDate": null,
    "dirty": true,
    "expected": {
      "date": "2026-03-29",
      "status": "resolved",
      "source": "known_zone"
    }
  },
  {
    "case": "generated-0730",
    "field": "scheduledDate",
    "legacyEpochMillis": 1774762200000,
    "originalStorageZone": "Europe/Berlin",
    "serverDate": null,
    "dirty": true,
    "expected": {
      "date": "2026-03-29",
      "status": "resolved",
      "source": "known_zone"
    }
  },
  {
    "case": "race-0900",
    "field": "raceDate",
    "legacyEpochMillis": 1774767600000,
    "originalStorageZone": "Europe/Berlin",
    "serverDate": null,
    "dirty": true,
    "expected": {
      "date": "2026-03-29",
      "status": "resolved",
      "source": "known_zone"
    }
  },
  {
    "case": "dst-first-0230",
    "field": "scheduledDate",
    "legacyEpochMillis": 1792888200000,
    "originalStorageZone": "Europe/Berlin",
    "serverDate": null,
    "dirty": true,
    "expected": {
      "date": "2026-10-25",
      "status": "resolved",
      "source": "known_zone"
    }
  },
  {
    "case": "dst-second-0230",
    "field": "scheduledDate",
    "legacyEpochMillis": 1792891800000,
    "originalStorageZone": "Europe/Berlin",
    "serverDate": null,
    "dirty": true,
    "expected": {
      "date": "2026-10-25",
      "status": "resolved",
      "source": "known_zone"
    }
  },
  {
    "case": "unknown-original-zone",
    "field": "scheduledDate",
    "legacyEpochMillis": 1774738800000,
    "originalStorageZone": null,
    "serverDate": null,
    "dirty": true,
    "expected": {
      "date": null,
      "status": "needs_review",
      "source": "unknown"
    }
  },
  {
    "case": "dirty-server-differs",
    "field": "scheduledDate",
    "legacyEpochMillis": 1774848600000,
    "originalStorageZone": "Europe/Berlin",
    "serverDate": "2026-03-29",
    "dirty": true,
    "expected": {
      "date": "2026-03-30",
      "status": "resolved",
      "source": "known_zone"
    }
  }
]
```

An Instant plus a known IANA zone maps deterministically even during a repeated DST hour. Both fall-back instants in the fixture keep 25 October. Never manufacture a local nonexistent 02:30 during spring-forward. If an imported wall-time lacks an offset/zone and falls in a gap/overlap, retain it as unresolved rather than selecting an offset. Changing the device to UTC−12 or UTC+14 after migration leaves canonical dates unchanged. Tests must cover clean/dirty records, snapshots, pending edits, race/start fields and migration restart, not just a single current workout row.

## Slice 2 stateless operations and structured REDUCE

After the C1 cut line add `POST /api/plans/{goalId}/operations/preview` and `/operations/apply` as proposed endpoint names. Preview is stateless and reads the owned current base, validates scope/grants and returns normalized operations, expected revisions, exact diff, input/evidence versions and a deterministic hash. It writes no training data or persisted proposal. Apply accepts those operations/hash plus `expectedPlanRevision` and `idempotencyKey`, recomputes deterministically without another LLM call, rechecks revisions/ownership/grants and atomically commits the change with `PlanOperationReceipt` and scoped before/after values. A changed input/base requires a new review. No persisted proposal tables, expiration timers or garbage-collection subsystem are part of this design.

A proposed `PlanOperationReceipt` contains owner, affected Goal/Workout IDs, key/body hash, operation kind, base/result revisions, changed-field before/after images, result and optional `undoOf` receipt. Cover all mutated entities or reject the operation. Goal metadata and athlete threshold changes require explicit additional scope before enabling them. Preserve activity links, completed history and historical threshold provenance. `undo_operation` creates a new conditional inverse operation, restores only the receipt's fields and refuses intersecting later edits. Legacy PlanSnapshot remains labeled legacy recovery and excludes coaching summaries. External delivery is a separate state with no implied rollback.

MCP uses concrete arguments on existing mutation tools. A single `dryRun:true` call returns the complete diff without creating a proposal ID. Keep `modify_workouts_batch`'s existing `updates` input and normalize it into the shared operations service. After explicit athlete approval, send `dryRun:false`, identical normalized operation, `expectedPlanRevision` and stable `idempotencyKey`. `undo_operation` takes the acknowledged operation ID plus the current expected revision and a new key. Example proposed tool input/output envelope follows. No tool or endpoint is claimed implemented here.

```json
{
  "previewCall": {
    "tool": "modify_workouts_batch",
    "arguments": {
      "goalId": "g1", "dryRun": true, "expectedPlanRevision": 14,
      "updates": [{"workoutId": "w1", "scheduledDate": "2026-12-08"}]
    }
  },
  "applyCallAfterApproval": {
    "tool": "modify_workouts_batch",
    "arguments": {
      "goalId": "g1", "dryRun": false, "expectedPlanRevision": 14,
      "idempotencyKey": "mcp-move-bb08",
      "updates": [{"workoutId": "w1", "scheduledDate": "2026-12-08"}]
    }
  },
  "undoCall": {
    "tool": "undo_operation",
    "arguments": {"operationId": "op1", "expectedPlanRevision": 15, "idempotencyKey": "undo-op1-1"}
  }
}
```

Public generation remains unauthenticated/stateless within its existing rate limits. Private writes recheck real MCP scopes and owned related IDs. Do not treat prose approval from a model as an athlete grant. Cross-goal/phase/threshold receipt coverage and per-domain health/nutrition grants are separately gated. Capability negotiation can be added later with actual supported schemas and versioned endpoints. It is not a C1 prerequisite.

### Idempotent StructuredWorkoutV2 REDUCE algorithm

REDUCE takes an **absolute target total** and an immutable original snapshot/hash + base workout revision. Recompute from that original on every preview/retry. Never apply `current * 0.75` repeatedly. The same key/body returns the same committed result before stale-base checks. A second intentional reduction needs a new reviewed base/key. Only incomplete workouts are eligible. Preserve scheduled date, goal, ID, activity/completion fields and source links. The operation receipt records original structured source, snapshot/hash and transform version. The fixture hash is SHA-256 of UTF-8 compact JSON with recursively sorted keys and no whitespace. Production canonicalization must have a shared TS/Kotlin fixture rather than depend on map insertion order.

For v2 finite all-time steps, expand a bounded virtual occurrence list in player order, including nested repeats and `setRest` exactly `times-1` between iterations. Reject excessive depth/count rather than silently truncating. Multiply each original integer duration by targetTotal/originalTotal. Floor each result, then distribute remaining seconds by largest fractional remainder with stable traversal index as tie-break. Reject targets that would produce zero-duration required steps. The sum must equal the requested target exactly. Keep repeat structure when every corresponding iteration remains identical. If rounding differs across iterations, expand only that repeat losslessly, retain occurrence-to-original-path provenance in the receipt, and expose the structure change in Diff. Do not silently alter repeat counts or omit set rests.

Use the same deterministic rule in TS/Kotlin fixtures. Preserve pace/HR/power/RPE intensity targets for this **volume reduction**. Recompute top-level duration from transformed steps. Homogeneous distance workouts use an explicit meter quantum and analogous exact-total rule. Mixed time/distance/lap-press/unknown schemas require an explicit dimension or return 422 unsupported, without estimating duration from an unstated pace. Recompute distance/load only with supported targets and a pinned method/threshold. Otherwise return null/unknown with a reason, never keep stale plannedTss or invent an exact forecast. The executable prescription, editor, guided player and supported export must agree.

```json
{
  "original": {
    "id": "w1",
    "revision": 7,
    "targetDuration": 480,
    "plannedTss": null,
    "structuredSteps": {
      "version": 2,
      "source": "engine",
      "steps": [
        {
          "kind": "warmup",
          "duration": {
            "type": "time",
            "seconds": 60
          },
          "target": {
            "type": "free"
          }
        },
        {
          "kind": "repeat",
          "times": 2,
          "setRest": {
            "type": "time",
            "seconds": 30
          },
          "steps": [
            {
              "kind": "work",
              "duration": {
                "type": "time",
                "seconds": 120
              },
              "target": {
                "type": "free"
              }
            },
            {
              "kind": "recovery",
              "duration": {
                "type": "time",
                "seconds": 60
              },
              "target": {
                "type": "free"
              }
            }
          ]
        },
        {
          "kind": "cooldown",
          "duration": {
            "type": "time",
            "seconds": 30
          },
          "target": {
            "type": "free"
          }
        }
      ]
    }
  },
  "request": {
    "type": "REDUCE",
    "workoutId": "w1",
    "expectedWorkoutRevision": 7,
    "originalSnapshotId": "reduce-base-1",
    "originalStructuredHash": "b225fce8e1e6420a5552a38784251233a1491333ba5be21a610a1f4f83df1007",
    "targetDurationSeconds": 360,
    "idempotencyKey": "reduce-w1-360"
  },
  "expected": {
    "targetDuration": 360,
    "targetDistance": null,
    "plannedTss": null,
    "loadReason": "missing_authoritative_intensity",
    "structuredSteps": {
      "version": 2,
      "source": "engine",
      "steps": [
        {
          "kind": "warmup",
          "duration": {
            "type": "time",
            "seconds": 45
          },
          "target": {
            "type": "free"
          }
        },
        {
          "kind": "repeat",
          "times": 2,
          "setRest": {
            "type": "time",
            "seconds": 23
          },
          "steps": [
            {
              "kind": "work",
              "duration": {
                "type": "time",
                "seconds": 90
              },
              "target": {
                "type": "free"
              }
            },
            {
              "kind": "recovery",
              "duration": {
                "type": "time",
                "seconds": 45
              },
              "target": {
                "type": "free"
              }
            }
          ]
        },
        {
          "kind": "cooldown",
          "duration": {
            "type": "time",
            "seconds": 22
          },
          "target": {
            "type": "free"
          }
        }
      ]
    }
  },
  "replayExpectedDuration": 360
}
```

The synthetic original totals `60 + 2*(120+60) + 30 + 30 = 480` seconds. The reduced total is `45 + 2*(90+45) + 23 + 22 = 360`. Set-rest and cooldown each had a half-second remainder, so traversal order assigns the spare second to set-rest. Reapplying the same request returns this 360-second result, never 270. Null planned TSS reflects missing authoritative load inputs in this fixture. Add a separate pinned-threshold load fixture when load unification is delivered. Undo restores the original structured tree and its original top-level fields while preserving unrelated edits.

### Mixed APK rollout and rollback

1. Deploy additive SQL and compatibility readers first, with new editing disabled. Preserve `wk_<sha256>`, old import dedupe and refresh-token fixes. All legacy writers advance revisions before new edits are exposed.
2. Old APKs omit expected revisions and send full-state PATCHes. Keep legacy plans explicitly in compatibility mode. For plans enrolled in strict coordinated editing, reject revisionless mutations with 428 `REVISION_REQUIRED` and an actionable upgrade/review path. New clients preserve and expose blocked old queue entries. Older clients may dead-letter an unfamiliar 428, so verify their actual behavior and offer recovery/export before enrollment. Do not call this a 409 conflict or promise simultaneous blind legacy writes are safe.
3. C1 does not require capability negotiation. Use a configured backend minimum/feature gate and explicit strict-plan enrollment. Test the actual prior signed APK against the candidate backend. A new APK against an older backend keeps reads/recording/local drafts and leaves strict Move disabled. Unknown fields tolerated by Kotlin JSON are not proof that an old server enforced revisions.
4. Release candidate APK after Room migration, account isolation and queue recovery checks pass. Preserve the existing signing identity and test one physical in-place upgrade with synthetic data. Never assume APK downgrade across Room versions is safe.
5. Roll back by disabling new strict edits first, preserving conditional endpoints, canonical reads and replay resolution for requests already attempted. Keep additive columns/metadata and account files. Use forward repairs for v19 devices. Do not revert to a server that ignores expected revisions or forgets committed keys. In Slice 2 also retain receipt lookup/undo while new applies are disabled. Re-enabling blind legacy writes on an enrolled plan needs explicit reconciliation, not an automatic rollback switch.

## Complete feature-backlog traceability

| Original package/capability | Retained scope and stage |
|---|---|
| P00 preparation | Pinned source, existing upstream fixes, supported client inventory and scoped review, inside C1. |
| P01 guardrails/access | F01 in C1. False-clear wording, accurate MCP capability advertising and remaining Web focus/switch fixes in focused follow-ons. |
| P02 units | Canonical Web fix in C1. Native imperial input and suspect-data repair require their own evidence. |
| P03 date identity | Goal/Workout date semantics, trainingTimezone and Room v19 in C1. Daily metric historical date reconciliation follows separately. |
| P04 retry/undo edge | S0-A/C and durable error states in C1. |
| P05 history/load, pillars 1–2 | Complete plan list in C1. Full dated activity coverage, one load method/seed/zero/missing/provenance model and physiological calibration follow C1. T03–T05 remain open for those parts. |
| P06 operation foundation | Goal/Workout revisions and targeted conditional edits in Slice 1. Stateless preview/apply, PlanOperationReceipt and receipt-scoped undo in Slice 2. Capability negotiation later. |
| P07 native persistence | Account files, outbox safety, snapshot metadata and v19 dates in C1. Cross-surface receipt adapters begin Slice 2. |
| P08 coordinated UI | Single Move and Snackbar Undo in C1. Multi/AI diff, structured REDUCE and MCP operation UI in Slice 2. |
| P09 route/lifecycle shell | Required Move state and accessible recording return in C1. Broader Web shell, durable wizard drafts and deep-link handoff in C2. Record stays top-level. |
| P10 customization, pillar 8 | C2 shared per-account field-patched preferences, saved metrics/views, widget registry and presets. Preserve native local controls. Arbitrary scripting remains a separately scoped optional product decision. |
| P11 performance/access | C2 measured Web query/lazy-chart/virtualization work and native query/memory/frame profiling using 1,000+ synthetic sessions. Set native budgets from measurements. |
| P12 coach/health, pillar 6 | Same-day sync repair in C1. Reviewed coach mutation in Slice 2. Per-field health provenance, provider/domain grants, readiness coverage and shared weekly evidence review in C2. Missing data stays unavailable. |
| P13 structured workouts/multisport, pillars 3/5/6 | C3 interval target/actual matching, partial/substitute completion, templates, strength, swim pace/brick/two-session handling and later native nutrition/strength capture. T12/T13 gate each. |
| P14 season scenarios, pillar 4 | C3 availability/travel, A/B/C races, scenarios over existing Goal hierarchy, Web season comparison and native review. Require full scoped receipt coverage before multi-goal/phase/threshold apply. No replacement engine. |
| P15 analysis, pillars 1/2/5/8 | C3 method/source/threshold-age/confidence for VDOT/effective VO2max, cycling power, decoupling, multisport and saved comparisons. Preserve known historical thresholds. |
| P16 portability, pillar 7 | C1 bounded restorable backup for safe migrations. C3 privacy/workout/archive manifests, previewed reconstruction, duplicate policy and separately tested delivery adapters. Files alone do not establish device/cloud delivery. |
| Web stages 0–3 and competitor boundaries | The original stages and all eight pillars remain the destination. C1 delivers a narrow dependable editing workflow. Broad replacement of TrainingPeaks/Runalyze/Intervals requires the later acceptance gates. No new vendor research or pricing assertion is made. |

**MyWhoosh boundary applies to every package.** local workout-file import, offline catalog matching and `.zwo` export only. Never contact `mywhoosh.com`, `service14.mywhoosh.com`, `service20.mywhoosh.com`, `coaching.mywhoosh.com`, CDN hosts or unofficial APIs. No account/login/token/calendar/cloud-push flows or MyWhoosh-specific database models. Generic workout/file models suffice. No MyWhoosh host was contacted.

## Acceptance and QA matrix

All rows below are **required future checks, not passes**. Use isolated synthetic accounts and a disposable Postgres database. Use deterministic fake provider responses and synthetic Health Connect records. Existing tests are foundations, not proof of emulator behavior or transactional concurrency.

| Web test | Android disposition and cross-platform extension | Owner / package |
|---|---|---|
| T01 Sample isolation | Web-only entry. Intercept every signed-in/out sample write, keyboard/drag/drawer path. Verify native account data unchanged. Native demo/guest fixtures must never upload without consent. |Web + backend QA. P01. **Stage C1-1** |
| T02 Units | Both affected. 70 kg/175 cm plus decimals → imperial edit/save/reload → metric on other device. Invalid/blank/range/server failure. W/kg refresh and old APK metric input. |Both clients + contract QA. P02. **Stage C1-1, native imperial follow-on** |
| T03 Complete history | Both affected, native cursor is existing strength. 0/100/101/1,000+ sessions. Concurrent insert/delete, cursor expiration, partial legacy fallback, cancellation/restart. Coverage and counts agree. Partial cannot prune unseen records or appear rest. |Sync/backend + QA. P05. **Stage C1-4 plan completeness, P05 after C1** |
| T04 Date identity | Both affected. UTC−12/UTC+14, DST spring/fall, year/month boundary, activity near midnight, travel after Room persistence, midnight while app open, date picker/export. Same scheduled day on both devices. Instant remains unchanged. |Contract/Android/Web. P03/P09. **Stage C1-5/6, later daily metric history** |
| T05 Load | Both affected, different algorithms today. Sparse 150-TSS rides, known zero/unknown, seed gaps, mixed sport, two manual completions and linked duplicates. Compare JSON fixtures in TS/Kotlin. Provenance/coverage identical, estimates labeled. |Metrics + QA. P05. **Stage P05 after C1** |
| T06 Preview | Both + MCP in Slice 2. Move/reduce diffs first, later import/regeneration/season. Cancel/reopen/rotate/process kill. DB training rows unchanged until apply. Exact structured targets/forecast shown. Completed history retained. |Backend/clients. P06/P08. **Stage Slice 2, extended P14 in C3** |
| T07 Apply | Both + old clients. Duplicate tap/key, lost response after commit, process death, failure mid-transaction, expired auth, 429/5xx and concurrent Web edit. One keyed single-edit result in C1 and one receipt/no partial batch in Slice 2. Attempted create then undo/delete cannot orphan a workout. 409 remains reviewable. |Sync/backend + QA. P04/P06/P07. **Stage C1 single edits, Slice 2 batches** |
| T08 Undo | Both + MCP. Workout/phase/threshold/multi-goal scopes only when supported. Cancel pending local action, then acknowledged action. Later unrelated/intersecting edit. Restore every supported field, preserve unrelated work, refuse scope/conflict, preserve links and receipt history. |Backend/Android. P06–P08/P14. **Stage C1 targeted Undo, Slice 2 receipts, C3 scope extensions** |
| T09 Ownership/grants | Shared backend, native account transitions. Foreign IDs, same-user cross-goal, read-only MCP, disabled health/nutrition write, disallowed provider fields. Account/origin switch during response. Guest import. Old token refresh. No foreign cache/write/disclosure. |Security/backend/QA. P00/P06/P07/P12. **Stage C1 account/auth, Slice 2/C2 domain grants** |
| T10 Handoff/failure | Both. Web Calendar → Studio → Back. Android Today → Plan → intervals/Record → Back, deep links, removed IDs, rotation/process death, dashboard 500/expired session. Restore selection/draft. Distinguish empty/error. Keep recording reachable. |Both UI owners. P08/P09. **Stage C1 Move/Record, C2 full shell** |
| T11 Preferences | Both. Two devices disjoint/same fields, offline retry, old preference migration, account A/B, local dynamic/AMOLED vs shared theme default. No lost disjoint fields/leak. Pending/Saved/Conflict truthful. |Settings/backend. P10. **Stage C2** |
| T12 Workout/files | Both. Nested repeat/pace/HR/power/RPE, swim m/yd, bike FTP changes, reduce then guided execution/export, CSV/FIT/ZWO round trip where importer exists. Validate files independently. Unsupported round trips explicitly blocked, no invented importer/device delivery. |Workout/export QA. P08/P13/P16. **Stage Slice 2 REDUCE, C3 file/compliance depth** |
| T13 Readiness/compliance | Both, HC native-only producer. Permission absent/partial/revoked, sparse HRV, missing Android sync, manual override, two devices same day, double sessions/partial/substitute/unlinked activity. Unknown remains unknown. Correction and adaptation preview available. |Health/coach/QA. P12/P13. **Stage C1 readiness merge, C2/C3 computation/compliance** |
| T14 Portability | Both, formats differ. Native v1/v2 and proposed archive, updated Web export manifest, clean reconstruction. Streams/plans/targets/thresholds/preferences/health/links. Oversized/corrupt/future-version and interrupted restore. Restore then sign in. No secrets, omissions explicit, no unintended upload or duplicate. |Data/Android/Web QA. P07/P16. **Stage C1 bounded restore/migration, C3 archive interoperability** |

### Device, client and fixture lanes

Use **API 29 smoke** for minimum support and the **existing API 35 x86_64 Pixel 7 CI lane** in [android.yml](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/.github/workflows/android.yml#L51), plus one physical device for an in-place upgrade from the actual previously signed APK. This is the C1 matrix. Extra API/OEM combinations are follow-on risk-based coverage, not an unbacked five-API gate. API 35 CI is already configured, not a proposed addition.

Add **seven focused androidTests** beyond AppSmokeTest, using fake transport and synthetic Room fixtures as appropriate. These are planned scenarios, not existing filenames or passes.

1. Move DatePickerDialog confirms a LocalDate, survives state recreation, returns focus and keeps top-level Record reachable. Check TalkBack and 200% font on the changed surface.
2. Targeted Undo covers never-sent and committed/lost-response Move after process restart, and preserves an unrelated workout and later same-workout edit.
3. An outbox workout/activity dependency before its create does not starve the batch. Denied consent stays visibly blocked.
4. Account/origin file switch fences an in-flight response and preserves A's unsynced data without exposing it in guest/B, including interrupted first split.
5. Room 18→19 backfills mixed date patterns, snapshots and queued edits, and retains unresolved provenance for review.
6. Settings bounded restore rejects oversized/unknown-length streams before disconnect, and resumes an interrupted validated restore without unintended uploads.
7. Ongoing readiness pull merges disjoint same-day changes, retains conflicting intent and does not clear an edit made during acknowledgment.

The physical upgrade uses synthetic data at the actual prior signed APK’s schema version, the preserved signing certificate and the candidate release variant. Keep the v18 fixture and include earlier migration steps if that APK predates v18. Its actual schema/version remains to be established. Verify data, pending queue, authentication, backup and startup after upgrade. Record the actual old/new version codes, signatures, source commit, package, serial and API. If the device or signed predecessor is unavailable, report that lane blocked. Unit/instrumented compilation alone does not establish emulator or physical-device validation.

Use a small phone layout for the changed screens, light/dark/dynamic/AMOLED, long names, locale decimal input, UTC/DST/extreme offsets and keyboard/IME insets. Keep active recording and Health Connect permission/grant distinctions visible. Network fixtures cover airplane mode, lost request/response, 401/refresh, 403/404/409/428, 429 Retry-After and 5xx. Test old APK/new backend and new APK/old backend with the explicit feature gate. Do not invent capability negotiation in C1.

For Web, run changed-route/component/API tests with the existing Jest/integration setup and a focused manual keyboard/reflow check when implementation occurs. No automated Playwright browser matrix is claimed. A browser harness requires a separately added pinned runner/config/fixtures before any browser gate can be declared automated.

Keep **ten deterministic mocked-LLM coach cases** for Slice 2/C2. Each case must assert owned evidence IDs, uncertainty and exact proposed operations, with no training write during dryRun. These remain ten distinct cases.

| Case | Expected assertion |
|---|---|
| Missed key session | Preserve completed history and offer a dated reviewed change. |
| Substituted ride | Identify the substitute and avoid claiming the original session was executed. |
| Double-session day | Preserve both workout identities and avoid double counting one linked activity. |
| Sparse HRV | State missing coverage and avoid a confident readiness conclusion. |
| Stale threshold | Cite threshold date/source and avoid silently using a fresh value. |
| Race taper conflict | Show the affected race/date and the exact taper change before approval. |
| 101+ activities | Expose complete/partial evidence coverage instead of assuming the first page is all history. |
| Unknown load | Preserve unknown separately from a known zero and label any estimate. |
| Cross-goal edit | Reject or explicitly scope all affected owned goals, with full receipt coverage before apply. |
| Concurrent athlete change | Reject stale apply with real 409 and require reviewed current state. |

Mocked providers make contract tests reproducible. Real provider behavior/interoperability remains separately authorized smoke work with the actual model/provider reported.

**QA ownership/provider policy.** implementation and independent review use the user-requested Astra High audit models when available, recording actual model/provider and unavailable reviews. Android visual/flow QA prefers Gemini 4 Hydrogen through Antigravity. Without AGY use GPT-6.1 Terra through Codex per AGENTS. Do not silently substitute providers. This pass used neither QA provider and made no availability check. The future worker needs device shell/log access and screenshot viewing. Serialize shared device control. In T3, use `device_list` → `device_open(hostId,id)` → the returned bound `agent-device` command for launch/input/capture, and `device_screenshot` for inspection. Use snapshots/UI bounds before taps. Use `adb -s SERIAL` only for allowed builds/install/logs/test-runner tasks or capabilities not supplied by device tools. Current T3 device policy takes precedence over older adb interaction recipes. Record host/device ID, serial, API, package, variant, source SHA, fixture, screenshots and scoped redacted logs with pass/fail/blocked per scenario. No production actions or data resets without explicit scoped authorization.

### Exact repository checks and platform constraints

These commands are the required implementation verification plan. **None was run for this documentation-only task**.

From `android/`, with JDK 17 and Android SDK configured through `local.properties` or SDK environment variables.

```bash
./gradlew :app:compileDebugKotlin testDebugUnitTest lintDebug :app:compileDebugAndroidTestKotlin
./gradlew connectedDebugAndroidTest
./gradlew assembleRelease
```

Run connected tests when native/shared flows change and a suitable device is available. Compilation does not establish device validation. Use the existing [AppSmokeTest](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/androidTest/java/com/runflow2/app/AppSmokeTest.kt#L1) as a starting point, then add focused operation/lifecycle/migration tests. Relevant JVM foundations include [ApiContractTest](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/test/java/com/runflow2/app/ApiContractTest.kt#L1), [PlanSnapshotTest](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/test/java/com/runflow2/app/PlanSnapshotTest.kt#L1), [SyncHydrationIntegrationTest](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/test/java/com/runflow2/app/data/sync/SyncHydrationIntegrationTest.kt#L1), [ProfileRecoveryIntegrationTest](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/test/java/com/runflow2/app/data/sync/ProfileRecoveryIntegrationTest.kt#L1), [LocalBackupRoomTest](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/test/java/com/runflow2/app/core/export/LocalBackupRoomTest.kt#L1) and [ReadinessSyncTest](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/android/app/src/test/java/com/runflow2/app/ReadinessSyncTest.kt#L1). Add Room migration instrumentation using exported schemas and actual prior APK databases with synthetic content.

`assembleRelease` is the default requested APK. Do not switch to `assembleDebug` without an explicit request. The mandated debug verification tasks above are distinct from choosing the delivered APK. Preserve the existing signing identity. Absent `key.properties`, describe the release output as unsigned. Before any separately authorized release, follow [release guide](/workspace/RunFlow/docs/releases/README.md): source versionCode reflects final full-history commit count including preparation commits, preserve immutable tags/assets, monitor workflows and verify downloads. Stable publication, Play and F-Droid publication are not implied by this plan.

From `Web/`, use supported Node ≥24/npm ≥10 and disposable test infrastructure.

```bash
npm ci --legacy-peer-deps
npm run lint
npx tsc --noEmit
npm test
npm run test:integration
npm run build
```

Inspect the selected base before running. [package.json:7](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/Web/package.json#L7) defines engines/scripts. The pinned [Web CI](https://github.com/thies2005/RunFlow/blob/4946dd1f5ec5da748d117ec68a6dcd09dcf7598d/.github/workflows/ci.yml#L21) uses Node 24/master. The pinned `lint` script is `next lint`. Report any actual tool incompatibility and repair it in a focused prerequisite rather than claim success. The inspected tree has no `test:e2e` script or Playwright config despite README prose mentioning browser tests. Add a pinned Playwright harness with isolated fixtures and an explicit command before making it a required automated gate. Do not present `npm run test:e2e` as an existing working command. Browser/device QA requires its real environment, not just unit tests.

From repository root, when release workflow code changes.

```bash
python3 -m unittest discover -s scripts/tests -p 'test_android_release.py'
```

### Neon feedback decisions and document verification

Accepted the source-supported Slice 0 repairs, six-PR C1 boundary, native Move/targeted Undo, stateless Slice 2 preview/apply, concrete migrations/fixtures and smaller QA scope. Qualified the feedback where source is stronger or behavior more specific. Workout create already has `wk_<sha256>` idempotency and attempt tracking. Plan import already deduplicates workout IDs and handles concurrent unique-key races. Backup bounding exists in the helper but Settings bypasses it. Native undo and DatePickerDialog already exist in other flows. The mobile adaptation type is recorded/echoed but absent from the Workout schema. Account retention establishes contamination risk, not proof of B receiving an upload. Readiness's first-sync pull and dirty-row policy do not establish ongoing same-day merge. API 35 instrumentation CI already exists. The adaptation transaction wrapper does not supply its client to the global-Prisma recalculator.

Rejected persisted proposal/expiry/GC infrastructure, a capability-negotiation prerequisite, load unification inside C1, per-row ownership expansion across all tables, hiding Record in later navigation, fixed copied theme values, and an unsupported Playwright/five-API test matrix. They either add scope before the core repair or conflict with existing native/product constraints. Broad receipt recovery remains a real requirement after the cut line.

This continuation read the pinned source with git show/git grep and updated only this plan. The document validation checked 120 pinned source links and four local document links, parsed all six JSON blocks, verified the eight date fixtures and the REDUCE total/hash, checked F01–F10/T01–T14/A01–A10/P00–P16 and S0-A–J coverage, and checked whitespace. Sibling-audit bytes and worktree status match the saved baseline. Branch, remote and tag refs are unchanged. One new T3 orchestration checkpoint ref appeared during the run, outside the document edits. It was left intact. No Git ref-writing command was issued. These are documentation checks, not application test passes.

No dependency installation, application test/lint/type/build run, migration execution, browser/device session, LLM provider request, deployment, production action, commit, push or branch/ref mutation was performed. The sibling Web audit remains SHA-256 `ba42f2ba5913c1e74eccf24c7dd343129b94d65598a1ee6dfce80aa32daf177f`. Runtime concurrency, migration round trips, accessibility, performance and signed upgrade remain unverified. No new independent review or QA-provider result is claimed.
