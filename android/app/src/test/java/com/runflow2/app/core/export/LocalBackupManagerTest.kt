package com.runflow2.app.core.export

import com.runflow2.app.data.db.AppDatabase
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream

@Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
class LocalBackupManagerTest {

    @Test
    fun `Summary totalCount sums all entities correctly`() {
        val summary = LocalBackupManager.Summary(
            profilesCount = 1,
            goalsCount = 2,
            workoutsCount = 14,
            activitiesCount = 5,
            dailyEntriesCount = 7,
            planSnapshotsCount = 3,
        )
        assertEquals(32, summary.totalCount)
    }

    @Test
    fun `importFrom rejects invalid format`() = runTest {
        // AppDatabase is not invoked if JSON is corrupt or has invalid format
        val fakeDb = object : AppDatabase() {
            override fun activityDao() = throw UnsupportedOperationException()
            override fun activitySyncCursorDao() = throw UnsupportedOperationException()
            override fun goalDao() = throw UnsupportedOperationException()
            override fun workoutDao() = throw UnsupportedOperationException()
            override fun profileDao() = throw UnsupportedOperationException()
            override fun syncQueueDao() = throw UnsupportedOperationException()
            override fun chatDao() = throw UnsupportedOperationException()
            override fun planSnapshotDao() = throw UnsupportedOperationException()
            override fun dailyEntryDao() = throw UnsupportedOperationException()
            override fun clearAllTables() = throw UnsupportedOperationException()
            override fun createInvalidationTracker() = throw UnsupportedOperationException()
            override fun createOpenHelper(config: androidx.room.DatabaseConfiguration) = throw UnsupportedOperationException()
        }

        val manager = LocalBackupManager(fakeDb)

        val invalidJson = """{"format":"other-format","version":1}"""
        val result = manager.importFrom(ByteArrayInputStream(invalidJson.toByteArray(Charsets.UTF_8)))
        assertTrue(result.isFailure)
        assertTrue(result.exceptionOrNull() is IllegalArgumentException)
    }

    @Test
    fun `importFrom fails gracefully on corrupt json`() = runTest {
        val fakeDb = object : AppDatabase() {
            override fun activityDao() = throw UnsupportedOperationException()
            override fun activitySyncCursorDao() = throw UnsupportedOperationException()
            override fun goalDao() = throw UnsupportedOperationException()
            override fun workoutDao() = throw UnsupportedOperationException()
            override fun profileDao() = throw UnsupportedOperationException()
            override fun syncQueueDao() = throw UnsupportedOperationException()
            override fun chatDao() = throw UnsupportedOperationException()
            override fun planSnapshotDao() = throw UnsupportedOperationException()
            override fun dailyEntryDao() = throw UnsupportedOperationException()
            override fun clearAllTables() = throw UnsupportedOperationException()
            override fun createInvalidationTracker() = throw UnsupportedOperationException()
            override fun createOpenHelper(config: androidx.room.DatabaseConfiguration) = throw UnsupportedOperationException()
        }

        val manager = LocalBackupManager(fakeDb)
        val corrupt = ByteArrayInputStream("not json at all".toByteArray(Charsets.UTF_8))
        val result = manager.importFrom(corrupt)
        assertTrue(result.isFailure)
    }

    @Test
    fun `importFrom rejects backup streams exceeding 25 MB and sanitizes raceType (RF-24, RF-35)`() = runTest {
        val fakeDb = object : AppDatabase() {
            override fun activityDao() = throw UnsupportedOperationException()
            override fun activitySyncCursorDao() = throw UnsupportedOperationException()
            override fun goalDao() = throw UnsupportedOperationException()
            override fun workoutDao() = throw UnsupportedOperationException()
            override fun profileDao() = throw UnsupportedOperationException()
            override fun syncQueueDao() = throw UnsupportedOperationException()
            override fun chatDao() = throw UnsupportedOperationException()
            override fun planSnapshotDao() = throw UnsupportedOperationException()
            override fun dailyEntryDao() = throw UnsupportedOperationException()
            override fun clearAllTables() = throw UnsupportedOperationException()
            override fun createInvalidationTracker() = throw UnsupportedOperationException()
            override fun createOpenHelper(config: androidx.room.DatabaseConfiguration) = throw UnsupportedOperationException()
        }

        val manager = LocalBackupManager(fakeDb)
        val oversizedStream = object : java.io.InputStream() {
            private var remaining = LocalBackupManager.MAX_BACKUP_BYTES + 1024
            override fun read(): Int = if (remaining-- > 0) 'a'.code else -1
            override fun read(b: ByteArray, off: Int, len: Int): Int {
                if (remaining <= 0) return -1
                val toRead = minOf(len, remaining)
                java.util.Arrays.fill(b, off, off + toRead, 'a'.code.toByte())
                remaining -= toRead
                return toRead
            }
        }
        val result = manager.importFrom(oversizedStream)
        assertTrue(result.isFailure)
        assertTrue(result.exceptionOrNull()?.message?.contains("too large") == true)

        assertEquals("MARATHON", LocalBackupManager.sanitizeRaceType("MARATHON"))
        assertEquals("NONE", LocalBackupManager.sanitizeRaceType("../../evil"))
    }
}
