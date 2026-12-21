package com.runflow2.app.data.sync

import android.app.Application
import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.runflow2.app.data.db.AppDatabase
import com.runflow2.app.data.net.Api
import com.runflow2.app.data.net.AuthResponse
import com.runflow2.app.data.net.AuthStore
import com.runflow2.app.data.net.NetworkClient
import com.runflow2.app.data.net.NetworkClientObserverRule
import com.runflow2.app.data.net.ServerReadinessDto
import com.runflow2.app.data.net.UserDto
import com.runflow2.app.data.repo.RunFlowRepository
import com.runflow2.app.data.repo.SettingsRepository
import com.runflow2.app.data.workspace.WorkspaceKey
import java.time.LocalDate
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [30])
class ReadinessSyncIntegrationTest {
    @get:Rule val networkObservers = NetworkClientObserverRule()

    @Test
    fun `full sync still pulls after first push and preserves edits during acknowledgment`() = runBlocking<Unit> {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val server = MockWebServer().apply { start() }
        val origin = server.url("/").toString()
        val settings = SettingsRepository(context)
        settings.setServerUrl(origin)
        settings.setConnectionEnabled(true)
        settings.setHealthMetricsSyncEnabled(true)
        settings.setUploadExistingHealthEnabled(true)
        settings.setUploadPlansEnabled(false)
        settings.setUploadActivitiesEnabled(false)
        settings.setLastStravaTrigger(System.currentTimeMillis())
        val auth = AuthStore(context)
        auth.state.first { it.initialized }
        auth.saveSession(AuthResponse("test-token", "test-refresh", user = UserDto("account-a")))
        val client = NetworkClient(auth, settings = settings, scope = networkObservers.scope)
        val posted = CountDownLatch(1)
        val acknowledge = CountDownLatch(1)
        val db = Room.inMemoryDatabaseBuilder(context, AppDatabase::class.java).build()
        try {
            val repository = RunFlowRepository(db, db.activityDao(), db.goalDao(), db.workoutDao(),
                db.profileDao(), db.syncQueueDao(), db.planSnapshotDao(), db.dailyEntryDao(), auth, client, settings)
            val manager = SyncManager(db, client, auth, settings, repository)
            repository.onMutationCommitted = null

            val date = LocalDate.now().toString()
            val scope = WorkspaceKey.Account(origin, "account-a").storageKey
            val initial = serverDay(date, "v1", 420, 2)
            val canonical = AtomicReference(serverDay(date, "v2", 420, 4))
            val pulls = AtomicInteger()
            val posts = AtomicInteger()
            val lastPost = AtomicReference<RecordedRequest>()
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    return when (request.requestUrl?.encodedPath) {
                        "/api/mobile/v1/readiness/history" -> {
                            pulls.incrementAndGet()
                            MockResponse().setBody("[${canonical.get().wireJson()}]")
                        }
                        "/api/mobile/v1/readiness/daily" -> {
                            if (request.method == "GET") {
                                MockResponse().addHeader(READINESS_CONTRACT_HEADER, "1")
                                    .setBody(canonical.get().wireJson())
                            } else {
                                lastPost.set(request)
                                posts.incrementAndGet()
                                posted.countDown()
                                if (!acknowledge.await(10, TimeUnit.SECONDS)) return MockResponse().setResponseCode(500)
                                canonical.set(serverDay(date, "v3", 450, 4))
                                MockResponse().setBody(canonical.get().wireJson())
                            }
                        }
                        else -> MockResponse().setResponseCode(404)
                    }
                }
            }
            val dao = db.dailyEntryDao()
            dao.upsert(reconcileReadiness(scope, null, initial)!!.copy(sleepMinutes = 450, dirty = true))
            val first = async(Dispatchers.IO) { manager.syncNow("readiness regression") }
            assertTrue(posted.await(10, TimeUnit.SECONDS))
            val sent = dao.byDate(date)!!
            assertEquals(4, sent.stressLevel)
            dao.upsert(sent.copy(sleepMinutes = 480))
            acknowledge.countDown()
            first.await()
            assertEquals("v2", lastPost.get().getHeader("If-Match"))
            assertEquals(480, dao.byDate(date)!!.sleepMinutes)
            assertTrue(dao.byDate(date)!!.dirty)

            settings.setUploadExistingHealthEnabled(false)
            canonical.set(serverDay(date, "v4", 450, 6))
            manager.syncNow("later Web edits")
            assertEquals(2, pulls.get())
            assertEquals(1, posts.get())
            assertEquals(6, dao.byDate(date)!!.stressLevel)
            assertEquals(480, dao.byDate(date)!!.sleepMinutes)
            assertFalse(dao.byDate(date)!!.readinessSyncState()!!.conflict)
        } finally {
            acknowledge.countDown()
            client.retire()
            db.close()
            server.shutdown()
        }
    }

    private fun serverDay(date: String, etag: String, sleep: Int, stress: Int) = ServerReadinessDto(
        date = date,
        etag = etag,
        sleepJson = Api.json.parseToJsonElement("""{"totalDurationMinutes":$sleep}"""),
        subjectiveJson = Api.json.parseToJsonElement("""{"stressLevel":$stress}"""),
    )

    private fun ServerReadinessDto.wireJson() = Api.json.encodeToString(ServerReadinessDto.serializer(), this)
}
