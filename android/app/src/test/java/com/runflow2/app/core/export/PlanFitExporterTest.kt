package com.runflow2.app.core.export

import com.runflow2.app.data.db.WorkoutEntity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

class PlanFitExporterTest {

    @Test
    fun `export generates valid FIT header, correct data size, and valid CRC-16`() {
        val workout = WorkoutEntity(
            id = "w1",
            goalId = "g1",
            scheduledDate = 1730000000000L,
            workoutType = "TEMPO",
            phase = "BUILD",
            description = "45m Tempo Run",
            targetDistanceKm = 8.0,
            targetPaceSecPerKm = 270,
            targetDurationSec = 2700,
            customName = "Tempo Session",
            sport = "RUN",
        )

        val fitBytes = PlanFitExporter.export(workout)

        assertTrue(fitBytes.size > 16)
        assertEquals(14.toByte(), fitBytes[0]) // Header size
        assertEquals(0x20.toByte(), fitBytes[1]) // Protocol 2.0

        val bb = ByteBuffer.wrap(fitBytes).order(ByteOrder.LITTLE_ENDIAN)
        val dataSize = bb.getInt(4)
        assertEquals(fitBytes.size, 14 + dataSize + 2)

        // ".FIT" signature
        val sig = String(fitBytes.sliceArray(8..11), Charsets.US_ASCII)
        assertEquals(".FIT", sig)

        // Verify header CRC
        val expectedHeaderCrc = PlanFitExporter.computeCrc(fitBytes, 0, 12)
        val actualHeaderCrc = (fitBytes[12].toInt() and 0xFF) or ((fitBytes[13].toInt() and 0xFF) shl 8)
        assertEquals(expectedHeaderCrc, actualHeaderCrc)

        // Verify file CRC
        val expectedFileCrc = PlanFitExporter.computeCrc(fitBytes, 0, 14 + dataSize)
        val actualFileCrc = (fitBytes[14 + dataSize].toInt() and 0xFF) or ((fitBytes[14 + dataSize + 1].toInt() and 0xFF) shl 8)
        assertEquals(expectedFileCrc, actualFileCrc)

        // FIT CRC property: CRC of the full file including trailing 2-byte file CRC is 0
        assertEquals(0, PlanFitExporter.computeCrc(fitBytes))
    }

    @Test
    fun `export handles structuredSteps with repeat groups`() {
        val json = """
            {
                "version": 2,
                "source": "engine",
                "steps": [
                    {
                        "kind": "warmup",
                        "duration": { "type": "distance", "meters": 1500.0 }
                    },
                    {
                        "kind": "repeat",
                        "times": 4,
                        "steps": [
                            {
                                "kind": "work",
                                "duration": { "type": "distance", "meters": 800.0 },
                                "target": { "type": "pace", "min": 190.0, "max": 200.0 }
                            },
                            {
                                "kind": "recovery",
                                "duration": { "type": "time", "seconds": 120 }
                            }
                        ]
                    },
                    {
                        "kind": "cooldown",
                        "duration": { "type": "time", "seconds": 600 }
                    }
                ]
            }
        """.trimIndent()

        val workout = WorkoutEntity(
            id = "w2",
            goalId = "g1",
            scheduledDate = 1730000000000L,
            workoutType = "INTERVALS",
            phase = "BUILD",
            description = "4x800m track intervals",
            customName = "Track Intervals",
            sport = "RUN",
            structuredStepsJson = json,
            targetDistanceKm = 0.0,
            targetPaceSecPerKm = 0,
            targetDurationSec = 0,
        )

        val fitBytes = PlanFitExporter.export(workout)
        assertEquals(0, PlanFitExporter.computeCrc(fitBytes))

        val steps = PlanFitExporter.buildStepDescriptors(workout)
        // Warmup, Work, Recovery, Repeat step, Cooldown = 5 steps
        assertEquals(5, steps.size)
        assertEquals(PlanFitExporter.DURATION_REPEAT_UNTIL_STEPS_CMPLT, steps[3].durationType)
        assertEquals(1L, steps[3].durationValue) // loop back to index 1 (Work)
        assertEquals(4L, steps[3].targetValue) // 4 times
    }

    @Test
    fun `swim sec_per_100m scales with 100_000 numerator and 30s floor`() {
        val json = """
            {
                "version": 2,
                "source": "editor",
                "sport": "SWIM",
                "steps": [
                    {
                        "kind": "work",
                        "label": "100m Sprint",
                        "duration": { "type": "distance", "meters": 100.0 },
                        "target": { "type": "pace", "unit": "sec_per_100m", "min": 45.0, "max": 100.0 }
                    }
                ]
            }
        """.trimIndent()
        val workout = WorkoutEntity(
            id = "w-swim",
            goalId = "g1",
            scheduledDate = 1730000000000L,
            workoutType = "SWIM",
            phase = "BUILD",
            description = "Swim",
            sport = "SWIM",
            structuredStepsJson = json,
            targetDistanceKm = null,
            targetPaceSecPerKm = null,
            targetDurationSec = null,
        )
        val steps = PlanFitExporter.buildStepDescriptors(workout)
        assertEquals(1, steps.size)
        assertEquals(PlanFitExporter.TARGET_SPEED, steps[0].targetType)
        assertEquals(1000L, steps[0].targetLow) // 100_000 / 100
        assertEquals(2222L, steps[0].targetHigh) // 100_000 / 45
    }

