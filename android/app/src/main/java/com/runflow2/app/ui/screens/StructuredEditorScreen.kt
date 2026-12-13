package com.runflow2.app.ui.screens

import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Bolt
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.DirectionsRun
import androidx.compose.material.icons.outlined.Favorite
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.KeyboardArrowUp
import androidx.compose.material.icons.outlined.Repeat
import androidx.compose.material.icons.outlined.Speed
import androidx.compose.material.icons.outlined.Timer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.runflow2.app.AppContainer
import com.runflow2.app.core.util.DistanceUnit
import com.runflow2.app.core.util.Format
import com.runflow2.app.data.repo.AppSettings
import com.runflow2.app.domain.person.Personalization
import com.runflow2.app.domain.person.Personalization.PaceLetter
import com.runflow2.app.domain.plan.StructuredWorkoutBuilder
import com.runflow2.app.domain.plan.StructuredWorkoutBuilder.PACE_LETTERS
import com.runflow2.app.domain.plan.structured.Duration
import com.runflow2.app.domain.plan.structured.RepeatGroup
import com.runflow2.app.domain.plan.structured.StepNode
import com.runflow2.app.domain.plan.structured.StructuredStep
import com.runflow2.app.domain.plan.structured.StructuredWorkoutV2
import com.runflow2.app.domain.plan.structured.Target
import com.runflow2.app.domain.plan.structured.flattenStructuredWorkout
import com.runflow2.app.domain.plan.toDraft
import com.runflow2.app.domain.plan.vdotFromThresholdPaceSecPerKm
import com.runflow2.app.ui.theme.semanticColors
import kotlinx.coroutines.launch
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.json.Json
import kotlin.math.roundToInt

private data class EditorNode(
    val id: Long,
    val node: StepNode,
    val childIds: List<Long> = defaultChildIds(node),
)

private fun defaultChildIds(node: StepNode): List<Long> =
    if (node is RepeatGroup) node.steps.indices.map { (it + 1).toLong() } else emptyList()

private val EditorNodesJson = Json {
    ignoreUnknownKeys = true
    isLenient = true
    encodeDefaults = true
}

@OptIn(ExperimentalSerializationApi::class)
private val SaveWorkoutJson = Json {
    ignoreUnknownKeys = true
    encodeDefaults = true
    explicitNulls = false
}

private val EditorNodesSaver: Saver<List<EditorNode>, String> = Saver(
    save = { list ->
        if (list.isEmpty()) {
            ""
        } else {
            val ids = list.joinToString(",") { it.id.toString() }
            val payload = EditorNodesJson.encodeToString(
                StructuredWorkoutV2.serializer(),
                StructuredWorkoutV2(steps = list.map { it.node }),
            )
            "$ids\n$payload"
        }
    },
    restore = { saved ->
        if (saved.isBlank()) {
            emptyList()
        } else {
            val sep = saved.indexOf('\n')
            if (sep <= 0) {
                emptyList()
            } else {
                val ids = saved.substring(0, sep).split(',').mapNotNull { it.toLongOrNull() }
                val payload = saved.substring(sep + 1)
                val decoded = runCatching {
                    EditorNodesJson.decodeFromString(StructuredWorkoutV2.serializer(), payload)
                }.getOrNull()
                decoded?.steps?.mapIndexed { idx, step ->
                    EditorNode(id = ids.getOrElse(idx) { (idx + 1).toLong() }, node = step)
                } ?: emptyList()
            }
        }
    },
)

