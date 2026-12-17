package com.runflow2.app.data.intervals

import com.runflow2.app.data.db.ActivityEntity
import com.runflow2.app.data.db.DailyEntryEntity
import com.runflow2.app.core.math.TrainingPaces
import com.runflow2.app.data.db.WorkoutEntity
import com.runflow2.app.data.net.Api
import com.runflow2.app.domain.plan.structured.Duration
import com.runflow2.app.domain.plan.structured.RepeatGroup
import com.runflow2.app.domain.plan.structured.StructuredStep
import com.runflow2.app.domain.plan.structured.StructuredWorkoutV2
import com.runflow2.app.domain.plan.structured.Target
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

class IntervalsBridgeTest {

    @Test
    fun `DIRECT preserves legacy timing and targets ahead of scalar hints`() {
        val workout = WorkoutEntity(
            id = "legacy", goalId = "g", scheduledDate = 0L, workoutType = "INTERVALS", phase = "BASE",
            description = "Session", targetDistanceKm = null, targetPaceSecPerKm = null,
            targetDurationSec = 90, targetHrZone = 2,
        )
        fun event(raw: String) = IntervalsMapping.buildEventPayload(workout.copy(structuredStepsJson = raw))
        val flat = event("""{"version":1,"steps":[{"type":"work","durationSeconds":75,"paceSecondsPerKm":300}]}""")
        assertEquals("PACE", flat.target)
        assertEquals("- Work 1m15s 5:00/km Pace", flat.description)
        val nested = event("""{"main":[{"reps":2,"distance":400,"pace":"T","restSeconds":45}]}""")
        assertEquals("PACE", nested.target)
        assertEquals(2, nested.description.lines().count { it.contains("400mtr Z4 Pace") })
        assertEquals(1, nested.description.lines().count { it.contains("45s") })
        val template = event("""[{"type":"steady","durationM":3,"targetPace":320}]""")
        assertEquals("- Steady 3m 5:20/km Pace", template.description)
        val hr = event("""{"version":1,"steps":[{"type":"steady","distanceMeters":800,"hrZone":4}]}""")
        assertEquals("- Steady 800mtr Z4 HR", hr.description)
    }

    @Test
    fun `DIRECT uses scalar intensity and exact timing when steps are unusable`() {
        val workout = WorkoutEntity(
            id = "scalar", goalId = "g", scheduledDate = 0L, workoutType = "EASY", phase = "BASE",
            description = "Session", targetDistanceKm = null, targetPaceSecPerKm = null, targetDurationSec = 90,
            structuredStepsJson = """{"version":2,"steps":[{"kind":"repeat","times":2,"steps":[]}]}""",
        )
        val ride = workout.copy(sport = "BIKE", targetPowerMinWatts = 210, targetPowerMaxWatts = 180, targetCadenceRpm = 90)
        val power = IntervalsMapping.buildEventPayload(ride)
        assertEquals("POWER", power.target)
        assertEquals("- Session 1m30s 180-210w 90rpm", power.description)
        val hr = IntervalsMapping.buildEventPayload(workout.copy(sport = "BIKE", targetHrMinBpm = 140, targetHrMaxBpm = 150))
        assertEquals("HR", hr.target)
        assertEquals("- Session 1m30s 140-150bpm HR", hr.description)
        val swim = IntervalsMapping.buildEventPayload(workout.copy(
            sport = "SWIM", targetPaceSecPerKm = 105, targetDurationSec = null,
            targetDistanceKm = 0.4, structuredStepsJson = "invalid",
        ))
        assertEquals("PACE", swim.target)
        assertEquals("- Session 400mtr 1:45/100m Pace", swim.description)
        val notes = IntervalsMapping.buildEventPayload(workout.copy(targetDurationSec = null, targetRpe = 8))
        assertNull(notes.target)
        assertEquals("Session RPE 8 Z4 HR", notes.description)
    }

