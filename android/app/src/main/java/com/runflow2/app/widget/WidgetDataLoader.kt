package com.runflow2.app.widget

import android.content.Context
import com.runflow2.app.RunFlowApp
import com.runflow2.app.core.math.TrainingLoad
import com.runflow2.app.core.util.DistanceUnit
import com.runflow2.app.core.util.Format
import com.runflow2.app.data.db.ActivityEntity
import com.runflow2.app.data.db.DailyEntryEntity
import com.runflow2.app.data.db.GoalEntity
import com.runflow2.app.data.db.WorkoutEntity
import com.runflow2.app.data.planStartDay
import com.runflow2.app.data.raceDay
import com.runflow2.app.data.repo.AppSettings
import com.runflow2.app.data.scheduledDay
import com.runflow2.app.domain.analytics.AnalyticsBundle
import com.runflow2.app.domain.analytics.TrainingVdotSource
import com.runflow2.app.domain.model.PlanPhase
import com.runflow2.app.domain.model.RaceType
import com.runflow2.app.domain.model.TsbStatus
import com.runflow2.app.domain.model.WorkoutType
import com.runflow2.app.domain.readiness.ReadinessJson
import com.runflow2.app.domain.readiness.ReadinessState
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.temporal.ChronoUnit
import kotlin.math.roundToInt

enum class SportCategory { RUN, BIKE, SWIM, OTHER }

data class SportLoadProgress(
    val sport: TssSportFilter,
    val actualTss: Double,
    val plannedTss: Double,
    val completedSessions: Int,
    val plannedSessions: Int,
    val actualDistanceKm: Double,
    val plannedDistanceKm: Double,
    val isEstimatedPlan: Boolean,
) {
    val ratio: Float
        get() = if (plannedTss > 0.0) (actualTss / plannedTss).toFloat().coerceAtLeast(0f) else 0f

    val progressFraction: Float
        get() = ratio.coerceIn(0f, 1f)

    val percentInt: Int
        get() = (ratio * 100f).roundToInt()
}

data class DailyLoadPoint(
    val date: LocalDate,
    val dayInitial: String,
    val isToday: Boolean,
    val actualTss: Double,
    val plannedTss: Double,
)

data class WeeklyTssData(
    val weekStart: LocalDate,
    val weekEnd: LocalDate,
    val combined: SportLoadProgress,
    val run: SportLoadProgress,
    val bike: SportLoadProgress,
    val swim: SportLoadProgress,
    val dailyCombined: List<DailyLoadPoint>,
    val dailyRun: List<DailyLoadPoint>,
    val dailyBike: List<DailyLoadPoint>,
    val dailySwim: List<DailyLoadPoint>,
) {
    fun forFilter(filter: TssSportFilter): SportLoadProgress = when (filter) {
        TssSportFilter.ALL -> combined
        TssSportFilter.RUN -> run
        TssSportFilter.BIKE -> bike
        TssSportFilter.SWIM -> swim
    }

    fun dailyForFilter(filter: TssSportFilter): List<DailyLoadPoint> = when (filter) {
        TssSportFilter.ALL -> dailyCombined
        TssSportFilter.RUN -> dailyRun
        TssSportFilter.BIKE -> dailyBike
        TssSportFilter.SWIM -> dailySwim
    }
}

data class PlannedWorkoutItem(
    val id: String,
    val date: LocalDate,
    val dayShort: String,
    val dayNumber: String,
    val relativeDay: String,
    val isToday: Boolean,
    val isPast: Boolean,
    val isCompleted: Boolean,
    val isRest: Boolean,
    val sport: SportCategory,
    val workoutType: WorkoutType,
    val title: String,
    val metricsLine: String,
    val plannedTss: Double?,
    val description: String,
)

data class PlannedAgendaData(
    val goalName: String?,
    val raceTypeLabel: String?,
    val raceDate: LocalDate?,
    val daysToRace: Int?,
    val currentPhase: String?,
    val currentWeek: Int?,
    val totalWeeks: Int?,
    val todaySpotlight: PlannedWorkoutItem?,
    val nextAfterToday: PlannedWorkoutItem?,
    val items: List<PlannedWorkoutItem>,
    val weekCompletedCount: Int,
    val weekTotalCount: Int,
)

