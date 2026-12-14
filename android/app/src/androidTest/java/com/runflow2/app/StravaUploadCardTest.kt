package com.runflow2.app

import androidx.activity.ComponentActivity
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.runflow2.app.data.db.ActivityEntity
import com.runflow2.app.data.net.StravaUploadResponse
import com.runflow2.app.ui.screens.StravaUploadCard
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import retrofit2.Response

@RunWith(AndroidJUnit4::class)
class StravaUploadCardTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun reconnectThenUpload() {
        val activity = mutableStateOf(ActivityEntity(
            id = "phone", serverId = "server", recordedLocally = true, name = "Test",
            type = "RUN", startDate = 1000L, distanceMeters = 100.0, movingTimeSec = 30,
            averageHr = null, maxHr = null, averageCadence = null, totalElevation = 0.0,
            calories = null, trimp = 0.0, trainingType = null, estimatedVdot = null,
            routeJson = null, lapsJson = null,
        ))
        var connected = false
        compose.setContent {
            StravaUploadCard(activity.value, serverReady = true, upload = {
                if (!connected) Response.error(403, """{"code":"STRAVA_WRITE_SCOPE_REQUIRED"}""".toResponseBody())
                else Response.success(StravaUploadResponse(stravaId = "123"))
            }, onStravaUploaded = { activity.value = activity.value.copy(stravaId = it) })
        }
        compose.onNodeWithText("Upload to Strava").performClick()
        compose.onNodeWithText("Reconnect Strava", substring = true).assertIsDisplayed()
        compose.runOnIdle { connected = true }
        compose.onNodeWithText("Upload to Strava").performClick()
        compose.onNodeWithText("Synced to Strava (ID 123).").assertIsDisplayed()
    }
}
