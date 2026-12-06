package com.runflow2.app.data.sync

import com.runflow2.app.data.db.GoalEntity
import com.runflow2.app.data.db.WorkoutEntity
import com.runflow2.app.data.net.AdaptationTypeWire
import com.runflow2.app.data.net.Api
import com.runflow2.app.data.net.PatchWorkoutRequest
import com.runflow2.app.data.net.PlanGoalDto
import com.runflow2.app.data.net.PlanWorkoutDto
import com.runflow2.app.data.net.RunFlowApi
import com.runflow2.app.data.net.toWireBody
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import java.time.LocalDate
import java.time.ZoneId

/**
 * Workout `adaptationType` round trip against the mobile PATCH route and the
 * plan pull: the server's three-way contract (an omitted key preserves,
 * REDUCE/RESCHEDULE persists, an explicit null clears) on the outbox, on
 * pulled rows and on the undo/clear paths — including older servers that
 * omit the key altogether.
 */
class WorkoutAdaptationSyncTest {

    /** Configured like the outbox drain, which decodes the queued payloads. */
    private val outboxJson = Json { ignoreUnknownKeys = true; explicitNulls = false }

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

    private fun workout(id: String, adaptation: String? = null, dirty: Boolean = false) = WorkoutEntity(
        id = id,
        goalId = "goal",
        scheduledDate = LocalDate.parse("2026-09-01")
            .atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli(),
        workoutType = "TEMPO",
        phase = "BUILD",
        description = "Tempo",
        targetDistanceKm = 8.0,
        targetPaceSecPerKm = 245,
        targetDurationSec = 1800,
        dirty = dirty,
        adaptationType = adaptation,
    )

    private fun goal() = GoalEntity(
        id = "local-goal", name = "Base", raceType = "FIVE_K", raceDate = 1_800_000_000_000L, targetTimeSec = null,
        weeklyKmGoal = 30.0, planWeeks = 8, runsPerWeek = 4, strengthPerWeek = 0, longRunDay = 7, workoutDay = 4,
        restDays = "2,5", taperWeeks = 2, vdotAtCreation = 45.0, isActive = true, createdAt = 1, isLocalOnly = true,
    )

    private fun pulled(body: String): PlanWorkoutDto =
        Api.json.decodeFromString(PlanWorkoutDto.serializer(), body)

    /** The outbox hop: queued payload JSON → decode → the body that leaves the device. */
    private fun PatchWorkoutRequest.overTheWire(): JsonObject {
        val payload = Api.json.encodeToString(PatchWorkoutRequest.serializer(), this)
        return outboxJson.decodeFromString(PatchWorkoutRequest.serializer(), payload).toWireBody()
    }

    private fun WorkoutEntity.patchOverTheWire(clear: Boolean = false): JsonObject =
        toPatchRequest(clearAdaptationType = clear).overTheWire()

    // ---- plan pull → Room ----

    @Test
    fun `server adaptation maps into the room row`() {
        for (type in listOf("REDUCE", "RESCHEDULE")) {
            val dto = pulled(
                """{"id":"w1","scheduledDate":"2026-09-01T00:00:00.000Z","workoutType":"TEMPO","adaptationType":"$type"}""",
            )
            assertEquals(type, dto.toWorkoutEntity("goal")!!.adaptationType)
            assertTrue(dto.adaptationTypeProvided)
        }
    }

    @Test
    fun `explicit null from the server clears the room column`() {
        val dto = pulled("""{"id":"w1","scheduledDate":"2026-09-01T00:00:00.000Z","adaptationType":null}""")
        assertNull(dto.toWorkoutEntity("goal")!!.adaptationType)
        assertNull(dto.adaptationType)
        assertTrue(dto.adaptationTypeProvided)
    }

    @Test
    fun `an omitted key is unset, not cleared`() {
        val dto = pulled("""{"id":"w1","scheduledDate":"2026-09-01T00:00:00.000Z"}""")
        assertEquals(AdaptationTypeWire.Unset, dto.adaptationType)
        assertFalse(dto.adaptationTypeProvided)
        assertNull(dto.toWorkoutEntity("goal")!!.adaptationType)
    }

    @Test
    fun `unknown server adaptation folds to null`() {
        for (raw in listOf("\"SWAP_TO_EASY\"", "123", "true")) {
            val dto = pulled("""{"id":"w1","scheduledDate":"2026-09-01T00:00:00.000Z","adaptationType":$raw}""")
            assertNull(dto.toWorkoutEntity("goal")!!.adaptationType)
        }
    }

    @Test
    fun `a pulled row mirrors the server statement on its next edit`() {
        val reduced = pulled(
            """{"id":"w1","scheduledDate":"2026-09-01T00:00:00.000Z","adaptationType":"REDUCE"}""",
        ).toWorkoutEntity("goal")!!
        assertEquals(JsonPrimitive("REDUCE"), reduced.toPatchRequest().overTheWire()["adaptationType"])

        val cleared = pulled(
            """{"id":"w1","scheduledDate":"2026-09-01T00:00:00.000Z","adaptationType":null}""",
        ).toWorkoutEntity("goal")!!
        assertNull(cleared.toPatchRequest().overTheWire()["adaptationType"])
    }