data class FormSeriesPoint(
    val date: LocalDate,
    val ctl: Double,
    val atl: Double,
    val tsb: Double,
)

data class FormModeSnapshot(
    val mode: FormWidgetMode,
    val hasData: Boolean,
    val ctl: Double,
    val atl: Double,
    val tsb: Double,
    val status: TsbStatus,
    val rampRate7d: Double,
    val atlRampRate7d: Double,
    val primaryBadge: String?,
    val series: List<FormSeriesPoint>,
)

data class ReadinessTrendPoint(
    val date: LocalDate,
    val score: Double?,
)

data class RecoveryFormSnapshot(
    val score: Double?,
    val state: ReadinessState,
    val stateLabel: String,
    val dateLabel: String,
    val rhrBpm: Int?,
    val hrvMs: Double?,
    val sleepMinutes: Int?,
    val trend14d: List<ReadinessTrendPoint>,
)

data class FormAnalyticsData(
    val overall: FormModeSnapshot,
    val run: FormModeSnapshot,
    val bike: FormModeSnapshot,
    val recovery: RecoveryFormSnapshot,
)

data class RaceCountdownData(
    val hasActiveRace: Boolean,
    val title: String,
    val subtitle: String,
    val raceDate: LocalDate?,
    val daysRemaining: Int?,
    val targetTimeText: String?,
    val phaseLabel: String?,
    val planProgress: Float,
    val weekProgressLabel: String?,
    val vdot: Double?,
    val marathonShape: Double?,
    val weekDistanceKm: Double,
    val weekWorkoutsDone: Int,
    val weekWorkoutsPlanned: Int,
)

data class WidgetSnapshot(
    val today: LocalDate,
    val unit: DistanceUnit,
    val loadMetric: String,
    val settings: AppSettings,
    val weeklyTss: WeeklyTssData,
    val agenda: PlannedAgendaData,
    val form: FormAnalyticsData,
    val countdown: RaceCountdownData,
)

internal fun List<PlannedWorkoutItem>.todayWorkout(): PlannedWorkoutItem? =
    firstOrNull { it.isToday && !it.isRest && !it.isCompleted }
        ?: firstOrNull { it.isToday && !it.isRest }
        ?: firstOrNull { it.isToday }

internal fun List<PlannedWorkoutItem>.nextSession(current: PlannedWorkoutItem?): PlannedWorkoutItem? =
    firstOrNull { it.id != current?.id && !it.isRest && !it.isCompleted }

private fun GoalEntity.upcomingRace(today: LocalDate): LocalDate? =
    raceDay().takeIf { raceType != RaceType.NONE.name && !it.isBefore(today) }

object WidgetDataLoader {

    suspend fun load(context: Context): WidgetSnapshot? {
        val app = context.applicationContext as? RunFlowApp ?: return null
        val container = withTimeoutOrNull(8_000L) {
            app.activeWorkspace.filterNotNull().first()
        } ?: return null

        val today = LocalDate.now()
        val settings = container.settings.settingsOnce()
        val allActivities = container.database.activityDao().all()
        val activities = allActivities.filterNot { it.isDemo }.ifEmpty { allActivities }
        val activeGoal = container.database.goalDao().observeActive().first()
        val workouts = activeGoal?.let { container.database.workoutDao().forGoal(it.id) } ?: emptyList()
        val dailyEntries = container.database.dailyEntryDao().range(
            today.minusDays(14).toString(),
            today.toString(),
        )
        val analytics = runCatching { container.repository.analytics(90) }.getOrNull()

        return buildSnapshot(
            activities = activities,
            activeGoal = activeGoal,
            workouts = workouts,
            dailyEntries = dailyEntries,
            analytics = analytics,
            settings = settings,
            today = today,
        )
    }

