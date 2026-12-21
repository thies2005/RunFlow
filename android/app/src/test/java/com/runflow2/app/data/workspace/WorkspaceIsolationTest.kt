package com.runflow2.app.data.workspace

import android.app.Application
import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.runflow2.app.data.db.AppDatabase
import com.runflow2.app.data.db.ProfileEntity
import com.runflow2.app.data.db.SyncQueueEntity
import com.runflow2.app.data.net.Api
import com.runflow2.app.data.net.AuthResponse
import com.runflow2.app.data.net.AuthStore
import com.runflow2.app.data.net.NetworkClient
import com.runflow2.app.data.net.NetworkClientObserverRule
import com.runflow2.app.data.net.UserDto
import com.runflow2.app.data.repo.SettingsRepository
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import java.util.zip.ZipInputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [30])
class WorkspaceIsolationTest {
    @get:Rule val networkObservers = NetworkClientObserverRule()

    private val context: Context = ApplicationProvider.getApplicationContext()

    @Test
    fun invalidPersistedOriginTurnsOffConnectionAndAllowsOfflineStartup() = runBlocking {
        val controls = SettingsRepository(context)
        controls.configureConnection("https://runflow.example/invalid-subpath", enabled = true)

        assertEquals("", controls.restoreConnectionOrigin())
        assertFalse(controls.settingsOnce().connectionEnabled)
        assertEquals("", controls.settingsOnce().serverUrl)
    }

    @Test
    fun legacyGuestPresentationMigratesOnlyOnceWithoutCarryingConsentOrFtp() = runBlocking {
        val legacy = SettingsRepository(context)
        legacy.setUseImperial(true)
        legacy.setFtpWatts(280)
        legacy.setUploadPlansEnabled(true)
        val guest = SettingsRepository(context, WorkspaceKey.Guest.storageKey)

        guest.migrateGuestPresentationPreferences()
        assertTrue(guest.settingsOnce().useImperial)
        assertFalse(guest.settingsOnce().uploadPlansEnabled)
        assertEquals(0, guest.settingsOnce().ftpWatts)

        guest.setUseImperial(false)
        guest.migrateGuestPresentationPreferences()
        assertFalse(guest.settingsOnce().useImperial)
    }

    @Test
    fun profileConsentAndBothOutboxStatesStayInTheOriginAndAccountFile() = runBlocking {
        val a = WorkspaceKey.Account("https://runflow.example", "a")
        val b = WorkspaceKey.Account("https://runflow.example", "b")
        val otherOrigin = WorkspaceKey.Account("https://other.example", "a")
        val settingsA = SettingsRepository(context, a.storageKey)
        val name = "Synthetic athlete A"
        val pending = SyncQueueEntity(entityType = "workout_update", localId = "pending", payloadJson = "{}")
        val dead = pending.copy(localId = "needs-review", dead = true)
        val pendingId = withDatabase(a) { db ->
            db.profileDao().upsert(ProfileEntity(name = name, dirty = true))
            db.syncQueueDao().insert(dead)
            db.syncQueueDao().insert(pending)
        }
        settingsA.setAiSessionId("chat-a")
        settingsA.setHealthMetricsSyncEnabled(true)
        for (different in listOf(WorkspaceKey.Guest, b, otherOrigin)) {
            withDatabase(different) { db ->
                assertNull(db.profileDao().get())
                assertEquals(0, db.syncQueueDao().pendingCount())
                assertEquals(0, db.syncQueueDao().failedCount())
            }
            val settings = SettingsRepository(context, different.storageKey).settingsOnce()
            assertFalse(settings.healthMetricsSyncEnabled)
            assertEquals("", settings.aiSessionId)
        }
        withDatabase(WorkspaceKey.Account("RUNFLOW.EXAMPLE:443/", "a")) { db ->
            assertEquals(name, db.profileDao().get()?.name)
            assertEquals(pendingId, db.syncQueueDao().nextBatch(1).single().id)
            assertEquals(1, db.syncQueueDao().failedCount())
        }
        assertEquals("chat-a", settingsA.settingsOnce().aiSessionId)
        assertTrue(settingsA.settingsOnce().healthMetricsSyncEnabled)
    }

