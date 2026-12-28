package com.runflow2.app.data.sync

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.runflow2.app.data.db.*
import com.runflow2.app.data.net.*
import com.runflow2.app.data.intervals.IntervalsBridge
import com.runflow2.app.data.intervals.IntervalsCredentialStore
import com.runflow2.app.data.intervals.IntervalsDirectApi
import com.runflow2.app.data.intervals.IntervalsMapping
import com.runflow2.app.domain.plan.AdaptationMode
import com.runflow2.app.data.hasVerifiedDate
import com.runflow2.app.data.planStartDay
import com.runflow2.app.data.raceDay
import com.runflow2.app.data.scheduledDay
import com.runflow2.app.data.repo.RunFlowRepository
import com.runflow2.app.data.repo.SettingsRepository
import com.runflow2.app.data.repo.UploadResult
import com.runflow2.app.data.repo.WorkoutMoveResult
import com.runflow2.app.domain.model.RaceType
import com.runflow2.app.domain.plan.PlanSpec
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(application = android.app.Application::class, sdk = [30])
class OutboxRepairIntegrationTest {
    @get:Rule val networkObservers = NetworkClientObserverRule()

    private lateinit var context: Context
    private lateinit var db: AppDatabase
    private lateinit var settings: SettingsRepository
    private lateinit var auth: AuthStore
    private lateinit var client: NetworkClient
    private lateinit var repo: RunFlowRepository
    private lateinit var manager: SyncManager
    private lateinit var server: MockWebServer
    private val databaseName = "outbox-repair.db"

    @Before fun setUp() = runBlocking {
        context = ApplicationProvider.getApplicationContext()
        context.deleteDatabase(databaseName)
        server = MockWebServer().apply { start() }
        settings = SettingsRepository(context)
        settings.setServerUrl(server.url("/").toString())
        settings.setConnectionEnabled(true)
        settings.setUploadPlansEnabled(true)
        settings.setUploadExistingPlansEnabled(false)
        settings.setUploadActivitiesEnabled(true)
        settings.setUploadExistingActivitiesEnabled(true)
        settings.setHealthMetricsSyncEnabled(false)
        settings.setUploadCooldownUntil(0)
        settings.setGeneralReadCooldownUntil(0)
        settings.setDemoCleaned()
        auth = AuthStore(context)
        auth.state.first { it.initialized }
        auth.saveSession(AuthResponse("test-token", "test-refresh", user = UserDto("user1")))
        client = NetworkClient(auth, settings = settings, scope = networkObservers.scope)
        openDatabase()
    }

    private fun openDatabase() {
        db = Room.databaseBuilder(context, AppDatabase::class.java, databaseName).build()
        repo = RunFlowRepository(db, db.activityDao(), db.goalDao(), db.workoutDao(), db.profileDao(),
            db.syncQueueDao(), db.planSnapshotDao(), db.dailyEntryDao(), auth, client, settings)
        manager = SyncManager(db, client, auth, settings, repo)
        repo.onMutationCommitted = null // Each test explicitly drives the drain.
    }

    @After fun tearDown() {
        client.retire()
        db.close()
        server.shutdown()
        context.deleteDatabase(databaseName)
    }

    private fun goal() = GoalEntity("goal", "Existing plan", "FIVE_K", 1800000000000, null,
        30.0, 8, 4, 0, 7, 4, "2,5", 2, 45.0, true, 1, isLocalOnly = false)
    private fun workout(id: String = "local-workout", activityId: String? = null) = WorkoutEntity(
        id, "goal", 1800000000000, "EASY", "BASE", "Easy", 5.0, 360, 1800,
        activityId = activityId, dirty = true)
    private fun activity() = ActivityEntity(id = "local-activity", name = "Run", type = "RUN", startDate = 1000,
        distanceMeters = 5000.0, movingTimeSec = 1800, averageHr = null, maxHr = null,
        averageCadence = null, totalElevation = 0.0, calories = null, trimp = 0.0,
        trainingType = null, estimatedVdot = null, routeJson = null, lapsJson = null, dirty = true)
    private suspend fun queue(type: String, localId: String, payload: String) =
        db.syncQueueDao().insert(SyncQueueEntity(entityType = type, localId = localId, payloadJson = payload))
    private suspend fun seedCreatedWorkout(): Long {
        db.goalDao().upsert(goal())
        val w = workout()
        db.workoutDao().upsert(w)
        db.planSnapshotDao().insertSnapshot(PlanSnapshotEntity(goalId = "goal", createdAtEpochMs = 1, workoutsJson = "[]"))
        val create = queue(SyncManager.TYPE_WORKOUT_CREATE, w.id,
            Api.json.encodeToString(WorkoutCreatePayload.serializer(), w.toCreateWorkoutPayload("goal")))
        queue(SyncManager.TYPE_WORKOUT_UPDATE, w.id,
            Api.json.encodeToString(PatchWorkoutRequest.serializer(), w.toPatchRequest()))
        return create
    }
    private fun createdResponse() = MockResponse().setBody(
        """{"workout":{"id":"server-workout","scheduledDate":"2027-01-15","workoutType":"EASY"}}""")

    @Test fun `undo cancels never attempted create and all obsolete edits`() = runBlocking {
        seedCreatedWorkout()
        assertTrue(repo.undoLastEdit("goal"))
        assertNull(db.workoutDao().byId("local-workout"))
        assertEquals(0, db.syncQueueDao().pendingCount())
        assertEquals(0, server.requestCount)
    }

    @Test fun `undo after lost create response survives database reopen and reconciles remote deletion`() = runBlocking {
        val create = seedCreatedWorkout()
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        manager.pushPendingNow("lost response")
        val firstRequest = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertNotNull(db.syncQueueDao().pendingById(create)?.lastAttemptAt)
        db.close()
        openDatabase()
        assertTrue(repo.undoLastEdit("goal"))
        assertNotNull(db.syncQueueDao().pendingById(create))
        assertTrue(db.syncQueueDao().pendingFor(SyncManager.TYPE_WORKOUT_UPDATE, "local-workout").isEmpty())
        server.enqueue(createdResponse())
        server.enqueue(MockResponse().setResponseCode(204))
        manager.pushPendingNow("reconcile after restart")
        val replay = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals(firstRequest.getHeader("Idempotency-Key"), replay.getHeader("Idempotency-Key"))
        val delete = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("DELETE", delete.method)
        assertEquals("/api/plan-advanced/goal/workouts/server-workout", delete.path)
        assertEquals(0, db.syncQueueDao().pendingCount())
        assertTrue(db.workoutDao().forGoal("goal").isEmpty())
    }

    @Test fun `undo during create retains attempted row until response deletes remote workout`() = runBlocking {
        val create = seedCreatedWorkout()
        server.enqueue(createdResponse().setBodyDelay(500, TimeUnit.MILLISECONDS))
        server.enqueue(MockResponse().setResponseCode(204))
        val pushing = async(Dispatchers.IO) { manager.pushPendingNow("in flight") }
        assertNotNull(server.takeRequest(5, TimeUnit.SECONDS))
        assertTrue(repo.undoLastEdit("goal"))
        assertNotNull(db.syncQueueDao().pendingById(create))
        pushing.await()
        assertEquals("DELETE", server.takeRequest(5, TimeUnit.SECONDS)!!.method)
        assertEquals(0, db.syncQueueDao().pendingCount())
    }

    private suspend fun seedLinkedUpdate(id: String = "linked"): Long {
        val w = workout(id, "local-activity")
        db.workoutDao().upsert(w)
        return queue(SyncManager.TYPE_WORKOUT_UPDATE, id,
            Api.json.encodeToString(PatchWorkoutRequest.serializer(), w.toPatchRequest()))
    }
    private suspend fun seedActivityCreate() {
        val a = activity()
        db.activityDao().upsert(a)
        queue(SyncManager.TYPE_ACTIVITY_CREATE, a.id,
            Api.json.encodeToString(CreateActivityRequest.serializer(), a.toCreateRequest()))
    }

