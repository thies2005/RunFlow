package com.runflow2.app.ui.screens

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.ArrowForward
import androidx.compose.material.icons.automirrored.outlined.Undo
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.CalendarMonth
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.CloudUpload
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.DirectionsRun
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.EmojiEvents
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material.icons.outlined.Speed
import androidx.compose.material.icons.outlined.Timer
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.ExposedDropdownMenuAnchorType
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.TextButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.runflow2.app.AppContainer
import com.runflow2.app.core.math.VdotMath
import com.runflow2.app.core.util.DistanceUnit
import com.runflow2.app.core.export.PlanFitExporter
import com.runflow2.app.core.util.Format
import com.runflow2.app.data.parsePlanDate
import com.runflow2.app.data.hasVerifiedDate
import com.runflow2.app.data.raceDay
import com.runflow2.app.data.scheduledDay
import com.runflow2.app.data.db.GoalEntity
import com.runflow2.app.data.db.WorkoutEntity
import com.runflow2.app.data.repo.AppSettings
import com.runflow2.app.data.repo.WorkoutMoveChoice
import com.runflow2.app.data.repo.WorkoutMoveResult
import com.runflow2.app.data.repo.WorkoutMoveState
import com.runflow2.app.data.repo.raceType
import com.runflow2.app.data.sync.SyncManager
import com.runflow2.app.domain.model.PlanPhase
import com.runflow2.app.domain.model.WorkoutType
import com.runflow2.app.domain.person.Personalization
import com.runflow2.app.domain.plan.ComplianceCalculator.displaySummary
import com.runflow2.app.domain.plan.ComplianceCalculator
import com.runflow2.app.domain.plan.vdotFromThresholdPaceSecPerKm
import com.runflow2.app.ui.components.InfoChip
import com.runflow2.app.ui.components.WorkoutVisuals
import kotlinx.coroutines.launch
import kotlin.math.roundToInt
import java.time.DayOfWeek
import java.time.Instant
import com.runflow2.app.ui.theme.semanticColors
import java.time.LocalDate
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit
import androidx.compose.foundation.layout.imePadding

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun PlanScreen(
    container: AppContainer,
    onCreatePlan: () -> Unit,
    onOpenActivity: (String) -> Unit,
    onStartWorkout: (String) -> Unit = {},
    onEditIntervals: (String) -> Unit = {},
    onOpenPlanCoach: (goalId: String, workoutId: String?) -> Unit = { _, _ -> },
) {
    val settings by container.settings.settings.collectAsStateWithLifecycle(initialValue = AppSettings())
    val auth by container.authStore.state.collectAsStateWithLifecycle()
    val unit = if (settings.useImperial) DistanceUnit.IMPERIAL else DistanceUnit.METRIC
    val scope = rememberCoroutineScope()
    val today = rememberPlanToday()
    val snackbar = remember { SnackbarHostState() }

    val goal by container.repository.activeGoal.collectAsStateWithLifecycle(initialValue = null)
    val profile by container.repository.profile.collectAsStateWithLifecycle(initialValue = null)
    val activeVdot = goal?.vdotAtCreation
        ?: profile?.let { vdotFromThresholdPaceSecPerKm(it.thresholdPaceSecPerKm.toDouble()) }
        ?: 45.0
    val workouts = goal?.let { g ->
        remember(container, g.id) { container.repository.workoutsForGoal(g.id) }
            .collectAsStateWithLifecycle(initialValue = emptyList()).value
    } ?: emptyList()
    // Undo depth: enabled as soon as one pre-edit snapshot exists for the goal.
    val undoCount = goal?.let { g ->
        remember(container, g.id) { container.repository.snapshotCountForGoal(g.id) }
            .collectAsStateWithLifecycle(initialValue = 0).value
    } ?: 0
    val moveStates = goal?.let { g ->
        remember(g.id, container) { container.repository.workoutMoveStates(g.id) }
            .collectAsStateWithLifecycle(initialValue = emptyList()).value
    }.orEmpty()
    // Edits of this plan the server set aside because it requires
    // revision-checked edits (HTTP 428); listed so they are not lost from view.
    val revisionRequired = goal?.let { g ->
        remember(g.id, container) { container.repository.revisionRequiredEdits(g.id) }
            .collectAsStateWithLifecycle(initialValue = emptyList()).value
    }.orEmpty()
    val localPendingCount = remember(workouts, auth.loggedIn, goal?.isLocalOnly, settings.uploadPlansEnabled) {
        if (auth.loggedIn && goal?.isLocalOnly != true && !settings.uploadPlansEnabled) {
            workouts.count { it.dirty }
        } else 0
    }

    var selectedWorkoutId by rememberSaveable { mutableStateOf<String?>(null) }
    var moveWorkoutId by rememberSaveable { mutableStateOf<String?>(null) }
    var confirmDateWorkoutId by rememberSaveable { mutableStateOf<String?>(null) }
    var reviewMoveId by rememberSaveable { mutableStateOf<Long?>(null) }
    var showCompleteSheetForWorkout by remember { mutableStateOf<WorkoutEntity?>(null) }
    var showRaceResult by remember { mutableStateOf(false) }
    var showAddWorkout by remember { mutableStateOf(false) }
    var showPlanMenu by remember { mutableStateOf(false) }
    var showDeletePlan by remember { mutableStateOf(false) }
    var deleteConfirmWorkout by remember { mutableStateOf<WorkoutEntity?>(null) }
    var intervalsConnected by remember { mutableStateOf(false) }
    var pushingToIntervals by remember { mutableStateOf(false) }
    var pushedToIntervalsIds by remember { mutableStateOf<Set<String>>(emptySet()) }

    LaunchedEffect(container) {
        intervalsConnected = runCatching { container.intervalsBridge.status().connected }.getOrDefault(false)
        pushedToIntervalsIds = runCatching { container.intervalsBridge.pushedWorkoutIds() }.getOrDefault(emptySet())
    }
    LaunchedEffect(selectedWorkoutId) {
        if (selectedWorkoutId != null) {
            pushedToIntervalsIds = runCatching { container.intervalsBridge.pushedWorkoutIds() }.getOrDefault(emptySet())
        }
    }

    val listState = rememberLazyListState()
    val grouped = remember(workouts) {
        workouts.groupBy { it.scheduledDay().with(DayOfWeek.MONDAY) }
            .mapValues { (_, list) -> list.sortedWith(compareBy({ it.scheduledDay() }, { it.sortIndex }, { it.id })) }
            .toSortedMap()
    }
    var hasScrolledToCurrentWeek by remember(goal?.id) { mutableStateOf(false) }
    LaunchedEffect(goal?.id, grouped.size, moveStates.size, revisionRequired.size) {
        if (goal != null && grouped.isNotEmpty() && !hasScrolledToCurrentWeek) {
            val currentMonday = today.with(DayOfWeek.MONDAY)
            val targetMonday = grouped.keys.firstOrNull { !it.isBefore(currentMonday) } ?: grouped.keys.lastOrNull()
            if (targetMonday != null) {
                val baseHeaderCount = 2 + moveStates.size + revisionRequired.size + if (localPendingCount > 0) 1 else 0
                var targetIndex = baseHeaderCount
                for ((weekMonday, weekWorkouts) in grouped) {
                    if (weekMonday == targetMonday) break
                    targetIndex += 1 + weekWorkouts.size
                }
                if (targetIndex > baseHeaderCount) {
                    listState.scrollToItem(targetIndex)
                }
                hasScrolledToCurrentWeek = true
            }
        }
    }

    val activities by container.repository.activities.collectAsStateWithLifecycle(initialValue = emptyList())
    val activitiesById = remember(activities) {
        buildMap {
            activities.forEach {
                put(it.id, it)
                it.serverId?.let { s -> put(s, it) }
            }
        }
    }
    val activitiesByWeek = remember(activities) {
        activities.groupBy { Format.localDate(it.startDate).with(DayOfWeek.MONDAY) }
    }
    val loadMetric = when (settings.primaryLoadMetric.uppercase()) {
        "TRIMP" -> "TRIMP"
        "DUAL" -> "TSS"
        else -> "TSS"
    }

    val scrollBehavior = TopAppBarDefaults.pinnedScrollBehavior()

    fun undoMove(goalId: String, workoutId: String, snapshotId: Long) {
        scope.launch {
            when (val undone = container.repository.undoWorkoutMove(goalId, workoutId, snapshotId)) {
                is WorkoutMoveResult.Saved -> snackbar.showSnackbar(if (undone.pending) "Undo waiting to sync" else "Move undone")
                is WorkoutMoveResult.Blocked -> snackbar.showSnackbar(undone.message)
                WorkoutMoveResult.NoChange -> Unit
            }
        }
    }

    fun moveWorkout(workout: WorkoutEntity, date: LocalDate) {
        selectedWorkoutId = null
        moveWorkoutId = null
        scope.launch {
            when (val moved = container.repository.moveWorkout(workout.id, date)) {
                is WorkoutMoveResult.Saved -> {
                    val notice = if (moved.pending) "Moved on this device · Waiting to sync" else "Workout moved"
                    if (snackbar.showSnackbar(notice, actionLabel = "Undo", withDismissAction = true) == SnackbarResult.ActionPerformed) {
                        undoMove(workout.goalId, workout.id, moved.snapshotId)
                    }
                }
                is WorkoutMoveResult.Blocked -> snackbar.showSnackbar(moved.message)
                WorkoutMoveResult.NoChange -> Unit
            }
        }
    }

    /** A legacy date is confirmed with the day the user picks; a Move unlocks once it is. */
    fun confirmWorkoutDate(workout: WorkoutEntity, date: LocalDate) {
        selectedWorkoutId = null
        confirmDateWorkoutId = null
        scope.launch {
            when (val confirmed = container.repository.confirmWorkoutDate(workout.id, date)) {
                is WorkoutMoveResult.Saved -> {
                    if (snackbar.showSnackbar("Date confirmed", actionLabel = "Undo", withDismissAction = true) == SnackbarResult.ActionPerformed) {
                        undoMove(workout.goalId, workout.id, confirmed.snapshotId)
                    }
                }
                is WorkoutMoveResult.Blocked -> snackbar.showSnackbar(confirmed.message)
                WorkoutMoveResult.NoChange -> Unit
            }
        }
    }

    Scaffold(
        modifier = Modifier.nestedScroll(scrollBehavior.nestedScrollConnection),
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            TopAppBar(
                title = { Text("Training Plan", fontWeight = FontWeight.SemiBold) },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.background,
                    scrolledContainerColor = MaterialTheme.colorScheme.surfaceContainer,
                ),
                scrollBehavior = scrollBehavior,
                actions = {
                    if (goal != null) {
                        val activeGoal = goal!!
                        if (!activeGoal.isDemo) {
                            IconButton(onClick = { onOpenPlanCoach(activeGoal.id, null) }) {
                                Icon(Icons.Outlined.AutoAwesome, contentDescription = "AI Plan Chat")
                            }
                        }
                        IconButton(onClick = onCreatePlan) {
                            Icon(Icons.Outlined.Add, contentDescription = "New plan")
                        }
                        Box {
                            IconButton(onClick = { showPlanMenu = true }) {
                                Icon(Icons.Outlined.MoreVert, contentDescription = "Plan options")
                            }
                            DropdownMenu(
                                expanded = showPlanMenu,
                                onDismissRequest = { showPlanMenu = false },
                            ) {
                                DropdownMenuItem(
                                    text = { Text("Delete plan", color = MaterialTheme.colorScheme.error) },
                                    leadingIcon = {
                                        Icon(
                                            Icons.Outlined.Delete,
                                            contentDescription = null,
                                            tint = MaterialTheme.colorScheme.error,
                                        )
                                    },
                                    onClick = {
                                        showPlanMenu = false
                                        showDeletePlan = true
                                    },
                                )
                            }
                        }
                    }
                },
            )
        },
    ) { padding ->
        if (goal == null) {
            EmptyPlanState(Modifier.padding(padding), onCreatePlan)
        } else {
            val g = goal!!
            LazyColumn(
                state = listState,
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                item {
                    val blockCompliance = remember(workouts, activitiesById, today) {
                        val currentWeekMonday = today.with(DayOfWeek.MONDAY)
                        val blockStart = currentWeekMonday.minusWeeks(3)
                        val blockEnd = currentWeekMonday.plusDays(6)
                        val blockWorkouts = workouts.filter {
                            val d = it.scheduledDay()
                            !d.isBefore(blockStart) && !d.isAfter(blockEnd)
                        }.ifEmpty { workouts.take(28) }
                        if (blockWorkouts.isNotEmpty()) {
                            ComplianceCalculator.calculateWeeklyCompliance(blockWorkouts, activitiesById, today)
                        } else null
                    }

                    GoalHeaderCard(
                        goalName = g.name,
                        raceLabel = g.raceType().label,
                        raceDate = g.raceDay(),
                        daysToGo = ChronoUnit.DAYS.between(today, g.raceDay()),
                        done = workouts.count { it.isCompleted },
                        total = workouts.size,
                        weeklyKm = g.weeklyKmGoal,
                        targetTime = g.targetTimeSec,
                        unit = unit,
                        onRecordResult = { showRaceResult = true },
                        blockCompliance = blockCompliance,
                        loadMetric = loadMetric,
                    )
                }

                item {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        TextButton(onClick = { showAddWorkout = true }, modifier = Modifier.weight(1f)) {
                            Icon(Icons.Outlined.Add, null)
                            Spacer(Modifier.width(6.dp))
                            Text("Add workout")
                        }
                        // Local undo of the last plan edit (restore of the
                        // newest snapshot; each tap steps one edit further
                        // back). No redo — deviation vs web, see task notes.
                        TextButton(
                            onClick = {
                                scope.launch {
                                    val undone = container.repository.undoLastEdit(g.id)
                                    Toast.makeText(
                                        container.appContext,
                                        if (undone) "Edit undone" else "Nothing left to undo",
                                        Toast.LENGTH_SHORT,
                                    ).show()
                                }
                            },
                            enabled = undoCount > 0,
                            modifier = Modifier.weight(1f),
                        ) {
                            Icon(Icons.AutoMirrored.Outlined.Undo, null)
                            Spacer(Modifier.width(6.dp))
                            Text("Undo")
                        }
                    }
                }

                moveStates.forEach { state ->
                    item(key = "move_${state.snapshotId}") {
                        when (state) {
                            is WorkoutMoveState.Pending -> ListItem(
                                headlineContent = { Text(if (state.undo) "Undo waiting to sync" else "Workout move waiting to sync") },
                                supportingContent = { Text(formatMoveDate(state.intendedDate)) },
                                trailingContent = {
                                    if (!state.undo) {
                                        TextButton(onClick = { undoMove(g.id, state.workoutId, state.snapshotId) }) {
                                            Text("Undo")
                                        }
                                    }
                                },
                            )
                            is WorkoutMoveState.Review -> ListItem(
                                headlineContent = { Text("Workout date changed on the server") },
                                trailingContent = {
                                    TextButton(onClick = { reviewMoveId = state.snapshotId }) { Text("Review") }
                                },
                            )
                            is WorkoutMoveState.Failed -> ListItem(
                                headlineContent = { Text("Workout move could not sync") },
                                supportingContent = { Text(state.message) },
                                trailingContent = {
                                    TextButton(onClick = { scope.launch { container.repository.dismissFailedWorkoutMove(state.workoutId) } }) {
                                        Text("Dismiss")
                                    }
                                },
                            )
                        }
                    }
                }

                revisionRequired.forEach { edit ->
                    item(key = "revision_required_${edit.rowId}") {
                        ListItem(
                            headlineContent = { Text("${edit.action} needs review") },
                            supportingContent = {
                                Text("${edit.subject} · ${SyncManager.REVISION_REQUIRED_MESSAGE} Your edit is kept on this device.")
                            },
                        )
                    }
                }

                if (localPendingCount > 0) {
                    item(key = "local_pending_sync_banner") {
                        Card(
                            shape = RoundedCornerShape(14.dp),
                            colors = CardDefaults.cardColors(
                                containerColor = MaterialTheme.colorScheme.secondaryContainer,
                                contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                            ),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            val label = if (localPendingCount == 1) "1 workout edit" else "$localPendingCount workout edits"
                            Text(
                                "$label saved locally — enable Plan & workout sync in Settings to upload.",
                                style = MaterialTheme.typography.bodySmall,
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                            )
                        }
                    }
                }

                val firstWeek = grouped.keys.firstOrNull()
                grouped.forEach { (weekMonday, weekWorkouts) ->
                    item(key = "week_$weekMonday") {
                        val phase = weekWorkouts.firstOrNull()
                            ?.let { runCatching { PlanPhase.valueOf(it.phase) }.getOrNull() }
                        val weekCompliance = ComplianceCalculator.calculateWeeklyCompliance(
                            weekWorkouts,
                            activitiesById,
                            today,
                        )
                        WeekHeader(
                            weekNumber = if (firstWeek != null)
                                ChronoUnit.WEEKS.between(firstWeek, weekMonday).toInt() + 1 else 1,
                            phase = phase,
                            recorded = ComplianceCalculator.recordedTotals(
                                activitiesByWeek[weekMonday].orEmpty(), useTrimp = loadMetric == "TRIMP",
                            ),
                            unit = unit,
                            isCurrent = weekMonday == today.with(DayOfWeek.MONDAY),
                            compliance = weekCompliance,
                            loadMetric = loadMetric,
                        )
                    }
                    weekWorkouts.forEach { w ->
                        item(key = w.id) {
                            WorkoutCard(
                                workout = w,
                                today = today,
                                unit = unit,
                                onClick = { selectedWorkoutId = w.id },
                                onEditIntervals = { onEditIntervals(w.id) },
                                showLocalPendingBadge = auth.loggedIn && g.isLocalOnly != true && !settings.uploadPlansEnabled && w.dirty,
                            )
                        }
                    }
                }
                item { Spacer(Modifier.height(24.dp)) }
            }
        }
    }

    // ---- workout action sheet ----
    workouts.firstOrNull { it.id == selectedWorkoutId }?.let { liveWorkout ->
        val revisioned = goal?.let { it.isLocalOnly || it.revisionedMoveAvailable } == true
        val waiting = moveStates.any { it.workoutId == liveWorkout.id }
        val legacyShift = goal?.requireWorkoutRevisions == false && !revisioned
        // The server refuses every revisionless workout write on a plan that
        // requires revisions (HTTP 428); only the revisioned Move is supported
        // there. The other edits say so now instead of failing later in sync.
        val revisionlessWritesBlocked = goal?.requireWorkoutRevisions == true && goal?.isLocalOnly != true
        // The day shown is this device's reading of legacy millis recorded in
        // an unknown zone. It is confirmed once, as it stands, before anything
        // moves — never shifted a day at a time from a guess.
        val unconfirmedDate = goal?.isLocalOnly == true && !liveWorkout.hasVerifiedDate
        ModalBottomSheet(onDismissRequest = { selectedWorkoutId = null }) {
            WorkoutActionSheet(
                workspaceStorageKey = container.workspace.storageKey,
                workout = liveWorkout,
                unit = unit,
                ftpWatts = settings.ftpWatts,
                vdot = activeVdot,
                onStart = {
                    selectedWorkoutId = null
                    onStartWorkout(liveWorkout.id)
                },
                onComplete = {
                    val target = liveWorkout
                    selectedWorkoutId = null
                    showCompleteSheetForWorkout = target
                },
                onUncomplete = {
                    scope.launch { container.repository.uncompleteWorkout(liveWorkout.id) }
                    selectedWorkoutId = null
                },
                onLinkActivity = {
                    val target = liveWorkout
                    selectedWorkoutId = null
                    showCompleteSheetForWorkout = target
                },
                onPickDate = when {
                    waiting -> null
                    unconfirmedDate -> ({
                        selectedWorkoutId = null
                        confirmDateWorkoutId = liveWorkout.id
                    })
                    revisioned -> ({
                        selectedWorkoutId = null
                        moveWorkoutId = liveWorkout.id
                    })
                    else -> null
                },
                onShift = when {
                    waiting || unconfirmedDate -> null
                    revisioned -> { days -> moveWorkout(liveWorkout, liveWorkout.scheduledDay().plusDays(days.toLong())) }
                    legacyShift -> { days -> scope.launch { container.repository.shiftWorkoutDate(liveWorkout.id, days) } }
                    else -> null
                },
                onDelete = {
                    deleteConfirmWorkout = liveWorkout
                    selectedWorkoutId = null
                },
                onSaveEdit = { updated ->
                    scope.launch { container.repository.saveWorkout(updated) }
                    selectedWorkoutId = null
                },
                onEditIntervals = {
                    selectedWorkoutId = null
                    onEditIntervals(liveWorkout.id)
                },
                onEditWithAi = if (!liveWorkout.isDemo) {
                    {
                        selectedWorkoutId = null
                        onOpenPlanCoach(liveWorkout.goalId, liveWorkout.id)
                    }
                } else null,
                intervalsConnected = intervalsConnected,
                alreadyPushedToIntervals = liveWorkout.id in pushedToIntervalsIds,
                pushingToIntervals = pushingToIntervals,
                onPushToIntervals = {
                    if (!pushingToIntervals) {
                        pushingToIntervals = true
                        scope.launch {
                            val res = runCatching { container.runWorkspaceTask { container.intervalsBridge.pushSingleWorkout(liveWorkout) } }
                            pushingToIntervals = false
                            res.onSuccess { resp ->
                                if (resp.failed == 0) {
                                    pushedToIntervalsIds = pushedToIntervalsIds + liveWorkout.id
                                }
                                val msg = when {
                                    resp.failed > 0 -> "Intervals.icu push failed (${resp.failed} failed)"
                                    resp.alreadyPushed && resp.pushed > 0 -> "Updated in Intervals.icu (already pushed)"
                                    resp.alreadyPushed || resp.pushed == 0 -> "Already pushed to Intervals.icu"
                                    else -> "Pushed to Intervals.icu"
                                }
                                Toast.makeText(container.appContext, msg, Toast.LENGTH_LONG).show()
                                selectedWorkoutId = null
                            }.onFailure { err ->
                                if (err is kotlinx.coroutines.CancellationException) throw err
                                Toast.makeText(
                                    container.appContext,
                                    "Intervals.icu push failed: ${err.message ?: "unknown error"}",
                                    Toast.LENGTH_LONG,
                                ).show()
                            }
                        }
                    }
                },
                revisionlessWritesBlocked = revisionlessWritesBlocked,
                dateNeedsConfirmation = unconfirmedDate,
            )
        }
    }

    deleteConfirmWorkout?.let { target ->
        val label = target.customName?.takeIf { it.isNotBlank() }
            ?: runCatching { WorkoutType.valueOf(target.workoutType).label }.getOrDefault(target.workoutType)
        AlertDialog(
            onDismissRequest = { deleteConfirmWorkout = null },
            title = { Text("Delete workout?") },
            text = { Text("Remove \"$label\" from your training plan?") },
            confirmButton = {
                TextButton(
                    onClick = {
                        deleteConfirmWorkout = null
                        scope.launch { container.repository.deleteWorkout(target.id) }
                    },
                ) {
                    Text("Delete", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { deleteConfirmWorkout = null }) { Text("Cancel") }
            },
        )
    }

    workouts.firstOrNull { it.id == moveWorkoutId }?.let { workout ->
        WorkoutDatePickerDialog(
            initialDate = workout.scheduledDay(),
            confirmLabel = "Move",
            onDismissRequest = { moveWorkoutId = null },
            onConfirm = { moveWorkout(workout, it) },
        )
    }

    workouts.firstOrNull { it.id == confirmDateWorkoutId }?.let { workout ->
        WorkoutDatePickerDialog(
            initialDate = workout.scheduledDay(),
            confirmLabel = "Confirm date",
            onDismissRequest = { confirmDateWorkoutId = null },
            onConfirm = { confirmWorkoutDate(workout, it) },
        )
    }

    moveStates.filterIsInstance<WorkoutMoveState.Review>().firstOrNull { it.snapshotId == reviewMoveId }?.conflict?.let { conflict ->
        fun resolve(choice: WorkoutMoveChoice) {
            reviewMoveId = null
            scope.launch {
                when (val result = container.repository.resolveWorkoutMoveConflict(conflict, choice)) {
                    is WorkoutMoveResult.Saved -> if (result.pending) snackbar.showSnackbar("Workout move waiting to sync") else Unit
                    is WorkoutMoveResult.Blocked -> snackbar.showSnackbar(result.message)
                    WorkoutMoveResult.NoChange -> Unit
                }
            }
        }
        AlertDialog(
            onDismissRequest = { reviewMoveId = null },
            title = { Text("Review workout date") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Server date · ${formatMoveDate(conflict.canonical.scheduledDate)}")
                    Text("Your date · ${formatMoveDate(conflict.intendedDate)}")
                }
            },
            dismissButton = {
                TextButton(onClick = { resolve(WorkoutMoveChoice.KEEP_SERVER) }) { Text("Keep server date") }
            },
            confirmButton = {
                TextButton(onClick = { resolve(WorkoutMoveChoice.REVIEW_AND_APPLY) }) { Text("Apply my date") }
            },
        )
    }

    // ---- complete / link workout sheet ----
    showCompleteSheetForWorkout?.let { target ->
        val liveTarget = workouts.firstOrNull { it.id == target.id } ?: target
        CompleteWorkoutSheet(
            workout = liveTarget,
            container = container,
            onDismiss = { showCompleteSheetForWorkout = null },
        )
    }

    // ---- add workout dialog ----
    if (showAddWorkout && goal != null) {
        AddWorkoutDialog(
            goal = goal!!,
            workouts = workouts,
            container = container,
            onDismiss = { showAddWorkout = false },
        )
    }

    // ---- race result dialog ----
    if (showRaceResult && goal != null) {
        RaceResultDialog(
            goal = goal!!,
            container = container,
            onDismiss = { showRaceResult = false },
        )
    }

    // ---- delete plan confirmation ----
    if (showDeletePlan && goal != null) {
        val g = goal!!
        AlertDialog(
            onDismissRequest = { showDeletePlan = false },
            title = { Text("Delete plan?") },
            text = {
                Text("\"${g.name}\" and all ${g.planWeeks} weeks of workouts will be removed.")
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        showDeletePlan = false
                        scope.launch {
                            container.repository.deleteGoalWithWorkouts(g.id)
                            Toast.makeText(
                                container.appContext,
                                "Plan deleted",
                                Toast.LENGTH_SHORT,
                            ).show()
                        }
                    },
                ) { Text("Delete plan", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { showDeletePlan = false }) { Text("Cancel") } },
        )
    }
}

