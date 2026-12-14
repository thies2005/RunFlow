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
}
