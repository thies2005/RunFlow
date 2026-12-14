package com.runflow2.app.data.repo

import android.content.Context
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.doublePreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.runflow2.app.domain.analytics.ServerMetricSnapshot
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

private val Context.dataStore by preferencesDataStore(name = "runflow_settings")

enum class ThemeMode { SYSTEM, LIGHT, DARK }
enum class GpsSmoothingMode { OFF, LOW, HIGH }
enum class ThemePreset { ALPINE_COBALT, RUNFLOW_ORANGE, DYNAMIC }
enum class DashboardLayout { HYBRID, RUNNING, CYCLING, SEPARATE, TRIATHLON }
enum class DashboardWidget { EFFORT, SPORT, RECOVERY, FORM, PLAN, WORKOUT }
enum class WorkoutCardStyle { COMPACT, DETAILED }
enum class CountdownStyle { BAR, BOXES }
enum class DashboardMetric { RUN_VDOT, RUN_WEEK_DISTANCE, RUN_AVG_DISTANCE, BIKE_VO2MAX, BIKE_FTP, BIKE_WKG, BIKE_WEEK_DISTANCE, BIKE_WEEK_TSS, BIKE_FITNESS, BIKE_FORM, SWIM_WEEK_DISTANCE }

data class DashboardCustomization(
    val layout: DashboardLayout = DashboardLayout.RUNNING,
    val workoutStyle: WorkoutCardStyle = WorkoutCardStyle.COMPACT,
    val countdownStyle: CountdownStyle = CountdownStyle.BAR,
    val visibleWidgets: Set<DashboardWidget> = DashboardWidget.values().toSet(),
    val metrics: Set<DashboardMetric> = setOf(DashboardMetric.RUN_VDOT, DashboardMetric.RUN_WEEK_DISTANCE, DashboardMetric.BIKE_VO2MAX, DashboardMetric.BIKE_FTP, DashboardMetric.BIKE_WKG, DashboardMetric.BIKE_WEEK_TSS),
)

internal inline fun <reified T : Enum<T>> parseEnum(value: String?, fallback: T): T =
    enumValues<T>().firstOrNull { it.name == value } ?: fallback

internal fun parseVisibleWidgets(value: Set<String>?): Set<DashboardWidget> =
    value?.mapNotNull { raw -> DashboardWidget.values().firstOrNull { it.name == raw } }?.toSet() ?: DashboardWidget.values().toSet()

internal fun presetMetrics(layout: DashboardLayout): Set<DashboardMetric> = when (layout) {
    DashboardLayout.RUNNING -> setOf(DashboardMetric.RUN_VDOT, DashboardMetric.RUN_WEEK_DISTANCE)
    DashboardLayout.CYCLING -> setOf(DashboardMetric.BIKE_VO2MAX, DashboardMetric.BIKE_FTP, DashboardMetric.BIKE_WKG, DashboardMetric.BIKE_WEEK_TSS)
    else -> setOf(DashboardMetric.RUN_VDOT, DashboardMetric.RUN_WEEK_DISTANCE, DashboardMetric.BIKE_VO2MAX, DashboardMetric.BIKE_FTP, DashboardMetric.BIKE_WKG, DashboardMetric.BIKE_WEEK_TSS, DashboardMetric.SWIM_WEEK_DISTANCE)
}

internal fun parseDashboardMetrics(value: Set<String>?): Set<DashboardMetric> =
    value?.mapNotNull { raw -> DashboardMetric.values().firstOrNull { it.name == raw } }?.toSet()
        ?: DashboardCustomization().metrics

data class AppSettings(
    val onboardingDone: Boolean = false,
    val seeded: Boolean = false,
    val themeMode: ThemeMode = ThemeMode.SYSTEM,
    val themePreset: ThemePreset = ThemePreset.ALPINE_COBALT,
    val dynamicColor: Boolean = false,
    val amoledBlack: Boolean = false,
    val useImperial: Boolean = false,
    val voiceCoach: Boolean = true,
    val autoPause: Boolean = true,
    val gpsSmoothing: Boolean = true,
    val gpsSmoothingMode: GpsSmoothingMode = GpsSmoothingMode.LOW,
    // ---- account / sync ----
    val serverUrl: String = "", // empty = no server
    val connectionEnabled: Boolean = false,
    val restoreInProgress: Boolean = false,
    val uploadActivitiesEnabled: Boolean = false,
    val uploadExistingActivitiesEnabled: Boolean = false,
    val uploadActivitiesConsentSince: Long = 0L,
    val stravaAutoUploadEnabled: Boolean = true,
    val uploadPlansEnabled: Boolean = false,
    val uploadExistingPlansEnabled: Boolean = false,
    val uploadPlansConsentSince: Long = 0L,
    val rejectedLocalGoalIds: Set<String> = emptySet(),
    val lastSyncAt: Long = 0L,
    val lastSyncSummary: String = "",
    val demoCleaned: Boolean = false,
    val lastStravaTriggerAt: Long = 0L,
    val uploadCooldownUntil: Long = 0L,
    val generalReadCooldownUntil: Long = 0L,
    val activityReadCooldownUntil: Long = 0L,
    /** Account/origin that last supplied a successful signed-in profile GET. */
    val profileHydrationKey: String = "",
    val profileHydratedAt: Long = 0L,
    val aiSessionId: String = "",
    val localAiSessionId: String = "",
    // ---- login nudge ----
    val loginPromptDismissed: Boolean = false,
    val loginPromptRemindAt: Long = 0L,
    // ---- Health Connect ----
    val healthConnectImportEnabled: Boolean = false,
    val hcExportWorkoutsEnabled: Boolean = false,
    val healthConnectLastImportAt: Long = 0L,
    val hcFirstGrantObservedAt: Long = 0L,
    val healthConnectLastImportSummary: String = "",
    // ---- Health Connect metrics + readiness ----
    val hcRestingHrEnabled: Boolean = false,
    val hcHrvEnabled: Boolean = false,
    val hcSleepEnabled: Boolean = false,
    val healthMetricsSyncEnabled: Boolean = false,
    val uploadExistingHealthEnabled: Boolean = false,
    val healthMetricsConsentSince: Long = 0L,
    val offlineModeChosen: Boolean = true,
    // ---- body auto-refresh (hrRest/hrMax/zones from recorded data) ----
    val bodyAutoRefreshDay: Long = 0L, // epoch day of the last refresh; 0 = never
    // ---- cycling FTP settings ----
    val ftpWatts: Int = 0, // 0 = auto-estimate
    val autoEstimateFtp: Boolean = true,
    // ---- analytics: marathon shape, MyWhoosh matching & VO2max calibration ----
    val includeCrossTraining: Boolean = false,
    val matchToMyWhoosh: Boolean = false,
    val effectiveVo2maxCorrection: Double = 1.0,
    // ---- load & UI preference sync ----
    val primaryLoadMetric: String = "TSS", // "TSS", "DUAL", "TRIMP"
    val effortCardMode: String = "WEEK_AND_MONTH",
    val customization: DashboardCustomization = DashboardCustomization(),
)

