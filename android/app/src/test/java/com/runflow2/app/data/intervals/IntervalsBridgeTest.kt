package com.runflow2.app.data.intervals

import com.runflow2.app.data.db.ActivityEntity
import com.runflow2.app.data.db.DailyEntryEntity
import com.runflow2.app.data.db.WorkoutEntity
import com.runflow2.app.data.net.Api
import com.runflow2.app.domain.plan.structured.Duration
import com.runflow2.app.domain.plan.structured.RepeatGroup
import com.runflow2.app.domain.plan.structured.StructuredStep
import com.runflow2.app.domain.plan.structured.StructuredWorkoutV2
import com.runflow2.app.domain.plan.structured.Target
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

class IntervalsBridgeTest {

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

        // Manually edited row is never touched
        val manual = hcRow.copy(manuallyEdited = true)
        val mergedManual = IntervalsMapping.mergeWellnessIntoEntry(manual, day, 50.0, 60.0, 28000.0)
        assertEquals(manual, mergedManual)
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
        assertTrue(payload.description.contains("- Warmup 10m 60%"))
        assertTrue(payload.description.contains("4x"))
        assertTrue(payload.description.contains("- Threshold 8m 100%"))
        assertTrue(payload.description.contains("- Recovery 3m\n\n- Cooldown 10m 55%"))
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
        assertTrue(desc.contains("- Walk WU 5m"))
        assertTrue(desc.contains("8x"))
        assertTrue(desc.contains("- Easy Z2 Run 400mtr Z2 HR"))
        assertTrue(desc.contains("- Walk 100mtr"))
        assertTrue(desc.contains("- Recovery 50mtr"))
        assertTrue(desc.contains("- 1k Steady 1km"))
        assertTrue(desc.contains("- Long Rep 2.5km"))
        assertTrue(desc.contains("- Walk CD 5m"))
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
}
