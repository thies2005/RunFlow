package com.runflow2.app

import com.runflow2.app.data.db.DailyEntryEntity
import com.runflow2.app.data.net.Api
import com.runflow2.app.data.net.ServerReadinessDto
import com.runflow2.app.data.sync.cachedComponentScores
import com.runflow2.app.data.sync.ReadinessChoice
import com.runflow2.app.data.sync.acknowledgeReadiness
import com.runflow2.app.data.sync.readinessBatch
import com.runflow2.app.data.sync.readinessSyncState
import com.runflow2.app.data.sync.readinessWriteBody
import com.runflow2.app.data.sync.reconcileReadiness
import com.runflow2.app.data.sync.rebaseManualEdit
import com.runflow2.app.domain.readiness.ReadinessPayload
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ReadinessSyncTest {
    private val scope = "test-workspace"


    /** serializeDailyRecord output of a pushed day with metrics + cache. */
    private val serverRecordJson = """
        {
          "id": "rec-1",
          "date": "2026-10-07",
          "compositeScore": 71.5,
          "state": "good",
          "confidence": "partial",
          "componentScores": {
            "hrr": {"score": 80.0, "isAvailable": true, "reason": "rhr ok"},
            "sleep": {"score": 70.0, "isAvailable": true}
          },
          "reasons": ["Resting heart rate stable", "Sleep: 7.0h"],
          "rhrJson": {"todayRhr": 54.0, "baselineRhr": 55.0, "rhrDelta": -1.0, "trendDirection": 0},
          "sleepJson": {"totalDurationMinutes": 420.0, "deepMinutes": 60.0, "remMinutes": 90.0,
                         "lightMinutes": 270.0, "deepPercent": 14.28, "remPercent": 21.43},
          "loadJson": {"todayTrimp": 82.4, "atl": 61.1, "ctl": 55.7, "tsb": -5.4,
                        "workloadRatio": 1.1, "trimpStrategy": "unavailable", "sevenDayTrimpTotal": 380.0},
          "subjectiveJson": {"exhaustionLevel": 3, "muscleSoreness": 2, "stressLevel": 1,
                              "note": "felt fine", "enteredAt": "2026-10-07T07:30:00.000Z"},
          "hrvJson": {"todayHrv": 62.0, "baselineHrv": 60.0, "hrvDelta": 2.0, "trendDirection": "up"},
          "overrideJson": null,
          "computedAt": "2026-10-07T06:00:00.000Z",
          "syncedAt": "2026-10-07T06:00:05.000Z",
          "maxHr": 190,
          "restingHr": 52,
          "createdAt": "2026-10-07T06:00:00.000Z",
          "updatedAt": "2026-10-07T09:00:00.000Z"
        }
    """.trimIndent()

    private fun decode(json: String = serverRecordJson): ServerReadinessDto =
        Api.json.decodeFromString(ServerReadinessDto.serializer(), json)

    private fun local(
        updatedAt: Long,
        dirty: Boolean = false,
        restingHr: Int? = 50,
    ) = DailyEntryEntity(
        date = "2026-10-07",
        restingHr = restingHr,
        hrvMs = 55.0,
        sleepMinutes = 400,
        deepMinutes = 50,
        remMinutes = 80,
        lightMinutes = 270,
        exhaustionLevel = null,
        muscleSoreness = null,
        stressLevel = null,
        note = null,
        sourceRhr = "hc",
        sourceHrv = "hc",
        sourceSleep = "hc",
        manuallyEdited = false,
        updatedAt = updatedAt,
        dirty = dirty,
        score = 65.0,
        state = "moderate",
        confidence = "estimated",
        componentScoresJson = """{"hrr":{"score":60.0,"isAvailable":true}}""",
    )

    @Test
    fun `server record parses the serialized daily shape`() {
        val dto = decode()
        assertEquals("2026-10-07", dto.date)
        assertEquals(71.5, dto.compositeScore, 0.0)
        assertEquals("good", dto.state)
        assertEquals("partial", dto.confidence)
        // raw JsonElements: both component keys must survive decoding
        val scores = dto.componentScores.toString()
        assertTrue("hrr" in scores)
        assertTrue("sleep" in scores)
        assertEquals(190, dto.maxHr)
        assertEquals("2026-10-07T09:00:00.000Z", dto.updatedAt)
    }

    @Test
    fun `server record creates a local row when none exists`() {
        val merged = reconcileReadiness(scope, null, decode())!!
        assertEquals("2026-10-07", merged.date)
        // metrics come from the *Json columns, not the profile-level fields
        assertEquals(54, merged.restingHr)
        assertEquals(62.0, merged.hrvMs!!, 0.0)
        assertEquals(420, merged.sleepMinutes)
        assertEquals(60, merged.deepMinutes)
        assertEquals(90, merged.remMinutes)
        assertEquals(270, merged.lightMinutes)
        assertEquals(3, merged.exhaustionLevel)
        assertEquals(2, merged.muscleSoreness)
        assertEquals(1, merged.stressLevel)
        assertEquals("felt fine", merged.note)
        // pulled rows: sync-sourced, never dirty, never user-owned
        assertEquals("sync", merged.sourceRhr)
        assertEquals("sync", merged.sourceHrv)
        assertEquals("sync", merged.sourceSleep)
        assertFalse(merged.manuallyEdited)
        assertFalse(merged.dirty)
        // cache columns from the record (the day's RHR, not the profile's 52)
        assertEquals(71.5, merged.score!!, 0.0)
        assertEquals("good", merged.state)
        assertEquals("partial", merged.confidence)
        val components = merged.cachedComponentScores()
        assertEquals(80.0, components.getValue("hrr").score, 0.0)
        // updatedAt = the server record's updatedAt
        assertEquals(Instant.parse("2026-10-07T09:00:00.000Z").toEpochMilli(), merged.updatedAt)
    }

    @Test
    fun `existing dirty row with no prior base blocks overlapping edits`() {
        val existing = local(updatedAt = 1_000L, dirty = true)
        val merged = reconcileReadiness(scope, existing, decode())!!
        assertEquals(existing.sleepMinutes, merged.sleepMinutes)
        assertTrue(merged.readinessSyncState()!!.conflict)
    }

    @Test
    fun `subsequent pull takes server edits even when local clock ran ahead`() {
        val first = decode()
        val existing = reconcileReadiness(scope, null, first)!!.copy(updatedAt = Long.MAX_VALUE)
        val next = first.copy(etag = "next", sleepJson = Api.json.parseToJsonElement("""{"totalDurationMinutes":450}"""))
        val merged = reconcileReadiness(scope, existing, next)!!
        assertEquals(450, merged.sleepMinutes)
        assertFalse(merged.dirty)
    }

    @Test
    fun `same-day sleep change merges Web stress change against the acknowledged base`() {
        val first = decode()
        val existing = reconcileReadiness(scope, null, first)!!
        val android = existing.copy(sleepMinutes = 450, dirty = true, sourceSleep = "hc")
        val web = first.copy(subjectiveJson = Api.json.parseToJsonElement("""{"stressLevel":4,"mood":6}"""))
        val merged = reconcileReadiness(scope, android, web)!!
        assertEquals(450, merged.sleepMinutes)
        assertEquals(4, merged.stressLevel)
        assertEquals("hc", merged.sourceSleep)
        assertNull(merged.score)
        assertTrue(merged.dirty)
        assertFalse(merged.readinessSyncState()!!.conflict)
        val body = readinessWriteBody(merged, web, ReadinessPayload(date = existing.date))
        assertFalse("subjectiveJson" in body)
        assertFalse("overrideJson" in body)
    }

    @Test
    fun `overlapping edits remain pending until an explicit choice`() {
        val first = decode()
        val existing = reconcileReadiness(scope, null, first)!!
        val android = existing.copy(stressLevel = 3, sleepMinutes = 450, dirty = true)
        val web = first.copy(subjectiveJson = Api.json.parseToJsonElement("""{"stressLevel":4,"note":"from Web"}"""))
        val pending = reconcileReadiness(scope, android, web)!!
        assertEquals(3, pending.stressLevel)
        assertEquals(first, pending.readinessSyncState()!!.base)
        assertEquals(web, pending.readinessSyncState()!!.conflicting)
        val choseServer = reconcileReadiness(scope, pending, web, ReadinessChoice.SERVER)!!
        assertEquals(450, choseServer.sleepMinutes)
        assertEquals(4, choseServer.stressLevel)
        assertEquals("from Web", choseServer.note)
        assertTrue(choseServer.dirty)
        assertFalse(choseServer.readinessSyncState()!!.conflict)
    }

    @Test
    fun `acknowledgment keeps whichever input was edited during the upload`() {
        val first = decode()
        val existing = reconcileReadiness(scope, null, first)!!
        val sent = existing.copy(sleepMinutes = 450, dirty = true)
        val editing = sent.copy(sleepMinutes = 480)
        val canonical = first.copy(sleepJson = Api.json.parseToJsonElement("""{"totalDurationMinutes":450}"""))
        val next = acknowledgeReadiness(scope, sent, editing, canonical)
        assertEquals(480, next.sleepMinutes)
        assertTrue(next.dirty)
        assertEquals(canonical, next.readinessSyncState()!!.base)
        assertFalse(acknowledgeReadiness(scope, sent, sent, canonical).dirty)
    }

    @Test
    fun `explicit note clear retains unsupported subjective fields`() {
        val remote = decode().copy(subjectiveJson = Api.json.parseToJsonElement("""{"notes":"previous","mood":8,"stress":2}"""))
        val android = reconcileReadiness(scope, null, remote)!!.copy(note = null, dirty = true)
        val body = readinessWriteBody(android, remote, ReadinessPayload(date = android.date))
        assertEquals(Api.json.parseToJsonElement("8"), (body["subjectiveJson"] as JsonObject)["mood"])
        assertEquals(JsonNull, (body["subjectiveJson"] as JsonObject)["notes"])
        assertEquals(JsonNull, (body["subjectiveJson"] as JsonObject)["note"])
        assertEquals(2, android.stressLevel)
    }

    @Test
    fun `manual form saves its own changes over an intervening pull`() {
        val existing = reconcileReadiness(scope, null, decode())!!
        val editing = existing.copy(sleepMinutes = 450)
        val settled = existing.copy(stressLevel = 4)
        val rebased = editing.rebaseManualEdit(existing, settled)
        assertEquals(450, rebased.sleepMinutes)
        assertEquals(4, rebased.stressLevel)
    }

    @Test
    fun `a different account cannot replace a row associated with another workspace`() {
        val existing = reconcileReadiness(scope, null, decode())!!
        assertEquals(existing, reconcileReadiness("other-workspace", existing, decode().copy(etag = "other")))
    }

    @Test
    fun `unavailable server state maps to null cache columns`() {
        val json = """
            {"id":"rec-2","date":"2026-10-06","compositeScore":0,"state":"unavailable",
             "confidence":"unavailable","componentScores":{},"reasons":[],
             "rhrJson":{"todayRhr":58.0},"sleepJson":null,"loadJson":null,
             "subjectiveJson":null,"hrvJson":null,"overrideJson":null,
             "computedAt":null,"syncedAt":"2026-10-06T06:00:00.000Z",
             "maxHr":null,"restingHr":null,
             "createdAt":"2026-10-06T06:00:00.000Z","updatedAt":"2026-10-06T06:00:00.000Z"}
        """.trimIndent()
        val merged = reconcileReadiness(scope, null, decode(json))!!
        assertEquals(58, merged.restingHr)
        assertNull(merged.sleepMinutes)
        assertNull(merged.sourceSleep)
        assertNull(merged.score)
        assertNull(merged.state)
        assertNull(merged.confidence)
        assertNull(merged.componentScoresJson)
    }

    @Test
    fun `malformed dates are skipped`() {
        val json = serverRecordJson.replace("\"date\": \"2026-10-07\"", "\"date\": \"07/10/2026\"")
        assertNull(reconcileReadiness(scope, null, decode(json)))
    }

    @Test
    fun `null loadJson is omitted from write body so server load metrics are preserved`() {
        val remote = decode()
        val android = reconcileReadiness(scope, null, remote)!!.copy(note = "feeling fresh", dirty = true)
        val body = readinessWriteBody(android, remote, ReadinessPayload(date = android.date, loadJson = null))
        assertFalse("loadJson" in body)
    }

    @Test
    fun `web aliases round trip clears and ownership`() {
        val remote = decode().copy(
            rhrJson = Api.json.parseToJsonElement("""{"restingHrBpm":54,"source":"WEB_CHECKIN"}"""),
            hrvJson = Api.json.parseToJsonElement("""{"rmssdMs":48.5}"""),
            sleepJson = Api.json.parseToJsonElement("""{"durationMinutes":450,"source":"hc"}"""),
        )
        val row = reconcileReadiness(scope, null, remote)!!
        assertEquals(54, row.restingHr)
        assertEquals(48.5, row.hrvMs!!, 0.0)
        assertEquals(450, row.sleepMinutes)
        assertEquals("manual", row.sourceRhr)
        assertEquals("hc", row.sourceSleep)
        val body = readinessWriteBody(row.copy(restingHr = null), remote, ReadinessPayload(date = row.date))
        val group = body["rhrJson"] as JsonObject
        assertEquals(JsonNull, group["todayRhr"])
        assertEquals(JsonNull, group["restingHrBpm"])
    }

    @Test
    fun `derived only changes survive a read of the same pending revision`() {
        val remote = decode().copy(state = "unavailable", etag = "before")
        val scored = reconcileReadiness(scope, null, remote)!!.copy(score = 73.0, state = "good", dirty = true)
        assertEquals(scored, reconcileReadiness(scope, scored, remote))
        val canonical = remote.copy(etag = "after", state = "good", compositeScore = 73.0)
        assertFalse(acknowledgeReadiness(scope, scored, scored, canonical).dirty)
    }

    @Test
    fun `eight retrying days do not block the ninth day`() {
        val rows = (1..9).map { local(0, dirty = true).copy(date = "2026-10-0$it") }
        val first = readinessBatch(rows, null, 8)
        assertEquals(8, first.size)
        assertEquals(rows.last(), readinessBatch(rows, first.last().date, 8).first())
    }

    @Test
    fun `legacy server confidence strings map to canonical values`() {
        assertEquals("full", reconcileReadiness(scope, null, decode().copy(confidence = "HIGH"))!!.confidence)
        assertEquals("partial", reconcileReadiness(scope, null, decode().copy(confidence = "MEDIUM"))!!.confidence)
        assertEquals("estimated", reconcileReadiness(scope, null, decode().copy(confidence = "LOW"))!!.confidence)
    }

    @Test
    fun `subjectiveScale 5 scales web ratings to canonical 1 to 10 range`() {
        val fiveScale = decode().copy(
            subjectiveJson = Api.json.parseToJsonElement(
                """{"subjectiveScale":5,"soreness":4,"stress":2}"""
            ),
        )
        val merged = reconcileReadiness(scope, null, fiveScale)!!
        assertEquals(8, merged.muscleSoreness)
        assertEquals(3, merged.stressLevel)

        val tenScale = decode().copy(
            subjectiveJson = Api.json.parseToJsonElement(
                """{"subjectiveScale":10,"muscleSoreness":8,"stressLevel":3,"soreness":4,"stress":2}"""
            ),
        )
        val mergedTen = reconcileReadiness(scope, null, tenScale)!!
        assertEquals(8, mergedTen.muscleSoreness)
        assertEquals(3, mergedTen.stressLevel)
    }
}
