package com.runflow2.app.data.workspace

import com.runflow2.app.data.net.AuthState
import java.io.IOException
import org.junit.Assert.*
import org.junit.Test

class WorkspaceHandoffTest {
    @Test
    fun accountRequiresAnAuthenticatedIdBoundToTheConfiguredOrigin() {
        val origin = "https://runflow.example"
        val legacy = AuthState(initialized = true, loggedIn = true, userId = "account-a")
        assertSame(WorkspaceKey.Guest, WorkspaceKey.fromSession(origin, legacy))
        val bound = legacy.copy(origin = origin)
        assertSame(WorkspaceKey.Guest, WorkspaceKey.fromSession("https://other.example", bound))
        assertSame(WorkspaceKey.Guest, WorkspaceKey.fromSession(origin, bound.copy(userId = null)))
        assertSame(WorkspaceKey.Guest, WorkspaceKey.fromSession(origin, bound.copy(loggedIn = false)))
        assertEquals(
            WorkspaceKey.Account("RUNFLOW.EXAMPLE:443/", "account-a").databaseName,
            WorkspaceKey.fromSession(origin, bound).databaseName,
        )
    }

    @Test
    fun recordingPinsItsWorkspaceAndStaleHandlesCannotClaimTheNextWorkspace() {
        val handoff = WorkspaceHandoff<Any>()
        val a = Any()
        val guest = Any()
        val b = Any()
        handoff.activate(a)
        val recording = requireNotNull(handoff.acquire(a))
        assertThrows(IOException::class.java) { handoff.begin(a) }
        assertSame(a, handoff.active.value)
        handoff.release(recording)
        handoff.begin(a)
        assertNull(handoff.active.value)
        assertNull(handoff.acquire(a))
        handoff.activate(guest)
        handoff.begin(guest)
        handoff.activate(b)
        assertNull(handoff.acquire(a))
        assertThrows(IOException::class.java) { handoff.begin(guest) }
        val newRecording = requireNotNull(handoff.acquire(b))
        handoff.release(recording)
        assertThrows(IOException::class.java) { handoff.begin(b) }
        handoff.release(newRecording)
        handoff.begin(b)
    }
}