class SettingsRepository(private val context: Context, internal val workspaceStorageKey: String? = null) {

    companion object {
        @Volatile
        internal var instance: SettingsRepository? = null

        fun clearInstanceForTest() {
            instance = null
        }
    }

    init {
        instance = this
    }

    private inner class PreferenceKeys {
        val ONBOARDING_DONE = booleanPreferencesKey("onboarding_done")
        val SEEDED = booleanPreferencesKey(workspacePreference("seeded"))
        val THEME_MODE = stringPreferencesKey("theme_mode")
        val THEME_PRESET = stringPreferencesKey("theme_preset")
        val DYNAMIC_COLOR = booleanPreferencesKey("dynamic_color")
        val AMOLED_BLACK = booleanPreferencesKey("amoled_black")
        val USE_IMPERIAL = booleanPreferencesKey(workspacePreference("use_imperial"))
        val VOICE_COACH = booleanPreferencesKey("voice_coach")
        val AUTO_PAUSE = booleanPreferencesKey("auto_pause")
        val GPS_SMOOTHING = booleanPreferencesKey("gps_smoothing")
        val GPS_SMOOTHING_MODE = stringPreferencesKey("gps_smoothing_mode")
        val SERVER_URL = stringPreferencesKey("server_url")
        val CONNECTION_ENABLED = booleanPreferencesKey("connection_enabled")
        val RESTORE_IN_PROGRESS = booleanPreferencesKey(workspacePreference("restore_in_progress"))
        val UPLOAD_ACTIVITIES = booleanPreferencesKey(workspacePreference("upload_activities_enabled"))
        val UPLOAD_EXISTING_ACTIVITIES = booleanPreferencesKey(workspacePreference("upload_existing_activities_enabled"))
        val UPLOAD_ACTIVITIES_CONSENT_SINCE = longPreferencesKey(workspacePreference("upload_activities_consent_since"))
        val STRAVA_AUTO_UPLOAD = booleanPreferencesKey(workspacePreference("strava_auto_upload_enabled"))
        val UPLOAD_EXISTING_HEALTH = booleanPreferencesKey(workspacePreference("upload_existing_health_enabled"))
        val HEALTH_METRICS_CONSENT_SINCE = longPreferencesKey(workspacePreference("health_metrics_consent_since"))
        val UPLOAD_PLANS = booleanPreferencesKey(workspacePreference("upload_plans_enabled"))
        val UPLOAD_EXISTING_PLANS = booleanPreferencesKey(workspacePreference("upload_existing_plans_enabled"))
        val UPLOAD_PLANS_CONSENT_SINCE = longPreferencesKey(workspacePreference("upload_plans_consent_since"))
        val REJECTED_LOCAL_GOAL_IDS = stringSetPreferencesKey(workspacePreference("rejected_local_goal_ids"))
        val LAST_SYNC_AT = longPreferencesKey(workspacePreference("last_sync_at"))
        val LAST_SYNC_SUMMARY = stringPreferencesKey(workspacePreference("last_sync_summary"))
        val DEMO_CLEANED = booleanPreferencesKey(workspacePreference("demo_cleaned"))
        val LAST_STRAVA_TRIGGER = longPreferencesKey(workspacePreference("last_strava_trigger"))
        val UPLOAD_COOLDOWN_UNTIL = longPreferencesKey(workspacePreference("upload_cooldown_until"))
        val GENERAL_READ_COOLDOWN_UNTIL = longPreferencesKey(workspacePreference("general_read_cooldown_until"))
        val ACTIVITY_READ_COOLDOWN_UNTIL = longPreferencesKey(workspacePreference("activity_read_cooldown_until"))
        val PROFILE_HYDRATION_KEY = stringPreferencesKey(workspacePreference("profile_hydration_key"))
        val PROFILE_HYDRATED_AT = longPreferencesKey(workspacePreference("profile_hydrated_at"))
        val AI_SESSION_ID = stringPreferencesKey(workspacePreference("ai_session_id"))
        val LOCAL_AI_SESSION_ID = stringPreferencesKey(workspacePreference("local_ai_session_id"))
        val LOGIN_PROMPT_DISMISSED = booleanPreferencesKey(workspacePreference("login_prompt_dismissed"))
        val LOGIN_PROMPT_REMIND_AT = longPreferencesKey(workspacePreference("login_prompt_remind_at"))
        val HC_IMPORT_ENABLED = booleanPreferencesKey(workspacePreference("health_connect_import_enabled"))
        val HC_EXPORT_WORKOUTS_ENABLED = booleanPreferencesKey(workspacePreference("health_connect_export_workouts_enabled"))
        val HC_LAST_IMPORT_AT = longPreferencesKey(workspacePreference("health_connect_last_import_at"))
        val HC_FIRST_GRANT_OBSERVED_AT = longPreferencesKey(workspacePreference("hc_first_grant_observed_at"))
        val HC_LAST_IMPORT_SUMMARY = stringPreferencesKey(workspacePreference("health_connect_last_import_summary"))
        val HC_RESTING_HR_ENABLED = booleanPreferencesKey(workspacePreference("hc_resting_hr_enabled"))
        val HC_HRV_ENABLED = booleanPreferencesKey(workspacePreference("hc_hrv_enabled"))
        val HC_SLEEP_ENABLED = booleanPreferencesKey(workspacePreference("hc_sleep_enabled"))
        val HEALTH_METRICS_SYNC_ENABLED = booleanPreferencesKey(workspacePreference("health_metrics_upload_consent_v2"))
        val OFFLINE_MODE_CHOSEN = booleanPreferencesKey(workspacePreference("offline_mode_chosen"))
        val READINESS_SCORE_ENGINE = intPreferencesKey(workspacePreference("readiness_score_engine"))
        val BODY_AUTO_REFRESH_DAY = longPreferencesKey(workspacePreference("body_auto_refresh_day"))
        // ---- cycling FTP settings ----
        val FTP_WATTS = intPreferencesKey(workspacePreference("ftp_watts"))
        val AUTO_ESTIMATE_FTP = booleanPreferencesKey(workspacePreference("auto_estimate_ftp"))
        // ---- analytics: marathon shape, MyWhoosh matching & VO2max calibration ----
        val INCLUDE_CROSS_TRAINING = booleanPreferencesKey(workspacePreference("include_cross_training"))
        val MATCH_TO_MY_WHOOSH = booleanPreferencesKey(workspacePreference("match_to_my_whoosh"))
        val EFFECTIVE_VO2MAX_CORRECTION = doublePreferencesKey(workspacePreference("effective_vo2max_correction"))
        // ---- server two-metric snapshot (VDOT + aerobic VO2max) ----
        val SERVER_METRICS_VDOT = doublePreferencesKey(workspacePreference("server_metrics_best_effort_vdot"))
        val SERVER_METRICS_AEROBIC_VO2MAX = doublePreferencesKey(workspacePreference("server_metrics_aerobic_vo2max"))
        val SERVER_METRICS_COMPUTED_AT = longPreferencesKey(workspacePreference("server_metrics_computed_at"))
        // ---- load & UI preference sync ----
        val PRIMARY_LOAD_METRIC = stringPreferencesKey(workspacePreference("primary_load_metric"))
        val EFFORT_CARD_MODE = stringPreferencesKey(workspacePreference("effort_card_mode"))
        val DASHBOARD_LAYOUT = stringPreferencesKey(workspacePreference("dashboard_layout"))
        val WORKOUT_STYLE = stringPreferencesKey(workspacePreference("dashboard_workout_style"))
        val COUNTDOWN_STYLE = stringPreferencesKey(workspacePreference("dashboard_countdown_style"))
        val DASHBOARD_METRICS = stringSetPreferencesKey(workspacePreference("dashboard_metrics"))
        val DASHBOARD_WIDGETS = stringSetPreferencesKey(workspacePreference("dashboard_widgets"))
    }

