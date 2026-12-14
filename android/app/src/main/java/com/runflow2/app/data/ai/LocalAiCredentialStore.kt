package com.runflow2.app.data.ai

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.runflow2.app.data.net.TokenCipher
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

private val Context.localAiCredDataStore by preferencesDataStore(name = "runflow_local_ai_creds")

enum class LocalAiProvider(
    val id: String,
    val displayName: String,
    val defaultModel: String,
    val defaultBaseUrl: String,
) {
    OPENAI(
        id = "openai",
        displayName = "OpenAI",
        defaultModel = "gpt-4o-mini",
        defaultBaseUrl = "https://api.openai.com/v1",
    ),
    GEMINI(
        id = "gemini",
        displayName = "Google Gemini",
        defaultModel = "gemini-2.5-flash",
        defaultBaseUrl = "https://generativelanguage.googleapis.com/v1beta",
    ),
    ANTHROPIC(
        id = "anthropic",
        displayName = "Anthropic Claude",
        defaultModel = "claude-sonnet-4-20250514",
        defaultBaseUrl = "https://api.anthropic.com/v1",
    ),
    OPENAI_COMPATIBLE(
        id = "openai_compatible",
        displayName = "OpenAI-compatible",
        defaultModel = "gpt-4o-mini",
        defaultBaseUrl = "https://openrouter.ai/api/v1",
    );

    companion object {
        fun fromId(raw: String?): LocalAiProvider =
            entries.firstOrNull { it.id == raw } ?: OPENAI
    }
}

data class LocalAiConfigState(
    val configured: Boolean = false,
    val provider: LocalAiProvider = LocalAiProvider.OPENAI,
    val model: String = LocalAiProvider.OPENAI.defaultModel,
    val baseUrl: String = LocalAiProvider.OPENAI.defaultBaseUrl,
    val lastError: String? = null,
)

data class LocalAiCredentials(
    val provider: LocalAiProvider,
    val apiKey: String,
    val model: String,
    val baseUrl: String,
)

/**
 * On-device encrypted storage for standalone BYOK AI Coach credentials, scoped by
 * workspace key so guest and account workspaces stay isolated.
 * API keys are encrypted at rest via [TokenCipher.DEFAULT] (Android Keystore AES-256-GCM)
 * and are never exposed in UI state, logs, or local backups.
 */
class LocalAiCredentialStore(
    private val context: Context,
    private val workspaceKey: String,
    private val cipher: TokenCipher = TokenCipher.DEFAULT,
) {
    private val prefix = "${workspaceKey}_local_ai_"
    private val kProvider = stringPreferencesKey("${prefix}provider")
    private val kApiKey = stringPreferencesKey("${prefix}api_key")
    private val kModel = stringPreferencesKey("${prefix}model")
    private val kBaseUrl = stringPreferencesKey("${prefix}base_url")

    val stateFlow: Flow<LocalAiConfigState> = context.localAiCredDataStore.data.map { prefs ->
        decodeState(prefs)
    }

    suspend fun state(): LocalAiConfigState {
        val prefs = context.localAiCredDataStore.data.first()
        val encKey = prefs[kApiKey]?.takeIf { it.isNotBlank() }
        if (encKey != null) {
            when (val res = cipher.decryptResult(encKey)) {
                is TokenCipher.DecryptResult.Success -> {
                    if (res.plaintext.isBlank()) {
                        clear()
                        return LocalAiConfigState(configured = false)
                    }
                }
                is TokenCipher.DecryptResult.PermanentlyInvalid -> {
                    clear()
                    return LocalAiConfigState(configured = false)
                }
                is TokenCipher.DecryptResult.TransientError -> {
                    val provider = LocalAiProvider.fromId(prefs[kProvider])
                    return LocalAiConfigState(
                        configured = false,
                        provider = provider,
                        model = prefs[kModel]?.takeIf { it.isNotBlank() } ?: provider.defaultModel,
                        baseUrl = prefs[kBaseUrl]?.takeIf { it.isNotBlank() } ?: provider.defaultBaseUrl,
                        lastError = "API key temporarily unavailable (keystore locked)",
                    )
                }
            }
        }
        return decodeState(prefs)
    }

    private fun decodeState(prefs: androidx.datastore.preferences.core.Preferences): LocalAiConfigState {
        val provider = LocalAiProvider.fromId(prefs[kProvider])
        val encKey = prefs[kApiKey]?.takeIf { it.isNotBlank() }
        val model = prefs[kModel]?.takeIf { it.isNotBlank() } ?: provider.defaultModel
        val baseUrl = prefs[kBaseUrl]?.takeIf { it.isNotBlank() } ?: provider.defaultBaseUrl
        if (encKey == null) {
            return LocalAiConfigState(
                configured = false,
                provider = provider,
                model = model,
                baseUrl = baseUrl,
            )
        }
        return LocalAiConfigState(
            configured = true,
            provider = provider,
            model = model,
            baseUrl = baseUrl,
        )
    }

    suspend fun credentials(): LocalAiCredentials? {
        val prefs = context.localAiCredDataStore.data.first()
        val encKey = prefs[kApiKey]?.takeIf { it.isNotBlank() } ?: return null
        val key = when (val res = cipher.decryptResult(encKey)) {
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
        val provider = LocalAiProvider.fromId(prefs[kProvider])
        val model = prefs[kModel]?.takeIf { it.isNotBlank() } ?: provider.defaultModel
        val baseUrl = prefs[kBaseUrl]?.takeIf { it.isNotBlank() } ?: provider.defaultBaseUrl
        return LocalAiCredentials(
            provider = provider,
            apiKey = key,
            model = model,
            baseUrl = baseUrl,
        )
    }

    suspend fun saveConfig(
        provider: LocalAiProvider,
        apiKey: String,
        model: String,
        baseUrl: String = "",
    ) {
        val trimmedKey = apiKey.trim()
        require(trimmedKey.isNotEmpty()) { "API key is required." }
        val normalizedBase = LocalAiClient.normalizeBaseUrl(
            if (provider == LocalAiProvider.OPENAI_COMPATIBLE && baseUrl.isNotBlank()) baseUrl
            else provider.defaultBaseUrl,
        )
        val effectiveModel = model.trim().ifBlank { provider.defaultModel }
        val encrypted = cipher.encrypt(trimmedKey)
        context.localAiCredDataStore.edit { p ->
            p[kProvider] = provider.id
            p[kApiKey] = encrypted
            p[kModel] = effectiveModel
            p[kBaseUrl] = normalizedBase
        }
    }

    suspend fun clear() {
        context.localAiCredDataStore.edit { p ->
            p.remove(kProvider)
            p.remove(kApiKey)
            p.remove(kModel)
            p.remove(kBaseUrl)
        }
    }
}
