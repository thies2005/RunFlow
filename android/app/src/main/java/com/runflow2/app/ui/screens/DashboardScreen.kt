package com.runflow2.app.ui.screens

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
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.DirectionsRun
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.EmojiEvents
import androidx.compose.material.icons.outlined.Favorite
import androidx.compose.material.icons.outlined.Flag
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.Speed
import androidx.compose.material.icons.outlined.Timer
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material.icons.outlined.Undo
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.runflow2.app.AppContainer
import com.runflow2.app.core.math.VdotMath
import com.runflow2.app.core.util.DistanceUnit
import com.runflow2.app.core.util.Format
import com.runflow2.app.core.util.LoginPrompt
import com.runflow2.app.data.repo.AppSettings
import com.runflow2.app.data.repo.DashboardWidget
import com.runflow2.app.data.repo.CountdownStyle
import com.runflow2.app.data.repo.WorkoutCardStyle
import com.runflow2.app.data.repo.raceType
import com.runflow2.app.data.scheduledDay
import com.runflow2.app.domain.analytics.AnalyticsBundle
import com.runflow2.app.ui.components.DailyFormSheet
import com.runflow2.app.ui.components.InfoChip
import com.runflow2.app.ui.components.ProgressRing
import com.runflow2.app.ui.components.SectionTitle
import com.runflow2.app.ui.components.StatTile
import com.runflow2.app.ui.components.WeeklyVolumeBars
import com.runflow2.app.ui.components.WorkoutVisuals
import com.runflow2.app.ui.components.themedColor
import com.runflow2.app.ui.theme.semanticColors
import com.runflow2.app.domain.model.TsbStatus
import com.runflow2.app.domain.model.WorkoutType
import com.runflow2.app.domain.plan.AdaptationMode
import com.runflow2.app.domain.plan.SmartScheduler
import com.runflow2.app.domain.plan.TriathlonTimeEstimator
import com.runflow2.app.domain.plan.vdotFromThresholdPaceSecPerKm
import com.runflow2.app.domain.readiness.DataConfidence
import com.runflow2.app.domain.readiness.ReadinessResult
import com.runflow2.app.domain.readiness.ReadinessScoring
import com.runflow2.app.domain.readiness.ReadinessState
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.LocalTime
import java.time.temporal.ChronoUnit
import kotlin.math.abs
import kotlin.math.roundToInt

