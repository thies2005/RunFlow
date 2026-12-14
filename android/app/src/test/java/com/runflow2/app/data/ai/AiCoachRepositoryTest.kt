package com.runflow2.app.data.ai

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.runflow2.app.data.db.AppDatabase
import com.runflow2.app.data.net.AuthResponse
import com.runflow2.app.data.net.AuthStore
import com.runflow2.app.data.net.NetworkClient
import com.runflow2.app.data.net.UserDto
import com.runflow2.app.data.repo.SettingsRepository
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = android.app.Application::class, sdk = [30])
class AiCoachRepositoryTest {
    private lateinit var ctx: Context
    private lateinit var db: AppDatabase
    private lateinit var server: MockWebServer
    private lateinit var client: NetworkClient
    private lateinit var auth: AuthStore
    private lateinit var settings: SettingsRepository
    private lateinit var coach: AiCoachRepository

    @Before
    fun setUp() = runBlocking {
        ctx = ApplicationProvider.getApplicationContext()
        db = Room.inMemoryDatabaseBuilder(ctx, AppDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        server = MockWebServer().apply { start() }
        settings = SettingsRepository(ctx)
        settings.setServerUrl(server.url("/").toString())
        settings.setConnectionEnabled(true)
        auth = AuthStore(ctx)
        auth.state.first { it.initialized }
        auth.saveSession(AuthResponse("qa-token", "qa-refresh", user = UserDto("user1")))
        client = NetworkClient(auth, settings = settings)
        client.awaitReady()
        coach = AiCoachRepository(db, client, settings)
    }

    @After
    fun tearDown() {
        coach.cancelStreaming()
        client.retire()
        server.shutdown()
        db.close()
    }

    @Test
    fun `parseHttpErrorMessage surfaces JSON error and strips Error prefix`() {
        assertEquals(
            "Daily AI message limit reached. Resets at midnight UTC.",
            parseHttpErrorMessage(
                429,
                """{"error":"Error: Daily AI message limit reached. Resets at midnight UTC.","errorCode":"USER_LIMIT_REACHED"}""",
            ),
        )
        assertEquals(
            "Please add your own API key in AI Settings.",
            parseHttpErrorMessage(
                403,
                """{"error":"Please add your own API key in AI Settings.","errorCode":"NOT_CONFIGURED"}""",
            ),
        )
        assertEquals(
            "The AI service is temporarily unavailable. Please try again shortly.",
            parseHttpErrorMessage(
                503,
                """{"error":"The AI service is temporarily unavailable. Please try again shortly.","errorCode":"PROVIDER_UNAVAILABLE"}""",
            ),
        )
    }

    @Test
    fun `parseHttpErrorMessage handles 401 session vs provider auth and non-JSON fallbacks`() {
        assertEquals(
            "Session expired. Please sign in again.",
            parseHttpErrorMessage(401, """{"error":"Unauthorized"}"""),
        )
        assertEquals(
            "Session expired. Please sign in again.",
            parseHttpErrorMessage(401, ""),
        )
        assertEquals(
            "Your API key was rejected by the provider. Please check your AI settings.",
            parseHttpErrorMessage(
                401,
                """{"error":"Your API key was rejected by the provider. Please check your AI settings.","errorCode":"AUTH_FAILED"}""",
            ),
        )
        assertEquals(
            "AI coach is not enabled for your account.",
            parseHttpErrorMessage(403, "<html>Forbidden</html>"),
        )
        assertEquals(
            "AI service temporarily unavailable (502)",
            parseHttpErrorMessage(502, "<html>Bad Gateway</html>"),
        )
        assertEquals(
            "AI service temporarily unavailable (504)",
            parseHttpErrorMessage(504, ""),
        )
    }

    @Test
    fun `readBoundedBody caps oversized payloads safely`() {
        val huge = "x".repeat(40_000).toResponseBody("text/plain".toMediaType())
        val read = readBoundedBody(huge, maxBytes = 1024L)
        assertEquals(1024, read.length)
    }

    @Test
    fun `send surfaces 429 JSON error message and clears optimistic messages`() = runBlocking {
        server.enqueue(
            MockResponse()
                .setResponseCode(429)
                .addHeader("Content-Type", "application/json")
                .setBody("""{"error":"Daily AI message limit reached.","errorCode":"USER_LIMIT_REACHED"}""")
        )

        coach.send("s1", "How was my run?")
        awaitStreamingFinished()

        assertEquals("Daily AI message limit reached.", coach.error.value)
        assertTrue(db.chatDao().observeForSession("s1").first().isEmpty())
    }

    @Test
    fun `send falls back to unavailable message on non-JSON 503`() = runBlocking {
        server.enqueue(
            MockResponse()
                .setResponseCode(503)
                .setBody("<html>Service Unavailable</html>")
        )

        coach.send("s2", "Plan tomorrow")
        awaitStreamingFinished()

        assertEquals("AI service temporarily unavailable (503)", coach.error.value)
        assertTrue(db.chatDao().observeForSession("s2").first().isEmpty())
    }

    @Test
    fun `send distinguishes BYOK 401 AUTH_FAILED from expired session 401`() = runBlocking {
        // 1) BYOK 401 with AUTH_FAILED (refresh fails, original 401 body returned)
        server.enqueue(
            MockResponse()
                .setResponseCode(401)
                .addHeader("Content-Type", "application/json")
                .setBody("""{"error":"Your API key was rejected by the provider. Please check your AI settings.","errorCode":"AUTH_FAILED"}""")
        )
        server.enqueue(MockResponse().setResponseCode(401).setBody("""{"error":"Invalid refresh token"}"""))

        coach.send("s3", "Test key")
        awaitStreamingFinished()

        assertEquals(
            "Your API key was rejected by the provider. Please check your AI settings.",
            coach.error.value,
        )

        // 2) Session 401 with generic Unauthorized
        server.enqueue(
            MockResponse()
                .setResponseCode(401)
                .addHeader("Content-Type", "application/json")
                .setBody("""{"error":"Unauthorized"}""")
        )
        server.enqueue(MockResponse().setResponseCode(401).setBody("""{"error":"Invalid refresh token"}"""))

        coach.send("s4", "Hello")
        awaitStreamingFinished()

        assertEquals("Session expired. Please sign in again.", coach.error.value)
    }

    @Test
    fun `send strips Error prefix from SSE error events`() = runBlocking {
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .addHeader("Content-Type", "text/event-stream")
                .setBody(
                    "data: {\"sessionId\":\"s5\"}\n\n" +
                        "data: {\"error\":\"Error: AI provider is temporarily rate-limited.\",\"errorCode\":\"RATE_LIMITED\"}\n\n"
                )
        )

        coach.send("s5", "Analyze week")
        awaitStreamingFinished()

        assertEquals("AI provider is temporarily rate-limited.", coach.error.value)
        assertTrue(db.chatDao().observeForSession("s5").first().isEmpty())
    }


