package com.runflow2.app.data.sync

import android.app.Application
import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.runflow2.app.data.planStartDay
import com.runflow2.app.data.raceDay
import com.runflow2.app.data.resolveLegacyPlanDate
import com.runflow2.app.data.scheduledDay
import com.runflow2.app.data.db.AppDatabase
import com.runflow2.app.data.db.PlanSnapshotEntity
import com.runflow2.app.data.db.SyncQueueEntity
import com.runflow2.app.data.net.Api
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35])
class ReadinessMigrationTest {
    @Test
    fun `v18 upgrade preserves readiness and legacy plan evidence across reopen`() = runTest {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val name = "readiness-migration-test.db"
        val beforeImage = """[{"id":"attempted","goalId":"g","scheduledDate":1774762200000,
            "workoutType":"EASY","phase":"BASE","description":"before"}]"""
        val pendingPayload = """{"scheduledDate":"2026-03-30","description":"pending"}"""
        context.deleteDatabase(name)
        try {
            val schema = checkNotNull(javaClass.getResourceAsStream("/com.runflow2.app.data.db.AppDatabase/18.json"))
                .bufferedReader().use { Api.json.parseToJsonElement(it.readText()).jsonObject }
            val database = schema.getValue("database").jsonObject
            context.openOrCreateDatabase(name, Context.MODE_PRIVATE, null).use { sqlite ->
                for (value in database.getValue("entities").jsonArray) {
                    val table = value.jsonObject
                    val nameInSchema = table.getValue("tableName").jsonPrimitive.content
                    val statements = listOf(table.getValue("createSql")) +
                        table["indices"]?.jsonArray.orEmpty().map { it.jsonObject.getValue("createSql") }
                    for (sql in statements) {
                        sqlite.execSQL(sql.jsonPrimitive.content.replace("\${TABLE_NAME}", nameInSchema))
                    }
                }
                database.getValue("setupQueries").jsonArray.forEach { sqlite.execSQL(it.jsonPrimitive.content) }
                sqlite.execSQL("""
                    INSERT INTO daily_entries (date, sleepMinutes, note, manuallyEdited, updatedAt, dirty)
                    VALUES ('2026-10-08', 450, 'kept on upgrade', 1, 2000, 1)
                """.trimIndent())
                sqlite.execSQL("""
                    INSERT INTO goals (id, name, raceType, raceDate, planStartDate, weeklyKmGoal,
                        planWeeks, runsPerWeek, strengthPerWeek, longRunDay, workoutDay, restDays,
                        taperWeeks, isActive, createdAt, dirty)
                    VALUES ('g', 'Plan', 'MARATHON', 1774767600000, 1774738800000, 40,
                        12, 4, 0, 7, 4, '', 2, 1, 1774742400000, 1)
                """.trimIndent())
                sqlite.execSQL("""
                    INSERT INTO workouts (id, goalId, scheduledDate, workoutType, phase, description,
                        isCompleted, sortIndex, dirty, completedAt, activityId)
                    VALUES ('attempted', 'g', 1774762200000, 'EASY', 'BASE', 'local', 0, 0, 1, NULL, NULL),
                        ('clean', 'g', 1774742400000, 'EASY', 'BASE', 'pulled', 1, 1, 0, 1774742400000, 'linked')
                """.trimIndent())
                sqlite.execSQL(
                    "INSERT INTO plan_snapshots (goalId, createdAtEpochMs, workoutsJson) VALUES ('g', 1000, ?)",
                    arrayOf(beforeImage),
                )
                sqlite.execSQL("""
                    INSERT INTO sync_queue (entityType, localId, payloadJson, createdAt, retryCount, maxRetries, dead, lastAttemptAt)
                    VALUES ('workout_update', 'attempted', ?, 1000, 1, 5, 0, 1500)
                """.trimIndent(), arrayOf(pendingPayload))
                sqlite.execSQL("""
                    INSERT INTO profile (id, name, email, sex, birthYear, weightKg, heightCm, hrMax, hrRest,
                        hrZone1Max, hrZone2Max, hrZone3Max, hrZone4Max, hrZone5Max, hrZone6Max,
                        thresholdHr, thresholdPaceSecPerKm, vdotCorrection, dirty)
                    VALUES (1, 'Runner', '', 'OTHER', 1990, 70, 180, 190, 50, 120, 130, 140, 150,
                        160, 170, 175, 270, 1.12, 1)
                """.trimIndent())
                sqlite.version = 18
            }
            val db = Room.databaseBuilder(context, AppDatabase::class.java, name)
                .addMigrations(AppDatabase.MIGRATION_18_19, AppDatabase.MIGRATION_19_20, AppDatabase.MIGRATION_20_21, AppDatabase.MIGRATION_21_22, AppDatabase.MIGRATION_22_23, AppDatabase.MIGRATION_23_24).build()
            try {
                val profile = db.profileDao().get()!!
                assertNull(profile.manualVdot)
                assertTrue(profile.autoEstimateVdot)
                assertTrue(profile.dirty)
                assertEquals(1.12, profile.vdotCorrection, 0.0)
                db.profileDao().upsert(profile.copy(manualVdot = 54.2, autoEstimateVdot = false))
                val entry = db.dailyEntryDao().byDate("2026-10-08")!!
                assertEquals(450, entry.sleepMinutes)
                assertEquals("kept on upgrade", entry.note)
                assertTrue(entry.dirty)
                assertNull(entry.readinessSyncJson)
                val attempt = db.syncQueueDao().pendingFor("workout_update", "attempted").single()
                assertEquals(1500L, attempt.lastAttemptAt)
                assertEquals(pendingPayload, attempt.payloadJson)
                assertNull(attempt.snapshotId)
                assertNull(attempt.expectedWorkoutRevision)
                assertNull(attempt.idempotencyKey)
                val goal = db.goalDao().byId("g")!!
                assertEquals(1774767600000L, goal.raceDate)
                assertEquals(1774738800000L, goal.planStartDate)
                assertNull(goal.raceDateLocal)
                assertNull(goal.planStartDateLocal)
                assertNull(goal.planRevision)
                assertFalse(goal.requireWorkoutRevisions)
                assertFalse(goal.revisionedMoveAvailable)
                val workout = db.workoutDao().byId("attempted")!!
                assertEquals(1774762200000L, workout.scheduledDate)
                assertTrue(workout.dirty)
                assertNull(workout.scheduledDateLocal)
                assertNull(workout.revision)
                val clean = db.workoutDao().byId("clean")!!
                assertEquals(1774742400000L, clean.scheduledDate)
                assertEquals(1774742400000L, clean.completedAt)
                assertEquals("linked", clean.activityId)
                assertNull(clean.scheduledDateLocal)
                val zone = "Europe/Berlin"
                val start = resolveLegacyPlanDate(goal.planStartDate!!, zone, null, goal.dirty)
                val race = resolveLegacyPlanDate(goal.raceDate, zone, null, goal.dirty)
                val cleanDay = resolveLegacyPlanDate(clean.scheduledDate, null, "2026-03-29", clean.dirty)
                db.goalDao().upsert(goal.copy(
                    planStartDateLocal = start.date?.toString(), planStartDateSource = start.source,
                    raceDateLocal = race.date?.toString(), raceDateSource = race.source,
                ))
                db.workoutDao().upsert(clean.copy(
                    scheduledDateLocal = cleanDay.date?.toString(), scheduledDateSource = cleanDay.source,
                ))
                val snapshotDao = db.planSnapshotDao()
                val old = snapshotDao.latestForGoal("g", 1).single()
                assertEquals(beforeImage, old.workoutsJson)
                assertEquals(1774762200000L, parseSnapshotJson(old.workoutsJson)?.single()?.scheduledDate)
                assertEquals(PlanSnapshotEntity.WHOLE_PLAN, old.scope)
                val targetedId = snapshotDao.insertSnapshot(PlanSnapshotEntity(
                    goalId = "g", createdAtEpochMs = 2000, workoutsJson = beforeImage,
                    scope = PlanSnapshotEntity.TARGETED_WORKOUT, targetWorkoutId = "attempted",
                    changedFieldsJson = """["scheduledDate"]""", basePlanRevision = 12, baseWorkoutRevision = 4,
                ))
                assertNull(snapshotDao.wholePlanById(targetedId, "g"))
                assertNull(snapshotDao.targetedById(targetedId, "g", "clean"))
                assertEquals(old, snapshotDao.latestForGoal("g", 1).single())
                snapshotDao.deleteOldestBeyond("g", keep = 1)
                assertEquals(targetedId, snapshotDao.targetedById(targetedId, "g", "attempted")?.id)
                assertEquals(0, snapshotDao.recordTargetedResult(old.id, "g", "attempted", 13, 5, "s1", "{}"))
                assertEquals(1, snapshotDao.recordTargetedResult(targetedId, "g", "attempted", 13, 5, "s1", "{}"))
                val targeted = snapshotDao.targetedById(targetedId, "g", "attempted")!!
                assertEquals(beforeImage, targeted.workoutsJson)
                assertEquals(5, targeted.resultWorkoutRevision)
                assertEquals("s1", targeted.serverSnapshotId)
                val queue = db.syncQueueDao()
                val edit = SyncQueueEntity(
                    entityType = "workout_move", localId = "attempted", payloadJson = pendingPayload,
                    idempotencyKey = "move-test", expectedPlanRevision = 12, expectedWorkoutRevision = 4,
                    workspaceGeneration = 2L, snapshotId = targetedId,
                )
                val editedId = queue.insert(edit)
                assertEquals(edit.copy(id = editedId), queue.pendingById(editedId))
                assertEquals(0, queue.deleteUnattemptedSnapshotEdit(editedId, old.id))
                assertEquals(1, queue.deleteUnattemptedSnapshotEdit(editedId, targetedId))
                val attemptedEditId = queue.insert(edit.copy(lastAttemptAt = 2000L))
                assertEquals(0, queue.deleteUnattemptedSnapshotEdit(attemptedEditId, targetedId))
            } finally {
                db.close()
            }
            val reopened = Room.databaseBuilder(context, AppDatabase::class.java, name)
                .addMigrations(AppDatabase.MIGRATION_18_19, AppDatabase.MIGRATION_19_20, AppDatabase.MIGRATION_20_21, AppDatabase.MIGRATION_21_22, AppDatabase.MIGRATION_22_23, AppDatabase.MIGRATION_23_24).build()
            try {
                assertEquals(54.2, reopened.profileDao().get()!!.manualVdot!!, 0.0)
                assertFalse(reopened.profileDao().get()!!.autoEstimateVdot)
                val goal = reopened.goalDao().byId("g")!!
                val workout = reopened.workoutDao().byId("clean")!!
                for (zone in listOf(ZoneId.of("Etc/GMT+12"), ZoneId.of("Pacific/Kiritimati"))) {
                    assertEquals(LocalDate.of(2026, 3, 29), goal.planStartDay(zone))
                    assertEquals(LocalDate.of(2026, 3, 29), goal.raceDay(zone))
                    assertEquals(LocalDate.of(2026, 3, 29), workout.scheduledDay(zone))
                }
                assertEquals("known_zone", goal.planStartDateSource)
                assertEquals("known_zone", goal.raceDateSource)
                assertEquals("server", workout.scheduledDateSource)
                assertEquals(1774742400000L, workout.completedAt)
                assertNull(reopened.workoutDao().byId("attempted")!!.scheduledDateLocal)
                assertEquals(pendingPayload, reopened.syncQueueDao().pendingFor("workout_update", "attempted").single().payloadJson)
                assertEquals(beforeImage, reopened.planSnapshotDao().latestForGoal("g", 1).single().workoutsJson)
            } finally {
                reopened.close()
            }
        } finally {
            context.deleteDatabase(name)
        }
    }

    @Test
    fun `v22 migration distinguishes synced local recordings from imported activities`() = runTest {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val schema = checkNotNull(javaClass.getResourceAsStream("/com.runflow2.app.data.db.AppDatabase/22.json"))
        verifyActivityMigration(context, schema.bufferedReader().use { it.readText() })
    }
}