    @Test
    fun `bulk acknowledgements require distinct requested external IDs`() {
        val requested = listOf("a", "b")
        val previous = setOf("a")
        val result = reconcileIntervalsPush(requested, previous, listOf(
            IntervalsEventResponse(1, "runflow-b"),
            IntervalsEventResponse(2, "runflow-b"),
            IntervalsEventResponse(3, "runflow-other"),
            IntervalsEventResponse(4),
        ), 14)
        assertTrue(result.pushedWorkoutIds.isEmpty())
        assertEquals(2, result.failed)
        val partial = reconcileIntervalsPush(requested, previous, listOf(IntervalsEventResponse(1, "runflow-b")), 14)
        assertEquals(listOf("b"), partial.pushedWorkoutIds)
        assertEquals(1, partial.failed)
        val empty = reconcileIntervalsPush(requested, requested.toSet(), emptyList(), 14)
        assertFalse(empty.alreadyPushed)
        assertEquals(2, empty.failed)
        assertTrue(empty.pushedWorkoutIds.isEmpty())
        val invalid = listOf(IntervalsEventResponse(null, "runflow-a"), IntervalsEventResponse(0, "runflow-b"))
        assertEquals(2, reconcileIntervalsPush(requested, previous, invalid, 14).failed)
    }

    private val today = LocalDate.parse("2026-12-10")
    private val event = DirectConfirmation("i1", "g1", "a", 42, today.toString())

    @Test
    fun `only durable current athlete confirmations survive decoding`() {
        val rows = setOf(
            Json.encodeToString(event), "a", "runflow-a", "{",
            Json.encodeToString(event.copy(athleteId = "i2")),
            Json.encodeToString(event.copy(date = "2026-12-09")),
            Json.encodeToString(event.copy(eventId = -1)),
        )
        assertEquals(listOf(event), decodeConfirmations(rows, "i1", today))
    }

    @Test
    fun `empty schedules reconcile only the active goal and window while partial pushes never clean up`() {
        val known = listOf(event, event.copy(goalId = "g2"), event.copy(date = "2026-12-11"))
        val empty = reconcileIntervalsPush(emptyList(), emptySet(), emptyList(), 1)
        assertEquals(listOf(event), cleanupCandidates(known, "g1", today, today, empty, 0))
        assertTrue(cleanupCandidates(known, null, today, today, empty, 0).isEmpty())
        val ack = listOf(IntervalsEventResponse(42, "runflow-a"))
        val complete = reconcileIntervalsPush(listOf("a"), emptySet(), ack, 1)
        assertTrue(cleanupCandidates(known, "g1", today, today, complete, 1).isEmpty())
        val partial = reconcileIntervalsPush(listOf("b", "c"), emptySet(), listOf(IntervalsEventResponse(2, "runflow-b")), 1)
        assertTrue(cleanupCandidates(known, "g1", today, today, partial, 1).isEmpty())
        val failed = reconcileIntervalsPush(listOf("b"), setOf("b"), emptyList(), 1)
        assertTrue(cleanupCandidates(known, "g1", today, today, failed, 0).isEmpty())
    }

    @Test
    fun `remote identity date and category must match and local moves are preserved`() {
        val remote = IntervalsEventResponse(42, "runflow-a", "WORKOUT", "2026-12-10T07:00:00")
        assertTrue(event.matchesRemote(listOf(remote)))
        assertFalse(event.matchesRemote(listOf(remote.copy(id = 43))))
        assertFalse(event.matchesRemote(listOf(remote.copy(externalId = "runflow-b"))))
        assertFalse(event.matchesRemote(listOf(remote.copy(category = "NOTE"))))
        assertFalse(event.matchesRemote(listOf(remote.copy(startDateLocal = "2026-12-11T07:00:00"))))
        val workout = WorkoutEntity(
            id = "a", goalId = "g1", scheduledDate = 0, scheduledDateLocal = today.toString(),
            workoutType = "EASY", phase = "BUILD", description = "Easy",
            targetDistanceKm = null, targetPaceSecPerKm = null, targetDurationSec = 1800,
        )
        assertTrue(event.isStale(null, today, today))
        assertFalse(event.isStale(workout, today, today))
        assertTrue(event.isStale(workout.copy(isCompleted = true), today, today))
        val rest = workout.copy(workoutType = "REST")
        assertTrue(event.isStale(rest, today, today))
        assertFalse(event.isStale(rest.copy(goalId = "g2"), today, today))
        assertFalse(event.isStale(rest.copy(scheduledDateLocal = "2026-12-11"), today, today))
    }

    @Test
    fun `badges are bounded and failed reconfirmations lose their badge`() {
        val badges = boundedBadges((1..600).map { it.toString() }.toSet(), listOf("600"), listOf("new"))
        assertEquals(512, badges.size)
        assertFalse("600" in badges)
        assertTrue("new" in badges)
    }

