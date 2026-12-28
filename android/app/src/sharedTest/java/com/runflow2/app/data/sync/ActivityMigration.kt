package com.runflow2.app.data.sync

import android.content.Context
import androidx.room.Room
import com.runflow2.app.data.db.AppDatabase
import com.runflow2.app.data.net.Api
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue

suspend fun verifyActivityMigration(context: Context, schemaJson: String) {
    val name = "activity-v22.db"
    context.deleteDatabase(name)
    try {
        val schema = Api.json.parseToJsonElement(schemaJson).jsonObject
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
                INSERT INTO activities (id, name, type, startDate, distanceMeters, movingTimeSec,
                    totalElevation, trimp, hrZone1Sec, hrZone2Sec, hrZone3Sec, hrZone4Sec,
                    hrZone5Sec, hrZone6Sec, hrZone7Sec, isDemo, serverId, hcRecordId, intervalsActivityId)
                VALUES
                    ('phone','Run','RUN',1,10,5,0,0,0,0,0,0,0,0,0,0,'remote',NULL,NULL),
                    ('offline','Run','RUN',1,10,5,0,0,0,0,0,0,0,0,0,0,NULL,NULL,NULL),
                    ('pulled','Run','RUN',1,10,5,0,0,0,0,0,0,0,0,0,0,'pulled',NULL,NULL),
                    ('hc','Run','RUN',1,10,5,0,0,0,0,0,0,0,0,0,0,NULL,'hc1',NULL),
                    ('intervals','Run','RUN',1,10,5,0,0,0,0,0,0,0,0,0,0,NULL,NULL,'i1'),
                    ('demo','Run','RUN',1,10,5,0,0,0,0,0,0,0,0,0,1,NULL,NULL,NULL)
            """.trimIndent())
            sqlite.version = 22
        }
        repeat(2) {
            val db = Room.databaseBuilder(context, AppDatabase::class.java, name)
                .addMigrations(AppDatabase.MIGRATION_22_23, AppDatabase.MIGRATION_23_24).build()
            try {
                val rows = db.activityDao().all()
                assertEquals(6, rows.size)
                assertEquals(setOf("phone", "offline"), rows.filter { it.recordedLocally }.map { it.id }.toSet())
                assertTrue(rows.all { it.stravaId == null })
                val phone = rows.single { it.id == "phone" }
                assertEquals("RUNFLOW", phone.toCreateRequest().source)
                assertTrue(com.runflow2.app.data.health.HealthConnectExportMapper.isManuallyExportable(phone))
                assertEquals("HEALTH_CONNECT", rows.single { it.id == "hc" }.toCreateRequest().source)
            } finally {
                db.close()
            }
        }
    } finally {
        context.deleteDatabase(name)
    }
}
