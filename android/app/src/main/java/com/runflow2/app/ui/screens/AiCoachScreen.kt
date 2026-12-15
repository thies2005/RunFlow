package com.runflow2.app.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.Bolt
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Psychology
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Stop
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.runflow2.app.AppContainer
import com.runflow2.app.data.ai.CoachToolStatus
import com.runflow2.app.data.db.ChatMessageEntity
import com.runflow2.app.data.net.AvailableModelDto
import com.runflow2.app.data.net.ChatSessionDto
import com.runflow2.app.ui.components.CoachVisualCards
import com.runflow2.app.ui.components.MarkdownText
import com.runflow2.app.ui.theme.LocalRunFlowColors
import kotlinx.coroutines.launch
import retrofit2.HttpException
import java.io.IOException
import androidx.activity.compose.LocalActivity

/**
 * AI coach chat v2: streamed answers, live tool-status & thinking indicators,
 * Fast/Deep mode + model picker, session switcher, Stop/Retry controls, and
 * native CoachVisualCards cached in Room for offline review.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AiCoachScreen(
    container: AppContainer,
    onBack: () -> Unit,
    onLogin: () -> Unit,
    onOpenSettings: () -> Unit = {},
    onCreatePlan: () -> Unit = {},
    activityId: String? = null,
    planGoalId: String? = null,
    focusWorkoutId: String? = null,
) {
    val auth by container.authStore.state.collectAsStateWithLifecycle()
    val settings by container.settings.settings.collectAsStateWithLifecycle(initialValue = com.runflow2.app.data.repo.AppSettings())
    val localAiState by container.localAiStore.stateFlow.collectAsStateWithLifecycle(
        initialValue = com.runflow2.app.data.ai.LocalAiConfigState(),
    )
    val connected = settings.connectionEnabled && settings.serverUrl.isNotBlank()
    val serverReady = auth.loggedIn && connected
    val aiAvailable = serverReady || localAiState.configured
    val streaming by container.aiCoach.streaming.collectAsStateWithLifecycle()
    val error by container.aiCoach.error.collectAsStateWithLifecycle()
    val lastFailedPrompt by container.aiCoach.lastFailedPrompt.collectAsStateWithLifecycle()
    val toolStatuses by container.aiCoach.toolStatuses.collectAsStateWithLifecycle()
    val thinkingText by container.aiCoach.thinkingText.collectAsStateWithLifecycle()
    val sessions by container.aiCoach.sessions.collectAsStateWithLifecycle()
    val availableModels by container.aiCoach.availableModels.collectAsStateWithLifecycle()

    val uiScope = rememberCoroutineScope()
    val hostActivity = LocalActivity.current
    var sessionId by rememberSaveable { mutableStateOf<String?>(null) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var input by rememberSaveable { mutableStateOf("") }
    var chatMode by rememberSaveable { mutableStateOf("fast") }
    var selectedModelId by rememberSaveable { mutableStateOf<String?>(null) }
    var showModelMenu by remember { mutableStateOf(false) }
    var showSessionsSheet by remember { mutableStateOf(false) }
    var sessionToDelete by remember { mutableStateOf<ChatSessionDto?>(null) }

    val normalizedFocusWorkoutId = focusWorkoutId?.takeIf { it.isNotBlank() }

    var chatActivity by remember { mutableStateOf<ChatTarget?>(null) }
    var activityResolved by remember(activityId) { mutableStateOf(activityId == null) }
    var activityNoun by remember { mutableStateOf("activity") }
    var activityUnavailableReason by remember(activityId) { mutableStateOf<String?>(null) }
    LaunchedEffect(activityId, serverReady, localAiState.configured) {
        if (activityId == null) {
            chatActivity = null
            activityUnavailableReason = null
            activityResolved = true
            return@LaunchedEffect
        }
        activityResolved = false
        sessionId = null
        val a = container.repository.activity(activityId)
        activityNoun = com.runflow2.app.core.util.Format.activityNoun(a?.type)
        chatActivity = when {
            a == null -> null
            serverReady && a.serverId != null -> ChatTarget(a.serverId, a.name, activityNoun, isLocal = false)
            localAiState.configured && a.hcRecordId.isNullOrBlank() && !a.isDemo ->
                ChatTarget(a.id, a.name, activityNoun, isLocal = true)
            else -> null
        }
        activityUnavailableReason = when {
            chatActivity != null -> null
            a == null -> "This $activityNoun is no longer available."
            !a.hcRecordId.isNullOrBlank() && localAiState.configured ->
                "Health Connect-imported activities aren't sent to third-party local AI providers."
            else -> "Once the activity reaches your account you can discuss it here."
        }
        activityResolved = true
    }

    var chatPlanGoal by remember { mutableStateOf<com.runflow2.app.data.db.GoalEntity?>(null) }
    var planBackendMode by remember { mutableStateOf(CoachBackendMode.UNAVAILABLE) }
    var planResolved by remember(planGoalId, normalizedFocusWorkoutId) { mutableStateOf(planGoalId == null) }
    var planUnavailableReason by remember(planGoalId, normalizedFocusWorkoutId) { mutableStateOf<String?>(null) }
    LaunchedEffect(planGoalId, normalizedFocusWorkoutId, serverReady, localAiState.configured) {
        if (planGoalId == null) {
            chatPlanGoal = null
            planBackendMode = CoachBackendMode.UNAVAILABLE
            planUnavailableReason = null
            planResolved = true
            return@LaunchedEffect
        }
        planResolved = false
        sessionId = null
        val g = container.repository.goal(planGoalId)
        val workoutBelongsToGoal = normalizedFocusWorkoutId == null ||
            container.repository.workout(normalizedFocusWorkoutId)?.goalId == planGoalId
        val mode = if (g == null) {
            CoachBackendMode.UNAVAILABLE
        } else {
            resolvePlanStudioBackend(
                goalIsLocalOnly = g.isLocalOnly,
                goalIsDemo = g.isDemo,
                workoutBelongsToGoal = workoutBelongsToGoal,
                serverReady = serverReady,
                localByokConfigured = localAiState.configured,
            )
        }
        planBackendMode = mode
        chatPlanGoal = if (mode != CoachBackendMode.UNAVAILABLE) g else null
        planUnavailableReason = when {
            mode != CoachBackendMode.UNAVAILABLE -> null
            g == null -> "This training plan is no longer available."
            g.isDemo -> "Sample demo plans can't be edited with AI Coach."
            !workoutBelongsToGoal -> "This workout is no longer in the training plan."
            g.isLocalOnly && serverReady && !localAiState.configured ->
                "This plan is stored only on this device. Enable Plan Upload or add a local AI key in Settings to edit it with AI Coach."
            else -> "Sign in or add a local AI key in Settings to edit this plan with AI Coach."
        }
        planResolved = true
    }

    val target = chatActivity
    val planGoal = chatPlanGoal
    val useLocalByok = when {
        activityId != null -> target?.isLocal == true
        planGoalId != null -> planBackendMode == CoachBackendMode.LOCAL_BYOK
        else -> !serverReady && localAiState.configured
    }
    val useServer = when {
        activityId != null -> target != null && !target.isLocal && serverReady
        planGoalId != null -> planBackendMode == CoachBackendMode.SERVER
        else -> serverReady
    }
    val offline = !useServer && !useLocalByok

    val listState = rememberLazyListState()

    // Resolve / create the chat session, refresh history, sessions list, and AI settings.
    // Keyed on provider/endpoint/sign-in mode so switching boundaries immediately clears stale sessionId.
    LaunchedEffect(
        useServer,
        useLocalByok,
        auth.loggedIn,
        settings.serverUrl,
        localAiState.configured,
        localAiState.provider,
        localAiState.baseUrl,
        activityId,
        activityResolved,
        target?.serverId,
        target?.isLocal,
        planGoalId,
        normalizedFocusWorkoutId,
        planResolved,
        planGoal?.id,
        planGoal?.isLocalOnly,
    ) {
        sessionId = null
        loadError = null
        if (!activityResolved || !planResolved) return@LaunchedEffect
        if (activityId != null && target == null) return@LaunchedEffect
        if (planGoalId != null && planGoal == null) return@LaunchedEffect
        if (useServer) {
            try {
                val id = if (target != null) {
                    container.aiCoach.loadHistoryForActivity(target.serverId)
                    container.aiCoach.ensureActivitySession(target.serverId)
                } else {
                    container.aiCoach.ensureSession().also {
                        container.aiCoach.loadHistory(it)
                    }
                }
                sessionId = id
                launch { container.aiCoach.loadAiSettings() }
                if (activityId == null) {
                    launch { container.aiCoach.refreshSessions() }
                }
            } catch (_: IOException) {
                loadError = "Offline — cached conversation only."
                sessionId = if (target != null) null else tryOfflineSession(container)
            } catch (e: HttpException) {
                loadError = "Could not open chat (${e.code()})."
            }
        } else if (useLocalByok) {
            sessionId = container.aiCoach.ensureLocalSession(
                activityId = target?.serverId,
                goalId = planGoalId,
            )
        }
    }

    DisposableEffect(hostActivity) {
        onDispose {
            if (hostActivity?.isChangingConfigurations != true) {
                container.aiCoach.cancelStreaming()
                container.aiCoach.clearError()
            }
        }
    }

    fun dispatchPrompt(id: String, prompt: String) {
        if (useLocalByok) {
            container.aiCoach.sendLocal(
                sessionId = id,
                text = prompt,
                activityId = target?.serverId,
                goalId = planGoalId,
                focusWorkoutId = normalizedFocusWorkoutId,
                planStudioMode = planGoalId != null,
                onSessionReconciled = { sessionId = it },
            )
        } else {
            val effectivePrompt = formatServerPlanStudioPrompt(
                prompt = prompt,
                planGoalId = planGoalId,
                focusWorkoutId = normalizedFocusWorkoutId,
            )
            container.aiCoach.send(
                sessionId = id,
                text = effectivePrompt,
                activityId = target?.serverId,
                mode = chatMode,
                modelOverride = selectedModelId,
                onSessionReconciled = { sessionId = it },
            )
        }
    }

    if (showSessionsSheet && target == null) {
        SessionSwitcherSheet(
            sessions = sessions,
            activeSessionId = sessionId,
            onDismiss = { showSessionsSheet = false },
            onSelect = { chosen ->
                showSessionsSheet = false
                if (chosen.id != sessionId && !streaming) {
                    sessionId = chosen.id
                    uiScope.launch { container.aiCoach.selectSession(chosen.id) }
                }
            },
            onDelete = { toDelete ->
                sessionToDelete = toDelete
            },
            onNewChat = {
                showSessionsSheet = false
                if (!streaming) {
                    uiScope.launch {
                        runCatching { container.aiCoach.newChat(forActivity = false) }
                            .onSuccess { sessionId = it; loadError = null }
                            .onFailure { loadError = "Could not start new chat." }
                    }
                }
            },
        )
    }

    sessionToDelete?.let { toDelete ->
        val label = toDelete.title?.takeIf { it.isNotBlank() } ?: "this conversation"
        AlertDialog(
            onDismissRequest = { sessionToDelete = null },
            title = { Text("Delete conversation?") },
            text = { Text("Permanently delete \"$label\"?") },
            confirmButton = {
                TextButton(
                    onClick = {
                        sessionToDelete = null
                        uiScope.launch {
                            val deleted = container.aiCoach.deleteSession(toDelete.id)
                            if (deleted && toDelete.id == sessionId) {
                                sessionId = runCatching { container.aiCoach.ensureSession() }.getOrNull()
                                sessionId?.let { container.aiCoach.loadHistory(it) }
                            }
                        }
                    },
                ) {
                    Text("Delete", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { sessionToDelete = null }) {
                    Text("Cancel")
                }
            },
        )
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        when {
                            target?.name != null -> "Coach · ${target.name}"
                            planGoalId != null && normalizedFocusWorkoutId != null -> "AI Plan Studio · Workout"
                            planGoalId != null -> "AI Plan Studio"
                            else -> "AI Coach"
                        },
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back")
                    }
                },
                actions = {
                    if (target == null && !useLocalByok) {
                        IconButton(
                            onClick = {
                                uiScope.launch { container.aiCoach.refreshSessions() }
                                showSessionsSheet = true
                            },
                            enabled = !offline && !streaming && activityId == null,
                        ) {
                            Icon(Icons.Outlined.History, contentDescription = "Chat history")
                        }
                    }
                    IconButton(
                        onClick = {
                            if (!streaming && !offline) {
                                uiScope.launch {
                                    if (useLocalByok) {
                                        sessionId = container.aiCoach.startNewLocalSession(
                                            activityId = target?.serverId,
                                            goalId = planGoalId,
                                        )
                                        loadError = null
                                    } else {
                                        runCatching { container.aiCoach.newChat(forActivity = target != null) }
                                            .onSuccess { sessionId = it; loadError = null }
                                            .onFailure { loadError = "Could not start new chat." }
                                    }
                                }
                            }
                        },
                        enabled = !offline && !streaming && (activityId == null || target != null) && (planGoalId == null || planGoal != null),
                    ) {
                        Icon(Icons.Outlined.Add, contentDescription = "New chat")
                    }
                },
            )
        },
    ) { padding ->
        val messagesFlow = remember(offline, useLocalByok, target?.serverId, planGoalId, planGoal, sessionId) {
            when {
                useLocalByok && sessionId != null -> container.aiCoach.observeMessages(sessionId!!)
                target != null -> container.aiCoach.observeMessagesForActivity(target.serverId)
                planGoalId != null && planGoal == null -> kotlinx.coroutines.flow.flowOf(emptyList())
                sessionId != null -> container.aiCoach.observeMessages(sessionId!!)
                offline -> container.aiCoach.observeArchivedMessages()
                else -> kotlinx.coroutines.flow.flowOf(emptyList())
            }
        }
        val messages by messagesFlow.collectAsStateWithLifecycle(initialValue = emptyList())

        LaunchedEffect(messages.size, messages.lastOrNull()?.content?.length, toolStatuses.size) {
            if (messages.isNotEmpty()) listState.animateScrollToItem(messages.lastIndex)
        }

        Column(
            Modifier
                .fillMaxSize()
                .padding(padding)
                .imePadding(),
        ) {
            Box(Modifier.weight(1f)) {
                when {
                    !aiAvailable -> SignInPlaceholder(
                        onConfigureLocalKey = onOpenSettings,
                        onLogin = onLogin,
                    )
                    activityId != null && activityResolved && target == null -> Column(
                        Modifier
                            .align(Alignment.Center)
                            .padding(horizontal = 32.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        val title = when {
                            activityUnavailableReason?.contains("Health Connect") == true -> "Health Connect activity"
                            activityUnavailableReason?.contains("no longer available") == true -> "Activity unavailable"
                            else -> "This $activityNoun hasn't synced yet"
                        }
                        Text(title, style = MaterialTheme.typography.titleMedium)
                        Text(
                            activityUnavailableReason ?: "Once the activity reaches your account you can discuss it here.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    planGoalId != null && planResolved && planGoal == null -> Column(
                        Modifier
                            .align(Alignment.Center)
                            .padding(horizontal = 32.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Text("Plan Studio unavailable", style = MaterialTheme.typography.titleMedium)
                        Text(
                            planUnavailableReason ?: "This training plan isn't available for AI editing right now.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        if (planUnavailableReason?.contains("Settings") == true) {
                            TextButton(onClick = onOpenSettings) {
                                Text("Open Settings")
                            }
                        }
                    }
                    (activityId != null && !activityResolved) ||
                        (planGoalId != null && !planResolved) ||
                        (!offline && sessionId == null && loadError == null) -> CircularProgressIndicator(
                        Modifier.align(Alignment.Center),
                    )
                    messages.isEmpty() -> Column(
                        Modifier
                            .align(Alignment.Center)
                            .padding(horizontal = 32.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        EmptyConversation(
                            offlineNote = offline || loadError != null,
                            aboutNoun = target?.noun,
                            isPlanStudio = planGoalId != null,
                            hasFocusWorkout = normalizedFocusWorkoutId != null,
                        )
                        val err = error ?: loadError
                        if (err != null) {
                            ErrorRetryBanner(
                                message = err,
                                failedPrompt = lastFailedPrompt,
                                onRetry = { prompt ->
                                    val id = sessionId ?: return@ErrorRetryBanner
                                    dispatchPrompt(id, prompt)
                                },
                                onDismiss = { container.aiCoach.clearError() },
                            )
                        }
                    }
                    else -> LazyColumn(
                        state = listState,
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        items(messages, key = { it.id }) { m ->
                            MessageBubble(
                                m = m,
                                serverBaseUrl = settings.serverUrl,
                                onApplyPlanChange = { goalId, ops, rev, hash ->
                                    container.aiCoach.applyPlanChange(goalId, ops, rev, hash)
                                },
                                onUndoPlanChange = { goalId, receiptId ->
                                    container.aiCoach.undoPlanChange(goalId, receiptId)
                                },
                                onPlanChanged = {
                                    container.appScope.launch {
                                        runCatching { container.syncManager.syncNow("ai_plan_change") }
                                    }
                                },
                                onCreatePlan = onCreatePlan,
                            )
                        }
                        if (streaming && (toolStatuses.isNotEmpty() || !thinkingText.isNullOrBlank())) {
                            item(key = "live_status") {
                                LiveStreamingStatus(toolStatuses = toolStatuses, thinkingText = thinkingText)
                            }
                        }
                        val err = error ?: loadError
                        if (err != null) {
                            item(key = "error_banner") {
                                ErrorRetryBanner(
                                    message = err,
                                    failedPrompt = lastFailedPrompt,
                                    onRetry = { prompt ->
                                        val id = sessionId ?: return@ErrorRetryBanner
                                        dispatchPrompt(id, prompt)
                                    },
                                    onDismiss = { container.aiCoach.clearError() },
                                )
                            }
                        }
                    }
                }
            }

            if (useServer || useLocalByok) {
                if (useServer) {
                    ModeAndModelBar(
                        mode = chatMode,
                        onModeChange = { chatMode = it },
                        availableModels = availableModels,
                        selectedModelId = selectedModelId,
                        onSelectModel = { selectedModelId = it },
                        showModelMenu = showModelMenu,
                        onShowModelMenu = { showModelMenu = it },
                        enabled = !offline && !streaming && (activityId == null || target != null) && (planGoalId == null || planGoal != null),
                    )
                }

                Surface(
                    shape = RoundedCornerShape(28.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerHigh,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 6.dp),
                ) {
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        TextField(
                            value = input,
                            onValueChange = { input = it },
                            placeholder = {
                                val placeholderText = when {
                                    target != null -> "Ask about this ${target.noun}…"
                                    planGoalId != null && normalizedFocusWorkoutId != null -> "Ask to edit this workout…"
                                    planGoalId != null -> "Ask to adjust this plan or draft a new one…"
                                    else -> "Ask about this training…"
                                }
                                Text(placeholderText)
                            },
                            modifier = Modifier.weight(1f),
                            maxLines = 4,
                            keyboardOptions = KeyboardOptions.Default,
                            enabled = !offline && !streaming && (activityId == null || target != null) && (planGoalId == null || planGoal != null),
                            colors = TextFieldDefaults.colors(
                                focusedContainerColor = Color.Transparent,
                                unfocusedContainerColor = Color.Transparent,
                                disabledContainerColor = Color.Transparent,
                                focusedIndicatorColor = Color.Transparent,
                                unfocusedIndicatorColor = Color.Transparent,
                                disabledIndicatorColor = Color.Transparent,
                            ),
                        )
                        Spacer(Modifier.width(4.dp))
                        if (streaming) {
                            FilledIconButton(
                                onClick = { container.aiCoach.cancelStreaming() },
                                colors = IconButtonDefaults.filledIconButtonColors(
                                    containerColor = MaterialTheme.colorScheme.errorContainer,
                                    contentColor = MaterialTheme.colorScheme.onErrorContainer,
                                ),
                            ) {
                                Icon(Icons.Outlined.Stop, contentDescription = "Stop generating")
                            }
                        } else {
                            FilledIconButton(
                                onClick = {
                                    val id = sessionId ?: return@FilledIconButton
                                    val prompt = input.trim()
                                    if (prompt.isEmpty()) return@FilledIconButton
                                    input = ""
                                    dispatchPrompt(id, prompt)
                                },
                                enabled = !offline && input.isNotBlank() && sessionId != null,
                            ) {
                                Icon(Icons.AutoMirrored.Outlined.Send, contentDescription = "Send")
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ModeAndModelBar(
    mode: String,
    onModeChange: (String) -> Unit,
    availableModels: List<AvailableModelDto>,
    selectedModelId: String?,
    onSelectModel: (String?) -> Unit,
    showModelMenu: Boolean,
    onShowModelMenu: (Boolean) -> Unit,
    enabled: Boolean,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 2.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        FilterChip(
            selected = mode == "fast",
            onClick = { onModeChange("fast") },
            enabled = enabled,
            label = { Text("Fast", style = MaterialTheme.typography.labelMedium) },
            leadingIcon = { Icon(Icons.Outlined.Bolt, contentDescription = null, modifier = Modifier.size(16.dp)) },
        )
        FilterChip(
            selected = mode == "deep",
            onClick = { onModeChange("deep") },
            enabled = enabled,
            label = { Text("Deep", style = MaterialTheme.typography.labelMedium) },
            leadingIcon = { Icon(Icons.Outlined.Psychology, contentDescription = null, modifier = Modifier.size(16.dp)) },
        )
        if (availableModels.isNotEmpty()) {
            Box {
                val activeLabel = availableModels.firstOrNull { it.id == selectedModelId }?.label ?: "Auto"
                FilterChip(
                    selected = selectedModelId != null,
                    onClick = { onShowModelMenu(true) },
                    enabled = enabled,
                    label = {
                        Text(
                            activeLabel,
                            style = MaterialTheme.typography.labelMedium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    },
                    leadingIcon = { Icon(Icons.Outlined.Tune, contentDescription = null, modifier = Modifier.size(16.dp)) },
                )
                DropdownMenu(
                    expanded = showModelMenu,
                    onDismissRequest = { onShowModelMenu(false) },
                ) {
                    DropdownMenuItem(
                        text = { Text("Auto (mode default)") },
                        onClick = {
                            onSelectModel(null)
                            onShowModelMenu(false)
                        },
                    )
                    availableModels.forEach { m ->
                        DropdownMenuItem(
                            text = {
                                Text(
                                    m.label,
                                    fontWeight = if (m.id == selectedModelId) FontWeight.SemiBold else FontWeight.Normal,
                                )
                            },
                            onClick = {
                                onSelectModel(m.id)
                                onShowModelMenu(false)
                            },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun LiveStreamingStatus(
    toolStatuses: List<CoachToolStatus>,
    thinkingText: String?,
) {
    val sem = LocalRunFlowColors.current
    Column(verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
        toolStatuses.forEach { tool ->
            Surface(
                shape = MaterialTheme.shapes.small,
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    when (tool.status) {
                        "done" -> Icon(
                            Icons.Outlined.CheckCircle,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                            tint = sem.good,
                        )
                        "error" -> Icon(
                            Icons.Outlined.ErrorOutline,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                            tint = MaterialTheme.colorScheme.error,
                        )
                        else -> CircularProgressIndicator(
                            modifier = Modifier.size(14.dp),
                            strokeWidth = 2.dp,
                            color = MaterialTheme.colorScheme.primary,
                        )
                    }
                    Text(
                        tool.label,
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        if (!thinkingText.isNullOrBlank()) {
            Surface(
                shape = MaterialTheme.shapes.small,
                color = MaterialTheme.colorScheme.surfaceContainerLow,
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Icon(
                        Icons.Outlined.AutoAwesome,
                        contentDescription = null,
                        modifier = Modifier.size(14.dp),
                        tint = MaterialTheme.colorScheme.primary,
                    )
                    Text(
                        thinkingText.trim(),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

@Composable
private fun ErrorRetryBanner(
    message: String,
    failedPrompt: String?,
    onRetry: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.errorContainer,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                message,
                modifier = Modifier.weight(1f),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onErrorContainer,
            )
            if (!failedPrompt.isNullOrBlank()) {
                TextButton(onClick = { onRetry(failedPrompt) }) {
                    Icon(
                        Icons.Outlined.Refresh,
                        contentDescription = null,
                        modifier = Modifier.size(16.dp),
                        tint = MaterialTheme.colorScheme.onErrorContainer,
                    )
                    Spacer(Modifier.width(4.dp))
                    Text("Retry", color = MaterialTheme.colorScheme.onErrorContainer)
                }
            }
            IconButton(onClick = onDismiss) {
                Icon(
                    Icons.Outlined.Close,
                    contentDescription = "Dismiss error",
                    modifier = Modifier.size(18.dp),
                    tint = MaterialTheme.colorScheme.onErrorContainer,
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SessionSwitcherSheet(
    sessions: List<ChatSessionDto>,
    activeSessionId: String?,
    onDismiss: () -> Unit,
    onSelect: (ChatSessionDto) -> Unit,
    onDelete: (ChatSessionDto) -> Unit,
    onNewChat: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheetState) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Coach Conversations", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                TextButton(onClick = onNewChat) {
                    Icon(Icons.Outlined.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("New chat")
                }
            }
            HorizontalDivider()
            if (sessions.isEmpty()) {
                Text(
                    "No previous conversations yet.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(vertical = 16.dp),
                )
            } else {
                LazyColumn(
                    modifier = Modifier.fillMaxWidth().height(320.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    items(sessions, key = { it.id }) { s ->
                        val isActive = s.id == activeSessionId
                        Surface(
                            onClick = { onSelect(s) },
                            shape = MaterialTheme.shapes.medium,
                            color = if (isActive) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerLow,
                            border = if (isActive) BorderStroke(1.dp, MaterialTheme.colorScheme.primary) else null,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(
                                        s.title?.takeIf { it.isNotBlank() } ?: "Coaching session",
                                        style = MaterialTheme.typography.bodyMedium,
                                        fontWeight = if (isActive) FontWeight.SemiBold else FontWeight.Normal,
                                        color = if (isActive) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurface,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    val stamp = (s.updatedAt ?: s.createdAt)?.take(10).orEmpty()
                                    if (stamp.isNotBlank()) {
                                        Text(
                                            stamp,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = if (isActive) MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.75f)
                                            else MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                }
                                IconButton(onClick = { onDelete(s) }) {
                                    Icon(
                                        Icons.Outlined.DeleteOutline,
                                        contentDescription = "Delete conversation",
                                        tint = if (isActive) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun MessageBubble(
    m: ChatMessageEntity,
    serverBaseUrl: String,
    onApplyPlanChange: suspend (goalId: String, operations: kotlinx.serialization.json.JsonArray, expectedPlanRevision: Int, proposalHash: String) -> com.runflow2.app.data.ai.PlanChangeActionResult,
    onUndoPlanChange: suspend (goalId: String, receiptId: String) -> com.runflow2.app.data.ai.PlanChangeActionResult,
    onPlanChanged: () -> Unit,
    onCreatePlan: () -> Unit = {},
) {
    val isUser = m.role == "user"
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = if (isUser) Arrangement.End else Arrangement.Start,
    ) {
        val shown = m.content.ifBlank { if (m.cardsJson != null) "" else "…" }
        Box(
            Modifier
                .widthIn(max = 348.dp)
                .clip(
                    RoundedCornerShape(
                        topStart = 16.dp,
                        topEnd = 16.dp,
                        bottomStart = if (isUser) 16.dp else 4.dp,
                        bottomEnd = if (isUser) 4.dp else 16.dp,
                    )
                )
                .background(
                    if (isUser) MaterialTheme.colorScheme.primaryContainer
                    else MaterialTheme.colorScheme.surfaceContainerLow
                )
                .padding(horizontal = 14.dp, vertical = 10.dp),
        ) {
            if (isUser) {
                Text(
                    shown,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onPrimaryContainer,
                )
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (!m.cardsJson.isNullOrBlank()) {
                        CoachVisualCards(
                            cardsJson = m.cardsJson,
                            serverBaseUrl = serverBaseUrl,
                            onApplyPlanChange = onApplyPlanChange,
                            onUndoPlanChange = onUndoPlanChange,
                            onPlanChanged = onPlanChanged,
                            onCreatePlan = onCreatePlan,
                        )
                    }
                    if (shown.isNotBlank()) {
                        MarkdownText(
                            markdown = shown,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun EmptyConversation(
    modifier: Modifier = Modifier,
    offlineNote: Boolean,
    aboutNoun: String? = null,
    isPlanStudio: Boolean = false,
    hasFocusWorkout: Boolean = false,
) {
    Column(
        modifier.padding(horizontal = 32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            when {
                aboutNoun != null -> "Ask about this $aboutNoun"
                isPlanStudio && hasFocusWorkout -> "Edit this workout with AI"
                isPlanStudio -> "AI Plan Studio"
                else -> "Ask anything about your training"
            },
            style = MaterialTheme.typography.titleMedium,
        )
        Text(
            when {
                offlineNote -> "Offline — your conversation will load once you're connected again."
                aboutNoun != null ->
                    "Pacing, effort, how it fit the plan — the coach sees this $aboutNoun's full data."
                isPlanStudio && hasFocusWorkout ->
                    "Adjust intervals, targets, description, or reschedule this workout."
                isPlanStudio ->
                    "Add or edit workouts, tweak upcoming weeks, or brainstorm a new plan."
                else -> "Race strategy, pacing, recovery, plan tweaks — your coach knows your training data."
            },
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun SignInPlaceholder(
    onConfigureLocalKey: () -> Unit,
    onLogin: () -> Unit,
) {
    Column(
        Modifier
            .fillMaxSize()
            .padding(32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
    ) {
        Text("Set up AI Coach", style = MaterialTheme.typography.titleMedium)
        Text(
            "Add your own OpenAI, Google Gemini, Anthropic Claude, or compatible API key to chat on-device without a server — or connect an optional self-hosted RunFlow server.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        androidx.compose.material3.Button(onClick = onConfigureLocalKey) {
            Text("Add local API key")
        }
        TextButton(onClick = onLogin) {
            Text("Connect self-hosted server")
        }
    }
}

/** Backend routing outcome for Plan Studio sessions. */
internal enum class CoachBackendMode { SERVER, LOCAL_BYOK, UNAVAILABLE }