    @Test fun `lost create retries the same key across restart and follows with the latest edit`() = runBlocking {
        seedActivityCreate()
        repo.updateActivityDetails("local-activity", "Before")
        server.enqueue(MockResponse().setResponseCode(503))
        manager.pushPendingNow("uncertain")
        val first = server.takeRequest(5, TimeUnit.SECONDS)!!
        val key = first.getHeader("Idempotency-Key")
        assertNotNull(key)
        val body = first.body.readUtf8()
        assertTrue(body.contains("Before"))
        db.close()
        openDatabase()
        repo.updateActivityDetails("local-activity", "After")
        server.enqueue(MockResponse().setBody("""{"activity":{"id":"remote","name":"Before"}}"""))
        server.enqueue(MockResponse().setBody("""{"activity":{"id":"remote","name":"After"}}"""))
        manager.pushPendingNow("replay")
        val replay = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals(key, replay.getHeader("Idempotency-Key"))
        assertEquals(body, replay.body.readUtf8())
        val patch = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertTrue(patch.path!!.endsWith("/remote"))
        assertTrue(patch.body.readUtf8().contains("After"))
        assertEquals("After", db.activityDao().byServerId("remote")!!.name)
        assertEquals(0, db.syncQueueDao().pendingCount())
    }

    @Test fun `in flight deletion cancels by key without resurrecting a row`() = runBlocking {
        seedActivityCreate()
        val pending = async(Dispatchers.IO) { manager.pushPendingNow("upload") }
        val post = server.takeRequest(5, TimeUnit.SECONDS)!!
        repo.deleteActivity("local-activity")
        server.enqueue(MockResponse().setBody("""{"activity":{"id":"remote"}}"""))
        server.enqueue(MockResponse().setResponseCode(204))
        pending.await()
        manager.pushPendingNow("cancel")
        val cancel = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("DELETE", cancel.method)
        assertNotNull(post.getHeader("Idempotency-Key"))
        assertEquals(post.getHeader("Idempotency-Key"), cancel.getHeader("Idempotency-Key"))
        assertTrue(db.activityDao().all().isEmpty())
        assertEquals(0, db.syncQueueDao().pendingCount())
    }

    @Test fun `recent delete proceeds without history and disabled create cannot replay`() = runBlocking {
        seedActivityCreate()
        settings.setUploadActivitiesEnabled(false)
        repo.deleteActivity("local-activity")
        assertEquals(0, db.syncQueueDao().pendingCount())
        settings.setUploadActivitiesEnabled(true)
        settings.setUploadExistingActivitiesEnabled(false)
        val start = settings.settingsOnce().uploadActivitiesConsentSince + 1
        db.activityDao().upsert(activity().copy(serverId = "known", startDate = start))
        repo.deleteActivity("local-activity")
        server.enqueue(MockResponse().setResponseCode(204))
        manager.pushPendingNow("recent")
        assertEquals("/api/mobile/v1/activities/known", server.takeRequest(5, TimeUnit.SECONDS)!!.path)
        assertEquals(0, db.syncQueueDao().pendingCount())
    }

    @Test fun `concurrent indoor imports resolve to one recording`() = runBlocking {
        val ride = activity().copy(type = "RIDE", distanceMeters = 0.0)
        val first = async(Dispatchers.IO) { repo.importActivityIfNew(ride.copy(hcRecordId = "hc")) }
        val second = async(Dispatchers.IO) { repo.importActivityIfNew(ride.copy(id = "two",
            type = "VIRTUAL_RIDE", intervalsActivityId = "icu", startDate = ride.startDate + 180000)) }
        assertNotEquals(first.await(), second.await())
        assertEquals(1, db.activityDao().all().size)
    }