    fun buildSnapshot(
        activities: List<ActivityEntity>,
        activeGoal: GoalEntity?,
        workouts: List<WorkoutEntity>,
        dailyEntries: List<DailyEntryEntity>,
        analytics: AnalyticsBundle?,
        settings: AppSettings = AppSettings(),
        today: LocalDate = LocalDate.now(),
    ): WidgetSnapshot {
        val unit = if (settings.useImperial) DistanceUnit.IMPERIAL else DistanceUnit.METRIC
        val loadMetric = if (settings.primaryLoadMetric == "TRIMP") "TRIMP" else "TSS"

        val weeklyTss = computeWeeklyTss(activities, workouts, today, useTrimp = loadMetric == "TRIMP")
        val agenda = computeAgenda(activeGoal, workouts, today, unit)
        val form = computeForm(analytics, dailyEntries, today)
        val countdown = computeCountdown(activeGoal, workouts, activities, analytics, today, unit)

        return WidgetSnapshot(
            today = today,
            unit = unit,
            loadMetric = loadMetric,
            settings = settings,
            weeklyTss = weeklyTss,
            agenda = agenda,
            form = form,
            countdown = countdown,
        )
    }

    fun classifyActivitySport(activity: ActivityEntity): SportCategory {
        val t = activity.type.trim().uppercase()
        return when {
            t == "RUN" -> SportCategory.RUN
            Format.isRideType(t) -> SportCategory.BIKE
            t == "SWIM" || t == "SWIMMING" || Format.isSwimType(t) -> SportCategory.SWIM
            else -> SportCategory.OTHER
        }
    }

    fun classifyWorkoutSport(workout: WorkoutEntity): SportCategory {
        val sp = workout.sport.trim().uppercase()
        val wt = workout.workoutType.trim().uppercase()
        return when {
            sp == "BIKE" || sp == "CYCLING" || sp == "RIDE" || Format.isRideType(wt) -> SportCategory.BIKE
            sp == "SWIM" || sp == "SWIMMING" || Format.isSwimType(wt) -> SportCategory.SWIM
            wt in setOf("STRENGTH", "CROSS_TRAIN", "TRANSITION_PRACTICE", "BRICK") -> SportCategory.OTHER
            sp == "RUN" || sp == "RUNNING" || wt in setOf(
                "EASY", "LONG_RUN", "TEMPO", "INTERVALS", "FARTLEK",
                "REPETITIONS", "RECOVERY", "RACE", "DOUBLE_DAY",
            ) -> SportCategory.RUN
            else -> SportCategory.OTHER
        }
    }

    fun effectiveActivityLoad(activity: ActivityEntity, useTrimp: Boolean): Double {
        if (useTrimp) return activity.trimp.coerceAtLeast(0.0)
        return TrainingLoad.resolveEffectiveTss(
            type = activity.type,
            movingTimeSec = activity.movingTimeSec,
            bikeTss = activity.bikeTss ?: 0.0,
            trimp = activity.trimp,
            trainingType = activity.trainingType,
        ).coerceAtLeast(0.0)
    }

    /**
     * Returns explicit `plannedTss` when present; otherwise estimates a sensible
     * planned TSS from target duration / distance & workout type so plans without
     * pre-populated `plannedTss` still show meaningful weekly load progress.
     */
    fun resolvePlannedTss(workout: WorkoutEntity): Pair<Double, Boolean> {
        if (workout.workoutType.equals("REST", ignoreCase = true)) return 0.0 to false
        val explicit = workout.plannedTss
        if (explicit != null && explicit.isFinite() && explicit > 0.0) {
            return explicit to false
        }
        val sport = classifyWorkoutSport(workout)
        val hours = when {
            workout.targetDurationSec != null && workout.targetDurationSec > 0 ->
                workout.targetDurationSec / 3600.0
            workout.targetDistanceKm != null && workout.targetDistanceKm > 0.0 -> {
                val secPerKm = when {
                    workout.targetPaceSecPerKm != null && workout.targetPaceSecPerKm > 0 && sport == SportCategory.RUN ->
                        workout.targetPaceSecPerKm.toDouble()
                    sport == SportCategory.BIKE -> 130.0 // ~27.7 km/h default
                    sport == SportCategory.SWIM -> 1200.0 // ~2:00 /100m default
                    else -> 330.0 // ~5:30 /km default
                }
                (workout.targetDistanceKm * secPerKm) / 3600.0
            }
            else -> 0.0
        }
        if (hours <= 0.0) return 0.0 to false
        val tssPerHour = when (workout.workoutType.uppercase()) {
            "RECOVERY" -> 48.0
            "EASY", "CROSS_TRAIN" -> 56.0
            "LONG_RUN", "LONG_RIDE" -> 64.0
            "TEMPO" -> 82.0
            "INTERVALS", "REPETITIONS", "RIDE_INTERVALS" -> 92.0
            "FARTLEK", "BRICK" -> 78.0
            "RACE" -> 95.0
            "SWIM", "SWIM_DRILL", "OPEN_WATER_SWIM" -> 62.0
            "STRENGTH" -> 38.0
            else -> 60.0
        }
        return (hours * tssPerHour).roundToInt().toDouble() to true
    }

