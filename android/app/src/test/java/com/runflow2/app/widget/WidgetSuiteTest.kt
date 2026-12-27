package com.runflow2.app.widget

import android.appwidget.AppWidgetManager
import android.content.Context
import android.os.Bundle
import android.os.Parcel
import android.widget.FrameLayout
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import com.runflow2.app.R
import com.runflow2.app.core.util.Format
import com.runflow2.app.data.db.ActivityEntity
import com.runflow2.app.data.db.DailyEntryEntity
import com.runflow2.app.data.db.GoalEntity
import com.runflow2.app.data.db.WorkoutEntity
import com.runflow2.app.data.repo.AppSettings
import com.runflow2.app.data.repo.ThemeMode
import com.runflow2.app.data.repo.ThemePreset
import com.runflow2.app.domain.analytics.ActivityInput
import com.runflow2.app.domain.analytics.AnalyticsEngine
import com.runflow2.app.domain.model.ActivityType
import com.runflow2.app.domain.model.PlanPhase
import com.runflow2.app.domain.model.RaceType
import com.runflow2.app.domain.model.TsbStatus
import com.runflow2.app.domain.model.WorkoutType
import com.runflow2.app.domain.readiness.ReadinessState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.LocalTime

@RunWith(RobolectricTestRunner::class)
@Config(application = android.app.Application::class, sdk = [35])
class WidgetSuiteTest {

    private val context: Context
        get() = ApplicationProvider.getApplicationContext()