    @Test
    fun `proxy requires a known nonnegative revision`() {
        assertTrue(runCatching { requireIntervalsRevision(null) }.isFailure)
        assertTrue(runCatching { requireIntervalsRevision(-1) }.isFailure)
        assertEquals(0, requireIntervalsRevision(0))
        assertEquals(8, requireIntervalsRevision(8))
    }

    @Test
    fun `validateAthleteId accepts valid forms and rejects invalid input`() {
        assertEquals("0", IntervalsMapping.validateAthleteId(" 0 "))
        assertEquals("i12345", IntervalsMapping.validateAthleteId("i12345"))
        assertEquals("987654", IntervalsMapping.validateAthleteId("987654"))
        assertTrue(runCatching { IntervalsMapping.validateAthleteId("../admin") }.isFailure)
        assertTrue(runCatching { IntervalsMapping.validateAthleteId("") }.isFailure)
    }

    @Test
    fun `mapIntervalsSport preserves multi-sport types including VIRTUAL_RIDE`() {
        assertEquals("RUN", IntervalsMapping.mapIntervalsSport("TrailRun"))
        assertEquals("VIRTUAL_RIDE", IntervalsMapping.mapIntervalsSport("VirtualRide"))
        assertEquals("RIDE", IntervalsMapping.mapIntervalsSport("GravelRide"))
        assertEquals("SWIM", IntervalsMapping.mapIntervalsSport("OpenWaterSwim"))
        assertEquals("WORKOUT", IntervalsMapping.mapIntervalsSport("WeightTraining"))
    }

    @Test
    fun `local starts use provider timezone and elapsed-only sessions import`() {
        val dto = IntervalsActivityDto(id = "e", startDate = "invalid", elapsedTime = 300,
            startDateLocal = "2026-07-01T00:15:00", timezone = "Europe/Bucharest")
        assertTrue(IntervalsMapping.isImportableActivity(dto))
        assertEquals(java.time.Instant.parse("2026-06-30T21:15:00Z").toEpochMilli(),
            IntervalsMapping.parseStartEpochMs(dto, java.time.ZoneId.of("UTC")))
    }

    @Test
    fun `isImportableActivity skips notes and telemetry-less Strava stubs`() {
        val stravaStub = IntervalsActivityDto(
            id = "s1",
            source = "STRAVA",
            startDate = "2026-12-10T07:00:00Z",
        )
        assertFalse(IntervalsMapping.isImportableActivity(stravaStub))

        val noted = IntervalsActivityDto(
            id = "s2",
            type = "Run",
            distance = 5000.0,
            movingTime = 1500,
            startDate = "2026-12-10T07:00:00Z",
            note = "restricted",
        )
        assertFalse(IntervalsMapping.isImportableActivity(noted))

        val valid = IntervalsActivityDto(
            id = "i1",
            type = "VirtualRide",
            distance = 30000.0,
            movingTime = 3600,
            startDate = "2026-12-10T07:00:00Z",
            icuAverageWatts = 210.0,
            icuTrainingLoad = 68.0,
        )
        assertTrue(IntervalsMapping.isImportableActivity(valid))
        val startMs = IntervalsMapping.parseStartEpochMs(valid)!!
        val entity = IntervalsMapping.toActivityEntity(valid, startMs)
        assertEquals("VIRTUAL_RIDE", entity.type)
        assertEquals("i1", entity.intervalsActivityId)
        assertEquals(210.0, entity.averageWatts!!, 0.01)
        assertEquals(68.0, entity.bikeTss!!, 0.01)
    }

    @Test
    fun `isDuplicate catches exact intervalsActivityId and cross-source fuzzy match`() {
        val dto = IntervalsActivityDto(
            id = "i99",
            type = "Run",
            distance = 10_000.0,
            movingTime = 3000,
            startDate = "2026-12-10T07:00:00Z",
        )
        val startMs = IntervalsMapping.parseStartEpochMs(dto)!!
        val hcExisting = ActivityEntity(
            id = "hc-1",
            name = "Morning Run",
            type = "RUN",
            startDate = startMs + 30_000L,
            distanceMeters = 9_800.0,
            movingTimeSec = 2980,
            averageHr = 150.0,
            maxHr = 170,
            averageCadence = 176.0,
            totalElevation = 50.0,
            calories = 600,
            trimp = 50.0,
            trainingType = null,
            estimatedVdot = 45.0,
            routeJson = null,
            lapsJson = null,
            hcRecordId = "hc-rec-1",
        )
        assertTrue(IntervalsMapping.isDuplicate(dto, startMs, "RUN", null, listOf(hcExisting)))
        assertFalse(IntervalsMapping.isDuplicate(dto, startMs, "RIDE", null, listOf(hcExisting)))
    }