    private fun workspacePreference(name: String): String =
        workspaceStorageKey?.let { "workspace.$it.$name" } ?: name

    private val Keys = PreferenceKeys()

    internal suspend fun configureConnection(origin: String, enabled: Boolean) {
        context.dataStore.edit {
            it[Keys.SERVER_URL] = origin
            it[Keys.CONNECTION_ENABLED] = enabled
        }
    }

    internal suspend fun restoreConnectionOrigin(): String {
        val stored = settingsOnce().serverUrl
        return try {
            com.runflow2.app.data.net.Api.normalizeServerUrl(stored)
        } catch (_: IllegalArgumentException) {
            configureConnection("", enabled = false)
            ""
        }
    }

    internal suspend fun migrateGuestPresentationPreferences() {
        check(workspaceStorageKey == "guest")
        val migrated = booleanPreferencesKey(workspacePreference("presentation_migrated"))
        context.dataStore.edit { preferences ->
            if (preferences[migrated] == true) return@edit
            fun <T> copy(source: Preferences.Key<T>, target: Preferences.Key<T>) {
                if (preferences[target] == null) preferences[source]?.let { preferences[target] = it }
            }
            copy(booleanPreferencesKey("use_imperial"), Keys.USE_IMPERIAL)
            copy(stringPreferencesKey("effort_card_mode"), Keys.EFFORT_CARD_MODE)
            copy(stringPreferencesKey("dashboard_layout"), Keys.DASHBOARD_LAYOUT)
            copy(stringPreferencesKey("dashboard_workout_style"), Keys.WORKOUT_STYLE)
            copy(stringPreferencesKey("dashboard_countdown_style"), Keys.COUNTDOWN_STYLE)
            copy(stringSetPreferencesKey("dashboard_metrics"), Keys.DASHBOARD_METRICS)
            copy(stringSetPreferencesKey("dashboard_widgets"), Keys.DASHBOARD_WIDGETS)
            preferences[migrated] = true
        }
    }

