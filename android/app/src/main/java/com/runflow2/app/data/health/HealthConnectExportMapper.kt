package com.runflow2.app.data.health

import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.ElevationGainedRecord
import androidx.health.connect.client.records.ExerciseRoute
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.TotalCaloriesBurnedRecord
import androidx.health.connect.client.records.metadata.Device
import androidx.health.connect.client.records.metadata.Metadata
import androidx.health.connect.client.units.Energy
import androidx.health.connect.client.units.Length
import com.runflow2.app.data.db.ActivityEntity
import com.runflow2.app.data.net.Api
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset

/**
 * Pure mapping from local [ActivityEntity] to Health Connect records for opt-in workout export
 * (so Strava and other Health Connect consumers can pick up RunFlow-recorded workouts).
 */
object HealthConnectExportMapper {

    /**
     * Activities imported from Health Connect, Intervals.icu, or a remote server, or demo/invalid
     * rows, are not auto-exported back to Health Connect so we never create sync echo loops.
     */
    fun isAutoExportable(activity: ActivityEntity): Boolean =
        !activity.isDemo &&
            activity.hcRecordId.isNullOrBlank() &&
            activity.intervalsActivityId.isNullOrBlank() &&
            activity.recordedLocally &&
            activity.movingTimeSec > 0 &&
            activity.startDate > 0L

    /** Manual export allows retrying or exporting local activities (even after server sync), while still blocking demo/HC/server-pulled echo rows. */
    fun isManuallyExportable(activity: ActivityEntity): Boolean =
        !activity.isDemo &&
            activity.hcRecordId.isNullOrBlank() &&
            activity.intervalsActivityId.isNullOrBlank() &&
            activity.recordedLocally &&
            activity.movingTimeSec > 0 &&
            activity.startDate > 0L

    fun clientRecordIdFor(activityId: String, suffix: String = "session"): String =
        "runflow-activity-$activityId-$suffix"

    fun mapToExerciseType(type: String): Int = when (type.uppercase()) {
        "RUN" -> ExerciseSessionRecord.EXERCISE_TYPE_RUNNING
        "RIDE", "VIRTUAL_RIDE" -> ExerciseSessionRecord.EXERCISE_TYPE_BIKING
        "SWIM" -> ExerciseSessionRecord.EXERCISE_TYPE_SWIMMING_OPEN_WATER
        "WALK" -> ExerciseSessionRecord.EXERCISE_TYPE_WALKING
        "HIKE" -> ExerciseSessionRecord.EXERCISE_TYPE_HIKING
        "WORKOUT", "STRENGTH" -> ExerciseSessionRecord.EXERCISE_TYPE_STRENGTH_TRAINING
        else -> ExerciseSessionRecord.EXERCISE_TYPE_RUNNING
    }

