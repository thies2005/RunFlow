package com.runflow2.app.recording

import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import com.runflow2.app.data.db.WorkoutEntity
import com.runflow2.app.domain.model.PaceZoneStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Drives the step engine through deterministic GPS hops (each ~22 m apart, so
 * the <60 m noise filter accepts them; implied speed is unphysical, so the
 * Kalman smoothing is disabled — these tests target the step engine, GPS
 * filtering is covered by RecordingSmoothingTest). TIME-step advancement
 * depends on the wall clock and is covered by the pure
 * [RecordingController.stepRemaining] / [RecordingController.stepCountdownCue]
 * helpers instead.
 */
class RecordingStepsTest {

    private fun distStep(label: String, meters: Double, kind: String = "main") =
        StepRuntime(label, kind, StepDurationType.DISTANCE, 0.0, meters, 240.0)

    private fun timeStep(label: String, seconds: Double, kind: String = "recovery") =
        StepRuntime(label, kind, StepDurationType.TIME, seconds, 0.0, null)

    @Test
    fun `distance steps advance on gps progress and record splits`() = runTest {
        val controller = RecordingController(gpsSmoothingEnabled = false)
        val events = ArrayList<VoiceEvent>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            controller.voice.collect { events += it }
        }
        controller.start(
            null,
            countdownSec = 1,
            resolvedSteps = listOf(distStep("400 m I (1/2)", 30.0), timeStep("90 s rest", 90.0)),
        )
        controller.beginCountdownTick() // 1 -> 0 -> RUNNING
        assertEquals(0, controller.state.value.activeStepIndex)
        assertEquals(30.0, controller.state.value.currentStepRemaining!!, 0.01)

        // first fix anchors lastPt without distance; each hop adds ~22.2 m
        controller.onLocation(0.0, 0.0, 0.0, 2.5, 5f, t = 1_000)
        controller.onLocation(0.0002, 0.0, 0.0, 2.5, 5f, t = 2_000)
        val afterOne = controller.state.value
        assertEquals(0, afterOne.activeStepIndex)
        assertEquals(22.0, afterOne.distanceM, 1.0)
        assertTrue(afterOne.stepProgress in 0.5f..0.9f)
        assertEquals(8.0, afterOne.currentStepRemaining!!, 2.0)

        // second hop crosses the 30 m threshold -> step 0 done, rest begins
        controller.onLocation(0.0004, 0.0, 0.0, 2.5, 5f, t = 3_000)
        val afterTwo = controller.state.value
        assertEquals(1, afterTwo.activeStepIndex)
        assertEquals(0f, afterTwo.stepProgress, 0.001f)
        assertEquals(90.0, afterTwo.currentStepRemaining!!, 0.001)
        assertEquals(1, afterTwo.stepSplits.size)
        val split = afterTwo.stepSplits.single()
        assertEquals("400 m I (1/2)", split.label)
        assertEquals(0, split.index)
        assertEquals(44.0, split.distanceM, 1.0)

