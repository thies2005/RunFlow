package com.runflow2.app.recording

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Build
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import kotlinx.coroutines.withContext
import com.runflow2.app.MainActivity
import com.runflow2.app.R
import com.runflow2.app.AppContainer
import com.runflow2.app.RunFlowApp
import com.runflow2.app.data.workspace.WorkspaceHandoff
import com.runflow2.app.core.util.Format
import com.runflow2.app.data.db.ActivityEntity
import com.runflow2.app.data.sync.toJsonOrNull
import com.runflow2.app.domain.model.PaceZoneStatus
import com.runflow2.app.domain.plan.StructuredStepsParser
import com.runflow2.app.domain.plan.paceLetterTable
import com.runflow2.app.domain.plan.vdotFromThresholdPaceSecPerKm
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.time.LocalDateTime
import java.time.LocalTime
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Foreground service that drives [RecordingController] while a workout is in progress:
 * fused GPS samples, 1 Hz ticker, TTS voice coach, and the ongoing notification.
 */
class RecordingService : Service(), TextToSpeech.OnInitListener {

    private var workspaceLease: WorkspaceHandoff.Lease<AppContainer>? = null
    private val container get() = checkNotNull(workspaceLease).workspace
    private val controller get() = container.recording

    private lateinit var locationManager: LocationManager
    private var sensorManager: SensorManager? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private enum class VoicePriority { LOW, HIGH }

    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private val activeUtterances = ConcurrentHashMap<String, Pair<VoicePriority, Long>>()
    @Volatile private var lastHighPriorityAtMs = 0L
    private val stopping = AtomicBoolean(false)