    internal suspend fun registerWorkspace(storageKey: String, hasLegacyDatabase: Boolean) {
        context.dataStore.edit {
            it[stringPreferencesKey("workspace_manifest.$storageKey")] =
                if (storageKey == "guest") "guest" else "account"
            if (hasLegacyDatabase) {
                it[stringPreferencesKey("workspace_manifest.legacy")] = "quarantined_in_place"
            }
        }
    }

    val settings: Flow<AppSettings> = context.dataStore.data.map { p ->
        val resolvedPreset = p[Keys.THEME_PRESET]?.let { runCatching { ThemePreset.valueOf(it) }.getOrNull() }
            ?: when (p[Keys.DYNAMIC_COLOR]) {
                true -> ThemePreset.DYNAMIC
                false -> ThemePreset.RUNFLOW_ORANGE
                null -> ThemePreset.ALPINE_COBALT
            }
        val resolvedSmoothingMode = p[Keys.GPS_SMOOTHING_MODE]?.let { runCatching { GpsSmoothingMode.valueOf(it) }.getOrNull() }
            ?: if (p[Keys.GPS_SMOOTHING] == false) GpsSmoothingMode.OFF else GpsSmoothingMode.LOW
        AppSettings(
            onboardingDone = p[Keys.ONBOARDING_DONE] ?: false,
            seeded = p[Keys.SEEDED] ?: false,
            themeMode = p[Keys.THEME_MODE]?.let { runCatching { ThemeMode.valueOf(it) }.getOrNull() }
                ?: ThemeMode.SYSTEM,
            themePreset = resolvedPreset,
            dynamicColor = resolvedPreset == ThemePreset.DYNAMIC,
            amoledBlack = p[Keys.AMOLED_BLACK] ?: false,
            useImperial = p[Keys.USE_IMPERIAL] ?: false,
            voiceCoach = p[Keys.VOICE_COACH] ?: true,
            autoPause = p[Keys.AUTO_PAUSE] ?: true,
            gpsSmoothing = resolvedSmoothingMode != GpsSmoothingMode.OFF,
            gpsSmoothingMode = resolvedSmoothingMode,
            serverUrl = p[Keys.SERVER_URL] ?: "",
            connectionEnabled = (p[Keys.CONNECTION_ENABLED] ?: false) && !(p[Keys.RESTORE_IN_PROGRESS] ?: false),
            restoreInProgress = p[Keys.RESTORE_IN_PROGRESS] ?: false,
            uploadActivitiesEnabled = p[Keys.UPLOAD_ACTIVITIES] ?: false,
            uploadExistingActivitiesEnabled = p[Keys.UPLOAD_EXISTING_ACTIVITIES] ?: false,
            uploadActivitiesConsentSince = p[Keys.UPLOAD_ACTIVITIES_CONSENT_SINCE] ?: 0L,
            stravaAutoUploadEnabled = p[Keys.STRAVA_AUTO_UPLOAD] ?: true,
            uploadPlansEnabled = p[Keys.UPLOAD_PLANS] ?: false,
            uploadExistingPlansEnabled = p[Keys.UPLOAD_EXISTING_PLANS] ?: false,
            uploadPlansConsentSince = p[Keys.UPLOAD_PLANS_CONSENT_SINCE] ?: 0L,
            rejectedLocalGoalIds = p[Keys.REJECTED_LOCAL_GOAL_IDS] ?: emptySet(),
            lastSyncAt = p[Keys.LAST_SYNC_AT] ?: 0L,
            lastSyncSummary = p[Keys.LAST_SYNC_SUMMARY] ?: "",
            demoCleaned = p[Keys.DEMO_CLEANED] ?: false,
            lastStravaTriggerAt = p[Keys.LAST_STRAVA_TRIGGER] ?: 0L,
            uploadCooldownUntil = p[Keys.UPLOAD_COOLDOWN_UNTIL] ?: 0L,
            generalReadCooldownUntil = p[Keys.GENERAL_READ_COOLDOWN_UNTIL] ?: 0L,
            activityReadCooldownUntil = p[Keys.ACTIVITY_READ_COOLDOWN_UNTIL] ?: 0L,
            profileHydrationKey = p[Keys.PROFILE_HYDRATION_KEY] ?: "",
            profileHydratedAt = p[Keys.PROFILE_HYDRATED_AT] ?: 0L,
            aiSessionId = p[Keys.AI_SESSION_ID] ?: "",
            localAiSessionId = p[Keys.LOCAL_AI_SESSION_ID] ?: "",
            loginPromptDismissed = p[Keys.LOGIN_PROMPT_DISMISSED] ?: false,
            loginPromptRemindAt = p[Keys.LOGIN_PROMPT_REMIND_AT] ?: 0L,
            healthConnectImportEnabled = p[Keys.HC_IMPORT_ENABLED] ?: false,
            hcExportWorkoutsEnabled = p[Keys.HC_EXPORT_WORKOUTS_ENABLED] ?: false,
            healthConnectLastImportAt = p[Keys.HC_LAST_IMPORT_AT] ?: 0L,
            hcFirstGrantObservedAt = p[Keys.HC_FIRST_GRANT_OBSERVED_AT] ?: 0L,
            healthConnectLastImportSummary = p[Keys.HC_LAST_IMPORT_SUMMARY] ?: "",
            hcRestingHrEnabled = p[Keys.HC_RESTING_HR_ENABLED] ?: false,
            hcHrvEnabled = p[Keys.HC_HRV_ENABLED] ?: false,
            hcSleepEnabled = p[Keys.HC_SLEEP_ENABLED] ?: false,
            healthMetricsSyncEnabled = p[Keys.HEALTH_METRICS_SYNC_ENABLED] ?: false,
            uploadExistingHealthEnabled = p[Keys.UPLOAD_EXISTING_HEALTH] ?: false,
            healthMetricsConsentSince = p[Keys.HEALTH_METRICS_CONSENT_SINCE] ?: 0L,
            offlineModeChosen = p[Keys.OFFLINE_MODE_CHOSEN] ?: true,
            bodyAutoRefreshDay = p[Keys.BODY_AUTO_REFRESH_DAY] ?: 0L,
            ftpWatts = p[Keys.FTP_WATTS] ?: 0,
            autoEstimateFtp = p[Keys.AUTO_ESTIMATE_FTP] ?: true,
            includeCrossTraining = p[Keys.INCLUDE_CROSS_TRAINING] ?: false,
            matchToMyWhoosh = p[Keys.MATCH_TO_MY_WHOOSH] ?: false,
            effectiveVo2maxCorrection = p[Keys.EFFECTIVE_VO2MAX_CORRECTION] ?: 1.0,
            primaryLoadMetric = p[Keys.PRIMARY_LOAD_METRIC] ?: "TSS",
            effortCardMode = p[Keys.EFFORT_CARD_MODE] ?: "WEEK_AND_MONTH",
            customization = DashboardCustomization(
                layout = parseEnum(p[Keys.DASHBOARD_LAYOUT], DashboardLayout.RUNNING),
                workoutStyle = parseEnum(p[Keys.WORKOUT_STYLE], WorkoutCardStyle.COMPACT),
                countdownStyle = parseEnum(p[Keys.COUNTDOWN_STYLE], CountdownStyle.BAR),
                metrics = parseDashboardMetrics(p[Keys.DASHBOARD_METRICS]),
                visibleWidgets = parseVisibleWidgets(p[Keys.DASHBOARD_WIDGETS]),
            ),
        )
    }

