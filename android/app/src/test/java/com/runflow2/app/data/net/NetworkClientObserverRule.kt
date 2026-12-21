package com.runflow2.app.data.net

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking
import org.junit.rules.ExternalResource

/** Retiring a client leaves its settings observers running against the shared DataStore. */
class NetworkClientObserverRule : ExternalResource() {
    private val job = SupervisorJob()
    val scope = CoroutineScope(job + Dispatchers.IO)

    override fun after() = runBlocking {
        job.cancelAndJoin()
    }
}