    @Test
    fun legacyArchiveKeepsTheOriginalAndJournalOutsideActiveWorkspaces() = runBlocking {
        val database = context.getDatabasePath("runflow.db")
        database.parentFile?.mkdirs()
        database.writeText("synthetic original")
        val journal = File(database.path + "-wal")
        journal.writeText("synthetic journal")
        val recovery = LegacyWorkspaceRecovery(context)
        assertTrue(recovery.available)
        withDatabase(WorkspaceKey.Guest) { assertNull(it.profileDao().get()) }
        val archive = ByteArrayOutputStream()
        recovery.export(archive)
        val files = mutableMapOf<String, String>()
        ZipInputStream(archive.toByteArray().inputStream()).use { input ->
            while (true) {
                val entry = input.nextEntry ?: break
                files[entry.name] = input.readBytes().decodeToString()
            }
        }
        assertEquals(mapOf(database.name to "synthetic original", journal.name to "synthetic journal"), files)
        assertEquals("synthetic original", database.readText())
        assertEquals("synthetic journal", journal.readText())
    }

    @Test
    fun retiredCallCannotReachTheNextOriginOrUseTheNextAccountsToken() = runBlocking {
        MockWebServer().use { serverA ->
            MockWebServer().use { serverB ->
                serverA.start()
                serverB.start()
                val originA = Api.normalizeServerUrl(serverA.url("/").toString())
                val originB = Api.normalizeServerUrl(serverB.url("/").toString())
                val settings = SettingsRepository(context)
                settings.configureConnection(originA, enabled = true)
                val authA = AuthStore(context, restoreOnInit = false)
                authA.saveSession(AuthResponse("access-a", "refresh-a", user = UserDto("a")), originA)
                val clientA = NetworkClient(authA, initialBaseUrl = originA, settings = settings,
                    scope = networkObservers.scope, serverUrlFlow = null, workspaceBound = true, workspaceUserId = "a")

                serverA.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
                val requestA = Request.Builder().url(serverA.url("/api/plans")).build()
                val pending = async(Dispatchers.IO) {
                    runCatching { clientA.okHttp.newCall(requestA).execute().close() }
                }
                try {
                    assertEquals("Bearer access-a", serverA.takeRequest(5, TimeUnit.SECONDS)?.getHeader("Authorization"))
                    clientA.retire()
                    authA.retire()
                    settings.configureConnection(originB, enabled = true)
                    val authB = AuthStore(context, restoreOnInit = false)
                    authB.saveSession(AuthResponse("access-b", "refresh-b", user = UserDto("b")), originB)
                    authA.clear()
                    assertTrue(pending.await().exceptionOrNull() is IOException)
                    assertThrows(IOException::class.java) { clientA.okHttp.newCall(requestA).execute().close() }

                    val restoredB = AuthStore(context, restoreOnInit = false)
                    restoredB.restoreSession()
                    assertEquals("b", restoredB.state.value.userId)
                    assertEquals(originB, restoredB.state.value.origin)
                    val clientB = NetworkClient(restoredB, initialBaseUrl = originB, settings = settings,
                        scope = networkObservers.scope, serverUrlFlow = null, workspaceBound = true, workspaceUserId = "b")
                    serverB.enqueue(MockResponse().setBody("ok"))
                    val requestB = Request.Builder().url(serverB.url("/api/plans")).build()
                    clientB.okHttp.newCall(requestB).execute().use { assertEquals(200, it.code) }
                    assertEquals("Bearer access-b", serverB.takeRequest(5, TimeUnit.SECONDS)?.getHeader("Authorization"))
                    assertEquals(1, serverA.requestCount)
                    clientB.retire()
                } finally {
                    clientA.retire()
                }
            }
        }
    }

    private suspend fun <T> withDatabase(key: WorkspaceKey, block: suspend (AppDatabase) -> T): T {
        val database = Room.databaseBuilder(context, AppDatabase::class.java, key.databaseName).build()
        return try {
            block(database)
        } finally {
            database.close()
        }
    }
}
