package com.runflow2.app.core.export

import android.content.Context
import android.content.Intent
import androidx.core.content.FileProvider
import com.runflow2.app.data.db.ActivityEntity
import com.runflow2.app.data.net.Api
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import java.io.File
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * Generates a standards-compliant GPX 1.1 file (with Garmin TrackPointExtension
 * for heart rate and cadence) from a local [ActivityEntity] and builds an
 * Android share intent via [FileProvider]. Works 100% offline.
 */
object ActivityGpxExporter {

    private val ISO_INSTANT: DateTimeFormatter = DateTimeFormatter.ISO_INSTANT
    private val FILE_DATE: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd", Locale.US)

    private data class TrackPoint(
        val lat: Double,
        val lng: Double,
        val timeMs: Long,
        val eleM: Double?,
        val hrBpm: Int?,
        val cadRpm: Int?,
    )

    fun hasExportableRoute(activity: ActivityEntity): Boolean =
        extractTrackPoints(activity).size >= 2

    fun buildGpx(activity: ActivityEntity): String? {
        val points = extractTrackPoints(activity)
        if (points.size < 2) return null

        val startIso = ISO_INSTANT.format(Instant.ofEpochMilli(activity.startDate))
        val name = xmlEscape(activity.name.ifBlank { "RunFlow Activity" })
        val gpxType = xmlEscape(mapGpxType(activity.type))
        // Notes are private and must not travel with a shared route.

        val sb = StringBuilder(points.size * 140 + 512)
        sb.appendLine("""<?xml version="1.0" encoding="UTF-8"?>""")
        sb.appendLine(
            """<gpx version="1.1" creator="RunFlow Android" """ +
                """xmlns="http://www.topografix.com/GPX/1/1" """ +
                """xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">"""
        )
        sb.appendLine("  <metadata>")
        sb.appendLine("    <name>$name</name>")
        sb.appendLine("    <time>$startIso</time>")
        sb.appendLine("  </metadata>")
        sb.appendLine("  <trk>")
        sb.appendLine("    <name>$name</name>")
        sb.appendLine("    <type>$gpxType</type>")
        sb.appendLine("    <trkseg>")
        for (pt in points) {
            val latStr = String.format(Locale.US, "%.6f", pt.lat)
            val lngStr = String.format(Locale.US, "%.6f", pt.lng)
            val timeStr = ISO_INSTANT.format(Instant.ofEpochMilli(pt.timeMs))
            sb.appendLine("""      <trkpt lat="$latStr" lon="$lngStr">""")
            pt.eleM?.let {
                sb.appendLine("        <ele>${String.format(Locale.US, "%.1f", it)}</ele>")
            }
            sb.appendLine("        <time>$timeStr</time>")
            if (pt.hrBpm != null || pt.cadRpm != null) {
                sb.appendLine("        <extensions>")
                sb.appendLine("          <gpxtpx:TrackPointExtension>")
                pt.hrBpm?.let { sb.appendLine("            <gpxtpx:hr>$it</gpxtpx:hr>") }
                pt.cadRpm?.let { sb.appendLine("            <gpxtpx:cad>$it</gpxtpx:cad>") }
                sb.appendLine("          </gpxtpx:TrackPointExtension>")
                sb.appendLine("        </extensions>")
            }
            sb.appendLine("      </trkpt>")
        }
        sb.appendLine("    </trkseg>")
        sb.appendLine("  </trk>")
        sb.appendLine("</gpx>")
        return sb.toString()
    }

    fun suggestedFilename(activity: ActivityEntity): String {
        val dateStr = Instant.ofEpochMilli(activity.startDate).atZone(ZoneOffset.UTC).format(FILE_DATE)
        val slug = activity.name
            .lowercase(Locale.US)
            .replace(Regex("[^a-z0-9]+"), "-")
            .trim('-')
            .take(40)
            .ifBlank {
                activity.type.lowercase(Locale.US)
                    .replace(Regex("[^a-z0-9]+"), "-")
                    .trim('-')
                    .ifBlank { "activity" }
            }
        return "runflow-$dateStr-$slug.gpx"
    }

    fun writeToExportFile(
        context: Context,
        activity: ActivityEntity,
        workspaceStorageKey: String? = null,
    ): File? {
        val gpx = buildGpx(activity) ?: return null
        val dir = exportDirectory(context, workspaceStorageKey)
        val file = File.createTempFile(suggestedFilename(activity).removeSuffix(".gpx") + "-", ".gpx", dir)
        file.writeText(gpx, Charsets.UTF_8)
        return file
    }

    fun createShareIntent(
        context: Context,
        activity: ActivityEntity,
        workspaceStorageKey: String? = null,
    ): Intent? {
        val file = writeToExportFile(context, activity, workspaceStorageKey) ?: return null
        val uri = FileProvider.getUriForFile(
            context,
            "${context.packageName}.fileprovider",
            file,
        )
        val send = Intent(Intent.ACTION_SEND).apply {
            type = "application/gpx+xml"
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_SUBJECT, activity.name)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        return Intent.createChooser(send, "Export GPX activity")
    }

    internal fun mapGpxType(type: String): String = when (type.uppercase(Locale.US)) {
        "RUN" -> "running"
        "RIDE", "VIRTUAL_RIDE" -> "cycling"
        "WALK" -> "walking"
        "HIKE" -> "hiking"
        "SWIM" -> "swimming"
        else -> "other"
    }