    private fun computeWeeklyTss(
        activities: List<ActivityEntity>,
        workouts: List<WorkoutEntity>,
        today: LocalDate,
        useTrimp: Boolean,
    ): WeeklyTssData {
        val weekStart = today.with(DayOfWeek.MONDAY)
        val weekEnd = weekStart.plusDays(6)

        val uniqueActs = activities.distinctBy { it.serverId ?: it.id }
            .filter {
                val d = Format.localDate(it.startDate)
                !d.isBefore(weekStart) && !d.isAfter(today)
            }

        val weekWorkouts = workouts.filter { w ->
            val d = w.scheduledDay()
            !d.isBefore(weekStart) && !d.isAfter(weekEnd) && !w.workoutType.equals("REST", ignoreCase = true)
        }

        fun aggregate(filter: TssSportFilter): SportLoadProgress {
            val matchCat = when (filter) {
                TssSportFilter.ALL -> null
                TssSportFilter.RUN -> SportCategory.RUN
                TssSportFilter.BIKE -> SportCategory.BIKE
                TssSportFilter.SWIM -> SportCategory.SWIM
            }
            val matchingActs = if (matchCat == null) uniqueActs else uniqueActs.filter { classifyActivitySport(it) == matchCat }
            val matchingPlan = if (matchCat == null) weekWorkouts else weekWorkouts.filter { classifyWorkoutSport(it) == matchCat }

            val actualLoad = matchingActs.sumOf { effectiveActivityLoad(it, useTrimp) }
            var plannedLoad = 0.0
            var anyEstimated = false
            // Plans have TSS targets only. TRIMP is a different scale.
            if (!useTrimp) {
                for (w in matchingPlan) {
                    val (tss, est) = resolvePlannedTss(w)
                    plannedLoad += tss
                    if (est && tss > 0.0) anyEstimated = true
                }
            }
            val completedSessions = if (matchingPlan.isNotEmpty()) {
                matchingPlan.count { it.isCompleted }
            } else {
                matchingActs.size
            }

            return SportLoadProgress(
                sport = filter,
                actualTss = actualLoad,
                plannedTss = plannedLoad,
                completedSessions = completedSessions,
                plannedSessions = matchingPlan.size,
                actualDistanceKm = matchingActs.sumOf { it.distanceKm },
                plannedDistanceKm = matchingPlan.sumOf { it.targetDistanceKm ?: 0.0 },
                isEstimatedPlan = anyEstimated,
            )
        }

        fun buildDaily(filter: TssSportFilter): List<DailyLoadPoint> {
            val matchCat = when (filter) {
                TssSportFilter.ALL -> null
                TssSportFilter.RUN -> SportCategory.RUN
                TssSportFilter.BIKE -> SportCategory.BIKE
                TssSportFilter.SWIM -> SportCategory.SWIM
            }
            val initials = listOf("M", "T", "W", "T", "F", "S", "S")
            return (0..6).map { offset ->
                val day = weekStart.plusDays(offset.toLong())
                val aTss = uniqueActs
                    .filter { Format.localDate(it.startDate) == day && (matchCat == null || classifyActivitySport(it) == matchCat) }
                    .sumOf { effectiveActivityLoad(it, useTrimp) }
                val pTss = if (useTrimp) 0.0 else weekWorkouts
                    .filter { it.scheduledDay() == day && (matchCat == null || classifyWorkoutSport(it) == matchCat) }
                    .sumOf { resolvePlannedTss(it).first }
                DailyLoadPoint(
                    date = day,
                    dayInitial = initials[offset],
                    isToday = day == today,
                    actualTss = aTss,
                    plannedTss = pTss,
                )
            }
        }

        return WeeklyTssData(
            weekStart = weekStart,
            weekEnd = weekEnd,
            combined = aggregate(TssSportFilter.ALL),
            run = aggregate(TssSportFilter.RUN),
            bike = aggregate(TssSportFilter.BIKE),
            swim = aggregate(TssSportFilter.SWIM),
            dailyCombined = buildDaily(TssSportFilter.ALL),
            dailyRun = buildDaily(TssSportFilter.RUN),
            dailyBike = buildDaily(TssSportFilter.BIKE),
            dailySwim = buildDaily(TssSportFilter.SWIM),
        )
    }

