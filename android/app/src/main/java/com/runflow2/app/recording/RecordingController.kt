package com.runflow2.app.recording

import com.runflow2.app.core.gps.GpsSample
import com.runflow2.app.core.gps.LocationFilter
import com.runflow2.app.data.db.WorkoutEntity
import com.runflow2.app.data.repo.GpsSmoothingMode
import com.runflow2.app.domain.model.PaceZoneEvaluator
import com.runflow2.app.domain.model.PaceZoneStatus
import com.runflow2.app.domain.model.WorkoutType
import com.runflow2.app.domain.plan.structured.Target
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

enum class RecStatus { IDLE, COUNTDOWN, RUNNING, PAUSED, FINISHED }

/** Any recording with elapsed time or distance can be saved; zero-length sessions surface a reason to the user. */
internal fun RecordingState.isSaveable(): Boolean =
    status != RecStatus.IDLE && (elapsedMovingSec > 0.0 || distanceM > 0.0)

data class GeoPt(val lat: Double, val lng: Double, val ele: Double, val t: Long, val speed: Double)

data class Lap(val km: Int, val durSec: Int, val paceSecPerKm: Int)

enum class StepDurationType { TIME, DISTANCE, LAP_PRESS }

data class StepRuntime(
    val label: String,
    val kind: String, // warmup / main / recovery / cooldown / repeat / steady / transition
    val durationType: StepDurationType,
    val durationSec: Double,
    val distanceM: Double,
    val targetPaceSecPerKm: Double?,
    val target: Target? = null,
    val targetPaceMinSecPerKm: Double? = null,
    val targetPaceMaxSecPerKm: Double? = null,
    val isSwim: Boolean = false,
    val note: String? = null,
    val hrZone: Int? = null,
    val targetPowerWatts: Int? = null,
    val targetPowerMinWatts: Int? = null,
    val targetPowerMaxWatts: Int? = null,
) {
    val minPaceSecPerKm: Double? get() = targetPaceMinSecPerKm
    val maxPaceSecPerKm: Double? get() = targetPaceMaxSecPerKm
}

/** Completed structured step (in-memory split marker; not part of the km laps). */
data class StepSplit(
    val index: Int,
    val label: String,
    val durSec: Int,
    val distanceM: Double,
    val paceSecPerKm: Int?,
)

sealed interface VoiceEvent {
    data class Countdown(val n: Int) : VoiceEvent
    data class KmDone(val km: Int, val paceSecPerKm: Int) : VoiceEvent
    data class LapDone(val lapNumber: Int, val paceSecPerKm: Int) : VoiceEvent
    data class StepStart(val label: String) : VoiceEvent
    data class StepDone(val label: String) : VoiceEvent
    data class PaceWarning(val status: PaceZoneStatus) : VoiceEvent
    data object AutoPaused : VoiceEvent
    data object AutoResumed : VoiceEvent
    data object Started : VoiceEvent
}

data class RecordingState(
    val status: RecStatus = RecStatus.IDLE,
    val sportType: String = "RUN",
    val countdownRemaining: Int = 3,
    val startedAtMillis: Long? = null,
    val elapsedMovingSec: Double = 0.0,
    val elapsedTotalSec: Double = 0.0,
    val distanceM: Double = 0.0,
    val currentPaceSecPerKm: Double? = null,
    val avgPaceSecPerKm: Double? = null,
    val currentHr: Int? = null,
    val cadence: Int? = null,
    val averageCadence: Double? = null,
    val elevationGainM: Double = 0.0,
    val gpsAccuracyM: Float? = null,
    val gpsFixed: Boolean = false,
    val points: List<GeoPt> = emptyList(),
    val routePreview: List<Pair<Double, Double>> = emptyList(),
    val laps: List<Lap> = emptyList(),
    val autoPauseEnabled: Boolean = true,
    val voiceEnabled: Boolean = true,
    val targetPaceSecPerKm: Double? = null,
    val targetPaceMinSecPerKm: Double? = null,
    val targetPaceMaxSecPerKm: Double? = null,
    val targetHrZone: Int? = null,
    val targetHrMinBpm: Int? = null,
    val targetHrMaxBpm: Int? = null,
    val targetPowerWatts: Int? = null,
    val targetPowerMinWatts: Int? = null,
    val targetPowerMaxWatts: Int? = null,
    val workoutName: String? = null,
    val workoutId: String? = null,
    val steps: List<StepRuntime> = emptyList(),
    val activeStepIndex: Int = -1,
    val stepProgress: Float = 0f,
    // seconds left (TIME steps) or meters left (DISTANCE steps) in the active step
    val currentStepRemaining: Double? = null,
    val stepSplits: List<StepSplit> = emptyList(),
) {
    val activeStep: StepRuntime? get() = steps.getOrNull(activeStepIndex)

    val paceZone: PaceZoneStatus
        get() = evaluateRecordingPaceZone(this)
}