    @Test
    fun `mergeWellnessIntoEntry preserves Health Connect sleep stages and manual rows`() {
        val day = LocalDate.of(2026, 12, 10)
        val hcRow = DailyEntryEntity(
            date = day.toString(),
            restingHr = null,
            hrvMs = null,
            sleepMinutes = 450,
            deepMinutes = 90,
            remMinutes = 110,
            lightMinutes = 250,
            exhaustionLevel = null,
            muscleSoreness = null,
            stressLevel = null,
            note = null,
            sourceRhr = null,
            sourceHrv = null,
            sourceSleep = "hc",
            manuallyEdited = false,
            updatedAt = 1000L,
            dirty = false,
            score = null,
            state = null,
            confidence = null,
            componentScoresJson = null,
        )
        val merged = IntervalsMapping.mergeWellnessIntoEntry(
            existing = hcRow,
            day = day,
            rhrBpm = 48.0,
            hrvMs = 74.36,
            sleepSecs = 25200.0, // 420 min — must NOT overwrite HC sleep stages
            nowMs = 2000L,
        )!!
        assertEquals(48, merged.restingHr)
        assertEquals("intervals", merged.sourceRhr)
        assertEquals(74.4, merged.hrvMs!!, 0.01)
        assertEquals("intervals", merged.sourceHrv)
        // Health Connect sleep stages preserved untouched
        assertEquals(450, merged.sleepMinutes)
        assertEquals(90, merged.deepMinutes)
        assertEquals("hc", merged.sourceSleep)

        // Subjective-only manual check-in still permits Intervals biometric import for unedited fields
        val subjectiveManual = hcRow.copy(manuallyEdited = true, exhaustionLevel = 6)
        val mergedSubjective = IntervalsMapping.mergeWellnessIntoEntry(subjectiveManual, day, 50.0, 60.0, 28000.0)!!
        assertEquals(50, mergedSubjective.restingHr)
        assertEquals("intervals", mergedSubjective.sourceRhr)
        assertEquals(60.0, mergedSubjective.hrvMs!!, 0.01)
        assertEquals("intervals", mergedSubjective.sourceHrv)
        assertEquals(450, mergedSubjective.sleepMinutes) // HC sleep preserved

        // Manually owned biometric fields are never overwritten
        val manualBiometrics = hcRow.copy(
            restingHr = 55,
            hrvMs = 68.0,
            sourceRhr = "manual",
            sourceHrv = "manual",
            manuallyEdited = true,
        )
        val mergedManual = IntervalsMapping.mergeWellnessIntoEntry(manualBiometrics, day, 50.0, 60.0, 28000.0)
        assertEquals(manualBiometrics, mergedManual)
        assertNull(IntervalsMapping.mergeWellnessIntoEntry(null, day, 10.0, 1.0, 0.0))
    }