    /**
     * Builds an [ExerciseRoute] preferring `streamsJson.latlng` (written 1-to-1 alongside
     * `time` and `altitude` by [com.runflow2.app.recording.StreamCapture.build]) when present
     * and valid, falling back to [ActivityEntity.routeJson] (`[[lat,lng],...]`) otherwise.
     * Returns null when fewer than 2 valid coordinates exist.
     */
    fun buildExerciseRoute(
        routeJson: String?,
        streamsJson: String?,
        start: Instant,
        end: Instant,
    ): ExerciseRoute? {
        if (!end.isAfter(start)) return null

        val streamObj = streamsJson?.takeIf { it.isNotBlank() }?.let {
            runCatching { Api.json.parseToJsonElement(it) as? JsonObject }.getOrNull()
        }
        val rawTimes = (streamObj?.get("time") as? JsonArray)
        val rawAltitudes = (streamObj?.get("altitude") as? JsonArray)
        val rawStreamLatLng = (streamObj?.get("latlng") as? JsonArray)

        data class RouteSample(val lat: Double, val lng: Double, val timeSec: Double?, val altM: Double?)

        val streamSamples = rawStreamLatLng?.let { latLngArr ->
            val alignTimes = rawTimes != null && rawTimes.size == latLngArr.size
            val alignAlts = rawAltitudes != null && rawAltitudes.size == latLngArr.size
            buildList(latLngArr.size) {
                for (i in latLngArr.indices) {
                    val (lat, lng) = parseCoordPair(latLngArr[i]) ?: continue
                    val t = if (alignTimes) (rawTimes!![i] as? JsonPrimitive)?.doubleOrNull?.takeIf(Double::isFinite) else null
                    val alt = if (alignAlts) (rawAltitudes!![i] as? JsonPrimitive)?.doubleOrNull?.takeIf(Double::isFinite) else null
                    add(RouteSample(lat, lng, t, alt))
                }
            }
        }.orEmpty()

        val samples: List<RouteSample> = if (streamSamples.size >= 2) {
            streamSamples
        } else {
            if (routeJson.isNullOrBlank()) return null
            val coords = parseRouteCoords(routeJson)
            if (coords.size < 2) return null
            val timesSec = rawTimes?.mapNotNull { (it as? JsonPrimitive)?.doubleOrNull?.takeIf(Double::isFinite) }
            val altitudesM = rawAltitudes?.mapNotNull { (it as? JsonPrimitive)?.doubleOrNull?.takeIf(Double::isFinite) }
            val useStreamTimes = timesSec != null && timesSec.size == coords.size
            val useAltitudes = altitudesM != null && altitudesM.size == coords.size
            coords.mapIndexed { i, (lat, lng) ->
                RouteSample(
                    lat = lat,
                    lng = lng,
                    timeSec = if (useStreamTimes) timesSec!![i] else null,
                    altM = if (useAltitudes) altitudesM!![i] else null,
                )
            }
        }
        if (samples.size < 2) return null

        val maxRouteMs = (end.toEpochMilli() - 1L).coerceAtLeast(start.toEpochMilli())
        val spanMs = (maxRouteMs - start.toEpochMilli()).coerceAtLeast(0L)
        val useAlignedTimes = samples.all { it.timeSec != null }

        val locations = ArrayList<ExerciseRoute.Location>(samples.size)
        var prevMs = start.toEpochMilli() - 1L
        for (i in samples.indices) {
            val sample = samples[i]
            val rawMs = if (useAlignedTimes) {
                start.toEpochMilli() + (sample.timeSec!! * 1000.0).toLong()
            } else {
                start.toEpochMilli() + ((spanMs.toDouble() * i) / (samples.size - 1).coerceAtLeast(1)).toLong()
            }
            val minAllowed = if (i == 0) start.toEpochMilli() else prevMs + 1L
            if (minAllowed > maxRouteMs) break
            val clampedMs = rawMs.coerceIn(minAllowed, maxRouteMs)
            prevMs = clampedMs
            val alt = sample.altM?.takeIf { it in -500.0..10_000.0 }?.let(Length::meters)

            locations += ExerciseRoute.Location(
                time = Instant.ofEpochMilli(clampedMs),
                latitude = sample.lat,
                longitude = sample.lng,
                altitude = alt,
            )
        }
        return if (locations.size >= 2) ExerciseRoute(route = locations) else null
    }

    /** Preserves elapsed duration when paused GPS stream times exceed movingTimeSec. */
    internal fun computeElapsedSeconds(movingTimeSec: Int, streamsJson: String?): Long {
        val base = movingTimeSec.coerceAtLeast(1).toLong()
        if (streamsJson.isNullOrBlank()) return base
        val obj = runCatching { Api.json.parseToJsonElement(streamsJson) as? JsonObject }.getOrNull() ?: return base
        val maxStreamSec = (obj["time"] as? JsonArray)
            ?.mapNotNull { (it as? JsonPrimitive)?.doubleOrNull?.takeIf { d -> d.isFinite() && d >= 0.0 } }
            ?.maxOrNull()
            ?.toLong()
            ?: return base
        // Add +1s buffer so final stream sample stays strictly before endTime.
        return maxOf(base, maxStreamSec + 1L)
    }

    private fun parseCoordPair(el: kotlinx.serialization.json.JsonElement): Pair<Double, Double>? {
        val pair = el as? JsonArray ?: return null
        if (pair.size < 2) return null
        val lat = (pair[0] as? JsonPrimitive)?.doubleOrNull ?: return null
        val lng = (pair[1] as? JsonPrimitive)?.doubleOrNull ?: return null
        if (!lat.isFinite() || !lng.isFinite()) return null
        if (lat !in -90.0..90.0 || lng !in -180.0..180.0) return null
        return lat to lng
    }

