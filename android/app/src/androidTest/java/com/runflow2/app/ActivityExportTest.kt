package com.runflow2.app

import android.content.Intent
import android.net.Uri
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.runflow2.app.core.export.ActivityGpxExporter
import com.runflow2.app.data.db.ActivityEntity
import com.runflow2.app.data.health.HealthConnectExportMapper
import com.runflow2.app.data.net.ActivityDto
import com.runflow2.app.data.sync.mergeInto
import com.runflow2.app.data.sync.toJsonOrNull
import com.runflow2.app.recording.GeoPt
import com.runflow2.app.recording.StreamCapture
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ActivityExportTest {
    @Test
    fun upgradeFromRoom22() = kotlinx.coroutines.runBlocking {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val schema = instrumentation.context.assets.open("com.runflow2.app.data.db.AppDatabase/22.json")
        com.runflow2.app.data.sync.verifyActivityMigration(
            instrumentation.targetContext,
            schema.bufferedReader().use { it.readText() },
        )
    }

    @Suppress("DEPRECATION")
    @Test
    fun offlineGpsShareAndPostSyncExport() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val start = 1_765_000_000_000L
        val points = listOf(
            GeoPt(46.7712, 23.6236, 340.0, start, 3.0),
            GeoPt(46.7720, 23.6245, 345.0, start + 40_000, 3.0),
        )
        val local = ActivityEntity(
            id = "test-run", name = "GPS & export", type = "RUN", startDate = start,
            distanceMeters = 120.0, movingTimeSec = 40, averageHr = null, maxHr = null,
            averageCadence = null, totalElevation = 5.0, calories = null, trimp = 0.0,
            trainingType = null, estimatedVdot = null, routeJson = null, lapsJson = null,
            streamsJson = StreamCapture.build(points)?.toJsonOrNull(), recordedLocally = true,
        )
        val chooser = checkNotNull(ActivityGpxExporter.createShareIntent(context, local, "test"))
        val send = checkNotNull(chooser.getParcelableExtra<Intent>(Intent.EXTRA_INTENT))
        val uri = checkNotNull(send.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))
        assertEquals("${context.packageName}.fileprovider", uri.authority)
        assertTrue(send.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0)
        assertTrue(uri.lastPathSegment!!.endsWith(".gpx"))
        checkNotNull(context.contentResolver.openInputStream(uri)).use {
            val root = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(it).documentElement
            assertEquals("1.1", root.getAttribute("version"))
            assertEquals(2, root.getElementsByTagName("trkpt").length)
        }
        val server = ActivityDto(id = "remote", type = "RUN", distance = 120.0, movingTime = 40, stravaId = "-1")
        val synced = server.mergeInto(local, start + 60_000)
        assertNull(synced.stravaId)
        assertTrue(HealthConnectExportMapper.isManuallyExportable(synced))
        assertTrue(HealthConnectExportMapper.buildRecords(synced, true, true, true, false).includedRoute)
        assertEquals("123", server.copy(stravaId = "123").mergeInto(synced, start + 90_000).stravaId)
    }
}
