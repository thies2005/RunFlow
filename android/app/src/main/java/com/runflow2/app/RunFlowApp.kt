package com.runflow2.app

import android.app.Application
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.res.Configuration
import androidx.room.Room
import com.runflow2.app.core.util.AppLog
import com.runflow2.app.data.db.AppDatabase
import com.runflow2.app.data.net.Api
import com.runflow2.app.data.net.AuthResponse
import com.runflow2.app.data.net.AuthStore
import com.runflow2.app.data.net.StravaAuth
import com.runflow2.app.data.net.NetworkClient
import com.runflow2.app.data.repo.RunFlowRepository
import com.runflow2.app.data.repo.SettingsRepository
import com.runflow2.app.data.sync.SyncManager
import com.runflow2.app.data.sync.SyncWorker
import com.runflow2.app.data.workspace.LegacyWorkspaceRecovery
import com.runflow2.app.data.workspace.WorkspaceHandoff
import com.runflow2.app.data.workspace.WorkspaceKey
import com.runflow2.app.recording.RecordingController
import com.runflow2.app.widget.RunFlowWidgets
import com.runflow2.app.widget.WidgetNavRequest
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

class AppContainer internal constructor(
    private val app: RunFlowApp,
    internal val workspace: WorkspaceKey,
    internal val origin: String,
    val authStore: AuthStore,
    internal var openSignInOnActivation: Boolean = false,
) {
    val appContext: Application = app
    internal val activationId: String = UUID.randomUUID().toString()
    private val lifetime = SupervisorJob()
    val appScope = CoroutineScope(lifetime + Dispatchers.IO)

    val database: AppDatabase = Room.databaseBuilder(app, AppDatabase::class.java, workspace.databaseName)
        .addMigrations(
            AppDatabase.MIGRATION_1_2, AppDatabase.MIGRATION_2_3, AppDatabase.MIGRATION_3_4,
            AppDatabase.MIGRATION_4_5, AppDatabase.MIGRATION_5_6, AppDatabase.MIGRATION_6_7,
            AppDatabase.MIGRATION_7_8, AppDatabase.MIGRATION_8_9, AppDatabase.MIGRATION_9_10,
            AppDatabase.MIGRATION_10_11, AppDatabase.MIGRATION_11_12,
            AppDatabase.MIGRATION_12_13, AppDatabase.MIGRATION_13_14,
            AppDatabase.MIGRATION_14_15, AppDatabase.MIGRATION_15_16, AppDatabase.MIGRATION_16_17, AppDatabase.MIGRATION_17_18,
            AppDatabase.MIGRATION_18_19, AppDatabase.MIGRATION_19_20, AppDatabase.MIGRATION_20_21, AppDatabase.MIGRATION_21_22, AppDatabase.MIGRATION_22_23, AppDatabase.MIGRATION_23_24,
        )
        .build()

    val settings = SettingsRepository(app, workspace.storageKey)
    val network = NetworkClient(
        authStore, initialBaseUrl = origin, settings = settings, scope = appScope,
        serverUrlFlow = null, workspaceBound = true, workspaceUserId = (workspace as? WorkspaceKey.Account)?.userId,
    )
    internal val legacyRecovery = LegacyWorkspaceRecovery(app)
    private val lastPriorLog = AppLog.recent().lastOrNull()

    val repository = RunFlowRepository(
        db = database,
        activityDao = database.activityDao(),
        goalDao = database.goalDao(),
        workoutDao = database.workoutDao(),
        profileDao = database.profileDao(),
        syncQueueDao = database.syncQueueDao(),
        planSnapshotDao = database.planSnapshotDao(),
        dailyEntryDao = database.dailyEntryDao(),
        authStore = authStore,
        network = network,
        settings = settings,
    )

    val healthConnect = com.runflow2.app.data.health.HealthConnectManager(
        appContext = app,
        repository = repository,
        settings = settings,
    )

    val intervalsStore = com.runflow2.app.data.intervals.IntervalsCredentialStore(
        context = app,
        workspaceKey = workspace.storageKey,
    )

    val intervalsBridge = com.runflow2.app.data.intervals.IntervalsBridge(
        authStore = authStore,
        settings = settings,
        network = network,
        repository = repository,
        credentialStore = intervalsStore,
    )

    val syncManager = SyncManager(
        db = database,
        client = network,
        authStore = authStore,
        settings = settings,
        repository = repository,
        healthConnect = healthConnect,
        syncScope = appScope,
    )

    val localAiStore = com.runflow2.app.data.ai.LocalAiCredentialStore(
        context = app,
        workspaceKey = workspace.storageKey,
    )

    val aiCoach = com.runflow2.app.data.ai.AiCoachRepository(
        db = database,
        client = network,
        settings = settings,
        scope = appScope,
        localAiStore = localAiStore,
        repository = repository,
    )

    val recording = RecordingController()

    /**
     * One-shot deep-link target for the analytics tab ("recovery" | "form"),
     * set by dashboard cards right before navigating and consumed on entry.
     * Same pattern as [RecordingController.pendingWorkoutId].
     */
    val analyticsTargetSection = MutableStateFlow<String?>(null)

    /** One-shot navigation request dispatched when tapping a home-screen widget. */
    val pendingWidgetNav = MutableStateFlow<WidgetNavRequest?>(null)

    internal fun recentLogs() = AppLog.recent().let { logs ->
        logs.drop(logs.indexOfLast { it === lastPriorLog } + 1)
    }

    internal suspend fun openDatabase() {
        withContext(Dispatchers.IO) { database.openHelper.writableDatabase }
    }

    internal fun start() {
        // Leave the engine marker unchanged on failure so the next startup retries.
        appScope.launch {
            try {
                if (settings.readinessScoreEngine() < 3) {
                    repository.recomputeAllReadinessScores()
                    settings.setReadinessScoreEngine(3)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                AppLog.e("App", "Readiness recomputation failed; will retry on startup", e)
            }
        }
        if (workspace is WorkspaceKey.Account) appScope.launch { syncManager.syncNow("workspace startup") }
        // A unit, theme or training-load change need not invalidate any Room table.
        appScope.launch {
            val widgetSettings = settings.settings.map {
                listOf(it.themeMode, it.themePreset, it.amoledBlack, it.useImperial, it.primaryLoadMetric,
                    it.ftpWatts, it.autoEstimateFtp, it.includeCrossTraining, it.effectiveVo2maxCorrection)
            }.distinctUntilChanged()
            val trainingChanges = database.invalidationTracker
                .createFlow("activities", "goals", "workouts", "daily_entries", "profile")
            combine(trainingChanges, widgetSettings, settings.serverMetrics) { _, _, _ -> Unit }.collectLatest {
                delay(450)
                runCatching { RunFlowWidgets.refreshAllSuspend(app) }
            }
        }
    }

    internal suspend fun close(revokeSession: Boolean = false) {
        network.retire()
        syncManager.retire()
        lifetime.cancel()
        lifetime.join()
        network.awaitConnectionWrites()
        syncManager.awaitIdle()
        try {
            withContext(Dispatchers.IO) { database.close() }
            if (revokeSession && workspace is WorkspaceKey.Account) revokeServerSession(workspace)
        } finally {
            authStore.retire()
        }
    }

    private suspend fun revokeServerSession(account: WorkspaceKey.Account) {
        try {
            if (!settings.settingsOnce().connectionEnabled) return
            // The sync client is retired. Logout still uses the closing account and origin.
            withTimeoutOrNull(2_000) {
                val logoutClient = NetworkClient(
                    authStore, initialBaseUrl = account.origin,
                    workspaceBound = true, workspaceUserId = account.userId,
                )
                logoutClient.api().logout()
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            AppLog.w("App", "Could not revoke the server session during disconnect", e)
        }
    }

    /** A worker joins the active workspace lifetime and still responds to WorkManager cancellation. */
    internal suspend fun <T> runWorkspaceTask(block: suspend () -> T): T {
        val work = appScope.async { block() }
        return try {
            work.await()
        } finally {
            work.cancel()
        }
    }

    internal suspend fun signIn(
        response: AuthResponse,
        generation: Long,
        enableActivityUploadConsent: Boolean = false,
    ) = app.signIn(this, response, generation, enableActivityUploadConsent)
    internal suspend fun configureConnection(origin: String) = app.configureConnection(this, origin)
    internal suspend fun disconnect() = app.disconnect(this)
    internal suspend fun deleteAccount() = app.deleteAccount(this)
    internal suspend fun <T> restoreLocalBackup(restore: suspend () -> T): T = app.restoreLocalBackup(this, restore)
}

class RunFlowApp : Application() {
    private val handoff = WorkspaceHandoff<AppContainer>()
    internal val activeWorkspace = handoff.active
    private val transition = Mutex()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private lateinit var connectionSettings: SettingsRepository
    private val workspaceError = MutableStateFlow(false)
    internal val workspaceUnavailable = workspaceError.asStateFlow()

    override fun onCreate() {
        super.onCreate()
        connectionSettings = SettingsRepository(this)
        initializeWorkspace()
        SyncWorker.schedule(this)
        registerReceiver(
            object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) {
                    RunFlowWidgets.refreshAll(context)
                }
            },
            IntentFilter(Intent.ACTION_CONFIGURATION_CHANGED),
        )
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        RunFlowWidgets.refreshAll(this)
    }

    internal fun initializeWorkspace() {
        scope.launch {
            transition.withLock {
                if (activeWorkspace.value != null) return@withLock
                workspaceError.value = false
                openPersistedWorkspace()
            }
        }
    }

    private fun newAuthStore() = AuthStore(this, restoreOnInit = false)

    private suspend fun openPersistedWorkspace() {
        try {
            val origin = connectionSettings.restoreConnectionOrigin()
            val auth = newAuthStore()
            withContext(Dispatchers.IO) { auth.restoreSession() }
            val key = WorkspaceKey.fromSession(origin, auth.state.value)
            if (key == WorkspaceKey.Guest && auth.state.value.loggedIn) auth.clear()
            activate(key, origin, auth)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            AppLog.e("App", "Could not open workspace", e)
            workspaceError.value = true
        }
    }

    private suspend fun activate(
        key: WorkspaceKey,
        origin: String,
        auth: AuthStore,
        openSignIn: Boolean = false,
    ) {
        val container = AppContainer(this, key, origin, auth, openSignInOnActivation = openSignIn)
        try {
            container.openDatabase()
            if (key == WorkspaceKey.Guest) container.settings.migrateGuestPresentationPreferences()
            connectionSettings.registerWorkspace(key.storageKey, container.legacyRecovery.available)
        } catch (e: Exception) {
            withContext(NonCancellable) { container.close() }
            throw e
        }
        handoff.activate(container)
        container.start()
    }

    internal suspend fun signIn(
        expected: AppContainer,
        response: AuthResponse,
        generation: Long,
        enableActivityUploadConsent: Boolean = false,
    ) = transition.withLock {
        if (expected.workspace != WorkspaceKey.Guest) throw IOException("Disconnect before signing in to another account.")
        val userId = response.user?.id?.takeIf { it.isNotBlank() }
            ?: throw IOException("The server did not identify this account.")
        if (response.accessToken.isBlank()) throw IOException("The server did not return an access token.")
        expected.network.withConnectionFence(generation) { Unit }
        val account = WorkspaceKey.Account(expected.origin, userId)
        replace(expected) {
            val auth = newAuthStore()
            auth.saveSession(response, account.origin)
            expected.settings.setOfflineModeChosen(false)
            expected.settings.clearAllRejectedLocalGoalIds()
            val accountSettings = SettingsRepository(this, account.storageKey)
            accountSettings.clearAllRejectedLocalGoalIds()
            if (enableActivityUploadConsent && !accountSettings.settingsOnce().uploadActivitiesEnabled) {
                accountSettings.setUploadActivitiesEnabled(true)
            }
            activate(account, account.origin, auth)
        }
    }

    internal suspend fun configureConnection(expected: AppContainer, origin: String) = transition.withLock {
        val normalized = Api.normalizeServerUrl(origin)
        require(normalized.isNotBlank()) { "Enter a server URL" }
        if (activeWorkspace.value === expected && expected.origin == normalized && expected.settings.settingsOnce().connectionEnabled) return@withLock
        check(!expected.settings.settingsOnce().restoreInProgress) { "Finish restoring your backup before connecting." }
        replace(expected) {
            val auth = newAuthStore()
            auth.clear()
            connectionSettings.configureConnection(normalized, enabled = true)
            activate(WorkspaceKey.Guest, normalized, auth, openSignIn = true)
        }
    }

    internal suspend fun disconnect(expected: AppContainer) = transition.withLock {
        replace(expected) {
            val auth = newAuthStore()
            auth.clear()
            expected.localAiStore.clear()
            expected.settings.clearAllRejectedLocalGoalIds()
            connectionSettings.configureConnection(expected.origin, enabled = false)
            activate(WorkspaceKey.Guest, expected.origin, auth)
        }
    }

    internal suspend fun deleteAccount(expected: AppContainer) = transition.withLock {
        check(expected.workspace is WorkspaceKey.Account) { "Sign in before deleting an account." }
        expected.network.api().deleteAccount(com.runflow2.app.data.net.DeleteAccountRequest(confirm = "DELETE_MY_ACCOUNT"))
        val dbName = expected.workspace.databaseName
        replace(expected, revokeSession = false) {
            val auth = newAuthStore()
            auth.clear()
            expected.localAiStore.clear()
            expected.settings.clearAllRejectedLocalGoalIds()
            withContext(Dispatchers.IO) { deleteDatabase(dbName) }
            connectionSettings.configureConnection(expected.origin, enabled = false)
            activate(WorkspaceKey.Guest, expected.origin, auth)
        }
    }

    internal fun openOfflineAfterWorkspaceFailure() {
        scope.launch {
            transition.withLock {
                if (activeWorkspace.value != null || !workspaceError.value) return@withLock
                workspaceError.value = false
                try {
                    val origin = connectionSettings.restoreConnectionOrigin()
                    val auth = newAuthStore()
                    auth.clear()
                    connectionSettings.configureConnection(origin, enabled = false)
                    activate(WorkspaceKey.Guest, origin, auth)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    AppLog.e("App", "Could not open offline workspace", e)
                    workspaceError.value = true
                }
            }
        }
    }

    private suspend fun replace(
        expected: AppContainer,
        revokeSession: Boolean = true,
        open: suspend () -> Unit,
    ) {
        handoff.begin(expected)
        // The initiating composable is disposed as soon as the old workspace is hidden.
        withContext(NonCancellable) {
            try {
                StravaAuth.clearPendingFlow(this@RunFlowApp)
                expected.close(revokeSession = revokeSession)
                open()
            } catch (e: Exception) {
                AppLog.e("App", "Workspace change failed", e)
                workspaceError.value = true
                throw e
            }
        }
    }

    internal fun claimRecording(activationId: String): WorkspaceHandoff.Lease<AppContainer>? {
        val container = activeWorkspace.value?.takeIf { it.activationId == activationId } ?: return null
        return handoff.acquire(container)
    }

    internal fun releaseRecording(lease: WorkspaceHandoff.Lease<AppContainer>) = handoff.release(lease)

    internal suspend fun <T> restoreLocalBackup(expected: AppContainer, restore: suspend () -> T): T = transition.withLock {
        check(expected.workspace == WorkspaceKey.Guest) { "Disconnect before restoring a backup to this device." }
        val lease = handoff.acquire(expected) ?: throw IOException("Finish recording before restoring a backup.")
        try {
            expected.network.invalidateConnection()
            expected.settings.beginRestore()
            expected.network.awaitConnectionWrites()
            expected.healthConnect.pauseForRestore {
                expected.intervalsBridge.pauseForRestore {
                    val result = restore()
                    expected.repository.invalidateAnalyticsCache()
                    expected.settings.finishRestore()
                    result
                }
            }
        } finally {
            handoff.release(lease)
        }
    }
}