    @Test
    fun `formatWorkoutForIntervals renders StructuredWorkoutV2 and builds idempotent payload`() {
        val structured = StructuredWorkoutV2(
            steps = listOf(
                StructuredStep(kind = "warmup", label = "Warmup", duration = Duration.Time(600), target = Target.Power(ftpPercent = 60.0)),
                RepeatGroup(
                    times = 4,
                    steps = listOf(
                        StructuredStep(kind = "work", label = "Threshold", duration = Duration.Time(480), target = Target.Power(ftpPercent = 100.0)),
                    ),
                    setRest = Duration.Time(180),
                ),
                StructuredStep(kind = "cooldown", label = "Cooldown", duration = Duration.Time(600), target = Target.Power(ftpPercent = 55.0)),
            ),
        )
        val workout = WorkoutEntity(
            id = "wk-42",
            goalId = "g1",
            scheduledDate = 1_796_889_600_000L,
            scheduledDateLocal = "2026-12-10",
            workoutType = "RIDE_INTERVALS",
            sport = "BIKE",
            description = "4x8m Threshold",
            targetDistanceKm = null,
            targetPaceSecPerKm = null,
            targetDurationSec = 3600,
            phase = "BUILD",
            sortIndex = 0,
            structuredStepsJson = kotlinx.serialization.json.Json { encodeDefaults = true }.encodeToString(StructuredWorkoutV2.serializer(), structured),
        )
        val payload = IntervalsMapping.buildEventPayload(workout)
        assertEquals("WORKOUT", payload.category)
        assertEquals("2026-12-10T07:00:00", payload.startDateLocal)
        assertEquals("Ride", payload.type)
        assertEquals("runflow-wk-42", payload.externalId)
        val legacy = kotlinx.serialization.json.Json.encodeToString(StructuredWorkoutV2.serializer(), structured)
        assertEquals(payload, IntervalsMapping.buildEventPayload(workout.copy(structuredStepsJson = legacy)))
        assertTrue(payload.description.contains("- Warmup 10m 60%"))
        assertTrue(payload.description.contains("- Threshold 8m 100%"))
        assertTrue(payload.description.contains("- Recovery 3m 50% intensity=rest"))
        assertTrue(payload.description.contains("- Cooldown 10m 55%"))
        val group = RepeatGroup(times = 4, setRest = Duration.Time(180), steps = listOf(
            StructuredStep(kind = "work", label = "Under", duration = Duration.Time(120), target = Target.Power(ftpPercent = 95.0)),
            StructuredStep(kind = "work", label = "Over", duration = Duration.Time(60), target = Target.Power(ftpPercent = 105.0)),
        ))
        val compact = IntervalsMapping.formatWorkoutForIntervals(workout.copy(
            structuredStepsJson = kotlinx.serialization.json.Json { encodeDefaults = true }
                .encodeToString(StructuredWorkoutV2.serializer(), StructuredWorkoutV2(steps = listOf(group))),
        ))
        assertTrue(compact.startsWith("3x\n"))
        assertEquals(1, compact.lines().count { it.contains("Recovery") })
        assertTrue(compact.endsWith("- Over 1m 105%"))
        assertNotNull(IntervalsDirectApi.basicAuthHeader("secret-key"))
        assertTrue(IntervalsDirectApi.basicAuthHeader("secret-key").startsWith("Basic "))
    }

    @Test
    fun `formatWorkoutForIntervals preserves maxBpm-only HR and omits setRest when times is 1`() {
        val structured = StructuredWorkoutV2(
            steps = listOf(
                StructuredStep(
                    kind = "work",
                    label = "Cap HR",
                    duration = Duration.Time(600),
                    target = Target.Hr(maxBpm = 155.0),
                ),
                RepeatGroup(
                    times = 1,
                    steps = listOf(
                        StructuredStep(kind = "work", label = "Single", duration = Duration.Distance(400.0)),
                    ),
                    setRest = Duration.Time(90),
                ),
            ),
        )
        val workout = WorkoutEntity(
            id = "wk-43",
            goalId = "g1",
            scheduledDate = 1_796_889_600_000L,
            scheduledDateLocal = "2026-12-10",
            workoutType = "EASY",
            sport = "RUN",
            description = "HR Cap",
            structuredStepsJson = kotlinx.serialization.json.Json { encodeDefaults = true }.encodeToString(StructuredWorkoutV2.serializer(), structured),
            phase = "BUILD",
            targetDistanceKm = null,
            targetPaceSecPerKm = null,
            targetDurationSec = null,
        )
        val desc = IntervalsMapping.formatWorkoutForIntervals(workout)
        assertTrue(desc.contains("- Cap HR 10m 155bpm HR"))
        assertTrue(desc.contains("- Single 400mtr"))
        assertFalse(desc.contains("400m "))
        assertFalse(desc.endsWith("400m"))
        assertFalse(desc.contains("- Recovery"))
    }

