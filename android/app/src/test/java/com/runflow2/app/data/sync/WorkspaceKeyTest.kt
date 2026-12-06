package com.runflow2.app.data.sync

import com.runflow2.app.data.workspace.WorkspaceKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class WorkspaceKeyTest {
    @Test
    fun `account storage key uses the normalized origin and stable user id`() {
        val a = WorkspaceKey.Account("https://RUNFLOW.EXAMPLE:443/", "account-a")
        assertEquals("https://runflow.example", a.origin)
        assertEquals(a.storageKey, WorkspaceKey.Account("runflow.example", "account-a").storageKey)
        assertNotEquals(a.storageKey, WorkspaceKey.Account("runflow.example", "account-b").storageKey)
        assertNotEquals(a.storageKey, WorkspaceKey.Account("other.example", "account-a").storageKey)
        assertNotEquals(a.storageKey, WorkspaceKey.Account("runflow.example:8443", "account-a").storageKey)
        assertNotEquals(a.storageKey, WorkspaceKey.Guest.storageKey)
    }
}
