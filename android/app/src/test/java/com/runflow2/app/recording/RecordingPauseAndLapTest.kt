package com.runflow2.app.recording

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RecordingPauseAndLapTest {

    @Test
    fun `auto-pause triggers on sustained low speed and auto-resumes when moving again`() = runTest {
        val controller = RecordingController(gpsSmoothingEnabled = false)
        val events = ArrayList<VoiceEvent>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            controller.voice.collect { events += it }
        }
        controller.configure(autoPause = true, voice = true)
        controller.start(null, countdownSec = 1)
        controller.beginCountdownTick()

        // Establish running state then stop for >8 s to trigger auto-pause
        controller.onLocation(0.0, 0.0, 10.0, 3.0, 5f, 1_000L)
        controller.onLocation(0.0, 0.0, 10.0, 0.0, 5f, 2_000L)
        controller.onLocation(0.0, 0.0, 10.0, 0.0, 5f, 11_000L)
        assertEquals(RecStatus.PAUSED, controller.state.value.status)
        assertEquals(1, events.filterIsInstance<VoiceEvent.AutoPaused>().size)

        // Low-accuracy or slow fix while auto-paused does not resume
        controller.onLocation(0.0001, 0.0, 10.0, 0.5, 5f, 12_000L)
        assertEquals(RecStatus.PAUSED, controller.state.value.status)
        controller.onLocation(0.0002, 0.0, 10.0, 2.5, 30f, 12_500L)
        assertEquals(RecStatus.PAUSED, controller.state.value.status)

        // Good-accuracy moving fix auto-resumes
        controller.onLocation(0.0003, 0.0, 10.0, 2.0, 5f, 13_000L)
        assertEquals(RecStatus.RUNNING, controller.state.value.status)
        assertEquals(1, events.filterIsInstance<VoiceEvent.AutoResumed>().size)

        // Manual pause must NOT auto-resume on a moving fix
        controller.pause()
        controller.onLocation(0.0004, 0.0, 10.0, 3.0, 5f, 14_000L)
        assertEquals(RecStatus.PAUSED, controller.state.value.status)
    }

    @Test
    fun `paused GPS fixes do not pollute route and resume ignores paused displacement`() {
        val controller = RecordingController(gpsSmoothingEnabled = false)
        controller.configure(autoPause = false, voice = false)
        controller.start(null, countdownSec = 1)
        controller.beginCountdownTick()

        controller.onLocation(0.0, 0.0, 10.0, 3.0, 5f, 1_000L)
        controller.onLocation(0.0002, 0.0, 10.0, 3.0, 5f, 2_000L)
        val distBeforePause = controller.state.value.distanceM
        val ptsBeforePause = controller.state.value.points.size
        assertEquals(2, ptsBeforePause)
        assertTrue(distBeforePause > 20.0)

        controller.pause()
        // GPS fixes while paused must not append points or change distance
        controller.onLocation(0.0050, 0.0, 100.0, 0.0, 4f, 3_000L)
        controller.onLocation(0.0080, 0.0, 120.0, 0.0, 3f, 4_000L)
        assertEquals(ptsBeforePause, controller.state.value.points.size)
        assertEquals(ptsBeforePause, controller.state.value.routePreview.size)
        assertEquals(distBeforePause, controller.state.value.distanceM, 0.001)
        assertEquals(3f, controller.state.value.gpsAccuracyM)

        controller.resume()
        // First fix after resume re-anchors without counting paused jump or elevation gain
        controller.onLocation(0.0100, 0.0, 150.0, 3.0, 5f, 5_000L)
        assertEquals(distBeforePause, controller.state.value.distanceM, 0.001)
        assertEquals(0.0, controller.state.value.elevationGainM, 0.001)

        // Second fix after resume accumulates normally
        controller.onLocation(0.0102, 0.0, 150.0, 3.0, 5f, 6_000L)
        assertEquals(distBeforePause + 22.2, controller.state.value.distanceM, 1.0)
    }

    @Test
    fun `VoiceEvent Started is emitted when countdown finishes`() = runTest {
        val controller = RecordingController(gpsSmoothingEnabled = false)
        val events = ArrayList<VoiceEvent>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            controller.voice.collect { events += it }
        }
        controller.start(null, countdownSec = 2)
        assertTrue(events.filterIsInstance<VoiceEvent.Started>().isEmpty())

        controller.beginCountdownTick()
        assertEquals(listOf(VoiceEvent.Countdown(1)), events)

        controller.beginCountdownTick()
        assertTrue(events.contains(VoiceEvent.Started))
        assertTrue(events.indexOf(VoiceEvent.Started) < events.indexOfFirst { it is VoiceEvent.StepStart })
    }

    @Test
    fun `manual lap does not collide with 1 km auto-lap numbering and emits LapDone`() = runTest {
        val controller = RecordingController(gpsSmoothingEnabled = false)
        val events = ArrayList<VoiceEvent>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            controller.voice.collect { events += it }
        }
        controller.configure(autoPause = false, voice = true)
        controller.start(null, countdownSec = 1)
        controller.beginCountdownTick()

        // Move ~400m (20 steps of ~22.2m)
        var lat = 0.0
        var t = 1_000L
        repeat(20) {
            controller.onLocation(lat, 0.0, 0.0, 3.0, 5f, t)
            lat += 0.0002
            t += 1_000L
        }
        controller.onLapPressed()
        assertEquals(1, controller.state.value.laps.size)
        assertEquals(1, controller.state.value.laps[0].km)
        assertEquals(1, events.filterIsInstance<VoiceEvent.LapDone>().size)
        assertTrue(events.filterIsInstance<VoiceEvent.KmDone>().isEmpty())

        // Continue past 1,000m total distance
        repeat(35) {
            controller.onLocation(lat, 0.0, 0.0, 3.0, 5f, t)
            lat += 0.0002
            t += 1_000L
        }
        assertEquals(2, controller.state.value.laps.size)
        assertEquals(listOf(1, 2), controller.state.value.laps.map { it.km })
        assertEquals(1, events.filterIsInstance<VoiceEvent.KmDone>().size)
        assertEquals(1, events.filterIsInstance<VoiceEvent.KmDone>().single().km)
    }

    @Test
    fun `downsampleRoutePoints preserves first and last points within limit`() {
        val pts = (0 until 10_000).map { i ->
            GeoPt(lat = i * 0.0001, lng = i * 0.0001, ele = 10.0, t = i * 1000L, speed = 3.0)
        }
        val sampled = RecordingService.downsampleRoutePoints(pts, 4000)
        assertEquals(4000, sampled.size)
        assertEquals(pts.first(), sampled.first())
        assertEquals(pts.last(), sampled.last())

        val small = pts.take(100)
        assertEquals(small, RecordingService.downsampleRoutePoints(small, 4000))
    }

    @Test
    fun `gps dropout jump over 60m re-anchors without freezing subsequent distance`() {
        val controller = RecordingController(gpsSmoothingEnabled = false)
        controller.start(null, countdownSec = 1)
        controller.beginCountdownTick()

        var t = 10_000L
        var lat = 52.0000
        // Normal running segment
        repeat(5) {
            controller.onLocation(lat, 0.0, 10.0, 3.0, 5f, t)
            lat += 0.0001 // ~11.1 m
            t += 3_000L
        }
        val distBeforeGap = controller.state.value.distanceM
        assertTrue("Expected initial distance > 30m, got $distBeforeGap", distBeforeGap > 30.0)

        // Simulate a 150m GPS tunnel dropout (exceeds 60m single-step cap)
        lat += 0.0014 // ~155 m
        t += 45_000L
        controller.onLocation(lat, 0.0, 10.0, 3.0, 5f, t)
        assertEquals("Gap jump should not be added to distance", distBeforeGap, controller.state.value.distanceM, 0.01)

        // Subsequent normal fixes must resume accumulating distance instead of staying frozen
        repeat(4) {
            lat += 0.0001
            t += 3_000L
            controller.onLocation(lat, 0.0, 10.0, 3.0, 5f, t)
        }
        assertTrue(
            "Expected distance to resume after re-anchor (> ${distBeforeGap + 30.0}), got ${controller.state.value.distanceM}",
            controller.state.value.distanceM > distBeforeGap + 30.0
        )
    }
}
