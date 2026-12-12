package com.runflow2.app.data.intervals

import android.content.Context
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.runflow2.app.data.net.TokenCipher
import kotlinx.coroutines.flow.first

private val Context.intervalsCredDataStore by preferencesDataStore(name = "runflow_intervals_creds")

data class DirectIntervalsState(
    val connected: Boolean = false,
    val athleteId: String? = null,
    val athleteName: String? = null,
    val autoPushWorkouts: Boolean = true,
    val autoPullActivities: Boolean = true,
    val lastSyncAt: Long? = null,
    val lastAutoPushAt: Long? = null,
    val lastSyncStatus: String? = null,
    val lastError: String? = null,
)

/**
 * On-device encrypted storage for standalone Intervals.icu bridge credentials,
 * scoped by workspace storage key so guest and account workspaces stay isolated.
 * API keys are encrypted at rest via [TokenCipher.DEFAULT] (Android Keystore AES-256-GCM)
 * and are never exposed in UI state or backups.
 */
class IntervalsCredentialStore(
    private val context: Context,
    private val workspaceKey: String,
    private val cipher: TokenCipher = TokenCipher.DEFAULT,
) {
    private val prefix = "${workspaceKey}_intervals_"
    private val kAthleteId = stringPreferencesKey("${prefix}athlete_id")
    private val kAthleteName = stringPreferencesKey("${prefix}athlete_name")
    private val kApiKey = stringPreferencesKey("${prefix}api_key")
    private val kAutoPush = booleanPreferencesKey("${prefix}auto_push")
    private val kAutoPull = booleanPreferencesKey("${prefix}auto_pull")
    private val kLastSyncAt = longPreferencesKey("${prefix}last_sync_at")
    private val kLastAutoPushAt = longPreferencesKey("${prefix}last_auto_push_at")
    private val kLastSyncStatus = stringPreferencesKey("${prefix}last_sync_status")
    private val kLastError = stringPreferencesKey("${prefix}last_error")

    suspend fun state(): DirectIntervalsState {
        val prefs = context.intervalsCredDataStore.data.first()
        val athleteId = prefs[kAthleteId]?.takeIf { it.isNotBlank() }
        val encKey = prefs[kApiKey]?.takeIf { it.isNotBlank() }
        if (athleteId == null || encKey == null) {
            return DirectIntervalsState(connected = false)
        }
        val decrypted = cipher.decrypt(encKey)
        if (decrypted.isNullOrBlank()) {
            // Keystore invalidated — clear stale encrypted credentials cleanly.
            clear()
            return DirectIntervalsState(connected = false)
        }
        return DirectIntervalsState(
            connected = true,
            athleteId = athleteId,
            athleteName = prefs[kAthleteName],
            autoPushWorkouts = prefs[kAutoPush] ?: true,
            autoPullActivities = prefs[kAutoPull] ?: true,
            lastSyncAt = prefs[kLastSyncAt],
            lastAutoPushAt = prefs[kLastAutoPushAt],
            lastSyncStatus = prefs[kLastSyncStatus],
            lastError = prefs[kLastError],
        )
    }

    suspend fun credentials(): Pair<String, String>? {
        val prefs = context.intervalsCredDataStore.data.first()
        val athleteId = prefs[kAthleteId]?.takeIf { it.isNotBlank() } ?: return null
        val encKey = prefs[kApiKey]?.takeIf { it.isNotBlank() } ?: return null
        val apiKey = cipher.decrypt(encKey)?.takeIf { it.isNotBlank() } ?: run {
            clear()
            return null
        }
        return athleteId to apiKey
    }

    suspend fun saveConnection(
        athleteId: String,
        apiKey: String,
        athleteName: String?,
        autoPushWorkouts: Boolean = true,
        autoPullActivities: Boolean = true,
    ) {
        val encrypted = cipher.encrypt(apiKey)
        context.intervalsCredDataStore.edit { p ->
            p[kAthleteId] = athleteId
            if (athleteName != null) p[kAthleteName] = athleteName else p.remove(kAthleteName)
            p[kApiKey] = encrypted
            p[kAutoPush] = autoPushWorkouts
            p[kAutoPull] = autoPullActivities
            p.remove(kLastError)
        }
    }

    suspend fun updateSettings(autoPushWorkouts: Boolean? = null, autoPullActivities: Boolean? = null) {
        context.intervalsCredDataStore.edit { p ->
            autoPushWorkouts?.let { p[kAutoPush] = it }
            autoPullActivities?.let { p[kAutoPull] = it }
        }
    }

    suspend fun recordSyncResult(nowMs: Long, status: String, error: String? = null) {
        context.intervalsCredDataStore.edit { p ->
            p[kLastSyncAt] = nowMs
            p[kLastSyncStatus] = status
            if (error != null) p[kLastError] = error else p.remove(kLastError)
        }
    }

    suspend fun recordAutoPushResult(nowMs: Long, error: String? = null) {
        context.intervalsCredDataStore.edit { p ->
            p[kLastAutoPushAt] = nowMs
            if (error != null) p[kLastError] = error else p.remove(kLastError)
        }
    }

    suspend fun recordError(error: String) {
        context.intervalsCredDataStore.edit { p ->
            p[kLastError] = error
        }
    }

    suspend fun clear() {
        context.intervalsCredDataStore.edit { p ->
            p.remove(kAthleteId)
            p.remove(kAthleteName)
            p.remove(kApiKey)
            p.remove(kAutoPush)
            p.remove(kAutoPull)
            p.remove(kLastSyncAt)
            p.remove(kLastAutoPushAt)
            p.remove(kLastSyncStatus)
            p.remove(kLastError)
        }
    }
}