    suspend fun settingsOnce(): AppSettings = settings.first()

    suspend fun setOnboardingDone() = context.dataStore.edit { it[Keys.ONBOARDING_DONE] = true }
    suspend fun setSeeded() = context.dataStore.edit { it[Keys.SEEDED] = true }

    suspend fun setThemeMode(mode: ThemeMode) =
        context.dataStore.edit { it[Keys.THEME_MODE] = mode.name }

    suspend fun setThemePreset(preset: ThemePreset) = context.dataStore.edit {
        it[Keys.THEME_PRESET] = preset.name
        it[Keys.DYNAMIC_COLOR] = (preset == ThemePreset.DYNAMIC)
    }

    suspend fun setDynamicColor(enabled: Boolean) = context.dataStore.edit {
        val preset = if (enabled) ThemePreset.DYNAMIC else ThemePreset.ALPINE_COBALT
        it[Keys.THEME_PRESET] = preset.name
        it[Keys.DYNAMIC_COLOR] = enabled
    }

    suspend fun setAmoledBlack(enabled: Boolean) =
        context.dataStore.edit { it[Keys.AMOLED_BLACK] = enabled }

    suspend fun setUseImperial(enabled: Boolean) =
        context.dataStore.edit { it[Keys.USE_IMPERIAL] = enabled }

    suspend fun setVoiceCoach(enabled: Boolean) =
        context.dataStore.edit { it[Keys.VOICE_COACH] = enabled }

    suspend fun setAutoPause(enabled: Boolean) =
        context.dataStore.edit { it[Keys.AUTO_PAUSE] = enabled }

    suspend fun setGpsSmoothingMode(mode: GpsSmoothingMode) = context.dataStore.edit {
        it[Keys.GPS_SMOOTHING_MODE] = mode.name
        it[Keys.GPS_SMOOTHING] = (mode != GpsSmoothingMode.OFF)
    }

    suspend fun setGpsSmoothing(enabled: Boolean) = context.dataStore.edit {
        val mode = if (enabled) GpsSmoothingMode.LOW else GpsSmoothingMode.OFF
        it[Keys.GPS_SMOOTHING] = enabled
        it[Keys.GPS_SMOOTHING_MODE] = mode.name
    }

    /** Stores an explicit origin; an empty value means no server. */
    internal suspend fun setServerUrl(url: String) = context.dataStore.edit {
        val normalized = com.runflow2.app.data.net.Api.normalizeServerUrl(url)
        it[Keys.SERVER_URL] = normalized
        it[Keys.CONNECTION_ENABLED] = false
    }