    @Test
    fun `formatWorkoutForIntervals emits mtr for meter distances and never bare m`() {
        val structured = StructuredWorkoutV2(
            steps = listOf(
                StructuredStep(kind = "warmup", label = "Walk WU", duration = Duration.Time(300)),
                RepeatGroup(
                    times = 8,
                    steps = listOf(
                        StructuredStep(
                            kind = "work",
                            label = "Easy Z2 Run",
                            duration = Duration.Distance(400.0),
                            target = Target.Hr(zone = 2),
                        ),
                        StructuredStep(
                            kind = "recovery",
                            label = "Walk",
                            duration = Duration.Distance(100.0),
                        ),
                    ),
                    setRest = Duration.Distance(50.0),
                ),
                StructuredStep(kind = "work", label = "1k Steady", duration = Duration.Distance(1000.0)),
                StructuredStep(kind = "work", label = "Long Rep", duration = Duration.Distance(2500.0)),
                StructuredStep(kind = "cooldown", label = "Walk CD", duration = Duration.Time(300)),
            ),
        )
        val workout = WorkoutEntity(
            id = "wk-44",
            goalId = "g1",
            scheduledDate = 1_796_889_600_000L,
            scheduledDateLocal = "2026-12-19",
            workoutType = "INTERVALS",
            sport = "RUN",
            description = "5 min walk WU + 8x(400m easy Z2 run / 100m walk) flat + 5 min walk CD",
            structuredStepsJson = kotlinx.serialization.json.Json { encodeDefaults = true }.encodeToString(StructuredWorkoutV2.serializer(), structured),
            phase = "BUILD",
            targetDistanceKm = 4.0,
            targetPaceSecPerKm = null,
            targetDurationSec = 2400,
        )
        val desc = IntervalsMapping.formatWorkoutForIntervals(workout)
        assertTrue(desc.contains("- Walk WU 5m Z1 HR"))
        assertTrue(desc.contains("7x")) // seven sets with rest, then one without
        assertEquals(2, desc.lineSequence().count { it.contains("400mtr") })
        assertTrue(desc.contains("- Easy Run 400mtr Z2 HR"))
        assertFalse(Regex("\\bZ2\\b").containsMatchIn(desc.lineSequence().first { it.contains("400mtr") }.substringBefore("400mtr")))
        assertTrue(desc.contains("- Walk 100mtr Z1 HR intensity=rest"))
        assertTrue(desc.contains("- Recovery 50mtr Z1 HR intensity=rest"))
        assertTrue(desc.contains("- 1k Steady 1km Z2 HR"))
        assertTrue(desc.contains("- Long Rep 2.5km Z2 HR"))
        assertTrue(desc.contains("- Walk CD 5m Z1 HR"))
        assertFalse(Regex("\\b400m\\b").containsMatchIn(desc))
        assertFalse(Regex("\\b100m\\b").containsMatchIn(desc))
        assertFalse(Regex("\\b50m\\b").containsMatchIn(desc))
    }

    @Test
    fun `formatWorkoutForIntervals sanitizes meter tokens from labels and orders pace ranges slower-faster`() {
        val structured = StructuredWorkoutV2(
            steps = listOf(
                StructuredStep(
                    kind = "work",
                    label = "800m interval",
                    duration = Duration.Distance(800.0),
                    target = Target.Pace(unit = "sec_per_km", min = 300.0, max = 330.0),
                ),
            ),
        )
        val workout = WorkoutEntity(
            id = "wk-45",
            goalId = "g1",
            scheduledDate = 1_796_889_600_000L,
            scheduledDateLocal = "2026-12-20",
            workoutType = "INTERVALS",
            sport = "RUN",
            description = "6x800m Intervals",
            structuredStepsJson = kotlinx.serialization.json.Json { encodeDefaults = true }.encodeToString(StructuredWorkoutV2.serializer(), structured),
            phase = "BUILD",
            targetDistanceKm = 8.0,
            targetPaceSecPerKm = null,
            targetDurationSec = 2700,
        )
        val desc = IntervalsMapping.formatWorkoutForIntervals(workout)
        assertEquals("- interval 800mtr 5:30-5:00/km Pace", desc)

        val fallbackWorkout = workout.copy(
            id = "wk-46",
            description = "Easy 8km + 4x100m Strides",
            structuredStepsJson = null,
            targetDurationSec = null,
            targetDistanceKm = 8.0,
        )
        val fallbackDesc = IntervalsMapping.formatWorkoutForIntervals(fallbackWorkout)
        assertEquals("- Easy Strides 8km", fallbackDesc)
        assertFalse(Regex("\\b100m\\b").containsMatchIn(fallbackDesc))
    }