private fun formatMoveDate(date: String): String = parsePlanDate(date)?.let(Format::dateWithYear) ?: "Date unavailable"

@Composable
private fun rememberPlanToday(): LocalDate {
    val context = LocalContext.current
    var today by remember { mutableStateOf(LocalDate.now()) }
    DisposableEffect(context) {
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_DATE_CHANGED)
            addAction(Intent.ACTION_TIME_CHANGED)
            addAction(Intent.ACTION_TIMEZONE_CHANGED)
        }
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                today = LocalDate.now()
            }
        }
        ContextCompat.registerReceiver(context, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
        onDispose { context.unregisterReceiver(receiver) }
    }
    return today
}

@Composable
private fun EmptyPlanState(modifier: Modifier, onCreatePlan: () -> Unit) {
    Column(
        modifier
            .fillMaxSize()
            .padding(32.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(
            Icons.Outlined.EmojiEvents,
            null,
            modifier = Modifier.size(72.dp),
            tint = MaterialTheme.colorScheme.primary,
        )
        Spacer(Modifier.height(16.dp))
        Text("No training plan yet", style = MaterialTheme.typography.headlineSmall)
        Spacer(Modifier.height(8.dp))
        Text(
            "Create a personalized plan for your next race — phased training, long-run progression, and pace targets from your VDOT.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(24.dp))
        Button(onClick = onCreatePlan) {
            Icon(Icons.Outlined.Add, null)
            Spacer(Modifier.width(8.dp))
            Text("Create your plan")
        }
    }
}

@Composable
private fun GoalHeaderCard(
    goalName: String,
    raceLabel: String,
    raceDate: LocalDate,
    daysToGo: Long,
    done: Int,
    total: Int,
    weeklyKm: Double,
    targetTime: Int?,
    unit: DistanceUnit,
    onRecordResult: () -> Unit,
    blockCompliance: ComplianceCalculator.WeeklyCompliance? = null,
    loadMetric: String = "TSS",
) {
    Card(
        shape = RoundedCornerShape(24.dp),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.primary,
            contentColor = MaterialTheme.colorScheme.onPrimary,
        ),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Outlined.EmojiEvents, null)
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f)) {
                    Text(goalName, style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text("$raceLabel · ${Format.dateWithYear(raceDate)}", style = MaterialTheme.typography.bodyMedium)
                }
                Column(horizontalAlignment = Alignment.End) {
                    Text("$daysToGo", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
                    Text(if (daysToGo == 1L) "day" else "days", style = MaterialTheme.typography.labelMedium)
                }
            }
            LinearProgressIndicator(
                progress = { if (total > 0) done.toFloat() / total else 0f },
                modifier = Modifier.fillMaxWidth(),
                color = MaterialTheme.colorScheme.onPrimary,
                trackColor = MaterialTheme.colorScheme.onPrimary.copy(alpha = 0.28f),
            )
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("$done / $total workouts · ${Format.distance(weeklyKm, unit)}/wk")
                if (targetTime != null) {
                    Text("Target ${Format.duration(targetTime)}")
                } else {
                    Text("Use prediction")
                }
            }

            if (blockCompliance != null) {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.surfaceContainer,
                    contentColor = MaterialTheme.colorScheme.onSurface,
                ) {
                    Column(
                        modifier = Modifier.padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            "4-Week Progress",
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Text(
                            blockCompliance.displaySummary(loadMetric),
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.Bold,
                        )
                        ComplianceProgressBar(
                            ratio = blockCompliance.complianceRatio,
                            color = complianceColorToComposeColor(blockCompliance.statusColor),
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(6.dp),
                        )
                    }
                }
            }

            if (daysToGo <= 2) {
                TextButton(
                    onClick = onRecordResult,
                    colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onPrimary),
                ) {
                    Icon(Icons.Outlined.Check, null)
                    Spacer(Modifier.width(6.dp))
                    Text("Record race result")
                }
            }
        }
    }
}