    private fun computeAgenda(
        activeGoal: GoalEntity?,
        workouts: List<WorkoutEntity>,
        today: LocalDate,
        unit: DistanceUnit,
    ): PlannedAgendaData {
        val sorted = workouts.sortedWith(compareBy<WorkoutEntity> { it.scheduledDay() }.thenBy { it.sortIndex })
        val windowEnd = today.plusDays(13)

        val upcoming = sorted
            .filter { w ->
                val d = w.scheduledDay()
                !d.isBefore(today) && !d.isAfter(windowEnd)
            }
            .map { w -> toPlannedItem(w, today, unit) }

        val spotlight = upcoming.todayWorkout()
        val nextAfter = upcoming.nextSession(spotlight)

        val weekStart = today.with(DayOfWeek.MONDAY)
        val weekEnd = weekStart.plusDays(6)
        val weekWorkouts = sorted.filter { w ->
            val d = w.scheduledDay()
            !d.isBefore(weekStart) && !d.isAfter(weekEnd) && !w.workoutType.equals("REST", ignoreCase = true)
        }

        val currentPhase = sorted.firstOrNull { !it.scheduledDay().isBefore(today) }?.phase?.let { raw ->
            runCatching { PlanPhase.valueOf(raw).label }.getOrNull()
        }

        val raceDate = activeGoal?.upcomingRace(today)
        val daysToRace = raceDate?.let { ChronoUnit.DAYS.between(today, it).toInt() }?.takeIf { it >= 0 }
        val planStart = activeGoal?.planStartDay()
        val totalWeeks = activeGoal?.planWeeks?.takeIf { it > 0 }
        val currentWeek = if (planStart != null && totalWeeks != null) {
            (ChronoUnit.WEEKS.between(planStart, today).toInt() + 1).coerceIn(1, totalWeeks)
        } else null

        val raceTypeLabel = activeGoal?.raceType?.let { raw ->
            runCatching { RaceType.valueOf(raw).label }.getOrNull()
        }

        return PlannedAgendaData(
            goalName = activeGoal?.name,
            raceTypeLabel = raceTypeLabel,
            raceDate = raceDate,
            daysToRace = daysToRace,
            currentPhase = currentPhase,
            currentWeek = currentWeek,
            totalWeeks = totalWeeks,
            todaySpotlight = spotlight,
            nextAfterToday = nextAfter,
            items = upcoming,
            weekCompletedCount = weekWorkouts.count { it.isCompleted },
            weekTotalCount = weekWorkouts.size,
        )
    }