    internal suspend fun setConnectionEnabled(enabled: Boolean) = context.dataStore.edit {
        require(!enabled || (it[Keys.RESTORE_IN_PROGRESS] != true && !it[Keys.SERVER_URL].isNullOrBlank())) { "Configure a server first" }
        it[Keys.CONNECTION_ENABLED] = enabled
    }
    suspend fun beginRestore() = context.dataStore.edit {
        it[Keys.RESTORE_IN_PROGRESS] = true
        it[Keys.CONNECTION_ENABLED] = false
        it[Keys.UPLOAD_ACTIVITIES] = false
        it[Keys.UPLOAD_EXISTING_ACTIVITIES] = false
        it.remove(Keys.UPLOAD_ACTIVITIES_CONSENT_SINCE)
        it[Keys.UPLOAD_EXISTING_HEALTH] = false
        it.remove(Keys.HEALTH_METRICS_CONSENT_SINCE)
        it[Keys.UPLOAD_PLANS] = false
        it[Keys.UPLOAD_EXISTING_PLANS] = false
        it.remove(Keys.UPLOAD_PLANS_CONSENT_SINCE)
        it[Keys.HEALTH_METRICS_SYNC_ENABLED] = false
    }
    suspend fun finishRestore() = context.dataStore.edit { it[Keys.RESTORE_IN_PROGRESS] = false }
    suspend fun setUploadActivitiesEnabled(enabled: Boolean) = context.dataStore.edit {
        if (enabled && it[Keys.UPLOAD_ACTIVITIES] != true) it[Keys.UPLOAD_ACTIVITIES_CONSENT_SINCE] = System.currentTimeMillis()
        if (!enabled) { it.remove(Keys.UPLOAD_ACTIVITIES_CONSENT_SINCE); it[Keys.UPLOAD_EXISTING_ACTIVITIES] = false }
        it[Keys.UPLOAD_ACTIVITIES] = enabled
    }
    suspend fun setUploadExistingActivitiesEnabled(enabled: Boolean) = context.dataStore.edit {
        require(!enabled || it[Keys.UPLOAD_ACTIVITIES] == true)
        it[Keys.UPLOAD_EXISTING_ACTIVITIES] = enabled
    }
    suspend fun setStravaAutoUploadEnabled(enabled: Boolean) = context.dataStore.edit {
        it[Keys.STRAVA_AUTO_UPLOAD] = enabled
    }
    suspend fun setUploadPlansEnabled(enabled: Boolean) = context.dataStore.edit {
        if (enabled && it[Keys.UPLOAD_PLANS] != true) it[Keys.UPLOAD_PLANS_CONSENT_SINCE] = System.currentTimeMillis()
        if (!enabled) {
            it.remove(Keys.UPLOAD_PLANS_CONSENT_SINCE)
            it[Keys.UPLOAD_EXISTING_PLANS] = false
        }
        it[Keys.UPLOAD_PLANS] = enabled
    }
    suspend fun setUploadExistingPlansEnabled(enabled: Boolean) = context.dataStore.edit {
        require(!enabled || it[Keys.UPLOAD_PLANS] == true) { "Enable plan uploads first" }
        it[Keys.UPLOAD_EXISTING_PLANS] = enabled
    }

    suspend fun addRejectedLocalGoalId(goalId: String) = context.dataStore.edit {
        val current = it[Keys.REJECTED_LOCAL_GOAL_IDS] ?: emptySet()
        it[Keys.REJECTED_LOCAL_GOAL_IDS] = current + goalId
    }

    suspend fun clearRejectedLocalGoalId(goalId: String) = context.dataStore.edit {
        val current = it[Keys.REJECTED_LOCAL_GOAL_IDS] ?: return@edit
        val updated = current - goalId
        if (updated.isEmpty()) it.remove(Keys.REJECTED_LOCAL_GOAL_IDS)
        else it[Keys.REJECTED_LOCAL_GOAL_IDS] = updated
    }

    suspend fun clearAllRejectedLocalGoalIds() = context.dataStore.edit {
        it.remove(Keys.REJECTED_LOCAL_GOAL_IDS)
    }

    suspend fun setLastSync(at: Long, summary: String) = context.dataStore.edit {
        it[Keys.LAST_SYNC_AT] = at
        it[Keys.LAST_SYNC_SUMMARY] = summary
    }

    suspend fun setDemoCleaned() = context.dataStore.edit { it[Keys.DEMO_CLEANED] = true }

    /** After a demo-data reset the demo cleanup on login should run again. */
    suspend fun setDemoCleanedFalseForReset() =
        context.dataStore.edit { it[Keys.DEMO_CLEANED] = false }

    suspend fun setLastStravaTrigger(at: Long) =
        context.dataStore.edit { it[Keys.LAST_STRAVA_TRIGGER] = at }

    suspend fun setUploadCooldownUntil(at: Long) =
        context.dataStore.edit { it[Keys.UPLOAD_COOLDOWN_UNTIL] = at }

    /**
     * Stable provenance for "this account successfully hydrated its profile from
     * this server origin". A row inherited from another account or origin is
     * never treated as a signed-in server profile.
     */
    fun profileHydrationKey(userId: String?, serverUrl: String): String {
        val origin = com.runflow2.app.data.net.Api.normalizeServerUrl(serverUrl)
        return "${userId?.trim().orEmpty()}@$origin"
    }

    suspend fun markProfileHydrated(key: String) = context.dataStore.edit {
        it[Keys.PROFILE_HYDRATION_KEY] = key
        it[Keys.PROFILE_HYDRATED_AT] = System.currentTimeMillis()
    }

    suspend fun clearProfileHydration() = context.dataStore.edit {
        it.remove(Keys.PROFILE_HYDRATION_KEY)
        it.remove(Keys.PROFILE_HYDRATED_AT)
    }

    suspend fun setGeneralReadCooldownUntil(at: Long) =
        context.dataStore.edit { it[Keys.GENERAL_READ_COOLDOWN_UNTIL] = at }
    suspend fun setActivityReadCooldownUntil(at: Long) =
        context.dataStore.edit { it[Keys.ACTIVITY_READ_COOLDOWN_UNTIL] = at }

    suspend fun setAiSessionId(id: String) =
        context.dataStore.edit { it[Keys.AI_SESSION_ID] = id }

    suspend fun setLocalAiSessionId(id: String) =
        context.dataStore.edit { it[Keys.LOCAL_AI_SESSION_ID] = id }

    /** "Dismiss" on the login nudge: never show it again. */
    suspend fun setLoginPromptDismissed() = context.dataStore.edit {
        it[Keys.LOGIN_PROMPT_DISMISSED] = true
    }