    private fun sampleFixture(
        today: LocalDate = LocalDate.of(2026, 12, 25),
        settings: AppSettings = AppSettings(),
        changeGoal: (GoalEntity) -> GoalEntity = { it },
        changeWorkouts: (List<WorkoutEntity>) -> List<WorkoutEntity> = { it },
    ): WidgetSnapshot {
        val monday = today.with(DayOfWeek.MONDAY)
        val activities = listOf(
            ActivityEntity(
                id = "run-1",
                name = "Morning Run",
                type = "RUN",
                startDate = Format.epochMillis(monday, LocalTime.of(7, 30)),
                distanceMeters = 10_000.0,
                movingTimeSec = 3000,
                averageHr = 148.0,
                maxHr = 166,
                averageCadence = 172.0,
                totalElevation = 60.0,
                calories = 620,
                trimp = 80.0,
                trainingType = "EASY",
                estimatedVdot = 48.0,
                routeJson = null,
                lapsJson = null,
            ),
            ActivityEntity(
                id = "bike-1",
                name = "Endurance Ride",
                type = "RIDE",
                startDate = Format.epochMillis(monday.plusDays(1), LocalTime.of(17, 0)),
                distanceMeters = 42_000.0,
                movingTimeSec = 5400,
                averageHr = 138.0,
                maxHr = 162,
                averageCadence = 86.0,
                totalElevation = 340.0,
                calories = 980,
                trimp = 95.0,
                trainingType = "RIDE",
                estimatedVdot = null,
                routeJson = null,
                lapsJson = null,
                averageWatts = 205.0,
                npWatts = 218.0,
                bikeTss = 92.0,
            ),
            ActivityEntity(
                id = "swim-1",
                name = "Pool Swim",
                type = "SWIM",
                startDate = Format.epochMillis(monday.plusDays(2), LocalTime.of(7, 0)),
                distanceMeters = 2_000.0,
                movingTimeSec = 2400,
                averageHr = 132.0,
                maxHr = 152,
                averageCadence = null,
                totalElevation = 0.0,
                calories = 420,
                trimp = 50.0,
                trainingType = "SWIM",
                estimatedVdot = null,
                routeJson = null,
                lapsJson = null,
            ),
        )

        val goal = GoalEntity(
            id = "goal-tri",
            name = "Hamburg 70.3",
            raceType = RaceType.HALF_IRONMAN.name,
            raceDate = Format.epochMillis(today.plusDays(63), LocalTime.of(8, 0)),
            targetTimeSec = 17_100,
            weeklyKmGoal = 45.0,
            planWeeks = 16,
            runsPerWeek = 4,
            strengthPerWeek = 1,
            longRunDay = DayOfWeek.SUNDAY.value,
            workoutDay = DayOfWeek.THURSDAY.value,
            restDays = "5",
            taperWeeks = 2,
            vdotAtCreation = 48.0,
            isActive = true,
            createdAt = Format.epochMillis(today.minusWeeks(6)),
            planStartDate = Format.epochMillis(today.minusWeeks(6)),
            raceDateLocal = today.plusDays(63).toString(),
            planStartDateLocal = today.minusWeeks(6).toString(),
        )

        val workouts = listOf(
            WorkoutEntity(
                id = "w-mon",
                goalId = goal.id,
                scheduledDate = Format.epochMillis(monday, LocalTime.of(7, 0)),
                scheduledDateLocal = monday.toString(),
                workoutType = WorkoutType.EASY.name,
                phase = PlanPhase.BUILD.name,
                description = "Aerobic base run",
                targetDistanceKm = 10.0,
                targetPaceSecPerKm = 305,
                targetDurationSec = 3050,
                isCompleted = true,
                plannedTss = 68.0,
                sport = "RUN",
            ),
            WorkoutEntity(
                id = "w-tue",
                goalId = goal.id,
                scheduledDate = Format.epochMillis(monday.plusDays(1), LocalTime.of(17, 0)),
                scheduledDateLocal = monday.plusDays(1).toString(),
                workoutType = WorkoutType.RIDE.name,
                phase = PlanPhase.BUILD.name,
                description = "Endurance spin",
                targetDistanceKm = 40.0,
                targetPaceSecPerKm = null,
                targetDurationSec = 5400,
                isCompleted = true,
                targetPowerWatts = 210,
                plannedTss = 95.0,
                sport = "BIKE",
            ),
            WorkoutEntity(
                id = "w-wed",
                goalId = goal.id,
                scheduledDate = Format.epochMillis(monday.plusDays(2), LocalTime.of(7, 0)),
                scheduledDateLocal = monday.plusDays(2).toString(),
                workoutType = WorkoutType.SWIM.name,
                phase = PlanPhase.BUILD.name,
                description = "Pull & threshold 100s",
                targetDistanceKm = 2.0,
                targetPaceSecPerKm = 115,
                targetDurationSec = 2400,
                isCompleted = true,
                plannedTss = 45.0,
                sport = "SWIM",
            ),
            WorkoutEntity(
                id = "w-today",
                goalId = goal.id,
                scheduledDate = Format.epochMillis(today, LocalTime.of(7, 30)),
                scheduledDateLocal = today.toString(),
                workoutType = WorkoutType.TEMPO.name,
                phase = PlanPhase.BUILD.name,
                description = "2 km WU · 6 km @ threshold · 2 km CD",
                targetDistanceKm = 10.0,
                targetPaceSecPerKm = 275,
                targetDurationSec = 2800,
                isCompleted = false,
                customName = "Threshold Tempo",
                plannedTss = 76.0,
                sport = "RUN",
            ),
            WorkoutEntity(
                id = "w-sat",
                goalId = goal.id,
                scheduledDate = Format.epochMillis(today.plusDays(1), LocalTime.of(9, 0)),
                scheduledDateLocal = today.plusDays(1).toString(),
                workoutType = WorkoutType.LONG_RIDE.name,
                phase = PlanPhase.BUILD.name,
                description = "Steady Z2 aerobic ride",
                targetDistanceKm = 65.0,
                targetPaceSecPerKm = null,
                targetDurationSec = 7800,
                isCompleted = false,
                targetPowerWatts = 195,
                plannedTss = 115.0,
                sport = "BIKE",
            ),
            WorkoutEntity(
                id = "w-sun",
                goalId = goal.id,
                scheduledDate = Format.epochMillis(today.plusDays(2), LocalTime.of(8, 30)),
                scheduledDateLocal = today.plusDays(2).toString(),
                workoutType = WorkoutType.LONG_RUN.name,
                phase = PlanPhase.BUILD.name,
                description = "Long endurance run",
                targetDistanceKm = 20.0,
                targetPaceSecPerKm = 310,
                targetDurationSec = 6200,
                isCompleted = false,
                plannedTss = null, // exercises plannedTss estimation fallback!
                sport = "RUN",
            ),
        )

        val entries = (0..6).map { offset ->
            val d = today.minusDays((6 - offset).toLong())
            DailyEntryEntity(
                date = d.toString(),
                restingHr = 50 + (offset % 3),
                hrvMs = 64.0 + offset * 1.5,
                sleepMinutes = 450 + offset * 5,
                deepMinutes = 95,
                remMinutes = 105,
                lightMinutes = 250,
                exhaustionLevel = 3,
                muscleSoreness = 3,
                stressLevel = 2,
                note = null,
                sourceRhr = "hc",
                sourceHrv = "hc",
                sourceSleep = "hc",
                updatedAt = System.currentTimeMillis(),
                score = 72.0 + offset * 2.0,
                state = "GOOD",
                confidence = "HIGH",
                componentScoresJson = null,
            )
        }

        val inputs = activities.map { a ->
            ActivityInput(
                id = a.id,
                type = ActivityType.valueOf(a.type),
                date = Format.localDate(a.startDate),
                distanceKm = a.distanceKm,
                movingTimeSec = a.movingTimeSec,
                averageHr = a.averageHr,
                trimp = a.trimp,
                estimatedVdot = a.estimatedVdot,
                zoneSeconds = a.zoneSeconds,
                averageWatts = a.averageWatts,
                npWatts = a.npWatts,
                bikeTss = a.bikeTss,
            )
        }
        val analytics = AnalyticsEngine.compute(
            activities = inputs,
            today = today,
            vdotCorrection = 1.0,
            rangeDays = 90,
            ftpWatts = 245,
            weightKg = 71.5,
        )

        return WidgetDataLoader.buildSnapshot(
            activities = activities,
            activeGoal = changeGoal(goal),
            workouts = changeWorkouts(workouts),
            dailyEntries = entries,
            analytics = analytics,
            settings = settings,
            today = today,
        )
    }