    private fun toPlannedItem(w: WorkoutEntity, today: LocalDate, unit: DistanceUnit): PlannedWorkoutItem {
        val date = w.scheduledDay()
        val type = runCatching { WorkoutType.valueOf(w.workoutType) }.getOrDefault(WorkoutType.OTHER)
        val sport = classifyWorkoutSport(w)
        val isRest = type == WorkoutType.REST
        val title = w.customName?.takeIf { it.isNotBlank() } ?: type.label
        val (tss, _) = resolvePlannedTss(w)

        val metrics = buildList {
            if (!isRest) {
                w.targetDistanceKm?.takeIf { it > 0.0 }?.let { km ->
                    if (sport == SportCategory.SWIM && km < 10.0) {
                        add("${(km * 1000.0).roundToInt()} m")
                    } else {
                        add(Format.distance(km, unit, 1))
                    }
                }
                w.targetDurationSec?.takeIf { it > 0 }?.let { sec ->
                    val mins = (sec / 60.0).roundToInt()
                    val h = mins / 60
                    val m = mins % 60
                    add(if (h > 0) "${h}h${m}m" else "${m}m")
                }
                w.targetPowerWatts?.takeIf { it > 0 }?.let { add("${it}W") }
                if (w.targetPowerWatts == null) {
                    Format.paceLabelFor(w.workoutType, w.targetPaceSecPerKm?.toDouble(), unit)
                        ?.replace(" /", "/")
                        ?.let { add(it) }
                }
                if (tss > 0.0) add("${tss.roundToInt()} TSS")
            } else {
                add("Recovery & mobility")
            }
        }.joinToString(" · ")

        return PlannedWorkoutItem(
            id = w.id,
            date = date,
            dayShort = Format.dayShort(date.dayOfWeek),
            dayNumber = date.dayOfMonth.toString(),
            relativeDay = Format.relativeDay(date, today),
            isToday = date == today,
            isPast = date.isBefore(today),
            isCompleted = w.isCompleted,
            isRest = isRest,
            sport = sport,
            workoutType = type,
            title = title,
            metricsLine = metrics.ifBlank { type.label },
            plannedTss = tss.takeIf { it > 0.0 },
            description = w.description,
        )
    }