private fun validateStepNodes(nodes: List<StepNode>): String? {
    if (nodes.isEmpty()) return "Add at least one step before saving."
    for (node in nodes) {
        when (node) {
            is StructuredStep -> {
                when (val d = node.duration) {
                    is Duration.Time -> if (d.seconds <= 0) return "Every time step must have duration > 0 seconds."
                    is Duration.Distance -> if (d.meters <= 0.0) return "Every distance step must have distance > 0 meters."
                    is Duration.LapPress -> Unit
                }
            }
            is RepeatGroup -> {
                if (node.times <= 0) return "Repeat count must be at least 1."
                if (node.steps.isEmpty()) return "Every repeat block must contain at least one step."
                when (val r = node.setRest) {
                    is Duration.Time -> if (r.seconds <= 0) return "Set rest duration must be > 0 seconds."
                    is Duration.Distance -> if (r.meters <= 0.0) return "Set rest distance must be > 0 meters."
                    is Duration.LapPress, null -> Unit
                }
                validateStepNodes(node.steps)?.let { return it }
            }
        }
    }
    return null
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalSerializationApi::class)
@Composable
fun StructuredEditorScreen(
    container: AppContainer,
    workoutId: String,
    onBack: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val settings by container.settings.settings.collectAsStateWithLifecycle(initialValue = AppSettings())
    val auth by container.authStore.state.collectAsStateWithLifecycle()
    val unit = if (settings.useImperial) DistanceUnit.IMPERIAL else DistanceUnit.METRIC

    var loaded by remember { mutableStateOf(false) }
    var found by remember { mutableStateOf(true) }
    var isSyncedWorkout by remember { mutableStateOf(false) }
    var vdot by remember { mutableStateOf(50.0) }
    var ftpWatts by remember { mutableStateOf(200) }
    var preservedSport by remember { mutableStateOf<String?>(null) }
    var preservedLockedPlannedTss by remember { mutableStateOf<Double?>(null) }
    var hasInitializedNodes by rememberSaveable(workoutId) { mutableStateOf(false) }
    var nextNodeId by rememberSaveable(workoutId) { mutableStateOf(1L) }
    var editorNodes by rememberSaveable(workoutId, stateSaver = EditorNodesSaver) {
        mutableStateOf<List<EditorNode>>(emptyList())
    }
    var initialNodes by remember { mutableStateOf<List<StepNode>>(emptyList()) }
    var showDiscardDialog by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }

    val rootNodes = remember(editorNodes) { editorNodes.map { it.node } }
    val isDirty = loaded && found && rootNodes != initialNodes
    val validationError = remember(rootNodes) { validateStepNodes(rootNodes) }

    fun handleBack() {
        if (isDirty && !saving) {
            showDiscardDialog = true
        } else {
            onBack()
        }
    }

    BackHandler(enabled = isDirty && !saving) {
        showDiscardDialog = true
    }

    LaunchedEffect(workoutId) {
        val workout = container.repository.workout(workoutId)
        if (workout == null) {
            found = false
            loaded = true
            return@LaunchedEffect
        }
        val profile = container.repository.profileOnce()
        val goal = container.repository.goal(workout.goalId)
        isSyncedWorkout = goal != null && !goal.isLocalOnly
        val v = goal?.vdotAtCreation
            ?: vdotFromThresholdPaceSecPerKm(profile.thresholdPaceSecPerKm.toDouble())
            ?: 50.0
        vdot = v
        ftpWatts = settings.ftpWatts.takeIf { it > 0 } ?: 200

        val rawJson = workout.structuredStepsJson
        val jsonParser = Json { ignoreUnknownKeys = true; isLenient = true }
        val decodedV2 = if (!rawJson.isNullOrBlank()) {
            runCatching {
                jsonParser.decodeFromString(StructuredWorkoutV2.serializer(), rawJson)
            }.getOrNull()
        } else null

        preservedSport = decodedV2?.sport ?: workout.sport.takeIf { it.isNotBlank() }
        preservedLockedPlannedTss = decodedV2?.lockedPlannedTss

        val loadedSteps: List<StepNode> = if (decodedV2 != null && decodedV2.steps.isNotEmpty()) {
            decodedV2.steps
        } else {
            // Check legacy builder draft or initialize defaults
            val paceTable = PACE_LETTERS.associateWith { Personalization.trainingPaces(v).target(it) }
            val legacyDraft = if (!rawJson.isNullOrBlank()) {
                StructuredWorkoutBuilder.decode(rawJson, paceTable)
            } else null
            val draft = legacyDraft ?: Personalization.structuredEditorDefaults(v).toDraft()

            val initialBuilt = mutableListOf<StepNode>()
            if (draft.warmup.distanceM > 0) {
                initialBuilt.add(
                    StructuredStep(
                        kind = "warmup",
                        label = "Warm-up",
                        duration = Duration.Distance(draft.warmup.distanceM.toDouble()),
                        target = Target.Pace(zoneLabel = draft.warmup.pace.name),
                    )
                )
            }
            draft.main.forEach { m ->
                val innerSteps = mutableListOf<StepNode>(
                    StructuredStep(
                        kind = "work",
                        label = "Interval",
                        duration = Duration.Distance(m.distanceM.toDouble()),
                        target = Target.Pace(zoneLabel = m.pace.name),
                    )
                )
                if (m.restSeconds > 0) {
                    innerSteps.add(
                        StructuredStep(
                            kind = "recovery",
                            label = "Rest",
                            duration = Duration.Time(m.restSeconds),
                            target = Target.Free,
                        )
                    )
                }
                initialBuilt.add(
                    RepeatGroup(
                        times = m.reps.coerceAtLeast(1),
                        steps = innerSteps,
                    )
                )
            }
            if (draft.cooldown.distanceM > 0) {
                initialBuilt.add(
                    StructuredStep(
                        kind = "cooldown",
                        label = "Cool-down",
                        duration = Duration.Distance(draft.cooldown.distanceM.toDouble()),
                        target = Target.Pace(zoneLabel = draft.cooldown.pace.name),
                    )
                )
            }
            initialBuilt
        }
        if (!hasInitializedNodes) {
            var idCounter = 1L
            editorNodes = loadedSteps.map { EditorNode(idCounter++, it) }
            nextNodeId = idCounter
            hasInitializedNodes = true
        }
        initialNodes = loadedSteps
        loaded = true
    }

    val paceTargets = remember(vdot) {
        PACE_LETTERS.associateWith { Personalization.trainingPaces(vdot).target(it) }
    }

    val currentWorkoutV2 = remember(rootNodes, preservedSport, preservedLockedPlannedTss) {
        StructuredWorkoutV2(
            version = 2,
            source = "editor",
            sport = preservedSport,
            lockedPlannedTss = preservedLockedPlannedTss,
            steps = rootNodes,
        )
    }

    // Live summary: total distance, duration, estimated TSS
    val summary = remember(currentWorkoutV2, paceTargets, ftpWatts) {
        calculateSummary(currentWorkoutV2, paceTargets, ftpWatts)
    }

    if (showDiscardDialog) {
        AlertDialog(
            onDismissRequest = { showDiscardDialog = false },
            title = { Text("Discard unsaved changes?") },
            text = { Text("You have unsaved edits to this structured workout. Leave without saving?") },
            confirmButton = {
                TextButton(
                    onClick = {
                        showDiscardDialog = false
                        onBack()
                    },
                ) {
                    Text("Discard", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { showDiscardDialog = false }) {
                    Text("Keep editing")
                }
            },
        )
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Structured Workout Editor") },
                navigationIcon = {
                    IconButton(onClick = ::handleBack) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back")
                    }
                },
                actions = {
                    TextButton(
                        onClick = {
                            if (validationError != null) return@TextButton
                            saving = true
                            val jsonString = SaveWorkoutJson.encodeToString(StructuredWorkoutV2.serializer(), currentWorkoutV2)

                            scope.launch {
                                try {
                                    container.repository.saveStructuredSteps(workoutId, jsonString)
                                    Toast.makeText(container.appContext, "Workout saved", Toast.LENGTH_SHORT).show()
                                    onBack()
                                } catch (e: Exception) {
                                    saving = false
                                    Toast.makeText(container.appContext, "Save failed: ${e.message}", Toast.LENGTH_SHORT).show()
                                }
                            }
                        },
                        enabled = !saving && validationError == null,
                    ) {
                        Text(if (saving) "Saving…" else "Save", fontWeight = FontWeight.Bold)
                    }
                },
            )
        },
    ) { padding ->
        if (!loaded) {
            Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
            return@Scaffold
        }
        if (!found) {
            Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.Center) {
                Text("Workout not found", color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            return@Scaffold
        }

        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .imePadding(),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // Live Summary Header
            item {
                Card(
                    shape = RoundedCornerShape(20.dp),
                    colors = CardDefaults.cardColors(
                        containerColor = MaterialTheme.colorScheme.primaryContainer,
                        contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            "Workout Overview",
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Column {
                                Text("Distance", style = MaterialTheme.typography.bodySmall)
                                Text(
                                    Format.distance(summary.totalDistanceKm, unit),
                                    style = MaterialTheme.typography.titleLarge,
                                    fontWeight = FontWeight.Bold,
                                )
                            }
                            Column {
                                Text("Est. Time", style = MaterialTheme.typography.bodySmall)
                                Text(
                                    Format.duration(summary.totalDurationSec),
                                    style = MaterialTheme.typography.titleLarge,
                                    fontWeight = FontWeight.Bold,
                                )
                            }
                            Column {
                                Text("Est. Load", style = MaterialTheme.typography.bodySmall)
                                Text(
                                    "${summary.estimatedTss} TSS",
                                    style = MaterialTheme.typography.titleLarge,
                                    fontWeight = FontWeight.Bold,
                                )
                            }
                        }
                    }
                }
            }

            if (auth.loggedIn && isSyncedWorkout && !settings.uploadPlansEnabled) {
                item(key = "plan_sync_disabled_banner") {
                    Card(
                        shape = RoundedCornerShape(14.dp),
                        colors = CardDefaults.cardColors(
                            containerColor = MaterialTheme.colorScheme.secondaryContainer,
                            contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                        ),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            "Plan & workout sync is off in Settings — edits save locally until enabled.",
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                        )
                    }
                }
            }

            if (validationError != null) {
                item(key = "validation_error") {
                    Card(
                        shape = RoundedCornerShape(14.dp),
                        colors = CardDefaults.cardColors(
                            containerColor = MaterialTheme.colorScheme.errorContainer,
                            contentColor = MaterialTheme.colorScheme.onErrorContainer,
                        ),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            text = validationError,
                            style = MaterialTheme.typography.bodySmall,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                        )
                    }
                }
            }

            // Steps Tree
            itemsIndexed(editorNodes, key = { _, item -> item.id }) { index, editorItem ->
                when (val node = editorItem.node) {
                    is StructuredStep -> {
                        StepCard(
                            stepKey = editorItem.id,
                            step = node,
                            paceTargets = paceTargets,
                            canMoveUp = index > 0,
                            canMoveDown = index < editorNodes.lastIndex,
                            onMoveUp = {
                                val list = editorNodes.toMutableList()
                                val item = list.removeAt(index)
                                list.add(index - 1, item)
                                editorNodes = list
                            },
                            onMoveDown = {
                                val list = editorNodes.toMutableList()
                                val item = list.removeAt(index)
                                list.add(index + 1, item)
                                editorNodes = list
                            },
                            onDelete = {
                                val list = editorNodes.toMutableList()
                                list.removeAt(index)
                                editorNodes = list
                            },
                            onChange = { updated ->
                                val list = editorNodes.toMutableList()
                                list[index] = editorItem.copy(node = updated)
                                editorNodes = list
                            },
                        )
                    }
                    is RepeatGroup -> {
                        RepeatGroupCard(
                            groupKey = editorItem.id,
                            group = node,
                            childIds = editorItem.childIds,
                            paceTargets = paceTargets,
                            canMoveUp = index > 0,
                            canMoveDown = index < editorNodes.lastIndex,
                            onMoveUp = {
                                val list = editorNodes.toMutableList()
                                val item = list.removeAt(index)
                                list.add(index - 1, item)
                                editorNodes = list
                            },
                            onMoveDown = {
                                val list = editorNodes.toMutableList()
                                val item = list.removeAt(index)
                                list.add(index + 1, item)
                                editorNodes = list
                            },
                            onDelete = {
                                val list = editorNodes.toMutableList()
                                list.removeAt(index)
                                editorNodes = list
                            },
                            onChange = { updated, updatedChildIds ->
                                val list = editorNodes.toMutableList()
                                list[index] = editorItem.copy(node = updated, childIds = updatedChildIds)
                                editorNodes = list
                            },
                        )
                    }
                }
            }

            // Add Node Buttons
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    OutlinedButton(
                        onClick = {
                            val newStep = StructuredStep(
                                kind = "work",
                                label = "Step",
                                duration = Duration.Distance(1000.0),
                                target = Target.Pace(zoneLabel = "M"),
                            )
                            val id = nextNodeId++
                            editorNodes = editorNodes + EditorNode(id, newStep)
                        },
                        modifier = Modifier.weight(1f),
                    ) {
                        Icon(Icons.Outlined.Add, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("Add Step")
                    }

                    OutlinedButton(
                        onClick = {
                            val newRepeat = RepeatGroup(
                                times = 4,
                                steps = listOf(
                                    StructuredStep(
                                        kind = "work",
                                        label = "Interval",
                                        duration = Duration.Distance(400.0),
                                        target = Target.Pace(zoneLabel = "I"),
                                    ),
                                    StructuredStep(
                                        kind = "recovery",
                                        label = "Rest",
                                        duration = Duration.Time(60),
                                        target = Target.Free,
                                    ),
                                ),
                            )
                            val id = nextNodeId++
                            editorNodes = editorNodes + EditorNode(id, newRepeat)
                        },
                        modifier = Modifier.weight(1f),
                    ) {
                        Icon(Icons.Outlined.Repeat, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("Add Repeat")
                    }
                }
            }

            item { Spacer(Modifier.height(32.dp)) }
        }
    }
}