    private val stepListener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent?) {
            if (event?.sensor?.type == Sensor.TYPE_STEP_DETECTOR) {
                controller.onStepDetected()
            }
        }
        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit
    }

    /**
     * All [RecordingController] mutations must stay on the main thread: the GPS
     * callback arrives on the main looper and the ticker below also runs on Main,
     * so their read-modify-write state updates can never race each other.
     */
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    private val locationListener = LocationListener { last: Location ->
        controller.onLocation(
            lat = last.latitude,
            lng = last.longitude,
            ele = last.altitude,
            speed = if (last.hasSpeed()) last.speed.toDouble() else 0.0,
            accuracy = last.accuracy,
        )
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        locationManager = getSystemService(LocationManager::class.java)
        sensorManager = getSystemService(SensorManager::class.java)
        tts = TextToSpeech(this, this)
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val activation = intent?.getStringExtra(EXTRA_ACTIVATION)
        if (workspaceLease == null && intent?.action == ACTION_START) {
            workspaceLease = activation?.let { (application as RunFlowApp).claimRecording(it) }
            if (workspaceLease == null) startAsForeground(intent.getStringExtra(EXTRA_SPORT_TYPE))
        } else if (intent?.action == ACTION_START) {
            return START_NOT_STICKY
        }
        if (workspaceLease == null) {
            stopSelf(startId)
            return START_NOT_STICKY
        }
        if (activation != container.activationId) return START_NOT_STICKY
        when (intent?.action) {
            ACTION_START -> {
                stopping.set(false)
                val workoutId = intent.getStringExtra(EXTRA_WORKOUT_ID)
                val autoPause = intent.getBooleanExtra(EXTRA_AUTO_PAUSE, true)
                val voice = intent.getBooleanExtra(EXTRA_VOICE, true)
                val sportType = intent.getStringExtra(EXTRA_SPORT_TYPE) ?: controller.selectedSportType
                // Call startAsForeground() immediately on the main thread before
                // any Room/DataStore I/O to prevent ForegroundServiceDidNotStartInTimeException.
                startAsForeground(sportType)
                acquireWakeLock()
                controller.configure(autoPause, voice)
                scope.launch {
                    val (workout, smoothingMode, steps) = withContext(Dispatchers.IO) {
                        val w = workoutId?.let { container.repository.workout(it) }
                        val mode = container.settings.settingsOnce().gpsSmoothingMode
                        val parsedSteps = structuredStepsForSuspend(w)
                        Triple(w, mode, parsedSteps)
                    }
                    controller.gpsSmoothingMode = smoothingMode
                    if (stopping.get()) return@launch
                    collectVoice()
                    controller.start(workout, resolvedSteps = steps)
                    if (controller.state.value.sportType != "WORKOUT") startGps()
                    startStepSensor()
                    startTicker()
                }
            }
            ACTION_PAUSE -> controller.pause()
            ACTION_RESUME -> controller.resume()
            ACTION_LAP -> controller.onLapPressed()
            ACTION_SKIP_STEP -> controller.skipStep()
            ACTION_STOP -> {
                if (stopping.compareAndSet(false, true)) {
                    scope.launch { saveAndStop() }
                }
            }
            ACTION_DISCARD -> {
                if (stopping.compareAndSet(false, true)) {
                    scope.launch {
                        stopGps()
                        controller.reset()
                        stopSelf()
                    }
                }
            }
            else -> if (controller.state.value.status == RecStatus.IDLE) stopSelf()
        }
        return START_NOT_STICKY
    }

    /**
     * Parses the workout's structuredSteps on Dispatchers.IO without blocking
     * the main thread.
     */
    private suspend fun structuredStepsForSuspend(workout: com.runflow2.app.data.db.WorkoutEntity?): List<StepRuntime>? {
        val raw = workout?.structuredStepsJson ?: return null
        val vdot = container.repository.goal(workout.goalId)?.vdotAtCreation
            ?: container.repository.profileOnce()
                .let { vdotFromThresholdPaceSecPerKm(it.thresholdPaceSecPerKm.toDouble()) }
            ?: 50.0
        return StructuredStepsParser.parse(raw, paceLetterTable(vdot)).takeIf { it.isNotEmpty() }
    }

    private fun startAsForeground(sportType: String? = null) {
        val notification = buildNotification("Preparing…", "")
        val hasLocationPermission =
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) ==
                PackageManager.PERMISSION_GRANTED ||
                ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) ==
                PackageManager.PERMISSION_GRANTED
        val useLocationType = sportType != "WORKOUT" && hasLocationPermission
        when {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE -> {
                val fgsType = if (useLocationType) {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
                } else {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
                }
                startForeground(NOTIFICATION_ID, notification, fgsType)
            }
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && useLocationType -> {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
            }
            else -> {
                startForeground(NOTIFICATION_ID, notification)
            }
        }
    }

    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        val pm = getSystemService(PowerManager::class.java) ?: return
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "RunFlow::RecordingWakeLock").apply {
            setReferenceCounted(false)
            acquire(6 * 60 * 60 * 1000L) // 6-hour safety ceiling
        }
    }

    private fun releaseWakeLock() {
        runCatching {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        }
        wakeLock = null
    }

    private fun startStepSensor() {
        val sm = sensorManager ?: return
        val stepSensor = sm.getDefaultSensor(Sensor.TYPE_STEP_DETECTOR) ?: return
        runCatching {
            sm.registerListener(stepListener, stepSensor, SensorManager.SENSOR_DELAY_UI)
        }
    }

    private fun stopStepSensor() {
        runCatching { sensorManager?.unregisterListener(stepListener) }
    }

    private fun startGps() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
            != PackageManager.PERMISSION_GRANTED
        ) return
        // Single primary high-accuracy provider so coarse NETWORK_PROVIDER jumps
        // never fight 1 Hz GPS fixes in LocationFilter.
        val primaryProvider = when {
            locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER) -> LocationManager.GPS_PROVIDER
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                locationManager.isProviderEnabled(LocationManager.FUSED_PROVIDER) -> LocationManager.FUSED_PROVIDER
            locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER) -> LocationManager.NETWORK_PROVIDER
            else -> null
        } ?: return
        try {
            locationManager.requestLocationUpdates(
                primaryProvider, 1000L, 1f, locationListener, Looper.getMainLooper(),
            )
        } catch (_: SecurityException) {
        }
    }

    private var tickerJob: kotlinx.coroutines.Job? = null
    private var voiceJob: kotlinx.coroutines.Job? = null
    private var notifJob: kotlinx.coroutines.Job? = null
    private var stateJob: kotlinx.coroutines.Job? = null

    private fun startTicker() {
        tickerJob?.cancel()
        tickerJob = scope.launch {
            while (isActive) {
                controller.tick()
                delay(1000)
            }
        }
        notifJob?.cancel()
        notifJob = scope.launch {
            var lastText = ""
            while (isActive) {
                val s = controller.state.value
                if (s.status != RecStatus.IDLE) {
                    val text = "${Format.distance(s.distanceM / 1000.0)} · ${Format.duration(s.elapsedMovingSec.toLong())}"
                    if (text != lastText) {
                        lastText = text
                        updateNotification(text, statusLabel(s.status))
                    }
                }
                delay(2000)
            }
        }
        stateJob?.cancel()
        stateJob = scope.launch {
            controller.state.collectLatest { s ->
                if (s.status == RecStatus.IDLE || s.status == RecStatus.FINISHED) {
                    stopGps()
                    stopSelf()
                }
            }
        }
    }

    private fun collectVoice() {
        voiceJob?.cancel()
        voiceJob = scope.launch {
            controller.voice.collect { event ->
                val s = controller.state.value
                if (!s.voiceEnabled) return@collect
                val text = when (event) {
                    is VoiceEvent.Countdown -> "${event.n}"
                    is VoiceEvent.Started -> "Go!"
                    is VoiceEvent.KmDone -> {
                        val pace = paceSpeech(event.paceSecPerKm)
                        if (pace.isNotEmpty()) "Kilometer ${event.km}, $pace per kilometer." else "Kilometer ${event.km}."
                    }
                    is VoiceEvent.LapDone -> {
                        val pace = paceSpeech(event.paceSecPerKm)
                        if (pace.isNotEmpty()) "Lap ${event.lapNumber}, $pace per kilometer." else "Lap ${event.lapNumber}."
                    }
                    is VoiceEvent.StepStart -> when (event.label) {
                        "Main set" -> "Start main set. Settle into your target pace."
                        "Warm-up" -> "Start warm-up. Keep it easy."
                        "Cool-down" -> "Start cool-down. Bring it down easy."
                        else -> "Begin ${event.label.lowercase(Locale.ENGLISH)}."
                    }
                    is VoiceEvent.StepDone -> "${event.label} complete."
                    is VoiceEvent.PaceWarning -> when (event.status) {
                        PaceZoneStatus.TOO_FAST -> "You are ahead of target pace. Ease off slightly."
                        PaceZoneStatus.TOO_SLOW -> "You are behind target pace. Pick it up."
                        else -> ""
                    }
                    is VoiceEvent.AutoPaused -> "Auto paused."
                    is VoiceEvent.AutoResumed -> "Auto resumed."
                }
                val priority = when (event) {
                    is VoiceEvent.Countdown,
                    is VoiceEvent.Started,
                    is VoiceEvent.StepStart,
                    is VoiceEvent.StepDone,
                    -> VoicePriority.HIGH
                    is VoiceEvent.KmDone,
                    is VoiceEvent.LapDone,
                    is VoiceEvent.PaceWarning,
                    is VoiceEvent.AutoPaused,
                    is VoiceEvent.AutoResumed,
                    -> VoicePriority.LOW
                }
                speak(text, priority, dropIfBusy = event is VoiceEvent.PaceWarning)
            }
        }
    }

    private fun paceSpeech(secPerKm: Int): String {
        if (secPerKm <= 0) return ""
        val m = secPerKm / 60
        val s = secPerKm % 60
        return "$m minutes ${s}s".replace(" 0s", "")
    }

    private fun statusLabel(status: RecStatus): String = when (status) {
        RecStatus.RUNNING -> "Recording run"
        RecStatus.PAUSED -> "Paused"
        RecStatus.COUNTDOWN -> "Starting…"
        else -> "RunFlow"
    }

    private fun stopGps() {
        runCatching { locationManager.removeUpdates(locationListener) }
        stopStepSensor()
        releaseWakeLock()
    }

    private suspend fun saveAndStop() {
        stopGps()
        try {
            val s = controller.state.value
            if (s.isSaveable()) {
                val profile = container.repository.profileOnce()
                val entity = buildActivity(
                    s, profile.thresholdPaceSecPerKm, profile.weightKg,
                    profile.hrMax, profile.hrRest,
                )
                container.repository.saveActivity(entity)
                s.workoutId?.let { container.repository.completeWorkout(it, entity.id) }
                controller.lastSavedActivityId = entity.id
                controller.clearSaveFeedback()
                // Opt-in Health Connect workout export (e.g. so Strava picks up recorded runs).
                runCatching { container.healthConnect.exportIfEnabled(entity) }
                // Upload opportunistically; if offline the outbox keeps it queued.
                com.runflow2.app.data.sync.SyncWorker.syncNow(this, container.activationId)
            } else {
                com.runflow2.app.core.util.AppLog.w(
                    "Recording",
                    "Workout not saved: no recorded time or distance (sport=${s.sportType}, elapsed=${s.elapsedMovingSec}, dist=${s.distanceM})",
                )
                controller.reportSaveFeedback("Workout wasn't saved because no time or distance was recorded.")
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            com.runflow2.app.core.util.AppLog.e("Recording", "Failed to save recorded workout", e)
            controller.reportSaveFeedback("Workout couldn't be saved: ${e.message ?: "unexpected error"}")
        } finally {
            controller.reset()
            stopSelf()
        }
    }

    private fun buildActivity(
        s: RecordingState,
        thresholdPace: Int,
        weightKg: Double,
        hrMax: Int,
        hrRest: Int,
    ): ActivityEntity {
        val sportType = s.sportType.ifBlank { "RUN" }
        val sportNoun = when (sportType) {
            "RIDE" -> "Ride"
            "SWIM" -> "Swim"
            "WALK" -> "Walk"
            "WORKOUT" -> "Strength session"
            else -> "Run"
        }
        val now = LocalDateTime.now()
        val name = s.workoutName ?: when (now.toLocalTime()) {
            in LocalTime.of(5, 0)..LocalTime.of(11, 0) -> "Morning $sportNoun"
            in LocalTime.of(11, 0)..LocalTime.of(14, 0) -> "Midday $sportNoun"
            in LocalTime.of(14, 0)..LocalTime.of(18, 0) -> "Afternoon $sportNoun"
            else -> "Evening $sportNoun"
        }
        val km = s.distanceM / 1000.0
        val moving = s.elapsedMovingSec.toInt().coerceAtLeast(1)
        val isRun = sportType == "RUN"
        val trimp = com.runflow2.app.data.repo.RunFlowRepository.computeTrimp(
            movingTimeSec = moving,
            avgHr = s.currentHr?.toDouble(),
            zoneSeconds = List(7) { 0 },
            distanceKm = km,
            thresholdPaceSecPerKm = thresholdPace,
            hrMax = hrMax,
            hrRest = hrRest,
            isRun = isRun,
        )
        val route = downsampleRoutePoints(s.points, MAX_ROUTE_POINTS).joinToString(",", "[", "]") {
            "[${"%.5f".format(Locale.ENGLISH, it.lat)},${"%.5f".format(Locale.ENGLISH, it.lng)}]"
        }
        val laps = s.laps.joinToString(",", "[", "]") {
            """{"km":${it.km},"durSec":${it.durSec},"paceSecPerKm":${it.paceSecPerKm}}"""
        }
        val streamsJson = StreamCapture.build(s.points)?.toJsonOrNull()
        val cadence = s.averageCadence ?: s.cadence?.toDouble()
        // MET estimate matching the web engine (Compendium METs × kg × hours)
        val calories = com.runflow2.app.core.math.CalorieMath.estimate(moving, s.distanceM, weightKg, sportType)
        return ActivityEntity(
            id = UUID.randomUUID().toString(),
            name = name,
            type = sportType,
            startDate = s.startedAtMillis ?: System.currentTimeMillis(),
            distanceMeters = s.distanceM,
            movingTimeSec = moving,
            averageHr = s.currentHr?.toDouble(),
            maxHr = null,
            averageCadence = cadence,
            totalElevation = s.elevationGainM,
            calories = calories,
            trimp = trimp,
            trainingType = null,
            estimatedVdot = if (isRun) com.runflow2.app.data.repo.RunFlowRepository.estimateVdot(km, moving) else null,
            routeJson = if (s.points.size > 1) route else null,
            lapsJson = if (s.laps.isNotEmpty()) laps else null,
            streamsJson = streamsJson,
            recordedLocally = true,
        )
    }

    // ---------- TTS ----------
    override fun onInit(status: Int) {
        ttsReady = false
        if (status == TextToSpeech.SUCCESS) {
            val engine = tts ?: return
            engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) = Unit
                override fun onDone(utteranceId: String?) {
                    utteranceId?.let { activeUtterances.remove(it) }
                }
                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) {
                    utteranceId?.let { activeUtterances.remove(it) }
                }
                override fun onError(utteranceId: String?, errorCode: Int) {
                    utteranceId?.let { activeUtterances.remove(it) }
                }
                override fun onStop(utteranceId: String?, interrupted: Boolean) {
                    utteranceId?.let { activeUtterances.remove(it) }
                }
            })
            val voice = engine.voices?.firstOrNull {
                !it.isNetworkConnectionRequired && it.locale.language == Locale.ENGLISH.language
            }
            ttsReady = if (voice != null) {
                engine.setVoice(voice) == TextToSpeech.SUCCESS
            } else {
                val langResult = engine.setLanguage(Locale.ENGLISH)
                langResult != TextToSpeech.LANG_MISSING_DATA && langResult != TextToSpeech.LANG_NOT_SUPPORTED
            }
        }
    }

    private fun speak(text: String, priority: VoicePriority, dropIfBusy: Boolean = false) {
        if (!ttsReady || text.isBlank()) return
        val now = SystemClock.elapsedRealtime()
        activeUtterances.entries.removeIf { now - it.value.second > 15_000L }
        if (priority == VoicePriority.LOW && dropIfBusy) {
            if (activeUtterances.isNotEmpty() || (now - lastHighPriorityAtMs) < 5_000L) return
        }
        val queueMode = if (priority == VoicePriority.HIGH) {
            lastHighPriorityAtMs = now
            if (activeUtterances.isNotEmpty() && activeUtterances.values.none { it.first == VoicePriority.HIGH }) {
                activeUtterances.clear()
                TextToSpeech.QUEUE_FLUSH
            } else {
                TextToSpeech.QUEUE_ADD
            }
        } else {
            TextToSpeech.QUEUE_ADD
        }
        val id = "runflow_${System.nanoTime()}"
        activeUtterances[id] = priority to now
        if (tts?.speak(text, queueMode, null, id) != TextToSpeech.SUCCESS) {
            activeUtterances.remove(id)
        }
    }

    // ---------- notification ----------
    private fun buildNotification(line1: String, line2: String): Notification {
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_run)
            .setContentTitle(line2.ifBlank { "RunFlow" })
            .setContentText(line1)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(open)
            .setCategory(NotificationCompat.CATEGORY_WORKOUT)
            .build()
    }

    private fun updateNotification(text: String, label: String) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIFICATION_ID, buildNotification(text, label))
    }

    private fun createChannel() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.createNotificationChannel(
            NotificationChannel(
                CHANNEL_ID,
                "Workout recording",
                NotificationManager.IMPORTANCE_LOW,
            ).apply { description = "Ongoing workout recording" },
        )
    }

    override fun onDestroy() {
        tickerJob?.cancel()
        voiceJob?.cancel()
        notifJob?.cancel()
        stateJob?.cancel()
        scope.cancel()
        stopGps()
        activeUtterances.clear()
        tts?.shutdown()
        workspaceLease?.let { (application as RunFlowApp).releaseRecording(it) }
        super.onDestroy()
    }

    companion object {
        const val CHANNEL_ID = "recording"
        const val NOTIFICATION_ID = 421
        const val ACTION_START = "com.runflow2.app.START"
        const val ACTION_PAUSE = "com.runflow2.app.PAUSE"
        const val ACTION_RESUME = "com.runflow2.app.RESUME"
        const val ACTION_STOP = "com.runflow2.app.STOP"
        const val ACTION_DISCARD = "com.runflow2.app.DISCARD"
        const val ACTION_LAP = "com.runflow2.app.action.LAP"
        const val ACTION_SKIP_STEP = "com.runflow2.app.action.SKIP_STEP"
        const val EXTRA_WORKOUT_ID = "workout_id"
        const val EXTRA_AUTO_PAUSE = "auto_pause"
        const val EXTRA_VOICE = "voice"
        const val EXTRA_SPORT_TYPE = "sport_type"
        private const val EXTRA_ACTIVATION = "workspace_activation"
        internal const val MAX_ROUTE_POINTS = 4000

        /** Uniformly downsamples GPS points while always preserving first and last points. */
        internal fun downsampleRoutePoints(points: List<GeoPt>, maxPoints: Int = MAX_ROUTE_POINTS): List<GeoPt> {
            if (points.size <= maxPoints || maxPoints < 2) return points
            val out = ArrayList<GeoPt>(maxPoints)
            val lastIndex = points.lastIndex
            val step = lastIndex.toDouble() / (maxPoints - 1)
            for (i in 0 until maxPoints - 1) {
                out.add(points[(i * step).toInt()])
            }
            out.add(points[lastIndex])
            return out
        }

        fun start(
            context: Context,
            activationId: String,
            workoutId: String?,
            autoPause: Boolean,
            voice: Boolean,
            sportType: String = "RUN",
        ) {
            val intent = Intent(context, RecordingService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_ACTIVATION, activationId)
                putExtra(EXTRA_WORKOUT_ID, workoutId)
                putExtra(EXTRA_AUTO_PAUSE, autoPause)
                putExtra(EXTRA_VOICE, voice)
                putExtra(EXTRA_SPORT_TYPE, sportType)
            }
            ContextCompat.startForegroundService(context, intent)
        }

        fun send(context: Context, activationId: String, action: String) {
            context.startService(Intent(context, RecordingService::class.java).apply {
                this.action = action
                putExtra(EXTRA_ACTIVATION, activationId)
            })
        }

        fun lap(context: Context, activationId: String) = send(context, activationId, ACTION_LAP)

        fun skipStep(context: Context, activationId: String) = send(context, activationId, ACTION_SKIP_STEP)
    }
}
