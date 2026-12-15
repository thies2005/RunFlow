package com.runflow2.app.ui.screens

import android.widget.Toast

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.material3.Surface
import androidx.compose.ui.graphics.Color

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.PersistableBundle
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.Upload
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.runflow2.app.AppContainer
import com.runflow2.app.BuildConfig
import com.runflow2.app.core.export.LocalBackupManager
import androidx.compose.material3.Checkbox
import com.runflow2.app.data.net.DisconnectStravaRequest
import com.runflow2.app.data.net.StravaAuth
import com.runflow2.app.data.net.StravaLoginRequest
import com.runflow2.app.data.repo.AppSettings
import retrofit2.HttpException
import com.runflow2.app.data.repo.GpsSmoothingMode
import com.runflow2.app.data.repo.ThemeMode
import com.runflow2.app.data.repo.ThemePreset
import com.runflow2.app.data.sync.profileRecoveryDirectory
import com.runflow2.app.data.workspace.WorkspaceKey
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException
import com.runflow2.app.ui.components.PixelSwitch
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.launch
import kotlin.math.roundToInt
import androidx.compose.foundation.layout.imePadding

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(
    container: AppContainer,
    onBack: () -> Unit,
    onLogin: () -> Unit,
    showServerSetup: Boolean = false,
) {
    val scope = rememberCoroutineScope()
    val settings by container.settings.settings.collectAsStateWithLifecycle(initialValue = AppSettings())
    val auth by container.authStore.state.collectAsStateWithLifecycle()
    val syncStatus by container.syncManager.status.collectAsStateWithLifecycle()
    val pending by container.syncManager.pendingCount.collectAsStateWithLifecycle(initialValue = 0)
    var showResetDialog by remember { mutableStateOf(false) }
    var showCustomization by remember { mutableStateOf(false) }
    var showLogoutDialog by remember { mutableStateOf(false) }
    var disconnectError by remember { mutableStateOf<String?>(null) }
    var stravaConnected by remember(auth.loggedIn, auth.userId) { mutableStateOf<Boolean?>(null) }
    var stravaHasWriteScope by remember(auth.loggedIn, auth.userId) { mutableStateOf(false) }
    var stravaStateVersion by remember(auth.loggedIn, auth.userId) { mutableStateOf(0) }
    var stravaBusy by remember { mutableStateOf(false) }
    var stravaStatusMessage by remember { mutableStateOf<String?>(null) }
    var stravaErrorMessage by remember { mutableStateOf<String?>(null) }
    var showDisconnectStravaDialog by remember { mutableStateOf(false) }
    var deleteStravaActivitiesOnDisconnect by remember { mutableStateOf(true) }
    var showDeleteAccountDialog by remember { mutableStateOf(false) }
    var deleteAccountConfirmText by remember { mutableStateOf("") }
    var deletingAccount by remember { mutableStateOf(false) }
    var deleteAccountError by remember { mutableStateOf<String?>(null) }
    val settingsContext = LocalContext.current

    LaunchedEffect(auth.loggedIn, auth.userId, settings.connectionEnabled) {
        if (auth.loggedIn && settings.connectionEnabled) {
            val startVersion = stravaStateVersion
            runCatching { container.network.api().profile().user }.onSuccess { profile ->
                if (stravaStateVersion == startVersion) {
                    stravaConnected = profile.stravaConnected
                    stravaHasWriteScope = profile.stravaHasWriteScope == true
                }
            }
        } else {
            stravaStateVersion++
            stravaConnected = null
            stravaHasWriteScope = false
        }
    }

    LaunchedEffect(container.authStore) {
        container.authStore.pendingStravaLinkCode.collect { code ->
            if (code == null) return@collect
            container.authStore.consumeStravaLinkCode()
            val verifier = container.authStore.consumeStravaLinkCodeVerifier()
            stravaBusy = true
            stravaErrorMessage = null
            stravaStatusMessage = null
            try {
                val resp = container.network.api().linkStrava(
                    StravaLoginRequest(
                        code = code,
                        redirectUri = StravaAuth.callbackUriFor(container.network.baseUrl),
                        codeVerifier = verifier,
                    )
                )
                stravaStateVersion++
                stravaConnected = resp.stravaConnected
                stravaHasWriteScope = resp.stravaHasWriteScope
                stravaStatusMessage = if (resp.stravaHasWriteScope) {
                    "Strava connected with upload permission."
                } else {
                    "Strava connected (re-authorize to enable workout uploads)."
                }
                container.appScope.launch { container.syncManager.syncNow("strava_linked", forceStrava = true) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: HttpException) {
                stravaErrorMessage = when (e.code()) {
                    409 -> "This Strava account is already linked to another RunFlow account."
                    401, 400 -> "Strava authorization expired or was rejected. Try again."
                    else -> "Could not link Strava (HTTP ${e.code()})."
                }
            } catch (e: IOException) {
                stravaErrorMessage = "No connection. Try linking Strava again when online."
            } catch (e: Exception) {
                stravaErrorMessage = e.message ?: "Could not link Strava."
            } finally {
                stravaBusy = false
            }
        }
    }

    LaunchedEffect(container.authStore) {
        container.authStore.pendingStravaLinkError.collect { err ->
            if (err == null) return@collect
            container.authStore.clearStravaLinkError()
            stravaErrorMessage = when (StravaAuth.sanitizeOAuthErrorCode(err)) {
                "access_denied" -> "Strava connection was cancelled."
                "invalid_state" -> "The Strava link request expired — try again."
                "missing_code" -> "Strava did not return an authorization code."
                else -> "Could not connect Strava."
            }
        }
    }
    val guestWorkspace = container.workspace == WorkspaceKey.Guest
    val serverSection = remember { BringIntoViewRequester() }
    var serverSectionPositioned by remember { mutableStateOf(false) }
    LaunchedEffect(showServerSetup, serverSectionPositioned) {
        if (showServerSetup && serverSectionPositioned) serverSection.bringIntoView()
    }

    fun disconnect() {
        scope.launch {
            try {
                container.disconnect()
            } catch (e: IOException) {
                disconnectError = e.message
            }
        }
    }
    if (showCustomization) CustomizationEditor(container) { showCustomization = false }
    val context = LocalContext.current
    var backupStatusMessage by remember { mutableStateOf<String?>(null) }
    var diagnosticsFallback by remember { mutableStateOf<String?>(null) }
    var diagnosticsMessage by remember { mutableStateOf<String?>(null) }
    val diagnosticsLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument("text/plain"),
    ) { uri ->
        if (uri != null) {
            val report = diagnosticsFallback
            runCatching {
                requireNotNull(report)
                requireNotNull(context.contentResolver.openOutputStream(uri)).bufferedWriter().use { it.write(report) }
            }.onSuccess { diagnosticsMessage = "Diagnostics saved." }
                .onFailure { diagnosticsMessage = "Could not save diagnostics. Try again." }
        }
    }
    var restoringProfile by remember { mutableStateOf(false) }
    var profileRecoveryMessage by remember { mutableStateOf<String?>(null) }
    fun latestProfileBackup(): java.io.File? = profileRecoveryDirectory(context, container.workspace.storageKey)
        .listFiles()?.filter { it.isFile && it.extension == "json" }?.maxByOrNull { it.lastModified() }
    var profileBackup by remember { mutableStateOf(latestProfileBackup()) }
    val profileBackupLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument("application/json"),
    ) { uri ->
        if (uri != null) scope.launch {
            try {
                kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                    requireNotNull(profileBackup).inputStream().use { input ->
                        requireNotNull(context.contentResolver.openOutputStream(uri)).use { input.copyTo(it) }
                    }
                }
                profileRecoveryMessage = "Previous local profile backup saved."
            } catch (e: kotlinx.coroutines.CancellationException) { throw e
            } catch (_: Exception) { profileRecoveryMessage = "Could not export the profile backup. Try again." }
        }
    }
    if (restoringProfile) AlertDialog(
        onDismissRequest = {}, title = { Text("Restoring web profile") },
        text = { Text("Downloading your account profile and syncing plans…") }, confirmButton = {},
    )
    var importSummaryDialog by remember { mutableStateOf<LocalBackupManager.Summary?>(null) }
    var importErrorDialog by remember { mutableStateOf<String?>(null) }

    val exportLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument("application/json"),
    ) { uri ->
        if (uri != null) {
            scope.launch {
                runCatching {
                    context.contentResolver.openOutputStream(uri)?.use { outputStream ->
                        LocalBackupManager(container.database, container.settings).exportTo(outputStream)
                    }
                }.onSuccess {
                    backupStatusMessage = "Backup exported successfully."
                }.onFailure { err ->
                    backupStatusMessage = "Backup export failed: ${err.message}"
                }
            }
        }
    }

    val legacyExportLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument("application/zip"),
    ) { uri ->
        if (uri != null && guestWorkspace) scope.launch {
            try {
                withContext(Dispatchers.IO) {
                    requireNotNull(context.contentResolver.openOutputStream(uri)).use { output ->
                        container.legacyRecovery.export(output)
                    }
                }
                backupStatusMessage = "Raw legacy database archive saved. RunFlow cannot restore it; keep it only as a copy or for support."
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                backupStatusMessage = "Could not export the legacy database archive."
            }
        }
    }

    // The importable path. Preparation finishes, and its private copy is removed, before the
    // picker opens. Importing stays a separate, explicit Restore backup.
    var legacyBackup by remember {
        mutableStateOf<com.runflow2.app.data.workspace.LegacyWorkspaceRecovery.Backup?>(null)
    }
    var preparingLegacyBackup by remember { mutableStateOf(false) }
    var legacyMessage by remember { mutableStateOf<String?>(null) }
    var legacyFailed by remember { mutableStateOf(false) }
    val legacyBackupLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument("application/json"),
    ) { uri ->
        val prepared = legacyBackup
        legacyBackup = null
        when {
            uri == null -> Unit
            prepared == null || !guestWorkspace -> {
                legacyFailed = true
                legacyMessage = "The legacy backup is no longer available. Export it again from the offline workspace."
            }
            else -> scope.launch {
                try {
                    withContext(Dispatchers.IO) {
                        requireNotNull(context.contentResolver.openOutputStream(uri)).use { prepared.writeTo(it) }
                    }
                    val summary = prepared.summary
                    fun counted(count: Int, singular: String, plural: String) =
                        "$count ${if (count == 1) singular else plural}"
                    legacyFailed = false
                    legacyMessage = if (summary.totalCount == 0) {
                        "Legacy backup saved. The older data contained no records."
                    } else {
                        "Legacy backup saved with " + listOf(
                            counted(summary.activitiesCount, "activity", "activities"),
                            counted(summary.goalsCount, "plan", "plans"),
                            counted(summary.workoutsCount, "workout", "workouts"),
                            counted(summary.dailyEntriesCount, "readiness day", "readiness days"),
                        ).joinToString(", ") + ". Restore it with Restore backup."
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    legacyFailed = true
                    legacyMessage = "Could not save the legacy backup. Try again."
                }
            }
        }
    }

    val importLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocument(),
    ) { uri ->
        if (uri != null) {
            scope.launch {
                runCatching {
                    val manager = LocalBackupManager(container.database, container.settings)
                    val prepared = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                        requireNotNull(context.contentResolver.openInputStream(uri)) { "Could not open backup" }
                            .use { manager.prepareImportFrom(it) }
                    }
                    container.restoreLocalBackup { manager.applyPrepared(prepared) }
                }.onSuccess { summary ->
                    importSummaryDialog = summary
                    backupStatusMessage = "Restored ${summary?.totalCount ?: 0} records."
                }.onFailure { err ->
                    importErrorDialog = err.message ?: "Unknown import error"
                }
            }
        }
    }
    val scrollBehavior = TopAppBarDefaults.pinnedScrollBehavior()

    Scaffold(
        modifier = Modifier.nestedScroll(scrollBehavior.nestedScrollConnection),
        topBar = {
            TopAppBar(
                title = { Text("Settings", fontWeight = FontWeight.SemiBold) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.background,
                    scrolledContainerColor = MaterialTheme.colorScheme.surfaceContainer,
                ),
                scrollBehavior = scrollBehavior,
            )
        },
    ) { padding ->
        Column(
            Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp),
        ) {
            SettingSection("Account & sync") {
                if (!auth.loggedIn) {
                    Text(
                        "Sign in to sync activities with your RunFlow account — directly with email or via Strava. Everything keeps working offline — runs are stored locally first and uploaded when a connection is available.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    OutlinedButton(onClick = onLogin) { Text("Sign in") }
                } else {
                    Text(
                        auth.name ?: auth.email ?: "Signed in",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        listOfNotNull(
                            auth.email,
                            if (pending > 0) "$pending change${if (pending == 1) "" else "s"} queued" else null,
                        ).joinToString("  ·  "),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    val lastSync = if (settings.lastSyncAt > 0) {
                        com.runflow2.app.core.util.FormatRelative.timeAgo(settings.lastSyncAt)
                    } else null
                    Text(
                        "Last sync: ${lastSync ?: "never"}" +
                            (settings.lastSyncSummary.takeIf { it.isNotBlank() }?.let { " — $it" } ?: ""),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        OutlinedButton(
                            onClick = { scope.launch { container.syncManager.syncNow("manual", forceStrava = true) } },
                            enabled = !syncStatus.running,
                        ) {
                            Text(if (syncStatus.running) "Syncing…" else "Sync now")
                        }
                        TextButton(onClick = { showLogoutDialog = true }) {
                            Text("Sign out", color = MaterialTheme.colorScheme.error)
                        }
                    }
                }
            }

            SettingSection("Units") {
                SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                    SegmentedButton(
                        selected = !settings.useImperial,
                        onClick = { scope.launch { container.settings.setUseImperial(false) } },
                        shape = SegmentedButtonDefaults.itemShape(0, 2),
                    ) { Text("Metric (km)") }
                    SegmentedButton(
                        selected = settings.useImperial,
                        onClick = { scope.launch { container.settings.setUseImperial(true) } },
                        shape = SegmentedButtonDefaults.itemShape(1, 2),
                    ) { Text("Imperial (mi)") }
                }
            }

            SettingSection("Export") {
                val goal by container.repository.activeGoal.collectAsStateWithLifecycle(initialValue = null)
                var exporting by remember { mutableStateOf<String?>(null) }
                var exportNote by remember { mutableStateOf<String?>(null) }
                var exportError by remember { mutableStateOf<String?>(null) }
                val context = androidx.compose.ui.platform.LocalContext.current

                Text(
                    "Save or share the active training plan — one section per training week with every scheduled session. " +
                        "Plans are exported on this phone.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )

                /**
                 * Runs [format] ("pdf"|"csv"): signed in, the export comes from
                 * the server's layout engine; any failure (offline, local-only
                 * plan) falls back to the on-device renderer.
                 */
                suspend fun export(format: String) {
                    val g = goal ?: return
                    exporting = format
                    exportNote = null
                    exportError = null
                    try {
                        val workouts = container.repository.workoutsForGoal(g.id).firstOrNull().orEmpty()
                        var note: String? = null
                        val file = run {
                            if (format == "pdf") {
                                val unit = if (settings.useImperial) {
                                    com.runflow2.app.core.util.DistanceUnit.IMPERIAL
                                } else {
                                    com.runflow2.app.core.util.DistanceUnit.METRIC
                                }
                                com.runflow2.app.core.export.PlanPdfExporter(unit).exportToCache(context, g, workouts, container.workspace.storageKey)
                            } else {
                                com.runflow2.app.core.export.exportCsvToCache(context, g, workouts, container.workspace.storageKey)
                            }
                        }
                        note?.let { exportNote = it }
                        val mime = if (format == "pdf") "application/pdf" else "text/csv"
                        val uri = androidx.core.content.FileProvider.getUriForFile(
                            context,
                            "${context.packageName}.fileprovider",
                            file,
                        )
                        val send = android.content.Intent(android.content.Intent.ACTION_SEND).apply {
                            type = mime
                            putExtra(android.content.Intent.EXTRA_STREAM, uri)
                            putExtra(android.content.Intent.EXTRA_SUBJECT, g.name)
                            addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        context.startActivity(android.content.Intent.createChooser(send, "Share training plan"))
                    } catch (e: Exception) {
                        exportError = e.message ?: "export failed"
                    } finally {
                        exporting = null
                    }
                }

                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedButton(
                        onClick = { scope.launch { export("pdf") } },
                        enabled = goal != null && exporting == null,
                    ) { Text(if (exporting == "pdf") "Exporting…" else "Export as PDF") }
                    OutlinedButton(
                        onClick = { scope.launch { export("csv") } },
                        enabled = goal != null && exporting == null,
                    ) { Text(if (exporting == "csv") "Exporting…" else "Export as CSV") }
                }
                if (goal == null) {
                    Text(
                        "No active plan — create one first.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                exportNote?.let {
                    Text(
                        it,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.tertiary,
                    )
                }
                exportError?.let {
                    Text(
                        it,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                    )
                }
            }

            OutlinedButton(onClick = { showCustomization = true }, modifier = Modifier.fillMaxWidth()) { Text("Customization") }

            SettingSection("Theme") {
                SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                    val options = listOf(
                        "System" to ThemeMode.SYSTEM,
                        "Light" to ThemeMode.LIGHT,
                        "Dark" to ThemeMode.DARK,
                    )
                    options.forEachIndexed { i, (label, mode) ->
                        SegmentedButton(
                            selected = settings.themeMode == mode,
                            onClick = { scope.launch { container.settings.setThemeMode(mode) } },
                            shape = SegmentedButtonDefaults.itemShape(i, options.size),
                        ) { Text(label) }
                    }
                }
                ThemePresetPicker(
                    selected = settings.themePreset,
                    onSelect = { preset -> scope.launch { container.settings.setThemePreset(preset) } },
                )
                SwitchRow(
                    title = "AMOLED pure black",
                    subtitle = "Pitch-black background in dark mode while keeping tonal card tints",
                    checked = settings.amoledBlack,
                    onCheckedChange = { scope.launch { container.settings.setAmoledBlack(it) } },
                )
            }

            SettingSection("Workout recording") {
                SwitchRow(
                    title = "Voice coach",
                    subtitle = "Km splits, pace warnings, structured-step cues",
                    checked = settings.voiceCoach,
                    onCheckedChange = { scope.launch { container.settings.setVoiceCoach(it) } },
                )
                SwitchRow(
                    title = "Auto-pause",
                    subtitle = "Pause the timer automatically when you stop",
                    checked = settings.autoPause,
                    onCheckedChange = { scope.launch { container.settings.setAutoPause(it) } },
                )
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("GPS smoothing", style = MaterialTheme.typography.bodyLarge)
                    Text(
                        "Low (default) responds faster on intervals; High smooths noisy GPS routes",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf(
                            "Off" to GpsSmoothingMode.OFF,
                            "Low" to GpsSmoothingMode.LOW,
                            "High" to GpsSmoothingMode.HIGH,
                        ).forEach { (label, mode) ->
                            FilterChip(
                                selected = settings.gpsSmoothingMode == mode,
                                onClick = { scope.launch { container.settings.setGpsSmoothingMode(mode) } },
                                label = { Text(label) },
                            )
                        }
                    }
                }
            }

            // The cycling FTP card itself lives on the athlete screen; the
            // MyWhoosh matching toggle is a plain app setting, so it gets its
            // own cycling section here.
            SettingSection("Cycling") {
                SwitchRow(
                    title = "Match to MyWhoosh",
                    subtitle = "Match cycling workouts to closest MyWhoosh workout & enable custom .zwo export",
                    checked = settings.matchToMyWhoosh,
                    onCheckedChange = { scope.launch { container.settings.setMatchToMyWhoosh(it) } },
                )
            }

            SettingSection("Running & fitness") {
                SwitchRow(
                    title = "Include Cross-Training in Marathon Shape",
                    subtitle = "Rides, swims and workouts count toward the shape's cross-training component",
                    checked = settings.includeCrossTraining,
                    onChecked = { checked ->
                        scope.launch {
                            container.settings.setIncludeCrossTraining(checked)
                            // keep the server in sync so web stats use the same preference
                            container.repository.saveProfile(container.repository.profileOnce())
                        }
                    },
                )
                // Effective VO2max correction: 0.85x–1.15x in 0.01 steps (default 1.00x).
                val correction = ((settings.effectiveVo2maxCorrection * 100).roundToInt().toDouble() / 100.0)
                    .coerceIn(0.85, 1.15)
                Text(
                    "Effective VO2max Correction Factor: ${"%.2f".format(correction)}×",
                    style = MaterialTheme.typography.bodyLarge,
                )
                Slider(
                    value = correction.toFloat(),
                    onValueChange = { raw ->
                        scope.launch {
                            container.settings.setEffectiveVo2maxCorrection(
                                (raw * 100).roundToInt().toDouble() / 100.0,
                            )
                        }
                    },
                    onValueChangeFinished = {
                        // mirror the finished value into the profile outbox so the
                        // server (and with it the web dashboard) stays in sync
                        scope.launch {
                            val factor = container.settings.settingsOnce().effectiveVo2maxCorrection
                            container.repository.saveProfile(
                                container.repository.profileOnce().copy(effectiveVo2maxCorrection = factor)
                            )
                        }
                    },
                    valueRange = 0.85f..1.15f,
                    steps = 29,
                )
                Text(
                    "Scales the HR-based aerobic VO2max (and with it race predictions and marathon-shape penalties). 1.00× = uncorrected.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                // VDOT (training paces) correction: 0.85x–1.15x in 0.01 steps (default 1.00x).
                // Lives on the profile row (like the race-result calibration on the
                // plan screen) so it syncs through the profile outbox.
                val profile by container.repository.profile.collectAsStateWithLifecycle(initialValue = null)
                var vdotSlider by remember { mutableStateOf<Float?>(null) }
                val vdotCorrection = (vdotSlider ?: profile?.vdotCorrection?.toFloat() ?: 1.0f)
                    .coerceIn(0.85f, 1.15f)
                Text(
                    "VDOT (Training Paces) Correction Factor: ${"%.2f".format(vdotCorrection)}×",
                    style = MaterialTheme.typography.bodyLarge,
                )
                Slider(
                    value = vdotCorrection,
                    onValueChange = { raw -> vdotSlider = raw },
                    onValueChangeFinished = {
                        val finished = ((vdotCorrection * 100).roundToInt().toDouble() / 100.0)
                        scope.launch {
                            container.repository.saveProfile(
                                container.repository.profileOnce().copy(vdotCorrection = finished)
                            )
                            vdotSlider = null // fall back to the persisted profile value
                        }
                    },
                    valueRange = 0.85f..1.15f,
                    steps = 29,
                )
                Text(
                    "Scales the performance-based VDOT that drives training paces. 1.00× = uncorrected; race-result calibration on the plan screen sets this too.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            SettingSection("Training load & effort") {
                Text(
                    "Primary Effort Metric",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    "Select which metric drives your Performance Management Chart (PMC), fitness/fatigue calculations, and daily load tracking.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                SingleChoiceSegmentedButtonRow(
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    val currentMetric = settings.primaryLoadMetric
                    SegmentedButton(
                        selected = currentMetric == "TSS",
                        onClick = { scope.launch { container.repository.setPrimaryLoadMetric("TSS") } },
                        shape = SegmentedButtonDefaults.itemShape(index = 0, count = 3),
                        label = { Text("Unified TSS") },
                    )
                    SegmentedButton(
                        selected = currentMetric == "DUAL",
                        onClick = { scope.launch { container.repository.setPrimaryLoadMetric("DUAL") } },
                        shape = SegmentedButtonDefaults.itemShape(index = 1, count = 3),
                        label = { Text("Dual TSS + TRIMP") },
                    )
                    SegmentedButton(
                        selected = currentMetric == "TRIMP",
                        onClick = { scope.launch { container.repository.setPrimaryLoadMetric("TRIMP") } },
                        shape = SegmentedButtonDefaults.itemShape(index = 2, count = 3),
                        label = { Text("TRIMP") },
                    )
                }
                Text(
                    when (settings.primaryLoadMetric) {
                        "DUAL" -> "Dual mode: uses TSS when power or pace/HR is calibrated, TRIMP as fallback."
                        "TRIMP" -> "TRIMP: Banister heart rate reserve exponential impulse."
                        else -> "Unified TSS: rTSS for runs, bike TSS for rides, 36 TSS/hr for strength, and TRIMP fallback."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            SettingSection("Troubleshooting") {
                if (auth.loggedIn) {
                    Text("Use the profile saved on the website. This replaces this device's profile and pending profile changes; a backup is saved first.", style = MaterialTheme.typography.bodySmall)
                    OutlinedButton(enabled = !syncStatus.running && !restoringProfile, onClick = {
                        restoringProfile = true
                        scope.launch {
                            try {
                                profileBackup = container.syncManager.restoreWebProfile(context)
                                container.syncManager.syncNow("profile_recovery")
                                profileRecoveryMessage = "Web profile restored. Previous local profile backed up. ${container.syncManager.status.value.lastMessage.orEmpty()}"
                            } catch (e: kotlinx.coroutines.CancellationException) { throw e
                            } catch (e: Exception) {
                                profileBackup = latestProfileBackup()
                                profileRecoveryMessage = when {
                                    e is retrofit2.HttpException && e.code() == 429 -> "Server rate limited. Wait a minute, then try Use web profile again."
                                    e is java.io.IOException -> e.message ?: "Connection failed. Try again."
                                    else -> e.message ?: "Could not complete profile recovery. Try again."
                                }
                            } finally { restoringProfile = false }
                        }
                    }) { Text("Use web profile") }
                }
                profileRecoveryMessage?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                if (profileBackup != null) OutlinedButton(onClick = {
                    profileBackupLauncher.launch("runflow-previous-local-profile.json")
                }) { Text("Export previous profile backup") }
                var expanded by remember { mutableStateOf(false) }
                var copied by remember { mutableStateOf(false) }
                OutlinedButton(onClick = {
                    scope.launch {
                        val report = com.runflow2.app.core.util.formatDiagnostics(
                            com.runflow2.app.core.util.DiagnosticsInfo(
                                version = BuildConfig.VERSION_NAME,
                                serverOrigin = com.runflow2.app.data.net.Api.normalizeServerUrl(settings.serverUrl),
                                accountId = auth.userId, accountName = auth.name,
                                syncStatus = if (syncStatus.running) "Syncing" else syncStatus.lastMessage ?: settings.lastSyncSummary,
                                pending = container.database.syncQueueDao().pendingCount(),
                                failed = container.database.syncQueueDao().failedCount(),
                                failedItems = container.database.syncQueueDao().failedItems().map {
                                    "${it.entityType} (${it.localId.take(12)}, retries=${it.retryCount})"
                                },
                            ),
                            container.recentLogs(),
                        )
                        runCatching {
                            val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                            val clip = ClipData.newPlainText("RunFlow diagnostics", report).apply {
                                description.extras = PersistableBundle().apply {
                                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                        putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
                                    } else {
                                        putBoolean("android.content.extra.IS_SENSITIVE", true)
                                    }
                                }
                            }
                            clipboard.setPrimaryClip(clip)
                        }.onSuccess {
                            copied = true
                            diagnosticsFallback = null
                            diagnosticsMessage = null
                        }.onFailure {
                            copied = false
                            diagnosticsFallback = report
                            diagnosticsMessage = "Could not copy diagnostics. Save the full report instead."
                        }
                    }
                }) { Text(if (copied) "Copied" else "Copy diagnostics") }
                diagnosticsMessage?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                if (diagnosticsFallback != null) {
                    OutlinedButton(onClick = { diagnosticsLauncher.launch("runflow-diagnostics.txt") }) {
                        Text("Save diagnostics")
                    }
                }
                TextButton(onClick = { expanded = !expanded }) {
                    Text(if (expanded) "Hide diagnostic log" else "Show diagnostic log")
                }
                if (expanded) {
                var logRevision by remember { mutableStateOf(0) }
                val logs = remember(logRevision, syncStatus.lastMessage, settings.lastSyncAt) {
                    container.recentLogs().asReversed().take(50)
                }
                Text(
                    "Recent app, sign-in and sync events (same lines appear in logcat under RunFlow/*).",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer),
                ) {
                    Column(
                        Modifier
                            .heightIn(max = 260.dp)
                            .verticalScroll(rememberScrollState())
                            .padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        if (logs.isEmpty()) {
                            Text(
                                "No events recorded yet.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        logs.forEach { entry ->
                            Text(
                                buildString {
                                    append("[")
                                    append(com.runflow2.app.core.util.FormatRelative.timeAgo(entry.at))
                                    append("] ")
                                    append(entry.tag)
                                    append(" · ")
                                    append(entry.message)
                                    entry.error?.let { append(" (").append(it.take(80)).append(")") }
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = if (entry.isError) MaterialTheme.colorScheme.error
                                else MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
                TextButton(
                    onClick = {
                        com.runflow2.app.core.util.AppLog.clear()
                        logRevision++
                    },
                    enabled = logs.isNotEmpty(),
                ) { Text("Clear log") }
                }
            }

            SettingSection("Data sources") {
                val hc = container.healthConnect
                val availability = remember { hc.availability() }
                val hcUnavailable =
                    availability is com.runflow2.app.data.health.HealthConnectManager.Availability.Unavailable
                var importRunning by remember { mutableStateOf(false) }
                var grantedPermissions by remember { mutableStateOf(emptySet<String>()) }
                var optionalPermissions by remember { mutableStateOf(emptySet<String>()) }
                var pendingCategory by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf("") }
                var importError by remember { mutableStateOf<String?>(null) }
                val exercisePermission = androidx.health.connect.client.permission.HealthPermission.getReadPermission(
                    androidx.health.connect.client.records.ExerciseSessionRecord::class)
                val rhrPermission = androidx.health.connect.client.permission.HealthPermission.getReadPermission(
                    androidx.health.connect.client.records.RestingHeartRateRecord::class)
                val hrvPermission = androidx.health.connect.client.permission.HealthPermission.getReadPermission(
                    androidx.health.connect.client.records.HeartRateVariabilityRmssdRecord::class)
                val sleepPermission = androidx.health.connect.client.permission.HealthPermission.getReadPermission(
                    androidx.health.connect.client.records.SleepSessionRecord::class)
                val backgroundPermission = androidx.health.connect.client.permission.HealthPermission.PERMISSION_READ_HEALTH_DATA_IN_BACKGROUND
                val historyPermission = androidx.health.connect.client.permission.HealthPermission.PERMISSION_READ_HEALTH_DATA_HISTORY
                val writeExercisePermission = androidx.health.connect.client.permission.HealthPermission.getWritePermission(
                    androidx.health.connect.client.records.ExerciseSessionRecord::class)

                LaunchedEffect(availability) {
                    hc.clientOrNull()?.let { client ->
                        val granted = hc.grantedPermissionsOrNull(client)
                        if (granted != null) {
                            grantedPermissions = granted
                            if (granted.any { it in hc.permissions }) container.settings.observeHealthConnectGrant()
                        } else {
                            importError = "Could not check Health Connect permissions."
                        }
                        optionalPermissions = hc.optionalPermissionsOrEmpty(client)
                    }
                }

                val permissionLauncher = androidx.activity.compose.rememberLauncherForActivityResult(
                    androidx.health.connect.client.PermissionController.createRequestPermissionResultContract(),
                ) { granted ->
                    scope.launch {
                        val all = hc.clientOrNull()?.let { hc.grantedPermissionsOrNull(it) } ?: granted
                        grantedPermissions = all
                        if (all.any { it in hc.permissions }) container.settings.observeHealthConnectGrant()
                        when (pendingCategory) {
                            "runs" -> if (exercisePermission in all) container.settings.setHealthConnectImportEnabled(true)
                            "export" -> if (writeExercisePermission in all) container.settings.setHcExportWorkoutsEnabled(true)
                            "rhr" -> if (rhrPermission in all) container.settings.setHcRestingHrEnabled(true)
                            "hrv" -> if (hrvPermission in all) container.settings.setHcHrvEnabled(true)
                            "sleep" -> if (sleepPermission in all) container.settings.setHcSleepEnabled(true)
                        }
                        val required = when (pendingCategory) {
                            "runs" -> exercisePermission
                            "export" -> writeExercisePermission
                            "rhr" -> rhrPermission
                            "hrv" -> hrvPermission
                            "sleep" -> sleepPermission
                            "background" -> backgroundPermission
                            "history" -> historyPermission
                            else -> null
                        }
                        importError = if (required != null && required !in all) "Access was not granted for this category." else null
                        pendingCategory = ""
                    }
                }

                fun launchHcPermissions(category: String, perms: Set<String>) {
                    pendingCategory = category
                    importError = null
                    runCatching { permissionLauncher.launch(perms) }.onFailure {
                        pendingCategory = ""
                        importError = "Could not open Health Connect permissions."
                    }
                }

                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        "Web & Strava",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                    if (auth.loggedIn) {
                        Row(
                            Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                "Connected · ${auth.name ?: auth.email ?: "signed in"}",
                                style = MaterialTheme.typography.bodyLarge,
                                modifier = Modifier.weight(1f),
                            )
                            TextButton(
                                onClick = { scope.launch { container.syncManager.syncNow("manual", forceStrava = true) } },
                                enabled = !syncStatus.running,
                            ) { Text(if (syncStatus.running) "Syncing…" else "Sync now") }
                        }
                    } else {
                        Row(
                            Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                "Not connected",
                                style = MaterialTheme.typography.bodyLarge,
                                modifier = Modifier.weight(1f),
                            )
                            Button(onClick = onLogin) { Text("Sign in") }
                        }
                        if (!settings.offlineModeChosen) {
                            TextButton(
                                onClick = { scope.launch { container.settings.setOfflineModeChosen(true) } },
                            ) { Text("Stay offline") }
                        } else {
                            Text(
                                "Sign-in hints hidden",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            TextButton(
                                onClick = { scope.launch { container.settings.setOfflineModeChosen(false) } },
                            ) { Text("Show hints again") }
                        }
                    }
                }

                IntervalsIcuSection(
                    container = container,
                    modeKey = Triple(auth.loggedIn, settings.connectionEnabled, settings.serverUrl),
                )

                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        "Health Connect",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                    if (hcUnavailable) {
                        Text(
                            "Health Connect is not available on this device. It is built into Android 14+ and available as the \"Health Connect by Android\" app on older versions — the imports below stay off until it is installed.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    SwitchRow(
                        title = "Activities",
                        subtitle = "Import completed activities recorded by other apps",
                        checked = settings.healthConnectImportEnabled,
                        enabled = !hcUnavailable,
                        onChecked = { on ->
                            if (!on) scope.launch { container.settings.setHealthConnectImportEnabled(false) }
                            else launchHcPermissions("runs", hc.activityPermissions)
                        },
                    )
                    if (settings.healthConnectImportEnabled && exercisePermission !in grantedPermissions && !hcUnavailable) {
                        Text("Activity access is missing — turn the toggle off and on to grant it.",
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                    }
                    SwitchRow(
                        title = "Export recorded workouts",
                        subtitle = "Write phone-recorded workouts (GPS route, distance, elevation & calories) to Health Connect; downstream sync (e.g. Strava) depends on the receiving app",
                        checked = settings.hcExportWorkoutsEnabled,
                        enabled = !hcUnavailable,
                        onChecked = { on ->
                            if (!on) scope.launch { container.settings.setHcExportWorkoutsEnabled(false) }
                            else launchHcPermissions("export", hc.exportPermissions)
                        },
                    )
                    if (settings.hcExportWorkoutsEnabled && writeExercisePermission !in grantedPermissions && !hcUnavailable) {
                        Text("Workout write access is missing — turn the toggle off and on to grant it.",
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                    }
                    SwitchRow(
                        title = "Resting heart rate",
                        subtitle = "Daily resting HR from wearable data",
                        checked = settings.hcRestingHrEnabled,
                        enabled = !hcUnavailable,
                        onChecked = { on ->
                            if (!on) scope.launch { container.settings.setHcRestingHrEnabled(false) }
                            else launchHcPermissions("rhr", setOf(rhrPermission))
                        },
                    )
                    SwitchRow(
                        title = "Heart-rate variability",
                        subtitle = "RMSSD values from wearable data",
                        checked = settings.hcHrvEnabled,
                        enabled = !hcUnavailable,
                        onChecked = { on ->
                            if (!on) scope.launch { container.settings.setHcHrvEnabled(false) }
                            else launchHcPermissions("hrv", setOf(hrvPermission))
                        },
                    )
                    SwitchRow(
                        title = "Sleep",
                        subtitle = "Nightly sleep sessions and stages",
                        checked = settings.hcSleepEnabled,
                        enabled = !hcUnavailable,
                        onChecked = { on ->
                            if (!on) scope.launch { container.settings.setHcSleepEnabled(false) }
                            else launchHcPermissions("sleep", setOf(sleepPermission))
                        },
                    )
                    if (backgroundPermission in optionalPermissions) {
                        Text(if (backgroundPermission in grantedPermissions) "Background access granted" else "Background access is off; manual import is available.", style = MaterialTheme.typography.bodySmall)
                        if (backgroundPermission !in grantedPermissions) OutlinedButton(onClick = {
                            launchHcPermissions("background", setOf(backgroundPermission))
                        }) { Text("Allow background import") }
                    } else if (!hcUnavailable) {
                        Text("Background import is unavailable on this device; use Import now.", style = MaterialTheme.typography.bodySmall)
                    }
                    if (historyPermission in optionalPermissions) {
                        Text(if (historyPermission in grantedPermissions) "Full history access granted" else "Older history requires additional access.", style = MaterialTheme.typography.bodySmall)
                        if (historyPermission !in grantedPermissions) OutlinedButton(onClick = {
                            launchHcPermissions("history", setOf(historyPermission))
                        }) { Text("Allow older history") }
                    }
                    OutlinedButton(
                        onClick = {
                            scope.launch {
                                importRunning = true
                                importError = null
                                when (val result = container.runWorkspaceTask { hc.importIfEnabled() }) {
                                    is com.runflow2.app.data.health.HealthConnectManager.ImportResult.NoPermission ->
                                        importError = "Health Connect permission is missing — grant access and try again."
                                    is com.runflow2.app.data.health.HealthConnectManager.ImportResult.Failed ->
                                        importError = "Import failed: ${result.message}"
                                    else -> Unit
                                }
                                importRunning = false
                            }
                        },
                        enabled = !hcUnavailable && !importRunning,
                    ) { Text(if (importRunning) "Importing…" else "Import now") }
                    importError?.let {
                        Text(
                            it,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.error,
                        )
                    }
                    if (settings.healthConnectLastImportAt > 0) {
                        Text(
                            "Last import: ${settings.healthConnectLastImportSummary.ifBlank { "no new runs" }} · " +
                                com.runflow2.app.core.util.FormatRelative.timeAgo(settings.healthConnectLastImportAt),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    TextButton(
                        onClick = {
                            runCatching {
                                context.startActivity(
                                    android.content.Intent(
                                        context,
                                        com.runflow2.app.ui.HealthConnectRationaleActivity::class.java,
                                    ),
                                )
                            }
                        },
                    ) {
                        Text("Privacy Policy & Health Data Use")
                    }
                }

                if (auth.loggedIn) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(
                            "Sync",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.SemiBold,
                        )
                        SwitchRow(
                            title = "Upload new health metrics",
                            subtitle = "Upload readiness days after today to your server",
                            checked = settings.healthMetricsSyncEnabled,
                            onChecked = { scope.launch { container.settings.setHealthMetricsSyncEnabled(it) } },
                        )
                        SwitchRow(title = "Upload existing health history", subtitle = "Include earlier health days and historical baselines",
                            checked = settings.uploadExistingHealthEnabled,
                            onChecked = { if (settings.healthMetricsSyncEnabled) scope.launch { container.settings.setUploadExistingHealthEnabled(it) } })
                    }
                }
            }

            SettingSection("AI Coach (Local API key)") {
                val localAiState by container.localAiStore.stateFlow.collectAsStateWithLifecycle(
                    initialValue = com.runflow2.app.data.ai.LocalAiConfigState(),
                )
                var selectedProvider by remember(localAiState.provider) { mutableStateOf(localAiState.provider) }
                var modelInput by remember(localAiState.model) { mutableStateOf(localAiState.model) }
                var baseUrlInput by remember(localAiState.baseUrl) { mutableStateOf(localAiState.baseUrl) }
                var apiKeyInput by remember { mutableStateOf("") }
                var busy by remember { mutableStateOf(false) }
                var statusMsg by remember { mutableStateOf<String?>(null) }
                var errorMsg by remember { mutableStateOf<String?>(null) }

                Text(
                    if (localAiState.configured) {
                        "Configured: ${localAiState.provider.displayName} (${localAiState.model}). Used automatically when no RunFlow server is connected. Key is encrypted in Android Keystore and excluded from backups."
                    } else {
                        "Use AI Coach without a RunFlow server by adding your own OpenAI, Google Gemini, Anthropic Claude, or OpenAI-compatible API key. Keys are encrypted on-device in Android Keystore."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    com.runflow2.app.data.ai.LocalAiProvider.entries.forEach { p ->
                        val shortLabel = when (p) {
                            com.runflow2.app.data.ai.LocalAiProvider.OPENAI -> "OpenAI"
                            com.runflow2.app.data.ai.LocalAiProvider.GEMINI -> "Gemini"
                            com.runflow2.app.data.ai.LocalAiProvider.ANTHROPIC -> "Claude"
                            com.runflow2.app.data.ai.LocalAiProvider.OPENAI_COMPATIBLE -> "Custom"
                        }
                        androidx.compose.material3.FilterChip(
                            selected = selectedProvider == p,
                            onClick = {
                                selectedProvider = p
                                modelInput = p.defaultModel
                                baseUrlInput = p.defaultBaseUrl
                                errorMsg = null
                            },
                            label = { Text(shortLabel, maxLines = 1) },
                        )
                    }
                }

                if (selectedProvider == com.runflow2.app.data.ai.LocalAiProvider.OPENAI_COMPATIBLE) {
                    OutlinedTextField(
                        value = baseUrlInput,
                        onValueChange = { baseUrlInput = it; errorMsg = null },
                        label = { Text("HTTPS Base URL") },
                        placeholder = { Text("https://openrouter.ai/api/v1") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                OutlinedTextField(
                    value = modelInput,
                    onValueChange = { modelInput = it; errorMsg = null },
                    label = { Text("Model") },
                    placeholder = { Text(selectedProvider.defaultModel) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )

                OutlinedTextField(
                    value = apiKeyInput,
                    onValueChange = { apiKeyInput = it; errorMsg = null },
                    label = { Text(if (localAiState.configured) "Replace API key" else "API key") },
                    singleLine = true,
                    visualTransformation = androidx.compose.ui.text.input.PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(
                        keyboardType = KeyboardType.Password,
                        autoCorrectEnabled = false,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )

                statusMsg?.let {
                    Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                }
                (errorMsg ?: localAiState.lastError)?.let {
                    Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                }

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = {
                            if (busy) return@Button
                            val key = apiKeyInput.trim()
                            if (key.isEmpty()) {
                                errorMsg = "Enter an API key first."
                                return@Button
                            }
                            busy = true
                            statusMsg = null
                            errorMsg = null
                            scope.launch {
                                try {
                                    val validKey = com.runflow2.app.data.ai.LocalAiClient.validateApiKey(key)
                                    val normalizedBase = com.runflow2.app.data.ai.LocalAiClient.normalizeBaseUrl(
                                        if (selectedProvider == com.runflow2.app.data.ai.LocalAiProvider.OPENAI_COMPATIBLE) baseUrlInput
                                        else selectedProvider.defaultBaseUrl,
                                    )
                                    val creds = com.runflow2.app.data.ai.LocalAiCredentials(
                                        provider = selectedProvider,
                                        apiKey = validKey,
                                        model = modelInput.trim().ifBlank { selectedProvider.defaultModel },
                                        baseUrl = normalizedBase,
                                    )
                                    com.runflow2.app.data.ai.LocalAiClient.testConnection(creds)
                                        .onSuccess {
                                            container.localAiStore.saveConfig(
                                                provider = creds.provider,
                                                apiKey = creds.apiKey,
                                                model = creds.model,
                                                baseUrl = creds.baseUrl,
                                            )
                                            apiKeyInput = ""
                                            statusMsg = "Connected & saved (${creds.provider.displayName} · ${creds.model})."
                                        }
                                        .onFailure { e ->
                                            errorMsg = com.runflow2.app.data.ai.LocalAiClient.sanitizeErrorMessage(e)
                                        }
                                } catch (e: kotlinx.coroutines.CancellationException) {
                                    throw e
                                } catch (e: IllegalArgumentException) {
                                    errorMsg = com.runflow2.app.data.ai.LocalAiClient.sanitizeErrorMessage(e)
                                } catch (_: Throwable) {
                                    errorMsg = "Could not save API key securely on this device."
                                } finally {
                                    busy = false
                                }
                            }
                        },
                        enabled = !busy && apiKeyInput.isNotBlank(),
                    ) {
                        Text(if (busy) "Testing…" else "Test & Save")
                    }

                    OutlinedButton(
                        onClick = {
                            if (busy) return@OutlinedButton
                            val key = apiKeyInput.trim()
                            if (key.isEmpty()) {
                                errorMsg = "Enter an API key first."
                                return@OutlinedButton
                            }
                            busy = true
                            statusMsg = null
                            errorMsg = null
                            scope.launch {
                                try {
                                    val validKey = com.runflow2.app.data.ai.LocalAiClient.validateApiKey(key)
                                    val normalizedBase = com.runflow2.app.data.ai.LocalAiClient.normalizeBaseUrl(
                                        if (selectedProvider == com.runflow2.app.data.ai.LocalAiProvider.OPENAI_COMPATIBLE) baseUrlInput
                                        else selectedProvider.defaultBaseUrl,
                                    )
                                    val effectiveModel = com.runflow2.app.data.ai.LocalAiClient.validateModel(
                                        modelInput.trim().ifBlank { selectedProvider.defaultModel },
                                    )
                                    container.localAiStore.saveConfig(
                                        provider = selectedProvider,
                                        apiKey = validKey,
                                        model = effectiveModel,
                                        baseUrl = normalizedBase,
                                    )
                                    apiKeyInput = ""
                                    statusMsg = "Saved offline (${selectedProvider.displayName} · $effectiveModel)."
                                } catch (e: kotlinx.coroutines.CancellationException) {
                                    throw e
                                } catch (e: IllegalArgumentException) {
                                    errorMsg = com.runflow2.app.data.ai.LocalAiClient.sanitizeErrorMessage(e)
                                } catch (_: Throwable) {
                                    errorMsg = "Could not save API key securely on this device."
                                } finally {
                                    busy = false
                                }
                            }
                        },
                        enabled = !busy && apiKeyInput.isNotBlank(),
                    ) {
                        Text("Save offline")
                    }

                    if (localAiState.configured) {
                        OutlinedButton(
                            onClick = {
                                if (busy) return@OutlinedButton
                                scope.launch {
                                    try {
                                        container.localAiStore.clear()
                                        apiKeyInput = ""
                                        statusMsg = "Local AI key removed."
                                        errorMsg = null
                                    } catch (e: kotlinx.coroutines.CancellationException) {
                                        throw e
                                    } catch (_: Throwable) {
                                        errorMsg = "Could not remove local AI key."
                                    }
                                }
                            },
                            enabled = !busy,
                        ) {
                            Text("Remove")
                        }
                    }
                }
            }

            SettingSection(
                title = "Server connection",
                modifier = Modifier
                    .bringIntoViewRequester(serverSection)
                    .onGloballyPositioned { serverSectionPositioned = true },
            ) {
                ServerConnectionForm(container, settings)
                disconnectError?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                if (!auth.loggedIn && settings.connectionEnabled && settings.serverUrl.isNotBlank()) {
                    TextButton(onClick = onLogin) { Text("Sign in") }
                }
                if (settings.connectionEnabled || auth.loggedIn) {
                    TextButton(onClick = { showLogoutDialog = true }) { Text("Disconnect") }
                }
                if (auth.loggedIn) {
                    SwitchRow(
                        title = "Upload new activities",
                        subtitle = "Upload activities started after enabling this option",
                        checked = settings.uploadActivitiesEnabled,
                        onChecked = { enabled ->
                            scope.launch {
                                container.settings.setUploadActivitiesEnabled(enabled)
                                if (enabled) container.syncManager.triggerFastPush("upload_consent")
                            }
                        },
                    )
                    SwitchRow(title = "Upload existing activities", subtitle = "Also upload earlier and restored activities, including Health Connect imports", checked = settings.uploadExistingActivitiesEnabled,
                        onChecked = { if (settings.uploadActivitiesEnabled) scope.launch { container.settings.setUploadExistingActivitiesEnabled(it) } })
                    SwitchRow(
                        title = "Auto-upload recorded workouts to Strava",
                        subtitle = if (settings.uploadActivitiesEnabled && settings.hcExportWorkoutsEnabled) {
                            "If Strava also imports workouts from Health Connect, turn off one upload path to avoid duplicates."
                        } else if (settings.uploadActivitiesEnabled) {
                            "Automatically push newly recorded workouts to Strava after syncing to RunFlow"
                        } else {
                            "Enable 'Upload new activities' above so recorded workouts can sync and upload to Strava"
                        },
                        checked = settings.stravaAutoUploadEnabled,
                        onChecked = { enabled ->
                            scope.launch { container.settings.setStravaAutoUploadEnabled(enabled) }
                        },
                    )
                    Spacer(Modifier.height(4.dp))
                    Text(
                        when {
                            stravaConnected == true && stravaHasWriteScope -> "Strava: Connected (sync & upload enabled)"
                            stravaConnected == true -> "Strava: Connected (reconnect to grant upload permission)"
                            stravaConnected == false -> "Strava: Not connected"
                            else -> "Strava: Checking connection…"
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    stravaStatusMessage?.let {
                        Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                    }
                    stravaErrorMessage?.let {
                        Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (stravaConnected != true || !stravaHasWriteScope) {
                            OutlinedButton(
                                onClick = {
                                    if (stravaBusy) return@OutlinedButton
                                    stravaBusy = true
                                    stravaErrorMessage = null
                                    stravaStatusMessage = null
                                    container.authStore.clearStravaLinkError()
                                    scope.launch {
                                        try {
                                            val opened = StravaAuth.openForAuthorization(
                                                settingsContext,
                                                container.network.baseUrl,
                                                mode = StravaAuth.FlowMode.LINK,
                                            )
                                            if (!opened) stravaErrorMessage = "Could not open Strava authorization."
                                        } finally {
                                            stravaBusy = false
                                        }
                                    }
                                },
                                enabled = !stravaBusy,
                            ) {
                                Text(if (stravaConnected == true) "Reconnect Strava" else "Connect Strava")
                            }
                        }
                        if (stravaConnected == true) {
                            TextButton(
                                onClick = { showDisconnectStravaDialog = true },
                                enabled = !stravaBusy,
                            ) {
                                Text("Disconnect Strava", color = MaterialTheme.colorScheme.error)
                            }
                        }
                    }
                    deleteAccountError?.let {
                        Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                    }
                    TextButton(
                        onClick = {
                            deleteAccountConfirmText = ""
                            deleteAccountError = null
                            showDeleteAccountDialog = true
                        },
                        enabled = !deletingAccount,
                    ) {
                        Text("Delete RunFlow account", color = MaterialTheme.colorScheme.error)
                    }
                    SwitchRow(
                        title = "Sync plans, workout edits & profile",
                        subtitle = "Upload workout & interval edits, moves, profile changes, and new plans created after enabling",
                        checked = settings.uploadPlansEnabled,
                        onChecked = { enabled ->
                            scope.launch {
                                container.settings.setUploadPlansEnabled(enabled)
                                if (enabled) container.syncManager.triggerFastPush("upload_consent")
                            }
                        },
                    )
                    SwitchRow(title = "Upload existing plans", subtitle = "Also upload plans already on this device, including restored plans", checked = settings.uploadExistingPlansEnabled,
                        onChecked = { if (settings.uploadPlansEnabled) scope.launch { container.settings.setUploadExistingPlansEnabled(it) } })
                }
            }

            SettingSection("Data & backups") {
                if (guestWorkspace && container.legacyRecovery.available) {
                    Text(
                        "Older local data from before account workspaces is still on this device. Turn it into a RunFlow backup, " +
                            "then use Restore backup to bring it into this offline workspace. The raw database archive is only " +
                            "for keeping or sharing with support; RunFlow cannot restore it.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    OutlinedButton(
                        onClick = {
                            if (preparingLegacyBackup) return@OutlinedButton
                            preparingLegacyBackup = true
                            legacyMessage = null
                            scope.launch {
                                val prepared = try {
                                    container.legacyRecovery.prepareBackup()
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (e: com.runflow2.app.data.workspace.LegacyRecoveryException) {
                                    legacyFailed = true
                                    legacyMessage = e.message
                                    null
                                } catch (_: Exception) {
                                    legacyFailed = true
                                    legacyMessage = "Could not read the older data."
                                    null
                                } finally {
                                    preparingLegacyBackup = false
                                }
                                if (prepared != null) {
                                    legacyBackup = prepared
                                    legacyBackupLauncher.launch("runflow-legacy-${java.time.LocalDate.now()}.runflow.json")
                                }
                            }
                        },
                        enabled = !preparingLegacyBackup,
                    ) {
                        Text(if (preparingLegacyBackup) "Reading older data…" else "Export legacy data as backup")
                    }
                    OutlinedButton(onClick = { legacyExportLauncher.launch("runflow-legacy-database.zip") }) {
                        Text("Export raw database archive (not importable)")
                    }
                    legacyMessage?.let { message ->
                        Text(
                            message,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.run { if (legacyFailed) error else primary },
                        )
                    }
                }
                if (!guestWorkspace) {
                    Text("Disconnect to restore a backup into the guest workspace.")
                }
                if (settings.restoreInProgress) {
                    Text(
                        "A restore did not finish. Server access remains disabled. Select Restore backup and retry to finish restoring your data.",
                        color = MaterialTheme.colorScheme.error,
                    )
                }

                Text(
                    "Local .runflow.json Backup",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    "Export a full offline backup of all your activities, plans, workouts, daily readiness entries, and profile. Restore anytime without server dependency.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    OutlinedButton(
                        onClick = {
                            val filename = "runflow-backup-${java.time.LocalDate.now()}.runflow.json"
                            exportLauncher.launch(filename)
                        },
                        modifier = Modifier.weight(1f),
                    ) {
                        Icon(Icons.Outlined.Upload, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("Export backup")
                    }
                    OutlinedButton(
                        onClick = {
                            importLauncher.launch(arrayOf("application/json", "*/*"))
                        },
                        enabled = guestWorkspace,
                        modifier = Modifier.weight(1f),
                    ) {
                        Icon(Icons.Outlined.Download, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("Restore backup")
                    }
                }

                backupStatusMessage?.let { msg ->
                    Text(
                        msg,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }

                Spacer(Modifier.height(8.dp))
                Text(
                    "RunFlow v${BuildConfig.VERSION_NAME} (build ${BuildConfig.VERSION_CODE}) — native Kotlin rewrite. " +
                        "Training, planning and analytics run fully on-device; account sync and the AI coach use your RunFlow server. " +
                        "Source code: github.com/thies2005/RunFlow",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                TextButton(onClick = { showResetDialog = true }) {
                    Text("Reset local data", color = MaterialTheme.colorScheme.error)
                }
            }

            Spacer(Modifier.height(24.dp))
        }
    }

    if (showDisconnectStravaDialog) {
        AlertDialog(
            onDismissRequest = { if (!stravaBusy) showDisconnectStravaDialog = false },
            title = { Text("Disconnect Strava?") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        "RunFlow will revoke its Strava authorization and stop syncing with Strava.",
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Checkbox(
                            checked = deleteStravaActivitiesOnDisconnect,
                            onCheckedChange = { deleteStravaActivitiesOnDisconnect = it },
                            enabled = !stravaBusy,
                        )
                        Text(
                            "Also delete Strava-imported activities from RunFlow",
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !stravaBusy,
                    onClick = {
                        stravaBusy = true
                        stravaErrorMessage = null
                        stravaStatusMessage = null
                        scope.launch {
                            try {
                                container.network.api().disconnectStrava(
                                    DisconnectStravaRequest(deleteActivities = deleteStravaActivitiesOnDisconnect)
                                )
                                stravaStateVersion++
                                stravaConnected = false
                                stravaHasWriteScope = false
                                stravaStatusMessage = "Strava disconnected."
                                showDisconnectStravaDialog = false
                                container.appScope.launch { container.syncManager.syncNow("strava_disconnected") }
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                stravaErrorMessage = e.message ?: "Could not disconnect Strava."
                                showDisconnectStravaDialog = false
                            } finally {
                                stravaBusy = false
                            }
                        }
                    },
                ) { Text(if (stravaBusy) "Disconnecting…" else "Disconnect", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(
                    onClick = { showDisconnectStravaDialog = false },
                    enabled = !stravaBusy,
                ) { Text("Cancel") }
            },
        )
    }

    if (showDeleteAccountDialog) {
        AlertDialog(
            onDismissRequest = { if (!deletingAccount) showDeleteAccountDialog = false },
            title = { Text("Delete RunFlow account?") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        "This permanently deletes your RunFlow account, cloud activities, training plans, and revokes Strava access. Type DELETE_MY_ACCOUNT to confirm.",
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    OutlinedTextField(
                        value = deleteAccountConfirmText,
                        onValueChange = { deleteAccountConfirmText = it },
                        label = { Text("Type DELETE_MY_ACCOUNT") },
                        singleLine = true,
                        enabled = !deletingAccount,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !deletingAccount && deleteAccountConfirmText.trim() == "DELETE_MY_ACCOUNT",
                    onClick = {
                        deletingAccount = true
                        deleteAccountError = null
                        scope.launch {
                            try {
                                container.deleteAccount()
                                showDeleteAccountDialog = false
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                deleteAccountError = e.message ?: "Could not delete account."
                                showDeleteAccountDialog = false
                            } finally {
                                deletingAccount = false
                            }
                        }
                    },
                ) { Text(if (deletingAccount) "Deleting…" else "Delete permanently", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(
                    onClick = { showDeleteAccountDialog = false },
                    enabled = !deletingAccount,
                ) { Text("Cancel") }
            },
        )
    }

    if (showLogoutDialog) {
        AlertDialog(
            onDismissRequest = { showLogoutDialog = false }, title = { Text("Disconnect?") },
            text = { Text("Your training data and pending changes stay in this account’s workspace.") },
            confirmButton = { TextButton(onClick = {
                showLogoutDialog = false
                disconnect()
            }) { Text("Disconnect") } },
            dismissButton = { TextButton(onClick = { showLogoutDialog = false }) { Text("Cancel") } },
        )
    }

    if (showResetDialog) {
        AlertDialog(
            onDismissRequest = { showResetDialog = false },
            title = { Text("Reset all data?") },
            text = { Text("Deletes activities, plans and profile data on this device. If sync is enabled, server data may be downloaded again.") },
            confirmButton = {
                TextButton(
                    onClick = {
                        showResetDialog = false
                        scope.launch {
                            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { container.database.clearAllTables() }
                            container.repository.invalidateAnalyticsCache()
                            container.settings.setSeeded() // keep the next launch empty

                        }
                    },
                ) { Text("Reset") }
            },
            dismissButton = { TextButton(onClick = { showResetDialog = false }) { Text("Cancel") } },
        )
    }

    importSummaryDialog?.let { summary ->
        AlertDialog(
            onDismissRequest = { importSummaryDialog = null },
            icon = { Icon(Icons.Outlined.CheckCircle, null) },
            title = { Text("Backup restored") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Successfully imported ${summary.totalCount} records into RunFlow:")
                    Text("• ${summary.activitiesCount} activities")
                    Text("• ${summary.workoutsCount} planned workouts")
                    Text("• ${summary.dailyEntriesCount} daily readiness entries")
                    Text("• ${summary.goalsCount} goals")
                    Text("• ${summary.planSnapshotsCount} plan snapshots")
                    if (summary.profilesCount > 0) Text("• Profile restored")
                }
            },
            confirmButton = {
                TextButton(onClick = { importSummaryDialog = null }) { Text("OK") }
            },
        )
    }

    importErrorDialog?.let { err ->
        AlertDialog(
            onDismissRequest = { importErrorDialog = null },
            title = { Text("Restore failed") },
            text = { Text("Could not restore backup: $err") },
            confirmButton = {
                TextButton(onClick = { importErrorDialog = null }) { Text("OK") }
            },
        )
    }
}

@Composable
private fun SettingSection(
    title: String,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
        Card(
            modifier = Modifier.fillMaxWidth(),
            shape = MaterialTheme.shapes.large,
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
        ) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                content()
            }
        }
    }
}

@Composable
private fun SwitchRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    onCheckedChange: ((Boolean) -> Unit)? = null,
    onChecked: ((Boolean) -> Unit)? = null,
    enabled: Boolean = true,
) {
    val handler = onCheckedChange ?: onChecked ?: {}
    Row(
        Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        PixelSwitch(checked = checked, onCheckedChange = handler, enabled = enabled)
    }
}


@Composable
private fun ThemePresetPicker(
    selected: ThemePreset,
    onSelect: (ThemePreset) -> Unit,
) {
    val isAndroid12Plus = android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S
    val items = listOf(
        Triple(ThemePreset.ALPINE_COBALT, "Alpine Cobalt", listOf(Color(0xFF1B4D9E), Color(0xFFC44D1B), Color(0xFF0E7490))),
        Triple(ThemePreset.RUNFLOW_ORANGE, "RunFlow Orange", listOf(Color(0xFFC84B17), Color(0xFF77574B), Color(0xFF006B5D))),
        Triple(ThemePreset.DYNAMIC, "Wallpaper", listOf(MaterialTheme.colorScheme.primary, MaterialTheme.colorScheme.secondary, MaterialTheme.colorScheme.tertiary)),
    )
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            "Color palette",
            style = MaterialTheme.typography.titleSmall,
            color = MaterialTheme.colorScheme.onSurface,
        )
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(IntrinsicSize.Max)
                .selectableGroup(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            items.forEach { (preset, label, swatches) ->
                val isSelected = selected == preset
                val enabled = preset != ThemePreset.DYNAMIC || isAndroid12Plus
                Surface(
                    selected = isSelected,
                    onClick = { if (enabled) onSelect(preset) },
                    enabled = enabled,
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight()
                        .semantics { role = Role.RadioButton },
                    shape = MaterialTheme.shapes.medium,
                    color = if (isSelected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
                    border = BorderStroke(
                        width = if (isSelected) 2.dp else 1.dp,
                        color = if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                    ),
                ) {
                    Column(
                        modifier = Modifier
                            .padding(horizontal = 8.dp, vertical = 10.dp)
                            .alpha(if (enabled) 1f else 0.38f),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterVertically),
                    ) {
                        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            swatches.forEach { swatch ->
                                Box(
                                    modifier = Modifier
                                        .size(14.dp)
                                        .background(swatch, CircleShape),
                                )
                            }
                        }
                        Text(
                            label,
                            style = MaterialTheme.typography.labelMedium,
                            color = if (isSelected) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurface,
                            maxLines = 2,
                            textAlign = TextAlign.Center,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
        if (!isAndroid12Plus || selected == ThemePreset.DYNAMIC) {
            Text(
                if (isAndroid12Plus) "Adapts to your Android Material You wallpaper with high-contrast zone colors"
                else "Wallpaper dynamic colors require Android 12 or newer; using Alpine Cobalt",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

private fun intervalsErrorMessage(
    err: Throwable,
    fallback: String,
    isDirectMode: Boolean,
): String {
    if (err is CancellationException) throw err
    if (err is IllegalArgumentException) return err.message ?: fallback
    if (err is IOException) return "Network error — check your connection and try again."
    if (err is retrofit2.HttpException) {
        val rawBody = runCatching { err.response()?.errorBody()?.string() }.getOrNull()
        val parsed = rawBody?.let { body ->
            runCatching {
                val obj = com.runflow2.app.data.net.Api.json.parseToJsonElement(body) as? kotlinx.serialization.json.JsonObject
                (obj?.get("error") as? kotlinx.serialization.json.JsonPrimitive)?.content?.takeIf { it.isNotBlank() }
            }.getOrNull()
        }
        return when (err.code()) {
            401 -> parsed ?: if (isDirectMode) {
                "Invalid Intervals.icu Athlete ID or API key."
            } else {
                "Session expired — sign in again to manage Intervals.icu."
            }
            403 -> parsed ?: if (isDirectMode) {
                "Intervals.icu rejected access — check your Athlete ID and API key."
            } else {
                "Health data access is required to sync from Intervals.icu."
            }
            429 -> parsed ?: "Too many requests — please wait a moment and try again."
            else -> parsed ?: fallback
        }
    }
    return err.message?.take(140)?.takeIf { it.isNotBlank() } ?: fallback
}

@Composable
private fun IntervalsIcuSection(
    container: AppContainer,
    modeKey: Triple<Boolean, Boolean, String>,
) {
    val scope = rememberCoroutineScope()
    var loading by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var mode by remember { mutableStateOf(com.runflow2.app.data.intervals.IntervalsMode.DIRECT) }
    var connected by remember { mutableStateOf(false) }
    var athleteId by remember { mutableStateOf<String?>(null) }
    var autoPush by remember { mutableStateOf(false) }
    var statusText by remember { mutableStateOf<String?>(null) }
    var errorText by remember { mutableStateOf<String?>(null) }

    var showConnectDialog by remember { mutableStateOf(false) }
    var dialogError by remember { mutableStateOf<String?>(null) }
    var inputAthleteId by remember { mutableStateOf("") }
    var inputApiKey by remember { mutableStateOf("") }

    suspend fun refreshStatus() {
        loading = true
        val resolvedMode = container.intervalsBridge.currentMode()
        if (resolvedMode != mode) {
            mode = resolvedMode
            connected = false
            athleteId = null
            autoPush = false
            statusText = null
            errorText = null
        }
        try {
            val st = container.intervalsBridge.status()
            mode = st.mode
            connected = st.connected
            athleteId = st.athleteId
            autoPush = st.autoPushWorkouts
            errorText = st.lastError
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            errorText = intervalsErrorMessage(
                e,
                "Could not load Intervals.icu status.",
                isDirectMode = resolvedMode == com.runflow2.app.data.intervals.IntervalsMode.DIRECT,
            )
        } finally {
            loading = false
        }
    }

    LaunchedEffect(modeKey) { refreshStatus() }

    fun dismissConnectDialog() {
        if (busy) return
        showConnectDialog = false
        dialogError = null
        inputApiKey = ""
    }

    val isDirect = mode == com.runflow2.app.data.intervals.IntervalsMode.DIRECT

    if (showConnectDialog) {
        AlertDialog(
            onDismissRequest = { dismissConnectDialog() },
            title = { Text("Connect Intervals.icu") },
            text = {
                Column(modifier = Modifier.verticalScroll(rememberScrollState()).imePadding(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        if (isDirect) {
                            "Connect directly from this device — no RunFlow server required. Enter your Intervals.icu Athlete ID (e.g. i12345 or 0) and API key from Intervals.icu Developer Settings."
                        } else {
                            "Enter your Intervals.icu Athlete ID (e.g. i12345) and API key from Intervals.icu Developer Settings."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    OutlinedTextField(
                        value = inputAthleteId,
                        onValueChange = { inputAthleteId = it; dialogError = null },
                        label = { Text("Athlete ID") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = inputApiKey,
                        onValueChange = { inputApiKey = it; dialogError = null },
                        label = { Text("API Key") },
                        singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(
                            keyboardType = KeyboardType.Password,
                            autoCorrectEnabled = false,
                        ),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    dialogError?.let {
                        Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                    }
                }
            },
            confirmButton = {
                Button(
                    enabled = !busy && inputAthleteId.isNotBlank() && inputApiKey.isNotBlank(),
                    onClick = {
                        if (busy) return@Button
                        busy = true
                        dialogError = null
                        errorText = null
                        statusText = null
                        val trimmedAthleteId = inputAthleteId.trim()
                        val trimmedApiKey = inputApiKey.trim()
                        scope.launch {
                            try {
                                val st = container.runWorkspaceTask { container.intervalsBridge.connect(trimmedAthleteId, trimmedApiKey) }
                                mode = st.mode
                                connected = st.connected
                                athleteId = st.athleteId ?: trimmedAthleteId
                                autoPush = st.autoPushWorkouts
                                inputApiKey = ""
                                dialogError = null
                                statusText = if (st.mode == com.runflow2.app.data.intervals.IntervalsMode.DIRECT) {
                                    "Connected directly to Intervals.icu (on-device bridge)."
                                } else {
                                    "Connected to Intervals.icu."
                                }
                                showConnectDialog = false
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Throwable) {
                                dialogError = intervalsErrorMessage(e, "Failed to connect Intervals.icu.", isDirect)
                            } finally {
                                busy = false
                            }
                        }
                    },
                ) { Text(if (busy) "Connecting…" else "Connect") }
            },
            dismissButton = {
                TextButton(enabled = !busy, onClick = { dismissConnectDialog() }) { Text("Cancel") }
            },
        )
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            "Intervals.icu",
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
        )
        Text(
            if (isDirect) "Direct on-device bridge · no server required" else "Synced via RunFlow server",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        when {
            loading -> Text(
                "Checking Intervals.icu connection…",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            connected -> {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        "Connected${athleteId?.let { " · $it" } ?: ""}",
                        style = MaterialTheme.typography.bodyLarge,
                        modifier = Modifier.weight(1f),
                    )
                    var showDisconnectConfirm by remember { mutableStateOf(false) }
                    TextButton(
                        enabled = !busy,
                        onClick = { showDisconnectConfirm = true },
                    ) { Text("Disconnect") }
                    if (showDisconnectConfirm) {
                        AlertDialog(
                            onDismissRequest = { showDisconnectConfirm = false },
                            title = { Text("Disconnect Intervals.icu?") },
                            text = { Text("You can reconnect anytime, but automatic workout and activity sync will stop.") },
                            confirmButton = {
                                TextButton(
                                    onClick = {
                                        showDisconnectConfirm = false
                                        if (busy) return@TextButton
                                        busy = true
                                        errorText = null
                                        statusText = null
                                        scope.launch {
                                            try {
                                                container.runWorkspaceTask { container.intervalsBridge.disconnect() }
                                                connected = false
                                                athleteId = null
                                                autoPush = false
                                                statusText = "Disconnected from Intervals.icu."
                                            } catch (e: CancellationException) {
                                                throw e
                                            } catch (e: Throwable) {
                                                errorText = intervalsErrorMessage(e, "Could not disconnect Intervals.icu.", isDirect)
                                            } finally {
                                                busy = false
                                            }
                                        }
                                    },
                                ) { Text("Disconnect", color = MaterialTheme.colorScheme.error) }
                            },
                            dismissButton = {
                                TextButton(onClick = { showDisconnectConfirm = false }) { Text("Cancel") }
                            },
                        )
                    }
                }
                Row(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .toggleable(
                            value = autoPush,
                            enabled = !busy,
                            role = Role.Switch,
                            onValueChange = { checked ->
                                if (busy) return@toggleable
                                busy = true
                                val previous = autoPush
                                autoPush = checked
                                errorText = null
                                scope.launch {
                                    try {
                                        autoPush = container.runWorkspaceTask { container.intervalsBridge.setAutoPush(checked) }
                                        statusText = if (autoPush) "Auto-push enabled." else "Auto-push disabled."
                                    } catch (e: CancellationException) {
                                        autoPush = previous
                                        throw e
                                    } catch (e: Throwable) {
                                        autoPush = previous
                                        errorText = intervalsErrorMessage(e, "Failed to update auto-push setting.", isDirect)
                                    } finally {
                                        busy = false
                                    }
                                }
                            },
                        ),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(Modifier.weight(1f).padding(end = 12.dp)) {
                        Text("Auto-push planned workouts", style = MaterialTheme.typography.bodyMedium)
                        Text(
                            "Automatically push upcoming 14-day workouts to your Intervals.icu calendar",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    PixelSwitch(
                        checked = autoPush,
                        enabled = !busy,
                        onCheckedChange = null,
                    )
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        modifier = Modifier.weight(1f),
                        enabled = !busy,
                        onClick = {
                            if (busy) return@OutlinedButton
                            busy = true
                            errorText = null
                            statusText = null
                            scope.launch {
                                try {
                                    val res = container.runWorkspaceTask { container.intervalsBridge.pushUpcoming(daysAhead = 14) }
                                    val msg = when {
                                        res.total == 0 -> "No upcoming planned workouts in the next ${res.daysAhead}d."
                                        res.failed > 0 -> "Pushed ${res.pushed}/${res.total} workouts (${res.failed} failed, next ${res.daysAhead}d)."
                                        res.alreadyPushed && res.pushed > 0 -> "Updated ${res.pushed} already-pushed workout${if (res.pushed == 1) "" else "s"} in Intervals.icu (next ${res.daysAhead}d)."
                                        res.alreadyPushed || res.pushed == 0 -> "Already pushed — all ${res.total} upcoming workout${if (res.total == 1) "" else "s"} up to date in Intervals.icu."
                                        else -> "Pushed ${res.pushed}/${res.total} workouts to Intervals.icu (next ${res.daysAhead}d)."
                                    }
                                    statusText = msg
                                    Toast.makeText(container.appContext, msg, Toast.LENGTH_LONG).show()
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (e: Throwable) {
                                    errorText = intervalsErrorMessage(e, "Failed to push upcoming workouts.", isDirect)
                                } finally {
                                    busy = false
                                }
                            }
                        },
                    ) { Text("Push 14d") }
                    OutlinedButton(
                        modifier = Modifier.weight(1f),
                        enabled = !busy,
                        onClick = {
                            if (busy) return@OutlinedButton
                            busy = true
                            errorText = null
                            statusText = null
                            scope.launch {
                                try {
                                    val res = container.runWorkspaceTask { container.intervalsBridge.syncRecent(daysBack = 14) }
                                    statusText = "Synced ${res.activitiesImported} activities, ${res.wellnessSynced} wellness days."
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (e: Throwable) {
                                    errorText = intervalsErrorMessage(e, "Failed to sync from Intervals.icu.", isDirect)
                                } finally {
                                    busy = false
                                }
                            }
                        },
                    ) { Text("Sync 14d") }
                }
            }
            else -> {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        "Not connected",
                        style = MaterialTheme.typography.bodyLarge,
                        modifier = Modifier.weight(1f),
                    )
                    OutlinedButton(
                        onClick = {
                            dialogError = null
                            inputApiKey = ""
                            showConnectDialog = true
                        },
                    ) { Text("Connect") }
                }
            }
        }
        statusText?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
        }
        errorText?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        }
    }
}
