package com.runflow2.app

import com.runflow2.app.data.net.toWireBody
import com.runflow2.app.data.net.ActivitiesResponse
import com.runflow2.app.data.net.ActivityChangesResponse
import com.runflow2.app.data.net.Api
import com.runflow2.app.data.net.BaselineDto
import com.runflow2.app.data.net.CreateActivityRequest
import com.runflow2.app.data.net.CreatePlanRequest
import com.runflow2.app.data.net.CreateWorkoutRequest
import com.runflow2.app.data.net.EmailLoginRequest
import com.runflow2.app.data.net.GenerateFeedbackRequest
import com.runflow2.app.data.net.ImportPlanRequest
import com.runflow2.app.data.net.NetworkClient
import com.runflow2.app.data.net.PatchWorkoutRequest
import com.runflow2.app.data.net.PlansResponse
import com.runflow2.app.data.net.RefreshRequest
import com.runflow2.app.data.net.RunFlowApi
import com.runflow2.app.data.net.UpdateGoalRequest
import com.runflow2.app.domain.readiness.ReadinessPayload
import com.runflow2.app.domain.readiness.RhrJson
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.put
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import okhttp3.MediaType.Companion.toMediaType

/**
 * Pins the wire contract against the same JSON the Flutter app sends and
 * receives: endpoint paths, request bodies, and response envelope shapes.
 */
class ApiContractTest {

