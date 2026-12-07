package com.runflow2.app.ui.screens

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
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
import com.runflow2.app.AppContainer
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

    OutlinedTextField(
        value = url,
        onValueChange = { url = it; error = null },
        label = { Text("Self-hosted server URL") },
        placeholder = { Text("https://your-server.example") },
        supportingText = {
            Text(error ?: if (currentConnection) "Server connection enabled." else
                "Enter your RunFlow server URL to sign in with email or Strava.")
        },
        isError = error != null,
        singleLine = true,
        enabled = !saving,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
        modifier = Modifier.fillMaxWidth(),
    )
    if (!currentConnection) {
        Button(
            onClick = {
                saving = true
                error = null
                scope.launch {
                    try {
                        container.configureConnection(url)
                        url = container.settings.settingsOnce().serverUrl
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        error = e.message ?: "Could not enable the server connection."
                    } finally {
                        saving = false
                    }
                }
            },
            enabled = !saving,
        ) { Text(if (saving) "Enabling connection…" else "Enable connection") }
    }
}