@Composable
private fun WeekHeader(
    weekNumber: Int,
    phase: PlanPhase?,
    recorded: ComplianceCalculator.RecordedTotals,
    unit: DistanceUnit,
    isCurrent: Boolean,
    compliance: ComplianceCalculator.WeeklyCompliance? = null,
    loadMetric: String = "TSS",
) {
    Column(
        Modifier
            .fillMaxWidth()
            .padding(top = 14.dp, bottom = 4.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Week $weekNumber", style = MaterialTheme.typography.titleMedium)
                    if (isCurrent) {
                        InfoChip(
                            "Current",
                            container = MaterialTheme.colorScheme.primaryContainer,
                            contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                        )
                    }
                }
                if (phase != null) {
                    Text(
                        "${phase.label} phase",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            Column(horizontalAlignment = Alignment.End) {
                Text(
                    "${Format.distance(recorded.km, unit)} / ${Format.distance(compliance?.plannedKm ?: 0.0, unit)}",
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                Text(
                    if (loadMetric == "TSS" && compliance != null && compliance.plannedTss > 0) {
                        "${recorded.load.roundToInt()} / ${compliance.plannedTss.roundToInt()} TSS"
                    } else {
                        "${recorded.load.roundToInt()} $loadMetric recorded"
                    },
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (compliance != null && compliance.plannedTss > 0) {
                    Text(
                        "${compliance.compliancePct}% plan adherence",
                        style = MaterialTheme.typography.labelSmall,
                        color = complianceColorToComposeColor(compliance.statusColor),
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }
        if (compliance != null && compliance.plannedTss > 0) {
            ComplianceProgressBar(
                ratio = compliance.complianceRatio,
                color = complianceColorToComposeColor(compliance.statusColor),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(3.dp),
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun WorkoutCard(
    workout: WorkoutEntity,
    today: LocalDate,
    unit: DistanceUnit,
    onClick: () -> Unit,
    onEditIntervals: (() -> Unit)? = null,
    showLocalPendingBadge: Boolean = false,
) {
    val type = runCatching { WorkoutType.valueOf(workout.workoutType) }.getOrDefault(WorkoutType.EASY)
    val visual = WorkoutVisuals.themedForType(type)
    val date = workout.scheduledDay()
    Card(
        shape = RoundedCornerShape(20.dp),
        modifier = Modifier
            .fillMaxWidth()
            .clickable { onClick() },
        colors = CardDefaults.cardColors(
            containerColor = if (date == today) MaterialTheme.colorScheme.surfaceContainerHigh
            else MaterialTheme.colorScheme.surfaceContainerLow,
        ),
    ) {
        Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(
                Modifier
                    .size(42.dp)
                    .background(visual.container, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                Icon(visual.icon, type.label, tint = visual.color, modifier = Modifier.size(21.dp))
            }
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        workout.customName?.takeIf { it.isNotBlank() } ?: type.label,
                        style = MaterialTheme.typography.titleSmall,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        textDecoration = if (workout.isCompleted) TextDecoration.LineThrough else null,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    if (workout.isCompleted) {
                        Icon(
                            Icons.Outlined.Check, "Completed",
                            modifier = Modifier.size(16.dp),
                            tint = MaterialTheme.colorScheme.primary,
                        )
                    }
                }
                Text(
                    Format.workoutInstructions(workout.description, unit, workout.webWorkoutType != null),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.padding(top = 6.dp),
                ) {
                    workout.targetDistanceKm?.let {
                        InfoChip(Format.distance(it, unit))
                    }
                    Format.paceLabelFor(workout.workoutType, workout.targetPaceSecPerKm?.toDouble(), unit)?.let {
                        InfoChip(it)
                    }
                    if (showLocalPendingBadge) {
                        InfoChip("Local edit")
                    }
                }
            }
            Column(horizontalAlignment = Alignment.End) {
                Text(
                    Format.relativeDay(date, today),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (onEditIntervals != null && type != WorkoutType.REST) {
                    IconButton(
                        onClick = onEditIntervals,
                    ) {
                        Icon(
                            Icons.Outlined.Edit,
                            contentDescription = "Edit intervals",
                            modifier = Modifier.size(18.dp),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

/** Workout types that can carry a structured (warmup/main/cooldown) definition. */
val STRUCTURED_WORKOUT_TYPES = setOf(
    WorkoutType.INTERVALS, WorkoutType.REPETITIONS, WorkoutType.TEMPO, WorkoutType.FARTLEK,
    WorkoutType.RIDE_INTERVALS,
)

// The clickable ListItem overloads (which own `enabled`) are Expressive APIs.
@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
internal fun WorkoutActionSheet(
    workspaceStorageKey: String,
    workout: WorkoutEntity,
    unit: DistanceUnit,
    onStart: () -> Unit,
    onComplete: () -> Unit,
    onUncomplete: () -> Unit,
    onPickDate: (() -> Unit)?,
    onShift: ((Int) -> Unit)?,
    onDelete: () -> Unit,
    onSaveEdit: (WorkoutEntity) -> Unit,
    onEditIntervals: () -> Unit,
    onEditWithAi: (() -> Unit)? = null,
    onLinkActivity: () -> Unit = {},
    intervalsConnected: Boolean = false,
    alreadyPushedToIntervals: Boolean = false,
    pushingToIntervals: Boolean = false,
    onPushToIntervals: (() -> Unit)? = null,
    /** The plan requires revision-checked edits; field/structured edits use revisioned PATCH while delete remains web-only. */
    revisionlessWritesBlocked: Boolean = false,
    /** The day shown is this device's reading of legacy millis, not a confirmed date. */
    dateNeedsConfirmation: Boolean = false,
    ftpWatts: Int = 200,
    vdot: Double = 45.0,
) {
    val type = runCatching { WorkoutType.valueOf(workout.workoutType) }.getOrDefault(WorkoutType.EASY)
    val visual = WorkoutVisuals.themedForType(type)
    var editMode by rememberSaveable(workout.id) { mutableStateOf(false) }
    // Revisioned PATCH now supports completing, linking, target edits, and
    // structured interval edits on revision-protected plans; only DELETE
    // remains blocked until a revisioned delete endpoint exists.
    val canDelete = !revisionlessWritesBlocked
    val rowTint = MaterialTheme.colorScheme.onSurfaceVariant
    val deleteTint = if (canDelete) MaterialTheme.colorScheme.error else Color.Unspecified

    Column(
        Modifier
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp)
            .padding(bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                Modifier
                    .size(44.dp)
                    .background(visual.container, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                Icon(visual.icon, null, tint = visual.color, modifier = Modifier.size(22.dp))
            }
            Column(Modifier.weight(1f)) {
                Text(
                    workout.customName?.takeIf { it.isNotBlank() } ?: type.label,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    Format.relativeDay(workout.scheduledDay()),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Text(Format.workoutInstructions(workout.description, unit, workout.webWorkoutType != null), style = MaterialTheme.typography.bodyMedium)
        if (revisionlessWritesBlocked) {
            Text(
                "Deleting workouts on revision-protected plans is currently only available on the web.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }

        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            workout.targetDistanceKm?.let {
                InfoChip(Format.distance(it, unit), icon = Icons.Outlined.DirectionsRun)
            }
            Format.paceLabelFor(workout.workoutType, workout.targetPaceSecPerKm?.toDouble(), unit)?.let {
                InfoChip(it, icon = Icons.Outlined.Speed)
            }
            workout.targetDurationSec?.let {
                InfoChip(Format.duration(it), icon = Icons.Outlined.Timer)
            }
        }

        if (!editMode) {
            Spacer(Modifier.height(4.dp))
            if (!workout.isCompleted && type != WorkoutType.REST) {
                Button(onClick = onStart, modifier = Modifier.fillMaxWidth()) {
                    Icon(Icons.Outlined.PlayArrow, null)
                    Spacer(Modifier.width(6.dp))
                    Text("Start this workout")
                }
            }
            ListItem(
                onClick = { if (!workout.isCompleted) onComplete() else onUncomplete() },
                leadingContent = {
                    Icon(
                        Icons.Outlined.CheckCircle,
                        contentDescription = null,
                        tint = if (workout.isCompleted) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                },
                colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(if (!workout.isCompleted) "Mark complete" else "Mark incomplete")
            }
            ListItem(
                onClick = onLinkActivity,
                leadingContent = { Icon(Icons.Outlined.Link, contentDescription = null, tint = rowTint) },
                colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(if (workout.activityId != null) "Relink activity (🔗)" else "Link activity (🔗)")
            }
            ListItem(
                onClick = { editMode = true },
                leadingContent = { Icon(Icons.Outlined.Edit, contentDescription = null, tint = rowTint) },
                colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text("Edit targets (km, pace, type)")
            }
            if (type != WorkoutType.REST) {
                ListItem(
                    onClick = onEditIntervals,
                    leadingContent = { Icon(Icons.Outlined.Tune, contentDescription = null, tint = rowTint) },
                    colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text("Edit intervals (structured)")
                }
                if (onEditWithAi != null) {
                    ListItem(
                        onClick = onEditWithAi,
                        leadingContent = { Icon(Icons.Outlined.AutoAwesome, contentDescription = null, tint = MaterialTheme.colorScheme.primary) },
                        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text("Edit with AI Coach")
                    }
                }
            }
            if (intervalsConnected && onPushToIntervals != null && type != WorkoutType.REST) {
                var showAlreadyPushedDialog by remember { mutableStateOf(false) }
                if (showAlreadyPushedDialog) {
                    AlertDialog(
                        onDismissRequest = { showAlreadyPushedDialog = false },
                        title = { Text("Already pushed to Intervals.icu") },
                        text = {
                            Text("This workout was already pushed to Intervals.icu. Do you want to update it with the latest version?")
                        },
                        confirmButton = {
                            TextButton(
                                onClick = {
                                    showAlreadyPushedDialog = false
                                    onPushToIntervals()
                                },
                            ) {
                                Text("Update")
                            }
                        },
                        dismissButton = {
                            TextButton(onClick = { showAlreadyPushedDialog = false }) {
                                Text("Cancel")
                            }
                        },
                    )
                }
                ListItem(
                    onClick = {
                        if (alreadyPushedToIntervals) {
                            showAlreadyPushedDialog = true
                        } else {
                            onPushToIntervals()
                        }
                    },
                    enabled = !pushingToIntervals,
                    leadingContent = {
                        if (pushingToIntervals) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(20.dp),
                                strokeWidth = 2.dp,
                            )
                        } else if (alreadyPushedToIntervals) {
                            Icon(
                                Icons.Outlined.CheckCircle,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.tertiary,
                            )
                        } else {
                            Icon(
                                Icons.Outlined.CloudUpload,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.primary,
                            )
                        }
                    },
                    supportingContent = if (alreadyPushedToIntervals && !pushingToIntervals) {
                        { Text("Tap to re-push and update in Intervals.icu") }
                    } else null,
                    colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        when {
                            pushingToIntervals && alreadyPushedToIntervals -> "Updating in Intervals.icu..."
                            pushingToIntervals -> "Pushing to Intervals.icu..."
                            alreadyPushedToIntervals -> "Already pushed to Intervals.icu"
                            else -> "Push to Intervals.icu"
                        }
                    )
                }
            }
            val canExportZwo = workout.structuredStepsJson != null ||
                workout.sport.equals("BIKE", ignoreCase = true) ||
                type in setOf(WorkoutType.RIDE, WorkoutType.LONG_RIDE, WorkoutType.RIDE_INTERVALS, WorkoutType.CROSS_TRAIN, WorkoutType.INTERVALS, WorkoutType.TEMPO)
            if (canExportZwo) {
                val context = androidx.compose.ui.platform.LocalContext.current
                ListItem(
                    headlineContent = { Text("Export .zwo (Zwift / MyWhoosh)") },
                    leadingContent = {
                        Icon(
                            Icons.Outlined.Share,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    },
                    colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .clickable {
                            runCatching {
                                val activeFtp = ftpWatts.takeIf { it > 0 }
                                    ?: workout.targetPowerWatts?.let { w ->
                                        workout.targetFtpPercent?.takeIf { it > 0 }?.let { pct -> (w * 100.0 / pct).toInt() }
                                    }
                                    ?: 200
                                val file = com.runflow2.app.core.export.PlanZwoExporter.exportToCache(context, workout, activeFtp, workspaceStorageKey)
                                val uri = androidx.core.content.FileProvider.getUriForFile(
                                    context,
                                    "${context.packageName}.fileprovider",
                                    file,
                                )
                                val send = android.content.Intent(android.content.Intent.ACTION_SEND).apply {
                                    this.type = "application/octet-stream"
                                    putExtra(android.content.Intent.EXTRA_STREAM, uri)
                                    putExtra(android.content.Intent.EXTRA_SUBJECT, workout.customName ?: workout.description)
                                    addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                }
                                context.startActivity(android.content.Intent.createChooser(send, "Export .zwo workout"))
                            }
                        },
                )
            }
            val context = androidx.compose.ui.platform.LocalContext.current
            ListItem(
                headlineContent = { Text("Export .fit (Garmin / Coros / Wahoo)") },
                leadingContent = {
                    Icon(
                        Icons.Outlined.Share,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                },
                colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .clickable {
                        runCatching {
                            val activeFtp = ftpWatts.takeIf { it > 0 }
                            ?: workout.targetPowerWatts?.let { w ->
                                workout.targetFtpPercent?.takeIf { it > 0 }?.let { pct -> (w * 100.0 / pct).toInt() }
                            }
                            ?: 200
                        PlanFitExporter.share(context, workout, ftpWatts = activeFtp, vdot = vdot, workspaceStorageKey = workspaceStorageKey)
                        }.onFailure {
                            Toast.makeText(context, "Export failed: ${it.message}", Toast.LENGTH_SHORT).show()
                        }
                    },
            )
            if (onPickDate != null) {
                ListItem(
                    headlineContent = { Text(if (dateNeedsConfirmation) "Confirm date" else "Move workout") },
                    supportingContent = if (dateNeedsConfirmation) ({
                        Text(
                            "This date comes from an older version and can differ by a day after a time-zone" +
                                " change. Confirm the day it is on before moving the workout.",
                        )
                    }) else null,
                    leadingContent = { Icon(Icons.Outlined.CalendarMonth, contentDescription = null) },
                    colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                    modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable(onClick = onPickDate),
                )
            }
            onShift?.let { shift ->
                Row(
                    modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    FilledTonalButton(onClick = { shift(-1) }, modifier = Modifier.weight(1f)) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("Day earlier")
                    }
                    FilledTonalButton(onClick = { shift(1) }, modifier = Modifier.weight(1f)) {
                        Text("Day later")
                        Spacer(Modifier.width(6.dp))
                        Icon(Icons.AutoMirrored.Outlined.ArrowForward, contentDescription = null, modifier = Modifier.size(18.dp))
                    }
                }
            }
            ListItem(
                onClick = onDelete,
                enabled = canDelete,
                leadingContent = { Icon(Icons.Outlined.Delete, contentDescription = null, tint = deleteTint) },
                colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text("Delete workout", color = deleteTint)
            }
        } else {
            EditWorkoutFields(
                workout = workout,
                onSave = onSaveEdit,
                onCancel = { editMode = false },
                onEditIntervals = if (type != WorkoutType.REST) onEditIntervals else null,
            )
        }
    }
}

@Composable
private fun EditWorkoutFields(
    workout: WorkoutEntity,
    onSave: (WorkoutEntity) -> Unit,
    onCancel: () -> Unit,
    onEditIntervals: (() -> Unit)? = null,
) {
    var name by rememberSaveable(workout.id) { mutableStateOf(workout.customName ?: "") }
    var desc by rememberSaveable(workout.id) { mutableStateOf(workout.description) }
    var kmText by rememberSaveable(workout.id) {
        mutableStateOf(workout.targetDistanceKm?.let { "%.1f".format(it) } ?: "")
    }
    var durMinText by rememberSaveable(workout.id) {
        mutableStateOf(workout.targetDurationSec?.let { (it / 60).toString() } ?: "")
    }
    var paceText by rememberSaveable(workout.id) {
        mutableStateOf(workout.targetPaceSecPerKm?.let { Format.pace(it.toDouble()) } ?: "")
    }

    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        OutlinedTextField(
            value = name,
            onValueChange = { name = it },
            label = { Text("Workout name (optional)") },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
        )
        OutlinedTextField(
            value = desc,
            onValueChange = { desc = it },
            label = { Text("Description") },
            modifier = Modifier.fillMaxWidth(),
            minLines = 2,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedTextField(
                value = kmText,
                onValueChange = { kmText = it },
                label = { Text("Distance (km)") },
                modifier = Modifier.weight(1f),
                singleLine = true,
            )
            OutlinedTextField(
                value = durMinText,
                onValueChange = { durMinText = it },
                label = { Text("Duration (min)") },
                modifier = Modifier.weight(1f),
                singleLine = true,
            )
        }
        val isSwim = workout.workoutType in listOf("SWIM", "SWIM_DRILL", "OPEN_WATER_SWIM") || workout.sport == "SWIM"
        OutlinedTextField(
            value = paceText,
            onValueChange = { paceText = it },
            label = { Text(if (isSwim) "Pace (/100m)" else "Pace (m:ss /km)") },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
        )
        if (onEditIntervals != null) {
            androidx.compose.material3.OutlinedButton(
                onClick = onEditIntervals,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Icon(Icons.Outlined.Tune, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text("Edit intervals (structured)")
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            androidx.compose.material3.OutlinedButton(onClick = onCancel, modifier = Modifier.weight(1f)) {
                Text("Cancel")
            }
            Button(
                onClick = {
                    val km = kmText.toDoubleOrNull()
                    val durMin = durMinText.toIntOrNull()
                    val pace = parsePace(paceText)
                    onSave(
                        workout.copy(
                            customName = name.trim().takeIf { it.isNotBlank() },
                            description = desc.ifBlank { workout.description },
                            targetDistanceKm = km ?: workout.targetDistanceKm,
                            targetDurationSec = durMin?.takeIf { it > 0 }?.let { it * 60 } ?: workout.targetDurationSec,
                            targetPaceSecPerKm = pace ?: workout.targetPaceSecPerKm,
                        ),
                    )
                },
                modifier = Modifier.weight(1f),
                enabled = desc.isNotBlank(),
            ) {
                Text("Save")
            }
        }
    }
}

/** Parses "4:35", "4:35:00" or "275" into seconds. */
fun parsePace(text: String): Int? {
    val t = text.trim()
    if (t.isEmpty()) return null
    if (!t.contains(':')) return t.toIntOrNull()
    val parts = t.split(':').mapNotNull { it.toIntOrNull() }
    if (parts.size == 2) return parts[0] * 60 + parts[1]
    if (parts.size == 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
    return null
}

/** Parses "HH:MM:SS" or "MM:SS" into seconds. */
fun parseDuration(text: String): Int? {
    val t = text.trim()
    if (t.isEmpty()) return null
    val parts = t.split(':').mapNotNull { it.toIntOrNull() }
    if (parts.size == 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
    if (parts.size == 2) return parts[0] * 60 + parts[1]
    return t.toIntOrNull()
}

/**
 * Minimal create-workout dialog: date (picker, defaults to today), type
 * (dropdown, EASY default), optional name and distance. Quality types are
 * prefilled with the athlete's structured defaults (VDOT chain like
 * StructuredEditorScreen); "Edit intervals" stays available afterwards via
 * the workout action sheet.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WorkoutDatePickerDialog(
    initialDate: LocalDate,
    confirmLabel: String,
    onDismissRequest: () -> Unit,
    onConfirm: (LocalDate) -> Unit,
) {
    val state = rememberDatePickerState(
        initialSelectedDateMillis = initialDate.atStartOfDay().toInstant(ZoneOffset.UTC).toEpochMilli(),
        yearRange = minOf(1900, initialDate.year)..maxOf(2100, initialDate.year),
    )
    DatePickerDialog(
        onDismissRequest = onDismissRequest,
        confirmButton = {
            TextButton(
                enabled = state.selectedDateMillis != null,
                onClick = {
                    state.selectedDateMillis?.let {
                        onConfirm(Instant.ofEpochMilli(it).atOffset(ZoneOffset.UTC).toLocalDate())
                    }
                },
            ) { Text(confirmLabel) }
        },
        dismissButton = { TextButton(onClick = onDismissRequest) { Text("Cancel") } },
    ) {
        DatePicker(state = state)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AddWorkoutDialog(
    goal: GoalEntity,
    workouts: List<WorkoutEntity>,
    container: AppContainer,
    onDismiss: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    var showPicker by remember { mutableStateOf(false) }
    var date by remember { mutableStateOf(LocalDate.now()) }
    var type by remember { mutableStateOf(WorkoutType.EASY) }
    var typeExpanded by remember { mutableStateOf(false) }
    var nameText by remember { mutableStateOf("") }
    var kmText by remember { mutableStateOf("") }

    if (showPicker) {
        WorkoutDatePickerDialog(
            initialDate = date,
            confirmLabel = "OK",
            onDismissRequest = { showPicker = false },
            onConfirm = {
                date = it
                showPicker = false
            },
        )
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Add workout") },
        text = {
            Column(modifier = Modifier.verticalScroll(rememberScrollState()).imePadding(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                androidx.compose.material3.OutlinedButton(
                    onClick = { showPicker = true },
                    modifier = Modifier.fillMaxWidth(),
                ) { Text("Date: ${Format.dateWithYear(date)}") }
                ExposedDropdownMenuBox(expanded = typeExpanded, onExpandedChange = { typeExpanded = it }) {
                    OutlinedTextField(
                        value = type.label,
                        onValueChange = {},
                        readOnly = true,
                        label = { Text("Type") },
                        trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(typeExpanded) },
                        modifier = Modifier
                            .menuAnchor(ExposedDropdownMenuAnchorType.PrimaryNotEditable)
                            .fillMaxWidth(),
                    )
                    ExposedDropdownMenu(expanded = typeExpanded, onDismissRequest = { typeExpanded = false }) {
                        WorkoutType.entries.forEach { t ->
                            DropdownMenuItem(
                                text = { Text(t.label) },
                                onClick = {
                                    type = t
                                    typeExpanded = false
                                },
                            )
                        }
                    }
                }
                OutlinedTextField(
                    value = nameText,
                    onValueChange = { nameText = it },
                    label = { Text("Name (optional)") },
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = kmText,
                    onValueChange = { kmText = it },
                    label = { Text("Distance (km, optional)") },
                    keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(
                        keyboardType = androidx.compose.ui.text.input.KeyboardType.Decimal,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    val phase = workouts
                        .filter { it.scheduledDay() < date }
                        .maxByOrNull { it.scheduledDate }
                        ?.let { runCatching { PlanPhase.valueOf(it.phase) }.getOrNull() }
                        ?: PlanPhase.BASE
                    scope.launch {
                        val steps = if (type in STRUCTURED_WORKOUT_TYPES) {
                            val profile = container.repository.profileOnce()
                            val v = goal.vdotAtCreation
                                ?: vdotFromThresholdPaceSecPerKm(profile.thresholdPaceSecPerKm.toDouble())
                                ?: 50.0
                            Personalization.structuredEditorDefaults(v).toJsonString()
                        } else null
                        container.repository.createWorkoutInGoal(
                            goalId = goal.id,
                            date = date,
                            workoutType = type,
                            name = nameText.takeIf { it.isNotBlank() },
                            distanceKm = kmText.toDoubleOrNull(),
                            phase = phase,
                            structuredStepsJson = steps,
                        )
                        onDismiss()
                    }
                },
            ) { Text("Add") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
private fun RaceResultDialog(
    goal: GoalEntity,
    container: AppContainer,
    onDismiss: () -> Unit,
) {
    var timeText by remember { mutableStateOf("") }
    var error by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    val raceType = goal.raceType()
    val raceKm = goal.customDistanceKm ?: raceType.distanceKm

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Race result") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("${goal.name} · ${raceType.label}")
                OutlinedTextField(
                    value = timeText,
                    onValueChange = { timeText = it; error = false },
                    label = { Text("Finish time (h:mm:ss)") },
                    isError = error,
                    supportingText = if (error) {
                        { Text("Enter a valid time like 3:45:10") }
                    } else null,
                )
                Text(
                    "Recording your result recalibrates your VDOT and completes the goal.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    val sec = parseDuration(timeText)
                    if (sec == null || sec < 300) {
                        error = true
                    } else {
                        scope.launch {
                            if (raceKm != null) {
                                val vdot = VdotMath.vdot(raceKm * 1000.0, sec.toDouble())
                                val profile = container.repository.profileOnce()
                                val raw = container.repository.analytics(365).rawVdot
                                val newCorrection = if (raw != null && raw > 20) (vdot / raw).coerceIn(0.8, 1.25)
                                else 1.0
                                container.repository.saveProfile(
                                    profile.copy(vdotCorrection = newCorrection),
                                )
                            }
                            container.repository.completeGoal(goal.id)
                            onDismiss()
                        }
                    }
                },
            ) { Text("Save result") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
private fun complianceColorToComposeColor(color: ComplianceCalculator.ComplianceColor): Color = when (color) {
    ComplianceCalculator.ComplianceColor.GREEN -> MaterialTheme.semanticColors.good
    ComplianceCalculator.ComplianceColor.AMBER -> MaterialTheme.semanticColors.warn
    ComplianceCalculator.ComplianceColor.RED -> MaterialTheme.colorScheme.error
    ComplianceCalculator.ComplianceColor.GRAY -> MaterialTheme.colorScheme.outline
}

@Composable
private fun ComplianceProgressBar(
    ratio: Double,
    color: Color,
    modifier: Modifier = Modifier,
) {
    val progress = (ratio.toFloat() / 1.35f).coerceIn(0.05f, 1f)
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(3.dp))
            .background(MaterialTheme.colorScheme.surfaceContainerHigh),
    ) {
        Box(
            modifier = Modifier
                .fillMaxHeight()
                .fillMaxWidth(progress)
                .background(color, RoundedCornerShape(3.dp)),
        )
    }
}
