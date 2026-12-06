package com.runflow2.app.data.workspace

import android.app.Application
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.runflow2.app.core.export.LocalBackupManager
import com.runflow2.app.data.db.AppDatabase
import com.runflow2.app.data.net.Api
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.zip.ZipInputStream
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35])
class LegacyWorkspaceRecoveryTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val legacy: File get() = context.getDatabasePath("runflow.db")
    private val copies: File get() = File(context.cacheDir, LegacyWorkspaceRecovery.TEMP_DIRECTORY)
    private val schema: JsonObject by lazy {
        checkNotNull(javaClass.getResourceAsStream("/com.runflow2.app.data.db.AppDatabase/18.json"))
            .bufferedReader().use { Api.json.parseToJsonElement(it.readText()).jsonObject }
            .getValue("database").jsonObject
    }
    private val tables: Map<String, JsonObject> by lazy {
        schema.getValue("entities").jsonArray
            .associate { it.jsonObject.getValue("tableName").jsonPrimitive.content to it.jsonObject }
    }

    @After
    fun removeFixtures() {
        listOf("", "-wal", "-shm", "-journal").forEach { File(legacy.path + it).delete() }
        copies.deleteRecursively()
    }

    @Test
    fun uncheckpointedVersion18HistoryBecomesARestorableBackupAndTheOriginalStaysUntouched() = runBlocking {
        installLegacyDatabase(version = 18, rows = ::populateHistory)
        assertTrue("fixture must leave committed pages in the WAL", File(legacy.path + "-wal").length() > 0)
        assertEquals("fixture must keep its history out of the main file", 0, versionWithoutWal(legacy))
        // What a killed process leaves behind: the WAL, its shared-memory index, and an older private copy.
        File(legacy.path + "-shm").writeBytes(ByteArray(32_768))
        File(copies, "abandoned").apply { mkdirs() }.resolve("runflow.db").writeText("stale copy")
        val before = snapshotLegacyFiles()
        assertEquals(setOf("runflow.db", "runflow.db-wal", "runflow.db-shm"), before.keys)

        val backup = LegacyWorkspaceRecovery(context).prepareBackup()
        val content = backupBytes(backup)

        assertEquals(LocalBackupManager.Summary(1, 1, 1, 1, 1, 1), backup.summary)
        val text = content.toString(Charsets.UTF_8)
        for (keptBehind in listOf(PENDING_OUTBOX, DEAD_OUTBOX, SYNC_POSITION, "analyticsSettings")) {
            assertFalse(keptBehind, text.contains(keptBehind))
        }
        val root = Api.json.parseToJsonElement(text).jsonObject
        assertEquals("runflow-backup", root.getValue("format").jsonPrimitive.content)
        // Exported as it was found. Only an explicit restore decides what the Guest workspace makes of it.
        val exportedActivity = root.getValue("activities").jsonArray.single().jsonObject
        assertEquals("srv-1", exportedActivity.getValue("serverId").jsonPrimitive.content)
        assertTrue(exportedActivity.getValue("dirty").jsonPrimitive.boolean)

        // The two steps Settings Import performs, into the Guest workspace database.
        withWorkspaceDatabase(WorkspaceKey.Guest) { guest ->
            assertNull("preparing must not write the active workspace", guest.profileDao().get())
            val manager = LocalBackupManager(guest)
            manager.applyPrepared(manager.prepareImportFrom(ByteArrayInputStream(content)))
            val activity = guest.activityDao().all().single()
            assertEquals("act-1", activity.id)
            assertEquals(5000.0, activity.distanceMeters, 0.0)
            assertNull(activity.serverId)
            assertFalse(activity.dirty)
            assertTrue(guest.goalDao().byId("goal-1")!!.isLocalOnly)
            val workout = guest.workoutDao().forGoal("goal-1").single()
            assertEquals("act-1", workout.activityId)
            assertFalse(workout.dirty)
            assertEquals(48, guest.dailyEntryDao().byDate("2026-11-01")!!.restingHr)
            assertEquals("Legacy chat", guest.chatDao().newestForActivity("act-1")!!.content)
            assertEquals("Legacy Athlete", guest.profileDao().get()!!.name)
            // The outbox and sync position were never exported, so a restore replays nothing.
            assertEquals(0, guest.syncQueueDao().pendingCount())
            assertEquals(0, guest.syncQueueDao().failedCount())
        }

        assertSameFiles(before, snapshotLegacyFiles())
        assertTrue("temporary copies must be removed", copies.listFiles().orEmpty().isEmpty())
    }

    @Test
    fun earlierSchemaIsRefusedByMessageWhileTheOriginalAndTheRawArchiveStayIntact() = runBlocking {
        installLegacyDatabase(version = 17, rows = ::populateHistory)
        val before = snapshotLegacyFiles()
        val recovery = LegacyWorkspaceRecovery(context)

        val error = runCatching { recovery.prepareBackup() }.exceptionOrNull()

        assertTrue("$error", error is LegacyRecoveryException)
        assertTrue(error!!.message!!.contains("17"))
        assertSameFiles(before, snapshotLegacyFiles())
        assertTrue(copies.listFiles().orEmpty().isEmpty())
        assertRawArchive(recovery, before)
    }

    @Test
    fun fileThatIsNotADatabaseIsRefusedByMessageAndNeverOpened() = runBlocking {
        legacy.parentFile?.mkdirs()
        legacy.writeText("synthetic original")
        File(legacy.path + "-wal").writeText("synthetic journal")
        val before = snapshotLegacyFiles()
        val recovery = LegacyWorkspaceRecovery(context)

        val error = runCatching { recovery.prepareBackup() }.exceptionOrNull()

        assertTrue("$error", error is LegacyRecoveryException)
        assertTrue(error!!.message!!.contains("not a database"))
        assertSameFiles(before, snapshotLegacyFiles())
        assertTrue(copies.listFiles().orEmpty().isEmpty())
        assertRawArchive(recovery, before)
    }

    @Test
    fun missingLegacyDataIsReportedAsUnavailable() = runBlocking {
        val recovery = LegacyWorkspaceRecovery(context)

        assertFalse(recovery.available)
        val error = runCatching { recovery.prepareBackup() }.exceptionOrNull()

        assertTrue("$error", error is LegacyRecoveryException)
        assertTrue(error!!.message!!.contains("no longer available"))
    }

    @Test
    fun historyThatRestoreWouldRejectIsReportedInsteadOfHandedOutAsABackup() = runBlocking {
        installLegacyDatabase(version = 18, wal = false) { sqlite ->
            populateHistory(sqlite)
            insert(sqlite, "workouts", mapOf(
                "id" to "w2", "goalId" to "goal-1", "scheduledDate" to 1L, "workoutType" to "EASY",
                "phase" to "BASE", "description" to "", "activityId" to "missing-activity",
            ))
        }
        // Rollback-journal databases leave an emptied journal next to the file.
        File(legacy.path + "-journal").createNewFile()
        val before = snapshotLegacyFiles()
        assertEquals(setOf("runflow.db", "runflow.db-journal"), before.keys)

        val error = runCatching { LegacyWorkspaceRecovery(context).prepareBackup() }.exceptionOrNull()

        assertTrue("$error", error is LegacyRecoveryException)
        assertTrue(error!!.message!!.contains("Restore backup"))
        assertTrue(error.message!!.contains("missing-activity"))
        assertSameFiles(before, snapshotLegacyFiles())
        assertTrue(copies.listFiles().orEmpty().isEmpty())
    }

    @Test
    fun historyWithoutRecordsStillProducesAValidEmptyBackup() = runBlocking {
        installLegacyDatabase(version = 18)

        val backup = LegacyWorkspaceRecovery(context).prepareBackup()

        assertEquals(0, backup.summary.totalCount)
        withWorkspaceDatabase(WorkspaceKey.Guest) { guest ->
            val manager = LocalBackupManager(guest)
            manager.applyPrepared(manager.prepareImportFrom(ByteArrayInputStream(backupBytes(backup))))
            assertNull(guest.profileDao().get())
            assertEquals(0, guest.activityDao().count())
        }
        assertTrue(copies.listFiles().orEmpty().isEmpty())
    }

    /**
     * Builds a v18 database from the exported schema. With [wal] the fixture is copied next to
     * its WAL while the connection is still open, which is what a killed process leaves behind:
     * committed pages that were never checkpointed.
     */
    private fun installLegacyDatabase(version: Int, wal: Boolean = true, rows: (SQLiteDatabase) -> Unit = {}) {
        removeFixtures()
        legacy.parentFile?.mkdirs()
        val scratch = File.createTempFile("legacy-fixture", ".db", context.cacheDir).also { it.delete() }
        try {
            val flags = SQLiteDatabase.CREATE_IF_NECESSARY or if (wal) SQLiteDatabase.ENABLE_WRITE_AHEAD_LOGGING else 0
            SQLiteDatabase.openDatabase(scratch.path, null, flags, null).use { sqlite ->
                createSchema(sqlite)
                rows(sqlite)
                sqlite.version = version
                if (wal) {
                    scratch.copyTo(legacy, overwrite = true)
                    File(scratch.path + "-wal").copyTo(File(legacy.path + "-wal"), overwrite = true)
                }
            }
            if (!wal) scratch.copyTo(legacy, overwrite = true)
        } finally {
            for (suffix in listOf("", "-wal", "-shm", "-journal")) File(scratch.path + suffix).delete()
        }
    }

    private fun createSchema(sqlite: SQLiteDatabase) {
        for (entity in tables.values) {
            val name = entity.getValue("tableName").jsonPrimitive.content
            val statements = listOf(entity.getValue("createSql")) +
                entity["indices"]?.jsonArray.orEmpty().map { it.jsonObject.getValue("createSql") }
            for (sql in statements) sqlite.execSQL(sql.jsonPrimitive.content.replace("\${TABLE_NAME}", name))
        }
        for (query in schema.getValue("setupQueries").jsonArray) sqlite.execSQL(query.jsonPrimitive.content)
    }

    /** Fills required columns the caller leaves out with neutral values so the row stays valid. */
    private fun insert(sqlite: SQLiteDatabase, table: String, values: Map<String, Any?>) {
        val row = values.toMutableMap()
        val key = tables.getValue(table)["primaryKey"]?.jsonObject
        // An autoincrement key gets its value from the database, never from a filler.
        val generated = if (key?.get("autoGenerate")?.jsonPrimitive?.boolean == true) {
            key.getValue("columnNames").jsonArray.map { it.jsonPrimitive.content }.toSet()
        } else emptySet()
        for (element in tables.getValue(table).getValue("fields").jsonArray) {
            val field = element.jsonObject
            val name = field.getValue("columnName").jsonPrimitive.content
            if (name in row || name in generated) continue
            val affinity = field.getValue("affinity").jsonPrimitive.content
            row[name] = when {
                field["notNull"]?.jsonPrimitive?.boolean != true -> null
                affinity == "TEXT" -> ""
                affinity == "REAL" -> 0.0
                else -> 0L
            }
        }
        sqlite.execSQL(
            "INSERT INTO $table (${row.keys.joinToString()}) VALUES (${row.keys.joinToString { "?" }})",
            row.values.toTypedArray(),
        )
    }

    private fun populateHistory(sqlite: SQLiteDatabase) {
        insert(sqlite, "profile", mapOf(
            "id" to 1, "name" to "Legacy Athlete", "email" to "legacy@example.test", "dirty" to 1,
        ))
        insert(sqlite, "goals", mapOf(
            "id" to "goal-1", "name" to "Legacy plan", "raceType" to "MARATHON", "raceDate" to 1_800_000_000_000L,
            "isActive" to 1, "isDemo" to 0, "isLocalOnly" to 0, "dirty" to 1,
        ))
        insert(sqlite, "workouts", mapOf(
            "id" to "w1", "goalId" to "goal-1", "scheduledDate" to 1_760_000_000_000L, "workoutType" to "EASY",
            "phase" to "BASE", "description" to "Legacy workout", "isCompleted" to 1, "activityId" to "act-1",
            "isDemo" to 0, "dirty" to 1,
        ))
        insert(sqlite, "activities", mapOf(
            "id" to "act-1", "name" to "Legacy run", "type" to "RUN", "startDate" to 1_759_000_000_000L,
            "distanceMeters" to 5000.0, "movingTimeSec" to 1500, "serverId" to "srv-1", "isDemo" to 0, "dirty" to 1,
        ))
        insert(sqlite, "daily_entries", mapOf("date" to "2026-11-01", "restingHr" to 48, "updatedAt" to 1L, "dirty" to 1))
        insert(sqlite, "plan_snapshots", mapOf(
            "id" to 1, "goalId" to "goal-1", "createdAtEpochMs" to 1_760_000_000_000L, "workoutsJson" to "[]",
        ))
        insert(sqlite, "chat_messages", mapOf(
            "id" to "m1", "sessionId" to "s1", "role" to "user", "content" to "Legacy chat",
            "createdAt" to 1_760_000_000_000L, "activityId" to "act-1",
        ))
        // Pending and failed uploads, plus the server position: a backup must not carry them.
        insert(sqlite, "sync_queue", mapOf(
            "entityType" to "activity_create", "localId" to "act-2", "payloadJson" to PENDING_OUTBOX, "createdAt" to 1L,
        ))
        insert(sqlite, "sync_queue", mapOf(
            "entityType" to "workout_update", "localId" to "w1", "payloadJson" to DEAD_OUTBOX, "dead" to 1, "createdAt" to 2L,
        ))
        insert(sqlite, "activity_sync_cursor", mapOf("scope" to "account", "cursor" to SYNC_POSITION, "snapshot" to 0))
    }

    /** The version of the main file on its own, read from a scratch copy so the fixture stays untouched. */
    private fun versionWithoutWal(main: File): Int {
        val alone = File.createTempFile("legacy-main-only", ".db", context.cacheDir)
        try {
            main.copyTo(alone, overwrite = true)
            return SQLiteDatabase.openDatabase(alone.path, null, SQLiteDatabase.OPEN_READWRITE, null).use { it.version }
        } finally {
            alone.delete()
        }
    }

    private fun backupBytes(backup: LegacyWorkspaceRecovery.Backup): ByteArray =
        ByteArrayOutputStream().also { backup.writeTo(it) }.toByteArray()

    private fun snapshotLegacyFiles(): Map<String, ByteArray> =
        legacy.parentFile!!.listFiles()!!.filter { it.name.startsWith("runflow.db") }.sortedBy { it.name }
            .associate { it.name to it.readBytes() }

    private fun assertSameFiles(expected: Map<String, ByteArray>, actual: Map<String, ByteArray>) {
        assertEquals(expected.keys, actual.keys)
        for ((name, bytes) in expected) assertTrue("$name changed", bytes.contentEquals(actual.getValue(name)))
    }

    private fun assertRawArchive(recovery: LegacyWorkspaceRecovery, expected: Map<String, ByteArray>) {
        val archive = ByteArrayOutputStream()
        recovery.export(archive)
        val entries = mutableMapOf<String, ByteArray>()
        ZipInputStream(ByteArrayInputStream(archive.toByteArray())).use { zip ->
            while (true) {
                val entry = zip.nextEntry ?: break
                entries[entry.name] = zip.readBytes()
            }
        }
        assertEquals(expected.keys, entries.keys)
        for ((name, bytes) in expected) assertTrue(name, bytes.contentEquals(entries.getValue(name)))
    }

    private suspend fun <T> withWorkspaceDatabase(key: WorkspaceKey, block: suspend (AppDatabase) -> T): T {
        val database = Room.databaseBuilder(context, AppDatabase::class.java, key.databaseName).build()
        return try {
            block(database)
        } finally {
            database.close()
        }
    }

    private companion object {
        const val PENDING_OUTBOX = "pending-outbox-payload-must-not-be-exported"
        const val DEAD_OUTBOX = "dead-outbox-payload-must-not-be-exported"
        const val SYNC_POSITION = "sync-position-must-not-be-exported"
    }
}