// -------------------------------------------------------------------
// Summary Calculation
// -------------------------------------------------------------------

private data class WorkoutSummary(
    val totalDistanceKm: Double,
    val totalDurationSec: Int,
    val estimatedTss: Int,
)

private fun calculateSummary(
    workout: StructuredWorkoutV2,
    paceTargets: Map<PaceLetter, Int>,
    ftpWatts: Int,
): WorkoutSummary {
    val flattened = flattenStructuredWorkout(workout)
    var totalMeters = 0.0
    var totalSec = 0
    var totalTss = 0.0

    val eSec = (paceTargets[PaceLetter.E] ?: 330).toDouble()
    val tSec = (paceTargets[PaceLetter.T] ?: 260).toDouble()

    for (step in flattened) {
        val stepPaceSec = when (val t = step.target) {
            is Target.Pace -> {
                t.min ?: t.max ?: (t.zoneLabel?.let { l -> runCatching { PaceLetter.valueOf(l) }.getOrNull()?.let { paceTargets[it]?.toDouble() } }) ?: eSec
            }
            else -> eSec
        }

        var m = 0.0
        var s = 0
        when (val d = step.duration) {
            is Duration.Distance -> {
                m = d.meters
                s = ((d.meters / 1000.0) * stepPaceSec).roundToInt()
            }
            is Duration.Time -> {
                s = d.seconds
                m = (d.seconds / stepPaceSec) * 1000.0
            }
            is Duration.LapPress -> {
                s = 180
                m = (180.0 / stepPaceSec) * 1000.0
            }
        }
        totalMeters += m
        totalSec += s

        // TSS estimate
        val durHr = s / 3600.0
        val tss = when (val t = step.target) {
            is Target.Power -> {
                val watts = t.minWatts ?: t.maxWatts ?: (t.ftpPercent?.let { it * ftpWatts / 100.0 }) ?: (ftpWatts * 0.75)
                val ifFact = watts / ftpWatts.toDouble().coerceAtLeast(100.0)
                durHr * (ifFact * ifFact) * 100.0
            }
            is Target.Pace -> {
                val ifFact = (tSec / stepPaceSec).coerceIn(0.5, 1.5)
                durHr * (ifFact * ifFact) * 100.0
            }
            else -> {
                val rate = when (step.kind) {
                    "warmup", "cooldown" -> 45.0
                    "recovery" -> 35.0
                    "steady", "work" -> 75.0
                    else -> 50.0
                }
                durHr * rate
            }
        }
        totalTss += tss
    }

    return WorkoutSummary(
        totalDistanceKm = (totalMeters / 1000.0 * 10.0).roundToInt() / 10.0,
        totalDurationSec = totalSec,
        estimatedTss = totalTss.roundToInt(),
    )
}

