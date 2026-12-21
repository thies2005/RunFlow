package com.runflow2.app.data.health

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.runflow2.app.data.db.ActivityEntity
import com.runflow2.app.data.db.AppDatabase
import com.runflow2.app.data.net.AuthStore
import com.runflow2.app.data.net.NetworkClient
import com.runflow2.app.data.net.NetworkClientObserverRule
import com.runflow2.app.data.repo.RunFlowRepository
import com.runflow2.app.data.repo.SettingsRepository
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = android.app.Application::class, sdk = [30])
class HealthConnectManagerTest {
    @get:Rule val networkObservers = NetworkClientObserverRule()

    private lateinit var ctx: Context
    private lateinit var db: AppDatabase
    private lateinit var settings: SettingsRepository
    private lateinit var auth: AuthStore
    private lateinit var client: NetworkClient
    private lateinit var repo: RunFlowRepository
    private lateinit var manager: HealthConnectManager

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
        manager = HealthConnectManager(ctx, repo, settings)
    }

    @After
    fun tearDown() {
        client.retire()
        db.close()
    }

    @Test
    fun `pendingHcAutoExports filters to recent unexported phone workouts and retryPendingAutoExports fails safe`() = runBlocking {
        val now = 1_765_000_000_000L
        val sevenDaysAgo = now - 7L * 24 * 3600 * 1000
        fun row(
            id: String,
            startDate: Long = now - 3600_000L,
            hcRecordId: String? = null,
            hcExportedRecordId: String? = null,
            serverId: String? = null,
            intervalsId: String? = null,
            isDemo: Boolean = false,
            movingTimeSec: Int = 1800,
        ) = ActivityEntity(
            id = id,
            name = id,
            type = "RUN",
            startDate = startDate,
            distanceMeters = 5000.0,
            movingTimeSec = movingTimeSec,
            averageHr = null,
            maxHr = null,
            averageCadence = null,
            totalElevation = 10.0,
            calories = 300,
            trimp = 40.0,
            trainingType = "EASY",
            estimatedVdot = null,
            routeJson = null,
            lapsJson = null,
            isDemo = isDemo,
            hcRecordId = hcRecordId,
            hcExportedRecordId = hcExportedRecordId,
            serverId = serverId,
            recordedLocally = serverId == null,
            intervalsActivityId = intervalsId,
        )

        db.activityDao().upsertAll(
            listOf(
                row("eligible-recent"),
                row("eligible-synced", serverId = "srv-2").copy(recordedLocally = true),
                row("restored-server").copy(recordedLocally = false),
                row("already-exported", hcExportedRecordId = "hc-exp-1"),
                row("from-hc", hcRecordId = "hc-imp-1"),
                row("from-server", serverId = "srv-1"),
                row("from-intervals", intervalsId = "icu-1"),
                row("demo-row", isDemo = true),
                row("too-old", startDate = sevenDaysAgo - 60_000L),
            ),
        )

        val pending = repo.pendingHcAutoExports(sinceMs = sevenDaysAgo, limit = 10)
        assertEquals(setOf("eligible-recent", "eligible-synced"), pending.map { it.id }.toSet())

        // Verify disabled and unavailable paths return 0 cleanly without throwing.
        settings.setHcExportWorkoutsEnabled(false)
        assertEquals(0, manager.retryPendingAutoExports(nowMs = now))

        settings.setHcExportWorkoutsEnabled(true)
        assertEquals(0, manager.retryPendingAutoExports(nowMs = now))
    }
}
