package com.runflow2.app.ui

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.runflow2.app.ui.theme.RunFlowTheme

/**
 * Dedicated Health Connect privacy & permissions rationale screen launched by Health Connect
 * via `androidx.health.ACTION_SHOW_PERMISSIONS_RATIONALE` (API <= 33) and
 * `android.intent.action.VIEW_PERMISSION_USAGE` (API 34+).
 */
class HealthConnectRationaleActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            RunFlowTheme {
                HealthConnectRationaleScreen(onClose = { finish() })
            }
        }
    }

    companion object {
        const val PRIVACY_POLICY_URL = "https://thies2005.github.io/RunFlow/privacy-policy.html"
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HealthConnectRationaleScreen(onClose: () -> Unit) {
    val context = LocalContext.current
    var linkError by remember { mutableStateOf<String?>(null) }
    Scaffold(
        topBar = {
            TopAppBar(title = { Text("Health Connect Privacy") })
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text(
                "How RunFlow uses Health Connect data",
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                "RunFlow is offline-first and stores your training and wellness data locally on your device by default. Health Connect access is optional and never used for ads, analytics, or data resale.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            RationaleCard(
                title = "Reading workouts & recovery metrics",
                body = "Exercise sessions, distance, steps, heart rate, calories, elevation, resting heart rate, HRV (RMSSD), and sleep sessions are read locally to compute your VDOT, training load (CTL/ATL/TSB), and daily readiness score.",
            )

            RationaleCard(
                title = "Background & historical access",
                body = "Optional background read keeps your local training log and readiness updated automatically between sessions. Optional historical read imports past activities and recovery baselines when you first enable Health Connect.",
            )

            RationaleCard(
                title = "Exporting recorded workouts",
                body = "When you enable workout export or tap Export to Health Connect, RunFlow writes your phone-recorded workouts (with GPS route, distance, elevation, and calories) to Health Connect so Strava and other connected apps can sync them.",
            )

            RationaleCard(
                title = "No automatic cloud uploads",
                body = "Health Connect data is excluded from third-party local AI Coach prompts and never leaves your phone unless you explicitly configure and opt in to health uploads on your own self-hosted RunFlow server. You can revoke permissions at any time in Health Connect or RunFlow Settings.",
            )

            Spacer(Modifier.height(4.dp))

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedButton(
                    onClick = {
                        linkError = null
                        runCatching {
                            context.startActivity(
                                Intent(Intent.ACTION_VIEW, Uri.parse(HealthConnectRationaleActivity.PRIVACY_POLICY_URL)),
                            )
                        }.onFailure {
                            linkError = "No browser app could open the privacy policy. Visit:\n${HealthConnectRationaleActivity.PRIVACY_POLICY_URL}"
                        }
                    },
                    modifier = Modifier.weight(1f),
                ) {
                    Text("Full Privacy Policy")
                }
                Button(
                    onClick = onClose,
                    modifier = Modifier.weight(1f),
                ) {
                    Text("Close")
                }
            }

            linkError?.let { err ->
                SelectionContainer {
                    Text(
                        err,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                    )
                }
            }

            Spacer(Modifier.height(16.dp))
        }
    }
}

@Composable
private fun RationaleCard(title: String, body: String) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            Text(body, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
