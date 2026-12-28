package com.runflow2.app.core.export

import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import android.content.Context
import com.runflow2.app.data.db.*
import com.runflow2.app.data.sync.toSnapshotJson
import com.runflow2.app.data.sync.parseSnapshotJson
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = android.app.Application::class, sdk = [35])
class LocalBackupRoomTest {
    private lateinit var db: AppDatabase
    @Before fun setUp() {
        db = Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext<Context>(), AppDatabase::class.java).allowMainThreadQueries().build()
    }
    @After fun tearDown() = db.close()

    @Test fun `roundtrip preserves local data and clears remote state`() = runTest {
        val activity = ActivityEntity(id = "a", name = "Run", type = "RUN", startDate = 123,
            distanceMeters = 5000.0, movingTimeSec = 1500, averageHr = null, maxHr = null,
            averageCadence = null, totalElevation = 0.0, calories = null, trimp = 0.0,
            trainingType = null, estimatedVdot = null, routeJson = null, lapsJson = null,
            serverId = "remote", dirty = true, recordedLocally = true, stravaId = "12345")
        db.activityDao().upsertAll(listOf(activity))
        db.profileDao().upsert(ProfileEntity(manualVdot = 61.5, autoEstimateVdot = false))
        val workout = WorkoutEntity(id = "w", goalId = "g", scheduledDate = 123,
            workoutType = "EASY", phase = "BASE", description = "", targetDistanceKm = null,
            targetPaceSecPerKm = null, targetDurationSec = null, activityId = "remote",
            suggestedActivityId = "a", dismissedActivityId = "remote")
        db.workoutDao().upsertAll(listOf(workout))
        db.planSnapshotDao().insertSnapshot(PlanSnapshotEntity(goalId = "g", createdAtEpochMs = 123,
            workoutsJson = listOf(workout).toSnapshotJson()))
        db.syncQueueDao().insert(SyncQueueEntity(entityType = "activity_update", localId = "a", payloadJson = "{}"))
        db.chatDao().upsert(ChatMessageEntity("m", "s", "user", "Hello", 123, "a"))
        val manager = LocalBackupManager(db)
        val backup = manager.exportToString()
        db.activityDao().clear()
        db.profileDao().upsert(ProfileEntity())
        val prepared = manager.prepareImport(backup)
        manager.applyPrepared(prepared)
        assertEquals(61.5, db.profileDao().get()!!.manualVdot!!, 0.0)
        assertFalse(db.profileDao().get()!!.autoEstimateVdot)
        val restored = db.activityDao().all().single()
        assertEquals("a", restored.id)
        assertTrue(restored.recordedLocally)
        assertEquals("12345", restored.stravaId)
        assertEquals(5000.0, restored.distanceMeters, 0.0)
        assertNull(restored.serverId)
        assertFalse(restored.dirty)
        assertEquals(0, db.syncQueueDao().pendingCount())
        assertEquals("m", db.chatDao().newestForActivity("a")?.id)
        val restoredWorkout = db.workoutDao().forGoal("g").single()
        assertEquals("a", restoredWorkout.activityId)
        assertEquals("a", restoredWorkout.suggestedActivityId)
        assertEquals("a", restoredWorkout.dismissedActivityId)
        val snapshot = db.planSnapshotDao().latestForGoal("g", 1).single()
        val restoredSnapshotWorkout = parseSnapshotJson(snapshot.workoutsJson)!!.single()
        assertEquals("a", restoredSnapshotWorkout.activityId)
        assertEquals("a", restoredSnapshotWorkout.suggestedActivityId)
        assertEquals("a", restoredSnapshotWorkout.dismissedActivityId)
    }


    @Test fun `unresolved activity links are nulled out instead of aborting restore`() = runTest {
        val workout = WorkoutEntity(id = "w", goalId = "g", scheduledDate = 123,
            workoutType = "EASY", phase = "BASE", description = "", targetDistanceKm = null,
            targetPaceSecPerKm = null, targetDurationSec = null, activityId = "missing",
            suggestedActivityId = "missing-suggested", dismissedActivityId = "missing-dismissed")
        db.workoutDao().upsertAll(listOf(workout))
        db.planSnapshotDao().insertSnapshot(PlanSnapshotEntity(goalId = "g", createdAtEpochMs = 123,
            workoutsJson = listOf(workout).toSnapshotJson()))
        val manager = LocalBackupManager(db)
        val backup = manager.exportToString()
        val prepared = manager.prepareImport(backup)
        manager.applyPrepared(prepared)
        val restoredWorkout = db.workoutDao().forGoal("g").single()
        assertNull(restoredWorkout.activityId)
        assertNull(restoredWorkout.suggestedActivityId)
        assertNull(restoredWorkout.dismissedActivityId)
        val snapshot = db.planSnapshotDao().latestForGoal("g", 1).single()
        val restoredSnapshotWorkout = parseSnapshotJson(snapshot.workoutsJson)!!.single()
        assertNull(restoredSnapshotWorkout.activityId)
        assertNull(restoredSnapshotWorkout.suggestedActivityId)
        assertNull(restoredSnapshotWorkout.dismissedActivityId)
    }

    @Test fun `roundtrip preserves v19 to v21 schema columns`() = runTest {
        val goal = GoalEntity(
            id = "g1", name = "Marathon", raceType = "MARATHON", raceDate = 1_700_000_000_000L,
            targetTimeSec = 10800, weeklyKmGoal = 70.0, planWeeks = 16, runsPerWeek = 5,
            strengthPerWeek = 2, longRunDay = 7, workoutDay = 2, restDays = "1,5", taperWeeks = 2,
            vdotAtCreation = 52.0, isActive = true, createdAt = 1_690_000_000_000L,
            planRevision = 7, raceDateLocal = "2027-04-18", raceDateSource = "user",
            planStartDateLocal = "2026-12-28", planStartDateSource = "server",
            requireWorkoutRevisions = true, revisionedMoveAvailable = true,
        )
        val workout = WorkoutEntity(
            id = "w1", goalId = "g1", scheduledDate = 1_695_000_000_000L,
            workoutType = "TEMPO", phase = "BUILD", description = "Tempo",
            targetDistanceKm = 12.0, targetPaceSecPerKm = 260, targetDurationSec = null,
            revision = 4, scheduledDateLocal = "2027-01-15", scheduledDateSource = "server",
        )
        val activity = ActivityEntity(
            id = "a1", name = "Intervals Ride", type = "RIDE", startDate = 1_695_000_000_000L,
            distanceMeters = 40000.0, movingTimeSec = 4500, averageHr = 148.0, maxHr = 172,
            averageCadence = 88.0, totalElevation = 450.0, calories = 900, trimp = 85.0,
            trainingType = null, estimatedVdot = null, routeJson = null, lapsJson = null,
            intervalsActivityId = "i987654",
        )
        val message = ChatMessageEntity(
            id = "m1", sessionId = "s1", role = "assistant", content = "Summary",
            createdAt = 1_695_000_000_000L, activityId = "a1",
            cardsJson = """[{"type":"metric","title":"Load"}]""",
        )
        db.goalDao().upsert(goal)
        db.workoutDao().upsert(workout)
        db.activityDao().upsert(activity)
        db.chatDao().upsert(message)

        val manager = LocalBackupManager(db)
        val backup = manager.exportToString()
        db.goalDao().clear()
        db.workoutDao().clear()
        db.activityDao().clear()
        db.chatDao().clear()

        manager.applyPrepared(manager.prepareImport(backup))

        val restoredGoal = db.goalDao().byId("g1")!!
        assertEquals(7, restoredGoal.planRevision)
        assertEquals("2027-04-18", restoredGoal.raceDateLocal)
        assertEquals("user", restoredGoal.raceDateSource)
        assertEquals("2026-12-28", restoredGoal.planStartDateLocal)
        assertEquals("server", restoredGoal.planStartDateSource)
        assertTrue(restoredGoal.requireWorkoutRevisions)
        assertTrue(restoredGoal.revisionedMoveAvailable)

        val restoredWorkout = db.workoutDao().byId("w1")!!
        assertEquals(4, restoredWorkout.revision)
        assertEquals("2027-01-15", restoredWorkout.scheduledDateLocal)
        assertEquals("server", restoredWorkout.scheduledDateSource)

        val restoredActivity = db.activityDao().byId("a1")!!
        assertEquals("i987654", restoredActivity.intervalsActivityId)

        val restoredMsg = db.chatDao().newestForActivity("a1")!!
        assertEquals("""[{"type":"metric","title":"Load"}]""", restoredMsg.cardsJson)
    }

    @Test fun `unsupported or incomplete backups leave data untouched`() = runTest {
        db.syncQueueDao().insert(SyncQueueEntity(entityType = "activity_update", localId = "a", payloadJson = "{}"))
        val manager = LocalBackupManager(db)
        for (content in listOf("""{"format":"runflow-backup","version":99}""", """{"format":"runflow-backup","version":1}""")) {
            assertTrue(runCatching { manager.prepareImport(content) }.isFailure)
            assertEquals(1, db.syncQueueDao().pendingCount())
        }
    }
    @Test fun `stream preparation accepts exact byte limit and rejects one extra byte before restore mutations`() = runTest {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val settings = com.runflow2.app.data.repo.SettingsRepository(context)
        settings.setServerUrl("https://runflow.test")
        settings.finishRestore()
        settings.setConnectionEnabled(true)
        db.profileDao().upsert(ProfileEntity(name = "Keep local profile"))
        db.syncQueueDao().insert(SyncQueueEntity(entityType = "profile_update", localId = "1", payloadJson = "{}"))
        val manager = LocalBackupManager(db, settings)
        val header = manager.exportToString().toByteArray(Charsets.UTF_8)
        // A provider with no size metadata and no available-byte estimate.
        fun stream(size: Int) = object : java.io.InputStream() {
            var position = 0
            override fun available() = 0
            override fun read(): Int = if (position == size) -1 else {
                val next = if (position < header.size) header[position].toInt() and 255 else 32
                position++
                next
            }
            override fun read(bytes: ByteArray, offset: Int, length: Int): Int {
                if (position == size) return -1
                val count = minOf(length, size - position)
                repeat(count) { bytes[offset + it] = read().toByte() }
                return count
            }
        }
        val prepared = stream(LocalBackupManager.MAX_BACKUP_BYTES).use { manager.prepareImportFrom(it) }
        assertEquals("Keep local profile", prepared.profiles.single().name)
        val error = runCatching {
            stream(LocalBackupManager.MAX_BACKUP_BYTES + 1).use { manager.prepareImportFrom(it) }
        }.exceptionOrNull()
        assertTrue(error is IllegalArgumentException)
        assertTrue(error!!.message!!.contains("too large"))
        assertEquals("Keep local profile", db.profileDao().get()!!.name)
        assertEquals(1, db.syncQueueDao().pendingCount())
        assertTrue(settings.settingsOnce().connectionEnabled)
        assertFalse(settings.settingsOnce().restoreInProgress)
    }

    private fun plainWorkout(id: String = "w") = WorkoutEntity(id = id, goalId = "g", scheduledDate = 123,
        workoutType = "EASY", phase = "BASE", description = "", targetDistanceKm = null,
        targetPaceSecPerKm = null, targetDurationSec = null)

    @Test fun `backup taken after a Move restores because targeted snapshots stay out of it`() = runTest {
        val workout = plainWorkout()
        db.workoutDao().upsertAll(listOf(workout))
        val whole = db.planSnapshotDao().insertSnapshot(PlanSnapshotEntity(goalId = "g", createdAtEpochMs = 1,
            workoutsJson = listOf(workout).toSnapshotJson()))
        // What a Move records: the before-image of one workout, under its own scope.
        val targeted = db.planSnapshotDao().insertSnapshot(PlanSnapshotEntity(
            goalId = "g", createdAtEpochMs = 2, scope = PlanSnapshotEntity.TARGETED_WORKOUT, targetWorkoutId = "w",
            workoutsJson = """[{"id":"w","scheduledDate":123,"scheduledDateLocal":"1970-01-01","scheduledDateSource":null}]""",
            changedFieldsJson = """["scheduledDate"]""",
        ))
        val manager = LocalBackupManager(db)
        val backup = manager.exportToString()
        val exported = Json.parseToJsonElement(backup).jsonObject.getValue("planSnapshots").jsonArray
        assertEquals(listOf(whole), exported.map { it.jsonObject.getValue("id").jsonPrimitive.long })
        // …which is why a file that carried it could not be restored: it is no whole-plan snapshot.
        assertNull(parseSnapshotJson(db.planSnapshotDao().targetedById(targeted, "g", "w")!!.workoutsJson))

        db.planSnapshotDao().deleteAllForGoal("g")
        db.workoutDao().clear()
        val summary = manager.applyPrepared(manager.prepareImport(backup))
        assertEquals(1, summary.planSnapshotsCount)
        assertEquals(1, summary.workoutsCount)
        assertEquals(listOf(whole), db.planSnapshotDao().latestForGoal("g", 5).map { it.id })
        assertNull(db.planSnapshotDao().targetedById(targeted, "g", "w"))
    }

    @Test fun `restore drops snapshots a backup marks as targeted and keeps ones marked whole-plan`() = runTest {
        val workout = plainWorkout()
        db.workoutDao().upsertAll(listOf(workout))
        db.planSnapshotDao().insertSnapshot(PlanSnapshotEntity(goalId = "g", createdAtEpochMs = 1,
            workoutsJson = listOf(workout).toSnapshotJson()))
        val manager = LocalBackupManager(db)
        fun row(id: Long, scope: String, workoutsJson: String) = buildJsonObject {
            put("id", JsonPrimitive(id))
            put("goalId", JsonPrimitive("g"))
            put("createdAtEpochMs", JsonPrimitive(id))
            put("scope", JsonPrimitive(scope))
            put("workoutsJson", JsonPrimitive(workoutsJson))
        }
        val root = Json.parseToJsonElement(manager.exportToString()).jsonObject.toMutableMap()
        root["planSnapshots"] = JsonArray(listOf(
            row(900, "targeted_workout", """[{"id":"w","scheduledDate":123}]"""),
            row(901, "whole_plan", listOf(workout).toSnapshotJson()),
        ))
        val prepared = manager.prepareImport(JsonObject(root).toString())
        assertEquals(listOf(901L), prepared.planSnapshots.map { it.id })
        db.planSnapshotDao().deleteAllForGoal("g")
        manager.applyPrepared(prepared)
        assertEquals(listOf(901L), db.planSnapshotDao().latestForGoal("g", 5).map { it.id })
    }

}