    /** "Remind in a week": snooze the login nudge until [at]. */
    suspend fun setLoginPromptRemindAt(at: Long) = context.dataStore.edit {
        it[Keys.LOGIN_PROMPT_REMIND_AT] = at
    }

    // ---- Health Connect ----

    /** Import toggle: when true, runs are pulled from Health Connect on sync. */
    suspend fun setHealthConnectImportEnabled(enabled: Boolean) = context.dataStore.edit {
        it[Keys.HC_IMPORT_ENABLED] = enabled
    }

    /** Export toggle: when true, newly recorded workouts are written to Health Connect (e.g. for Strava). */
    suspend fun setHcExportWorkoutsEnabled(enabled: Boolean) = context.dataStore.edit {
        it[Keys.HC_EXPORT_WORKOUTS_ENABLED] = enabled
    }

    suspend fun setHealthConnectLastImport(at: Long, summary: String) = context.dataStore.edit {
        it[Keys.HC_LAST_IMPORT_AT] = at
        it[Keys.HC_LAST_IMPORT_SUMMARY] = summary
    }

    /** Keep the earliest observed grant; HC does not expose its original grant date. */
    suspend fun observeHealthConnectGrant(at: Long = System.currentTimeMillis()) = context.dataStore.edit {
        val previous = it[Keys.HC_FIRST_GRANT_OBSERVED_AT] ?: 0L
        if (previous <= 0 || at < previous) it[Keys.HC_FIRST_GRANT_OBSERVED_AT] = at
    }

    /** Per-metric Health Connect import toggles feeding the readiness score. */
    suspend fun setHcRestingHrEnabled(enabled: Boolean) =
        context.dataStore.edit { it[Keys.HC_RESTING_HR_ENABLED] = enabled }

    suspend fun setHcHrvEnabled(enabled: Boolean) =
        context.dataStore.edit { it[Keys.HC_HRV_ENABLED] = enabled }

    suspend fun setHcSleepEnabled(enabled: Boolean) =
        context.dataStore.edit { it[Keys.HC_SLEEP_ENABLED] = enabled }

    /** When true, daily health metrics sync to the server for signed-in users. */
    suspend fun setHealthMetricsSyncEnabled(enabled: Boolean) = context.dataStore.edit {
        if (enabled && it[Keys.HEALTH_METRICS_SYNC_ENABLED] != true) it[Keys.HEALTH_METRICS_CONSENT_SINCE] = System.currentTimeMillis()
        if (!enabled) { it.remove(Keys.HEALTH_METRICS_CONSENT_SINCE); it[Keys.UPLOAD_EXISTING_HEALTH] = false }
        it[Keys.HEALTH_METRICS_SYNC_ENABLED] = enabled
    }
    suspend fun setUploadExistingHealthEnabled(enabled: Boolean) = context.dataStore.edit {
        require(!enabled || it[Keys.HEALTH_METRICS_SYNC_ENABLED] == true)
        it[Keys.UPLOAD_EXISTING_HEALTH] = enabled
    }

    /** "Use offline" on the login nudge: suppress the sign-in prompt until login. */
    suspend fun setOfflineModeChosen(chosen: Boolean) =
        context.dataStore.edit { it[Keys.OFFLINE_MODE_CHOSEN] = chosen }

    suspend fun markReadinessPushed(scope: String, at: Long) =
        context.dataStore.edit { it[longPreferencesKey(workspacePreference("readiness_last_push_at_$scope"))] = at }

    suspend fun markReadinessHistoryPulled(scope: String, at: Long) =
        context.dataStore.edit { it[longPreferencesKey(workspacePreference("readiness_last_pull_at_$scope"))] = at }

    /** Epoch day of the last body auto-refresh (hrRest/hrMax/zones); 0 = never. */
    val bodyAutoRefreshDay: Flow<Long> =
        context.dataStore.data.map { it[Keys.BODY_AUTO_REFRESH_DAY] ?: 0L }

    /** Stamps the body auto-refresh as done for [epochDay] (only on actual change). */
    suspend fun setBodyAutoRefreshDay(epochDay: Long) =
        context.dataStore.edit { it[Keys.BODY_AUTO_REFRESH_DAY] = epochDay }

    /** Which readiness-scoring engine version produced the cached scores (0 = pre-continuous). */
    suspend fun readinessScoreEngine(): Int =
        context.dataStore.data.first()[Keys.READINESS_SCORE_ENGINE] ?: 0

    suspend fun setReadinessScoreEngine(version: Int) =
        context.dataStore.edit { it[Keys.READINESS_SCORE_ENGINE] = version }

    // ---- server two-metric snapshot (VDOT + aerobic VO2max) ----

    /**
     * The server's last two-metric computation, or null when it was never
     * fetched. Freshness is decided by [com.runflow2.app.domain.analytics.ServerMetrics]
     * at read time, not here.
     */
    suspend fun serverMetricsSnapshotOnce(): ServerMetricSnapshot? {
        val p = context.dataStore.data.first()
        val vdot = p[Keys.SERVER_METRICS_VDOT] ?: return null
        val computedAt = p[Keys.SERVER_METRICS_COMPUTED_AT] ?: return null
        return ServerMetricSnapshot(
            bestEffortVdot = vdot,
            aerobicVo2max = p[Keys.SERVER_METRICS_AEROBIC_VO2MAX],
            computedAtMs = computedAt,
        )
    }