    @Test
    fun trimpNeverUsesTssTargetsButKeepsPlannedSessions() {
        val snap = sampleFixture(settings = AppSettings(primaryLoadMetric = "TRIMP"))
        assertEquals("TRIMP", snap.loadMetric)
        assertEquals(225.0, snap.weeklyTss.combined.actualTss, 0.01)
        assertEquals(6, snap.weeklyTss.combined.plannedSessions)
        for (sport in TssSportFilter.entries) {
            val progress = snap.weeklyTss.forFilter(sport)
            assertEquals(0.0, progress.plannedTss, 0.0)
            assertFalse(progress.isEstimatedPlan)
            assertTrue(snap.weeklyTss.dailyForFilter(sport).all { it.plannedTss == 0.0 })
        }
    }

    @Test
    fun agendaUsesSnapshotDateAndNeverReintroducesFilteredSessions() {
        val snap = sampleFixture()
        val config = WidgetConfig(agendaSport = TssSportFilter.SWIM)
        val empty = PlannedWorkoutsWidgetProvider.selectAgenda(snap, config)
        assertEquals(null, empty.first)
        assertTrue(empty.second.isEmpty())

        val item = snap.agenda.items.first()
        val items = (0..14).map { day ->
            item.copy(id = "day-$day", date = snap.today.plusDays(day.toLong()), isToday = day == 0)
        }
        val schedule = snap.copy(agenda = snap.agenda.copy(items = items))
        for (days in listOf(7, 10, 14)) {
            val (hero, rows) = PlannedWorkoutsWidgetProvider.selectAgenda(schedule, WidgetConfig(agendaDays = days))
            assertEquals("day-0", hero?.id)
            assertEquals((1 until days).map { "day-$it" }, rows.map { it.id })
        }
    }