    private fun computeForm(
        analytics: AnalyticsBundle?,
        dailyEntries: List<DailyEntryEntity>,
        today: LocalDate,
    ): FormAnalyticsData {
        val overallDaily = analytics?.daily ?: emptyList()
        val overallPast7 = if (overallDaily.size >= 8) overallDaily[overallDaily.size - 8] else overallDaily.firstOrNull()
        val overallSeries = overallDaily.takeLast(28).map {
            FormSeriesPoint(it.date, it.ctl, it.atl, it.tsb)
        }
        val overall = FormModeSnapshot(
            mode = FormWidgetMode.OVERALL,
            hasData = overallSeries.any { it.ctl > 0.0 || it.atl > 0.0 },
            ctl = analytics?.ctl ?: 0.0,
            atl = analytics?.atl ?: 0.0,
            tsb = analytics?.tsb ?: 0.0,
            status = analytics?.tsbStatus ?: TsbStatus.NEUTRAL,
            rampRate7d = analytics?.ctlRampRate7d ?: 0.0,
            atlRampRate7d = (overallDaily.lastOrNull()?.atl ?: 0.0) - (overallPast7?.atl ?: 0.0),
            primaryBadge = analytics?.acwr?.takeIf { it > 0.0 }?.let { "ACWR ${String.format(java.util.Locale.ENGLISH, "%.2f", it)}" },
            series = overallSeries,
        )

        val runSeriesFull = analytics?.runFitnessSeries ?: emptyList()
        val runLatest = runSeriesFull.lastOrNull()
        val runPast7 = if (runSeriesFull.size >= 8) runSeriesFull[runSeriesFull.size - 8] else runSeriesFull.firstOrNull()
        val runTsb = runLatest?.tsb ?: 0.0
        val run = FormModeSnapshot(
            mode = FormWidgetMode.RUN,
            hasData = runSeriesFull.any { it.ctl > 0.0 || it.atl > 0.0 },
            ctl = runLatest?.ctl ?: 0.0,
            atl = runLatest?.atl ?: 0.0,
            tsb = runTsb,
            status = TsbStatus.from(runTsb),
            rampRate7d = (runLatest?.ctl ?: 0.0) - (runPast7?.ctl ?: 0.0),
            atlRampRate7d = (runLatest?.atl ?: 0.0) - (runPast7?.atl ?: 0.0),
            primaryBadge = analytics?.trainingVdot?.takeUnless { it.source == TrainingVdotSource.DEFAULT }?.value?.let { "VDOT ${Format.oneDecimal(it)}" },
            series = runSeriesFull.takeLast(28).map { FormSeriesPoint(it.date, it.ctl, it.atl, it.tsb) },
        )

        val bikeSummary = analytics?.cycling
        val bikeSeriesFull = bikeSummary?.bikeFitnessSeries ?: emptyList()
        val bikeLatest = bikeSeriesFull.lastOrNull()
        val bikePast7 = if (bikeSeriesFull.size >= 8) bikeSeriesFull[bikeSeriesFull.size - 8] else bikeSeriesFull.firstOrNull()
        val bikeTsb = bikeSummary?.tsbBike ?: 0.0
        val ftp = bikeSummary?.let { it.ftpWatts.takeIf { f -> f > 0 } ?: it.eFtpWatts }
        val bike = FormModeSnapshot(
            mode = FormWidgetMode.BIKE,
            hasData = bikeSeriesFull.any { it.ctl > 0.0 || it.atl > 0.0 },
            ctl = bikeSummary?.ctlBike ?: 0.0,
            atl = bikeSummary?.atlBike ?: 0.0,
            tsb = bikeTsb,
            status = TsbStatus.from(bikeTsb),
            rampRate7d = (bikeLatest?.ctl ?: 0.0) - (bikePast7?.ctl ?: 0.0),
            atlRampRate7d = (bikeLatest?.atl ?: 0.0) - (bikePast7?.atl ?: 0.0),
            primaryBadge = ftp?.let { w ->
                bikeSummary.wPerKg?.let { wkg -> "${w}W · ${Format.oneDecimal(wkg)} W/kg" } ?: "${w}W FTP"
            },
            series = bikeSeriesFull.takeLast(28).map { FormSeriesPoint(it.date, it.ctl, it.atl, it.tsb) },
        )

        val byDate = dailyEntries.associateBy { it.date }
        val todayRow = byDate[today.toString()]
        val latestEntry = todayRow?.takeIf { it.score != null }
            ?: dailyEntries.lastOrNull { it.score != null }
            ?: todayRow
        val state = ReadinessJson.readinessStateFromWire(latestEntry?.state)
        val stateLabel = when (state) {
            ReadinessState.EXCELLENT -> "Optimal"
            ReadinessState.GOOD -> "Good"
            ReadinessState.MODERATE -> "Moderate"
            ReadinessState.REDUCED -> "Reduced"
            ReadinessState.REST -> "Rest"
            ReadinessState.UNAVAILABLE -> "No check-in"
        }
        val dateLabel = when {
            latestEntry == null || latestEntry.date == today.toString() -> "Today"
            latestEntry.date == today.minusDays(1).toString() -> "Yesterday"
            else -> runCatching { Format.date(LocalDate.parse(latestEntry.date)) }.getOrDefault("Recent")
        }
        val trend14d = (13 downTo 0).map { offset ->
            val d = today.minusDays(offset.toLong())
            ReadinessTrendPoint(d, byDate[d.toString()]?.score)
        }
        val recovery = RecoveryFormSnapshot(
            score = latestEntry?.score,
            state = state,
            stateLabel = stateLabel,
            dateLabel = dateLabel,
            rhrBpm = latestEntry?.restingHr,
            hrvMs = latestEntry?.hrvMs,
            sleepMinutes = latestEntry?.sleepMinutes,
            trend14d = trend14d,
        )

        return FormAnalyticsData(
            overall = overall,
            run = run,
            bike = bike,
            recovery = recovery,
        )
    }

