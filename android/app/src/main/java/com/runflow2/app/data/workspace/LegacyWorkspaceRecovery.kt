package com.runflow2.app.data.workspace

import android.content.Context
import android.database.DatabaseErrorHandler
import android.database.sqlite.SQLiteDatabase
import androidx.room.Room
import com.runflow2.app.core.export.LocalBackupManager
import com.runflow2.app.core.util.AppLog
import com.runflow2.app.data.db.AppDatabase
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** A legacy history that cannot be converted. The raw archive from [LegacyWorkspaceRecovery.export] remains. */
internal class LegacyRecoveryException(message: String, cause: Throwable? = null) : IOException(message, cause)

/**
 * The old database path is reserved for recovery. No active workspace opens or migrates it.
 *
 * Two exports exist and must not be confused:
 * - [export] zips the original bytes with its WAL or journal as evidence. RunFlow cannot
 *   restore it.
 * - [prepareBackup] reads a throwaway private copy and produces a normal .runflow.json that
 *   Settings Import restores into the Guest workspace.
 */
internal class LegacyWorkspaceRecovery(context: Context) {
    private val appContext = context.applicationContext
    private val database = appContext.getDatabasePath("runflow.db")
    val available: Boolean get() = database.isFile

    fun export(output: OutputStream) {
        check(available) { "Legacy workspace is unavailable" }
        ZipOutputStream(output).use { zip ->
            // Preserve a hot rollback journal or WAL without opening the legacy database.
            for (file in listOf(database, File("$database-wal"), File("$database-journal"))) {
                if (!file.isFile) continue
                zip.putNextEntry(ZipEntry(file.name))
                file.inputStream().use { it.copyTo(zip) }
                zip.closeEntry()
            }
        }
    }

    /** A complete, validated backup file held in memory until the user chooses where to save it. */
    class Backup internal constructor(
        private val content: ByteArray,
        val summary: LocalBackupManager.Summary,
    ) {
        fun writeTo(output: OutputStream) {
            output.write(content)
            output.flush()
        }
    }

    /**
     * Converts the legacy history into a normal RunFlow backup.
     *
     * Only a private copy is opened, taken together with its WAL and rollback journal so
     * pages that were committed but never checkpointed are seen. The original is never
     * opened and stays untouched as evidence. The copy is migrated v18 -> v19, exported
     * with no settings attached, and put through the same validation Settings Import
     * applies, so a backup that reaches the caller is known to be restorable.
     *
     * Importing stays a separate, explicit step. Nothing here touches the active workspace,
     * its settings, the replay outbox, or decides who the data belonged to.
     */
    suspend fun prepareBackup(): Backup = recoveryLock.withLock {
        withContext(Dispatchers.IO) {
            if (!available) throw LegacyRecoveryException(UNAVAILABLE)
            val root = File(appContext.cacheDir, TEMP_DIRECTORY)
            removeLeftoverCopies(root)
            val directory = File(root, UUID.randomUUID().toString())
            try {
                readBackup(directory)
            } catch (e: LegacyRecoveryException) {
                throw e
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                throw LegacyRecoveryException(UNREADABLE, e)
            } finally {
                if (!directory.deleteRecursively()) {
                    AppLog.w(TAG, "Could not remove the temporary legacy recovery copy")
                }
            }
        }
    }

    private suspend fun readBackup(directory: File): Backup {
        if (!directory.mkdirs() && !directory.isDirectory) throw LegacyRecoveryException(COPY_FAILED)
        val copy = copyForRecovery(directory)
        currentCoroutineContext().ensureActive()
        requireSqliteFile(copy)
        val version = readSchemaVersion(copy)
        // Room never leaves a database at version 0; that is an empty file, not a history.
        if (version == 0) throw LegacyRecoveryException(NOT_A_DATABASE)
        if (version != CONVERTIBLE_VERSION) {
            throw LegacyRecoveryException(
                "The older data was saved by a version of RunFlow this build cannot convert (database version $version).",
            )
        }
        return exportCopy(copy)
    }

    private fun copyForRecovery(directory: File): File {
        val copy = File(directory, database.name)
        try {
            database.copyTo(copy, overwrite = true)
            // Committed pages can still live in an uncheckpointed WAL or a hot rollback journal.
            for (suffix in SIDEARS) {
                File(database.path + suffix).takeIf { it.isFile }?.copyTo(File(copy.path + suffix), overwrite = true)
            }
        } catch (e: IOException) {
            throw LegacyRecoveryException(COPY_FAILED, e)
        }
        return copy
    }

