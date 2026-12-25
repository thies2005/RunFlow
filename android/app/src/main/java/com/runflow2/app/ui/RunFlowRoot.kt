@file:OptIn(androidx.compose.material3.ExperimentalMaterial3ExpressiveApi::class)

package com.runflow2.app.ui

import androidx.compose.animation.AnimatedContentTransitionScope
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.Insights
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.RadioButtonChecked
import androidx.compose.material.icons.filled.SpaceDashboard
import androidx.compose.material.icons.outlined.CalendarMonth
import androidx.compose.material.icons.outlined.Insights
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.RadioButtonChecked
import androidx.compose.material.icons.outlined.SpaceDashboard
import androidx.compose.material.icons.outlined.Sync
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.ShortNavigationBar
import androidx.compose.material3.ShortNavigationBarItem
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.runflow2.app.AppContainer
import com.runflow2.app.data.repo.ThemeMode
import com.runflow2.app.recording.RecStatus
import com.runflow2.app.ui.screens.ActivitiesScreen
import com.runflow2.app.ui.screens.ActivityDetailScreen
import com.runflow2.app.ui.screens.AiCoachScreen
import com.runflow2.app.ui.screens.AnalyticsScreen
import com.runflow2.app.ui.screens.AthleteScreen
import com.runflow2.app.ui.screens.DashboardScreen
import com.runflow2.app.ui.screens.DataSourceSetupScreen
import com.runflow2.app.ui.screens.EditProfileScreen
import com.runflow2.app.ui.screens.HrZonesScreen
import com.runflow2.app.ui.screens.LoginScreen
import com.runflow2.app.ui.screens.OnboardingScreen
import com.runflow2.app.ui.screens.PlanScreen
import com.runflow2.app.ui.screens.PlanWizardScreen
import com.runflow2.app.ui.screens.RecordScreen
import com.runflow2.app.ui.screens.SettingsScreen
import com.runflow2.app.ui.screens.StructuredEditorScreen
import com.runflow2.app.ui.theme.RunFlowTheme
import com.runflow2.app.widget.RunFlowWidgets
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

object Routes {
    const val ONBOARDING = "onboarding"
    const val DASHBOARD = "dashboard"
    const val PLAN = "plan"
    const val RECORD = "record"
    const val ANALYTICS = "analytics"
    const val ATHLETE = "athlete"
    const val WIZARD = "wizard"
    const val ACTIVITIES = "activities"
    const val SETTINGS = "settings"
    const val SETTINGS_ROUTE = "$SETTINGS?configureServer={configureServer}"
    const val LOGIN = "login"
    const val DATA_SOURCE_SETUP = "data_source_setup"
    const val AI_COACH = "ai_coach"
    const val AI_COACH_ACTIVITY = "ai_coach/activity/{activityId}"
    fun aiCoachActivity(activityId: String) = "ai_coach/activity/$activityId"
    const val AI_COACH_PLAN = "ai_coach/plan/{goalId}?workoutId={workoutId}"
    fun aiCoachPlan(goalId: String, workoutId: String? = null): String {
        val encodedGoalId = android.net.Uri.encode(goalId)
        return if (workoutId.isNullOrBlank()) {
            "ai_coach/plan/$encodedGoalId"
        } else {
            "ai_coach/plan/$encodedGoalId?workoutId=${android.net.Uri.encode(workoutId)}"
        }
    }
    const val EDIT_PROFILE = "edit_profile"
    const val HR_ZONES = "hr_zones"
    const val ACTIVITY_DETAIL = "activity/{id}"
    fun activityDetail(id: String) = "activity/$id"
    const val STRUCTURED_EDITOR = "structured-editor/{workoutId}"
    fun structuredEditor(workoutId: String) = "structured-editor/$workoutId"
}

private data class Tab(
    val route: String,
    val label: String,
    val unselectedIcon: ImageVector,
    val selectedIcon: ImageVector,
)

private val tabs = listOf(
    Tab(Routes.DASHBOARD, "Today", Icons.Outlined.SpaceDashboard, Icons.Filled.SpaceDashboard),
    Tab(Routes.PLAN, "Plan", Icons.Outlined.CalendarMonth, Icons.Filled.CalendarMonth),
    Tab(Routes.RECORD, "Record", Icons.Outlined.RadioButtonChecked, Icons.Filled.RadioButtonChecked),
    Tab(Routes.ANALYTICS, "Analytics", Icons.Outlined.Insights, Icons.Filled.Insights),
    Tab(Routes.ATHLETE, "Athlete", Icons.Outlined.Person, Icons.Filled.Person),
)