        val labels = events.filterIsInstance<VoiceEvent.StepDone>()
        assertEquals(listOf("400 m I (1/2)"), labels.map { it.label })
        val starts = events.filterIsInstance<VoiceEvent.StepStart>()
        assertEquals(listOf("400 m I (1/2)", "90 s rest"), starts.map { it.label })
    }

    @Test
    fun `final completion clears the active step and keeps the splits`() = runTest {
        val controller = RecordingController(gpsSmoothingEnabled = false)
        controller.start(
            null,
            countdownSec = 1,
            resolvedSteps = listOf(distStep("Warm-up 1.0 km", 20.0, kind = "warmup"), distStep("400 m I", 20.0)),
        )
        controller.beginCountdownTick()
        controller.onLocation(0.0, 0.0, 0.0, 2.5, 5f, t = 1_000)
        controller.onLocation(0.0002, 0.0, 0.0, 2.5, 5f, t = 2_000) // ~22 m: step 0 done
        controller.onLocation(0.0004, 0.0, 0.0, 2.5, 5f, t = 3_000) // ~44 m: step 1 done
        val s = controller.state.value
        assertEquals(-1, s.activeStepIndex)
        assertEquals(1f, s.stepProgress, 0.001f)
        assertNull(s.currentStepRemaining)
        assertEquals(2, s.stepSplits.size)
        assertEquals(listOf("Warm-up 1.0 km", "400 m I"), s.stepSplits.map { it.label })
    }

    // ---- pure countdown / remaining math ----

    @Test
    fun `step remaining clamps at zero for both duration types`() {
        val time = timeStep("90 s rest", 90.0)
        assertEquals(80.0, RecordingController.stepRemaining(time, 0.0, 10.0)!!, 0.001)
        assertEquals(0.0, RecordingController.stepRemaining(time, 0.0, 95.0)!!, 0.001)
        val dist = distStep("400 m I", 400.0)
        assertEquals(300.0, RecordingController.stepRemaining(dist, 100.0, 0.0)!!, 0.001)
        assertEquals(0.0, RecordingController.stepRemaining(dist, 450.0, 0.0)!!, 0.001)
    }

    @Test
    fun `countdown cue fires once per second boundary in the last three seconds`() {
        assertEquals(3, RecordingController.stepCountdownCue(2.4, 0))
        assertEquals(3, RecordingController.stepCountdownCue(3.0, 0))
        assertNull(RecordingController.stepCountdownCue(2.4, 3)) // 3 already spoken
        assertEquals(2, RecordingController.stepCountdownCue(2.0, 3))
        assertEquals(1, RecordingController.stepCountdownCue(0.4, 2))
        assertNull(RecordingController.stepCountdownCue(0.4, 1))
        assertNull(RecordingController.stepCountdownCue(5.0, 0)) // outside the window
        assertNull(RecordingController.stepCountdownCue(0.0, 0))
    }

    @Test
    fun `onLapPressed advances lap_press step immediately`() = runTest {
        val controller = RecordingController(gpsSmoothingEnabled = false)
        val lapStep = StepRuntime("Drill", "steady", StepDurationType.LAP_PRESS, 0.0, 0.0, null)
        val nextStep = distStep("Cool down", 1000.0, "cooldown")
        controller.start(null, countdownSec = 1, resolvedSteps = listOf(lapStep, nextStep))
        controller.beginCountdownTick()
        assertEquals(0, controller.state.value.activeStepIndex)

        controller.onLapPressed()
        assertEquals(1, controller.state.value.activeStepIndex)
        assertEquals(1, controller.state.value.stepSplits.size)
        assertEquals("Drill", controller.state.value.stepSplits[0].label)
    }

    @Test
    fun `onLapPressed advances active distance and time steps without corrupting laps then falls back to manual lap`() = runTest {
        val controller = RecordingController(gpsSmoothingEnabled = false)
        val events = ArrayList<VoiceEvent>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            controller.voice.collect { events += it }
        }
        controller.start(
            null,
            countdownSec = 1,
            resolvedSteps = listOf(distStep("Run", 5000.0), timeStep("Recovery", 90.0)),
        )
        controller.beginCountdownTick()
        assertEquals(0, controller.state.value.activeStepIndex)
        assertEquals(0, controller.state.value.laps.size)

        // Pressing Lap on an active DISTANCE step advances to step 1 without adding a Lap or KmDone
        controller.onLapPressed()
        assertEquals(1, controller.state.value.activeStepIndex)
        assertEquals(1, controller.state.value.stepSplits.size)
        assertEquals("Run", controller.state.value.stepSplits[0].label)
        assertEquals(0, controller.state.value.laps.size)
        assertTrue(events.filterIsInstance<VoiceEvent.KmDone>().isEmpty())

        // Pressing Lap on an active TIME step finishes structured steps without adding a Lap
        controller.onLapPressed()
        assertEquals(-1, controller.state.value.activeStepIndex)
        assertEquals(2, controller.state.value.stepSplits.size)
        assertEquals(0, controller.state.value.laps.size)
        assertTrue(events.filterIsInstance<VoiceEvent.KmDone>().isEmpty())

        // Once all steps are finished (activeStepIndex == -1), onLapPressed records a manual lap
        controller.onLapPressed()
        assertEquals(-1, controller.state.value.activeStepIndex)
        assertEquals(1, controller.state.value.laps.size)
        assertEquals(1, events.filterIsInstance<VoiceEvent.LapDone>().size)
        assertTrue(events.filterIsInstance<VoiceEvent.KmDone>().isEmpty())
    }

    @Test
    fun `skipStep advances active step while running or paused without adding laps`() = runTest {
        val controller = RecordingController(gpsSmoothingEnabled = false)
        controller.start(
            null,
            countdownSec = 1,
            resolvedSteps = listOf(distStep("Warm-up", 1000.0, "warmup"), timeStep("Rest", 60.0)),
        )
        controller.beginCountdownTick()
        controller.pause()

        controller.skipStep()
        assertEquals(1, controller.state.value.activeStepIndex)
        assertEquals(1, controller.state.value.stepSplits.size)
        assertEquals(0, controller.state.value.laps.size)

        controller.resume()
        controller.skipStep()
        assertEquals(-1, controller.state.value.activeStepIndex)
        assertEquals(2, controller.state.value.stepSplits.size)
        assertEquals(0, controller.state.value.laps.size)

        // No-op when no active step remains
        controller.skipStep()
        assertEquals(-1, controller.state.value.activeStepIndex)
        assertEquals(2, controller.state.value.stepSplits.size)
    }

    @Test
    fun `non-pace step does not fall back to workout-level pace target`() = runTest {
        val workout = WorkoutEntity(
            id = "w1",
            goalId = "g1",
            scheduledDate = 0L,
            workoutType = "INTERVALS",
            phase = "BUILD",
            description = "Intervals",
            targetDistanceKm = 5.0,
            targetPaceSecPerKm = 240,
            targetDurationSec = null,
            targetPaceMinSecPerKm = 230.0,
            targetPaceMaxSecPerKm = 250.0,
        )
        val controller = RecordingController(gpsSmoothingEnabled = false)
        val events = ArrayList<VoiceEvent>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            controller.voice.collect { events += it }
        }
        controller.start(
            workout,
            countdownSec = 1,
            resolvedSteps = listOf(timeStep("Walk recovery", 120.0)),
        )
        controller.beginCountdownTick()

        // Walk slowly for 30 s — well slower than workout target 230..250 s/km
        for (i in 0..30) {
            controller.onLocation(
                lat = 0.0,
                lng = i * 1.1 / 111_320.0,
                ele = 0.0,
                speed = 1.1,
                accuracy = 5f,
                t = 1_000L + i * 1_000L,
            )
        }
        assertEquals(PaceZoneStatus.NO_TARGET, controller.state.value.paceZone)
        assertTrue(events.filterIsInstance<VoiceEvent.PaceWarning>().isEmpty())
    }

    @Test
    fun `transition grace period suppresses start and end pace warnings`() = runTest {
        val controller = RecordingController(gpsSmoothingEnabled = false)
        val distInterval = distStep("400 m I", 400.0)
        val timeInterval = timeStep("60 s", 60.0)
        val shortTimeInterval = timeStep("16 s", 16.0)

        // Start grace: movingInStep < 15s for DISTANCE
        assertTrue(
            controller.isInTransitionGrace(
                RecordingState(
                    steps = listOf(distInterval),
                    activeStepIndex = 0,
                    elapsedMovingSec = 10.0,
                    currentStepRemaining = 350.0,
                ),
            ),
        )
        // Mid-step: outside start and end grace
        assertFalse(
            controller.isInTransitionGrace(
                RecordingState(
                    steps = listOf(distInterval),
                    activeStepIndex = 0,
                    elapsedMovingSec = 20.0,
                    currentStepRemaining = 100.0,
                ),
            ),
        )
        // End lead-out grace: DISTANCE >= 50m and remaining <= 15m
        assertTrue(
            controller.isInTransitionGrace(
                RecordingState(
                    steps = listOf(distInterval),
                    activeStepIndex = 0,
                    elapsedMovingSec = 60.0,
                    currentStepRemaining = 12.0,
                ),
            ),
        )
        // TIME start grace capped at 50% of duration (8s for 16s step)
        assertTrue(
            controller.isInTransitionGrace(
                RecordingState(
                    steps = listOf(shortTimeInterval),
                    activeStepIndex = 0,
                    elapsedMovingSec = 7.0,
                    currentStepRemaining = 9.0,
                ),
            ),
        )
        assertFalse(
            controller.isInTransitionGrace(
                RecordingState(
                    steps = listOf(shortTimeInterval),
                    activeStepIndex = 0,
                    elapsedMovingSec = 12.0,
                    currentStepRemaining = 4.0, // durationSec < 20 -> no end grace
                ),
            ),
        )
        // TIME >= 20s end lead-out grace when remaining <= 5s
        assertTrue(
            controller.isInTransitionGrace(
                RecordingState(
                    steps = listOf(timeInterval),
                    activeStepIndex = 0,
                    elapsedMovingSec = 56.0,
                    currentStepRemaining = 4.0,
                ),
            ),
        )
    }

    @Test
    fun `KmDone voice is suppressed when 1 km coincides with step transition while Lap is still recorded`() = runTest {
        val controller = RecordingController(gpsSmoothingEnabled = false)
        val events = ArrayList<VoiceEvent>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            controller.voice.collect { events += it }
        }
        controller.start(
            null,
            countdownSec = 1,
            resolvedSteps = listOf(distStep("Warm-up 1 km", 1000.0, "warmup"), distStep("Main", 1000.0)),
        )
        controller.beginCountdownTick()

        // 46 hops of ~22.2 m each = ~1021 m, crossing 1000 m step & 1 km split on the same tick
        for (i in 0..46) {
            controller.onLocation(
                lat = i * 0.0002,
                lng = 0.0,
                ele = 0.0,
                speed = 3.0,
                accuracy = 5f,
                t = 1_000L + i * 1_000L,
            )
        }
        val s = controller.state.value
        assertEquals(1, s.activeStepIndex)
        assertEquals(1, s.laps.size)
        assertEquals(1, s.laps[0].km)
        assertEquals(listOf("Warm-up 1 km"), events.filterIsInstance<VoiceEvent.StepDone>().map { it.label })
        assertTrue("KmDone voice should be suppressed at step transition", events.filterIsInstance<VoiceEvent.KmDone>().isEmpty())
    }

    @Test
    fun `PaceZoneEvaluator evaluate respects ranges and tolerances`() {
        // min < max range [240..260]
        assertEquals(
            com.runflow2.app.domain.model.PaceZoneStatus.TOO_FAST,
            com.runflow2.app.domain.model.PaceZoneEvaluator.evaluate(230.0, minPaceSec = 240.0, maxPaceSec = 260.0),
        )
        assertEquals(
            com.runflow2.app.domain.model.PaceZoneStatus.IN_ZONE,
            com.runflow2.app.domain.model.PaceZoneEvaluator.evaluate(250.0, minPaceSec = 240.0, maxPaceSec = 260.0),
        )
        assertEquals(
            com.runflow2.app.domain.model.PaceZoneStatus.TOO_SLOW,
            com.runflow2.app.domain.model.PaceZoneEvaluator.evaluate(270.0, minPaceSec = 240.0, maxPaceSec = 260.0),
        )

        // min == max (e.g. 250) -> ±5% tolerance (237.5 .. 262.5)
        assertEquals(
            com.runflow2.app.domain.model.PaceZoneStatus.IN_ZONE,
            com.runflow2.app.domain.model.PaceZoneEvaluator.evaluate(240.0, minPaceSec = 250.0, maxPaceSec = 250.0),
        )
        assertEquals(
            com.runflow2.app.domain.model.PaceZoneStatus.TOO_FAST,
            com.runflow2.app.domain.model.PaceZoneEvaluator.evaluate(230.0, minPaceSec = 250.0, maxPaceSec = 250.0),
        )

        // targetPace only (250) -> ±10% tolerance (225 .. 275)
        assertEquals(
            com.runflow2.app.domain.model.PaceZoneStatus.IN_ZONE,
            com.runflow2.app.domain.model.PaceZoneEvaluator.evaluate(235.0, targetPaceSec = 250.0),
        )
        assertEquals(
            com.runflow2.app.domain.model.PaceZoneStatus.TOO_FAST,
            com.runflow2.app.domain.model.PaceZoneEvaluator.evaluate(220.0, targetPaceSec = 250.0),
        )
    }
}