    @Test
    fun todayPrioritizesUnfinishedWorkoutsAndKeepsFutureSessionsSeparate() {
        val mixed = sampleFixture { workouts ->
            val today = workouts.first { it.id == "w-today" }
            listOf(today.copy(id = "done", isCompleted = true), today) + workouts.takeLast(2)
        }
        assertEquals("w-today", mixed.agenda.todaySpotlight?.id)
        assertEquals("w-sat", mixed.agenda.nextAfterToday?.id)
        assertEquals("w-today", PlannedWorkoutsWidgetProvider.selectAgenda(mixed, WidgetConfig()).first?.id)

        val free = sampleFixture { it.takeLast(2) }
        assertEquals(null, free.agenda.todaySpotlight)
        assertEquals("w-sat", free.agenda.nextAfterToday?.id)
        val rest = sampleFixture { workouts ->
            workouts.map { if (it.id == "w-today") it.copy(workoutType = "REST") else it }
        }
        assertTrue(rest.agenda.todaySpotlight!!.isRest)
        assertEquals("w-sat", PlannedWorkoutsWidgetProvider.selectAgenda(rest, WidgetConfig(agendaShowRest = false)).first?.id)
    }

    @Test
    fun raceDayCountsButExpiredAndNonRaceGoalsShowWeeklyStats() {
        val today = LocalDate.of(2026, 12, 25)
        val race = sampleFixture(today, changeGoal = { it.copy(raceDateLocal = today.toString()) })
        assertEquals(0, race.countdown.daysRemaining)
        assertEquals(0, race.agenda.daysToRace)
        val expired = sampleFixture(today, changeGoal = { it.copy(raceDateLocal = today.minusDays(1).toString()) })
        val noRace = sampleFixture(today, changeGoal = { it.copy(raceType = RaceType.NONE.name) }) { emptyList() }
        for (snap in listOf(expired, noRace)) {
            assertFalse(snap.countdown.hasActiveRace)
            assertEquals(null, snap.agenda.daysToRace)
        }
        assertEquals("3 logged", noRace.countdown.weekProgressLabel)
        assertEquals(0f, noRace.countdown.planProgress, 0f)
    }

    @Test
    fun restoresPreferencesWhenWidgetIdsOverlap() {
        val run = WidgetConfig(tssSport = TssSportFilter.RUN)
        val bike = WidgetConfig(tssSport = TssSportFilter.BIKE)
        WidgetPrefs.save(context, 41, run)
        WidgetPrefs.save(context, 42, bike)
        WeeklyTssWidgetProvider().onRestored(context, intArrayOf(41, 42), intArrayOf(42, 43))
        assertEquals(WidgetConfig(), WidgetPrefs.load(context, 41))
        assertEquals(run, WidgetPrefs.load(context, 42))
        assertEquals(bike, WidgetPrefs.load(context, 43))
    }

    @Test
    fun restoreAcrossProvidersDoesNotOverwriteAnotherWidgetsSettings() {
        val run = WidgetConfig(tssSport = TssSportFilter.RUN)
        val form = WidgetConfig(formMode = FormWidgetMode.RECOVERY)
        WidgetPrefs.save(context, 71, run)
        WidgetPrefs.save(context, 72, form)
        WeeklyTssWidgetProvider().onRestored(context, intArrayOf(71), intArrayOf(72))
        FormAnalyticsWidgetProvider().onRestored(context, intArrayOf(72), intArrayOf(73))
        assertEquals(run, WidgetPrefs.load(context, 72))
        assertEquals(form, WidgetPrefs.load(context, 73))
    }

    @Test
    fun brandFollowsAppThemeOverride() {
        for (mode in listOf(ThemeMode.DARK, ThemeMode.LIGHT)) {
            val palette = WidgetTheme.resolve(context, WidgetColorStyle.RUNFLOW_BRAND, AppSettings(themeMode = mode))
            assertEquals(mode == ThemeMode.DARK, palette.isDark)
        }
    }

