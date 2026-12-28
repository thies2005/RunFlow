package com.runflow2.app

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.room.Room
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.runflow2.app.data.db.AppDatabase
import com.runflow2.app.data.db.ProfileEntity
import com.runflow2.app.data.repo.RunFlowRepository
import com.runflow2.app.ui.screens.TrainingVdotSettings
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class TrainingVdotSettingsTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun invalidInputThenSaveManualZones() {
        val app = compose.activity.application as RunFlowApp
        val workspace = runBlocking { withTimeout(30_000) { app.activeWorkspace.filterNotNull().first() } }
        // Keep writes in an isolated Room database with uploads disabled.
        val db = Room.inMemoryDatabaseBuilder(app, AppDatabase::class.java).build()
        try {
            val repo = RunFlowRepository(db, db.activityDao(), db.goalDao(), db.workoutDao(), db.profileDao(),
                db.syncQueueDao(), db.planSnapshotDao(), db.dailyEntryDao(), workspace.authStore, workspace.network)
            val profile = ProfileEntity(vdotCorrection = 1.15)
            val analytics = runBlocking {
                repo.saveProfile(profile)
                repo.analytics()
            }
            compose.setContent {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    TrainingVdotSettings(repo, profile, analytics, useImperial = false)
                }
            }
            compose.onNodeWithText("Manual").performClick()
            val field = compose.onNode(hasSetTextAction())
            field.performTextReplacement("90")
            compose.onNodeWithText("Save VDOT").assertIsNotEnabled()
            field.performTextReplacement("52.5")
            compose.onNodeWithText("Threshold (T)").assertExists()
            compose.onNodeWithText("Save VDOT").assertIsEnabled().performScrollTo().performClick()
            runBlocking {
                withTimeout(10_000) { repo.profile.filterNotNull().first { !it.autoEstimateVdot } }
                assertEquals(52.5, repo.analytics().effectiveVdot, 0.0)
            }
        } finally {
            db.close()
        }
    }
}
