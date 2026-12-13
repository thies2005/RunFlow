package com.runflow2.app.data.sync

import com.runflow2.app.data.db.ActivityEntity
import com.runflow2.app.data.db.SyncQueueEntity
import com.runflow2.app.data.net.Api
import com.runflow2.app.data.net.CreateActivityRequest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.util.UUID
import kotlin.math.abs
import kotlin.math.max

/** Keep cross-provider matching in step with Web/src/lib/activities/dedupe.ts. */
internal const val ACTIVITY_WINDOW_MS = 5 * 60_000L

internal fun ActivityEntity.matchesRecording(type: String, start: Long, meters: Double, seconds: Int): Boolean {
    fun sport(value: String) = if (value == "VIRTUAL_RIDE") "RIDE" else serverTypeFromLocal(value)
    if (isDemo || sport(this.type) != sport(type) || abs(startDate - start) > ACTIVITY_WINDOW_MS) return false
    val duration = max(movingTimeSec, seconds)
    val similarTime = duration > 0 && abs(movingTimeSec - seconds).toDouble() / duration <= 0.20
    if (distanceMeters < 100 || meters < 100) return similarTime
    val difference = abs(distanceMeters - meters) / max(distanceMeters, meters)
    return difference <= 0.15 || (similarTime && difference <= 0.25)
}

internal fun ActivityEntity.createMutation() = SyncQueueEntity(
    entityType = SyncManager.TYPE_ACTIVITY_CREATE,
    localId = id,
    payloadJson = Api.json.encodeToString(CreateActivityRequest.serializer(), toCreateRequest()),
    idempotencyKey = UUID.randomUUID().toString(),
)

internal fun ActivityEntity.updateMutation() = SyncQueueEntity(
    entityType = SyncManager.TYPE_ACTIVITY_UPDATE,
    localId = id,
    payloadJson = buildJsonObject {
        serverId?.let { put("activityId", it) }
        put("name", name)
        put("type", serverTypeFromLocal(type))
        trainingType?.let { put("trainingType", it) }
    }.toString(),
)
