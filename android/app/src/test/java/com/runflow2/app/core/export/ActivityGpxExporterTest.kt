package com.runflow2.app.core.export

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import com.runflow2.app.data.db.ActivityEntity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@RunWith(RobolectricTestRunner::class)
@Config(application = android.app.Application::class, sdk = [35])
class ActivityGpxExporterTest {
    @Test
    fun `share grants access to a readable GPX via the manifest provider`() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val chooser = checkNotNull(ActivityGpxExporter.createShareIntent(context, sampleActivity(), "test"))
        val send = checkNotNull(chooser.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java))
        val uri = checkNotNull(send.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java))
        assertEquals(Intent.ACTION_SEND, send.action)
        assertEquals("application/gpx+xml", send.type)
        assertTrue(send.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0)
        assertEquals("content", uri.scheme)
        assertEquals("${context.packageName}.fileprovider", uri.authority)
        assertTrue(uri.lastPathSegment!!.endsWith(".gpx"))
        checkNotNull(context.contentResolver.openInputStream(uri)).use { stream ->
            val factory = javax.xml.parsers.DocumentBuilderFactory.newInstance()
            factory.isNamespaceAware = true
            val root = factory.newDocumentBuilder().parse(stream).documentElement
            assertEquals("http://www.topografix.com/GPX/1/1", root.namespaceURI)
            assertEquals("1.1", root.getAttribute("version"))
            assertEquals(2, root.getElementsByTagNameNS(root.namespaceURI, "trkpt").length)
        }
    }


    private fun sampleActivity(
        name: String = "Morning <Tempo> & Run",
        type: String = "RUN",
        routeJson: String? = "[[46.7712,23.6236],[46.7720,23.6245]]",
        streamsJson: String? = """{"time":[0,60],"latlng":[[46.7712,23.6236],[46.7720,23.6245]],"altitude":[340.5,345.0],"heartrate":[142,158],"cadence":[88,90]}""",
        notes: String? = "Felt strong & smooth",
    ) = ActivityEntity(
        id = "act-gpx-1",
        name = name,
        type = type,
        startDate = 1_765_000_000_000L,
        distanceMeters = 5000.0,
        movingTimeSec = 1500,
        averageHr = 150.0,
        maxHr = 170,
        averageCadence = 178.0,
        totalElevation = 45.0,
        calories = 340,
        trimp = 60.0,
        trainingType = "TEMPO",
        estimatedVdot = 48.0,
        routeJson = routeJson,
        lapsJson = null,
        streamsJson = streamsJson,
        notes = notes,
        isDemo = false,
        recordedLocally = true,
    )

    @Test
    fun `buildGpx produces valid GPX 1_1 with XML escaping and extensions`() {
        val gpx = ActivityGpxExporter.buildGpx(sampleActivity())
        assertNotNull(gpx)
        val xml = gpx!!
        assertTrue(xml.contains("""<gpx version="1.1""""))
        assertTrue(xml.contains("<name>Morning &lt;Tempo&gt; &amp; Run</name>"))
        assertFalse(xml.contains("Felt strong"))
        assertTrue(xml.contains("<type>running</type>"))
        assertTrue(xml.contains("""<trkpt lat="46.771200" lon="23.623600">"""))
        assertTrue(xml.contains("<ele>340.5</ele>"))
        assertTrue(xml.contains("<gpxtpx:hr>142</gpxtpx:hr>"))
        assertTrue(xml.contains("<gpxtpx:cad>88</gpxtpx:cad>"))
    }

    @Test
    fun `buildGpx falls back to routeJson when streams are absent`() {
        val gpx = ActivityGpxExporter.buildGpx(sampleActivity(streamsJson = null))
        assertNotNull(gpx)
        assertTrue(gpx!!.contains("""<trkpt lat="46.771200" lon="23.623600">"""))
        assertTrue(gpx.contains("""<trkpt lat="46.772000" lon="23.624500">"""))
        assertFalse(gpx.contains("gpxtpx:hr"))
    }

    @Test
    fun `buildGpx returns null when fewer than two valid coordinates exist`() {
        assertNull(ActivityGpxExporter.buildGpx(sampleActivity(routeJson = null, streamsJson = null)))
        assertNull(ActivityGpxExporter.buildGpx(sampleActivity(routeJson = "[[46.7712,23.6236]]", streamsJson = null)))
        assertFalse(ActivityGpxExporter.hasExportableRoute(sampleActivity(routeJson = null, streamsJson = null)))
    }

    @Test
    fun `suggestedFilename sanitizes activity name and includes date`() {
        val filename = ActivityGpxExporter.suggestedFilename(sampleActivity(name = "Cluj 10K / PR!"))
        assertTrue(filename.startsWith("runflow-"))
        assertTrue(filename.endsWith("-cluj-10k-pr.gpx"))
        assertEquals("cycling", ActivityGpxExporter.mapGpxType("VIRTUAL_RIDE"))
    }
}