/**
 * Singleton recording state machine. The foreground service feeds it GPS samples
 * and wall-clock ticks; the UI observes [state] and sends commands.
 *
 * All state (including [gpsFilter]) is main-thread confined: the GPS callback
 * and the service ticker both arrive on the main looper, so nothing here is
 * synchronized.
 */
internal fun evaluateRecordingPaceZone(
    state: RecordingState,
    currentPaceSec: Double? = state.currentPaceSecPerKm,
): PaceZoneStatus {
    if (state.steps.isNotEmpty()) {
        val step = state.steps.getOrNull(state.activeStepIndex) ?: return PaceZoneStatus.NO_TARGET
        if (step.minPaceSecPerKm == null && step.maxPaceSecPerKm == null && step.targetPaceSecPerKm == null) {
            return PaceZoneStatus.NO_TARGET
        }
        return PaceZoneEvaluator.evaluate(
            currentPaceSec = currentPaceSec,
            minPaceSec = step.minPaceSecPerKm,
            maxPaceSec = step.maxPaceSecPerKm,
            targetPaceSec = step.targetPaceSecPerKm,
            isSwim = step.target is Target.Pace && step.target.unit == "sec_per_100m",
        )
    }
    return PaceZoneEvaluator.evaluate(
        currentPaceSec = currentPaceSec,
        minPaceSec = state.targetPaceMinSecPerKm,
        maxPaceSec = state.targetPaceMaxSecPerKm,
        targetPaceSec = state.targetPaceSecPerKm,
        isSwim = false,
    )
}