    @Test
    fun `formatWorkoutForIntervals locks walk-run to Pace mode, uses Analytics TrainingPaces, and exports Strength as notes`() {
        val walkRun = StructuredWorkoutV2(
            steps = listOf(
                StructuredStep(kind = "warmup", label = "5-Min Brisk Walk Warmup", duration = Duration.Time(300), target = Target.Hr(zone = 1)),
                RepeatGroup(
                    times = 8,
                    steps = listOf(
                        StructuredStep(kind = "work", label = "Easy Z2 Run", duration = Duration.Distance(400.0), target = Target.Pace(unit = "sec_per_km", min = 320.0, max = 355.0)),
                        StructuredStep(kind = "recovery", label = "Easy Walk", duration = Duration.Distance(100.0), target = Target.Hr(zone = 1)),
                    ),
                ),
                StructuredStep(kind = "cooldown", label = "5-Min Easy Walk Cooldown", duration = Duration.Time(300), target = Target.Hr(zone = 1)),
            ),
        )
        val baseWorkout = WorkoutEntity(
            id = "wk-47",
            goalId = "g1",
            scheduledDate = 1_796_889_600_000L,
            scheduledDateLocal = "2026-12-21",
            workoutType = "INTERVALS",
            sport = "RUN",
            description = "Phase 1 Walk-Run",
            structuredStepsJson = kotlinx.serialization.json.Json { encodeDefaults = true }.encodeToString(StructuredWorkoutV2.serializer(), walkRun),
            phase = "BASE",
            targetDistanceKm = 4.0,
            targetPaceSecPerKm = null,
            targetDurationSec = 1920,
        )
        val walkRunDesc = IntervalsMapping.formatWorkoutForIntervals(baseWorkout, TrainingPaces(45.0))
        assertTrue(walkRunDesc.contains("- Brisk Walk Warmup 5m 12:00-9:30/km Pace"))
        assertTrue(walkRunDesc.contains("- Easy Run 400mtr 5:55-5:20/km Pace"))
        assertTrue(walkRunDesc.contains("- Easy Walk 100mtr 12:00-9:30/km Pace intensity=rest"))
        assertFalse(walkRunDesc.contains("HR"))

        val daniels = StructuredWorkoutV2(
            steps = listOf(
                StructuredStep(kind = "work", label = "Interval", duration = Duration.Distance(1000.0), target = Target.Pace(unit = "sec_per_km", zoneLabel = "I")),
                StructuredStep(kind = "recovery", label = "Jog Recovery", duration = Duration.Time(180)),
            ),
        )
        val danielsWorkout = baseWorkout.copy(
            id = "wk-48",
            structuredStepsJson = kotlinx.serialization.json.Json { encodeDefaults = true }.encodeToString(StructuredWorkoutV2.serializer(), daniels),
        )
        val danielsDesc = IntervalsMapping.formatWorkoutForIntervals(danielsWorkout, TrainingPaces(45.0))
        assertFalse(danielsDesc.contains("I Pace"))
        assertFalse(danielsDesc.contains("12:00-9:30"))
        assertTrue(danielsDesc.contains("intensity=rest"))

        val strength = StructuredWorkoutV2(
            steps = listOf(
                StructuredStep(kind = "work", label = "Split Squats", duration = Duration.Time(600), note = "3x8"),
            ),
        )
        val strengthWorkout = baseWorkout.copy(
            id = "wk-49",
            workoutType = "STRENGTH",
            sport = "STRENGTH",
            structuredStepsJson = kotlinx.serialization.json.Json { encodeDefaults = true }.encodeToString(StructuredWorkoutV2.serializer(), strength),
        )
        val strengthDesc = IntervalsMapping.formatWorkoutForIntervals(strengthWorkout)
        assertEquals("Split Squats 10m (3x8)", strengthDesc)

        // Strength RepeatGroup preserves repeat count and setRest
        val strengthCircuit = StructuredWorkoutV2(
            steps = listOf(
                RepeatGroup(
                    times = 3,
                    setRest = Duration.Time(90),
                    steps = listOf(
                        StructuredStep(kind = "work", label = "Plank", duration = Duration.Time(60)),
                        StructuredStep(kind = "work", label = "Lunges", duration = Duration.Time(45), note = "10 each leg"),
                    ),
                ),
            ),
        )
        val circuitDesc = IntervalsMapping.formatWorkoutForIntervals(
            strengthWorkout.copy(
                id = "wk-50",
                structuredStepsJson = kotlinx.serialization.json.Json { encodeDefaults = true }.encodeToString(StructuredWorkoutV2.serializer(), strengthCircuit),
            ),
        )
        assertEquals("3x: (rest Recovery 1m30s)\n  Plank 1m\n  Lunges 45s (10 each leg)", circuitDesc)

        // Sanitizer strips ramp, press lap, intensity=rest, and full range lower bounds
        assertEquals(
            "Warmup",
            IntervalsMapping.sanitizeIntervalsLabel("Ramp Warmup 70-80% FTP 140-155 bpm 200-220w 85-95 rpm press lap intensity=rest", "Warmup"),
        )

        // Fallback pace zone labels without TrainingPaces + LapPress + exact fallback timing
        val noVdot = StructuredWorkoutV2(
            steps = listOf(
                StructuredStep(kind = "warmup", label = "Open WU", duration = Duration.LapPress),
                StructuredStep(kind = "work", label = "VO2 Rep", duration = Duration.Distance(1000.0), target = Target.Pace(unit = "sec_per_km", zoneLabel = "VO2")),
                StructuredStep(kind = "work", label = "Fast Rep", duration = Duration.Distance(400.0), target = Target.Pace(unit = "sec_per_km", zoneLabel = "REP")),
                StructuredStep(kind = "work", label = "Rec Jog", duration = Duration.Distance(200.0), target = Target.Pace(unit = "sec_per_km", zoneLabel = "REC")),
            ),
        )
        val noVdotDesc = IntervalsMapping.formatWorkoutForIntervals(
            baseWorkout.copy(
                id = "wk-51",
                structuredStepsJson = kotlinx.serialization.json.Json { encodeDefaults = true }.encodeToString(StructuredWorkoutV2.serializer(), noVdot),
            ),
            trainingPaces = null,
        )
        assertTrue(noVdotDesc.contains("- Open WU press lap 10m Z2 Pace"))
        assertTrue(noVdotDesc.contains("- VO2 Rep 1km Z5 Pace"))
        assertTrue(noVdotDesc.contains("- Fast Rep 400mtr Z6 Pace"))
        assertTrue(noVdotDesc.contains("- Rec Jog 200mtr Z1 Pace"))

        // Fallback duration rounds 90s -> 2m (matching Web Math.round)
        val fallback90s = baseWorkout.copy(
            id = "wk-52",
            description = "Quick Shakeout",
            structuredStepsJson = null,
            targetDurationSec = 90,
            targetDistanceKm = null,
        )
        assertEquals("- Quick Shakeout 1m30s", IntervalsMapping.formatWorkoutForIntervals(fallback90s))

        // Event payload sets explicit Intervals.icu `target` enum ("PACE" | "HR" | "POWER" | null)
        assertEquals("PACE", IntervalsMapping.buildEventPayload(baseWorkout, trainingPaces = TrainingPaces(45.0)).target)
        assertNull(IntervalsMapping.buildEventPayload(fallback90s).target)
        assertEquals("POWER", IntervalsMapping.buildEventPayload(fallback90s.copy(sport = "BIKE", workoutType = "RIDE", targetPowerWatts = 200)).target)
        assertEquals(null, IntervalsMapping.buildEventPayload(strengthWorkout).target)
    }