    internal fun parseRouteCoords(routeJson: String): List<Pair<Double, Double>> {
        val arr = runCatching { Api.json.parseToJsonElement(routeJson) as? JsonArray }.getOrNull()
            ?: return emptyList()
        val out = ArrayList<Pair<Double, Double>>(arr.size)
        for (el in arr) {
            parseCoordPair(el)?.let { out += it }
        }
        return out
    }

    data class BuiltRecords(
        val session: ExerciseSessionRecord,
        val extras: List<Record>,
        val includedRoute: Boolean,
    ) {
        val all: List<Record> get() = buildList {
            add(session)
            addAll(extras)
        }
    }

    fun buildRecords(
        activity: ActivityEntity,
        includeRoute: Boolean,
        includeDistance: Boolean,
        includeElevation: Boolean,
        includeCalories: Boolean,
        zoneId: ZoneId = ZoneId.systemDefault(),
        exportTimestampMs: Long = System.currentTimeMillis(),
    ): BuiltRecords {
        val start = Instant.ofEpochMilli(activity.startDate)
        val elapsedSec = computeElapsedSeconds(activity.movingTimeSec, activity.streamsJson)
        val end = start.plusSeconds(elapsedSec)
        val startOffset: ZoneOffset = zoneId.rules.getOffset(start)
        val endOffset: ZoneOffset = zoneId.rules.getOffset(end)
        val version = maxOf(activity.updatedAt, exportTimestampMs).coerceAtLeast(1L)
        val resolvedRoute = buildExerciseRoute(activity.routeJson, activity.streamsJson, start, end)
        val hasGpsRoute = resolvedRoute != null || !activity.routeJson.isNullOrBlank()
        val phone = Device(type = Device.TYPE_PHONE)
        fun recordMeta(suffix: String): Metadata = if (hasGpsRoute) {
            Metadata.activelyRecorded(
                device = phone,
                clientRecordId = clientRecordIdFor(activity.id, suffix),
                clientRecordVersion = version,
            )
        } else {
            Metadata.manualEntry(
                clientRecordId = clientRecordIdFor(activity.id, suffix),
                clientRecordVersion = version,
            )
        }

        val route = if (includeRoute) resolvedRoute else null

        val session = ExerciseSessionRecord(
            startTime = start,
            startZoneOffset = startOffset,
            endTime = end,
            endZoneOffset = endOffset,
            metadata = recordMeta("session"),
            exerciseType = mapToExerciseType(activity.type),
            title = activity.name.takeIf { it.isNotBlank() },
            notes = activity.notes?.takeIf { it.isNotBlank() },
            exerciseRoute = route,
        )

        val extras = mutableListOf<Record>()
        if (includeDistance && activity.distanceMeters > 0.0 && activity.distanceMeters.isFinite()) {
            extras += DistanceRecord(
                startTime = start,
                startZoneOffset = startOffset,
                endTime = end,
                endZoneOffset = endOffset,
                distance = Length.meters(activity.distanceMeters),
                metadata = recordMeta("distance"),
            )
        }
        if (includeElevation && activity.totalElevation > 0.0 && activity.totalElevation.isFinite()) {
            extras += ElevationGainedRecord(
                startTime = start,
                startZoneOffset = startOffset,
                endTime = end,
                endZoneOffset = endOffset,
                elevation = Length.meters(activity.totalElevation),
                metadata = recordMeta("elevation"),
            )
        }
        val kcal = activity.calories
        if (includeCalories && kcal != null && kcal > 0) {
            extras += TotalCaloriesBurnedRecord(
                startTime = start,
                startZoneOffset = startOffset,
                endTime = end,
                endZoneOffset = endOffset,
                energy = Energy.kilocalories(kcal.toDouble()),
                metadata = recordMeta("calories"),
            )
        }

        return BuiltRecords(
            session = session,
            extras = extras,
            includedRoute = route != null,
        )
    }
}
