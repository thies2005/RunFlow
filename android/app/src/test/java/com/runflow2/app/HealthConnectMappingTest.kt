package com.runflow2.app

import com.runflow2.app.data.db.ActivityEntity
import com.runflow2.app.data.health.HealthConnectMapping
import com.runflow2.app.data.health.HcRunSnapshot
import com.runflow2.app.data.health.HcMetricAccess
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HealthConnectMappingTest {

    private fun snapshot(
        recordId: String = "hc-1",
        title: String? = "Morning Run",
        startMs: Long = 1_700_000_000_000,
        minutes: Long = 45,
        distanceM: Double = 8_000.0,
        steps: Long? = 7_600,
        avgHr: Int? = 152,
        maxHr: Int? = 171,
    ) = HcRunSnapshot(
        recordId = recordId,
        title = title,
        startEpochMs = startMs,
        endEpochMs = startMs + minutes * 60_000,
        distanceMeters = distanceM,
        steps = steps,
        avgHr = avgHr,
        maxHr = maxHr,
        elevationMeters = 120.0,
        caloriesKcal = 520,
    )

    private fun existing(
        id: String = "local-1",
        startMs: Long = 1_700_000_000_000,
        distanceM: Double = 8_000.0,
        hcRecordId: String? = null,
    ) = ActivityEntity(
        id = id,
        name = "Existing",
        type = "RUN",
        startDate = startMs,
        distanceMeters = distanceM,
        movingTimeSec = 2700,
        averageHr = null,
        maxHr = null,
        averageCadence = null,
        totalElevation = 0.0,
        calories = null,
        trimp = 0.0,
        trainingType = null,
        estimatedVdot = null,
        routeJson = null,
        lapsJson = null,
        hcRecordId = hcRecordId,
    )

    // ---- importability ----

    @Test
    fun `short completed runs are imported`() {
        assertTrue(HealthConnectMapping.isImportable(snapshot(distanceM = 900.0)))
        assertTrue(HealthConnectMapping.isImportable(snapshot(minutes = 3)))
        assertTrue(HealthConnectMapping.isImportable(snapshot()))
    }

    @Test
    fun `importability boundaries are inclusive`() {
        assertTrue(HealthConnectMapping.isImportable(snapshot(distanceM = 1000.0)))
        assertTrue(HealthConnectMapping.isImportable(snapshot(minutes = 5)))
    }

    // ---- dedupe ----

    @Test
    fun `same Health Connect record id is a duplicate`() {
        val dup = HealthConnectMapping.isDuplicate(
            snapshot(recordId = "hc-9"),
            existingByRecordId = existing(hcRecordId = "hc-9"),
            sameStartWindow = emptyList(),
        )
        assertTrue(dup)
    }

    @Test
    fun `near-identical start and distance is a duplicate even without record id`() {
        // same start second, 1% distance difference — the same workout recorded
        // by RunFlow and shared to Health Connect by another app
        val dup = HealthConnectMapping.isDuplicate(
            snapshot(distanceM = 8_050.0),
            existingByRecordId = null,
            sameStartWindow = listOf(existing(distanceM = 8_000.0)),
        )
        assertTrue(dup)
    }

    @Test
    fun `same start but clearly different distance is not a duplicate`() {
        val dup = HealthConnectMapping.isDuplicate(
            snapshot(distanceM = 8_000.0),
            existingByRecordId = null,
            sameStartWindow = listOf(existing(distanceM = 16_000.0)),
        )
        assertFalse(dup)
    }

    @Test
    fun `duplicate distance tolerance boundary is inclusive`() {
        // exactly +10% within the window counts as the same workout
        val dup = HealthConnectMapping.isDuplicate(
            snapshot(distanceM = 8_000.0),
            existingByRecordId = null,
            sameStartWindow = listOf(existing(distanceM = 8_800.0)),
        )
        assertTrue(dup)
    }

    @Test
    fun `similar distance outside the start window is not a duplicate`() {
        val dup = HealthConnectMapping.isDuplicate(
            snapshot(startMs = 1_700_000_000_000 + 10 * 60_000),
            existingByRecordId = null,
            sameStartWindow = emptyList(), // window query would not return the old run
        )
        assertFalse(dup)
    }

    @Test
    fun `different sports at same time and distance are distinct`() {
        assertFalse(HealthConnectMapping.isDuplicate(snapshot(), null, listOf(existing().copy(type = "RIDE"))))
    }

    @Test
    fun `source corrections preserve edited fields and rich content`() {
        val first = HealthConnectMapping.toActivityEntity(snapshot(), id = "fixed")
            .copy(name = "My title", notes = "My notes", routeJson = "route")
        val changed = HealthConnectMapping.mergeImportedActivity(first, snapshot(title = "Corrected", distanceM = 9000.0), 72.0)
        assertEquals("My title", changed.name)
        assertEquals(9000.0, changed.distanceMeters, 0.0)
        assertEquals("My notes", changed.notes)
        assertEquals("route", changed.routeJson)
    }

    @Test
    fun `edited distance remains while untouched title follows source`() {
        val first = HealthConnectMapping.toActivityEntity(snapshot(), id = "fixed").copy(distanceMeters = 8500.0)
        val merged = HealthConnectMapping.mergeImportedActivity(first, snapshot(title = "New title", distanceM = 9000.0), 72.0)
        assertEquals("New title", merged.name)
        assertEquals(8500.0, merged.distanceMeters, 0.0)
    }

    @Test
    fun `distance correction works without elevation and revoked heart rate keeps its baseline`() {
        val first = HealthConnectMapping.toActivityEntity(snapshot(), id = "fixed")
        val partial = snapshot(distanceM = 9000.0, avgHr = null, maxHr = null).copy(elevationMeters = null)
        val merged = HealthConnectMapping.mergeImportedActivity(first, partial, 72.0,
            HcMetricAccess(heartRate = false, elevation = false))
        assertEquals(9000.0, merged.distanceMeters, 0.0)
        assertEquals(152.0, merged.averageHr!!, 0.0)
        assertEquals(120.0, merged.totalElevation, 0.0)
        val restored = HealthConnectMapping.mergeImportedActivity(merged, snapshot(distanceM = 9000.0, avgHr = 160), 72.0)
        assertEquals(160.0, restored.averageHr!!, 0.0)
    }

    @Test
    fun `legacy source record gains baseline without changing its fields`() {
        val old = existing(hcRecordId = "hc-1")
        val merged = HealthConnectMapping.mergeImportedActivity(old, snapshot(distanceM = 9000.0), 72.0)
        assertEquals(old.distanceMeters, merged.distanceMeters, 0.0)
        assertEquals(old.name, merged.name)
        assertNotNull(merged.hcSourceSnapshotJson)
    }

    // ---- mapping ----

    @Test
    fun `snapshot maps to a local activity`() {
        val a = HealthConnectMapping.toActivityEntity(snapshot(), id = "fixed-id")
        assertEquals("fixed-id", a.id)
        assertEquals("Morning Run", a.name)
        assertEquals("RUN", a.type)
        assertEquals(8_000.0, a.distanceMeters, 1e-9)
        assertEquals(45 * 60, a.movingTimeSec)
        assertEquals(152.0, a.averageHr!!, 1e-9)
        assertEquals(171, a.maxHr)
        assertEquals(120.0, a.totalElevation, 1e-9)
        assertEquals(520, a.calories)
        assertEquals("hc-1", a.hcRecordId)
        assertNull(a.serverId)
        assertNull(a.routeJson)
        // vdot estimated from 8 km in 45 min — pinned against the same helper
        // recorded runs use, including the too-short-for-vdot guard
        assertEquals(
            com.runflow2.app.data.repo.RunFlowRepository.estimateVdot(8.0, 45 * 60),
            a.estimatedVdot,
        )
        val short = HealthConnectMapping.toActivityEntity(snapshot(distanceM = 1_500.0, minutes = 8))
        assertNull(short.estimatedVdot)
        // steps 7600 over 45 min → 168.9 steps/min average cadence
        assertEquals(7600.0 * 60 / 2700, a.averageCadence!!, 0.01)
    }

    @Test
    fun `blank titles fall back to a generated name`() {
        val a = HealthConnectMapping.toActivityEntity(snapshot(title = "  "))
        assertFalse(a.name.isBlank())
        assertTrue(a.name.startsWith("Run"))
    }

    @Test
    fun `sessions without calorie records get a MET estimate`() {
        // Source apps that write no TotalCaloriesBurned records leave kcal
        // null — the import must not produce a calorie-less run.
        val s = snapshot(recordId = "hc-no-kcal").copy(caloriesKcal = null)
        val a = HealthConnectMapping.toActivityEntity(s, weightKg = 72.0)
        assertNotNull(a.calories)
        // 45 min easy-moderate run @ 8 km/45 min ≈ 2.96 m/s → moderate 9.8 MET
        // → 9.8 × 72 × 0.75 ≈ 529 kcal (the same model the web engine uses)
        assertEquals(HealthConnectMapping.estimateCalories(s, 72.0), a.calories)
        assertTrue(a.calories!! in 300..700)
    }

    @Test
    fun `non-running sessions omit estimatedVdot and use sport-specific calorie METs`() {
        val ride = snapshot(recordId = "hc-ride", distanceM = 25_000.0, minutes = 60).copy(
            activityType = "RIDE",
            caloriesKcal = null,
        )
        val rideEntity = HealthConnectMapping.toActivityEntity(ride, weightKg = 72.0)
        assertNull(rideEntity.estimatedVdot)
        val runSameDist = ride.copy(activityType = "RUN")
        assertTrue(
            "Ride calorie estimate should differ from running MET estimate",
            HealthConnectMapping.estimateCalories(ride, 72.0) != HealthConnectMapping.estimateCalories(runSameDist, 72.0),
        )
    }
}