    internal fun xmlEscape(value: String): String = buildString(value.length) {
        for (ch in value) {
            when (ch) {
                '&' -> append("&amp;")
                '<' -> append("&lt;")
                '>' -> append("&gt;")
                '"' -> append("&quot;")
                '\'' -> append("&apos;")
                else -> if (ch == '\t' || ch == '\n' || ch == '\r' || ch.code in 0x20..0xFFFD) append(ch)
            }
        }
    }

    private fun extractTrackPoints(activity: ActivityEntity): List<TrackPoint> {
        val startMs = activity.startDate
        if (startMs <= 0L) return emptyList()

        val streamObj = activity.streamsJson?.takeIf { it.isNotBlank() }?.let {
            runCatching { Api.json.parseToJsonElement(it) as? JsonObject }.getOrNull()
        }
        val rawTimes = streamObj?.get("time") as? JsonArray
        val rawAlt = streamObj?.get("altitude") as? JsonArray
        val rawHr = streamObj?.get("heartrate") as? JsonArray
        val rawCad = streamObj?.get("cadence") as? JsonArray
        val rawLatLng = streamObj?.get("latlng") as? JsonArray

        data class RawPt(val lat: Double, val lng: Double, val tSec: Double?, val ele: Double?, val hr: Int?, val cad: Int?)

        val streamPoints = rawLatLng?.let { arr ->
            val alignTimes = rawTimes != null && rawTimes.size == arr.size
            val alignAlt = rawAlt != null && rawAlt.size == arr.size
            val alignHr = rawHr != null && rawHr.size == arr.size
            val alignCad = rawCad != null && rawCad.size == arr.size
            buildList(arr.size) {
                for (i in arr.indices) {
                    val (lat, lng) = parseCoordPair(arr[i]) ?: continue
                    val tSec = if (alignTimes) (rawTimes!![i] as? JsonPrimitive)?.doubleOrNull?.takeIf { it.isFinite() && it >= 0.0 } else null
                    val ele = if (alignAlt) (rawAlt!![i] as? JsonPrimitive)?.doubleOrNull?.takeIf { it.isFinite() && it in -500.0..10_000.0 } else null
                    val hr = if (alignHr) (rawHr!![i] as? JsonPrimitive)?.doubleOrNull?.takeIf { it.isFinite() && it in 20.0..255.0 }?.toInt() else null
                    val cad = if (alignCad) (rawCad!![i] as? JsonPrimitive)?.doubleOrNull?.takeIf { it.isFinite() && it in 1.0..250.0 }?.toInt() else null
                    add(RawPt(lat, lng, tSec, ele, hr, cad))
                }
            }
        }.orEmpty()

        val rawPoints: List<RawPt> = if (streamPoints.size >= 2) {
            streamPoints
        } else {
            val routeCoords = activity.routeJson?.takeIf { it.isNotBlank() }?.let(::parseRouteCoords).orEmpty()
            if (routeCoords.size < 2) return emptyList()
            val times = rawTimes?.mapNotNull { (it as? JsonPrimitive)?.doubleOrNull?.takeIf { d -> d.isFinite() && d >= 0.0 } }
            val alts = rawAlt?.mapNotNull { (it as? JsonPrimitive)?.doubleOrNull?.takeIf { d -> d.isFinite() && d in -500.0..10_000.0 } }
            val useTimes = times != null && times.size == routeCoords.size
            val useAlts = alts != null && alts.size == routeCoords.size
            routeCoords.mapIndexed { idx, (lat, lng) ->
                RawPt(
                    lat = lat,
                    lng = lng,
                    tSec = if (useTimes) times!![idx] else null,
                    ele = if (useAlts) alts!![idx] else null,
                    hr = null,
                    cad = null,
                )
            }
        }

        if (rawPoints.size < 2) return emptyList()

        val durationMs = activity.movingTimeSec.coerceAtLeast(1) * 1000L
        val useAlignedTimes = rawPoints.all { it.tSec != null }
        val result = ArrayList<TrackPoint>(rawPoints.size)
        var prevMs = startMs - 1L
        for (i in rawPoints.indices) {
            val rp = rawPoints[i]
            val candidateMs = if (useAlignedTimes) {
                startMs + (rp.tSec!! * 1000.0).toLong()
            } else {
                startMs + ((durationMs.toDouble() * i) / (rawPoints.size - 1).coerceAtLeast(1)).toLong()
            }
            val monotonicMs = if (i == 0) candidateMs.coerceAtLeast(startMs) else candidateMs.coerceAtLeast(prevMs + 1L)
            prevMs = monotonicMs
            result += TrackPoint(
                lat = rp.lat,
                lng = rp.lng,
                timeMs = monotonicMs,
                eleM = rp.ele,
                hrBpm = rp.hr,
                cadRpm = rp.cad,
            )
        }
        return result
    }

    private fun parseCoordPair(el: JsonElement): Pair<Double, Double>? {
        val pair = el as? JsonArray ?: return null
        if (pair.size < 2) return null
        val lat = (pair[0] as? JsonPrimitive)?.doubleOrNull ?: return null
        val lng = (pair[1] as? JsonPrimitive)?.doubleOrNull ?: return null
        if (!lat.isFinite() || !lng.isFinite()) return null
        if (lat !in -90.0..90.0 || lng !in -180.0..180.0) return null
        return lat to (if (lng >= 179.9999995) -180.0 else lng)
    }

    private fun parseRouteCoords(routeJson: String): List<Pair<Double, Double>> {
        val arr = runCatching { Api.json.parseToJsonElement(routeJson) as? JsonArray }.getOrNull()
            ?: return emptyList()
        return arr.mapNotNull(::parseCoordPair)
    }
}
