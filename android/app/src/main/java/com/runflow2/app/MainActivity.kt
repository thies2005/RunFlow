package com.runflow2.app

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Surface
import com.runflow2.app.ui.theme.RunFlowTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.lifecycleScope
import com.runflow2.app.data.net.StravaAuth
import com.runflow2.app.ui.RunFlowRoot
import com.runflow2.app.widget.RunFlowWidgets
import com.runflow2.app.widget.WidgetNavRequest
import com.runflow2.app.widget.WidgetPrefs
import com.runflow2.app.widget.WidgetTheme
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private var pendingWidget: WidgetNavRequest? = null
    private val runFlowApp get() = application as RunFlowApp

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (savedInstanceState == null) {
            handleDeepLink(intent)
        } else {
            val pending = savedInstanceState.getBundle("pendingWidget")
            if (pending != null) handleDeepLink(Intent().putExtras(pending))
            else if (RunFlowWidgets.parseNavRequest(intent) == null) handleDeepLink(intent)
        }
        setContent {
            val active by runFlowApp.activeWorkspace.collectAsState()
            val unavailable by runFlowApp.workspaceUnavailable.collectAsState()
            val container = active
            if (container != null) {
                // Keyed by the workspace, not by this container instance: the
                // activation id is random per process, so keying on it gave a
                // fresh composition after every recreation and nothing saved
                // through rememberSaveable was restored. Switching workspaces
                // still discards the previous one's UI state.
                key(container.workspace.storageKey) { RunFlowRoot(container = container) }
            } else {
                RunFlowTheme {
                    Surface(Modifier.fillMaxSize()) {
                        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            if (unavailable) {
                                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                    Button(onClick = runFlowApp::initializeWorkspace) { Text("Retry opening workspace") }
                                    TextButton(onClick = runFlowApp::openOfflineAfterWorkspaceFailure) { Text("Open offline workspace") }
                                }
                            } else {
                                CircularProgressIndicator()
                            }
                        }
                    }
                }
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        pendingWidget?.let { request ->
            outState.putBundle("pendingWidget", Bundle().apply {
                putString(RunFlowWidgets.EXTRA_NAV_DESTINATION, request.destination)
                putString(RunFlowWidgets.EXTRA_NAV_ANALYTICS_SECTION, request.analyticsSection)
                putString(RunFlowWidgets.EXTRA_NAV_WORKOUT_ID, request.workoutId)
            })
        }
    }

    override fun onStart() {
        super.onStart()
        val isDark = WidgetTheme.isSystemDark(this)
        if (WidgetPrefs.lastRenderedDarkMode(this) != isDark) {
            RunFlowWidgets.refreshAll(this)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleDeepLink(intent)
    }

    private fun handleDeepLink(intent: Intent?) {
        val widgetNav = RunFlowWidgets.parseNavRequest(intent)
        if (widgetNav != null) {
            pendingWidget = widgetNav
            lifecycleScope.launch {
                val container = runFlowApp.activeWorkspace.filterNotNull().first()
                if (pendingWidget !== widgetNav) return@launch
                container.pendingWidgetNav.value = widgetNav
                pendingWidget = null
            }
            return
        }
        val data = intent?.dataString ?: return
        val result = StravaAuth.parseCallback(data)
        if (result == StravaAuth.Callback.NotForUs) return
        lifecycleScope.launch {
            val container = runFlowApp.activeWorkspace.filterNotNull().first()
            container.authStore.offerOAuthResult(result)
        }
    }
}
