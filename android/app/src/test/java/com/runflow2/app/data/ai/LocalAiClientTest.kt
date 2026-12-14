package com.runflow2.app.data.ai

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

class LocalAiClientTest {

    @Test
    fun `normalizeBaseUrl enforces HTTPS in release and allows loopback only in debug`() {
        assertEquals(
            "https://api.openai.com/v1",
            LocalAiClient.normalizeBaseUrl("https://api.openai.com/v1/", allowDebugLoopback = false),
        )
        assertEquals(
            "http://localhost:11434/v1",
            LocalAiClient.normalizeBaseUrl("http://localhost:11434/v1/", allowDebugLoopback = true),
        )
        assertEquals(
            "http://10.0.2.2:11434/v1",
            LocalAiClient.normalizeBaseUrl("http://10.0.2.2:11434/v1", allowDebugLoopback = true),
        )

        // Release builds must reject cleartext even for localhost / 10.0.2.2
        assertThrows(IllegalArgumentException::class.java) {
            LocalAiClient.normalizeBaseUrl("http://10.0.2.2:11434/v1", allowDebugLoopback = false)
        }
        assertThrows(IllegalArgumentException::class.java) {
            LocalAiClient.normalizeBaseUrl("http://localhost:11434/v1", allowDebugLoopback = false)
        }
        assertThrows(IllegalArgumentException::class.java) {
            LocalAiClient.normalizeBaseUrl("http://example.com/v1", allowDebugLoopback = true)
        }
        assertThrows(IllegalArgumentException::class.java) {
            LocalAiClient.normalizeBaseUrl("https://user:pass@api.openai.com/v1", allowDebugLoopback = false)
        }
        assertThrows(IllegalArgumentException::class.java) {
            LocalAiClient.normalizeBaseUrl("https://api.openai.com/v1?foo=bar", allowDebugLoopback = false)
        }
    }

    @Test
    fun `buildRequest targets correct provider endpoints and auth headers`() {
        val openai = LocalAiClient.buildRequest(
            LocalAiCredentials(LocalAiProvider.OPENAI, "sk-test", "gpt-4o-mini", "https://api.openai.com/v1"),
            "sys",
            listOf("user" to "hi"),
            128,
            allowDebugLoopback = false,
        )
        assertEquals("https://api.openai.com/v1/chat/completions", openai.url.toString())
        assertEquals("Bearer sk-test", openai.header("Authorization"))

        val gemini = LocalAiClient.buildRequest(
            LocalAiCredentials(LocalAiProvider.GEMINI, "gem-key", "gemini-2.5-flash", "https://generativelanguage.googleapis.com/v1beta"),
            "sys",
            listOf("user" to "hi"),
            128,
            allowDebugLoopback = false,
        )
        assertEquals(
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
            gemini.url.toString(),
        )
        assertEquals("gem-key", gemini.header("x-goog-api-key"))

        val claude = LocalAiClient.buildRequest(
            LocalAiCredentials(LocalAiProvider.ANTHROPIC, "ant-key", "claude-sonnet-4-20250514", "https://api.anthropic.com/v1"),
            "sys",
            listOf("user" to "hi"),
            128,
            allowDebugLoopback = false,
        )
        assertEquals("https://api.anthropic.com/v1/messages", claude.url.toString())
        assertEquals("ant-key", claude.header("x-api-key"))
        assertEquals("2023-06-01", claude.header("anthropic-version"))
    }

    @Test
    fun `SSE delta parsers extract text tokens for all providers`() {
        assertEquals(
            "Hello",
            LocalAiClient.parseOpenAiDelta("""{"choices":[{"delta":{"content":"Hello"}}]}"""),
        )
        assertNull(LocalAiClient.parseOpenAiDelta("""{"choices":[{"delta":{}}]}"""))

        assertEquals(
            "Pace 4:30",
            LocalAiClient.parseGeminiDelta("""{"candidates":[{"content":{"parts":[{"text":"Pace "},{"text":"4:30"}]}}]}"""),
        )

        assertEquals(
            "Easy run",
            LocalAiClient.parseAnthropicDelta("""{"type":"content_block_delta","delta":{"type":"text_delta","text":"Easy run"}}"""),
        )
        assertNull(LocalAiClient.parseAnthropicDelta("""{"type":"message_start"}"""))
    }

    @Test
    fun `safeHttpErrorMessage returns allowlisted status messages without leaking bodies`() {
        assertTrue(LocalAiClient.safeHttpErrorMessage(401, "gpt-4o-mini").contains("Invalid API key"))
        assertTrue(LocalAiClient.safeHttpErrorMessage(429, "gpt-4o-mini").contains("Rate limit"))
        assertTrue(LocalAiClient.safeHttpErrorMessage(503, "gpt-4o-mini").contains("temporarily unavailable"))
    }

