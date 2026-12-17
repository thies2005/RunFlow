package com.runflow2.app.data.intervals

import android.content.Context
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.runflow2.app.data.net.TokenCipher
import kotlinx.coroutines.flow.first
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.time.LocalDate

private val Context.intervalsCredDataStore by preferencesDataStore(name = "runflow_intervals_creds")

@Serializable
internal data class DirectConfirmation(
    val athleteId: String,
    val goalId: String,
    val workoutId: String,
    val eventId: Long,
    val date: String,
)

internal fun decodeConfirmations(rows: Set<String>, athleteId: String, today: LocalDate) =
    rows.mapNotNull { row ->
        runCatching { Json.decodeFromString<DirectConfirmation>(row) }.getOrNull()
    }.filter {
        it.athleteId == athleteId && it.eventId > 0 && it.goalId.isNotBlank() && it.workoutId.isNotBlank() &&
            runCatching { LocalDate.parse(it.date) >= today }.getOrDefault(false)
    }

internal fun boundedBadges(previous: Set<String>, requested: Collection<String>, confirmed: Collection<String>) =
    ((previous - requested.toSet()) + confirmed.filter { it.isNotBlank() }).toList().takeLast(512).toSet()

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
    private val kPushError = stringPreferencesKey("${prefix}push_error")
    private val kLastError = stringPreferencesKey("${prefix}last_error")
    private val kDirectEvents = stringSetPreferencesKey("${prefix}direct_events")
    private val kDirectBadges = stringSetPreferencesKey("${prefix}direct_badges")
    private val kLegacyBadges = stringSetPreferencesKey("${prefix}pushed_workout_ids")
    private val kPushedWorkoutIds = stringSetPreferencesKey("${prefix}proxy_badges")

    suspend fun state(): DirectIntervalsState {
        val prefs = context.intervalsCredDataStore.data.first()
        val athleteId = prefs[kAthleteId]?.takeIf { it.isNotBlank() }
        val encKey = prefs[kApiKey]?.takeIf { it.isNotBlank() }
        if (athleteId == null || encKey == null) {
            return DirectIntervalsState(connected = false)
        }
        when (val res = cipher.decryptResult(encKey)) {
            is TokenCipher.DecryptResult.Success -> {
                if (res.plaintext.isBlank()) {
                    clear()
                    return DirectIntervalsState(connected = false)
                }
            }
            is TokenCipher.DecryptResult.PermanentlyInvalid -> {
                // Confirmed Keystore invalidation or corrupted ciphertext — clear stale credentials cleanly.
                clear()
                return DirectIntervalsState(connected = false)
            }
            is TokenCipher.DecryptResult.TransientError -> {
                // Transient Keystore/device-lock error — preserve persisted ciphertext.
                return DirectIntervalsState(
                    connected = false,
                    athleteId = athleteId,
                    athleteName = prefs[kAthleteName],
                    autoPushWorkouts = prefs[kAutoPush] ?: true,
                    autoPullActivities = prefs[kAutoPull] ?: true,
                    lastSyncAt = prefs[kLastSyncAt],
                    lastAutoPushAt = prefs[kLastAutoPushAt],
                    lastSyncStatus = prefs[kLastSyncStatus],
                    lastError = "Credentials temporarily unavailable (keystore locked)",
                )
            }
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
            lastError = prefs[kLastError] ?: prefs[kPushError],
        )
    }

    suspend fun credentials(): Pair<String, String>? {
        val prefs = context.intervalsCredDataStore.data.first()
        val athleteId = prefs[kAthleteId]?.takeIf { it.isNotBlank() } ?: return null
        val encKey = prefs[kApiKey]?.takeIf { it.isNotBlank() } ?: return null
        val apiKey = when (val res = cipher.decryptResult(encKey)) {
            is TokenCipher.DecryptResult.Success -> res.plaintext.takeIf { it.isNotBlank() } ?: run {
                clear()
                return null
            }
            is TokenCipher.DecryptResult.PermanentlyInvalid -> {
                clear()
                return null
            }
            is TokenCipher.DecryptResult.TransientError -> return null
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
            // The "0" alias may refer to a different athlete after a key change.
            if (athleteId == "0" || p[kAthleteId] != athleteId) {
                p.remove(kLegacyBadges)
                p.remove(kPushedWorkoutIds)
                p.remove(kDirectEvents)
                p.remove(kDirectBadges)
                p.remove(kLastAutoPushAt)
                p.remove(kLastSyncAt)
                p.remove(kLastSyncStatus)
            }
            p[kAthleteId] = athleteId
            if (athleteName != null) p[kAthleteName] = athleteName else p.remove(kAthleteName)
            p[kApiKey] = encrypted
            p[kAutoPush] = autoPushWorkouts
            p[kAutoPull] = autoPullActivities
            p.remove(kLastError)
            p.remove(kPushError)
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
            if (error != null) p[kPushError] = error else p.remove(kPushError)
        }
    }

    suspend fun recordPushError(error: String) {
        context.intervalsCredDataStore.edit { p ->
            p.remove(kLastAutoPushAt)
            p[kPushError] = error
        }
    }

    suspend fun clearPushError() {
        context.intervalsCredDataStore.edit { p ->
            p.remove(kPushError)
        }
    }

    suspend fun recordError(error: String) {
        context.intervalsCredDataStore.edit { p ->
            p[kLastError] = error
        }
    }

    suspend fun pushedWorkoutIds(mode: IntervalsMode): Set<String> {
        val key = if (mode == IntervalsMode.DIRECT) kDirectBadges else kPushedWorkoutIds
        return context.intervalsCredDataStore.data.first()[key].orEmpty()
    }

    suspend fun clearPushedWorkoutIds() {
        context.intervalsCredDataStore.edit {
            it.remove(kLegacyBadges)
            it.remove(kPushedWorkoutIds)
        }
    }

    suspend fun updateProxyBadges(requested: Collection<String>, confirmed: Collection<String>) {
        context.intervalsCredDataStore.edit { p ->
            p.remove(kLegacyBadges)
            p[kPushedWorkoutIds] = boundedBadges(p[kPushedWorkoutIds].orEmpty(), requested, confirmed)
            // A proxy upsert may have reused the same external ID and remote event.
            val athleteId = p[kAthleteId] ?: return@edit
            val known = decodeConfirmations(p[kDirectEvents].orEmpty(), athleteId, LocalDate.now())
            val replaced = confirmed.toSet()
            p[kDirectEvents] = known.filterNot { it.workoutId in replaced }
                .mapTo(mutableSetOf()) { Json.encodeToString(it) }
            p[kDirectBadges] = p[kDirectBadges].orEmpty() - replaced
        }
    }

    // Only an acknowledged DIRECT upsert can establish ownership. Legacy badges never qualify.
    internal suspend fun updateDirectEvents(
        athleteId: String,
        requested: List<String>,
        confirmed: List<DirectConfirmation>,
        today: LocalDate,
    ): List<DirectConfirmation> {
        val prefs = context.intervalsCredDataStore.edit { p ->
            check(p[kAthleteId] == athleteId)
            p.remove(kLegacyBadges)
            val previous = decodeConfirmations(p[kDirectEvents].orEmpty(), athleteId, today)
            val retained = previous.filterNot { old ->
                confirmed.any { it.workoutId == old.workoutId || it.eventId == old.eventId }
            }
            p[kDirectEvents] = (retained + confirmed.filter { it.date >= today.toString() })
                .mapTo(mutableSetOf()) { Json.encodeToString(it) }
            p[kDirectBadges] = boundedBadges(
                p[kDirectBadges].orEmpty().intersect(retained.map { it.workoutId }.toSet()),
                requested, confirmed.map { it.workoutId },
            )
        }
        return decodeConfirmations(prefs[kDirectEvents].orEmpty(), athleteId, today)
    }

    internal suspend fun forgetDirectEvent(event: DirectConfirmation) {
        context.intervalsCredDataStore.edit { p ->
            p[kDirectEvents] = p[kDirectEvents].orEmpty() - Json.encodeToString(event)
            p[kDirectBadges] = p[kDirectBadges].orEmpty() - event.workoutId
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
            p.remove(kPushError)
            p.remove(kLegacyBadges)
            p.remove(kPushedWorkoutIds)
            p.remove(kDirectEvents)
            p.remove(kDirectBadges)
        }
    }
}