    private lateinit var server: MockWebServer
    private lateinit var api: RunFlowApi

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        api = Retrofit.Builder()
            .baseUrl(server.url("/"))
            .addConverterFactory(Api.json.asConverterFactory("application/json".toMediaType()))
            .build()
            .create(RunFlowApi::class.java)
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    @Test
    fun `email login posts credentials to the mobile auth path`() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """{"accessToken":"at","refreshToken":"rt","expiresIn":900,"tokenType":"Bearer",
                   "user":{"id":"u1","email":"a@b.c","name":"Runner","sex":"male"}}""".trimIndent()
            )
        )
        val resp = api.emailLogin(EmailLoginRequest("a@b.c", "pw"))
        val recorded = server.takeRequest()
        assertEquals("/api/mobile/v1/auth/email-login", recorded.path)
        assertEquals("POST", recorded.method)
        assertTrue(recorded.body.readUtf8().contains("\"email\":\"a@b.c\""))
        assertEquals("at", resp.accessToken)
        assertEquals("rt", resp.refreshToken)
        assertEquals("Runner", resp.user?.name)
    }

    @Test
    fun `incomplete activity pages cannot advance the cursor or authorize pruning`() {
        fun changes(body: String) = Api.json.decodeFromString(ActivityChangesResponse.serializer(), body)
        assertTrue(runCatching { changes("""{"cursor":"next","deletedIds":[],"hasMore":false}""") }.isFailure)
        assertTrue(runCatching { changes("""{"cursor":"next","activities":[],"hasMore":false}""") }.isFailure)
        assertTrue(runCatching { changes("""{"cursor":"next","activities":[],"deletedIds":[]}""") }.isFailure)
        assertTrue(changes("""{"cursor":"next","activities":[],"deletedIds":[],"hasMore":false}""").activities.isEmpty())
        fun legacy(body: String) = Api.json.decodeFromString(ActivitiesResponse.serializer(), body)
        assertTrue(runCatching { legacy("{}") }.isFailure)
        assertEquals(-1, legacy("""{"activities":[]}""").total)
        assertEquals(0, legacy("""{"activities":[],"total":0}""").total)
    }

    @Test
    fun `activities list parses the pagination envelope`() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """{"activities":[
                     {"id":"a1","type":"RUN","name":"Long Run","startDate":"2026-09-01T08:00:00.000Z",
                      "distance":21097.5,"movingTime":5700,"hasHeartrate":true,"totalElevation":120,
                      "trimp":88.2,"estimatedVdot":47.1,"hrZone1Time":600,"unknownField":123}
                   ],
                   "total":1,"limit":100,"offset":0,"hasMore":false}""".trimIndent()
            )
        )
        val page = api.activities(limit = 100, offset = 0)
        assertEquals("/api/mobile/v1/activities?limit=100&offset=0", server.takeRequest().path)
        assertEquals(1, page.activities.size)
        val a = page.activities.first()
        assertEquals("a1", a.id)
        assertEquals(21097.5, a.distance, 0.01)
        assertEquals(88.2, a.trimp!!, 0.01)
        assertEquals(600, a.hrZone1Time)
        assertEquals(false, page.hasMore)
    }

    @Test
    fun `create activity posts the create payload and unwraps the activity`() = runTest {
        server.enqueue(MockResponse().setBody("""{"activity":{"id":"server-1","type":"RUN","name":"Morning Run","distance":5000,"movingTime":1500}}"""))
        val resp = api.createActivity(
            CreateActivityRequest(
                name = "Morning Run", type = "RUN",
                startDate = "2026-09-06T10:00:00.000Z",
                distance = 5000.0, movingTime = 1500, elapsedTime = 1500,
                hasHeartrate = false,
            )
        )
        val recorded = server.takeRequest()
        assertEquals("/api/mobile/v1/activities", recorded.path)
        val body = recorded.body.readUtf8()
        assertTrue(body.contains("\"distance\":5000.0"))
        assertTrue(body.contains("\"movingTime\":1500"))
        // encodeDefaults=false: null fields must not be sent
        assertTrue(!body.contains("averageHr"))
        assertEquals("server-1", resp.activity.id)
    }

    @Test
    fun `chat endpoints hit the ai path family`() = runTest {
        server.enqueue(MockResponse().setBody("""{"sessions":[{"id":"s1","title":"Training","createdAt":"2026-09-01T08:00:00.000Z","updatedAt":"2026-09-02T08:00:00.000Z"}]}"""))
        val sessions = api.chatSessions()
        assertEquals("/api/ai/chat/sessions", server.takeRequest().path)
        assertEquals("s1", sessions.sessions.single().id)

        server.enqueue(MockResponse().setBody("""{"session":{"id":"s2"}}"""))
        assertEquals("s2", api.createChatSession().session.id)
        assertEquals("/api/ai/chat/sessions", server.takeRequest().path)

        server.enqueue(MockResponse().setBody("""{"messages":[{"id":"m1","role":"user","content":"hi","createdAt":"2026-09-01T08:00:00.000Z"},{"id":"m2","role":"assistant","content":"hello","createdAt":"2026-09-01T08:00:05.000Z"}]}"""))
        val history = api.chatHistory("s2")
        assertEquals("/api/ai/chat/history?sessionId=s2", server.takeRequest().path)
        assertEquals(2, history.messages.size)
        assertEquals("assistant", history.messages[1].role)
    }

    @Test
    fun `refresh posts the refresh token`() = runTest {
        server.enqueue(MockResponse().setBody("""{"accessToken":"at2","refreshToken":"rt2"}"""))
        val resp = api.refresh(RefreshRequest("rt-old"))
        val recorded = server.takeRequest()
        assertEquals("/api/mobile/v1/auth/refresh", recorded.path)
        assertTrue(recorded.body.readUtf8().contains("\"refreshToken\":\"rt-old\""))
        assertEquals("at2", resp.accessToken)
        assertEquals("rt2", resp.refreshToken)
    }

    @Test
    fun `only explicit complete plan lists authorize pruning`() {
        fun decode(body: String) = Api.json.decodeFromString(PlansResponse.serializer(), body)
        assertTrue(runCatching { decode("{}") }.isFailure)
        val repeated = """{"goals":[{"id":"g","workouts":[{"id":"w"},{"id":"w"}],"_count":{"workouts":2}}]}"""
        assertTrue(runCatching { decode(repeated) }.isFailure)
        val misplaced = """{"goals":[{"id":"g","workouts":[{"id":"w","goalId":"other"}]}]}"""
        assertTrue(runCatching { decode(misplaced) }.isFailure)
        assertTrue(decode("""{"goals":[]}""").goals.isEmpty())
        fun complete(goal: String) = decode("""{"goals":[$goal]}""").goals.single().hasCompleteWorkoutList
        assertTrue(!complete("""{"id":"g"}"""))
        assertTrue(!complete("""{"id":"g","workouts":[],"_count":{"workouts":1}}"""))
        assertTrue(!complete("""{"id":"g","workouts":[],"workoutCoverage":{"complete":false,"returned":0,"total":0}}"""))
        assertTrue(!complete("""{"id":"g","workouts":[],"workoutCoverage":{"complete":true,"returned":0,"total":1}}"""))
        assertTrue(complete("""{"id":"g","workouts":[]}"""))
    }

    // ---- plans (web contract; JWT-authenticated) ----

    @Test
    fun `plans list parses the enriched web contract`() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """{"goals":[
                     {"id":"g1","name":"Berlin","raceType":"MARATHON","raceDate":"2026-09-27T00:00:00.000Z",
                      "planStartDate":"2026-06-01T00:00:00.000Z","targetTime":12600,"currentVdot":45.2,
                      "weeklyMileageGoal":58000,"planWeeks":16,"runsPerWeek":5,"strengthPerWeek":1,
                      "taperWeeks":2,"longRunDay":0,"workoutDay":3,"restDays":[1,5],
                      "isActive":true,"sport":"RUN","creationMode":"STANDARD_BUILDER",
                      "workouts":[{"id":"w1","goalId":"g1","scheduledDate":"2026-06-01T00:00:00.000Z",
                        "workoutType":"TEMPO","description":"Tempo run – 8 km at 4:05/km","phase":"BUILD",
                        "order":0,"targetDistance":12000,"targetDuration":3300,"targetPace":245,
                        "targetHrZone":3,"structuredSteps":{"version":1,"source":"generated-plan","steps":[]},
                        "displayDesc":null,"intensityZone":"Threshold","plannedTss":null}],
                      "subGoals":[],"_count":{"workouts":1,"snapshots":0}}
                   ]}""".trimIndent()
            )
        )
        val plans = api.plans()
        assertEquals("/api/plans", server.takeRequest().path)
        val g = plans.goals.single()
        assertEquals("g1", g.id)
        assertEquals("MARATHON", g.raceType)
        assertEquals(listOf(1, 5), g.restDays)
        assertEquals(58000.0, g.weeklyMileageGoal!!, 0.001)
        val w = g.workouts.orEmpty().single()
        assertEquals("TEMPO", w.workoutType)
        assertEquals(12000.0, w.targetDistance!!, 0.001)
        assertEquals(245.0, w.targetPace!!, 0.001)
    }

    @Test
    fun `create plan posts the web contract and unwraps the enriched goal`() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(201).setBody(
                """{"goal":{"id":"g9","name":"Plan","raceType":"MARATHON","isActive":true,
                     "workouts":[{"id":"w1","scheduledDate":"2026-06-01T00:00:00.000Z",
                       "workoutType":"EASY","description":"Easy 6 km","phase":"BASE"}]},
                   "plan":{"id":"g9","name":"Plan"}}""".trimIndent()
            )
        )
        val resp = api.createPlan(
            CreatePlanRequest(
                name = "Plan", sport = "RUN", raceType = "MARATHON",
                raceDate = "2026-09-27", planStartDate = "2026-06-01",
                runsPerWeek = 5, strengthPerWeek = 1, weeklyMileageGoal = 58000.0,
                maxLongRunKm = 30.0, taperWeeks = 2,
                longRunDay = 0, workoutDay = 3, restDays = listOf(1, 5),
                targetTime = 12600, planSource = "mobile",
                ridesPerWeek = 2, swimsPerWeek = 1, startWeeklyMileage = 25000.0,
                peakWeeks = 3, buildWeeks = 5, swimDay = 2,
                maxHeartRate = 190, restingHeartRate = 50,
                thresholdHeartRate = 175, thresholdPaceSecondsPerKm = 255.0,
            )
        )
        val recorded = server.takeRequest()
        assertEquals("/api/plans", recorded.path)
        assertEquals("POST", recorded.method)
        val body = recorded.body.readUtf8()
        assertTrue(body.contains("\"name\":\"Plan\""))
        assertTrue(body.contains("\"weeklyMileageGoal\":58000.0"))
        assertTrue(body.contains("\"longRunDay\":0"))
        assertTrue(body.contains("\"restDays\":[1,5]"))
        assertTrue(body.contains("\"planSource\":\"mobile\""))
        // web-parity advanced options
        assertTrue(body.contains("\"ridesPerWeek\":2"))
        assertTrue(body.contains("\"swimsPerWeek\":1"))
        assertTrue(body.contains("\"startWeeklyMileage\":25000.0"))
        assertTrue(body.contains("\"peakWeeks\":3"))
        assertTrue(body.contains("\"buildWeeks\":5"))
        assertTrue(body.contains("\"swimDay\":2"))
        assertTrue(body.contains("\"maxHeartRate\":190"))
        assertTrue(body.contains("\"thresholdPaceSecondsPerKm\":255.0"))
        // encodeDefaults=false: unset optional fields must not be sent
        assertTrue(!body.contains("calibrationTime"))
        assertTrue(!body.contains("durationWeeks"))
        assertTrue(!body.contains("backyardLoopDistM"))
        assertTrue(!body.contains("targetLaps"))
        assertTrue(!body.contains("customSwimDistM"))
        assertEquals("g9", resp.goal.id)
        assertEquals(1, resp.goal.workouts.orEmpty().size)
    }

    @Test
    fun `workout patch and goal writes hit the mobile paths`() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """{"id":"w1","scheduledDate":"2026-06-02T00:00:00.000Z","isCompleted":true,"warnings":[]}"""
            )
        )
        val w = api.patchWorkout("w1", PatchWorkoutRequest(isCompleted = true).toWireBody())
        var recorded = server.takeRequest()
        assertEquals("/api/mobile/v1/workouts/w1", recorded.path)
        assertEquals("PATCH", recorded.method)
        assertEquals("""{"isCompleted":true,"linkedActivityId":null}""", recorded.body.readUtf8())
        assertEquals(true, w.isCompleted)
        assertNull(recorded.getHeader("Idempotency-Key")) // the legacy full-state PATCH is not keyed

        server.enqueue(MockResponse().setBody("""{"goal":{"id":"g1","isActive":false}}"""))
        api.updateGoal("g1", UpdateGoalRequest(isActive = false))
        recorded = server.takeRequest()
        assertEquals("/api/mobile/v1/goals/g1", recorded.path)
        assertEquals("PUT", recorded.method)
        assertEquals("""{"isActive":false}""", recorded.body.readUtf8())

        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"success":true}"""))
        val del = api.deleteGoal("g1")
        recorded = server.takeRequest()
        assertEquals("/api/mobile/v1/goals/g1", recorded.path)
        assertEquals("DELETE", recorded.method)
        assertTrue(del.isSuccessful)
    }

    @Test
    fun `revisioned workout move sends its idempotency key and reads the flat receipt`() = runTest {
        // The server's answer to a revisioned edit: the workout plus the plan
        // revision and the snapshot that recorded it, in one flat object.
        server.enqueue(MockResponse().setBody(
            """{"id":"w1","goalId":"g1","scheduledDate":"2027-01-16T00:00:00.000Z","scheduledDateLocal":"2027-01-16",
                "planRevision":13,"snapshotId":"snap-1","replayed":false,"notes":null,"userId":"u1"}"""
        ))
        val moved = api.patchWorkout("w1", buildJsonObject {
            put("expectedPlanRevision", 12)
            put("expectedWorkoutRevision", 3)
            put("scheduledDate", "2027-01-16")
        }, idempotencyKey = "move-1")
        val recorded = server.takeRequest()
        assertEquals("/api/mobile/v1/workouts/w1", recorded.path)
        assertEquals("PATCH", recorded.method)
        assertEquals("move-1", recorded.getHeader("Idempotency-Key"))
        assertEquals("w1", moved.id)
        assertEquals("2027-01-16", moved.scheduledDateLocal)
        assertEquals(13, moved.planRevision)
        assertEquals("snap-1", moved.snapshotId)

        // A legacy PATCH never carries a key, and an answer without the
        // receipt fields leaves them unset rather than failing to decode.
        server.enqueue(MockResponse().setBody("""{"id":"w1","scheduledDate":"2026-06-02T00:00:00.000Z"}"""))
        val legacy = api.patchWorkout("w1", PatchWorkoutRequest(isCompleted = true).toWireBody())
        assertNull(server.takeRequest().getHeader("Idempotency-Key"))
        assertNull(legacy.planRevision)
        assertNull(legacy.snapshotId)
    }

    @Test
    fun `plan import carries its idempotency key when given and none otherwise`() = runTest {
        val request = ImportPlanRequest(name = "Device plan", workouts = emptyList())
        server.enqueue(MockResponse().setBody("""{"goalId":"g1","idMap":{},"replayed":true}"""))
        val replayed = api.importPlan(request, idempotencyKey = "plan-import-abc")
        val first = server.takeRequest()
        assertEquals("/api/plans/import", first.path)
        assertEquals("plan-import-abc", first.getHeader("Idempotency-Key"))
        assertEquals("g1", replayed.goalId)

        server.enqueue(MockResponse().setBody("""{"goalId":"g1","idMap":{}}"""))
        api.importPlan(request)
        assertNull(server.takeRequest().getHeader("Idempotency-Key"))
    }

    @Test
    fun `workout create and delete hit the goal-scoped plan-advanced paths`() = runTest {
        server.enqueue(MockResponse().setResponseCode(201).setBody(
            """{"workout":{"id":"w-server","goalId":"g1","scheduledDate":"2026-09-10T00:00:00.000Z",
                 "workoutType":"INTERVALS","description":"Thursday 400s","phase":"BUILD"}}"""
        ))
        val resp = api.createWorkout(
            "g1",
            "queued-workout-1",
            CreateWorkoutRequest(
                scheduledDate = "2026-09-10",
                workoutType = "INTERVALS",
                description = "Thursday 400s",
                phase = "BUILD",
                customName = "Thursday 400s",
                targetDistance = 8000.0,
                structuredSteps = Api.json.parseToJsonElement(
                    """{"main":[{"reps":4,"distance":400,"pace":"I","restSeconds":90}]}""",
                ),
            ),
        )
        var recorded = server.takeRequest()
        assertEquals("/api/plan-advanced/g1/workouts", recorded.path)
        assertEquals("queued-workout-1", recorded.getHeader("Idempotency-Key"))
        assertEquals("POST", recorded.method)
        val body = recorded.body.readUtf8()
        assertTrue(body.contains("\"scheduledDate\":\"2026-09-10\""))
        assertTrue(body.contains("\"workoutType\":\"INTERVALS\""))
        assertTrue(body.contains("\"description\":\"Thursday 400s\""))
        assertTrue(body.contains("\"targetDistance\":8000.0"))
        assertTrue(body.contains("\"reps\":4"))
        assertEquals("w-server", resp.workout.id)
        assertEquals("INTERVALS", resp.workout.workoutType)

        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"success":true}"""))
        val del = api.deleteWorkout("g1", "w-server")
        recorded = server.takeRequest()
        assertEquals("/api/plan-advanced/g1/workouts/w-server", recorded.path)
        assertEquals("DELETE", recorded.method)
        assertTrue(del.isSuccessful)

        // 404 = already gone: surfaces as an unsuccessful response the caller
        // treats as success (same convention as goal deletes).
        server.enqueue(MockResponse().setResponseCode(404).setBody("""{"error":"Workout not found"}"""))
        val gone = api.deleteWorkout("g1", "w-server")
        assertTrue(!gone.isSuccessful)
        assertEquals(404, gone.code())
    }

    @Test
    fun `activity detail embeds snake_case streams`() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """{"activity":{"id":"a1","type":"RUN","name":"Long Run","distance":10000,"movingTime":2400,
                     "streams":{"time":[0,5,10],"heartrate":[120,130,140],"velocity_smooth":[2.8,3.0,3.1],
                                "altitude":[50,52,55],"cadence":[88,90,91]}}}""".trimIndent()
            )
        )
        val resp = api.activityDetail("a1")
        assertEquals("/api/mobile/v1/activities/a1", server.takeRequest().path)
        val streams = resp.activity.streams!!
        assertEquals(listOf(0.0, 5.0, 10.0), streams.time)
        assertEquals(listOf(2.8, 3.0, 3.1), streams.velocitySmooth)
        assertEquals(listOf(120.0, 130.0, 140.0), streams.heartrate)
        assertEquals(listOf(88.0, 90.0, 91.0), streams.cadence)
        assertEquals(listOf(50.0, 52.0, 55.0), streams.altitude)
    }

    @Test
    fun `activity feedback get reads the cached overview`() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """{"feedback":{"id":"f1","activityId":"a1","plannedComparison":"p","progressAnalysis":"pr",
                     "goalTrajectory":"g","generatedAt":"2026-09-01T10:00:00.000Z"},"cached":true}""".trimIndent()
            )
        )
        val resp = api.activityFeedback("a1")
        assertEquals("/api/mobile/v1/ai/activity-feedback?activityId=a1", server.takeRequest().path)
        assertTrue(resp.cached)
        assertEquals("p", resp.feedback!!.plannedComparison)
        assertEquals("g", resp.feedback!!.goalTrajectory)
    }

    @Test
    fun `generate feedback posts and parses ready or queued replies`() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """{"feedback":{"activityId":"a1","plannedComparison":"p","progressAnalysis":"pr","goalTrajectory":"g"}}"""
            )
        )
        var resp = api.generateActivityFeedback(GenerateFeedbackRequest("a1", regenerate = false))
        var recorded = server.takeRequest()
        assertEquals("/api/mobile/v1/ai/activity-feedback", recorded.path)
        assertEquals("POST", recorded.method)
        assertEquals("""{"activityId":"a1"}""", recorded.body.readUtf8()) // encodeDefaults=false drops regenerate=false
        assertTrue(resp.isSuccessful)
        assertEquals("p", resp.body()!!.feedback!!.plannedComparison)

        // server-side timeout / rate limit: queue-fallback envelope, possibly as 429
        server.enqueue(
            MockResponse().setResponseCode(429).setBody("""{"queued":true,"message":"queued"}""")
        )
        resp = api.generateActivityFeedback(GenerateFeedbackRequest("a1", regenerate = true))
        assertEquals(429, resp.code())
        server.takeRequest()
    }

    // ---- readiness (daily health metrics + score sync) ----

    @Test
    fun `analytics stats reads the two-metric fields`() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """{"currentWeekMileage":42.5,"effectiveVO2max":51.2,"rawVO2max":50.9,
                   "vdotCorrectionFactor":1.0,"marathonShape":82,"currentVdot":null,
                   "ctl":500,"atl":420,"tsb":80,"workloadRatio":0.84,"easyTrimp":300,
                   "hrMax":190,"bestEffortVdot":53.4,"aerobicVo2max":51.2,
                   "computedAt":"2026-10-13T09:30:00.000Z"}""".trimIndent()
            )
        )
        val stats = api.analyticsStats()
        assertEquals("/api/mobile/v1/analytics/stats", server.takeRequest().path)
        assertEquals(53.4, stats.bestEffortVdot!!, 0.0)
        assertEquals(51.2, stats.aerobicVo2max!!, 0.0)
        assertEquals("2026-10-13T09:30:00.000Z", stats.computedAt)
    }

    @Test
    fun `readiness daily posts the precondition and reads the canonical acknowledgement`() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """{"id":"rec-1","date":"2026-10-08","compositeScore":71.5,"state":"good",
                   "confidence":"partial","componentScores":{},"reasons":[],
                   "rhrJson":null,"sleepJson":null,"loadJson":null,"subjectiveJson":null,
                   "hrvJson":null,"overrideJson":null,
                   "computedAt":"2026-10-08T06:00:00.000Z","syncedAt":"2026-10-08T06:00:05.000Z",
                   "maxHr":190,"restingHr":52,
                   "createdAt":"2026-10-08T06:00:00.000Z","updatedAt":"2026-10-08T06:00:05.000Z"}""".trimIndent()
            )
        )
        val payload = ReadinessPayload(
            date = "2026-10-08",
            compositeScore = 71.5,
            state = "good",
            confidence = "partial",
            maxHr = 190,
            restingHr = 52,
        )
        val resp = api.postReadinessDaily(
            Api.json.parseToJsonElement(payload.toJson()) as kotlinx.serialization.json.JsonObject,
            ifMatch = """"rec-1:old"""",
            ifNoneMatch = null,
        )
        val recorded = server.takeRequest()
        assertEquals("/api/mobile/v1/readiness/daily", recorded.path)
        assertEquals("POST", recorded.method)
        val body = recorded.body.readUtf8()
        assertTrue(body.contains("\"date\":\"2026-10-08\""))
        assertTrue(body.contains("\"compositeScore\":71.5"))
        assertTrue(body.contains("\"state\":\"good\""))
        assertEquals(""""rec-1:old"""", recorded.getHeader("If-Match"))
        assertEquals("rec-1", resp.body()?.id)
        assertTrue(resp.isSuccessful)
    }

    @Test
    fun `readiness history parses the serialized record array`() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """[
                  {"id":"rec-1","date":"2026-10-06","compositeScore":0,"state":"unavailable",
                   "confidence":"unavailable","componentScores":{},"reasons":[],
                   "rhrJson":{"todayRhr":58.0},"sleepJson":null,"loadJson":null,
                   "subjectiveJson":null,"hrvJson":null,"overrideJson":null,
                   "computedAt":null,"syncedAt":"2026-10-06T06:00:00.000Z",
                   "maxHr":null,"restingHr":null,
                   "createdAt":"2026-10-06T06:00:00.000Z","updatedAt":"2026-10-06T06:00:00.000Z"},
                  {"id":"rec-2","date":"2026-10-07","compositeScore":71.5,"state":"good",
                   "confidence":"partial","componentScores":{"hrr":{"score":80.0,"isAvailable":true}},
                   "reasons":["Resting heart rate stable"],
                   "rhrJson":{"todayRhr":54.0},"sleepJson":null,"loadJson":null,
                   "subjectiveJson":null,"hrvJson":null,"overrideJson":null,
                   "computedAt":null,"syncedAt":null,"maxHr":190,"restingHr":52,
                   "createdAt":"2026-10-07T06:00:00.000Z","updatedAt":"2026-10-07T09:00:00.000Z"}
                ]""".trimIndent()
            )
        )
        val history = api.getReadinessHistory(start = "2026-07-10", end = "2026-10-08")
        assertEquals("/api/mobile/v1/readiness/history?start=2026-07-10&end=2026-10-08", server.takeRequest().path)
        assertEquals(2, history.size)
        assertEquals("2026-10-06", history[0].date)
        assertEquals("unavailable", history[0].state)
        assertEquals("2026-10-07", history[1].date)
        assertEquals(71.5, history[1].compositeScore, 0.0)
        assertEquals(54.0, Api.json
            .decodeFromJsonElement(
                RhrJson.serializer(),
                requireNotNull(history[1].rhrJson),
            ).todayRhr!!, 0.0)
    }

    @Test
    fun `readiness baseline puts the median fields`() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """{"id":"b1","rhrMedian30Day":52.3,"sleepAverage28Day":420.5,
                   "lastUpdated":"2026-10-08T06:00:00.000Z",
                   "createdAt":"2026-10-08T06:00:00.000Z","updatedAt":"2026-10-08T06:00:00.000Z"}""".trimIndent()
            )
        )
        val resp = api.putReadinessBaseline(
            BaselineDto(rhrMedian30Day = 52.3, sleepAverage28Day = 420.5)
        )
        val recorded = server.takeRequest()
        assertEquals("/api/mobile/v1/readiness/baseline", recorded.path)
        assertEquals("PUT", recorded.method)
        val body = recorded.body.readUtf8()
        assertTrue(body.contains("\"rhrMedian30Day\":52.3"))
        assertTrue(body.contains("\"sleepAverage28Day\":420.5"))
        assertTrue(resp.isSuccessful)
    }

    // ---- RF-012: Enforce HTTPS & Clear AuthStore on Origin Switch ----

    @Test
    fun `normalizeServerUrl forces https for remote hosts and preserves http for loopback`() {
        // Non-loopback HTTP must be upgraded to HTTPS
        assertEquals(
            "https://evil.example.com",
            Api.normalizeServerUrl("http://evil.example.com"),
        )
        assertEquals(
            "https://evil.example.com:8443",
            Api.normalizeServerUrl("http://evil.example.com:8443"),
        )
        org.junit.Assert.assertThrows(IllegalArgumentException::class.java) {
            Api.normalizeServerUrl("http://evil.example.com/api/v1?token=secret")
        }

        // Loopback / emulator addresses must remain HTTP
        assertEquals(
            "http://localhost:8080",
            Api.normalizeServerUrl("http://localhost:8080"),
        )
        assertEquals(
            "http://10.0.2.2:8000",
            Api.normalizeServerUrl("http://10.0.2.2:8000"),
        )
        assertEquals(
            "http://127.0.0.1:3000",
            Api.normalizeServerUrl("http://127.0.0.1:3000"),
        )
        assertEquals(
            "http://127.0.0.1",
            Api.normalizeServerUrl("http://127.0.0.1"),
        )
        assertEquals(
            "http://[::1]:8080",
            Api.normalizeServerUrl("http://[::1]:8080"),
        )

        // Default & scheme-less inputs
        assertEquals(
            "https://runflow.schuelken.uk",
            Api.normalizeServerUrl("runflow.schuelken.uk/"),
        )
        assertEquals(
            "",
            Api.normalizeServerUrl(""),
        )
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test
    fun `network client tracks previousBaseUrl and clears authStore when server origin switches`() = runTest {
        val serverUrlFlow = MutableStateFlow(Api.DEFAULT_BASE_URL)
        var originSwitchedCount = 0
        val client = NetworkClient(
            authStore = null,
            initialBaseUrl = Api.DEFAULT_BASE_URL,
        ).apply {
            onOriginSwitched = { originSwitchedCount++ }
        }

        val job = client.observeServerUrl(serverUrlFlow, this)

        // 1. Initial emission on startup should NOT trigger origin switch
        advanceUntilIdle()
        assertEquals(Api.DEFAULT_BASE_URL, client.previousBaseUrl)
        assertEquals(Api.DEFAULT_BASE_URL, client.baseUrl)
        assertEquals(0, originSwitchedCount)

        // 2. Same origin variation should not trigger origin switch
        serverUrlFlow.value = "${Api.DEFAULT_BASE_URL}/"
        advanceUntilIdle()
        assertEquals(Api.DEFAULT_BASE_URL, client.previousBaseUrl)
        assertEquals(0, originSwitchedCount)

        // 3. Different remote origin (http://evil.example.com) upgrades to HTTPS and triggers origin switch
        serverUrlFlow.value = "http://evil.example.com"
        advanceUntilIdle()
        assertEquals("https://evil.example.com", client.previousBaseUrl)
        assertEquals("https://evil.example.com", client.baseUrl)
        assertEquals(1, originSwitchedCount)

        // 4. Switching to local emulator origin triggers origin switch
        serverUrlFlow.value = "http://10.0.2.2:8000"
        advanceUntilIdle()
        assertEquals("http://10.0.2.2:8000", client.previousBaseUrl)
        assertEquals("http://10.0.2.2:8000", client.baseUrl)
        assertEquals(2, originSwitchedCount)

        job.cancel()
    }

    @Test
    fun `normalizeServerUrl restricts cleartext http to loopback hosts only`() {
        // Loopback hosts preserve explicit http://
        assertTrue(Api.isCleartextAllowedHost("localhost"))
        assertTrue(Api.isCleartextAllowedHost("127.0.0.1"))
        assertTrue(Api.isCleartextAllowedHost("::1"))
        assertTrue(Api.isCleartextAllowedHost("10.0.2.2"))

        // RFC 1918 private LAN and Tailscale CGNAT upgrade http:// to https://
        assertEquals("https://10.0.0.1:3000", Api.normalizeServerUrl("http://10.0.0.1:3000"))
        assertEquals("https://172.16.0.5:8080", Api.normalizeServerUrl("http://172.16.0.5:8080"))
        assertEquals("https://172.31.255.254", Api.normalizeServerUrl("http://172.31.255.254"))
        assertEquals("https://192.168.1.50:3000", Api.normalizeServerUrl("http://192.168.1.50:3000"))
        assertEquals("https://100.64.0.1:3000", Api.normalizeServerUrl("http://100.64.0.1:3000"))
        assertEquals("https://100.127.255.254:8080", Api.normalizeServerUrl("http://100.127.255.254:8080"))

        // Bare private IPs without scheme still default to https://
        assertEquals("https://192.168.1.50:3000", Api.normalizeServerUrl("192.168.1.50:3000"))
        assertEquals("https://100.64.1.2", Api.normalizeServerUrl("100.64.1.2"))

        // Out-of-range / public IPs and domains upgrade http:// to https://
        assertEquals("https://172.15.0.1", Api.normalizeServerUrl("http://172.15.0.1"))
        assertEquals("https://172.32.0.1", Api.normalizeServerUrl("http://172.32.0.1"))
        assertEquals("https://192.169.1.1", Api.normalizeServerUrl("http://192.169.1.1"))
        assertEquals("https://100.63.255.255", Api.normalizeServerUrl("http://100.63.255.255"))
        assertEquals("https://100.128.0.1", Api.normalizeServerUrl("http://100.128.0.1"))
        assertEquals("https://intervals.icu", Api.normalizeServerUrl("http://intervals.icu"))
        assertEquals("https://localhost.evil.com", Api.normalizeServerUrl("http://localhost.evil.com"))

        // Leading-zero octal and suffix tricks are rejected
        assertTrue(!Api.isCleartextAllowedHost("010.0.0.1"))
        assertTrue(!Api.isCleartextAllowedHost("192.168.1.1.evil.com"))
    }

    @Test
    fun `CleartextGuardInterceptor rejects http to public hosts and allows loopback`() {
        val guardClient = okhttp3.OkHttpClient.Builder()
            .addInterceptor(com.runflow2.app.data.net.CleartextGuardInterceptor)
            .addNetworkInterceptor(com.runflow2.app.data.net.CleartextGuardInterceptor)
            .build()

        // Public hosts over cleartext HTTP must fail closed with IOException
        listOf("http://intervals.icu/api/v1/athlete", "http://www.strava.com/oauth/token", "http://100.128.0.1/api").forEach { badUrl ->
            org.junit.Assert.assertThrows(java.io.IOException::class.java) {
                guardClient.newCall(okhttp3.Request.Builder().url(badUrl).build()).execute()
            }
        }

        // Loopback MockWebServer over cleartext HTTP succeeds
        server.enqueue(MockResponse().setBody("ok"))
        guardClient.newCall(okhttp3.Request.Builder().url(server.url("/ping")).build()).execute().use { resp ->
            assertEquals(200, resp.code)
        }

        // 302 redirect from loopback to public cleartext HTTP must also fail closed
        server.enqueue(MockResponse().setResponseCode(302).addHeader("Location", "http://intervals.icu/leak"))
        org.junit.Assert.assertThrows(java.io.IOException::class.java) {
            guardClient.newCall(okhttp3.Request.Builder().url(server.url("/redirect")).build()).execute().use {}
        }
    }

}