    @Test
    fun `invalid API keys are rejected with allowlisted error without leaking key material`() = runBlocking {
        val badKeys = listOf(
            "gem-secret\nheader-inject",
            "ant secret with spaces",
            "bad\u0007control",
            "non-ascii-\u200Bkey",
            "",
        )
        for (badKey in badKeys) {
            for (provider in listOf(LocalAiProvider.GEMINI, LocalAiProvider.ANTHROPIC, LocalAiProvider.OPENAI)) {
                val creds = LocalAiCredentials(provider, badKey, provider.defaultModel, provider.defaultBaseUrl)
                val ex = assertThrows(IllegalArgumentException::class.java) {
                    LocalAiClient.buildRequest(creds, "sys", listOf("user" to "hi"), 64, allowDebugLoopback = false)
                }
                assertEquals("Invalid API key format", ex.message)

                val res = LocalAiClient.testConnection(creds)
                assertTrue(res.isFailure)
                val msg = res.exceptionOrNull()?.message.orEmpty()
                assertEquals("Invalid API key format", msg)
                if (badKey.isNotEmpty()) {
                    assertFalse(msg.contains(badKey))
                    assertFalse(msg.contains("secret"))
                }
            }
        }
    }

    @Test
    fun `streamChat surfaces transport disconnects and oversized responses as failures`() = runBlocking {
        val server = MockWebServer()
        server.start()
        try {
            val baseUrl = server.url("/v1").toString().trimEnd('/')
            val creds = LocalAiCredentials(LocalAiProvider.OPENAI_COMPATIBLE, "sk-test-123", "gpt-4o-mini", baseUrl)
            val client = OkHttpClient.Builder().build()

            // 1) Mid-stream transport disconnect must fail, not terminate as clean EOF.
            server.enqueue(
                MockResponse()
                    .setResponseCode(200)
                    .setChunkedBody("data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}\n\n", 10)
                    .setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY),
            )
            var streamErr: Throwable? = null
            try {
                LocalAiClient.streamChat(creds, "sys", listOf("user" to "hi"), httpClient = client) {}
            } catch (t: Throwable) {
                streamErr = t
            }
            assertTrue("Expected IOException on mid-stream disconnect", streamErr is IOException)

            // 2) Oversized (>2MB) response must fail cleanly with cumulative byte budget error.
            val chunkLine = ": " + "x".repeat(1024) + "\n"
            val overTwoMb = chunkLine.repeat(2200) // ~2.25 MB
            server.enqueue(
                MockResponse()
                    .setResponseCode(200)
                    .addHeader("Content-Type", "text/event-stream")
                    .setBody(overTwoMb),
            )
            var sizeErr: Throwable? = null
            try {
                LocalAiClient.streamChat(creds, "sys", listOf("user" to "hi"), httpClient = client) {}
            } catch (t: Throwable) {
                sizeErr = t
            }
            assertTrue(sizeErr is IOException)
            assertEquals("AI provider response exceeded size limit.", sizeErr?.message)

            // 3) Server 500 body secret must not leak via testConnection.
            server.enqueue(
                MockResponse()
                    .setResponseCode(500)
                    .setBody("upstream failure secret-internal-stacktrace"),
            )
            val connRes = LocalAiClient.testConnection(creds, httpClient = client)
            assertTrue(connRes.isFailure)
            assertFalse(connRes.exceptionOrNull()?.message.orEmpty().contains("secret-internal-stacktrace"))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun `streamChat cancels underlying call when coroutine is cancelled`() = runBlocking {
        val server = MockWebServer()
        server.start()
        try {
            server.enqueue(
                MockResponse()
                    .setSocketPolicy(SocketPolicy.NO_RESPONSE),
            )
            val baseUrl = server.url("/v1").toString().trimEnd('/')
            val creds = LocalAiCredentials(LocalAiProvider.OPENAI_COMPATIBLE, "sk-test-123", "gpt-4o-mini", baseUrl)
            val client = OkHttpClient.Builder().build()

            val job = async {
                LocalAiClient.streamChat(creds, "sys", listOf("user" to "hi"), httpClient = client) {}
            }
            delay(100)
            job.cancel()
            var cancelled = false
            try {
                job.await()
            } catch (_: CancellationException) {
                cancelled = true
            }
            assertTrue(cancelled)
        } finally {
            server.shutdown()
        }
    }
}