class RecordingController(
    gpsSmoothingEnabled: Boolean = true,
) {

    /**
     * Kalman GPS smoothing mode; snapshot taken by RecordingService when a session
     * starts (changing the setting mid-run applies to the next session).
     */
    var gpsSmoothingMode: GpsSmoothingMode =
        if (gpsSmoothingEnabled) GpsSmoothingMode.LOW else GpsSmoothingMode.OFF
        set(value) {
            field = value
            gpsFilter = LocationFilter.forMode(value, _state.value.sportType.ifBlank { selectedSportType })
        }

    var gpsSmoothingEnabled: Boolean
        get() = gpsSmoothingMode != GpsSmoothingMode.OFF
        set(value) {
            gpsSmoothingMode = if (value) GpsSmoothingMode.LOW else GpsSmoothingMode.OFF
        }

    /** Set by the dashboard/plan when the user taps Start on a specific planned workout. */
    var pendingWorkoutId: String? = null

    /** Selected sport on the Record screen ("RUN", "RIDE", "WALK", "SWIM", "WORKOUT"). */
    var selectedSportType: String = "RUN"

    /** Id of the most recently saved recording, for post-run summary navigation. */
    var lastSavedActivityId: String? = null

    /** User-visible reason when a save attempt was rejected or failed. */
    private val _saveFeedback = MutableStateFlow<String?>(null)
    val saveFeedback: StateFlow<String?> = _saveFeedback.asStateFlow()

    fun reportSaveFeedback(message: String) {
        _saveFeedback.value = message
    }

    fun clearSaveFeedback() {
        _saveFeedback.value = null
    }

    private val _state = MutableStateFlow(RecordingState())
    val state: StateFlow<RecordingState> = _state.asStateFlow()

    private val _voice = MutableSharedFlow<VoiceEvent>(extraBufferCapacity = 16)
    val voice: SharedFlow<VoiceEvent> = _voice.asSharedFlow()

    // One Kalman GPS-smoothing filter per session; reset on start, resume and
    // session end so each session (and each pause) re-anchors on a fresh fix.
    private var gpsFilter: LocationFilter = LocationFilter.forMode(gpsSmoothingMode)

    // engine internals
    private val pointsBuffer = ArrayList<GeoPt>(2048)
    private val previewBuffer = ArrayList<Pair<Double, Double>>(2048)
    private var totalActiveSteps = 0L
    private var pauseAnchorPt: GeoPt? = null
    private val stepTimestampsMs = ArrayDeque<Long>()
    private var lastPt: GeoPt? = null
    private var lastLapDistM = 0.0
    private var lastLapMovingSec = 0.0
    private var lastAutoLapKm = 0
    private val speedWindow = ArrayDeque<Pair<Long, Double>>() // t, cumulative distance
    private var lastEle: Double? = null
    private var slowSinceMs: Long? = null
    private var paceWarnSinceMs: Long? = null
    private var autoPaused = false
    private var finishPreviousStatus: RecStatus? = null
    private var lastTick: Long = 0

    // step engine
    private var stepStartDist = 0.0
    private var stepStartMoving = 0.0
    private var lastStepCue = 0
    private var lastStepTransitionMovingSec: Double = Double.NEGATIVE_INFINITY

    fun configure(autoPause: Boolean, voice: Boolean) {
        _state.value = _state.value.copy(autoPauseEnabled = autoPause, voiceEnabled = voice)
    }

    /**
     * [resolvedSteps] lets a caller that has VDOT access inject the parsed
     * structuredSteps; without them the flat targets are synthesized as before.
     */
    fun start(
        workout: WorkoutEntity?,
        countdownSec: Int = 3,
        resolvedSteps: List<StepRuntime>? = null,
        sportOverride: String? = null,
    ) {
        val steps = resolvedSteps ?: buildSteps(workout)
        val resolvedSport = sportOverride ?: workout?.let { w ->
            when {
                w.sport.equals("BIKE", ignoreCase = true) || w.sport.equals("RIDE", ignoreCase = true) ||
                    w.workoutType in setOf("RIDE", "LONG_RIDE", "RIDE_INTERVALS", "CROSS_TRAIN") -> "RIDE"
                w.sport.equals("SWIM", ignoreCase = true) || w.workoutType in setOf("SWIM", "SWIM_DRILL", "OPEN_WATER_SWIM") -> "SWIM"
                w.sport.equals("STRENGTH", ignoreCase = true) || w.workoutType == "STRENGTH" -> "WORKOUT"
                else -> "RUN"
            }
        } ?: selectedSportType
        pointsBuffer.clear()
        previewBuffer.clear()
        _saveFeedback.value = null
        stepTimestampsMs.clear()
        totalActiveSteps = 0L
        pauseAnchorPt = null
        _state.value = RecordingState(
            status = RecStatus.COUNTDOWN,
            sportType = resolvedSport,
            countdownRemaining = countdownSec,
            autoPauseEnabled = _state.value.autoPauseEnabled,
            voiceEnabled = _state.value.voiceEnabled,
            targetPaceSecPerKm = workout?.targetPaceSecPerKm?.toDouble(),
            targetPaceMinSecPerKm = workout?.targetPaceMinSecPerKm,
            targetPaceMaxSecPerKm = workout?.targetPaceMaxSecPerKm,
            targetHrZone = workout?.targetHrZone,
            targetHrMinBpm = workout?.targetHrMinBpm,
            targetHrMaxBpm = workout?.targetHrMaxBpm,
            targetPowerWatts = workout?.targetPowerWatts,
            targetPowerMinWatts = workout?.targetPowerMinWatts,
            targetPowerMaxWatts = workout?.targetPowerMaxWatts,
            workoutName = workout?.let { runName(it) },
            workoutId = workout?.id,
            steps = steps,
            activeStepIndex = if (steps.isEmpty()) -1 else 0,
            currentStepRemaining = steps.firstOrNull()?.let { stepRemaining(it, 0.0, 0.0) },
        )
        lastPt = null
        lastEle = null
        pauseAnchorPt = null
        lastLapDistM = 0.0
        lastLapMovingSec = 0.0
        lastAutoLapKm = 0
        slowSinceMs = null
        autoPaused = false
        stepStartDist = 0.0
        stepStartMoving = 0.0
        lastStepCue = 0
        lastStepTransitionMovingSec = Double.NEGATIVE_INFINITY
        speedWindow.clear()
        paceWarnSinceMs = null
        gpsFilter = LocationFilter.forMode(gpsSmoothingMode, resolvedSport)
    }

    private fun runName(w: WorkoutEntity): String {
        w.customName?.takeIf { it.isNotBlank() }?.let { return it }
        val type = runCatching { WorkoutType.valueOf(w.workoutType) }.getOrDefault(WorkoutType.EASY)
        return when (type) {
            WorkoutType.EASY -> "Training Run"
            WorkoutType.LONG_RUN -> "Long Run"
            WorkoutType.TEMPO -> "Tempo Run"
            WorkoutType.INTERVALS -> "Interval Session"
            WorkoutType.FARTLEK -> "Fartlek"
            WorkoutType.REPETITIONS -> "Repetition Session"
            WorkoutType.RACE -> "Race"
            WorkoutType.RECOVERY -> "Recovery Run"
            else -> type.label
        }
    }

    fun beginCountdownTick() {
        // called by service every second while COUNTDOWN
        val s = _state.value
        if (s.status != RecStatus.COUNTDOWN) return
        val n = s.countdownRemaining - 1
        if (n <= 0) {
            _state.value = s.copy(status = RecStatus.RUNNING, countdownRemaining = 0, startedAtMillis = System.currentTimeMillis())
            lastTick = System.currentTimeMillis()
            _voice.tryEmit(VoiceEvent.Started)
            _voice.tryEmit(VoiceEvent.StepStart(activeLabel()))
        } else {
            _state.value = s.copy(countdownRemaining = n)
            _voice.tryEmit(VoiceEvent.Countdown(n))
        }
    }

    fun pause() {
        if (finishPreviousStatus != null) return
        val s = _state.value
        if (s.status != RecStatus.RUNNING) return
        autoPaused = false
        pauseAnchorPt = null
        slowSinceMs = null
        _state.value = s.copy(status = RecStatus.PAUSED)
    }

    fun resume() {
        if (finishPreviousStatus != null) return
        val s = _state.value
        if (s.status != RecStatus.PAUSED) return
        gpsFilter.reset() // fresh anchor after the pause (manual or auto-pause)
        lastPt = null
        lastEle = null
        pauseAnchorPt = null
        slowSinceMs = null
        speedWindow.clear()
        paceWarnSinceMs = null
        autoPaused = false // a manual resume must not be undone by the latch
        _state.value = s.copy(status = RecStatus.RUNNING)
        lastTick = System.currentTimeMillis()
    }

    /** Freeze both elapsed clocks and GPS while the finish decision is open. */
    fun beginFinish() {
        val status = _state.value.status
        if (finishPreviousStatus != null || status !in setOf(RecStatus.RUNNING, RecStatus.PAUSED)) return
        tick()
        finishPreviousStatus = status
        _state.value = _state.value.copy(status = RecStatus.PAUSED)
    }

    fun cancelFinish() {
        val previous = finishPreviousStatus ?: return
        finishPreviousStatus = null
        lastTick = System.currentTimeMillis()
        speedWindow.clear()
        paceWarnSinceMs = null
        if (previous == RecStatus.RUNNING) {
            gpsFilter.reset()
            lastPt = null
            lastEle = null
            slowSinceMs = null
        }
        _state.value = _state.value.copy(status = previous)
    }

    /** Called by the service ticker roughly every second. */
    fun tick() {
        if (finishPreviousStatus != null) return
        val s = _state.value
        when (s.status) {
            RecStatus.COUNTDOWN -> beginCountdownTick()
            RecStatus.RUNNING -> {
                val now = System.currentTimeMillis()
                val dt = (now - lastTick) / 1000.0
                lastTick = now
                val moving = s.elapsedMovingSec + dt
                var ns = s.copy(elapsedTotalSec = s.elapsedTotalSec + dt, elapsedMovingSec = moving)
                ns = advanceSteps(ns)
                _state.value = ns
            }
            RecStatus.PAUSED -> {
                val now = System.currentTimeMillis()
                val dt = (now - lastTick) / 1000.0
                lastTick = now
                _state.value = s.copy(elapsedTotalSec = s.elapsedTotalSec + dt)
            }
            else -> {}
        }
    }

    /** GPS sample from the location client. */
    fun onLocation(lat: Double, lng: Double, ele: Double, speed: Double, accuracy: Float, t: Long = System.currentTimeMillis()) {
        if (finishPreviousStatus != null) return
        val s = _state.value
        if (s.status != RecStatus.RUNNING && s.status != RecStatus.PAUSED) return

        // Kalman smoothing first (disabled -> the raw sample passes through
        // unchanged). A rejected fix adds no point/distance/pace, but a better
        // raw accuracy still updates the GPS chip so it reflects signal quality.
        val raw = GpsSample(lat, lng, ele, accuracy, speed.toFloat(), t)
        val fix = if (gpsSmoothingEnabled) gpsFilter.filter(raw) else raw
        if (fix == null) {
            if (accuracy < (s.gpsAccuracyM ?: Float.MAX_VALUE)) {
                _state.value = s.copy(gpsAccuracyM = accuracy, gpsFixed = true)
            }
            return
        }
        val pt = GeoPt(fix.latitude, fix.longitude, fix.altitudeMeters, fix.timestampMs, fix.speedMetersPerSecond.toDouble())

        var ns = if (s.status == RecStatus.RUNNING) {
            var dist = s.distanceM
            var eleGain = s.elevationGainM
            val last = lastPt
            if (last == null) {
                lastPt = pt
                lastEle = fix.altitudeMeters
            } else {
                val d = haversine(last.lat, last.lng, fix.latitude, fix.longitude)
                if (accuracy < 25f) {
                    if (d > 1.5 && d < 60.0) {
                        dist += d
                        lastPt = pt
                        val prevEle = lastEle
                        if (prevEle == null) {
                            lastEle = fix.altitudeMeters
                        } else {
                            val dEle = fix.altitudeMeters - prevEle
                            if (dEle > 1.0) {
                                eleGain += dEle
                                lastEle = fix.altitudeMeters
                            } else if (dEle < -1.0) {
                                lastEle = fix.altitudeMeters
                            }
                        }
                    } else if (d >= 60.0) {
                        // Re-anchor after a legitimate GPS dropout/discontinuity without counting the gap.
                        lastPt = pt
                        lastEle = fix.altitudeMeters
                    }
                }
            }
            // mode-aware responsive pace window (8 s for LOW/OFF, 15 s for HIGH)
            val speedWindowMs = if (gpsSmoothingMode == GpsSmoothingMode.HIGH) 15_000L else 8_000L
            speedWindow.addLast(t to dist)
            while (speedWindow.size > 2 && t - speedWindow.first().first > speedWindowMs) speedWindow.removeFirst()
            val windowDist = dist - speedWindow.first().second
            val windowTime = (t - speedWindow.first().first) / 1000.0
            val windowSpeed = if (windowTime > 3.0 && windowDist > 3.0) windowDist / windowTime else null
            val dopplerSpeed = if (fix.speedMetersPerSecond > 0.3f && accuracy < 15f) {
                fix.speedMetersPerSecond.toDouble()
            } else {
                null
            }
            val blendedSpeed = when {
                windowSpeed != null && dopplerSpeed != null -> {
                    val dopplerWeight = if (gpsSmoothingMode == GpsSmoothingMode.HIGH) 0.3 else 0.6
                    dopplerWeight * dopplerSpeed + (1.0 - dopplerWeight) * windowSpeed
                }
                windowSpeed != null -> windowSpeed
                dopplerSpeed != null && dopplerSpeed > 0.5 -> dopplerSpeed
                else -> null
            }
            val pace = blendedSpeed?.takeIf { it > 0.0 }?.let { (1000.0 / it).coerceIn(120.0, 1800.0) }

            // auto-pause detection
            val instSpeed = if (windowTime > 3.0) windowDist / windowTime else speed
            if (s.autoPauseEnabled && instSpeed < 0.5) {
                val since = slowSinceMs ?: t.also { slowSinceMs = it }
                if (t - since > 8_000) {
                    autoPaused = true
                    slowSinceMs = null
                    _voice.tryEmit(VoiceEvent.AutoPaused)
                }
            } else {
                slowSinceMs = null
            }

            val avgPace = if (dist > 20.0) 1000.0 / (dist / s.elapsedMovingSec.coerceAtLeast(1.0)) else null

            pointsBuffer.add(pt)
            if (previewBuffer.size >= 2000) previewBuffer.removeAt(0)
            previewBuffer.add(pt.lat to pt.lng)
            var st = s.copy(
                distanceM = dist,
                elevationGainM = eleGain,
                currentPaceSecPerKm = pace,
                avgPaceSecPerKm = avgPace,
                gpsAccuracyM = accuracy,
                gpsFixed = true,
                points = pointsBuffer.toList(),
                routePreview = previewBuffer.toList(),
                status = if (autoPaused) RecStatus.PAUSED else RecStatus.RUNNING,
            )

            // Step-first ordering: advance steps once before pace-zone warning & 1 km split
            val stepIndexBefore = st.activeStepIndex
            st = advanceSteps(st)
            val stepTransitioned = st.activeStepIndex != stepIndexBefore

            // pace zone voice warning (needs 20 s continuously out of zone; suppressed during transition grace)
            if (isInTransitionGrace(st)) {
                paceWarnSinceMs = null
            } else {
                val zone = evaluateRecordingPaceZone(st, pace)
                if (zone == PaceZoneStatus.TOO_FAST || zone == PaceZoneStatus.TOO_SLOW) {
                    val since = paceWarnSinceMs ?: t.also { paceWarnSinceMs = it }
                    if (t - since > 20_000) {
                        _voice.tryEmit(VoiceEvent.PaceWarning(zone))
                        paceWarnSinceMs = t
                    }
                } else {
                    paceWarnSinceMs = null
                }
            }

            // auto-lap (always records Lap, suppresses KmDone voice near step transitions)
            val kmCompleted = (dist / 1000.0).toInt()
            if (kmCompleted > lastAutoLapKm) {
                val lapMoving = st.elapsedMovingSec - lastLapMovingSec
                val lapDist = st.distanceM - lastLapDistM
                val lapPace = if (lapDist > 100) (lapMoving / (lapDist / 1000.0)).toInt() else 0
                lastAutoLapKm = kmCompleted
                lastLapDistM = st.distanceM
                lastLapMovingSec = st.elapsedMovingSec
                val lapNumber = st.laps.size + 1
                st = st.copy(laps = st.laps + Lap(lapNumber, lapMoving.toInt(), lapPace))
                val active = st.steps.getOrNull(st.activeStepIndex)
                val stepEndingSoon = active != null && when (active.durationType) {
                    StepDurationType.TIME -> (st.currentStepRemaining ?: Double.MAX_VALUE) <= 5.0
                    StepDurationType.DISTANCE -> (st.currentStepRemaining ?: Double.MAX_VALUE) <= 15.0
                    StepDurationType.LAP_PRESS -> false
                }
                val recentTransition = (st.elapsedMovingSec - lastStepTransitionMovingSec) < 5.0
                if (!stepTransitioned && !recentTransition && !stepEndingSoon) {
                    _voice.tryEmit(VoiceEvent.KmDone(kmCompleted, lapPace))
                }
            }
            st
        } else {
            var dispSpeed = 0.0
            var dispDist = 0.0
            if (autoPaused && accuracy < 25f) {
                val anchor = pauseAnchorPt
                if (anchor == null) {
                    pauseAnchorPt = pt
                } else {
                    dispDist = haversine(anchor.lat, anchor.lng, pt.lat, pt.lng)
                    val dtSec = (t - anchor.t) / 1000.0
                    if (dtSec > 0.5) dispSpeed = dispDist / dtSec
                }
            }
            val resumeSpeed = maxOf(speed, fix.speedMetersPerSecond.toDouble(), dispSpeed)
            if (autoPaused && accuracy < 25f && (resumeSpeed > 0.9 || dispDist > 10.0)) {
                pauseAnchorPt = null
                resume()
                _voice.tryEmit(VoiceEvent.AutoResumed)
                _state.value = _state.value.copy(
                    gpsAccuracyM = accuracy,
                    gpsFixed = true,
                )
                return
            }
            s.copy(
                gpsAccuracyM = accuracy,
                gpsFixed = true,
            )
        }
        _state.value = ns
    }

    /** Hardware step-detector callback: computes rolling 20s running cadence (spm). */
    fun onStepDetected(nowMs: Long = System.currentTimeMillis()) {
        val s = _state.value
        if (s.status != RecStatus.RUNNING) return
        totalActiveSteps++
        stepTimestampsMs.addLast(nowMs)
        while (stepTimestampsMs.isNotEmpty() && nowMs - stepTimestampsMs.first() > 20_000L) {
            stepTimestampsMs.removeFirst()
        }
        val avgCadence = if (totalActiveSteps >= 6 && s.elapsedMovingSec >= 10.0) {
            (totalActiveSteps * 60.0 / s.elapsedMovingSec).coerceIn(40.0, 240.0)
        } else {
            s.averageCadence
        }
        if (stepTimestampsMs.size >= 6) {
            val spanSec = ((nowMs - stepTimestampsMs.first()) / 1000.0).coerceAtLeast(3.0)
            val spm = ((stepTimestampsMs.size - 1) * 60.0 / spanSec).toInt().coerceIn(80, 240)
            _state.value = s.copy(cadence = spm, averageCadence = avgCadence)
        } else if (avgCadence != s.averageCadence) {
            _state.value = s.copy(averageCadence = avgCadence)
        }
    }

    internal fun isInTransitionGrace(s: RecordingState): Boolean {
        val active = s.steps.getOrNull(s.activeStepIndex) ?: return false
        val movingInStep = s.elapsedMovingSec - stepStartMoving
        val startGraceSec = when (active.durationType) {
            StepDurationType.TIME -> minOf(15.0, active.durationSec * 0.5)
            StepDurationType.DISTANCE, StepDurationType.LAP_PRESS -> 15.0
        }
        if (movingInStep < startGraceSec) return true
        val remaining = s.currentStepRemaining ?: Double.MAX_VALUE
        if (active.durationType == StepDurationType.TIME && active.durationSec >= 20.0 && remaining <= 5.0) {
            return true
        }
        if (active.durationType == StepDurationType.DISTANCE && active.distanceM >= 50.0 && remaining <= 15.0) {
            return true
        }
        return false
    }

    private fun completeActiveStep(s: RecordingState, skipped: Boolean): RecordingState {
        val step = s.steps.getOrNull(s.activeStepIndex) ?: return s
        val distInStep = s.distanceM - stepStartDist
        val movingInStep = s.elapsedMovingSec - stepStartMoving
        if (!skipped) {
            _voice.tryEmit(VoiceEvent.StepDone(step.label))
        }
        val split = StepSplit(
            index = s.activeStepIndex,
            label = step.label,
            durSec = movingInStep.toInt(),
            distanceM = distInStep,
            paceSecPerKm = if (distInStep > 50) (movingInStep / (distInStep / 1000.0)).toInt() else null,
        )
        val next = s.activeStepIndex + 1
        stepStartDist = s.distanceM
        stepStartMoving = s.elapsedMovingSec
        lastStepTransitionMovingSec = s.elapsedMovingSec
        lastStepCue = 0
        if (speedWindow.isNotEmpty()) {
            val latestT = speedWindow.last().first
            while (speedWindow.size > 1 && latestT - speedWindow.first().first > 3_000L) {
                speedWindow.removeFirst()
            }
        }
        paceWarnSinceMs = null
        return if (next < s.steps.size) {
            _voice.tryEmit(VoiceEvent.StepStart(s.steps[next].label))
            s.copy(
                activeStepIndex = next,
                stepProgress = 0f,
                currentStepRemaining = stepRemaining(s.steps[next], 0.0, 0.0),
                stepSplits = s.stepSplits + split,
            )
        } else {
            s.copy(
                activeStepIndex = -1,
                stepProgress = 1f,
                currentStepRemaining = null,
                stepSplits = s.stepSplits + split,
            )
        }
    }

    private fun advanceSteps(s: RecordingState): RecordingState {
        if (s.steps.isEmpty() || s.activeStepIndex < 0 || s.activeStepIndex >= s.steps.size) return s
        val step = s.steps[s.activeStepIndex]
        val distInStep = s.distanceM - stepStartDist
        val movingInStep = s.elapsedMovingSec - stepStartMoving
        val done = when (step.durationType) {
            StepDurationType.DISTANCE -> distInStep >= step.distanceM && step.distanceM > 0
            StepDurationType.TIME -> movingInStep >= step.durationSec && step.durationSec > 0
            StepDurationType.LAP_PRESS -> false
        }
        if (done) {
            return completeActiveStep(s, skipped = false)
        }
        val progress = when (step.durationType) {
            StepDurationType.DISTANCE -> if (step.distanceM > 0) (distInStep / step.distanceM).toFloat() else 0f
            StepDurationType.TIME -> if (step.durationSec > 0) (movingInStep / step.durationSec).toFloat() else 0f
            StepDurationType.LAP_PRESS -> 0f
        }
        val remaining = stepRemaining(step, distInStep, movingInStep)
        if (step.durationType == StepDurationType.TIME && remaining != null) {
            stepCountdownCue(remaining, lastStepCue)?.let { cue ->
                lastStepCue = cue
                _voice.tryEmit(VoiceEvent.Countdown(cue))
            }
        }
        return s.copy(stepProgress = progress.coerceIn(0f, 1f), currentStepRemaining = remaining)
    }

    /**
     * Garmin-style Option A: advances ANY active structured step (recording only a StepSplit),
     * or records a manual lap split when no structured step is active.
     */
    fun onLapPressed() {
        if (finishPreviousStatus != null) return
        val s = _state.value
        if (s.status != RecStatus.RUNNING && s.status != RecStatus.PAUSED) return

        val activeStep = s.steps.getOrNull(s.activeStepIndex)
        if (activeStep != null) {
            _state.value = completeActiveStep(
                s,
                skipped = activeStep.durationType != StepDurationType.LAP_PRESS,
            )
        } else {
            val lapMoving = s.elapsedMovingSec - lastLapMovingSec
            val lapDist = s.distanceM - lastLapDistM
            val lapPace = if (lapDist > 100) (lapMoving / (lapDist / 1000.0)).toInt() else 0
            val lapIndex = s.laps.size + 1
            lastLapDistM = s.distanceM
            lastLapMovingSec = s.elapsedMovingSec
            _state.value = s.copy(laps = s.laps + Lap(lapIndex, lapMoving.toInt(), lapPace))
            _voice.tryEmit(VoiceEvent.LapDone(lapIndex, lapPace))
        }
    }

    /** Skips the current structured step while RUNNING or PAUSED. */
    fun skipStep() {
        if (finishPreviousStatus != null) return
        val s = _state.value
        if (s.status != RecStatus.RUNNING && s.status != RecStatus.PAUSED) return
        if (s.steps.getOrNull(s.activeStepIndex) != null) {
            _state.value = completeActiveStep(s, skipped = true)
        }
    }

    private fun activeLabel(): String {
        val s = _state.value
        return s.steps.getOrNull(s.activeStepIndex)?.label ?: "run"
    }

    fun reset() {
        finishPreviousStatus = null
        gpsFilter.reset()
        pointsBuffer.clear()
        previewBuffer.clear()
        stepTimestampsMs.clear()
        lastPt = null
        lastEle = null
        lastLapDistM = 0.0
        lastLapMovingSec = 0.0
        lastAutoLapKm = 0
        speedWindow.clear()
        slowSinceMs = null
        paceWarnSinceMs = null
        autoPaused = false
        stepStartDist = 0.0
        stepStartMoving = 0.0
        lastStepCue = 0
        lastStepTransitionMovingSec = Double.NEGATIVE_INFINITY
        _state.value = RecordingState(
            autoPauseEnabled = _state.value.autoPauseEnabled,
            voiceEnabled = _state.value.voiceEnabled,
        )
    }

    companion object {
        fun haversine(lat1: Double, lng1: Double, lat2: Double, lng2: Double): Double {
            val r = 6_371_000.0
            val dLat = Math.toRadians(lat2 - lat1)
            val dLng = Math.toRadians(lng2 - lng1)
            val a = sin(dLat / 2) * sin(dLat / 2) +
                cos(Math.toRadians(lat1)) * cos(Math.toRadians(lat2)) * sin(dLng / 2) * sin(dLng / 2)
            return 2 * r * atan2(sqrt(a), sqrt(1 - a))
        }

        /** Seconds (TIME) or meters (DISTANCE) left in a step, clamped at 0. Null for LAP_PRESS. */
        fun stepRemaining(step: StepRuntime, distInStep: Double, movingInStep: Double): Double? =
            when (step.durationType) {
                StepDurationType.DISTANCE -> (step.distanceM - distInStep).coerceAtLeast(0.0)
                StepDurationType.TIME -> (step.durationSec - movingInStep).coerceAtLeast(0.0)
                StepDurationType.LAP_PRESS -> null
            }

        /** 3-2-1 cue worth speaking for a TIME step's remaining seconds, or null. */
        fun stepCountdownCue(remainingSec: Double, lastEmitted: Int): Int? {
            if (remainingSec <= 0.0) return null
            val cue = kotlin.math.ceil(remainingSec).toInt()
            return cue.takeIf { it in 1..3 && it != lastEmitted }
        }

        /** Fallback flat step list from a workout's targets when no structuredSteps exist. */
        fun buildSteps(workout: WorkoutEntity?): List<StepRuntime> {
            val w = workout ?: return emptyList()
            val steps = ArrayList<StepRuntime>()
            val distKm = w.targetDistanceKm
            val pace = w.targetPaceSecPerKm?.toDouble()
            if (distKm != null && distKm > 0) {
                if (distKm >= 8) steps += StepRuntime("Warm-up", "warmup", StepDurationType.DISTANCE, 0.0, 1500.0, pace?.let { it * 1.15 })
                steps += StepRuntime("Main set", "main", StepDurationType.DISTANCE, 0.0, (distKm * 1000 * if (distKm >= 8) 0.82 else 1.0), pace)
                if (distKm >= 8) steps += StepRuntime("Cool-down", "cooldown", StepDurationType.DISTANCE, 0.0, (distKm * 1000 * 0.05), pace?.let { it * 1.12 })
            } else if (w.targetDurationSec != null && w.targetDurationSec > 0) {
                val dur = w.targetDurationSec.toDouble()
                if (dur >= 1800) steps += StepRuntime("Warm-up", "warmup", StepDurationType.TIME, dur * 0.15, 0.0, pace?.let { it * 1.15 })
                steps += StepRuntime("Main set", "main", StepDurationType.TIME, dur * if (dur >= 1800) 0.75 else 1.0, 0.0, pace)
                if (dur >= 1800) steps += StepRuntime("Cool-down", "cooldown", StepDurationType.TIME, dur * 0.1, 0.0, pace?.let { it * 1.12 })
            }
            return steps
        }
    }
}