internal fun resolvePlanStudioBackend(
    goalIsLocalOnly: Boolean,
    goalIsDemo: Boolean,
    workoutBelongsToGoal: Boolean,
    serverReady: Boolean,
    localByokConfigured: Boolean,
): CoachBackendMode = when {
    goalIsDemo || !workoutBelongsToGoal -> CoachBackendMode.UNAVAILABLE
    !goalIsLocalOnly && serverReady -> CoachBackendMode.SERVER
    localByokConfigured -> CoachBackendMode.LOCAL_BYOK
    else -> CoachBackendMode.UNAVAILABLE
}

internal fun formatServerPlanStudioPrompt(
    prompt: String,
    planGoalId: String?,
    focusWorkoutId: String?,
): String = when {
    planGoalId != null && !focusWorkoutId.isNullOrBlank() ->
        "[Plan Studio · goalId:$planGoalId · workoutId:$focusWorkoutId] $prompt"
    planGoalId != null ->
        "[Plan Studio · goalId:$planGoalId] $prompt"
    else -> prompt
}

/** Activity-thread target resolved from the local row (see [AiCoachScreen]). */
private data class ChatTarget(val serverId: String, val name: String, val noun: String, val isLocal: Boolean)

/** Best-effort offline fallback: reuse the last session id from settings. */
private suspend fun tryOfflineSession(container: AppContainer): String? =
    container.settings.settingsOnce().aiSessionId.takeIf { it.isNotBlank() }