    /** Replaces the cached snapshot; a null aerobic value clears the previous one. */
    suspend fun clearServerMetrics() = context.dataStore.edit {
        it.remove(Keys.SERVER_METRICS_VDOT)
        it.remove(Keys.SERVER_METRICS_AEROBIC_VO2MAX)
        it.remove(Keys.SERVER_METRICS_COMPUTED_AT)
    }

    suspend fun setServerMetrics(snapshot: ServerMetricSnapshot) = context.dataStore.edit {
        it[Keys.SERVER_METRICS_VDOT] = snapshot.bestEffortVdot
        it[Keys.SERVER_METRICS_COMPUTED_AT] = snapshot.computedAtMs
        if (snapshot.aerobicVo2max != null) {
            it[Keys.SERVER_METRICS_AEROBIC_VO2MAX] = snapshot.aerobicVo2max
        } else {
            it.remove(Keys.SERVER_METRICS_AEROBIC_VO2MAX)
        }
    }

    // ---- cycling FTP settings ----

    suspend fun setFtpWatts(watts: Int) = context.dataStore.edit {
        it[Keys.FTP_WATTS] = watts
    }

    suspend fun setAutoEstimateFtp(enabled: Boolean) = context.dataStore.edit {
        it[Keys.AUTO_ESTIMATE_FTP] = enabled
    }

    suspend fun setCyclingFtpSettings(watts: Int, autoEstimate: Boolean) = context.dataStore.edit {
        it[Keys.FTP_WATTS] = watts
        it[Keys.AUTO_ESTIMATE_FTP] = autoEstimate
    }

    // ---- analytics: marathon shape, MyWhoosh matching & VO2max calibration ----

    /** When true, rides/swims count toward the marathon-shape cross-training component. */
    suspend fun setIncludeCrossTraining(enabled: Boolean) = context.dataStore.edit {
        it[Keys.INCLUDE_CROSS_TRAINING] = enabled
    }

    /** When true, cycling workouts match to the closest MyWhoosh workout & enable custom .zwo export. */
    suspend fun setMatchToMyWhoosh(enabled: Boolean) = context.dataStore.edit {
        it[Keys.MATCH_TO_MY_WHOOSH] = enabled
    }

    /** Effective-VO2max calibration multiplier applied to the HR-based aerobic VO2max. */
    suspend fun setEffectiveVo2maxCorrection(factor: Double) = context.dataStore.edit {
        it[Keys.EFFECTIVE_VO2MAX_CORRECTION] = factor
    }

    // ---- load & UI preference sync ----

    suspend fun applyDashboardPreset(value: DashboardLayout) = context.dataStore.edit {
        it[Keys.DASHBOARD_LAYOUT] = value.name
        it[Keys.DASHBOARD_METRICS] = presetMetrics(value).map { metric -> metric.name }.toSet()
    }
    suspend fun setDashboardWidget(widget: DashboardWidget, enabled: Boolean) = context.dataStore.edit {
        val current = parseVisibleWidgets(it[Keys.DASHBOARD_WIDGETS])
        it[Keys.DASHBOARD_WIDGETS] = (if (enabled) current + widget else current - widget).map { item -> item.name }.toSet()
    }
    suspend fun setDashboardLayout(value: DashboardLayout) = context.dataStore.edit { it[Keys.DASHBOARD_LAYOUT] = value.name }
    suspend fun setWorkoutCardStyle(value: WorkoutCardStyle) = context.dataStore.edit { it[Keys.WORKOUT_STYLE] = value.name }
    suspend fun setCountdownStyle(value: CountdownStyle) = context.dataStore.edit { it[Keys.COUNTDOWN_STYLE] = value.name }
    suspend fun setDashboardMetric(metric: DashboardMetric, enabled: Boolean) = context.dataStore.edit {
        val current = parseDashboardMetrics(it[Keys.DASHBOARD_METRICS])
        it[Keys.DASHBOARD_METRICS] = (if (enabled) current + metric else current - metric).map { item -> item.name }.toSet()
    }
    suspend fun resetDashboardCustomization() = context.dataStore.edit {
        it.remove(Keys.DASHBOARD_LAYOUT)
        it.remove(Keys.WORKOUT_STYLE)
        it.remove(Keys.COUNTDOWN_STYLE)
        it.remove(Keys.DASHBOARD_METRICS)
        it.remove(Keys.DASHBOARD_WIDGETS)
        it.remove(Keys.EFFORT_CARD_MODE)
    }

    /** Sets the primary load metric: "TSS", "DUAL", or "TRIMP" (Decision U1). */
    suspend fun setPrimaryLoadMetric(mode: String) = context.dataStore.edit {
        it[Keys.PRIMARY_LOAD_METRIC] = mode
    }

    /** Sets the effort card display mode: "WEEK_AND_MONTH", "WEEK_ONLY", "LEGACY_KM". */
    suspend fun setEffortCardMode(mode: String) = context.dataStore.edit {
        it[Keys.EFFORT_CARD_MODE] = mode
    }
}

internal fun AppSettings.mayUploadActivity(startDate: Long): Boolean = connectionEnabled && uploadActivitiesEnabled &&
    uploadActivitiesConsentSince > 0L && (uploadExistingActivitiesEnabled || startDate > uploadActivitiesConsentSince)

internal fun AppSettings.mayUploadHealthDate(date: String): Boolean {
    if (!connectionEnabled || !healthMetricsSyncEnabled || healthMetricsConsentSince <= 0L) return false
    if (uploadExistingHealthEnabled) return true
    val consentDay = java.time.Instant.ofEpochMilli(healthMetricsConsentSince).atZone(java.time.ZoneId.systemDefault()).toLocalDate()
    return runCatching { java.time.LocalDate.parse(date).isAfter(consentDay) }.getOrDefault(false)
}
