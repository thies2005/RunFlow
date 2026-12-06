package com.runflow2.app.data.workspace

import java.io.IOException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

/** Excludes workspace changes while a recording or local restore owns the active handle. */
internal class WorkspaceHandoff<T : Any> {
    private val current = MutableStateFlow<T?>(null)
    val active = current.asStateFlow()
    private var lease: Lease<T>? = null

    class Lease<T : Any>(val workspace: T)

    @Synchronized
    fun acquire(workspace: T): Lease<T>? {
        if (current.value !== workspace || lease != null) return null
        return Lease(workspace).also { lease = it }
    }

    @Synchronized
    fun release(held: Lease<T>) {
        if (lease === held) lease = null
    }

    @Synchronized
    fun begin(expected: T) {
        if (current.value !== expected) throw IOException("Workspace changed. Try again.")
        if (lease != null) throw IOException("Finish the recording or restore before changing workspaces.")
        current.value = null
    }

    @Synchronized
    fun activate(workspace: T) {
        check(current.value == null && lease == null)
        current.value = workspace
    }
}
