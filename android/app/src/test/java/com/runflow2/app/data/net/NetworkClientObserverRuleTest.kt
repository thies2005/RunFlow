package com.runflow2.app.data.net

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.Description
import org.junit.runners.model.Statement

class NetworkClientObserverRuleTest {
    @Test
    fun failedTestLeavesNoOriginObserverForTheNextTest() {
        val observers = NetworkClientObserverRule()
        val urls = MutableStateFlow("https://first.example")
        val failure = AssertionError("simulated test failure")
        val body = object : Statement() {
            override fun evaluate() {
                val client = NetworkClient(null, scope = observers.scope, serverUrlFlow = urls)
                runBlocking { withTimeout(5_000) { client.awaitReady() } }
                assertEquals(1, urls.subscriptionCount.value)
                throw failure
            }
        }

        val thrown = assertThrows(AssertionError::class.java) {
            observers.apply(body, Description.EMPTY).evaluate()
        }
        assertSame(failure, thrown)
        assertTrue(observers.scope.coroutineContext.job.isCompleted)
        assertEquals(0, urls.subscriptionCount.value)
    }
}