    @Test
    @Config(sdk = [30])
    fun legacyLayoutsApplyAndReflectEmptyFilteredAndHistoricalData() {
        val snap = sampleFixture()
        val parent = FrameLayout(context)
        val options = Bundle().apply {
            putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 130)
            putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 130)
        }
        WidgetPrefs.save(context, 22, WidgetConfig(agendaSport = TssSportFilter.SWIM))
        val agenda = PlannedWorkoutsWidgetProvider().buildRemoteViews(context, 22, snap, options).apply(context, parent)
        assertEquals("No sessions", agenda.findViewById<TextView>(R.id.agenda_spotlight_title).text.toString())

        WidgetPrefs.save(context, 23, WidgetConfig(formMode = FormWidgetMode.RECOVERY))
        val historical = snap.copy(form = snap.form.copy(recovery = snap.form.recovery.copy(dateLabel = "Yesterday")))
        val form = FormAnalyticsWidgetProvider().buildRemoteViews(context, 23, historical, options).apply(context, parent)
        assertEquals("Yesterday", form.findViewById<TextView>(R.id.form_secondary_metrics).text.toString())

        val empty = WidgetDataLoader.buildSnapshot(emptyList(), null, emptyList(), emptyList(), null)
        val today = TodayWorkoutWidgetProvider().buildRemoteViews(context, 24, empty, options).apply(context, parent)
        assertEquals("Free Session", today.findViewById<TextView>(R.id.today_workout_title).text.toString())
        options.putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 60)
        val perf = PerformanceLoadWidgetProvider().buildRemoteViews(context, 25, empty, options)
        assertEquals(R.layout.widget_performance_load_1x1, perf.layoutId)
    }

    @Test
    fun weeklyTssAggregatesAllSportsAndFallbacks() {
        val snap = sampleFixture()
        assertEquals(68.0, snap.weeklyTss.run.actualTss, 1.0)
        assertTrue("Run planned TSS should include estimated long run", snap.weeklyTss.run.plannedTss > 200.0)
        assertTrue(snap.weeklyTss.run.isEstimatedPlan)

        assertEquals(92.0, snap.weeklyTss.bike.actualTss, 0.5)
        assertEquals(210.0, snap.weeklyTss.bike.plannedTss, 0.5)

        assertEquals(43.0, snap.weeklyTss.swim.actualTss, 1.5)
        assertEquals(45.0, snap.weeklyTss.swim.plannedTss, 0.5)

        val expectedCombinedActual = snap.weeklyTss.run.actualTss + snap.weeklyTss.bike.actualTss + snap.weeklyTss.swim.actualTss
        assertEquals(expectedCombinedActual, snap.weeklyTss.combined.actualTss, 0.5)
        assertEquals(7, snap.weeklyTss.dailyCombined.size)
        assertTrue(snap.weeklyTss.dailyCombined.any { it.isToday })
    }

    @Test
    fun agendaAndFormAndCountdownSnapshotValuesAreAccurate() {
        val snap = sampleFixture()
        assertEquals("Hamburg 70.3", snap.agenda.goalName)
        assertEquals(63, snap.agenda.daysToRace)
        assertNotNull(snap.agenda.todaySpotlight)
        assertEquals("Threshold Tempo", snap.agenda.todaySpotlight?.title)
        assertTrue(snap.agenda.todaySpotlight!!.isToday)
        assertEquals(3, snap.agenda.items.size)

        assertTrue(snap.form.overall.hasData)
        assertTrue(snap.form.run.hasData)
        assertTrue(snap.form.bike.hasData)
        assertEquals(84.0, snap.form.recovery.score!!, 0.1)
        assertEquals(ReadinessState.GOOD, snap.form.recovery.state)
        assertEquals(14, snap.form.recovery.trend14d.size)

        assertTrue(snap.countdown.hasActiveRace)
        assertEquals(63, snap.countdown.daysRemaining)
        assertEquals("4:45:00", snap.countdown.targetTimeText)
    }

    @Test
    fun emptySnapshotHandlesZeroDataGracefully() {
        val snap = WidgetDataLoader.buildSnapshot(
            activities = emptyList(),
            activeGoal = null,
            workouts = emptyList(),
            dailyEntries = emptyList(),
            analytics = null,
        )
        assertEquals(0.0, snap.weeklyTss.combined.actualTss, 0.01)
        assertEquals(0.0, snap.weeklyTss.combined.plannedTss, 0.01)
        assertFalse(snap.countdown.hasActiveRace)
        assertFalse(snap.form.overall.hasData)
        assertEquals(ReadinessState.UNAVAILABLE, snap.form.recovery.state)
    }

    @Test
    fun widgetPrefsPersistAndDeletePerWidgetId() {
        val id = 9876
        WidgetPrefs.save(
            context,
            id,
            WidgetConfig(
                tssSport = TssSportFilter.BIKE,
                formMode = FormWidgetMode.RECOVERY,
                perfLoadMode = PerfLoadMode.RUN,
                agendaSport = TssSportFilter.RUN,
                agendaShowRest = false,
                agendaDays = 14,
                colorStyle = WidgetColorStyle.RUNFLOW_BRAND,
            ),
        )
        val loaded = WidgetPrefs.load(context, id)
        assertEquals(TssSportFilter.BIKE, loaded.tssSport)
        assertEquals(FormWidgetMode.RECOVERY, loaded.formMode)
        assertEquals(PerfLoadMode.RUN, loaded.perfLoadMode)
        assertEquals(TssSportFilter.RUN, loaded.agendaSport)
        assertFalse(loaded.agendaShowRest)
        assertEquals(14, loaded.agendaDays)
        assertEquals(WidgetColorStyle.RUNFLOW_BRAND, loaded.colorStyle)

        WidgetPrefs.delete(context, id)
        val afterDelete = WidgetPrefs.load(context, id)
        assertEquals(TssSportFilter.ALL, afterDelete.tssSport)
        assertEquals(FormWidgetMode.OVERALL, afterDelete.formMode)
        assertEquals(PerfLoadMode.OVERALL, afterDelete.perfLoadMode)
    }

    @Test
    fun performanceLoadCompactStatusAndRenderers() {
        assertEquals("Peaked", WidgetChartRenderer.compactTsbStatusLabel(TsbStatus.PEAKED))
        assertEquals("Fresh", WidgetChartRenderer.compactTsbStatusLabel(TsbStatus.FRESH))
        assertEquals("Neutral", WidgetChartRenderer.compactTsbStatusLabel(TsbStatus.NEUTRAL))
        assertEquals("Fatigued", WidgetChartRenderer.compactTsbStatusLabel(TsbStatus.FATIGUED))
        assertEquals("Exhausted", WidgetChartRenderer.compactTsbStatusLabel(TsbStatus.VERY_FATIGUED))

        val snap = sampleFixture()
        val emptySnap = WidgetDataLoader.buildSnapshot(emptyList(), null, emptyList(), emptyList(), null)
        for (dark in listOf(false, true)) {
            val palette = WidgetTheme.resolve(context, WidgetColorStyle.RUNFLOW_BRAND, AppSettings(), forceDark = dark)
            val gaugeFresh = WidgetChartRenderer.renderTsbGauge1x1(context, 8.0, TsbStatus.FRESH, true, palette)
            val gaugeExhausted = WidgetChartRenderer.renderTsbGauge1x1(context, -24.0, TsbStatus.VERY_FATIGUED, true, palette)
            val gaugeEmpty = WidgetChartRenderer.renderTsbGauge1x1(context, 0.0, TsbStatus.NEUTRAL, false, palette)
            val zoneBar = WidgetChartRenderer.renderTsbZoneBar(8.0, true, palette)
            val pmc = WidgetChartRenderer.renderPerformanceLoadPmcChart(context, snap.form.overall, palette)
            val pmcEmpty = WidgetChartRenderer.renderPerformanceLoadPmcChart(context, emptySnap.form.overall, palette)
            listOf(gaugeFresh, gaugeExhausted, gaugeEmpty, zoneBar, pmc, pmcEmpty).forEach { bmp ->
                assertTrue(bmp.width > 0 && bmp.height > 0)
                assertTrue("Bitmap must stay well below 1MB Binder cap", bmp.allocationByteCount < 400_000)
            }
        }
    }

    @Test
    fun allSixWidgetsRenderCleanlyAcrossSizesIncluding2x2AndStayUnderBinderLimit() {
        val snap = sampleFixture()
        val providers = listOf(
            WeeklyTssWidgetProvider(),
            PlannedWorkoutsWidgetProvider(),
            FormAnalyticsWidgetProvider(),
            TodayWorkoutWidgetProvider(),
            RaceCountdownWidgetProvider(),
            PerformanceLoadWidgetProvider(),
        )

        for (dark in listOf(false, true)) {
            val palette = WidgetTheme.resolve(
                context = context,
                style = WidgetColorStyle.RUNFLOW_BRAND,
                settings = AppSettings(themePreset = ThemePreset.ALPINE_COBALT),
                forceDark = dark,
            )
            assertEquals(dark, palette.isDark)

            // Verify chart bitmaps stay crisp and safely under Binder size limits
            val ring = WidgetChartRenderer.renderProgressRing(context, 0.72f, "72%", "TSS", palette.primary, palette)
            val bars = WidgetChartRenderer.renderMultiSportBreakdown(context, snap.weeklyTss, snap.unit, palette)
            val daily = WidgetChartRenderer.renderDailyLoadBars(context, snap.weeklyTss.dailyRun, palette.runAccent, palette)
            val formBmp = WidgetChartRenderer.renderFormSparkline(context, snap.form.overall, palette)
            val recBmp = WidgetChartRenderer.renderRecoverySparkline(context, snap.form.recovery, palette)
            val arcBmp = WidgetChartRenderer.renderCountdownArc(context, 0.45f, "63", "DAYS", palette)

            listOf(ring, bars, daily, formBmp, recBmp, arcBmp).forEach { bmp ->
                assertTrue(bmp.width > 0 && bmp.height > 0)
                assertTrue("Bitmap must stay well below 1MB Binder cap", bmp.allocationByteCount < 600_000)
            }
        }

        // Verify sport / form / perf-load modes build RemoteViews cleanly
        TssSportFilter.entries.forEachIndexed { i, sport ->
            WidgetPrefs.save(context, 100 + i, WidgetConfig(tssSport = sport))
            val rv = WeeklyTssWidgetProvider().buildRemoteViews(context, 100 + i, snap, Bundle())
            assertNotNull(rv)
        }
        FormWidgetMode.entries.forEachIndexed { i, mode ->
            WidgetPrefs.save(context, 200 + i, WidgetConfig(formMode = mode))
            val rv = FormAnalyticsWidgetProvider().buildRemoteViews(context, 200 + i, snap, Bundle())
            assertNotNull(rv)
        }
        PerfLoadMode.entries.forEachIndexed { i, mode ->
            WidgetPrefs.save(context, 250 + i, WidgetConfig(perfLoadMode = mode))
            val rv = PerformanceLoadWidgetProvider().buildRemoteViews(context, 250 + i, snap, Bundle())
            assertNotNull(rv)
        }
        providers.forEachIndexed { idx, provider ->
            val sizeConfigs = listOf(
                Bundle().apply { // 1×1
                    putInt(android.appwidget.AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 60)
                    putInt(android.appwidget.AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 60)
                },
                Bundle().apply { // 2×2 square
                    putInt(android.appwidget.AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 130)
                    putInt(android.appwidget.AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 130)
                },
                Bundle().apply { // 4×2 wide
                    putInt(android.appwidget.AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 340)
                    putInt(android.appwidget.AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 160)
                },
                Bundle().apply { // 2×4 / 4×3+ tall
                    putInt(android.appwidget.AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 340)
                    putInt(android.appwidget.AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 280)
                    putInt(android.appwidget.AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 320)
                },
            )
            sizeConfigs.forEach { opts ->
                val rv = provider.buildRemoteViews(context, 300 + idx, snap, opts)
                assertNotNull(rv.apply(context, FrameLayout(context)))
                val parcel = Parcel.obtain()
                try {
                    rv.writeToParcel(parcel, 0)
                    assertTrue(
                        "${provider.javaClass.simpleName} RemoteViews parcel (${parcel.dataSize()} bytes) exceeded safe Binder budget",
                        parcel.dataSize() < 850_000,
                    )
                } finally {
                    parcel.recycle()
                }
            }
        }
    }
}