private val WHITESPACE_REGEX = Regex("\\s+")

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class, ExperimentalLayoutApi::class)
@Composable
fun DashboardScreen(
    container: AppContainer,
    onOpenActivity: (String) -> Unit,
    onOpenAnalyticsSection: (String?) -> Unit,
    onStartWorkout: (String?) -> Unit,
    onCreatePlan: () -> Unit,
    onOpenActivities: () -> Unit,
    onOpenPlan: () -> Unit = {},
    onEditIntervals: (String) -> Unit = {},
    onLogin: () -> Unit = {},
) {
    val settings by container.settings.settings.collectAsStateWithLifecycle(initialValue = AppSettings())
    val unit = if (settings.useImperial) DistanceUnit.IMPERIAL else DistanceUnit.METRIC
    // Evaluated on every recomposition so "this week" rolls over at midnight
    // instead of freezing to the date of the first composition.
    val today = LocalDate.now()

    val activities by container.repository.activities.collectAsStateWithLifecycle(initialValue = emptyList())
    val activeGoal by container.repository.activeGoal.collectAsStateWithLifecycle(initialValue = null)
    val workouts = activeGoal?.let { goal ->
        remember(container, goal.id) { container.repository.workoutsForGoal(goal.id) }
            .collectAsStateWithLifecycle(initialValue = emptyList()).value
    } ?: emptyList()
    // Athlete profile powers the greeting + initials avatar (same pattern as AthleteScreen).
    val profileFlow = remember(container) { container.repository.profile.map { Pair(true, it) } }
    val profileState by profileFlow.collectAsStateWithLifecycle(initialValue = Pair(false, null))
    val profile = profileState.second

    // ---- sign-in nudge: shows until signed in, permanently dismissed, or snoozed ----
    // Gated on auth.initialized so the dialog can't flash for an already
    // signed-in user while the persisted session is still being restored.
    val auth by container.authStore.state.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val snackbarHostState = remember { SnackbarHostState() }
    var dismissedAdaptations by rememberSaveable { mutableStateOf(setOf<String>()) }
    var loginPromptHidden by remember { mutableStateOf(false) }
    var showDailyForm by remember { mutableStateOf(false) }
    var showCustomization by remember { mutableStateOf(false) }
    var showCompleteSheetForWorkout by remember { mutableStateOf<com.runflow2.app.data.db.WorkoutEntity?>(null) }
    var selectedWorkoutId by rememberSaveable { mutableStateOf<String?>(null) }
    var deleteConfirmWorkout by remember { mutableStateOf<com.runflow2.app.data.db.WorkoutEntity?>(null) }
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
    val now = remember { System.currentTimeMillis() }
    val showLoginPrompt = auth.initialized &&
        settings.connectionEnabled &&
        settings.serverUrl.isNotBlank() &&
        !loginPromptHidden && LoginPrompt.shouldShow(
        loggedIn = auth.loggedIn,
        dismissed = settings.loginPromptDismissed,
        remindAt = settings.loginPromptRemindAt,
        now = now,
        offlineModeChosen = settings.offlineModeChosen,
    )

    val analytics by produceState<AnalyticsBundle?>(null, activities, settings.primaryLoadMetric, settings.ftpWatts, settings.autoEstimateFtp, settings.includeCrossTraining, settings.effectiveVo2maxCorrection) {
        value = container.repository.analytics(365)
    }

    // ---- recovery square input: keep todayRow separate from fallback displayEntry ----
    val recentDailyEntriesFlow = remember(container, today) {
        container.repository.dailyEntryRangeFlow(today.minusDays(7), today)
    }
    val recentDailyEntries by recentDailyEntriesFlow
        .collectAsStateWithLifecycle(initialValue = emptyList())
    val todayRow = remember(recentDailyEntries, today) {
        recentDailyEntries.find { it.date == today.toString() }
    }
    val displayEntry = remember(recentDailyEntries, todayRow) {
        todayRow?.takeIf { it.score != null }
            ?: recentDailyEntries.lastOrNull { it.score != null }
            ?: todayRow
    }
    LaunchedEffect(todayRow?.date, todayRow?.score, todayRow?.updatedAt) {
        val e = todayRow ?: return@LaunchedEffect
        val hasBiometrics = e.restingHr != null || e.hrvMs != null || e.sleepMinutes != null ||
            e.exhaustionLevel != null || e.muscleSoreness != null || e.stressLevel != null
        if (e.score == null && hasBiometrics) {
            runCatching { LocalDate.parse(e.date) }.getOrNull()?.let { day ->
                container.repository.recomputeDailyReadiness(day)
            }
        }
    }

    var hidePlanReminder by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf(false) }
    val weekStart = today.with(DayOfWeek.MONDAY)
    val weekActivities = remember(activities, weekStart, today) {
        activities.filter {
            val d = Format.localDate(it.startDate)
            !d.isBefore(weekStart) && !d.isAfter(today)
        }
    }
    val runsThisWeek = remember(weekActivities) { weekActivities.count { it.type == "RUN" } }
    val ridesThisWeek = remember(weekActivities) { weekActivities.count { Format.isRideType(it.type) } }
    val otherThisWeek = weekActivities.size - runsThisWeek - ridesThisWeek
    val todayWorkouts = remember(workouts, today) { workouts.filter { it.scheduledDay() == today } }

    // Pull-to-refresh runs a full sync including the server-side Strava
    // import; the analytics produceState re-runs on its own once Room updates.
    val syncStatus by container.syncManager.status.collectAsStateWithLifecycle()
    val scrollBehavior = TopAppBarDefaults.pinnedScrollBehavior()
    PullToRefreshBox(
        isRefreshing = syncStatus.running,
        onRefresh = {
            container.appScope.launch {
                container.syncManager.syncNow("pull-refresh", forceStrava = true)
            }
        },
        modifier = Modifier.fillMaxSize(),
    ) {
        Scaffold(
            modifier = Modifier.nestedScroll(scrollBehavior.nestedScrollConnection),
            snackbarHost = { SnackbarHost(snackbarHostState) },
            topBar = {
                TopAppBar(
                    title = {
                        Column {
                            Text("RunFlow", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
                            Text(
                                Format.dateWithYear(today),
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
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
            LazyColumn(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                // ---- Greeting header ----
                if (activities.any { it.isDemo }) {
                    item { Text("Sample history is displayed. Sample activities are excluded from training calibration. Use Settings → Reset local data to start empty.") }
                }
                if (profileState.first && profile == null) {
                    item { Text("Welcome. Add your profile and record or import an activity to personalize training.") }
                }
                item {
                    val nameWords = (profile?.name?.trim() ?: "")
                        .split(WHITESPACE_REGEX)
                        .filter { it.isNotBlank() }
                    val firstName = nameWords.firstOrNull() ?: "athlete"
                    val initials = nameWords.take(2)
                        .mapNotNull { word -> word.firstOrNull()?.uppercaseChar() }
                        .joinToString("")
                    Row(
                        Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(
                                "${greetingFor(LocalTime.now())}, $firstName",
                                style = MaterialTheme.typography.titleLarge,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                        TextButton(onClick = { showCustomization = true }) { Text("Edit widgets") }
                    }
                }

                if (DashboardWidget.EFFORT in settings.customization.visibleWidgets) item {
                    DashboardEffortCard(settings, activities, workouts, today, unit)
                }
                if (DashboardWidget.SPORT in settings.customization.visibleWidgets) item {
                    DashboardSportMetrics(settings, analytics, activities, today, unit, onOpenAnalytics = onOpenAnalyticsSection)
                }

                // ---- Recovery + Form quick squares ----
                if (DashboardWidget.RECOVERY in settings.customization.visibleWidgets || DashboardWidget.FORM in settings.customization.visibleWidgets) item {
                    val a = analytics
                    val entry = displayEntry
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        // Recovery — today's readiness; tap for the detailed trends
                        val stateColor = readinessColor(entry?.state)
                        if (DashboardWidget.RECOVERY in settings.customization.visibleWidgets) Card(
                            shape = MetricCardShape,
                            colors = CardDefaults.cardColors(
                                containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
                            ),
                            modifier = Modifier
                                .weight(1f)
                                .clickable {
                                    if (entry == null) showDailyForm = true
                                    else onOpenAnalyticsSection("recovery")
                                },
                        ) {
                            Column(
                                Modifier.padding(16.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Box(
                                        Modifier
                                            .size(10.dp)
                                            .background(stateColor, CircleShape),
                                    )
                                    Text(
                                        "Recovery",
                                        style = MaterialTheme.typography.titleSmall,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                }
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Text(
                                        entry?.score?.roundToInt()?.toString() ?: "—",
                                        style = MaterialTheme.typography.headlineLarge,
                                        fontWeight = FontWeight.Bold,
                                        color = if (entry != null) stateColor
                                        else MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                    if (entry?.state != null) {
                                        InfoChip(
                                            text = entry.state.replaceFirstChar { it.uppercase() },
                                            container = stateColor.copy(alpha = 0.15f),
                                            contentColor = stateColor,
                                        )
                                    }
                                }
                                Text(
                                    when {
                                        entry == null -> "Tap to log how you feel"
                                        else -> {
                                            val dayPrefix = when (entry.date) {
                                                today.toString() -> null
                                                today.minusDays(1).toString() -> "Yesterday"
                                                else -> runCatching { Format.date(LocalDate.parse(entry.date)) }.getOrNull()
                                            }
                                            val isEstimated = entry.confidence.equals("estimated", ignoreCase = true)
                                            val vitals = listOfNotNull(
                                                entry.restingHr?.let { "$it bpm" },
                                                entry.hrvMs?.let { "${it.roundToInt()} ms" },
                                            ).joinToString(" · ")
                                            val missing = if (entry.score != null && (isEstimated || entry.sleepMinutes == null || entry.hrvMs == null)) {
                                                buildList {
                                                    if (entry.sleepMinutes == null) add("sleep")
                                                    if (entry.hrvMs == null) add("HRV")
                                                    if (entry.restingHr == null) add("RHR")
                                                }
                                            } else emptyList()
                                            val parts = buildList {
                                                if (dayPrefix != null) add(dayPrefix)
                                                if (isEstimated) add("Est.")
                                                if (vitals.isNotEmpty()) add(vitals)
                                                if (missing.isNotEmpty()) add("missing ${missing.joinToString(" & ")}")
                                            }
                                            when {
                                                parts.isNotEmpty() -> parts.joinToString(" · ")
                                                dayPrefix != null -> "$dayPrefix · tap for details"
                                                else -> "Tap for recovery details"
                                            }
                                        }
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                        // Form — fitness/fatigue status; tap for the detailed trends
                        val status = a?.tsbStatus ?: TsbStatus.NEUTRAL
                        if (DashboardWidget.FORM in settings.customization.visibleWidgets) Card(
                            shape = MetricCardShape,
                            colors = CardDefaults.cardColors(
                                containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
                            ),
                            modifier = Modifier
                                .weight(1f)
                                .clickable { onOpenAnalyticsSection("form") },
                        ) {
                            Column(
                                Modifier.padding(16.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Box(
                                        Modifier
                                            .size(10.dp)
                                            .background(status.themedColor(), CircleShape),
                                    )
                                    Text(
                                        "Form",
                                        style = MaterialTheme.typography.titleSmall,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                }
                                Text(
                                    status.label,
                                    style = MaterialTheme.typography.headlineLarge,
                                    fontWeight = FontWeight.Bold,
                                    color = status.themedColor(),
                                )
                                Text(
                                    "TSB ${if (a != null && a.tsb > 0) "+" else ""}${Format.roundedIntOrDash(a?.tsb)} · CTL ${Format.roundedIntOrDash(a?.ctl)} · ATL ${Format.roundedIntOrDash(a?.atl)}",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }

                // ---- Race countdown ----
                if (DashboardWidget.PLAN in settings.customization.visibleWidgets && activeGoal != null) {
                    item {
                        val goal = activeGoal!!
                        val raceDate = Format.localDate(goal.raceDate)
                        val daysToGo = ChronoUnit.DAYS.between(today, raceDate)
                        val done = workouts.count { it.isCompleted }
                        val total = workouts.size
                        val a = analytics
                        val race = goal.raceType()
                        // "Now" projection: the HR-based aerobic VO2max is the
                        // primary race-prediction VO2max (training VDOT is the
                        // fallback), penalised by the current marathon shape.
                        // Triathlon goals project the WHOLE race (swim + T1 +
                        // bike + T2 + run) — a run-distance prediction would
                        // show just the run leg (~1:40 for a middle distance).
                        val vo2 = a?.aerobicVo2max ?: a?.effectiveVdot
                        val nowPredicted = if (race.tri) {
                            vo2?.let { TriathlonTimeEstimator.estimate(it, race)?.projected?.totalSeconds }
                        } else {
                            (goal.customDistanceKm ?: race.distanceKm)?.let { km ->
                                vo2?.let {
                                    VdotMath.predictTimeWithShapeSec(
                                        it,
                                        km * 1000.0,
                                        a?.marathonShape?.roundToInt() ?: 100,
                                    )?.toInt()
                                }
                            }
                        }
                        Card(
                            shape = CardShape,
                            colors = CardDefaults.cardColors(
                                containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
                            ),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { onOpenPlan() },
                        ) {
                            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                                if (settings.customization.countdownStyle == CountdownStyle.BOXES) {
                                    Text(goal.name, style = MaterialTheme.typography.titleMedium)
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                        Column(Modifier.weight(1f)) {
                                            Text("$daysToGo", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
                                            Text(if (daysToGo == 1L) "day to go" else "days to go", style = MaterialTheme.typography.labelMedium)
                                        }
                                        Column(Modifier.weight(1f)) {
                                            Text("$done / $total", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
                                            Text("workouts completed", style = MaterialTheme.typography.labelMedium)
                                        }
                                    }
                                    Text("${goal.raceType().label} · ${Format.dateWithYear(raceDate)}", style = MaterialTheme.typography.bodySmall)
                                    if (goal.targetTimeSec != null) Text("Goal ${Format.duration(goal.targetTimeSec)} · Now ${nowPredicted?.let { Format.duration(it) } ?: "—"}", style = MaterialTheme.typography.bodyMedium)
                                } else {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Icon(
                                        Icons.Outlined.EmojiEvents, null,
                                        tint = MaterialTheme.colorScheme.primary,
                                    )
                                    Column(Modifier.weight(1f)) {
                                        Text(goal.name, style = MaterialTheme.typography.titleMedium)
                                        Text(
                                            "${goal.raceType().label} · ${Format.dateWithYear(raceDate)}",
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                    Column(horizontalAlignment = Alignment.End) {
                                        Text(
                                            "$daysToGo",
                                            style = MaterialTheme.typography.headlineMedium,
                                            fontWeight = FontWeight.Bold,
                                            color = MaterialTheme.colorScheme.primary,
                                        )
                                        Text(
                                            if (daysToGo == 1L) "day to go" else "days to go",
                                            style = MaterialTheme.typography.labelMedium,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                }

                                LinearProgressIndicator(
                                    progress = { done.toFloat() / total.coerceAtLeast(1) },
                                    modifier = Modifier.fillMaxWidth(),
                                )
                                Text(
                                    "$done of $total workouts completed",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )

                                if (goal.targetTimeSec != null) {
                                    Row(
                                        Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Column {
                                            Text("Goal", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                            Text(Format.duration(goal.targetTimeSec), style = MaterialTheme.typography.titleMedium)
                                        }
                                        Column(horizontalAlignment = Alignment.End) {
                                            Text("Now", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                            Text(
                                                nowPredicted?.let { Format.duration(it) } ?: "—",
                                                style = MaterialTheme.typography.titleMedium,
                                                color = MaterialTheme.colorScheme.primary,
                                            )
                                        }
                                    }
                                }
                                }
                            }
                        }
                    }
                } else if (DashboardWidget.PLAN in settings.customization.visibleWidgets && !hidePlanReminder) {
                    item {
                        Card(
                            shape = CardShape,
                            colors = CardDefaults.cardColors(
                                containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
                            ),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { onCreatePlan() },
                        ) {
                            Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                                Icon(Icons.Outlined.Flag, null, tint = MaterialTheme.colorScheme.primary)
                                Spacer(Modifier.width(12.dp))
                                Column(Modifier.weight(1f)) {
                                    Text("No active goal", style = MaterialTheme.typography.titleMedium)
                                    Text(
                                        "Build a personalized training plan",
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                                TextButton(onClick = { hidePlanReminder = true }) {
                                    Text("Hide")
                                }
                                Icon(Icons.Outlined.Add, null, tint = MaterialTheme.colorScheme.primary)
                            }
                        }
                    }
                }

                // ---- Today's workout ----
                if (DashboardWidget.WORKOUT in settings.customization.visibleWidgets && todayWorkouts.isNotEmpty()) {
                    item {
                        SectionTitle("Today")
                        Spacer(Modifier.height(8.dp))
                        todayWorkouts.forEach { w ->
                            val type = runCatching { WorkoutType.valueOf(w.workoutType) }.getOrDefault(WorkoutType.EASY)
                            val visual = WorkoutVisuals.themedForType(type)
                            val readinessScore = todayRow?.score
                            val isUncompletedNonRest = !w.isCompleted && type != WorkoutType.REST

                            // Auto-link confirmation banner (Decision U2)
                            if (w.suggestedActivityId != null) {
                                val suggestedAct = activities.firstOrNull { it.id == w.suggestedActivityId }
                                val actName = suggestedAct?.name ?: "Activity"
                                Card(
                                    shape = RoundedCornerShape(16.dp),
                                    colors = CardDefaults.cardColors(
                                        containerColor = MaterialTheme.colorScheme.secondaryContainer.copy(alpha = 0.5f),
                                    ),
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(top = 8.dp),
                                ) {
                                    Row(
                                        modifier = Modifier.padding(14.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        Text(
                                            "🔗 Link \"$actName\" to this workout?",
                                            style = MaterialTheme.typography.bodyMedium,
                                            fontWeight = FontWeight.Medium,
                                            modifier = Modifier.weight(1f),
                                        )
                                        TextButton(
                                            onClick = {
                                                scope.launch {
                                                    container.repository.acceptSuggestedActivityLink(w.id)
                                                }
                                            },
                                        ) {
                                            Text("Accept", fontWeight = FontWeight.Bold)
                                        }
                                        TextButton(
                                            onClick = {
                                                scope.launch {
                                                    container.repository.dismissSuggestedActivityLink(w.id)
                                                }
                                            },
                                        ) {
                                            Text("Dismiss")
                                        }
                                    }
                                }
                            }

                            // 1-tap Undo banner if workout has an active adaptation
                            if (w.adaptationType != null) {
                                Card(
                                    shape = RoundedCornerShape(14.dp),
                                    colors = CardDefaults.cardColors(
                                        containerColor = MaterialTheme.colorScheme.tertiaryContainer.copy(alpha = 0.4f),
                                    ),
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(top = 8.dp),
                                ) {
                                    Row(
                                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        Text(
                                            when {
                                                w.adaptationType == "REDUCE" && w.description.startsWith("[Swapped to Easy]") -> "Adapted: Swapped to Easy"
                                                w.adaptationType == "REDUCE" -> "Adapted: Volume reduced (-25%)"
                                                else -> "Adapted: Rescheduled"
                                            },
                                            style = MaterialTheme.typography.bodySmall,
                                            fontWeight = FontWeight.Medium,
                                            modifier = Modifier.weight(1f),
                                        )
                                        TextButton(
                                            onClick = {
                                                scope.launch {
                                                    val undone = container.repository.undoLastEdit(w.goalId)
                                                    if (undone) {
                                                        snackbarHostState.showSnackbar("Adaptation undone")
                                                    }
                                                }
                                            },
                                        ) {
                                            Icon(Icons.Outlined.Undo, contentDescription = null, modifier = Modifier.size(16.dp))
                                            Spacer(Modifier.width(4.dp))
                                            Text("Undo")
                                        }
                                    }
                                }
                            }

                            Card(
                                shape = CardShape,
                                colors = CardDefaults.cardColors(
                                    containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
                                ),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(top = 8.dp)
                                    .clickable { selectedWorkoutId = w.id },
                            ) {
                                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Box(
                                            Modifier
                                                .size(40.dp)
                                                .background(visual.container, CircleShape),
                                            contentAlignment = Alignment.Center,
                                        ) {
                                            Icon(visual.icon, type.label, tint = visual.color)
                                        }
                                        Spacer(Modifier.width(12.dp))
                                        Column(Modifier.weight(1f)) {
                                            Text(
                                                w.customName?.takeIf { it.isNotBlank() } ?: type.label,
                                                style = MaterialTheme.typography.titleMedium,
                                                maxLines = 2,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            if (settings.customization.workoutStyle == WorkoutCardStyle.DETAILED) Text(
                                                Format.workoutInstructions(w.description, unit, w.webWorkoutType != null),
                                                style = MaterialTheme.typography.bodyMedium,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                maxLines = 2,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        }
                                        if (type != WorkoutType.REST) {
                                            IconButton(
                                                onClick = { onEditIntervals(w.id) },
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
                                    FlowRow(
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        verticalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        w.targetDistanceKm?.let {
                                            InfoChip(Format.distance(it, unit), icon = Icons.Outlined.DirectionsRun)
                                        }
                                        Format.paceLabelFor(w.workoutType, w.targetPaceSecPerKm?.toDouble(), unit)?.let {
                                            InfoChip(it, icon = Icons.Outlined.Speed)
                                        }
                                        w.targetDurationSec?.let {
                                            InfoChip(Format.duration(it), icon = Icons.Outlined.Timer)
                                        }
                                    }

                                    // Adaptive Today Card (< 65: Reduce Today + Reschedule)
                                    val showAdaptivePrompt = readinessScore != null &&
                                        readinessScore < 65.0 &&
                                        isUncompletedNonRest &&
                                        w.id !in dismissedAdaptations &&
                                        w.adaptationType == null

                                    if (showAdaptivePrompt) {
                                        val readinessResult = ReadinessResult(
                                            compositeScore = readinessScore!!,
                                            state = when {
                                                readinessScore >= 50.0 -> ReadinessState.MODERATE
                                                readinessScore >= 30.0 -> ReadinessState.REDUCED
                                                else -> ReadinessState.REST
                                            },
                                            confidence = DataConfidence.FULL,
                                            componentScores = emptyList(),
                                            reasons = emptyList(),
                                            adaptationType = if (readinessScore < 50.0) {
                                                com.runflow2.app.domain.readiness.AdaptationType.SWAP_TO_EASY
                                            } else {
                                                com.runflow2.app.domain.readiness.AdaptationType.VOLUME_REDUCTION
                                            },
                                        )
                                        val reduceAdaptation = ReadinessScoring.buildReduceAdaptation(w, readinessResult)
                                        val reduceLabel = reduceAdaptation?.title ?: if (readinessScore < 50.0) "Swap to Easy" else "Reduce Today (-25%)"

                                        val rescheduleAdaptation = ReadinessScoring.buildRescheduleAdaptation(w, workouts, readinessResult, today)
                                        val targetDate = rescheduleAdaptation?.recommendedDate
                                            ?: SmartScheduler.findSmartRescheduleDay(w, workouts, today)
                                        val dayName = targetDate?.dayOfWeek?.name?.lowercase()?.replaceFirstChar { it.uppercase() }
                                        val rescheduleLabel = if (dayName != null) "Reschedule (Move to $dayName)" else "Reschedule"

                                        Card(
                                            shape = RoundedCornerShape(16.dp),
                                            colors = CardDefaults.cardColors(
                                                containerColor = MaterialTheme.semanticColors.statusFatigued.copy(alpha = 0.12f),
                                            ),
                                            modifier = Modifier.fillMaxWidth(),
                                        ) {
                                            Column(
                                                modifier = Modifier.padding(12.dp),
                                                verticalArrangement = Arrangement.spacedBy(8.dp),
                                            ) {
                                                Row(
                                                    verticalAlignment = Alignment.CenterVertically,
                                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                                ) {
                                                    Icon(
                                                        Icons.Outlined.Tune,
                                                        contentDescription = null,
                                                        tint = MaterialTheme.semanticColors.statusFatigued,
                                                        modifier = Modifier.size(18.dp),
                                                    )
                                                    Text(
                                                        "Low Readiness (${readinessScore.roundToInt()})",
                                                        style = MaterialTheme.typography.titleSmall,
                                                        fontWeight = FontWeight.SemiBold,
                                                    )
                                                }
                                                Text(
                                                    "Adapt today's session to aid recovery and avoid excessive strain.",
                                                    style = MaterialTheme.typography.bodySmall,
                                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                )
                                                Row(
                                                    modifier = Modifier.fillMaxWidth(),
                                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                                ) {
                                                    val isSwapToEasy = readinessResult.adaptationType == com.runflow2.app.domain.readiness.AdaptationType.SWAP_TO_EASY
                                                    OutlinedButton(
                                                        onClick = {
                                                            scope.launch {
                                                                val adaptMode = if (isSwapToEasy) AdaptationMode.SWAP_TO_EASY else AdaptationMode.REDUCE
                                                                val snackbarMsg = if (isSwapToEasy) "Swapped to Easy" else "Workout volume reduced by 25%"
                                                                container.repository.applyWorkoutAdaptation(w.id, adaptMode)
                                                                val res = snackbarHostState.showSnackbar(
                                                                    message = snackbarMsg,
                                                                    actionLabel = "Undo",
                                                                    duration = SnackbarDuration.Short,
                                                                )
                                                                if (res == SnackbarResult.ActionPerformed) {
                                                                    container.repository.undoLastEdit(w.goalId)
                                                                }
                                                            }
                                                        },
                                                        modifier = Modifier.weight(1f),
                                                    ) {
                                                        Text(reduceLabel, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelSmall)
                                                    }
                                                    if (targetDate != null) {
                                                        OutlinedButton(
                                                            onClick = {
                                                                scope.launch {
                                                                    val moved = container.repository.applyWorkoutAdaptation(
                                                                        w.id, AdaptationMode.RESCHEDULE, targetDate,
                                                                    )
                                                                    if (!moved) {
                                                                        snackbarHostState.showSnackbar("Schedule changed. Review the workout and try again.")
                                                                        return@launch
                                                                    }
                                                                    val res = snackbarHostState.showSnackbar(
                                                                        message = "Workout moved to $dayName",
                                                                        actionLabel = "Undo",
                                                                        duration = SnackbarDuration.Short,
                                                                    )
                                                                    if (res == SnackbarResult.ActionPerformed) {
                                                                        container.repository.undoLastEdit(w.goalId)
                                                                    }
                                                                }
                                                            },
                                                            modifier = Modifier.weight(1f),
                                                        ) {
                                                            Text(rescheduleLabel, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelSmall)
                                                        }
                                                    }
                                                }
                                                Row(
                                                    modifier = Modifier.fillMaxWidth(),
                                                    horizontalArrangement = Arrangement.End,
                                                ) {
                                                    TextButton(
                                                        onClick = {
                                                            dismissedAdaptations = dismissedAdaptations + w.id
                                                        },
                                                    ) {
                                                        Text("Keep Original", style = MaterialTheme.typography.labelMedium)
                                                    }
                                                }
                                            }
                                        }
                                    }

                                    if (!w.isCompleted && type != WorkoutType.REST) {
                                        if (w.canRecordInApp(type)) {
                                            Row(
                                                Modifier.fillMaxWidth(),
                                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                            ) {
                                                Button(
                                                    onClick = { onStartWorkout(w.id) },
                                                    modifier = Modifier.weight(1f),
                                                ) {
                                                    Icon(Icons.Outlined.PlayArrow, contentDescription = null)
                                                    Spacer(Modifier.width(6.dp))
                                                    Text("Start")
                                                }
                                                FilledTonalButton(
                                                    onClick = { showCompleteSheetForWorkout = w },
                                                    modifier = Modifier.weight(1f),
                                                ) {
                                                    Icon(Icons.Outlined.Check, contentDescription = null)
                                                    Spacer(Modifier.width(6.dp))
                                                    Text("Complete")
                                                }
                                            }
                                        } else {
                                            Button(
                                                onClick = { showCompleteSheetForWorkout = w },
                                                modifier = Modifier.fillMaxWidth(),
                                            ) {
                                                Icon(Icons.Outlined.Check, contentDescription = null)
                                                Spacer(Modifier.width(6.dp))
                                                Text("Complete")
                                            }
                                        }
                                    } else if (w.isCompleted) {
                                        val linkedAct = activities.firstOrNull { it.id == w.activityId || (it.serverId != null && it.serverId == w.activityId) }
                                        Row(
                                            Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            InfoChip(
                                                if (linkedAct != null) "✓ ${linkedAct.name}" else "✓ Completed",
                                                container = MaterialTheme.colorScheme.secondaryContainer,
                                                contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                                            )
                                            TextButton(onClick = { showCompleteSheetForWorkout = w }) {
                                                Text(if (linkedAct != null) "Relink 🔗" else "Link activity 🔗")
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // ---- Recent activities ----
                item {
                    SectionTitle(
                        "Recent activities",
                        trailing = {
                            TextButton(onClick = onOpenActivities) { Text("All") }
                        },
                    )
                }
                val recent = activities.take(5)
                items(recent, key = { it.id }) { a ->
                    Card(
                        shape = CardShape,
                        colors = CardDefaults.cardColors(
                            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onOpenActivity(a.id) },
                    ) {
                        Row(
                            Modifier.padding(14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            val type = runCatching { WorkoutType.valueOf(a.trainingType ?: "EASY") }
                                .getOrDefault(WorkoutType.EASY)
                            val visual = WorkoutVisuals.themedForType(type)
                            Box(
                                Modifier
                                    .size(40.dp)
                                    .background(visual.container, CircleShape),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(visual.icon, null, tint = visual.color)
                            }
                            Column(Modifier.weight(1f)) {
                                Text(
                                    a.name,
                                    style = MaterialTheme.typography.titleSmall,
                                    maxLines = 1,
                                )
                                Text(
                                    "${Format.distance(a.distanceKm, unit)} · ${Format.duration(a.movingTimeSec)} · ${
                                        Format.activityPaceLabel(a.type, a.paceSecPerKm, unit) ?: "—"
                                    }",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            Text(
                                Format.relativeDay(Format.localDate(a.startDate), today),
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }

                // ---- Weekly volume mini ----
                item {
                    analytics?.let { a ->
                        Card(
                            shape = CardShape,
                            colors = CardDefaults.cardColors(
                                containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
                            ),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(Modifier.padding(16.dp)) {
                                SectionTitle("Weekly volume")
                                Spacer(Modifier.height(12.dp))
                                WeeklyVolumeBars(
                                    weeks = a.weeklyVolume.takeLast(16),
                                    unitLabel = Format.distanceUnitLabel(unit),
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    if (showCustomization) CustomizationEditor(container) { showCustomization = false }

    // ---- sign-in nudge dialog (Sign in / Remind in a week / Dismiss) ----
    if (showLoginPrompt) {
        AlertDialog(
            onDismissRequest = { loginPromptHidden = true },
            title = { Text("Sign in to sync your training") },
            text = {
                Text(
                    "Sign in with email or Strava to back up runs, sync plans across devices and use the AI coach. " +
                        "Your data always lives on this phone — signing in adds a synced copy on your account.",
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        loginPromptHidden = true
                        onLogin()
                    },
                ) { Text("Sign in") }
            },
            dismissButton = {
                androidx.compose.foundation.layout.Row(
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    TextButton(
                        onClick = {
                            loginPromptHidden = true
                            scope.launch {
                                container.settings.setLoginPromptRemindAt(
                                    LoginPrompt.remindInAWeek(System.currentTimeMillis())
                                )
                            }
                        },
                    ) { Text("Remind in a week") }
                    TextButton(
                        onClick = {
                            loginPromptHidden = true
                            scope.launch { container.settings.setLoginPromptDismissed() }
                        },
                    ) { Text("Dismiss") }
                }
            },
        )
    }

    // ---- daily recovery form sheet ----
    if (showDailyForm) {
        DailyFormSheet(container = container, onDismiss = { showDailyForm = false })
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

    // ---- today workout action sheet ----
    workouts.firstOrNull { it.id == selectedWorkoutId }?.let { liveWorkout ->
        val revisioned = activeGoal?.let { it.isLocalOnly || it.revisionedMoveAvailable } == true
        val legacyShift = activeGoal?.requireWorkoutRevisions == false && !revisioned
        val revisionlessWritesBlocked = activeGoal?.requireWorkoutRevisions == true && activeGoal?.isLocalOnly != true
        val activeVdot = activeGoal?.vdotAtCreation
            ?: profile?.let { vdotFromThresholdPaceSecPerKm(it.thresholdPaceSecPerKm.toDouble()) }
            ?: 45.0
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
                onPickDate = null,
                onShift = when {
                    revisioned -> { days ->
                        selectedWorkoutId = null
                        scope.launch {
                            container.repository.moveWorkout(
                                liveWorkout.id,
                                liveWorkout.scheduledDay().plusDays(days.toLong()),
                            )
                        }
                    }
                    legacyShift -> { days ->
                        selectedWorkoutId = null
                        scope.launch { container.repository.shiftWorkoutDate(liveWorkout.id, days) }
                    }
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
}

private fun com.runflow2.app.data.db.WorkoutEntity.canRecordInApp(type: WorkoutType): Boolean {
    val s = sport.uppercase()
    val wt = (webWorkoutType ?: workoutType).uppercase()
    if (s == "SWIM" || s == "STRENGTH" || wt in setOf("SWIM", "SWIM_DRILL", "OPEN_WATER_SWIM", "STRENGTH", "WORKOUT", "CROSS_TRAIN", "REST", "TRANSITION_PRACTICE", "VIRTUAL_RIDE")) {
        return false
    }
    if (description.contains("MyWhoosh", ignoreCase = true) || description.contains("Zwift", ignoreCase = true)) {
        return false
    }
    return type in setOf(
        WorkoutType.EASY, WorkoutType.RECOVERY, WorkoutType.LONG_RUN,
        WorkoutType.TEMPO, WorkoutType.INTERVALS, WorkoutType.FARTLEK,
        WorkoutType.REPETITIONS, WorkoutType.RACE, WorkoutType.RIDE,
        WorkoutType.LONG_RIDE, WorkoutType.RIDE_INTERVALS,
        WorkoutType.BRICK, WorkoutType.DOUBLE_DAY,
    )
}

/** Floating-card corner radii: hero/week cards 24dp, compact metric cards 20dp. */
private val CardShape = RoundedCornerShape(24.dp)
private val MetricCardShape = RoundedCornerShape(20.dp)

/** Time-of-day greeting: morning before noon, afternoon before 6pm, evening after. */
private fun greetingFor(now: LocalTime): String = when {
    now.hour < 12 -> "Good morning"
    now.hour < 18 -> "Good afternoon"
    else -> "Good evening"
}

/**
 * Color for a readiness state wire name ("excellent" | "good" | …), using
 * scheme tones; "reduced" gets a warning orange (the app's StatusFatigued
 * tone) since the color scheme has no orange of its own. Null/unavailable
 * falls back to onSurfaceVariant.
 */
@Composable
private fun readinessColor(state: String?): Color = when (state) {
    "excellent" -> MaterialTheme.colorScheme.primary
    "good" -> MaterialTheme.colorScheme.tertiary
    "moderate" -> MaterialTheme.colorScheme.secondary
    "reduced" -> MaterialTheme.semanticColors.statusFatigued
    "rest" -> MaterialTheme.colorScheme.error
    else -> MaterialTheme.colorScheme.onSurfaceVariant
}

@Composable
private fun readinessStateColor(state: String?): Color = readinessColor(state)

/** Deltas under 0.5 count as stable (neutral tone). */
private fun deltaTone(delta: Double, lowerIsBetter: Boolean): Boolean? = when {
    abs(delta) < 0.5 -> null
    lowerIsBetter -> delta < 0
    else -> delta > 0
}

private fun deltaCaption(delta: Double): String = when {
    abs(delta) < 0.5 -> "stable vs 7-day avg"
    delta < 0 -> "▽ ${abs(delta).roundToInt()} vs 7-day avg"
    else -> "△ ${abs(delta).roundToInt()} vs 7-day avg"
}

/** StatTile variant whose third line carries a colored delta vs baseline. */
@Composable
private fun MetricDeltaTile(
    label: String,
    value: String,
    caption: String?,
    captionGood: Boolean?,
    icon: ImageVector,
    accent: Color,
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(
            modifier = Modifier
                .size(38.dp)
                .background(accent.copy(alpha = 0.16f), CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon, contentDescription = null, tint = accent, modifier = Modifier.size(20.dp))
        }
        Column {
            Text(
                value,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                label,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (caption != null) {
                Text(
                    caption,
                    style = MaterialTheme.typography.bodySmall,
                    color = when (captionGood) {
                        true -> MaterialTheme.semanticColors.good
                        false -> MaterialTheme.colorScheme.error
                        null -> MaterialTheme.colorScheme.onSurfaceVariant
                    },
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}
