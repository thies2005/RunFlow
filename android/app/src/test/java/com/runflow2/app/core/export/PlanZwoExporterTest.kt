package com.runflow2.app.core.export

import com.runflow2.app.data.db.WorkoutEntity
import com.runflow2.app.domain.plan.structured.Duration
import com.runflow2.app.domain.plan.structured.RepeatGroup
import com.runflow2.app.domain.plan.structured.StructuredStep
import com.runflow2.app.domain.plan.structured.StructuredWorkoutV2
import com.runflow2.app.domain.plan.structured.Target
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlanZwoExporterTest {

    private val json = Json { encodeDefaults = true }

    private fun workoutWith(v2: StructuredWorkoutV2) = WorkoutEntity(
        id = "w1",
        goalId = "g1",
        scheduledDate = 1_700_000_000_000L,
        workoutType = "RIDE_INTERVALS",
        phase = "BUILD",
        description = "Structured bike intervals",
        targetDistanceKm = null,
        targetPaceSecPerKm = null,
        targetDurationSec = 3600,
        sport = "BIKE",
        structuredStepsJson = json.encodeToString(StructuredWorkoutV2.serializer(), v2),
    )

    @Test
    fun `simple two-step work and recovery repeat without setRest emits IntervalsT`() {
        val v2 = StructuredWorkoutV2(
            steps = listOf(
                RepeatGroup(
                    times = 4,
                    steps = listOf(
                        StructuredStep(kind = "work", label = "VO2", duration = Duration.Time(180), target = Target.Power(ftpPercent = 115.0)),
                        StructuredStep(kind = "recovery", label = "Easy", duration = Duration.Time(120), target = Target.Power(ftpPercent = 50.0)),
                    ),
                ),
            ),
        )
        val xml = PlanZwoExporter.buildZwoXml(workoutWith(v2), ftpWatts = 250)
        assertTrue(xml.contains("""<IntervalsT Repeat="4" OnDuration="180" OffDuration="120" OnPower="1.15" OffPower="0.50" />"""))
    }

    @Test
    fun `multi-step repeat group unrolls all steps without dropping any`() {
        val v2 = StructuredWorkoutV2(
            steps = listOf(
                RepeatGroup(
                    times = 2,
                    steps = listOf(
                        StructuredStep(kind = "work", label = "Over", duration = Duration.Time(120), target = Target.Power(ftpPercent = 105.0)),
                        StructuredStep(kind = "steady", label = "Under", duration = Duration.Time(180), target = Target.Power(ftpPercent = 90.0)),
                        StructuredStep(kind = "recovery", label = "Rest", duration = Duration.Time(60), target = Target.Power(ftpPercent = 50.0)),
                    ),
                ),
            ),
        )
        val xml = PlanZwoExporter.buildZwoXml(workoutWith(v2), ftpWatts = 250)
        assertFalse(xml.contains("<IntervalsT"))
        assertEquals(2, Regex("""<SteadyState Duration="120" Power="1\.05" />""").findAll(xml).count())
        assertEquals(2, Regex("""<SteadyState Duration="180" Power="0\.90" />""").findAll(xml).count())
        assertEquals(2, Regex("""<SteadyState Duration="60" Power="0\.50" />""").findAll(xml).count())
    }

    @Test
    fun `single-step repeat group unrolls without fabricating 120s recovery`() {
        val v2 = StructuredWorkoutV2(
            steps = listOf(
                RepeatGroup(
                    times = 3,
                    steps = listOf(
                        StructuredStep(kind = "work", label = "Tempo", duration = Duration.Time(300), target = Target.Power(ftpPercent = 85.0)),
                    ),
                ),
            ),
        )
        val xml = PlanZwoExporter.buildZwoXml(workoutWith(v2), ftpWatts = 250)
        assertFalse(xml.contains("<IntervalsT"))
        assertFalse(xml.contains("""OffDuration="120""""))
        assertEquals(3, Regex("""<SteadyState Duration="300" Power="0\.85" />""").findAll(xml).count())
    }

    @Test
    fun `repeat group with setRest unrolls and inserts setRest between sets only`() {
        val v2 = StructuredWorkoutV2(
            steps = listOf(
                RepeatGroup(
                    times = 2,
                    setRest = Duration.Time(240),
                    steps = listOf(
                        StructuredStep(kind = "work", label = "Threshold", duration = Duration.Time(300), target = Target.Power(ftpPercent = 100.0)),
                        StructuredStep(kind = "recovery", label = "Jog", duration = Duration.Time(60), target = Target.Power(ftpPercent = 55.0)),
                    ),
                ),
            ),
        )
        val xml = PlanZwoExporter.buildZwoXml(workoutWith(v2), ftpWatts = 250)
        assertFalse(xml.contains("<IntervalsT"))
        assertEquals(2, Regex("""<SteadyState Duration="300" Power="1\.00" />""").findAll(xml).count())
        assertEquals(2, Regex("""<SteadyState Duration="60" Power="0\.55" />""").findAll(xml).count())
        assertEquals(1, Regex("""<SteadyState Duration="240" Power="0\.50" />""").findAll(xml).count())
    }
}
