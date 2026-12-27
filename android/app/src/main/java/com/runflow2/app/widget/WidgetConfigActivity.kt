@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class, androidx.compose.material3.ExperimentalMaterial3ExpressiveApi::class)

package com.runflow2.app.widget

import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import com.runflow2.app.RunFlowApp
import com.runflow2.app.data.repo.AppSettings
import com.runflow2.app.data.repo.ThemeMode
import com.runflow2.app.ui.theme.RunFlowTheme
import kotlinx.coroutines.launch

private enum class WidgetKind(val title: String, val subtitle: String) {
    WEEKLY_TSS("Weekly Training Load", "Choose default sport focus for your weekly TSS ring and breakdown."),
    PLANNED_WORKOUTS("Planned Workouts", "Customize your home-screen training agenda."),
    FORM_ANALYTICS("Form & Readiness", "Pick the default form curve shown on your home screen."),
    PERFORMANCE_LOAD("Performance Load", "Track Fitness (CTL), Fatigue (ATL), and Form (TSB) across 1×1, 2×2, and 4×2 sizes."),
    TODAY_WORKOUT("Today’s Workout", "Customize the appearance of your quick-start workout card."),
    RACE_COUNTDOWN("Race Countdown", "Customize the appearance of your race countdown widget."),
}

/**
 * Shared Material 3 Expressive configuration screen for all RunFlow home-screen widgets.
 */
class WidgetConfigActivity : ComponentActivity() {

    private var appWidgetId: Int = AppWidgetManager.INVALID_APPWIDGET_ID

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        setResult(RESULT_CANCELED)
        appWidgetId = intent?.extras?.getInt(
            AppWidgetManager.EXTRA_APPWIDGET_ID,
            AppWidgetManager.INVALID_APPWIDGET_ID,
        ) ?: AppWidgetManager.INVALID_APPWIDGET_ID

        if (appWidgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
            finish()
            return
        }

        val info = AppWidgetManager.getInstance(this).getAppWidgetInfo(appWidgetId)
        val providerClass = info?.provider?.takeIf { it.packageName == packageName }?.className
        val kind = when (providerClass) {
            WeeklyTssWidgetProvider::class.java.name -> WidgetKind.WEEKLY_TSS
            PlannedWorkoutsWidgetProvider::class.java.name -> WidgetKind.PLANNED_WORKOUTS
            FormAnalyticsWidgetProvider::class.java.name -> WidgetKind.FORM_ANALYTICS
            PerformanceLoadWidgetProvider::class.java.name -> WidgetKind.PERFORMANCE_LOAD
            TodayWorkoutWidgetProvider::class.java.name -> WidgetKind.TODAY_WORKOUT
            RaceCountdownWidgetProvider::class.java.name -> WidgetKind.RACE_COUNTDOWN
            else -> {
                finish()
                return
            }
        }

        val initialConfig = WidgetPrefs.load(this, appWidgetId)
        val app = application as? RunFlowApp

