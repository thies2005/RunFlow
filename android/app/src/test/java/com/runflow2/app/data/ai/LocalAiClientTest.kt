package com.runflow2.app.data.ai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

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
}