// -------------------------------------------------------------------
// Step Card Component
// -------------------------------------------------------------------

@Composable
private fun StepCard(
    stepKey: Any,
    step: StructuredStep,
    paceTargets: Map<PaceLetter, Int>,
    canMoveUp: Boolean,
    canMoveDown: Boolean,
    onMoveUp: () -> Unit,
    onMoveDown: () -> Unit,
    onDelete: () -> Unit,
    onChange: (StructuredStep) -> Unit,
    modifier: Modifier = Modifier,
) {
    val stepKinds = listOf("warmup", "work", "steady", "recovery", "cooldown")
    val kindColors = mapOf(
        "warmup" to MaterialTheme.semanticColors.ctl,
        "work" to MaterialTheme.colorScheme.primary,
        "steady" to MaterialTheme.semanticColors.atl,
        "recovery" to MaterialTheme.semanticColors.tsb,
        "cooldown" to MaterialTheme.colorScheme.tertiary,
    )
    val badgeColor = kindColors[step.kind] ?: MaterialTheme.colorScheme.primary

    Card(
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        ),
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            // Header Row: Kind chips + Move/Delete actions
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                var showKindMenu by remember { mutableStateOf(false) }
                Box {
                    FilterChip(
                        selected = true,
                        onClick = { showKindMenu = true },
                        label = { Text(step.kind.replaceFirstChar { it.uppercase() }) },
                    )
                    DropdownMenu(
                        expanded = showKindMenu,
                        onDismissRequest = { showKindMenu = false },
                    ) {
                        stepKinds.forEach { k ->
                            DropdownMenuItem(
                                text = { Text(k.replaceFirstChar { it.uppercase() }) },
                                onClick = {
                                    showKindMenu = false
                                    onChange(step.copy(kind = k))
                                },
                            )
                        }
                    }
                }

                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconButton(onClick = onMoveUp, enabled = canMoveUp) {
                        Icon(Icons.Outlined.KeyboardArrowUp, contentDescription = "Move Up", modifier = Modifier.size(20.dp))
                    }
                    IconButton(onClick = onMoveDown, enabled = canMoveDown) {
                        Icon(Icons.Outlined.KeyboardArrowDown, contentDescription = "Move Down", modifier = Modifier.size(20.dp))
                    }
                    IconButton(onClick = onDelete) {
                        Icon(Icons.Outlined.Delete, contentDescription = "Delete", modifier = Modifier.size(20.dp), tint = MaterialTheme.colorScheme.error)
                    }
                }
            }

            // Label & Note
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedTextField(
                    value = step.label ?: "",
                    onValueChange = { onChange(step.copy(label = it.ifBlank { null })) },
                    label = { Text("Label") },
                    singleLine = true,
                    modifier = Modifier.weight(1f),
                )
                OutlinedTextField(
                    value = step.note ?: "",
                    onValueChange = { onChange(step.copy(note = it.ifBlank { null })) },
                    label = { Text("Note / Cue") },
                    singleLine = true,
                    modifier = Modifier.weight(1.2f),
                )
            }

            // Duration Selector & Value
            DurationEditor(
                stepKey = stepKey,
                duration = step.duration,
                onDurationChange = { onChange(step.copy(duration = it)) },
            )

            // Target Selector & Value
            TargetEditor(
                stepKey = stepKey,
                target = step.target,
                paceTargets = paceTargets,
                onTargetChange = { onChange(step.copy(target = it)) },
            )

            // Optional Cadence
            var cadenceText by remember(stepKey) {
                mutableStateOf(step.cadenceRpm?.toString() ?: "")
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedTextField(
                    value = cadenceText,
                    onValueChange = {
                        cadenceText = it.filter(Char::isDigit).take(3)
                        onChange(step.copy(cadenceRpm = cadenceText.toIntOrNull()))
                    },
                    label = { Text("Cadence (opt rpm)") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

// -------------------------------------------------------------------
// Duration Editor Sub-Component
// -------------------------------------------------------------------

@Composable
private fun DurationEditor(
    stepKey: Any,
    duration: Duration,
    onDurationChange: (Duration) -> Unit,
) {
    val durationTypes = listOf("Distance", "Time", "LapPress")
    var currentType by remember(stepKey, duration::class) {
        mutableStateOf(
            when (duration) {
                is Duration.Distance -> "Distance"
                is Duration.Time -> "Time"
                is Duration.LapPress -> "LapPress"
            }
        )
    }

    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text("Duration", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            durationTypes.forEach { dtype ->
                FilterChip(
                    selected = currentType == dtype,
                    onClick = {
                        currentType = dtype
                        when (dtype) {
                            "Distance" -> onDurationChange(Duration.Distance(1000.0))
                            "Time" -> onDurationChange(Duration.Time(300))
                            "LapPress" -> onDurationChange(Duration.LapPress)
                        }
                    },
                    label = { Text(if (dtype == "LapPress") "Lap Press" else dtype) },
                )
            }
        }

        when (duration) {
            is Duration.Distance -> {
                var distText by remember(stepKey) {
                    mutableStateOf(duration.meters.roundToInt().toString())
                }
                OutlinedTextField(
                    value = distText,
                    onValueChange = {
                        distText = it.filter(Char::isDigit)
                        val m = distText.toDoubleOrNull() ?: 0.0
                        onDurationChange(Duration.Distance(m))
                    },
                    label = { Text("Meters") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            is Duration.Time -> {
                var secText by remember(stepKey) {
                    mutableStateOf(duration.seconds.toString())
                }
                OutlinedTextField(
                    value = secText,
                    onValueChange = {
                        secText = it.filter(Char::isDigit)
                        val s = secText.toIntOrNull() ?: 0
                        onDurationChange(Duration.Time(s))
                    },
                    label = { Text("Seconds") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            is Duration.LapPress -> {
                Text(
                    "Step continues until the lap key is pressed on device.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

// -------------------------------------------------------------------
// Target Editor Sub-Component
// -------------------------------------------------------------------

@Composable
private fun TargetEditor(
    stepKey: Any,
    target: Target?,
    paceTargets: Map<PaceLetter, Int>,
    onTargetChange: (Target) -> Unit,
) {
    val targetTypes = listOf("Pace", "PowerWatts", "PowerFtpPercent", "HrZone", "HrBpm", "Open")
    var currentType by remember(stepKey) {
        mutableStateOf(
            when (target) {
                is Target.Pace -> "Pace"
                is Target.Power -> if (target.ftpPercent != null) "PowerFtpPercent" else "PowerWatts"
                is Target.Hr -> if (target.zone != null) "HrZone" else "HrBpm"
                is Target.Free, null -> "Open"
                else -> "Open"
            }
        )
    }

    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text("Target", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            val displayLabels = mapOf(
                "Pace" to "Pace",
                "PowerWatts" to "Power (W)",
                "PowerFtpPercent" to "% FTP",
                "HrZone" to "HR Zone",
                "HrBpm" to "HR (bpm)",
                "Open" to "Open",
            )
            var showTargetMenu by remember { mutableStateOf(false) }
            Box {
                FilterChip(
                    selected = true,
                    onClick = { showTargetMenu = true },
                    label = { Text(displayLabels[currentType] ?: currentType) },
                )
                DropdownMenu(
                    expanded = showTargetMenu,
                    onDismissRequest = { showTargetMenu = false },
                ) {
                    targetTypes.forEach { t ->
                        DropdownMenuItem(
                            text = { Text(displayLabels[t] ?: t) },
                            onClick = {
                                showTargetMenu = false
                                currentType = t
                                when (t) {
                                    "Pace" -> onTargetChange(Target.Pace(zoneLabel = "M"))
                                    "PowerWatts" -> onTargetChange(Target.Power(minWatts = 200.0, maxWatts = 220.0))
                                    "PowerFtpPercent" -> onTargetChange(Target.Power(ftpPercent = 90.0))
                                    "HrZone" -> onTargetChange(Target.Hr(zone = 2))
                                    "HrBpm" -> onTargetChange(Target.Hr(minBpm = 140.0, maxBpm = 155.0))
                                    "Open" -> onTargetChange(Target.Free)
                                }
                            },
                        )
                    }
                }
            }
        }

        when (currentType) {
            "Pace" -> {
                val paceTarget = target as? Target.Pace
                val currentLetter = runCatching {
                    PaceLetter.valueOf(paceTarget?.zoneLabel ?: "M")
                }.getOrDefault(PaceLetter.M)

                PaceZoneSlider(
                    letter = currentLetter,
                    paceTargets = paceTargets,
                    onSelected = { l ->
                        val paceSec = paceTargets[l]?.toDouble()
                        onTargetChange(Target.Pace(zoneLabel = l.name, min = paceSec, max = paceSec))
                    },
                )
            }
            "PowerWatts" -> {
                val p = target as? Target.Power
                var minW by remember(stepKey) { mutableStateOf(p?.minWatts?.roundToInt()?.toString() ?: "200") }
                var maxW by remember(stepKey) { mutableStateOf(p?.maxWatts?.roundToInt()?.toString() ?: "220") }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = minW,
                        onValueChange = {
                            minW = it.filter(Char::isDigit)
                            onTargetChange(Target.Power(minWatts = minW.toDoubleOrNull(), maxWatts = maxW.toDoubleOrNull()))
                        },
                        label = { Text("Min Watts") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.weight(1f),
                    )
                    OutlinedTextField(
                        value = maxW,
                        onValueChange = {
                            maxW = it.filter(Char::isDigit)
                            onTargetChange(Target.Power(minWatts = minW.toDoubleOrNull(), maxWatts = maxW.toDoubleOrNull()))
                        },
                        label = { Text("Max Watts") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.weight(1f),
                    )
                }
            }
            "PowerFtpPercent" -> {
                val p = target as? Target.Power
                var pct by remember(stepKey) { mutableStateOf(p?.ftpPercent?.roundToInt()?.toString() ?: "90") }
                OutlinedTextField(
                    value = pct,
                    onValueChange = {
                        pct = it.filter(Char::isDigit).take(3)
                        onTargetChange(Target.Power(ftpPercent = pct.toDoubleOrNull() ?: 90.0))
                    },
                    label = { Text("Target % FTP") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            "HrZone" -> {
                val h = target as? Target.Hr
                var zone by remember(stepKey) { mutableStateOf(h?.zone?.toString() ?: "2") }
                OutlinedTextField(
                    value = zone,
                    onValueChange = {
                        zone = it.filter { c -> c in '1'..'5' }.take(1)
                        val z = zone.toIntOrNull()?.coerceIn(1, 5) ?: 2
                        onTargetChange(Target.Hr(zone = z))
                    },
                    label = { Text("HR Zone (1–5)") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            "HrBpm" -> {
                val h = target as? Target.Hr
                var minBpm by remember(stepKey) { mutableStateOf(h?.minBpm?.roundToInt()?.toString() ?: "140") }
                var maxBpm by remember(stepKey) { mutableStateOf(h?.maxBpm?.roundToInt()?.toString() ?: "155") }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = minBpm,
                        onValueChange = {
                            minBpm = it.filter(Char::isDigit).take(3)
                            onTargetChange(Target.Hr(minBpm = minBpm.toDoubleOrNull(), maxBpm = maxBpm.toDoubleOrNull()))
                        },
                        label = { Text("Min BPM") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.weight(1f),
                    )
                    OutlinedTextField(
                        value = maxBpm,
                        onValueChange = {
                            maxBpm = it.filter(Char::isDigit).take(3)
                            onTargetChange(Target.Hr(minBpm = minBpm.toDoubleOrNull(), maxBpm = maxBpm.toDoubleOrNull()))
                        },
                        label = { Text("Max BPM") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.weight(1f),
                    )
                }
            }
            "Open" -> {
                Text(
                    "Open effort without strict pace/power targets.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

// -------------------------------------------------------------------
// Repeat Group Card Component
// -------------------------------------------------------------------

@Composable
private fun RepeatGroupCard(
    groupKey: Any,
    group: RepeatGroup,
    childIds: List<Long>,
    paceTargets: Map<PaceLetter, Int>,
    canMoveUp: Boolean,
    canMoveDown: Boolean,
    onMoveUp: () -> Unit,
    onMoveDown: () -> Unit,
    onDelete: () -> Unit,
    onChange: (RepeatGroup, List<Long>) -> Unit,
    modifier: Modifier = Modifier,
) {
    val safeChildIds = remember(group.steps.size, childIds) {
        if (childIds.size == group.steps.size) {
            childIds
        } else {
            val base = (childIds.maxOrNull() ?: 0L)
            List(group.steps.size) { idx -> childIds.getOrElse(idx) { base + idx + 1L } }
        }
    }
    Card(
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainer,
        ),
        modifier = modifier
            .fillMaxWidth()
            .border(1.5.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.4f), RoundedCornerShape(18.dp)),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            // Header: Times × Reps + Controls
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        Icons.Outlined.Repeat,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.size(20.dp),
                    )
                    var repsText by remember(groupKey) { mutableStateOf(group.times.toString()) }
                    OutlinedTextField(
                        value = repsText,
                        onValueChange = {
                            repsText = it.filter(Char::isDigit).take(2)
                            val t = repsText.toIntOrNull()?.coerceIn(1, 99) ?: 1
                            onChange(group.copy(times = t), safeChildIds)
                        },
                        label = { Text("Repeats (×)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        singleLine = true,
                        modifier = Modifier.width(110.dp),
                    )
                }

                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconButton(onClick = onMoveUp, enabled = canMoveUp) {
                        Icon(Icons.Outlined.KeyboardArrowUp, contentDescription = "Move Up", modifier = Modifier.size(20.dp))
                    }
                    IconButton(onClick = onMoveDown, enabled = canMoveDown) {
                        Icon(Icons.Outlined.KeyboardArrowDown, contentDescription = "Move Down", modifier = Modifier.size(20.dp))
                    }
                    IconButton(onClick = onDelete) {
                        Icon(Icons.Outlined.Delete, contentDescription = "Delete", modifier = Modifier.size(20.dp), tint = MaterialTheme.colorScheme.error)
                    }
                }
            }

            // Optional Group Label
            OutlinedTextField(
                value = group.label ?: "",
                onValueChange = { onChange(group.copy(label = it.ifBlank { null }), safeChildIds) },
                label = { Text("Set Label (e.g. 4x800m Repeats)") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )

            // Inner steps
            Text(
                "Steps in set (${group.steps.size}):",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.primary,
            )

            group.steps.forEachIndexed { innerIndex, node ->
                if (node is StructuredStep) {
                    val childId = safeChildIds[innerIndex]
                    key(childId) {
                        StepCard(
                            stepKey = Pair(groupKey, childId),
                            step = node,
                            paceTargets = paceTargets,
                            canMoveUp = innerIndex > 0,
                            canMoveDown = innerIndex < group.steps.lastIndex,
                            onMoveUp = {
                                if (innerIndex <= 0 || innerIndex >= group.steps.size) return@StepCard
                                val list = group.steps.toMutableList()
                                val item = list.removeAt(innerIndex)
                                list.add(innerIndex - 1, item)
                                val ids = safeChildIds.toMutableList()
                                val movedId = ids.removeAt(innerIndex)
                                ids.add(innerIndex - 1, movedId)
                                onChange(group.copy(steps = list), ids)
                            },
                            onMoveDown = {
                                if (innerIndex < 0 || innerIndex >= group.steps.lastIndex) return@StepCard
                                val list = group.steps.toMutableList()
                                val item = list.removeAt(innerIndex)
                                list.add(innerIndex + 1, item)
                                val ids = safeChildIds.toMutableList()
                                val movedId = ids.removeAt(innerIndex)
                                ids.add(innerIndex + 1, movedId)
                                onChange(group.copy(steps = list), ids)
                            },
                            onDelete = {
                                if (innerIndex !in group.steps.indices) return@StepCard
                                val list = group.steps.toMutableList()
                                list.removeAt(innerIndex)
                                val ids = safeChildIds.toMutableList()
                                ids.removeAt(innerIndex)
                                onChange(group.copy(steps = list), ids)
                            },
                            onChange = { updated ->
                                if (innerIndex !in group.steps.indices) return@StepCard
                                val list = group.steps.toMutableList()
                                list[innerIndex] = updated
                                onChange(group.copy(steps = list), safeChildIds)
                            },
                        )
                    }
                }
            }

            // Add step inside repeat
            TextButton(
                onClick = {
                    val newInner = StructuredStep(
                        kind = "work",
                        label = "Interval",
                        duration = Duration.Distance(400.0),
                        target = Target.Pace(zoneLabel = "I"),
                    )
                    val nextId = (safeChildIds.maxOrNull() ?: 0L) + 1L
                    onChange(group.copy(steps = group.steps + newInner), safeChildIds + nextId)
                },
                modifier = Modifier.fillMaxWidth(),
            ) {
                Icon(Icons.Outlined.Add, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(4.dp))
                Text("Add step inside repeat block")
            }
        }
    }
}

// -------------------------------------------------------------------
// Daniels Pace Picker Slider
// -------------------------------------------------------------------

@Composable
private fun PaceZoneSlider(
    letter: PaceLetter,
    paceTargets: Map<PaceLetter, Int>,
    onSelected: (PaceLetter) -> Unit,
    modifier: Modifier = Modifier,
) {
    val zoneColor = paceZoneColor(letter)
    Column(modifier, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
            "Pace · ${paceLabel(letter)} — ${Format.pace(paceTargets[letter]?.toDouble())} /km",
            style = MaterialTheme.typography.labelMedium,
            color = zoneColor,
            fontWeight = FontWeight.SemiBold,
        )
        Slider(
            value = PACE_LETTERS.indexOf(letter).toFloat(),
            onValueChange = { v ->
                onSelected(PACE_LETTERS[v.roundToInt().coerceIn(0, PACE_LETTERS.lastIndex)])
            },
            valueRange = 0f..PACE_LETTERS.lastIndex.toFloat(),
            steps = PACE_LETTERS.size - 2,
            colors = SliderDefaults.colors(
                thumbColor = zoneColor,
                activeTrackColor = zoneColor,
                inactiveTrackColor = MaterialTheme.colorScheme.surfaceContainerHighest,
            ),
        )
        Row(Modifier.fillMaxWidth().height(20.dp)) {
            PACE_LETTERS.forEachIndexed { i, l ->
                val selected = l == letter
                val c = paceZoneColor(l)
                Box(
                    Modifier
                        .weight(if (i == 0 || i == PACE_LETTERS.lastIndex) 1f else 2f)
                        .fillMaxHeight()
                        .padding(horizontal = 1.dp)
                        .clip(RoundedCornerShape(4.dp))
                        .background(if (selected) c else c.copy(alpha = 0.30f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        l.name,
                        style = MaterialTheme.typography.labelSmall,
                        color = if (selected) {
                            if (c.luminance() > 0.179f) Color(0xFF111316) else Color.White
                        } else {
                            MaterialTheme.colorScheme.onSurfaceVariant
                        },
                        fontWeight = if (selected) FontWeight.Bold else null,
                    )
                }
            }
        }
    }
}

@Composable
private fun paceZoneColor(letter: PaceLetter): Color = when (letter) {
    PaceLetter.E -> MaterialTheme.semanticColors.ctl
    PaceLetter.M -> MaterialTheme.semanticColors.tsb
    PaceLetter.T -> MaterialTheme.semanticColors.atl
    PaceLetter.I -> MaterialTheme.colorScheme.error
    PaceLetter.R -> MaterialTheme.colorScheme.tertiary
}

private fun paceLabel(letter: PaceLetter): String = when (letter) {
    PaceLetter.E -> "Easy"
    PaceLetter.M -> "Marathon"
    PaceLetter.T -> "Threshold"
    PaceLetter.I -> "Interval"
    PaceLetter.R -> "Repetition"
}
