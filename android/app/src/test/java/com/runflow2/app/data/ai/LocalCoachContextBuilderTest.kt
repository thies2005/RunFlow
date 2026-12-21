package com.runflow2.app.data.ai

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.runflow2.app.data.db.ActivityEntity
import com.runflow2.app.data.db.AppDatabase
import com.runflow2.app.data.db.GoalEntity
import com.runflow2.app.data.db.ProfileEntity
import com.runflow2.app.data.db.WorkoutEntity
import com.runflow2.app.data.net.AuthStore
import com.runflow2.app.data.net.NetworkClient
import com.runflow2.app.data.net.NetworkClientObserverRule
import com.runflow2.app.data.repo.RunFlowRepository
import com.runflow2.app.data.repo.SettingsRepository
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = android.app.Application::class, sdk = [30])
class LocalCoachContextBuilderTest {
    @get:Rule val networkObservers = NetworkClientObserverRule()

    private lateinit var ctx: Context
    private lateinit var db: AppDatabase
    private lateinit var settings: SettingsRepository
    private lateinit var auth: AuthStore
    private lateinit var client: NetworkClient
    private lateinit var repo: RunFlowRepository

    @Before
    fun setUp() {
        ctx = ApplicationProvider.getApplicationContext()
        db = Room.inMemoryDatabaseBuilder(ctx, AppDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        settings = SettingsRepository(ctx)
        auth = AuthStore(ctx)
        client = NetworkClient(auth, settings = settings, scope = networkObservers.scope)
        repo = RunFlowRepository(
            db = db,
            activityDao = db.activityDao(),
            goalDao = db.goalDao(),
            workoutDao = db.workoutDao(),
            profileDao = db.profileDao(),
            syncQueueDao = db.syncQueueDao(),
            planSnapshotDao = db.planSnapshotDao(),
            dailyEntryDao = db.dailyEntryDao(),
            authStore = auth,
            network = client,
            settings = settings,
        )
    }

    @After
    fun tearDown() {
        client.retire()
        db.close()
    }

    @Test
    fun `buildSystemPrompt excludes profile restingHr maxHr and HC activities while keeping non-HC training context`() = runBlocking {
        val now = System.currentTimeMillis()
        db.profileDao().upsert(
            ProfileEntity(
                hrRest = 43,
                hrMax = 197,
                thresholdHr = 168,
                thresholdPaceSecPerKm = 270,
            ),
        )
        db.goalDao().upsert(
            GoalEntity(
                id = "goal-1",
                name = "Autumn Marathon",
                raceType = "MARATHON",
                raceDate = now + 90L * 86_400_000L,
                raceDateLocal = "2027-03-15",
                targetTimeSec = 10800,
                weeklyKmGoal = 65.0,
                planWeeks = 16,
                runsPerWeek = 5,
                strengthPerWeek = 2,
                longRunDay = 7,
                workoutDay = 3,
                restDays = "1",
                taperWeeks = 2,
                vdotAtCreation = 52.0,
                isActive = true,
                createdAt = now,
                isDemo = false,
            ),
        )
        db.activityDao().upsert(
            ActivityEntity(
                id = "hc-act",
                name = "HC Secret Run",
                type = "RUN",
                startDate = now - 3600_000L,
                distanceMeters = 15_000.0,
                movingTimeSec = 4500,
                averageHr = 149.0,
                maxHr = 197,
                averageCadence = 178.0,
                totalElevation = 120.0,
                calories = 900,
                trimp = 110.0,
                trainingType = "LONG",
                estimatedVdot = 50.0,
                routeJson = null,
                lapsJson = null,
                isDemo = false,
                hcRecordId = "hc-record-secret",
            ),
        )
        db.activityDao().upsert(
            ActivityEntity(
                id = "local-act",
                name = "Local Track Session",
                type = "RUN",
                startDate = now - 7200_000L,
                distanceMeters = 8_000.0,
                movingTimeSec = 2160,
                averageHr = 162.0,
                maxHr = 178,
                averageCadence = 182.0,
                totalElevation = 25.0,
                calories = 510,
                trimp = 74.0,
                trainingType = "THRESHOLD",
                estimatedVdot = 52.0,
                routeJson = null,
                lapsJson = null,
                isDemo = false,
                hcRecordId = null,
            ),
        )

        val generalPrompt = LocalCoachContextBuilder.buildSystemPrompt(repo)
        assertFalse(generalPrompt.contains("43"))
        assertFalse(generalPrompt.contains("197"))
        assertFalse(generalPrompt.contains("HR Max"))
        assertFalse(generalPrompt.contains("HC Secret Run"))
        assertFalse(generalPrompt.contains("15.00 km"))

        assertTrue(generalPrompt.contains("52.0"))
        assertTrue(generalPrompt.contains("4:30/km"))
        assertTrue(generalPrompt.contains("168 bpm"))
        assertTrue(generalPrompt.contains("Autumn Marathon"))
        assertTrue(generalPrompt.contains("65 km/wk"))
        assertTrue(generalPrompt.contains("8.0 km across 1 RunFlow activities"))
        assertTrue(generalPrompt.contains("8.00 km"))

        val hcFocusPrompt = LocalCoachContextBuilder.buildSystemPrompt(repo, focusActivityId = "hc-act")
        assertFalse(hcFocusPrompt.contains("## Focused Activity"))
        assertFalse(hcFocusPrompt.contains("15.00 km"))

        val localFocusPrompt = LocalCoachContextBuilder.buildSystemPrompt(repo, focusActivityId = "local-act")
        assertTrue(localFocusPrompt.contains("## Focused Activity"))
        assertTrue(localFocusPrompt.contains("8.00 km"))
    }

    @Test
    fun `buildSystemPrompt resolves explicit focusGoalId focusWorkoutId and rejects demo goals`() = runBlocking {
        val now = System.currentTimeMillis()
        val today = java.time.LocalDate.now()
        db.goalDao().upsert(
            GoalEntity(
                id = "goal-active",
                name = "Active 10K",
                raceType = "TEN_K",
                raceDate = now + 60L * 86_400_000L,
                raceDateLocal = today.plusDays(60).toString(),
                targetTimeSec = 2500,
                weeklyKmGoal = 45.0,
                planWeeks = 10,
                runsPerWeek = 4,
                strengthPerWeek = 1,
                longRunDay = 7,
                workoutDay = 3,
                restDays = "1",
                taperWeeks = 1,
                vdotAtCreation = 48.0,
                isActive = true,
                createdAt = now,
                isDemo = false,
            ),
        )
        db.goalDao().upsert(
            GoalEntity(
                id = "goal-secondary",
                name = "Secondary Half Plan",
                raceType = "HALF_MARATHON",
                raceDate = now + 120L * 86_400_000L,
                raceDateLocal = today.plusDays(120).toString(),
                targetTimeSec = 5400,
                weeklyKmGoal = 55.0,
                planWeeks = 12,
                runsPerWeek = 5,
                strengthPerWeek = 1,
                longRunDay = 7,
                workoutDay = 2,
                restDays = "5",
                taperWeeks = 2,
                vdotAtCreation = 50.0,
                isActive = false,
                createdAt = now - 1000L,
                isDemo = false,
            ),
        )
        db.goalDao().upsert(
            GoalEntity(
                id = "goal-demo",
                name = "Demo Marathon",
                raceType = "MARATHON",
                raceDate = now + 90L * 86_400_000L,
                raceDateLocal = today.plusDays(90).toString(),
                targetTimeSec = 12000,
                weeklyKmGoal = 40.0,
                planWeeks = 12,
                runsPerWeek = 4,
                strengthPerWeek = 0,
                longRunDay = 7,
                workoutDay = 3,
                restDays = "1",
                taperWeeks = 2,
                vdotAtCreation = 42.0,
                isActive = false,
                createdAt = now - 2000L,
                isDemo = true,
            ),
        )
        db.workoutDao().upsert(
            WorkoutEntity(
                id = "wk-focus",
                goalId = "goal-secondary",
                scheduledDate = now + 2L * 86_400_000L,
                scheduledDateLocal = today.plusDays(2).toString(),
                workoutType = "TEMPO",
                phase = "BUILD",
                description = "2x15m threshold",
                customName = "Cruise Threshold",
                targetDistanceKm = 12.0,
                targetPaceSecPerKm = 255,
                targetDurationSec = 3100,
                targetHrZone = 4,
                targetPaceMinSecPerKm = 250.0,
                targetPaceMaxSecPerKm = 260.0,
                structuredStepsJson = """{"version":2,"source":"editor","steps":[{"kind":"warmup","duration":{"type":"time","seconds":600}}]}""",
                isDemo = false,
            ),
        )

        val studioPrompt = LocalCoachContextBuilder.buildSystemPrompt(
            repository = repo,
            focusGoalId = "goal-secondary",
            focusWorkoutId = "wk-focus",
            planStudioMode = true,
        )
        assertTrue(studioPrompt.contains("Plan Studio Coach"))
        assertTrue(studioPrompt.contains("max 40 operations"))
        assertTrue(studioPrompt.contains("Secondary Half Plan"))
        assertFalse(studioPrompt.contains("Active 10K"))
        assertTrue(studioPrompt.contains("## Focused Workout (Edit Target)"))
        assertTrue(studioPrompt.contains("wk-focus"))
        assertTrue(studioPrompt.contains("Cruise Threshold"))
        assertTrue(studioPrompt.contains("2x15m threshold"))

        val demoFocusPrompt = LocalCoachContextBuilder.buildSystemPrompt(
            repository = repo,
            focusGoalId = "goal-demo",
            planStudioMode = true,
        )
        assertFalse(demoFocusPrompt.contains("Demo Marathon"))
        assertFalse(demoFocusPrompt.contains("Active 10K"))
    }
}
