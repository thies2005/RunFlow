package com.runflow2.app.core.export

import android.content.Context
import java.io.File

internal fun exportDirectory(context: Context, workspaceStorageKey: String?): File {
    val directory = File(context.cacheDir, "exports")
    return (workspaceStorageKey?.let { File(directory, it) } ?: directory).apply { mkdirs() }
}
