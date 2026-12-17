package com.runflow2.app

import com.runflow2.app.data.intervals.IntervalsEventPayload
import com.runflow2.app.data.net.Api
import com.runflow2.app.data.net.CreatePlanRequest
import com.runflow2.app.data.net.ImportPlanRequest
import com.runflow2.app.domain.plan.structured.RepeatGroup
import com.runflow2.app.domain.plan.structured.StructuredWorkoutV2
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class ContractFixturesTest {

    private fun fixtureText(name: String): String {
        val candidates = listOf(
            File("../contracts/fixtures/$name"),
            File("../../contracts/fixtures/$name"),
            File("contracts/fixtures/$name"),
        )
        val file = candidates.firstOrNull { it.isFile }
            ?: error("Could not locate contract fixture $name from ${File(".").absolutePath}")
        return file.readText()
    }

    @Test
    fun `decodes create-plan-request fixture with mobile baseline fields`() {
        val req = Api.json.decodeFromString(CreatePlanRequest.serializer(), fixtureText("create-plan-request.json"))
        assertEquals("Autumn Half Marathon", req.name)
        assertEquals(48.5, req.baselineVdot!!, 0.001)
        assertEquals(250, req.baselineFtpWatts)
        assertEquals("TRIATHLON", req.sport)
    }

    @Test
    fun `decodes import-plan-request fixture with zero distance and sub-20 vdot`() {
        val req = Api.json.decodeFromString(ImportPlanRequest.serializer(), fixtureText("import-plan-request.json"))
        assertEquals("Offline Marathon Build", req.name)
        assertEquals(18.9, req.currentVdot!!, 0.001)
        assertEquals(2, req.workouts.size)
        assertEquals(0.0, req.workouts[0].targetDistance!!, 0.001)
        assertEquals(0, req.workouts[1].targetHrMinBpm)
    }

    @Test
    fun `decodes canonical and legacy structured-workout fixtures and encodes defaults`() {
        val canonical = Api.json.decodeFromString(
            StructuredWorkoutV2.serializer(),
            fixtureText("structured-workout-v2.json"),
        )
        assertEquals(2, canonical.version)
        assertEquals(3, canonical.steps.size)
        assertTrue(canonical.steps[1] is RepeatGroup)
        assertEquals(4, (canonical.steps[1] as RepeatGroup).times)

        val legacy = Api.json.decodeFromString(
            StructuredWorkoutV2.serializer(),
            fixtureText("structured-workout-legacy-android.json"),
        )
        assertEquals(1, legacy.steps.size)
        assertTrue(legacy.steps[0] is RepeatGroup)
        assertEquals(3, (legacy.steps[0] as RepeatGroup).times)

        val encoded = Json(Api.json) { encodeDefaults = true }.encodeToString(StructuredWorkoutV2.serializer(), legacy)
        assertTrue(encoded.contains("\"kind\":\"repeat\""))
        assertTrue(encoded.contains("\"unit\":\"sec_per_km\""))
    }

    @Test
    fun `decodes intervals-event-payload fixture`() {
        val payload = Api.json.decodeFromString(
            IntervalsEventPayload.serializer(),
            fixtureText("intervals-event-payload.json"),
        )
        assertEquals("WORKOUT", payload.category)
        assertEquals("Ride", payload.type)
        assertEquals("POWER", payload.target)
        assertEquals("runflow-contract-ride-1", payload.externalId)
    }
}