    private fun requireSqliteFile(copy: File) {
        if (readFileHeader(copy)?.contentEquals(SQLITE_HEADER) == true) return
        // SQLite keeps the first page in the database file. Should this one be empty anyway,
        // let SQLite decide whether the copied WAL holds the database.
        if (copy.length() == 0L && File(copy.path + "-wal").length() > 0) return
        throw LegacyRecoveryException(NOT_A_DATABASE)
    }

    private fun readFileHeader(file: File): ByteArray? = file.inputStream().use { input ->
        val header = ByteArray(SQLITE_HEADER.size)
        var offset = 0
        while (offset < header.size) {
            val count = input.read(header, offset, header.size - offset)
            if (count < 0) break
            offset += count
        }
        if (offset == header.size) header else null
    }

    /**
     * SQLite reports the committed version only after replaying the copied WAL and rolling
     * back a hot journal, so the header of the main file alone is not trusted. Opened
     * read-write because that recovery writes, and only ever to the private copy.
     */
    private fun readSchemaVersion(copy: File): Int = SQLiteDatabase.openDatabase(
        copy.path, null, SQLiteDatabase.OPEN_READWRITE, DatabaseErrorHandler { },
    ).use { it.version }

    private suspend fun exportCopy(copy: File): Backup {
        val migrated = Room.databaseBuilder(appContext, AppDatabase::class.java, copy.path)
            // Only the reviewed step is registered. Any other version fails instead of being recreated.
            .addMigrations(AppDatabase.MIGRATION_18_19, AppDatabase.MIGRATION_19_20, AppDatabase.MIGRATION_20_21, AppDatabase.MIGRATION_21_22, AppDatabase.MIGRATION_22_23, AppDatabase.MIGRATION_23_24)
            .build()
        try {
            // No settings are attached: nothing is read from or written to them, and a later
            // restore of this file will not apply analytics settings.
            val manager = LocalBackupManager(migrated)
            val content = manager.exportToString().toByteArray(Charsets.UTF_8)
            // The import checks, including their size limit, run before the caller sees a file.
            val prepared = try {
                manager.prepareImportFrom(ByteArrayInputStream(content))
            } catch (e: IllegalArgumentException) {
                // The import checks throw this with the exact reason; nothing else here does.
                val reason = e.message?.takeIf { it.isNotBlank() }?.let { " ($it)" }.orEmpty()
                throw LegacyRecoveryException(NOT_RESTORABLE + reason, e)
            }
            return Backup(
                content,
                LocalBackupManager.Summary(
                    profilesCount = prepared.profiles.size,
                    goalsCount = prepared.goals.size,
                    workoutsCount = prepared.workouts.size,
                    activitiesCount = prepared.activities.size,
                    dailyEntriesCount = prepared.dailyEntries.size,
                    planSnapshotsCount = prepared.planSnapshots.size,
                ),
            )
        } finally {
            migrated.close()
        }
    }

    /** Copies abandoned by a killed process only ever leave with the next attempt. */
    private fun removeLeftoverCopies(root: File) {
        root.listFiles()?.filter { it.isDirectory }?.forEach {
            if (!it.deleteRecursively()) AppLog.w(TAG, "Could not remove a leftover legacy recovery copy")
        }
    }

    companion object {
        /** Last schema written under the pre-workspace database name. Earlier ones are not converted. */
        internal const val CONVERTIBLE_VERSION = 18
        /** Cache directory holding the private copy while it is read. */
        internal const val TEMP_DIRECTORY = "legacy-recovery"
        private const val TAG = "LegacyRecovery"
        private const val UNAVAILABLE = "The older local data is no longer available on this device."
        private const val COPY_FAILED = "Could not create a temporary copy of the older data."
        private const val NOT_A_DATABASE = "The older data is not a database file RunFlow can read."
        private const val UNREADABLE = "The older data could not be read. It may be damaged or come from a version of RunFlow this build cannot convert."
        private const val NOT_RESTORABLE = "The older data could not be converted into a backup that Restore backup would accept."
        private val SIDEARS = listOf("-wal", "-journal")
        private val SQLITE_HEADER = "SQLite format 3\u0000".toByteArray(Charsets.ISO_8859_1)
        /** One conversion at a time: a second one would otherwise sweep the first one's copy. */
        private val recoveryLock = Mutex()
    }
}