    private fun computeCountdown(
        activeGoal: GoalEntity?,
        workouts: List<WorkoutEntity>,
        activities: List<ActivityEntity>,
        analytics: AnalyticsBundle?,
        today: LocalDate,
        unit: DistanceUnit,
    ): RaceCountdownData {
        val weekStart = today.with(DayOfWeek.MONDAY)
        val weekEnd = weekStart.plusDays(6)
        val weekActs = activities.distinctBy { it.serverId ?: it.id }.filter {
            val d = Format.localDate(it.startDate)
            !d.isBefore(weekStart) && !d.isAfter(today)
        }
        val weekDistanceKm = weekActs.sumOf { it.distanceKm }
        val weekPlannedWorkouts = workouts.filter {
            val d = it.scheduledDay()
            !d.isBefore(weekStart) && !d.isAfter(weekEnd) && !it.workoutType.equals("REST", ignoreCase = true)
        }
        val weekDone = if (weekPlannedWorkouts.isNotEmpty()) weekPlannedWorkouts.count { it.isCompleted } else weekActs.size

        val raceDate = activeGoal?.upcomingRace(today)
        if (activeGoal == null || raceDate == null) {
            return RaceCountdownData(
                hasActiveRace = false,
                title = activeGoal?.name ?: "This Week",
                subtitle = "${Format.distance(weekDistanceKm, unit)} logged",
                raceDate = null,
                daysRemaining = null,
                targetTimeText = null,
                phaseLabel = null,
                planProgress = if (weekPlannedWorkouts.isNotEmpty()) {
                    (weekDone.toFloat() / weekPlannedWorkouts.size.toFloat()).coerceIn(0f, 1f)
                } else 0f,
                weekProgressLabel = if (weekPlannedWorkouts.isEmpty()) "$weekDone logged"
                    else "$weekDone / ${weekPlannedWorkouts.size} sessions",
                vdot = analytics?.trainingVdot?.takeUnless { it.source == TrainingVdotSource.DEFAULT }?.value,
                marathonShape = analytics?.marathonShape,
                weekDistanceKm = weekDistanceKm,
                weekWorkoutsDone = weekDone,
                weekWorkoutsPlanned = weekPlannedWorkouts.size,
            )
        }

        val daysRemaining = ChronoUnit.DAYS.between(today, raceDate).toInt().coerceAtLeast(0)
        val planStart = activeGoal.planStartDay() ?: raceDate.minusWeeks(activeGoal.planWeeks.coerceAtLeast(1).toLong())
        val totalDays = ChronoUnit.DAYS.between(planStart, raceDate).coerceAtLeast(1L)
        val elapsedDays = ChronoUnit.DAYS.between(planStart, today).coerceIn(0L, totalDays)
        val progress = (elapsedDays.toFloat() / totalDays.toFloat()).coerceIn(0f, 1f)

        val totalWeeks = activeGoal.planWeeks.coerceAtLeast(1)
        val currentWeek = (ChronoUnit.WEEKS.between(planStart, today).toInt() + 1).coerceIn(1, totalWeeks)
        val currentPhase = workouts
            .sortedBy { it.scheduledDay() }
            .firstOrNull { !it.scheduledDay().isBefore(today) }
            ?.phase
            ?.let { raw -> runCatching { PlanPhase.valueOf(raw).label }.getOrNull() }

        val targetTimeText = activeGoal.targetTimeSec?.takeIf { it > 0 }?.let { Format.duration(it) }

        return RaceCountdownData(
            hasActiveRace = true,
            title = activeGoal.name,
            subtitle = Format.dateWithYear(raceDate),
            raceDate = raceDate,
            daysRemaining = daysRemaining,
            targetTimeText = targetTimeText,
            phaseLabel = currentPhase,
            planProgress = progress,
            weekProgressLabel = "Wk $currentWeek/$totalWeeks",
            vdot = analytics?.trainingVdot?.takeUnless { it.source == TrainingVdotSource.DEFAULT }?.value,
            marathonShape = analytics?.marathonShape,
            weekDistanceKm = weekDistanceKm,
            weekWorkoutsDone = weekDone,
            weekWorkoutsPlanned = weekPlannedWorkouts.size,
        )
    }
}