    @Test
    fun `fallback power target preserves targetPowerMinWatts below targetPowerWatts`() {
        val workout = WorkoutEntity(
            id = "w-bike",
            goalId = "g1",
            scheduledDate = 1730000000000L,
            workoutType = "RIDE_INTERVALS",
            phase = "BUILD",
            description = "Sweet Spot",
            sport = "BIKE",
            targetDurationSec = 3600,
            targetPowerWatts = 250,
            targetPowerMinWatts = 230,
            targetPowerMaxWatts = 270,
            targetDistanceKm = null,
            targetPaceSecPerKm = null,
        )
        val steps = PlanFitExporter.buildStepDescriptors(workout)
        val main = steps.first { it.name == "Main" }
        assertEquals(PlanFitExporter.TARGET_POWER, main.targetType)
        assertEquals(1230L, main.targetLow)
        assertEquals(1270L, main.targetHigh)
    }

    @Test
    fun `repeat group setRest handles times 1, 2, 4 and lap_press accurately`() {
        val jsonSingle = """
            {
                "version": 2,
                "source": "editor",
                "steps": [
                    {
                        "kind": "repeat",
                        "times": 1,
                        "setRest": { "type": "time", "seconds": 90 },
                        "steps": [{ "kind": "work", "label": "Rep", "duration": { "type": "time", "seconds": 60 } }]
                    }
                ]
            }
        """.trimIndent()
        val single = PlanFitExporter.buildStepDescriptors(
            WorkoutEntity(
                id = "r1",
                goalId = "g1",
                scheduledDate = 0L,
                workoutType = "INTERVALS",
                phase = "BUILD",
                description = "",
                targetDistanceKm = null,
                targetPaceSecPerKm = null,
                targetDurationSec = null,
                structuredStepsJson = jsonSingle,
            )
        )
        assertEquals(1, single.size)
        assertEquals("Rep", single[0].name)

        val jsonTwice = """
            {
                "version": 2,
                "source": "editor",
                "steps": [
                    {
                        "kind": "repeat",
                        "times": 2,
                        "setRest": { "type": "lap_press" },
                        "steps": [{ "kind": "work", "label": "Rep", "duration": { "type": "time", "seconds": 60 } }]
                    }
                ]
            }
        """.trimIndent()
        val twice = PlanFitExporter.buildStepDescriptors(
            WorkoutEntity(
                id = "r2",
                goalId = "g1",
                scheduledDate = 0L,
                workoutType = "INTERVALS",
                phase = "BUILD",
                description = "",
                targetDistanceKm = null,
                targetPaceSecPerKm = null,
                targetDurationSec = null,
                structuredStepsJson = jsonTwice,
            )
        )
        assertEquals(3, twice.size)
        assertEquals("Set Rest", twice[1].name)
        assertEquals(PlanFitExporter.DURATION_OPEN, twice[1].durationType)
        assertEquals(0L, twice[1].durationValue)
        assertEquals("Rep", twice[2].name)

        val jsonFour = """
            {
                "version": 2,
                "source": "editor",
                "steps": [
                    {
                        "kind": "repeat",
                        "times": 4,
                        "setRest": { "type": "time", "seconds": 120 },
                        "steps": [{ "kind": "work", "label": "Rep", "duration": { "type": "distance", "meters": 400.0 } }]
                    }
                ]
            }
        """.trimIndent()
        val four = PlanFitExporter.buildStepDescriptors(
            WorkoutEntity(
                id = "r4",
                goalId = "g1",
                scheduledDate = 0L,
                workoutType = "INTERVALS",
                phase = "BUILD",
                description = "",
                targetDistanceKm = null,
                targetPaceSecPerKm = null,
                targetDurationSec = null,
                structuredStepsJson = jsonFour,
            )
        )
        assertEquals(4, four.size)
        assertEquals("Set Rest", four[1].name)
        assertEquals(PlanFitExporter.DURATION_REPEAT_UNTIL_STEPS_CMPLT, four[2].durationType)
        assertEquals(3L, four[2].targetValue)
        assertEquals("Rep", four[3].name)
    }

    @Test
    fun `zoneLabel resolves using vdot and ftpWatts`() {
        val json = """
            {
                "version": 2,
                "source": "editor",
                "steps": [
                    {
                        "kind": "work",
                        "label": "Threshold",
                        "duration": { "type": "time", "seconds": 1200 },
                        "target": { "type": "pace", "unit": "sec_per_km", "zoneLabel": "T" }
                    },
                    {
                        "kind": "work",
                        "label": "Z4 Bike",
                        "duration": { "type": "time", "seconds": 600 },
                        "target": { "type": "power", "zoneLabel": "Z4" }
                    }
                ]
            }
        """.trimIndent()
        val workout = WorkoutEntity(
            id = "w-zones",
            goalId = "g1",
            scheduledDate = 1730000000000L,
            workoutType = "TEMPO",
            phase = "BUILD",
            description = "Zones",
            sport = "RUN",
            structuredStepsJson = json,
            targetDistanceKm = null,
            targetPaceSecPerKm = null,
            targetDurationSec = null,
        )
        val steps = PlanFitExporter.buildStepDescriptors(workout, ftpWatts = 300, vdot = 55.0)
        assertEquals(2, steps.size)
        assertEquals(PlanFitExporter.TARGET_SPEED, steps[0].targetType)
        assertTrue(steps[0].targetHigh > 4000L)
        assertEquals(PlanFitExporter.TARGET_POWER, steps[1].targetType)
        assertEquals(1271L, steps[1].targetLow)
        assertEquals(1315L, steps[1].targetHigh)
    }
}