    @Test
    fun `zone-only power targets select POWER mode and map ANAEROBIC to Z6`() {
        val rideStructured = StructuredWorkoutV2(
            version = 2,
            steps = listOf(
                StructuredStep(
                    kind = "work",
                    label = "Anaerobic Surge",
                    duration = Duration.Time(120),
                    target = Target.Power(zoneLabel = "Anaerobic"),
                ),
                StructuredStep(
                    kind = "steady",
                    label = "Aerobic Spin",
                    duration = Duration.Time(600),
                    target = Target.Power(zoneLabel = "Aerobic"),
                ),
            ),
        )
        val rideWorkout = WorkoutEntity(
            id = "wk-power-zone",
            goalId = "g1",
            scheduledDate = 1776000000000L,
            workoutType = "RIDE_INTERVALS",
            phase = "BUILD",
            description = "Anaerobic Power",
            targetDistanceKm = null,
            targetPaceSecPerKm = null,
            targetDurationSec = 720,
            sport = "BIKE",
            structuredStepsJson = kotlinx.serialization.json.Json { encodeDefaults = true }
                .encodeToString(StructuredWorkoutV2.serializer(), rideStructured),
        )

        val payload = IntervalsMapping.buildEventPayload(rideWorkout)
        assertEquals("POWER", payload.target)
        assertTrue("Expected Z6 for Anaerobic, got: ${payload.description}", payload.description.contains("2m Z6"))
        assertTrue("Expected Z2 for Aerobic, got: ${payload.description}", payload.description.contains("10m Z2"))
    }
}