    @Test fun `activity create beyond full valid batch is prioritized before linked patch`() = runBlocking {
        seedLinkedUpdate()
        repeat(100) { queue(SyncManager.TYPE_WORKOUT_DELETE, "old-$it", """{"goalId":"goal"}""") }
        seedActivityCreate()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest) = when (request.method) {
                "POST" -> MockResponse().setBody("""{"activity":{"id":"server-activity"}}""")
                "PATCH" -> MockResponse().setBody("""{"id":"linked"}""")
                else -> MockResponse().setResponseCode(204)
            }
        }
        manager.pushPendingNow("dependency after batch")
        assertEquals("POST", server.takeRequest(5, TimeUnit.SECONDS)!!.method)
        val patch = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("PATCH", patch.method)
        assertTrue(patch.body.readUtf8().contains("server-activity"))
        assertFalse(db.workoutDao().byId("linked")!!.dirty)
        assertEquals(2, db.syncQueueDao().pendingCount()) // 100 actual sends, no unbounded drain.
        manager.pushPendingNow("rest of batch")
        assertEquals(0, db.syncQueueDao().pendingCount())
    }

    @Test fun `linked update for local-only or upload-disabled activity omits linkedActivityId and syncs`() = runBlocking {
        settings.setUploadActivitiesEnabled(false)
        db.activityDao().upsert(activity())
        seedLinkedUpdate("linked-local")
        server.enqueue(MockResponse().setBody("""{"id":"linked-local"}"""))
        manager.pushPendingNow("local-only linked activity")
        val patch = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("PATCH", patch.method)
        val body = Api.json.parseToJsonElement(patch.body.readUtf8()).jsonObject
        assertFalse("linkedActivityId" in body)
        assertEquals(0, db.syncQueueDao().pendingCount())
        assertFalse(db.workoutDao().byId("linked-local")!!.dirty)
        assertEquals("local-activity", db.workoutDao().byId("linked-local")!!.activityId)
    }

    @Test fun `permanently failed activity does not deadlock linked workout update`() = runBlocking {
        seedLinkedUpdate()
        seedActivityCreate()
        server.enqueue(MockResponse().setResponseCode(422))
        server.enqueue(MockResponse().setBody("""{"id":"linked"}"""))
        manager.pushPendingNow("invalid activity")
        assertEquals(1, db.syncQueueDao().failedCount())
        assertEquals("POST", server.takeRequest(5, TimeUnit.SECONDS)!!.method)
        val patch = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("PATCH", patch.method)
        assertFalse("linkedActivityId" in Api.json.parseToJsonElement(patch.body.readUtf8()).jsonObject)
        assertEquals(0, db.syncQueueDao().pendingCount())
    }

    @Test fun `real transport failure marks retryable without burning retry budget and stops the drain`() = runBlocking {
        seedLinkedUpdate()
        seedActivityCreate()
        queue(SyncManager.TYPE_WORKOUT_DELETE, "other", """{"goalId":"goal"}""")
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        val result = manager.pushPendingNow("offline")
        assertTrue(result.retryable)
        assertEquals(1, server.requestCount)
        assertEquals(0, db.syncQueueDao().pendingFor(SyncManager.TYPE_ACTIVITY_CREATE, "local-activity").single().retryCount)
        assertEquals(0, db.syncQueueDao().pendingFor(SyncManager.TYPE_WORKOUT_UPDATE, "linked").single().retryCount)
    }

    @Test fun `a later edit preserves a queued adaptation clear until the server responds`() = runBlocking {
        db.goalDao().upsert(goal())
        val adapted = workout().copy(adaptationType = "RESCHEDULE", isCompleted = true)
        db.workoutDao().upsert(adapted)
        repo.uncompleteWorkout(adapted.id)
        val cleared = db.workoutDao().byId(adapted.id)!!
        repo.saveWorkout(cleared.copy(description = "Updated offline"))

        server.enqueue(MockResponse().setBody("""{"id":"${adapted.id}","scheduledDate":"2027-01-15","workoutType":"EASY","adaptationType":null}"""))
        manager.pushPendingNow("adaptation clear then edit")
        val request = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("PATCH", request.method)
        val body = Api.json.parseToJsonElement(request.body.readUtf8()).jsonObject
        assertEquals(JsonNull, body["adaptationType"])
        assertEquals(0, db.syncQueueDao().pendingCount())
    }

    @Test fun `FTP uses one durable full profile patch and guest remains local`() = runBlocking {
        db.profileDao().upsert(ProfileEntity(name = "Athlete"))
        repo.setPrimaryLoadMetric("DUAL")
        repo.updateCyclingFtp(260, false)
        repo.updateCyclingFtp(275, true)
        assertEquals(0, server.requestCount)
        val row = db.syncQueueDao().pendingFor(SyncManager.TYPE_PROFILE_UPDATE, "1").single()
        val body = Api.json.decodeFromString(UpdateProfileRequest.serializer(), row.payloadJson)
        assertEquals(275, body.ftpWatts)
        assertEquals(true, body.autoEstimateFtp)
        assertEquals("DUAL", body.primaryLoadMetric)
        server.enqueue(MockResponse().setBody("""{"user":{"id":"user1"}}"""))
        manager.pushPendingNow("FTP")
        assertEquals(1, server.requestCount)
        assertEquals(0, db.syncQueueDao().pendingCount())
        assertFalse(db.profileDao().get()!!.dirty)
        auth.clear()
        repo.updateCyclingFtp(240, false)
        assertEquals(240, settings.settingsOnce().ftpWatts)
        assertFalse(settings.settingsOnce().autoEstimateFtp)
        assertEquals(0, db.syncQueueDao().pendingCount())
        assertEquals(1, server.requestCount)
    }

    @Test fun `attempted FTP is retained and settles before newer profile patch`() = runBlocking {
        db.profileDao().upsert(ProfileEntity(name = "Athlete"))
        repo.updateCyclingFtp(250, false)
        val first = db.syncQueueDao().nextBatch(1).single()
        db.syncQueueDao().markAttemptStarted(first.id, 100)
        repo.updateCyclingFtp(270, true)
        repo.updateCyclingFtp(280, false)
        assertEquals(2, db.syncQueueDao().pendingCount())
        server.enqueue(MockResponse().setResponseCode(503))
        manager.pushPendingNow("older failed")
        assertEquals(1, server.requestCount)
        assertTrue(db.profileDao().get()!!.dirty)
        repeat(2) { server.enqueue(MockResponse().setBody("""{"user":{"id":"user1"}}""")) }
        manager.pushPendingNow("retry ordered")
        assertEquals(3, server.requestCount)
        assertEquals(0, db.syncQueueDao().pendingCount())
        assertEquals(280, settings.settingsOnce().ftpWatts)
    }

    @Test fun `manual VDOT survives reopen and PATCH round trip including explicit clear`() = runBlocking {
        val manual = ProfileEntity(name = "Athlete", manualVdot = 55.25, autoEstimateVdot = false)
        repo.saveProfile(manual)
        repo.updateCyclingFtp(250, true)
        db.close()
        openDatabase()
        assertEquals(55.25, repo.analytics().effectiveVdot, 0.0)
        server.enqueue(MockResponse().setBody("""{"user":{"id":"user1"}}"""))
        manager.pushPendingNow("manual")
        val request = server.takeRequest()
        assertEquals("PATCH", request.method)
        val patch = Api.json.parseToJsonElement(request.body.readUtf8()).jsonObject
        val pulled = Api.json.decodeFromString(UserDto.serializer(), """{"id":"user1","manualVdot":${patch["manualVdot"]},"autoEstimateVdot":${patch["autoEstimateVdot"]}}""")
            .applyTo(ProfileEntity())
        assertFalse(pulled.autoEstimateVdot)
        assertEquals(manual.manualVdot, pulled.manualVdot)
        assertFalse(repo.profileOnce().dirty)
        repo.saveProfile(manual.copy(manualVdot = null, autoEstimateVdot = true))
        val queued = db.syncQueueDao().nextBatch(1).single()
        assertEquals(JsonNull, Api.json.parseToJsonElement(queued.payloadJson).jsonObject["manualVdot"])
        server.enqueue(MockResponse().setBody("""{"user":{"id":"user1"}}"""))
        manager.pushPendingNow("clear")
        val cleared = Api.json.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject
        assertEquals(JsonNull, cleared["manualVdot"])
        assertEquals("true", cleared["autoEstimateVdot"].toString())
        assertNull(cleared["birthDate"])
        val user = Api.json.decodeFromString(UserDto.serializer(), """{"id":"user1","manualVdot":null,"autoEstimateVdot":true}""")
        assertNull(user.applyTo(manual).manualVdot)
        assertTrue(user.applyTo(manual).autoEstimateVdot)
        assertFalse(UpdateProfileRequest(name = "legacy").toPatchJson().containsKey("manualVdot"))
    }

    @Test fun `unrelated profile edits omit VDOT keys while coalescing preserves explicit VDOT edits`() = runBlocking {
        db.profileDao().upsert(ProfileEntity(name = "Athlete", weightKg = 70.0))
        repo.updateCyclingFtp(265, false)
        server.enqueue(MockResponse().setBody("""{"user":{"id":"user1"}}"""))
        manager.pushPendingNow("unrelated ftp")
        val ftpPatch = Api.json.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject
        assertFalse(ftpPatch.containsKey("manualVdot"))
        assertFalse(ftpPatch.containsKey("autoEstimateVdot"))
        assertFalse(ftpPatch.containsKey("vdotCorrectionFactor"))

        val base = repo.profileOnce()
        repo.saveProfile(base.copy(weightKg = 71.5))
        server.enqueue(MockResponse().setBody("""{"user":{"id":"user1"}}"""))
        manager.pushPendingNow("unrelated weight")
        val weightPatch = Api.json.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject
        assertFalse(weightPatch.containsKey("manualVdot"))
        assertFalse(weightPatch.containsKey("autoEstimateVdot"))
        assertFalse(weightPatch.containsKey("vdotCorrectionFactor"))

        val manual = repo.profileOnce().copy(manualVdot = 53.0, autoEstimateVdot = false)
        repo.saveProfile(manual)
        server.enqueue(MockResponse().setBody("""{"user":{"id":"user1"}}"""))
        manager.pushPendingNow("set manual")
        server.takeRequest()

        // Explicit clear followed by an unrelated edit before sync must keep manualVdot: null
        repo.saveProfile(repo.profileOnce().copy(manualVdot = null, autoEstimateVdot = true))
        repo.setPrimaryLoadMetric("TRIMP")
        server.enqueue(MockResponse().setBody("""{"user":{"id":"user1"}}"""))
        manager.pushPendingNow("coalesced clear")
        val coalesced = Api.json.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject
        assertEquals(JsonNull, coalesced["manualVdot"])
        assertEquals("true", coalesced["autoEstimateVdot"].toString())
        assertEquals("TRIMP", coalesced["primaryLoadMetric"]?.jsonPrimitive?.content)
    }

    @Test fun `cached server training inputs respect profile edits and offline plans`() = runBlocking {
        db.profileDao().upsert(ProfileEntity(name = "Athlete"))
        server.enqueue(MockResponse().setBody("""{"bestEffortVdot":51.1,"autoEstimatedVdot":51.1,
            "vdotSource":"AUTO_BEST_EFFORT","manualVdot":null,"autoEstimateVdot":true,
            "vdotCorrectionFactor":1.0,"aerobicVo2max":43.5,"computedAt":"${java.time.Instant.now()}"}"""))
        repo.refreshServerMetrics().getOrThrow()
        server.takeRequest()
        assertEquals(51.1, repo.analytics().effectiveVdot, 0.0)
        repo.saveProfile(repo.profileOnce().copy(manualVdot = 57.8, autoEstimateVdot = false))
        assertEquals(57.8, repo.analytics().effectiveVdot, 0.0)
        assertEquals(43.5, repo.analytics().aerobicVo2max!!, 0.0)
        val goalId = repo.createPlanOffline(spec())
        assertEquals(57.8, repo.goal(goalId)!!.vdotAtCreation!!, 0.0)
        repo.saveProfile(repo.profileOnce().copy(autoEstimateVdot = true, vdotCorrection = 1.15))
        assertEquals(57.8, repo.analytics().effectiveVdot, 0.0)
        settings.clearServerMetrics()
        Unit
    }

    private fun spec() = PlanSpec("New plan", RaceType.FIVE_K, LocalDate.of(2027, 3, 1),
        LocalDate.of(2027, 1, 4), weeklyKm = 30.0, runsPerWeek = 4, longRunKm = 10.0, vdot = 45.0)

    @Test fun `connected plan creation stores the server prescription and never duplicates an uncertain POST`() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"goal":{"id":"web","isActive":true,"workouts":[
            {"id":"web-run","scheduledDate":"2027-01-05","workoutType":"TEMPO","targetDistance":6000}]}}"""))
        assertEquals("web", repo.createPlan(spec().copy(ftpWatts = 242, ridesPerWeek = 1)))
        val request = server.takeRequest()
        assertEquals("/api/plans", request.path)
        val sent = Api.json.decodeFromString(CreatePlanRequest.serializer(), request.body.readUtf8())
        assertEquals(45.0, sent.baselineVdot!!, 0.001)
        assertEquals(242, sent.baselineFtpWatts)
        assertFalse(repo.goal("web")!!.isLocalOnly)
        assertEquals(6.0, repo.workout("web-run")!!.targetDistanceKm!!, 0.001)
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        assertTrue(runCatching { repo.createPlan(spec()) }.isFailure)
        assertEquals(listOf("web"), db.goalDao().observeAll().first().map { it.id })
    }

    @Test fun `paused or nonconsenting plan creation uses the port without network traffic`() = runBlocking {
        settings.setUploadPlansEnabled(false)
        assertTrue(repo.goal(repo.createPlan(spec()))!!.isLocalOnly)
        settings.setUploadPlansEnabled(true)
        settings.setConnectionEnabled(false)
        assertTrue(repo.goal(repo.createPlan(spec()))!!.isLocalOnly)
        assertEquals(0, server.requestCount)
    }

    @Test fun `readiness move saves the displayed open Wednesday and rejects a stale Tuesday`() = runBlocking {
        val today = LocalDate.of(2027, 1, 4)
        db.goalDao().upsert(goal())
        val w = workout().copy(scheduledDateLocal = today.toString(), workoutType = "INTERVALS", dirty = false)
        db.workoutDao().upsertAll(listOf(w, workout("easy").copy(scheduledDateLocal = "2027-01-05")))
        assertFalse(repo.applyWorkoutAdaptation(w.id, AdaptationMode.RESCHEDULE, today.plusDays(1), today))
        assertTrue(db.planSnapshotDao().latestForGoal(w.goalId, 1).isEmpty())
        assertTrue(repo.applyWorkoutAdaptation(w.id, AdaptationMode.RESCHEDULE, today.plusDays(2), today))
        assertEquals("2027-01-06", repo.workout(w.id)!!.scheduledDateLocal)
        val patch = db.syncQueueDao().pendingFor(SyncManager.TYPE_WORKOUT_UPDATE, w.id).single()
        assertEquals("2027-01-06", Api.json.decodeFromString(PatchWorkoutRequest.serializer(), patch.payloadJson).scheduledDate)
    }

    @Test fun `generated repeats survive Room and the plan import wire format`() = runBlocking {
        val plan = repo.createPlanOffline(spec())
        val rows = db.workoutDao().forGoal(plan).filter { it.structuredStepsJson != null }
        assertTrue(rows.isNotEmpty())
        for (row in rows) {
            val payload = row.toImportWorkoutRequest(0).structuredSteps!!.jsonObject
            assertEquals("2", payload["version"].toString())
            assertEquals("\"engine\"", payload["source"].toString())
        }
        val interval = rows.first { it.structuredStepsJson!!.contains("\"times\"") }
        assertTrue(interval.structuredStepsJson!!.contains("\"kind\":\"repeat\""))
        assertTrue(IntervalsMapping.buildEventPayload(interval).description.lines().size > 1)
    }

    @Test fun `proxy rejects unsynced or local prescriptions before sending an ID`() = runBlocking {
        val bridge = IntervalsBridge(auth, settings, client, repo, IntervalsCredentialStore(context, "proxy"))
        assertTrue(runCatching { bridge.pushUpcoming() }.exceptionOrNull() is IllegalStateException)
        val w = workout().copy(revision = 8)
        db.goalDao().upsert(goal())
        db.workoutDao().upsert(w)
        assertTrue(runCatching { bridge.pushSingleWorkout(w) }.exceptionOrNull() is IllegalStateException)
        assertTrue(runCatching { bridge.pushUpcoming() }.exceptionOrNull() is IllegalStateException)
        val clean = w.copy(dirty = false)
        db.goalDao().upsert(goal().copy(isLocalOnly = true))
        db.workoutDao().upsert(clean)
        assertTrue(runCatching { bridge.pushSingleWorkout(clean) }.exceptionOrNull() is IllegalStateException)
        assertEquals(0, server.requestCount)
        db.goalDao().upsert(goal())
        server.enqueue(MockResponse().setBody("""{"pushed":1,"externalEventId":"event"}"""))
        assertEquals(1, bridge.pushSingleWorkout(clean).pushed)
        assertEquals(8, Api.json.decodeFromString(PushIntervalsRequest.serializer(), server.takeRequest().body.readUtf8()).expectedWorkoutRevision)
        db.goalDao().upsert(goal().copy(planRevision = 10))
        server.enqueue(MockResponse().setBody("""{"pushed":1}"""))
        assertEquals(1, bridge.pushUpcoming().pushed)
        val bulk = Api.json.decodeFromString(PushIntervalsRequest.serializer(), server.takeRequest().body.readUtf8())
        assertEquals("goal", bulk.goalId)
        assertEquals(10, bulk.expectedPlanRevision)
    }

    @Test fun `direct wellness outage does not lose successful activity pull`() = runBlocking {
        auth.clear()
        val credentials = IntervalsCredentialStore(context, "guest")
        credentials.saveConnection("i123", "test-key", null)
        val bridge = IntervalsBridge(auth, settings, client, repo, credentials, IntervalsDirectApi.create(server.url("/").toString()))
        server.enqueue(MockResponse().setBody("""[{"id":"i99","type":"Run","start_date":"2026-12-10T07:00:00Z",
            "distance":10000,"moving_time":3000}]"""))
        server.enqueue(MockResponse().setResponseCode(503))
        assertTrue(runCatching { bridge.syncRecent() }.exceptionOrNull() is retrofit2.HttpException)
        assertNotNull(db.activityDao().byIntervalsActivityId("i99"))
        assertNull(credentials.state().lastSyncAt)
    }

    @Test fun `offline plan workout write failure rolls back new goal and prior activation`() = runBlocking {
        db.goalDao().upsert(goal())
        db.openHelper.writableDatabase.execSQL("CREATE TRIGGER reject_workout BEFORE INSERT ON workouts BEGIN SELECT RAISE(ABORT, 'fixture failure'); END")
        assertTrue(runCatching { repo.createPlanOffline(spec()) }.isFailure)
        assertEquals(listOf(goal()), db.goalDao().observeAll().first())
        assertTrue(db.workoutDao().forGoal("goal").isEmpty())
        db.openHelper.writableDatabase.execSQL("DROP TRIGGER reject_workout")
        val created = repo.createPlanOffline(spec())
        assertFalse(db.goalDao().byId("goal")!!.isActive)
        assertTrue(db.goalDao().byId(created)!!.isActive)
        assertTrue(db.workoutDao().forGoal(created).isNotEmpty())
    }

    @Test fun `invalid generated plan leaves previous plan untouched`() = runBlocking {
        db.goalDao().upsert(goal())
        assertTrue(runCatching { repo.createPlanOffline(spec().copy(weeklyKm = Double.NaN)) }.isFailure)
        assertEquals(listOf(goal()), db.goalDao().observeAll().first())
    }

    @Test fun `offline planning accepts duration based riding without a pace target`() = runBlocking {
        val created = repo.createPlanOffline(
            spec().copy(raceType = RaceType.NONE, runsPerWeek = 0, ridesPerWeek = 3),
        )
        assertTrue(db.workoutDao().forGoal(created).any {
            it.sport == "RIDE" && (it.targetDurationSec ?: 0) > 0 && it.targetPaceSecPerKm == 0
        })
    }

    // ---- an explicit unlink releases the edits waiting on a consent-blocked link ----

    @Test fun `unlink supersedes never attempted workout updates and sends explicit null linkedActivityId`() = runBlocking {
        settings.setUploadActivitiesEnabled(false)
        db.goalDao().upsert(goal())
        db.activityDao().upsert(activity())
        db.workoutDao().upsert(workout(activityId = "local-activity"))
        val day = com.runflow2.app.core.util.Format.localDate(1800000000000L)
        repo.completeWorkoutWithActivity("local-workout", "local-activity")
        repo.shiftWorkoutDate("local-workout", 1)
        assertEquals(1, db.syncQueueDao().pendingCount())

        repo.completeWorkoutWithActivity("local-workout", null)
        val replacement = db.syncQueueDao().pendingFor(SyncManager.TYPE_WORKOUT_UPDATE, "local-workout").single()
        val request = Api.json.decodeFromString(PatchWorkoutRequest.serializer(), replacement.payloadJson)
        assertNull(request.linkedActivityId)
        // the schedule change only the superseded rows knew still travels
        assertEquals(day.plusDays(1).toString(), request.scheduledDate)
        val workout = db.workoutDao().byId("local-workout")!!
        assertTrue(workout.isCompleted)
        assertNull(workout.activityId)

        server.enqueue(MockResponse().setBody("""{"id":"local-workout","scheduledDate":"${day.plusDays(1)}"}"""))
        manager.pushPendingNow("unlinked")
        val patch = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("PATCH", patch.method)
        assertEquals(JsonNull, Api.json.parseToJsonElement(patch.body.readUtf8()).jsonObject["linkedActivityId"])
        assertEquals(0, db.syncQueueDao().pendingCount())
        assertFalse(db.workoutDao().byId("local-workout")!!.dirty)
    }

    @Test fun `unlink keeps a link edit that already reached the server`() = runBlocking {
        db.goalDao().upsert(goal())
        val linked = workout(activityId = "local-activity")
        db.workoutDao().upsert(linked)
        val attempted = queue(SyncManager.TYPE_WORKOUT_UPDATE, linked.id,
            Api.json.encodeToString(PatchWorkoutRequest.serializer(), linked.toPatchRequest("remote-activity")))
        db.syncQueueDao().markAttemptStarted(attempted, 100)
        repo.uncompleteWorkout(linked.id)
        val rows = db.syncQueueDao().pendingFor(SyncManager.TYPE_WORKOUT_UPDATE, linked.id)
        assertEquals(2, rows.size)
        assertEquals(100L, rows.single { it.id == attempted }.lastAttemptAt)
        val replacement = rows.single { it.id != attempted }
        // behind the first: its answer has to settle before the unlink is applied
        assertTrue(replacement.id > attempted)
        assertNull(Api.json.decodeFromString(PatchWorkoutRequest.serializer(), replacement.payloadJson).linkedActivityId)
    }

    // ---- a plan that requires revisions refuses revisionless writes ----

    @Test fun `revisionless edit on a plan that requires revisions is kept for review`() = runBlocking {
        db.goalDao().upsert(goal().copy(requireWorkoutRevisions = true))
        db.workoutDao().upsert(workout())
        repo.saveWorkout(workout().copy(description = "Edited offline"))
        server.enqueue(MockResponse().setResponseCode(428)
            .setBody("""{"error":"REVISION_REQUIRED","resolution":"UPDATE_CLIENT_AND_REVIEW"}"""))
        manager.pushPendingNow("strict plan")
        assertEquals("PATCH", server.takeRequest(5, TimeUnit.SECONDS)!!.method)
        val queue = db.syncQueueDao()
        assertEquals(0, queue.pendingCount())
        // kept, not discarded: still readable, with what it was and why it stopped
        val kept = queue.allForType(SyncManager.TYPE_REVISION_REQUIRED).single()
        val request = kept.revisionRequiredRequest()!!
        assertEquals(SyncManager.TYPE_WORKOUT_UPDATE, request.originalType)
        assertEquals(428, request.code)
        assertEquals("REVISION_REQUIRED", request.error)
        assertTrue(request.payload.contains("Edited offline"))
        assertEquals(1, queue.failedCount())
        // the edit itself stays on the device and stays listed for its plan
        val workout = db.workoutDao().byId("local-workout")!!
        assertEquals("Edited offline", workout.description)
        assertTrue(workout.dirty)
        val listed = async { repo.revisionRequiredEdits("goal").first() }
        val elsewhere = async { repo.revisionRequiredEdits("another-plan").first() }
        delay(300) // let both flows observe before the table changes
        queue.insert(SyncQueueEntity(entityType = "probe", localId = "probe", payloadJson = "{}", dead = true))
        val edit = withTimeout(10_000) { listed.await() }.single()
        assertEquals("Workout edit", edit.action)
        assertEquals("Edited offline", edit.subject)
        assertTrue(withTimeout(10_000) { elsewhere.await() }.isEmpty())
        assertTrue(manager.status.value.lastMessage!!.contains("needs review"))
        // later syncs leave it alone instead of sending it again
        manager.pushPendingNow("nothing to resend")
        assertEquals(1, server.requestCount)
    }

    @Test fun `create requiring revision retains dirty workout and stops dependent edits`() = runBlocking {
        seedCreatedWorkout()
        server.enqueue(MockResponse().setResponseCode(428))
        manager.pushPendingNow("create refused")
        assertTrue(db.workoutDao().byId("local-workout")!!.dirty)
        assertEquals(0, db.syncQueueDao().pendingCount())
        assertEquals(1, server.requestCount)
        assertEquals(SyncManager.TYPE_WORKOUT_CREATE,
            db.syncQueueDao().allForType(SyncManager.TYPE_REVISION_REQUIRED).single().revisionRequiredRequest()!!.originalType)
    }

    @Test fun `missing local create without deletion intent never issues a delete`() = runBlocking {
        seedCreatedWorkout()
        db.syncQueueDao().deletePendingFor(SyncManager.TYPE_WORKOUT_UPDATE, "local-workout")
        db.workoutDao().delete("local-workout")
        server.enqueue(createdResponse())
        server.enqueue(MockResponse().setResponseCode(204))
        manager.pushPendingNow("missing local row")
        assertEquals(1, server.requestCount)
        assertEquals(0, db.syncQueueDao().pendingCount())
    }

    @Test fun `field replay freezes linked id and enqueue revisions and keeps conflict dirty`() = runBlocking {
        val original = goal().copy(requireWorkoutRevisions = true, planRevision = 3)
        db.goalDao().upsert(original)
        db.activityDao().upsert(activity().copy(serverId = null))
        db.workoutDao().upsert(workout().copy(revision = 2))
        repo.saveWorkout(workout(activityId = "local-activity").copy(description = "Local edit", isCompleted = true))
        db.activityDao().upsert(activity().copy(serverId = "first"))
        db.goalDao().upsert(original.copy(planRevision = 7))
        server.enqueue(MockResponse().setResponseCode(503))
        manager.pushPendingNow("first try")
        val first = server.takeRequest(5, TimeUnit.SECONDS)!!
        val body = first.body.readUtf8()
        val patch = Api.json.decodeFromString(PatchWorkoutRequest.serializer(), body)
        assertEquals(3, patch.expectedPlanRevision)
        assertEquals(2, patch.expectedWorkoutRevision)
        assertEquals("first", patch.linkedActivityId)
        db.activityDao().upsert(activity().copy(serverId = "second"))
        db.goalDao().upsert(original.copy(planRevision = 10))
        server.enqueue(MockResponse().setResponseCode(409))
        manager.pushPendingNow("replay")
        val second = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals(body, second.body.readUtf8())
        assertNotNull(first.getHeader("Idempotency-Key"))
        assertEquals(first.getHeader("Idempotency-Key"), second.getHeader("Idempotency-Key"))
        assertTrue(db.workoutDao().byId("local-workout")!!.dirty)
        assertEquals(409, db.syncQueueDao().allForType(SyncManager.TYPE_REVISION_REQUIRED).single().revisionRequiredRequest()!!.code)
    }

    @Test fun `own acknowledged patch advances only the next unsent edit`() = runBlocking {
        db.goalDao().upsert(goal().copy(requireWorkoutRevisions = true, planRevision = 3))
        db.workoutDao().upsert(workout().copy(revision = 2))
        repo.saveWorkout(workout().copy(description = "First"))
        server.enqueue(MockResponse().setResponseCode(503))
        manager.pushPendingNow("retry later")
        server.takeRequest(5, TimeUnit.SECONDS)!!
        repo.saveWorkout(workout().copy(description = "Second"))
        server.enqueue(MockResponse().setBody("""{"id":"local-workout","planRevision":4,"revision":3}"""))
        server.enqueue(MockResponse().setBody("""{"id":"local-workout","planRevision":5,"revision":4}"""))
        manager.pushPendingNow("settle both")
        server.takeRequest(5, TimeUnit.SECONDS)!!
        val sent = server.takeRequest(5, TimeUnit.SECONDS)!!.body.readUtf8()
        val patch = Api.json.decodeFromString(PatchWorkoutRequest.serializer(), sent)
        assertEquals("Second", patch.description)
        assertEquals(4, patch.expectedPlanRevision)
        assertEquals(3, patch.expectedWorkoutRevision)
        assertFalse(db.workoutDao().byId("local-workout")!!.dirty)
    }

    @Test fun `move failures keep key and allow unrelated rows through`() = runBlocking {
        client.awaitReady()
        auth.saveSession(AuthResponse("test-token", "test-refresh", user = UserDto("user1")), origin = client.baseUrl)
        db.goalDao().upsert(goal().copy(requireWorkoutRevisions = true, revisionedMoveAvailable = true, planRevision = 3))
        db.workoutDao().upsert(workout().copy(revision = 2, scheduledDateLocal = "2027-01-15",
            scheduledDateSource = "server", dirty = false))
        assertTrue(repo.moveWorkout("local-workout", LocalDate.parse("2027-01-16")) is WorkoutMoveResult.Saved)
        repo.saveWorkout(db.workoutDao().byId("local-workout")!!.copy(description = "After move"))
        val move = db.syncQueueDao().pendingFor(SyncManager.TYPE_WORKOUT_MOVE, "local-workout").single()
        for (response in listOf(MockResponse().setResponseCode(503), MockResponse().setBody("""{"id":"local-workout"}"""))) {
            queue(SyncManager.TYPE_GOAL_DELETE, "other", "{}")
            server.enqueue(response)
            server.enqueue(MockResponse().setResponseCode(204))
            manager.pushPendingNow("defer move")
            assertEquals(move.idempotencyKey, server.takeRequest(5, TimeUnit.SECONDS)!!.getHeader("Idempotency-Key"))
            assertEquals("DELETE", server.takeRequest(5, TimeUnit.SECONDS)!!.method)
            assertNotNull(db.syncQueueDao().pendingById(move.id))
        }
        server.enqueue(MockResponse().setBody("""{"id":"local-workout","goalId":"goal","scheduledDate":"2027-01-16","planRevision":4,"revision":3,"snapshotId":"receipt"}"""))
        server.enqueue(MockResponse().setBody("""{"id":"local-workout","planRevision":5,"revision":4}"""))
        manager.pushPendingNow("acknowledge move")
        server.takeRequest(5, TimeUnit.SECONDS)!!
        val fields = Api.json.parseToJsonElement(server.takeRequest(5, TimeUnit.SECONDS)!!.body.readUtf8()).jsonObject
        assertEquals(setOf("description", "expectedPlanRevision", "expectedWorkoutRevision"), fields.keys)
        assertEquals("4", fields["expectedPlanRevision"].toString())
    }

    // ---- plan upload ----

    @Test fun `plan import retries under one idempotency key so a lost answer replays`() = runBlocking {
        settings.setUploadExistingPlansEnabled(true)
        val created = repo.createPlanOffline(spec())
        val workouts = db.workoutDao().forGoal(created)
        val canonical = workouts.associate { it.id to it.scheduledDateLocal!! }
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        assertEquals(UploadResult.Retryable, repo.uploadLocalPlan(created))
        assertTrue(db.goalDao().byId(created)!!.isLocalOnly) // nothing is remapped on a lost answer

        server.enqueue(MockResponse().setBody(Api.json.encodeToString(ImportPlanResponse.serializer(),
            ImportPlanResponse("server-plan", workouts.associate { it.id to "server-${it.id}" }))))
        assertEquals(UploadResult.Success("server-plan", workouts.size), repo.uploadLocalPlan(created))
        val requests = List(server.requestCount) { server.takeRequest(5, TimeUnit.SECONDS)!! }
        assertTrue(requests.size >= 2)
        assertTrue(requests.all { it.method == "POST" && it.path == "/api/plans/import" })
        val keys = requests.map { it.getHeader("Idempotency-Key") }.distinct()
        assertEquals(1, keys.size)
        assertTrue(keys.single()!!.matches(Regex("[a-zA-Z0-9._:-]{1,128}"))) // the server's key contract
        // …bound to exactly one payload: every attempt carried the same request
        val bodies = requests.map { it.body.readUtf8() }
        assertEquals(1, bodies.distinct().size)
        // the wire carries the persisted calendar days, not a reading of legacy millis
        val sent = Api.json.decodeFromJsonElement(ImportPlanRequest.serializer(),
            Api.json.parseToJsonElement(bodies.first()))
        assertEquals(spec().raceDate.toString(), sent.raceDate)
        assertEquals(spec().startDate.with(DayOfWeek.MONDAY).toString(), sent.planStartDate)
        assertEquals(canonical.values.sorted(), sent.workouts.map { it.scheduledDate }.sorted())
        assertEquals(UploadResult.Skipped, repo.uploadLocalPlan(created)) // imported once, never twice
        assertNull(db.goalDao().byId(created))
        assertFalse(db.goalDao().byId("server-plan")!!.isLocalOnly)
    }

    // ---- canonical calendar days ----

    @Test fun `offline plan keeps the calendar days it was created with`() = runBlocking {
        val plan = spec()
        val created = repo.createPlanOffline(plan)
        val goal = db.goalDao().byId(created)!!
        assertEquals(plan.raceDate.toString(), goal.raceDateLocal)
        assertEquals("local", goal.raceDateSource)
        assertEquals(plan.startDate.with(DayOfWeek.MONDAY).toString(), goal.planStartDateLocal)
        assertEquals("local", goal.planStartDateSource)
        val workouts = db.workoutDao().forGoal(created)
        assertTrue(workouts.isNotEmpty())
        assertTrue(workouts.all { it.hasVerifiedDate && it.scheduledDateSource == "local" })
        // wherever the device is afterwards
        for (zone in listOf(ZoneId.of("Etc/GMT+12"), ZoneId.of("Pacific/Kiritimati"))) {
            assertEquals(LocalDate.parse(goal.raceDateLocal), goal.raceDay(zone))
            assertEquals(LocalDate.parse(goal.planStartDateLocal), goal.planStartDay(zone))
            assertTrue(workouts.all { LocalDate.parse(it.scheduledDateLocal!!) == it.scheduledDay(zone) })
        }
    }

    @Test fun `a legacy date is confirmed before a local workout moves`() = runBlocking {
        db.goalDao().upsert(goal().copy(id = "local-plan", isLocalOnly = true))
        // Written before the canonical column existed: millis only, no confirmed day.
        val legacy = workout("legacy").copy(goalId = "local-plan", dirty = false)
        db.workoutDao().upsert(legacy)
        val shown = legacy.scheduledDay()
        val blocked = repo.moveWorkout("legacy", shown.plusDays(1)) as WorkoutMoveResult.Blocked
        assertTrue(blocked.message.contains("confirm the date"))
        assertEquals(legacy, db.workoutDao().byId("legacy"))
        assertEquals(0, db.syncQueueDao().pendingCount())

        // Confirming the day it is shown on is enough; it need not change.
        val confirmed = repo.confirmWorkoutDate("legacy", shown) as WorkoutMoveResult.Saved
        assertFalse(confirmed.pending)
        val verified = db.workoutDao().byId("legacy")!!
        assertEquals(shown.toString(), verified.scheduledDateLocal)
        assertEquals("local", verified.scheduledDateSource)
        assertEquals(1, verified.revision)
        assertEquals(1, db.goalDao().byId("local-plan")!!.planRevision)
        assertEquals(WorkoutMoveResult.NoChange, repo.confirmWorkoutDate("legacy", shown))

        val moved = repo.moveWorkout("legacy", shown.plusDays(1)) as WorkoutMoveResult.Saved
        assertEquals(shown.plusDays(1).toString(), db.workoutDao().byId("legacy")!!.scheduledDateLocal)
        assertTrue(repo.undoWorkoutMove("local-plan", "legacy", moved.snapshotId) is WorkoutMoveResult.Saved)
        assertEquals(shown.toString(), db.workoutDao().byId("legacy")!!.scheduledDateLocal)
    }

    @Test fun `workout update is deferred while its workout create is pending retry`() = runBlocking {
        seedCreatedWorkout()
        // First drain: create hits retryable 503. Update MUST be deferred rather than sent to temp local ID.
        server.enqueue(MockResponse().setResponseCode(503))
        manager.pushPendingNow("first attempt")
        assertEquals(1, server.requestCount)
        val firstReq = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("POST", firstReq.method)
        assertEquals(0, db.syncQueueDao().failedCount())
        assertEquals(2, db.syncQueueDao().pendingCount())

        // Second drain: create succeeds and remaps the queued update onto the server ID, which then PATCHes.
        server.enqueue(createdResponse())
        server.enqueue(MockResponse().setResponseCode(200)
            .setBody("""{"id":"server-workout","scheduledDate":"2027-01-15","workoutType":"EASY"}"""))
        manager.pushPendingNow("retry")
        val createRetry = server.takeRequest(5, TimeUnit.SECONDS)!!
        val updateReq = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("POST", createRetry.method)
        assertEquals("PATCH", updateReq.method)
        assertTrue(updateReq.path!!.contains("server-workout"))
        assertEquals(0, db.syncQueueDao().pendingCount())
        assertEquals(0, db.syncQueueDao().failedCount())
    }

    @Test fun `offline edits on synced rows queue while connectionEnabled is false and local-only rows stay local`() = runBlocking {
        settings.setConnectionEnabled(false)
        db.profileDao().upsert(ProfileEntity(name = "Athlete"))
        repo.saveProfile(ProfileEntity(name = "Offline Rename"))
        assertTrue(db.profileDao().get()!!.dirty)
        assertEquals(1, db.syncQueueDao().pendingFor(SyncManager.TYPE_PROFILE_UPDATE, "1").size)

        val syncedAct = activity().copy(id = "synced-act", serverId = "srv-act", dirty = false)
        val localAct = activity().copy(id = "local-only-act", serverId = null, dirty = false)
        db.activityDao().upsert(syncedAct)
        db.activityDao().upsert(localAct)

        repo.updateActivityDetails("synced-act", "Renamed Offline")
        repo.updateActivityDetails("local-only-act", "Local Rename")
        assertTrue(db.activityDao().byId("synced-act")!!.dirty)
        assertEquals(1, db.syncQueueDao().pendingFor(SyncManager.TYPE_ACTIVITY_UPDATE, "synced-act").size)
        assertEquals(0, db.syncQueueDao().pendingFor(SyncManager.TYPE_ACTIVITY_UPDATE, "local-only-act").size)

        repo.deleteActivity("synced-act")
        repo.deleteActivity("local-only-act")
        assertEquals(1, db.syncQueueDao().pendingFor(SyncManager.TYPE_ACTIVITY_DELETE, "synced-act").size)
        assertEquals(0, db.syncQueueDao().pendingFor(SyncManager.TYPE_ACTIVITY_DELETE, "local-only-act").size)
    }

    @Test fun `workout delete bypasses deferred workout update and cancels pending updates`() = runBlocking {
        db.goalDao().upsert(goal())
        val w = workout("w-del")
        db.workoutDao().upsert(w)
        val updId = queue(SyncManager.TYPE_WORKOUT_UPDATE, w.id,
            Api.json.encodeToString(PatchWorkoutRequest.serializer(), w.toPatchRequest()))
        // Simulate an already-attempted update that is still pending in the queue
        db.syncQueueDao().markAttemptStarted(updId, 100L)
        queue(SyncManager.TYPE_WORKOUT_DELETE, w.id,
            Api.json.encodeToString(WorkoutDeletePayload.serializer(), WorkoutDeletePayload("goal")))

        // Server returns 503 for the stale update, then 204 for the delete
        server.enqueue(MockResponse().setResponseCode(503))
        server.enqueue(MockResponse().setResponseCode(204))
        manager.pushPendingNow("delete bypasses deferred update")
        val first = server.takeRequest(5, TimeUnit.SECONDS)!!
        val second = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("PATCH", first.method)
        assertEquals("DELETE", second.method)
        assertEquals(0, db.syncQueueDao().pendingCount())
    }

    @Test fun `dead-lettering workout create cascades to dependent workout update and delete`() = runBlocking {
        seedCreatedWorkout()
        queue(SyncManager.TYPE_WORKOUT_DELETE, "local-workout",
            Api.json.encodeToString(WorkoutDeletePayload.serializer(), WorkoutDeletePayload("goal")))
        server.enqueue(MockResponse().setResponseCode(422))
        manager.pushPendingNow("permanent create failure")
        assertEquals(1, server.requestCount)
        assertEquals("POST", server.takeRequest(5, TimeUnit.SECONDS)!!.method)
        assertEquals(0, db.syncQueueDao().pendingCount())
        assertEquals(3, db.syncQueueDao().failedCount())
    }

    @Test fun `permanent 4xx on uploadLocalPlan persists rejection and clears on local edit`() = runBlocking {
        settings.setUploadExistingPlansEnabled(true)
        val created = repo.createPlanOffline(spec())
        server.enqueue(MockResponse().setResponseCode(422))
        assertEquals(UploadResult.Rejected(422), repo.uploadLocalPlan(created))
        assertTrue(created in settings.settingsOnce().rejectedLocalGoalIds)

        // Subsequent upload attempt is skipped without hitting the server
        assertEquals(UploadResult.Skipped, repo.uploadLocalPlan(created))
        assertEquals(1, server.requestCount)

        // Editing a workout in the local plan clears the rejection so it can retry
        val firstWorkout = db.workoutDao().forGoal(created).first()
        repo.saveWorkout(firstWorkout.copy(description = "Fixed locally"))
        assertFalse(created in settings.settingsOnce().rejectedLocalGoalIds)
    }

    @Test fun `Strava upload respects cutoff and cooldown and completes on disconnect`() = runBlocking {
        settings.setUploadActivitiesEnabled(true)
        settings.setUploadExistingActivitiesEnabled(true)
        settings.setStravaAutoUploadEnabled(true)
        val start = settings.settingsOnce().uploadActivitiesConsentSince
        val type = SyncManager.TYPE_ACTIVITY_STRAVA_UPLOAD
        for ((id, date) in listOf("old" to start - 1, "new" to start + 1)) {
            db.activityDao().upsert(activity().copy(id = id, serverId = id, recordedLocally = true, startDate = date))
            queue(type, id, "{}")
        }
        // A server failure consumes one retry. Processing and cooldown must preserve that count.
        server.enqueue(MockResponse().setResponseCode(503))
        assertTrue(manager.pushPendingNow("server unavailable").retryable)
        assertEquals("/api/mobile/v1/activities/new/strava-upload", server.takeRequest(5, TimeUnit.SECONDS)!!.path)
        assertEquals(1, db.syncQueueDao().pendingFor(type, "new").single().retryCount)
        server.enqueue(MockResponse().setResponseCode(409).setBody("""{"code":"UPLOAD_IN_PROGRESS"}"""))
        assertTrue(manager.pushPendingNow("processing").retryable)
        assertEquals("/api/mobile/v1/activities/new/strava-upload", server.takeRequest(5, TimeUnit.SECONDS)!!.path)
        assertEquals(1, db.syncQueueDao().pendingFor(type, "new").single().retryCount)
        server.enqueue(MockResponse().setResponseCode(429).setHeader("Retry-After", "90"))
        manager.pushPendingNow("rate limit")
        manager.pushPendingNow("cooldown")
        assertEquals(3, server.requestCount)
        assertEquals(1, db.syncQueueDao().pendingFor(type, "new").single().retryCount)
        settings.setUploadCooldownUntil(0L)
        server.enqueue(MockResponse().setResponseCode(400).setBody("""{"code":"STRAVA_NOT_CONNECTED"}"""))
        manager.pushPendingNow("disconnected")
        assertEquals(0, db.syncQueueDao().pendingCount())
    }

    @Test fun `pull-only user deleting synced activity drains DELETE to server`() = runBlocking {
        settings.setUploadActivitiesEnabled(false)
        db.activityDao().upsert(activity().copy(id = "strava-act", serverId = "srv-strava", stravaId = "987654"))
        repo.deleteActivity("strava-act")
        assertEquals(1, db.syncQueueDao().pendingFor(SyncManager.TYPE_ACTIVITY_DELETE, "strava-act").size)

        server.enqueue(MockResponse().setResponseCode(204))
        manager.pushPendingNow("pull-only delete")
        val req = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("DELETE", req.method)
        assertEquals("/api/mobile/v1/activities/srv-strava", req.path)
        assertEquals(0, db.syncQueueDao().pendingCount())
    }

    @Test fun `valid suggestions survive repeat matching and disappear when the activity is removed`() = runBlocking {
        val now = System.currentTimeMillis()
        db.goalDao().upsert(goal().copy(isActive = true))
        val candidate = activity().copy(startDate = now, serverId = "remote")
        db.activityDao().upsert(candidate)
        val owner = workout("owner").copy(scheduledDate = now, suggestedActivityId = "remote")
        db.workoutDao().upsert(workout("other").copy(scheduledDate = now))
        db.workoutDao().upsert(owner)
        repo.matchWorkoutsWithActivities()
        assertEquals(candidate.id, db.workoutDao().byId(owner.id)!!.suggestedActivityId)
        assertNull(db.workoutDao().byId("other")!!.suggestedActivityId)
        assertEquals(0, repo.matchWorkoutsWithActivities())
        db.activityDao().upsert(candidate.copy(startDate = 1000))
        repo.matchWorkoutsWithActivities()
        assertNull(db.workoutDao().byId(owner.id)!!.suggestedActivityId)
    }

    @Test fun `local recording queues retryable Strava auto-upload and polls processing response`() = runBlocking {
        settings.setUploadActivitiesEnabled(true)
        settings.setStravaAutoUploadEnabled(true)
        val start = settings.settingsOnce().uploadActivitiesConsentSince + 1_000L
        val local = activity().copy(id = "rec-1", serverId = null, startDate = start, recordedLocally = true)
        db.activityDao().upsert(local)
        queue(SyncManager.TYPE_ACTIVITY_CREATE, local.id,
            Api.json.encodeToString(CreateActivityRequest.serializer(), local.toCreateRequest()))

        // Attempt 1: create succeeds, Strava upload returns 202 processing (stravaId=null)
        server.enqueue(MockResponse().setBody("""{"activity":{"id":"srv-rec-1"}}"""))
        server.enqueue(MockResponse().setResponseCode(202).setBody("""{"status":"processing","stravaId":null,"uploadId":42,"usedGpx":true}"""))
        manager.pushPendingNow("create and initial strava upload")

        val createReq = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("POST", createReq.method)
        assertTrue(createReq.body.readUtf8().contains("timezone"))
        val firstUpload = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("/api/mobile/v1/activities/srv-rec-1/strava-upload", firstUpload.path)
        assertEquals(1, db.syncQueueDao().pendingFor(SyncManager.TYPE_ACTIVITY_STRAVA_UPLOAD, "rec-1").size)
        assertNull(db.activityDao().byId("rec-1")!!.stravaId)

        repeat(10) { index ->
            server.enqueue(if (index % 2 == 0) MockResponse().setResponseCode(409).setBody("""{"code":"UPLOAD_IN_PROGRESS"}""")
                else MockResponse().setResponseCode(202).setBody("""{"status":"processing","uploadId":42}"""))
            assertTrue(manager.pushPendingNow("still processing").retryable)
            assertEquals(firstUpload.path, server.takeRequest(5, TimeUnit.SECONDS)!!.path)
            assertEquals(0, db.syncQueueDao().pendingFor(SyncManager.TYPE_ACTIVITY_STRAVA_UPLOAD, "rec-1").single().retryCount)
        }
        // Strava eventually finishes processing and returns stravaId
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"status":"uploaded","stravaId":"555999","uploadId":42,"usedGpx":true}"""))
        manager.pushPendingNow("retry strava upload poll")

        val secondUpload = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("/api/mobile/v1/activities/srv-rec-1/strava-upload", secondUpload.path)
        assertEquals(0, db.syncQueueDao().pendingCount())
        assertEquals("555999", db.activityDao().byId("rec-1")!!.stravaId)
    }
}
