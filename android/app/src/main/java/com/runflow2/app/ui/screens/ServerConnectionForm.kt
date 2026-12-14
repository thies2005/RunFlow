package com.runflow2.app.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.runflow2.app.AppContainer
import com.runflow2.app.data.net.Api
import com.runflow2.app.data.repo.AppSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@Composable
internal fun ServerConnectionForm(container: AppContainer, settings: AppSettings) {
    val scope = rememberCoroutineScope()
    var url by rememberSaveable(settings.serverUrl) { mutableStateOf(settings.serverUrl) }
    var error by remember { mutableStateOf<String?>(null) }
    var saving by remember { mutableStateOf(false) }
    val currentConnection = settings.connectionEnabled && settings.serverUrl.isNotBlank() &&
        url.trim() == settings.serverUrl

    fun enableServer(targetUrl: String) {
        saving = true
        error = null
        scope.launch {
            try {
                container.configureConnection(targetUrl)
                url = container.settings.settingsOnce().serverUrl
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e.message ?: "Could not enable the server connection."
            } finally {
                saving = false
            }
        }
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (!currentConnection && url.isBlank()) {
            Button(
                onClick = { enableServer(Api.DEFAULT_BASE_URL) },
                enabled = !saving,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(if (saving) "Connecting…" else "Connect to RunFlow (${Api.DEFAULT_BASE_URL.removePrefix("https://")})")
            }
        }
        OutlinedTextField(
            value = url,
            onValueChange = { url = it; error = null },
            label = { Text("RunFlow server URL") },
            placeholder = { Text(Api.DEFAULT_BASE_URL) },
            supportingText = {
                Text(error ?: if (currentConnection) "Server connection enabled." else
                    "Use the default RunFlow server above or enter a custom self-hosted URL.")
            },
            isError = error != null,
            singleLine = true,
            enabled = !saving,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
            modifier = Modifier.fillMaxWidth(),
        )
        if (!currentConnection && url.isNotBlank()) {
            OutlinedButton(
                onClick = { enableServer(url) },
                enabled = !saving,
            ) { Text(if (saving) "Enabling connection…" else "Enable connection") }
        }
    }
}