    @Test
    fun `a decoded payload re-encodes without an absent adaptation key`() {
        val dto = pulled("""{"id":"w1","scheduledDate":"2026-09-01T00:00:00.000Z"}""")
        assertFalse(Api.json.encodeToString(PlanWorkoutDto.serializer(), dto).contains("adaptationType"))
    }

    @Test
    fun `adaptation presence is reported per server workout id`() {
        val goal = Api.json.decodeFromString(
            PlanGoalDto.serializer(),
            """
            {"id":"g1","raceDate":"2026-09-27T00:00:00.000Z","workouts":[
              {"id":"w1","scheduledDate":"2026-09-01T00:00:00.000Z","adaptationType":"REDUCE"},
              {"id":"w2","scheduledDate":"2026-09-02T00:00:00.000Z","adaptationType":null},
              {"id":"w3","scheduledDate":"2026-09-03T00:00:00.000Z"}]}
            """.trimIndent(),
        )
        assertEquals(mapOf("w1" to true, "w2" to true, "w3" to false), goal.adaptationTypePresence())
    }

    // ---- pull merge ----

    @Test
    fun `clean row takes the server adaptation`() {
        val merged = mergeServerWorkouts(listOf(workout("w1")), listOf(workout("w1", "REDUCE")))
        assertEquals("REDUCE", merged.single().adaptationType)
    }

    @Test
    fun `explicit server null clears a clean local adaptation`() {
        val local = listOf(workout("w1", "RESCHEDULE"))
        // Without presence information the server wins outright
        assertNull(mergeServerWorkouts(local, listOf(workout("w1"))).single().adaptationType)
        assertNull(
            mergeServerWorkouts(local, listOf(workout("w1")), mapOf("w1" to true)).single().adaptationType,
        )
    }

    @Test
    fun `omitted key keeps the locally persisted adaptation and the rest of the server row`() {
        val merged = mergeServerWorkouts(
            listOf(workout("w1", "REDUCE")),
            listOf(workout("w1").copy(description = "server")),
            mapOf("w1" to false),
        )
        assertEquals("REDUCE", merged.single().adaptationType)
        assertEquals("server", merged.single().description)
    }

    @Test
    fun `omitted key still maps a server value and leaves never-adapted rows null`() {
        val merged = mergeServerWorkouts(
            listOf(workout("w1"), workout("w2", "REDUCE")),
            listOf(workout("w1", "RESCHEDULE"), workout("w2")),
            mapOf("w1" to false, "w2" to false),
        )
        assertEquals("RESCHEDULE", merged.first { it.id == "w1" }.adaptationType)
        assertEquals("REDUCE", merged.first { it.id == "w2" }.adaptationType)
        assertNull(mergeServerWorkouts(listOf(workout("w3")), listOf(workout("w3")), mapOf("w3" to false)).single().adaptationType)
    }

    @Test
    fun `dirty local adaptation survives the pull until the push is acknowledged`() {
        // queued REDUCE; the server still answers an explicit null
        val merged = mergeServerWorkouts(
            listOf(workout("w1", "REDUCE", dirty = true)),
            listOf(workout("w1")),
            mapOf("w1" to true),
        )
        assertEquals("REDUCE", merged.single().adaptationType)
        assertTrue(merged.single().dirty)
    }

    // ---- outbox → PATCH ----

    @Test
    fun `adapted row persists its adaptation over the outbox`() {
        val wire = workout("w1", "REDUCE").patchOverTheWire()
        assertEquals(JsonPrimitive("REDUCE"), wire["adaptationType"])
        assertFalse(wire.containsKey("clearAdaptationType"))
    }

    @Test
    fun `never-adapted row leaves the key off the wire`() {
        assertFalse(workout("w1").patchOverTheWire().containsKey("adaptationType"))
    }

    @Test
    fun `dropping a stored adaptation sends the explicit null`() {
        val req = workout("w1").toPatchRequest(clearAdaptationType = true)
        // the null cannot ride in the queued payload; the marker does
        val payload = Api.json.encodeToString(PatchWorkoutRequest.serializer(), req)
        assertTrue(payload.contains("\"clearAdaptationType\":true"))
        assertFalse(payload.contains("\"adaptationType\""))

        val wire = req.overTheWire()
        assertEquals(JsonNull, wire["adaptationType"])
        assertFalse(wire.containsKey("clearAdaptationType"))
    }

    @Test
    fun `a persisted value outranks a stale clear flag`() {
        val wire = workout("w1", "REDUCE").patchOverTheWire(clear = true)
        assertEquals(JsonPrimitive("REDUCE"), wire["adaptationType"])
    }

    @Test
    fun `unknown stored adaptation is not forwarded`() {
        assertFalse(workout("w1", "FOO").patchOverTheWire().containsKey("adaptationType"))
    }