    @Test
    fun `send persists v2 visual cards reconciles sessionId and passes mode and modelOverride`() = runBlocking {
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .addHeader("Content-Type", "text/event-stream")
                .setBody(
                    "data: {\"sessionId\":\"srv-reconciled\"}\n\n" +
                        "data: {\"card\":{\"type\":\"decoupling_trends\",\"data\":{\"sport\":\"RUN\",\"points\":[]}}}\n\n" +
                        "data: {\"token\":\"Great durability.\"}\n\n" +
                        "data: [DONE]\n\n"
                )
        )

        var reconciled: String? = null
        coach.send(
            sessionId = "local-s1",
            text = "How is my decoupling?",
            mode = "deep",
            modelOverride = "gemini-2.5-pro",
            onSessionReconciled = { reconciled = it },
        )
        awaitStreamingFinished()

        assertEquals("srv-reconciled", reconciled)
        val req = server.takeRequest()
        val reqBody = req.body.readUtf8()
        assertTrue(reqBody.contains("\"mode\":\"deep\""))
        assertTrue(reqBody.contains("\"modelOverride\":\"gemini-2.5-pro\""))

        val msgs = db.chatDao().observeForSession("srv-reconciled").first()
        assertEquals(2, msgs.size)
        assertEquals("Great durability.", msgs[1].content)
        assertTrue(msgs[1].cardsJson?.contains("decoupling_trends") == true)
    }

    @Test
    fun `ensureActivitySession reuses cached activity session and newChat forActivity preserves main session`() = runBlocking {
        settings.setAiSessionId("main-session")
        db.chatDao().upsert(
            com.runflow2.app.data.db.ChatMessageEntity(
                id = "m1",
                sessionId = "act-session-99",
                role = "user",
                content = "How was my pacing?",
                createdAt = 1000L,
                activityId = "act-1",
            )
        )

        assertEquals("act-session-99", coach.ensureActivitySession("act-1"))

        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .addHeader("Content-Type", "application/json")
                .setBody("{\"session\":{\"id\":\"act-fresh-2\"}}")
        )
        val fresh = coach.newChat(forActivity = true)
        assertEquals("act-fresh-2", fresh)
        assertEquals("main-session", settings.settingsOnce().aiSessionId)
    }

    @Test
    fun `markdown parser strips meal and water widget HTML comments`() {
        val blocks = com.runflow2.app.core.text.MarkdownParser.parse(
            "Logged your recovery meal!\n<!-- MEAL_LOGGED_WIDGET:{\"calories\":650} -->\n<!-- WATER_LOGGED_WIDGET:{\"ml\":500} -->"
        )
        assertEquals(1, blocks.size)
        val para = blocks[0] as com.runflow2.app.core.text.MdBlock.Paragraph
        assertEquals("Logged your recovery meal!", para.spans.joinToString("") { it.text })
    }

    @Test
    fun `applyPlanChange and undoPlanChange handle success and 409 conflict`() = runBlocking {
        settings.setUploadPlansEnabled(true)
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .addHeader("Content-Type", "application/json")
                .setBody("{\"receiptId\":\"rcpt-123\"}")
        )
        val ops = kotlinx.serialization.json.JsonArray(emptyList())
        val applied = coach.applyPlanChange("goal-1", ops, 3, "hash-abc")
        assertEquals(PlanChangeActionResult.Applied("rcpt-123"), applied)

        server.enqueue(
            MockResponse()
                .setResponseCode(409)
                .addHeader("Content-Type", "application/json")
                .setBody("{\"error\":\"Revision conflict\"}")
        )
        val conflict = coach.undoPlanChange("goal-1", "rcpt-123")
        assertTrue(conflict is PlanChangeActionResult.Conflict)
    }


    @Test
    fun `applyPlanChange returns clear consent error when uploadPlansEnabled is false`() = runBlocking {
        settings.setUploadPlansEnabled(false)
        val res = coach.applyPlanChange("goal-1", kotlinx.serialization.json.JsonArray(emptyList()), 1, "hash-1")
        assertTrue(res is PlanChangeActionResult.Error)
        assertTrue((res as PlanChangeActionResult.Error).message.contains("Plan Upload"))
    }

    @Test
    fun `sendLocal rejects mismatched provider sessionId and never leaks cross-provider history`() = runBlocking {
        val store = LocalAiCredentialStore(ctx, "ws_h2_${System.nanoTime()}")
        val baseUrl = server.url("/v1").toString().trimEnd('/')
        store.saveConfig(
            provider = LocalAiProvider.OPENAI_COMPATIBLE,
            apiKey = "sk-local-test",
            model = "gpt-4o-mini",
            baseUrl = baseUrl,
        )
        val localCoach = AiCoachRepository(db, client, settings, localAiStore = store)
        val foreignSessionId = "local-anthropic-deadbeef-general"
        db.chatDao().upsert(
            com.runflow2.app.data.db.ChatMessageEntity(
                id = "foreign-1",
                sessionId = foreignSessionId,
                role = "user",
                content = "ANTHROPIC_SECRET_HISTORY",
                createdAt = 1000L,
            ),
        )

        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .addHeader("Content-Type", "text/event-stream")
                .setBody("data: {\"choices\":[{\"delta\":{\"content\":\"Fresh answer\"}}]}\n\ndata: [DONE]\n\n"),
        )

        var reconciledSession: String? = null
        localCoach.sendLocal(
            sessionId = foreignSessionId,
            text = "How should I taper?",
            onSessionReconciled = { reconciledSession = it },
        )
        localCoach.streaming.first { !it }

        val reqBody = server.takeRequest().body.readUtf8()
        assertFalse(reqBody.contains("ANTHROPIC_SECRET_HISTORY"))
        assertTrue(reqBody.contains("How should I taper?"))

        val expectedPrefix = localCoach.localScopePrefix(LocalAiProvider.OPENAI_COMPATIBLE, baseUrl)
        assertTrue(reconciledSession != null && reconciledSession!!.startsWith(expectedPrefix))
        assertNotEquals(foreignSessionId, reconciledSession)
        val newMsgs = db.chatDao().observeForSession(reconciledSession!!).first()
        assertEquals(2, newMsgs.size)
        assertEquals("Fresh answer", newMsgs[1].content)
        localCoach.cancelStreaming()
    }

    @Test
    fun `sendLocal does not duplicate user prompt on retry and keeps activity sessions independent`() = runBlocking {
        val store = LocalAiCredentialStore(ctx, "ws_m6_${System.nanoTime()}")
        val baseUrl = server.url("/v1").toString().trimEnd('/')
        store.saveConfig(
            provider = LocalAiProvider.OPENAI_COMPATIBLE,
            apiKey = "sk-local-test",
            model = "gpt-4o-mini",
            baseUrl = baseUrl,
        )
        val localCoach = AiCoachRepository(db, client, settings, localAiStore = store)

        val generalSession = localCoach.ensureLocalSession(activityId = null)
        assertEquals(generalSession, settings.settingsOnce().localAiSessionId)

        val actSession = localCoach.ensureLocalSession(activityId = "act-42")
        val actNewSession = localCoach.startNewLocalSession(activityId = "act-42")
        assertNotEquals(generalSession, actSession)
        assertNotEquals(actSession, actNewSession)
        // General session preference must remain untouched when creating/resetting activity sessions.
        assertEquals(generalSession, settings.settingsOnce().localAiSessionId)

        // 1) First send fails (500)
        server.enqueue(MockResponse().setResponseCode(500).setBody("server err"))
        localCoach.sendLocal(sessionId = generalSession, text = "Retry me once")
        localCoach.streaming.first { !it }

        assertEquals("Retry me once", localCoach.lastFailedPrompt.value)
        assertTrue(db.chatDao().observeForSession(generalSession).first().isEmpty())

        // 2) Retry succeeds — only ONE user turn should exist in Room and in the outgoing payload
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .addHeader("Content-Type", "text/event-stream")
                .setBody("data: {\"choices\":[{\"delta\":{\"content\":\"Recovered\"}}]}\n\ndata: [DONE]\n\n"),
        )
        localCoach.sendLocal(sessionId = generalSession, text = "Retry me once")
        localCoach.streaming.first { !it }
        server.takeRequest() // discard failed 500 request
        val retryReq = server.takeRequest().body.readUtf8()
        val occurrences = Regex("Retry me once").findAll(retryReq).count()
        assertEquals(1, occurrences)

        val msgs = db.chatDao().observeForSession(generalSession).first()
        assertEquals(2, msgs.size)
        assertEquals("user", msgs[0].role)
        assertEquals("Retry me once", msgs[0].content)
        assertEquals("assistant", msgs[1].role)
        assertEquals("Recovered", msgs[1].content)
        localCoach.cancelStreaming()
    }

    private suspend fun awaitStreamingFinished() {
        coach.streaming.first { !it }
    }
}
