package com.runflow2.app.data.ai

import com.runflow2.app.domain.model.WorkoutType
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LocalWorkoutProposalParserTest {

    @Test
    fun parsesValidAddAndMoveProposalAndGeneratesLocalHash() {
        val md = """
            Here is your adjusted week:
            ```workout
            [
              {"action":"add","scheduledDate":"2026-12-18","workoutType":"TEMPO","name":"Threshold 2x15m","distanceKm":12.0,"paceSecPerKm":255},
              {"action":"move","workoutId":"wk-123","scheduledDate":"2026-12-20"}
            ]
            ```
        """.trimIndent()

        val ops = LocalWorkoutProposalParser.parseOperations(md)
        assertEquals(2, ops.size)
        assertEquals("add", ops[0].action)
        assertEquals(WorkoutType.TEMPO, ops[0].workoutType)
        assertEquals(12.0, ops[0].distanceKm ?: 0.0, 0.001)
        assertEquals("move", ops[1].action)
        assertEquals("wk-123", ops[1].workoutId)

        val cardsJson = LocalWorkoutProposalParser.extractCardsJson(md, "goal-1")
        assertNotNull(cardsJson)
        assertTrue(cardsJson!!.contains("plan_change_proposal"))
        assertTrue(cardsJson.contains(LocalWorkoutProposalParser.LOCAL_HASH_PREFIX))
    }

    @Test
    fun rejectsOutOfBoundsDatesAndUnknownActions() {
        val md = """
            ```workout
            [
              {"action":"drop_table","scheduledDate":"2026-12-18"},
              {"action":"add","scheduledDate":"1999-01-01","workoutType":"EASY"},
              {"action":"delete"}
            ]
            ```
        """.trimIndent()

        assertEquals(0, LocalWorkoutProposalParser.parseOperations(md).size)
        assertNull(LocalWorkoutProposalParser.extractCardsJson(md, "goal-1"))
    }

    @Test
    fun capsOperationsAtFourteen() {
        val entries = (1..20).joinToString(",") { i ->
            """{"action":"add","scheduledDate":"2026-12-${"%02d".format(10 + (i % 15))}","workoutType":"EASY","distanceKm":8.0}"""
        }
        val md = "```workout\n[$entries]\n```"
        assertEquals(LocalWorkoutProposalParser.MAX_LOCAL_OPERATIONS, LocalWorkoutProposalParser.parseOperations(md).size)
    }

    @Test
    fun parsesModifyWithPaceOnlyAndDecimalDurationMin() {
        val md = """
            ```workout
            [
              {"action":"modify","workoutId":"wk-1","paceSecPerKm":270},
              {"action":"reduce","workoutId":"wk-2","durationMin":45.5}
            ]
            ```
        """.trimIndent()

        val ops = LocalWorkoutProposalParser.parseOperations(md)
        assertEquals(2, ops.size)
        assertEquals(270, ops[0].paceSecPerKm)
        assertEquals(2730, ops[1].targetDurationSec)
    }

    @Test
    fun parsesRichContentFieldsAndHigherPlanStudioCap() {
        val entries = (1..20).joinToString(",") { i ->
            """{"action":"add","scheduledDate":"2026-12-${"%02d".format(10 + (i % 15))}","workoutType":"TEMPO","name":"Cruise $i","description":"3x10m threshold","targetHrZone":4,"targetPaceMin":250,"targetPaceMax":265,"structuredSteps":[{"kind":"warmup","duration":{"type":"time","seconds":600}}]}"""
        }
        val md = "```workout\n[$entries]\n```"
        val ops = LocalWorkoutProposalParser.parseOperations(md, LocalWorkoutProposalParser.MAX_PLAN_STUDIO_OPERATIONS)
        assertEquals(20, ops.size)
        assertEquals("3x10m threshold", ops[0].description)
        assertEquals(4, ops[0].targetHrZone)
        assertEquals(250, ops[0].targetPaceMinSecPerKm)
        assertEquals(265, ops[0].targetPaceMaxSecPerKm)
        assertTrue(ops[0].structuredStepsJson?.contains("\"version\":2") == true)
    }

    @Test
    fun extractsPlanDraftCardWithoutActiveGoal() {
        val md = """
            Here is a 12-week blueprint:
            ```plan-draft
            {"name":"Autumn Half Marathon","sport":"RUN","raceType":"HALF_MARATHON","weeks":12,"weeklyVolumeHint":"45-60 km/wk","method":"80/20 Polarized","rationale":"Steady aerobic progression"}
            ```
        """.trimIndent()
        val cardsJson = LocalWorkoutProposalParser.extractCardsJson(md, goalId = null)
        assertNotNull(cardsJson)
        assertTrue(cardsJson!!.contains("plan_draft_proposal"))
        assertTrue(cardsJson.contains("Autumn Half Marathon"))
    }

    @Test
    fun normalizesFloatTargetsAliasesAndIsoTimestamps() {
        val md = """
            ```workout
            [
              {"action":"modify","workoutId":"wk-9","scheduledDate":"2026-12-21T00:00:00Z","targetDurationSeconds":2700.0,"targetPace":255.4,"targetPaceMin":248.0,"targetPaceMax":262.6,"targetHrZone":4.0}
            ]
            ```
            ```plan-draft
            {"weeks":8}
            ```
            ```plan-draft
            {"name":"Spring 10K","raceDate":"2027-04-10T08:00:00Z","weeks":8.0}
            ```
        """.trimIndent()

        val ops = LocalWorkoutProposalParser.parseOperations(md)
        assertEquals(1, ops.size)
        assertEquals("2026-12-21", ops[0].scheduledDate)
        assertEquals(2700, ops[0].targetDurationSec)
        assertEquals(255, ops[0].paceSecPerKm)
        assertEquals(248, ops[0].targetPaceMinSecPerKm)
        assertEquals(263, ops[0].targetPaceMaxSecPerKm)
        assertEquals(4, ops[0].targetHrZone)

        val draftCard = LocalWorkoutProposalParser.parsePlanDraftCard(md)
        assertNotNull(draftCard)
        val draftJson = draftCard.toString()
        assertTrue(draftJson.contains("Spring 10K"))
        assertTrue(draftJson.contains("2027-04-10"))
    }

    @Test
    fun dropsInvalidStructuredStepsWhileAcceptingValidRepeatTrees() {
        val md = """
            ```workout
            [
              {"action":"add","scheduledDate":"2026-12-22","workoutType":"INTERVALS","name":"Bad Steps","structuredSteps":[{"kind":"warmup","duration":{"type":"bogus"}}]},
              {"action":"add","scheduledDate":"2026-12-23","workoutType":"INTERVALS","name":"Good Repeats","structuredSteps":{"steps":[{"kind":"repeat","times":4,"steps":[{"kind":"work","duration":{"type":"distance","meters":1000}}]}]}}
            ]
            ```
        """.trimIndent()

        val ops = LocalWorkoutProposalParser.parseOperations(md)
        assertEquals(2, ops.size)
        assertNull(ops[0].structuredStepsJson)
        assertNotNull(ops[1].structuredStepsJson)
        assertTrue(ops[1].structuredStepsJson!!.contains("\"repeat\""))
    }
}