    @Test
    fun `legacy outbox payload keeps its shape on the wire`() {
        val req = outboxJson.decodeFromString(PatchWorkoutRequest.serializer(), """{"isCompleted":true}""")
        assertFalse(req.clearAdaptationType)
        assertEquals("""{"isCompleted":true,"linkedActivityId":null}""", req.toWireBody().toString())
    }

    // ---- which edits clear ----

    @Test
    fun `only an edit that drops a known adaptation clears it on the server`() {
        val stored = workout("w1", "REDUCE")
        // un-complete
        assertTrue(clearsAdaptationType(stored, stored.copy(isCompleted = false, adaptationType = null)))
        // snapshot undo
        assertTrue(clearsAdaptationType(stored, workout("w1")))
        // apply, switch, plain edit, never stored
        assertFalse(clearsAdaptationType(workout("w1"), workout("w1", "REDUCE")))
        assertFalse(clearsAdaptationType(stored, workout("w1", "RESCHEDULE")))
        assertFalse(clearsAdaptationType(stored, workout("w1", "REDUCE").copy(description = "edit")))
        assertFalse(clearsAdaptationType(null, workout("w1")))
    }

    @Test
    fun `undoing an adaptation patches the explicit null and re-applying patches the value`() {
        val live = workout("w1", "REDUCE")
        val undone = workout("w1")
        val undo = undone.toPatchRequest(clearAdaptationType = clearsAdaptationType(live, undone))
        assertEquals(JsonNull, undo.overTheWire()["adaptationType"])

        val readapted = workout("w1", "RESCHEDULE")
        val redo = readapted.toPatchRequest(clearAdaptationType = clearsAdaptationType(undone, readapted))
        assertEquals(JsonPrimitive("RESCHEDULE"), redo.overTheWire()["adaptationType"])

        // restoring a snapshot over rows that never carried an adaptation stays silent
        val plain = workout("w2").toPatchRequest(clearAdaptationType = clearsAdaptationType(workout("w2"), workout("w2")))
        assertFalse(plain.overTheWire().containsKey("adaptationType"))
    }

    // ---- local plan upload ----

    @Test
    fun `uploaded adapted workout follows as a patch carrying its adaptation`() {
        val remap = remapUploadedPlan(
            goal = goal(),
            workouts = listOf(workout("w1", "REDUCE"), workout("w2")),
            serverGoalId = "server-goal",
            idMap = mapOf("w1" to "sw1", "w2" to "sw2"),
            workoutQueueItems = emptyMap(),
            goalQueueItems = emptyList(),
        )
        assertTrue(remap.workouts.first { it.id == "sw1" }.dirty)
        assertFalse(remap.workouts.first { it.id == "sw2" }.dirty)

        val patch = remap.reQueued.single()
        assertEquals(SyncManager.TYPE_WORKOUT_UPDATE, patch.entityType)
        assertEquals("sw1", patch.localId)
        val req = outboxJson.decodeFromString(PatchWorkoutRequest.serializer(), patch.payloadJson)
        assertEquals(JsonPrimitive("REDUCE"), req.toWireBody()["adaptationType"])
    }

    @Test
    fun `upload queues no adaptation patch for rows without a usable one`() {
        val remap = remapUploadedPlan(
            goal = goal(),
            workouts = listOf(workout("w1"), workout("w2", "FOO")),
            serverGoalId = "server-goal",
            idMap = mapOf("w1" to "sw1", "w2" to "sw2"),
            workoutQueueItems = emptyMap(),
            goalQueueItems = emptyList(),
        )
        assertTrue(remap.reQueued.isEmpty())
        assertTrue(remap.workouts.none { it.dirty })
    }

    // ---- the body that actually leaves the device ----

    @Test
    fun `patch bodies on the wire are omitted, string or null`() = runTest {
        repeat(3) {
            server.enqueue(
                MockResponse().setBody(
                    """{"id":"w1","scheduledDate":"2026-09-01T00:00:00.000Z","adaptationType":null}""",
                ),
            )
        }

        val echoes = listOf(
            api.patchWorkout("w1", workout("w1").patchOverTheWire()),
            api.patchWorkout("w1", workout("w1", "REDUCE").patchOverTheWire()),
            api.patchWorkout("w1", workout("w1").patchOverTheWire(clear = true)),
        )
        // the route answers the stored row; its explicit null decodes as "cleared"
        assertTrue(echoes.all { it.adaptationTypeProvided && it.adaptationType == null })

        val requests = (1..3).map { server.takeRequest() }
        assertTrue(requests.all { it.method == "PATCH" && it.path == "/api/mobile/v1/workouts/w1" })
        val bodies = requests.map { Api.json.parseToJsonElement(it.body.readUtf8()).jsonObject }
        assertTrue(bodies.all { !it.containsKey("clearAdaptationType") })
        // full workout state travels in every case
        assertTrue(bodies.all { it["workoutType"]!!.jsonPrimitive.content == "TEMPO" })
        assertFalse(bodies[0].containsKey("adaptationType"))
        assertEquals(JsonPrimitive("REDUCE"), bodies[1]["adaptationType"])
        assertEquals(JsonNull, bodies[2]["adaptationType"])
    }
}