private val tabRoutes = tabs.map { it.route }.toSet()

@Composable
fun RunFlowRoot(container: AppContainer) {
    val loadedSettings by container.settings.settings.collectAsStateWithLifecycle(initialValue = null)
    val settings = loadedSettings ?: return

    RunFlowTheme(
        darkTheme = when (settings.themeMode) {
            ThemeMode.SYSTEM -> isSystemInDarkTheme()
            ThemeMode.LIGHT -> false
            ThemeMode.DARK -> true
        },
        themePreset = settings.themePreset,
        amoledBlack = settings.amoledBlack,
    ) {
        val navController = rememberNavController()
        val navigationScope = rememberCoroutineScope()
        // Completing onboarding must leave the current graph and its back stack in place.
        val startDestination = rememberSaveable {
            if (settings.onboardingDone) Routes.DASHBOARD else Routes.ONBOARDING
        }
        val backStack by navController.currentBackStackEntryAsState()
        val currentRoute = backStack?.destination?.route

        val snackbarHostState = remember { SnackbarHostState() }
        val pendingCount by container.syncManager.pendingCount.collectAsStateWithLifecycle(initialValue = 0)
        val syncStatus by container.syncManager.status.collectAsStateWithLifecycle()

        LaunchedEffect(syncStatus.lastMessage) {
            val msg = syncStatus.lastMessage
            if (msg != null && (msg.contains("error", ignoreCase = true) || msg.contains("⚠") || msg.contains("failed", ignoreCase = true))) {
                val result = snackbarHostState.showSnackbar(
                    message = "Sync error: $msg",
                    actionLabel = "Retry",
                    duration = SnackbarDuration.Long,
                )
                if (result == SnackbarResult.ActionPerformed) {
                    container.appScope.launch {
                        container.syncManager.syncNow("user-retry")
                    }
                }
            }
        }

        // recording state guards navigation away from the record tab
        val recState by container.recording.state.collectAsStateWithLifecycle()
        val recording = recState.status == RecStatus.COUNTDOWN ||
            recState.status == RecStatus.RUNNING ||
            recState.status == RecStatus.PAUSED

        val pendingOAuthCode by container.authStore.pendingOAuthCode.collectAsStateWithLifecycle()
        val pendingOAuthError by container.authStore.pendingOAuthError.collectAsStateWithLifecycle()
        LaunchedEffect(container, currentRoute, pendingOAuthCode, pendingOAuthError) {
            if (currentRoute != null && (container.openSignInOnActivation ||
                    pendingOAuthCode != null || pendingOAuthError != null)) {
                container.openSignInOnActivation = false
                if (currentRoute != Routes.LOGIN) {
                    navController.navigate(Routes.LOGIN) { launchSingleTop = true }
                }
            }
        }

        val pendingStravaLinkCode by container.authStore.pendingStravaLinkCode.collectAsStateWithLifecycle()
        val pendingStravaLinkError by container.authStore.pendingStravaLinkError.collectAsStateWithLifecycle()
        LaunchedEffect(container, currentRoute, pendingStravaLinkCode, pendingStravaLinkError) {
            if (currentRoute != null && (pendingStravaLinkCode != null || pendingStravaLinkError != null)) {
                if (currentRoute != Routes.SETTINGS && currentRoute != Routes.SETTINGS_ROUTE) {
                    navController.navigate("${Routes.SETTINGS}?configureServer=true") { launchSingleTop = true }
                }
            }
        }

        val showBottomBar = currentRoute in tabRoutes && !recording

        fun navigateTab(route: String) {
            if (currentRoute == route) return
            navController.navigate(route) {
                popUpTo(Routes.DASHBOARD) { saveState = true }
                launchSingleTop = true
                restoreState = true
            }
        }

        val pendingWidgetNav by container.pendingWidgetNav.collectAsStateWithLifecycle()
        LaunchedEffect(pendingWidgetNav, currentRoute) {
            val req = pendingWidgetNav ?: return@LaunchedEffect
            if (currentRoute == null || currentRoute == Routes.ONBOARDING || currentRoute == Routes.DATA_SOURCE_SETUP) {
                return@LaunchedEffect
            }
            container.pendingWidgetNav.value = null
            when (req.destination) {
                RunFlowWidgets.DEST_PLAN -> navigateTab(Routes.PLAN)
                RunFlowWidgets.DEST_RECORD -> {
                    container.recording.pendingWorkoutId = req.workoutId
                    navigateTab(Routes.RECORD)
                }
                RunFlowWidgets.DEST_ANALYTICS -> {
                    container.analyticsTargetSection.value = req.analyticsSection
                    navigateTab(Routes.ANALYTICS)
                }
                else -> navigateTab(Routes.DASHBOARD)
            }
        }

        // Each screen hosts its own Scaffold + TopAppBar, which apply the
        // status-bar inset themselves; the root must not pre-pad as well or
        // the top inset is counted twice. Consuming `padding` ensures child
        // Scaffolds do not re-apply the bottom system navigation bar inset.
        Scaffold(
            contentWindowInsets = WindowInsets(0, 0, 0, 0),
            snackbarHost = { SnackbarHost(snackbarHostState) },
            bottomBar = {
                Column {
                    if (recording && currentRoute != Routes.RECORD) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(MaterialTheme.colorScheme.primaryContainer)
                                .clickable(role = androidx.compose.ui.semantics.Role.Button) { navigateTab(Routes.RECORD) }
                                .navigationBarsPadding()
                                .heightIn(min = 48.dp)
                                .padding(horizontal = 16.dp, vertical = 10.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Icon(
                                    Icons.Filled.RadioButtonChecked,
                                    contentDescription = null,
                                    modifier = Modifier.size(16.dp),
                                    tint = MaterialTheme.colorScheme.error,
                                )
                                Text(
                                    "Recording in progress — Tap to return",
                                    style = MaterialTheme.typography.labelLarge,
                                    fontWeight = FontWeight.SemiBold,
                                    color = MaterialTheme.colorScheme.onPrimaryContainer,
                                )
                            }
                        }
                    }
                    if (settings.connectionEnabled && pendingCount > 0 && !recording) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.95f))
                                .then(if (!showBottomBar) Modifier.navigationBarsPadding() else Modifier)
                                .padding(horizontal = 16.dp, vertical = 4.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Icon(
                                    Icons.Outlined.Sync,
                                    contentDescription = null,
                                    modifier = Modifier.size(13.dp),
                                    tint = MaterialTheme.colorScheme.primary,
                                )
                                Text(
                                    if (syncStatus.running) "Syncing changes…" else "$pendingCount pending sync",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                    if (showBottomBar) {
                        ShortNavigationBar(
                            containerColor = MaterialTheme.colorScheme.surfaceContainer,
                        ) {
                            tabs.forEach { tab ->
                                val selected = currentRoute == tab.route
                                ShortNavigationBarItem(
                                    selected = selected,
                                    onClick = { navigateTab(tab.route) },
                                    icon = {
                                        Icon(
                                            imageVector = if (selected) tab.selectedIcon else tab.unselectedIcon,
                                            contentDescription = tab.label,
                                        )
                                    },
                                    label = {
                                        Text(
                                            text = tab.label,
                                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                        )
                                    },
                                )
                            }
                        }
                    }
                }
            },
        ) { padding ->
            NavHost(
                navController = navController,
                startDestination = startDestination,
                modifier = Modifier
                    .padding(padding)
                    .consumeWindowInsets(padding),
                enterTransition = {
                    val isTabSwitch = initialState.destination.route in tabRoutes &&
                        targetState.destination.route in tabRoutes
                    if (isTabSwitch) {
                        fadeIn(tween(200))
                    } else {
                        fadeIn(tween(220)) + slideIntoContainer(
                            towards = AnimatedContentTransitionScope.SlideDirection.Start,
                            animationSpec = tween(260),
                        )
                    }
                },
                exitTransition = {
                    val isTabSwitch = initialState.destination.route in tabRoutes &&
                        targetState.destination.route in tabRoutes
                    if (isTabSwitch) {
                        fadeOut(tween(150))
                    } else {
                        fadeOut(tween(180)) + slideOutOfContainer(
                            towards = AnimatedContentTransitionScope.SlideDirection.Start,
                            animationSpec = tween(260),
                        )
                    }
                },
                popEnterTransition = {
                    fadeIn(tween(220)) + slideIntoContainer(
                        towards = AnimatedContentTransitionScope.SlideDirection.End,
                        animationSpec = tween(260),
                    )
                },
                popExitTransition = {
                    fadeOut(tween(180)) + slideOutOfContainer(
                        towards = AnimatedContentTransitionScope.SlideDirection.End,
                        animationSpec = tween(260),
                    )
                },
            ) {
                composable(Routes.ONBOARDING) {
                    OnboardingScreen(
                        onFinish = {
                            navController.navigate(Routes.DATA_SOURCE_SETUP) { launchSingleTop = true }
                        },
                    )
                }

                composable(Routes.DATA_SOURCE_SETUP) {
                    fun finishOnboarding(configureServer: Boolean) {
                        navigationScope.launch(Dispatchers.Main.immediate) {
                            container.settings.setOnboardingDone()
                            if (navController.currentDestination?.route != Routes.DATA_SOURCE_SETUP) return@launch
                            navController.navigate(Routes.DASHBOARD) {
                                popUpTo(Routes.ONBOARDING) { inclusive = true }
                            }
                            if (configureServer) navController.navigate("${Routes.SETTINGS}?configureServer=true")
                        }
                    }
                    DataSourceSetupScreen(
                        container = container,
                        onDone = { finishOnboarding(configureServer = false) },
                        onConfigureServer = { finishOnboarding(configureServer = true) },
                    )
                }

                composable(Routes.DASHBOARD) {
                    DashboardScreen(
                        container = container,
                        onOpenActivity = { navController.navigate(Routes.activityDetail(it)) },
                        onOpenAnalyticsSection = { section ->
                            container.analyticsTargetSection.value = section
                            navigateTab(Routes.ANALYTICS)
                        },
                        onStartWorkout = { workoutId ->
                            container.recording.pendingWorkoutId = workoutId
                            navigateTab(Routes.RECORD)
                        },
                        onCreatePlan = { navController.navigate(Routes.WIZARD) },
                        onOpenActivities = { navController.navigate(Routes.ACTIVITIES) },
                        onOpenPlan = { navigateTab(Routes.PLAN) },
                        onEditIntervals = { workoutId ->
                            navController.navigate(Routes.structuredEditor(workoutId))
                        },
                        onLogin = { navController.navigate(Routes.LOGIN) },
                    )
                }

                composable(Routes.PLAN) {
                    PlanScreen(
                        container = container,
                        onCreatePlan = { navController.navigate(Routes.WIZARD) },
                        onOpenActivity = { navController.navigate(Routes.activityDetail(it)) },
                        onStartWorkout = { workoutId ->
                            container.recording.pendingWorkoutId = workoutId
                            navigateTab(Routes.RECORD)
                        },
                        onEditIntervals = { workoutId ->
                            navController.navigate(Routes.structuredEditor(workoutId))
                        },
                        onOpenPlanCoach = { goalId, workoutId ->
                            navController.navigate(Routes.aiCoachPlan(goalId, workoutId))
                        },
                    )
                }

                composable(Routes.RECORD) {
                    RecordScreen(
                        container = container,
                        onOpenSaved = { id -> navController.navigate(Routes.activityDetail(id)) },
                    )
                }

                composable(Routes.ANALYTICS) {
                    val section by container.analyticsTargetSection.collectAsStateWithLifecycle()
                    AnalyticsScreen(
                        container = container,
                        targetSection = section,
                        onConsumeTargetSection = { container.analyticsTargetSection.value = null },
                        onOpenZones = { navController.navigate(Routes.HR_ZONES) },
                    )
                }

                composable(Routes.ATHLETE) {
                    AthleteScreen(
                        container = container,
                        onEditProfile = { navController.navigate(Routes.EDIT_PROFILE) },
                        onHrZones = { navController.navigate(Routes.HR_ZONES) },
                        onSettings = { navController.navigate(Routes.SETTINGS) },
                        onActivities = { navController.navigate(Routes.ACTIVITIES) },
                        onOpenActivity = { navController.navigate(Routes.activityDetail(it)) },
                        onAiCoach = { navController.navigate(Routes.AI_COACH) },
                        onCreatePlan = { navController.navigate(Routes.WIZARD) },
                    )
                }

                composable(Routes.WIZARD) {
                    PlanWizardScreen(
                        container = container,
                        onDone = {
                            navController.popBackStack()
                        },
                    )
                }

                composable(Routes.ACTIVITIES) {
                    ActivitiesScreen(
                        container = container,
                        onBack = { navController.popBackStack() },
                        onOpen = { navController.navigate(Routes.activityDetail(it)) },
                    )
                }

                composable(
                    Routes.SETTINGS_ROUTE,
                    arguments = listOf(navArgument("configureServer") {
                        type = NavType.BoolType
                        defaultValue = false
                    }),
                ) { entry ->
                    SettingsScreen(
                        container = container,
                        onBack = { navController.popBackStack() },
                        onLogin = { navController.navigate(Routes.LOGIN) },
                        showServerSetup = entry.arguments?.getBoolean("configureServer") == true,
                    )
                }

                composable(Routes.LOGIN) {
                    fun exitLogin() {
                        if (!navController.popBackStack()) {
                            navController.navigate(Routes.DASHBOARD) {
                                popUpTo(Routes.LOGIN) { inclusive = true }
                                launchSingleTop = true
                            }
                        }
                    }
                    LoginScreen(
                        container = container,
                        onBack = { exitLogin() },
                        onLoggedIn = { exitLogin() },
                    )
                }

                composable(Routes.AI_COACH) {
                    AiCoachScreen(
                        container = container,
                        onBack = { navController.popBackStack() },
                        onLogin = { navController.navigate(Routes.LOGIN) },
                        onOpenSettings = { navController.navigate(Routes.SETTINGS) },
                        onCreatePlan = { navController.navigate(Routes.WIZARD) },
                    )
                }

                composable(Routes.AI_COACH_ACTIVITY) { entry ->
                    val id = entry.arguments?.getString("activityId") ?: return@composable
                    AiCoachScreen(
                        container = container,
                        onBack = { navController.popBackStack() },
                        onLogin = { navController.navigate(Routes.LOGIN) },
                        onOpenSettings = { navController.navigate(Routes.SETTINGS) },
                        onCreatePlan = { navController.navigate(Routes.WIZARD) },
                        activityId = id,
                    )
                }

                composable(
                    Routes.AI_COACH_PLAN,
                    arguments = listOf(
                        navArgument("goalId") { type = NavType.StringType },
                        navArgument("workoutId") {
                            type = NavType.StringType
                            nullable = true
                            defaultValue = null
                        },
                    ),
                ) { entry ->
                    val goalId = entry.arguments?.getString("goalId")?.takeIf { it.isNotBlank() } ?: return@composable
                    val workoutId = entry.arguments?.getString("workoutId")?.takeIf { it.isNotBlank() }
                    AiCoachScreen(
                        container = container,
                        onBack = { navController.popBackStack() },
                        onLogin = { navController.navigate(Routes.LOGIN) },
                        onOpenSettings = { navController.navigate(Routes.SETTINGS) },
                        onCreatePlan = { navController.navigate(Routes.WIZARD) },
                        planGoalId = goalId,
                        focusWorkoutId = workoutId,
                    )
                }

                composable(Routes.EDIT_PROFILE) {
                    EditProfileScreen(
                        container = container,
                        onBack = { navController.popBackStack() },
                    )
                }

                composable(Routes.HR_ZONES) {
                    HrZonesScreen(
                        container = container,
                        onBack = { navController.popBackStack() },
                    )
                }

                composable(Routes.ACTIVITY_DETAIL) { entry ->
                    val id = entry.arguments?.getString("id") ?: return@composable
                    ActivityDetailScreen(
                        container = container,
                        activityId = id,
                        onBack = { navController.popBackStack() },
                        onDiscuss = { navController.navigate(Routes.aiCoachActivity(it)) },
                    )
                }

                composable(Routes.STRUCTURED_EDITOR) { entry ->
                    val workoutId = entry.arguments?.getString("workoutId") ?: return@composable
                    StructuredEditorScreen(
                        container = container,
                        workoutId = workoutId,
                        onBack = { navController.popBackStack() },
                    )
                }
            }
        }
    }
}
