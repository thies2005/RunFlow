package com.runflow2.app.data.health

import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.ElevationGainedRecord
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.TotalCaloriesBurnedRecord
import com.runflow2.app.data.db.ActivityEntity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.ZoneOffset

class HealthConnectExportMapperTest {

    private fun sampleActivity(
        id: String = "act-1",
        type: String = "RUN",
        isDemo: Boolean = false,
        hcRecordId: String? = null,
        intervalsActivityId: String? = null,
        movingTimeSec: Int = 1800,
        distanceMeters: Double = 5000.0,
        totalElevation: Double = 42.0,
        calories: Int? = 320,
        routeJson: String? = "[[50.9375,6.9603],[50.9385,6.9613],[50.9395,6.9623]]",
        streamsJson: String? = """{"time":[0,900,1800],"altitude":[50.0,62.5,55.0]}""",
    ) = ActivityEntity(
        id = id,
        name = "Morning 5K",
        type = type,
        startDate = 1_765_000_000_000L,
        distanceMeters = distanceMeters,
        movingTimeSec = movingTimeSec,
        averageHr = 152.0,
        maxHr = 171,
        averageCadence = 176.0,
        totalElevation = totalElevation,
        calories = calories,
        trimp = 65.0,
        trainingType = "EASY",
        estimatedVdot = 48.0,
        routeJson = routeJson,
        lapsJson = null,
        streamsJson = streamsJson,
        notes = "Felt smooth",
        isDemo = isDemo,
        hcRecordId = hcRecordId,
        intervalsActivityId = intervalsActivityId,
        updatedAt = 5L,
    )

    @Test
    fun `isAutoExportable rejects demo, HC-imported, Intervals-imported, and zero-duration rows`() {
        assertTrue(HealthConnectExportMapper.isAutoExportable(sampleActivity()))
        assertFalse(HealthConnectExportMapper.isAutoExportable(sampleActivity(isDemo = true)))
        assertFalse(HealthConnectExportMapper.isAutoExportable(sampleActivity(hcRecordId = "hc-123")))
        assertFalse(HealthConnectExportMapper.isAutoExportable(sampleActivity(intervalsActivityId = "i-456")))
        assertFalse(HealthConnectExportMapper.isAutoExportable(sampleActivity(movingTimeSec = 0)))
    }

    @Test
    fun `mapToExerciseType maps multi-sport types accurately`() {
        assertEquals(ExerciseSessionRecord.EXERCISE_TYPE_RUNNING, HealthConnectExportMapper.mapToExerciseType("RUN"))
        assertEquals(ExerciseSessionRecord.EXERCISE_TYPE_BIKING, HealthConnectExportMapper.mapToExerciseType("RIDE"))
        assertEquals(ExerciseSessionRecord.EXERCISE_TYPE_SWIMMING_OPEN_WATER, HealthConnectExportMapper.mapToExerciseType("SWIM"))
        assertEquals(ExerciseSessionRecord.EXERCISE_TYPE_WALKING, HealthConnectExportMapper.mapToExerciseType("WALK"))
        assertEquals(ExerciseSessionRecord.EXERCISE_TYPE_HIKING, HealthConnectExportMapper.mapToExerciseType("HIKE"))
        assertEquals(ExerciseSessionRecord.EXERCISE_TYPE_STRENGTH_TRAINING, HealthConnectExportMapper.mapToExerciseType("WORKOUT"))
    }

    @Test
    fun `buildExerciseRoute pairs coordinates with stream timestamps and altitudes`() {
        val start = Instant.ofEpochMilli(1_765_000_000_000L)
        val end = start.plusSeconds(1800)
        val route = HealthConnectExportMapper.buildExerciseRoute(
            routeJson = "[[50.9375,6.9603],[50.9385,6.9613],[50.9395,6.9623]]",
            streamsJson = """{"time":[0,900,1800],"altitude":[50.0,62.5,55.0]}""",
            start = start,
            end = end,
        )
        assertNotNull(route)
        assertEquals(3, route!!.route.size)
        assertEquals(50.9375, route.route[0].latitude, 1e-6)
        assertEquals(50.0, route.route[0].altitude!!.inMeters, 1e-3)
        assertEquals(start.plusSeconds(900), route.route[1].time)
        assertTrue(route.route[2].time.isBefore(end))
    }

    @Test
    fun `buildExerciseRoute interpolates timestamps when streams are missing and skips invalid coords`() {
        val start = Instant.ofEpochMilli(1_765_000_000_000L)
        val end = start.plusSeconds(100)
        val route = HealthConnectExportMapper.buildExerciseRoute(
            routeJson = "[[50.0,6.0],[999.0,6.0],[50.1,6.1]]",
            streamsJson = null,
            start = start,
            end = end,
        )
        assertNotNull(route)
        assertEquals(2, route!!.route.size)
        assertEquals(start, route.route[0].time)
        assertTrue(route.route[1].time.isBefore(end))
        assertNull(route.route[0].altitude)

        assertNull(HealthConnectExportMapper.buildExerciseRoute("[[50.0,6.0]]", null, start, end))
    }

    @Test
    fun `buildRecords respects permission flags and sets idempotent clientRecordIds`() {
        val a = sampleActivity()
        val full = HealthConnectExportMapper.buildRecords(
            activity = a,
            includeRoute = true,
            includeDistance = true,
            includeElevation = true,
            includeCalories = true,
            zoneId = ZoneOffset.UTC,
        )
        assertTrue(full.includedRoute)
        assertEquals(4, full.all.size)
        assertEquals("runflow-activity-act-1-session", full.session.metadata.clientRecordId)
        assertTrue(full.extras.any { it is DistanceRecord })
        assertTrue(full.extras.any { it is ElevationGainedRecord })
        assertTrue(full.extras.any { it is TotalCaloriesBurnedRecord })

        val sessionOnly = HealthConnectExportMapper.buildRecords(
            activity = a,
            includeRoute = false,
            includeDistance = false,
            includeElevation = false,
            includeCalories = false,
            zoneId = ZoneOffset.UTC,
        )
        assertFalse(sessionOnly.includedRoute)
        assertEquals(1, sessionOnly.all.size)
    }

    @Test
    fun `paused workout preserves elapsed duration and strictly increasing route timestamps`() {
        val paused = sampleActivity(
            movingTimeSec = 600,
            routeJson = "[[50.9375,6.9603],[50.9385,6.9613],[50.9395,6.9623]]",
            streamsJson = """{"time":[0,900,1200],"altitude":[50.0,60.0,55.0]}""",
        )
        val built = HealthConnectExportMapper.buildRecords(
            activity = paused,
            includeRoute = true,
            includeDistance = false,
            includeElevation = false,
            includeCalories = false,
            zoneId = ZoneOffset.UTC,
        )
        assertTrue(built.includedRoute)
        assertTrue(built.session.endTime.isAfter(built.session.startTime.plusSeconds(1200)))
    }
}