        setContent {
            val container = app?.activeWorkspace?.collectAsStateWithLifecycle()?.value
            val settings = container?.settings?.settings?.collectAsStateWithLifecycle(initialValue = AppSettings())?.value
                ?: AppSettings()

            val darkTheme = when (settings.themeMode) {
                ThemeMode.SYSTEM -> isSystemInDarkTheme()
                ThemeMode.LIGHT -> false
                ThemeMode.DARK -> true
            }

            RunFlowTheme(
                darkTheme = darkTheme,
                themePreset = settings.themePreset,
                amoledBlack = settings.amoledBlack,
            ) {
                WidgetConfigScreen(
                    kind = kind,
                    initial = initialConfig,
                    onCancel = { finish() },
                    onSave = { updated -> saveAndFinish(kind, updated) },
                )
            }
        }
    }

    private fun saveAndFinish(kind: WidgetKind, config: WidgetConfig) {
        WidgetPrefs.save(this, appWidgetId, config)
        val provider: BaseRunFlowWidgetProvider = when (kind) {
            WidgetKind.WEEKLY_TSS -> WeeklyTssWidgetProvider()
            WidgetKind.PLANNED_WORKOUTS -> PlannedWorkoutsWidgetProvider()
            WidgetKind.FORM_ANALYTICS -> FormAnalyticsWidgetProvider()
            WidgetKind.PERFORMANCE_LOAD -> PerformanceLoadWidgetProvider()
            WidgetKind.TODAY_WORKOUT -> TodayWorkoutWidgetProvider()
            WidgetKind.RACE_COUNTDOWN -> RaceCountdownWidgetProvider()
        }
        val resultIntent = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
        setResult(RESULT_OK, resultIntent)
        lifecycleScope.launch {
            RunFlowWidgets.refreshWidgets(applicationContext, provider, intArrayOf(appWidgetId))
            finish()
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun WidgetConfigScreen(
    kind: WidgetKind,
    initial: WidgetConfig,
    onCancel: () -> Unit,
    onSave: (WidgetConfig) -> Unit,
) {
    var config by remember { mutableStateOf(initial) }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(kind.title, fontWeight = FontWeight.SemiBold)
                        Text(
                            "Widget settings",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                },
                navigationIcon = {
                    IconButton(onClick = onCancel) {
                        Icon(Icons.Outlined.Close, contentDescription = "Close")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.background,
                ),
            )
        },
        bottomBar = {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 16.dp, vertical = 12.dp),
            ) {
                Button(
                    onClick = { onSave(config) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(52.dp),
                    shape = RoundedCornerShape(24.dp),
                ) {
                    Icon(Icons.Outlined.Check, contentDescription = null)
                    Spacer(Modifier.padding(horizontal = 4.dp))
                    Text("Save widget", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                }
            }
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text(
                kind.subtitle,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            when (kind) {
                WidgetKind.WEEKLY_TSS -> {
                    ConfigCard(title = "Sport focus", subtitle = "You can also switch pills directly on the widget.") {
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            TssSportFilter.entries.forEach { sport ->
                                FilterChip(
                                    selected = config.tssSport == sport,
                                    onClick = { config = config.copy(tssSport = sport) },
                                    label = { Text(sport.label) },
                                )
                            }
                        }
                    }
                }

                WidgetKind.FORM_ANALYTICS -> {
                    ConfigCard(title = "Analytic mode", subtitle = "Tap mode pills on the widget anytime to switch.") {
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            FormWidgetMode.entries.forEach { mode ->
                                FilterChip(
                                    selected = config.formMode == mode,
                                    onClick = { config = config.copy(formMode = mode) },
                                    label = { Text(mode.label) },
                                )
                            }
                        }
                    }
                }

                WidgetKind.PERFORMANCE_LOAD -> {
                    ConfigCard(title = "Load focus", subtitle = "Choose All Sports, Running, or Cycling CTL/ATL/TSB.") {
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            PerfLoadMode.entries.forEach { mode ->
                                FilterChip(
                                    selected = config.perfLoadMode == mode,
                                    onClick = { config = config.copy(perfLoadMode = mode) },
                                    label = { Text(mode.label) },
                                )
                            }
                        }
                    }
                }

                WidgetKind.PLANNED_WORKOUTS -> {
                    ConfigCard(title = "Sport filter", subtitle = "Show all planned sessions or focus on one sport.") {
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            TssSportFilter.entries.forEach { sport ->
                                FilterChip(
                                    selected = config.agendaSport == sport,
                                    onClick = { config = config.copy(agendaSport = sport) },
                                    label = { Text(sport.label) },
                                )
                            }
                        }
                    }

                    ConfigCard(title = "Schedule window", subtitle = "How many upcoming days appear in the list.") {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            listOf(7 to "Next 7 days", 10 to "Next 10 days", 14 to "Next 14 days").forEach { (days, label) ->
                                FilterChip(
                                    selected = config.agendaDays == days,
                                    onClick = { config = config.copy(agendaDays = days) },
                                    label = { Text(label) },
                                )
                            }
                        }
                        Spacer(Modifier.height(10.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Column(Modifier.weight(1f)) {
                                Text("Show rest days", style = MaterialTheme.typography.titleSmall)
                                Text(
                                    "Include recovery and rest days in your agenda",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            Switch(
                                checked = config.agendaShowRest,
                                onCheckedChange = { config = config.copy(agendaShowRest = it) },
                            )
                        }
                    }
                }

                WidgetKind.TODAY_WORKOUT, WidgetKind.RACE_COUNTDOWN -> Unit
            }

            // Shared appearance selector
            ConfigCard(
                title = "Appearance",
                subtitle = "Automatically switches between Light and Dark mode.",
            ) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    WidgetColorStyle.entries.forEach { style ->
                        FilterChip(
                            selected = config.colorStyle == style,
                            onClick = { config = config.copy(colorStyle = style) },
                            label = { Text(style.label) },
                        )
                    }
                }
                Spacer(Modifier.height(4.dp))
                Text(
                    config.colorStyle.description,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun ConfigCard(
    title: String,
    subtitle: String,
    content: @Composable () -> Unit,
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(24.dp),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        ),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            Text(
                subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            content()
        }
    }
}
