package com.runflow2.app.data.net

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.runflow2.app.core.util.AppLog
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.security.KeyStore
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

private val Context.authDataStore by preferencesDataStore(name = "runflow_auth")

data class AuthState(
    /** False until the persisted session (if any) has been restored — gates UI that must not flash for signed-in users. */
    val initialized: Boolean = false,
    val loggedIn: Boolean = false,
    val userId: String? = null,
    val email: String? = null,
    val name: String? = null,
    val origin: String? = null,
)

/**
 * Bearer-token session storage. Tokens live in a private DataStore; a
 * single-flight mutex guards refresh so concurrent 401s trigger one refresh.
 */
interface SessionTokenStore {
    fun accessToken(): String?
    suspend fun clear()
    suspend fun refreshWith(apiProvider: suspend () -> RunFlowApi): String?
}

/**
 * Encrypts and decrypts stored auth tokens at rest (RF-24).
 * Ciphertext format: `v1:<iv_b64>:<ct_b64>`.
 */
interface TokenCipher {
    fun encrypt(plaintext: String): String
    fun decrypt(stored: String): String?
    fun isEncrypted(stored: String): Boolean = stored.startsWith(PREFIX)

    companion object {
        const val PREFIX = "v1:"
        private const val GCM_TAG_BITS = 128
        private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
        private const val KEY_ALIAS = "runflow_auth_tokens_aes_gcm_v1"

        private val jvmFallbackKey: SecretKey by lazy {
            val bytes = ByteArray(32)
            java.security.SecureRandom().nextBytes(bytes)
            SecretKeySpec(bytes, "AES")
        }

        val DEFAULT: TokenCipher = object : TokenCipher {
            private fun resolveSecretKey(): SecretKey {
                return runCatching {
                    val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
                    val existing = (ks.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.secretKey
                    if (existing != null) return@runCatching existing
                    val kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
                    kg.init(
                        KeyGenParameterSpec.Builder(
                            KEY_ALIAS,
                            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                        )
                            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                            .setKeySize(256)
                            .build()
                    )
                    kg.generateKey()
                }.getOrElse { jvmFallbackKey }
            }

            override fun encrypt(plaintext: String): String {
                if (plaintext.isEmpty()) return plaintext
                val key = resolveSecretKey()
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.ENCRYPT_MODE, key)
                val iv = Base64.getUrlEncoder().withoutPadding().encodeToString(cipher.iv)
                val ct = Base64.getUrlEncoder().withoutPadding().encodeToString(
                    cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
                )
                return "$PREFIX$iv:$ct"
            }

            override fun decrypt(stored: String): String? {
                if (stored.isEmpty()) return null
                if (!isEncrypted(stored)) return stored // Transparent plaintext migration read
                val body = stored.removePrefix(PREFIX)
                val sep = body.indexOf(':')
                if (sep <= 0) return null
                return runCatching {
                    val iv = Base64.getUrlDecoder().decode(body.substring(0, sep))
                    val ct = Base64.getUrlDecoder().decode(body.substring(sep + 1))
                    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                    cipher.init(Cipher.DECRYPT_MODE, resolveSecretKey(), GCMParameterSpec(GCM_TAG_BITS, iv))
                    String(cipher.doFinal(ct), Charsets.UTF_8)
                }.getOrNull()
            }
        }
    }
}

class AuthStore(
    internal val context: Context,
    private val cipher: TokenCipher = TokenCipher.DEFAULT,
    private val restoreOnInit: Boolean = true,
) : SessionTokenStore {

    private object Keys {
        val ACCESS = stringPreferencesKey("access_token")
        val REFRESH = stringPreferencesKey("refresh_token")
        val ORIGIN = stringPreferencesKey("server_origin")
        val USER_ID = stringPreferencesKey("user_id")
        val EMAIL = stringPreferencesKey("email")
        val NAME = stringPreferencesKey("name")
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val refreshMutex = Mutex()
    @Volatile private var retired = false
    @Volatile private var cachedAccess: String? = null
    @Volatile private var cachedRefresh: String? = null

    private val _state = MutableStateFlow(AuthState())
    val state: StateFlow<AuthState> = _state

    /**
     * OAuth handshake hand-off: the browser flow ends in a runflow2:// deep
     * link; MainActivity parks the parsed result here and the login UI
     * completes the exchange. Cleared once consumed.
     */
    val pendingOAuthCode = MutableStateFlow<String?>(null)
    val pendingOAuthCodeVerifier = MutableStateFlow<String?>(null)
    val pendingOAuthError = MutableStateFlow<String?>(null)

    fun offerOAuthResult(result: com.runflow2.app.data.net.StravaAuth.Callback) {
        when (result) {
            is StravaAuth.Callback.Authorized -> {
                // The runflow2:// deep link is deliverable by any app on the
                // device: only accept a code that completes an authorization
                // flow this app instance started (nonce-bound state, in
                // flight, not expired, single use). Anything else is logged
                // and dropped — no session change, no parked code.
                val matchedFlow = StravaAuth.consumeMatchingFlow(result.state)
                if (matchedFlow == null) {
                    AppLog.w("Auth", "OAuth callback rejected: state does not match an in-app authorization flow (possible forged deep link)")
                    return
                }
                pendingOAuthError.value = null
                pendingOAuthCodeVerifier.value = matchedFlow.codeVerifier
                pendingOAuthCode.value = result.code
            }
            is StravaAuth.Callback.Failed -> {
                // Only accept an error callback when it carries a valid state
                // matching the active in-flight flow (RF-34). Unsolicited or
                // state-less error deep links must never cancel an active flow
                // or inject arbitrary text into the login UI.
                if (StravaAuth.consumeMatchingFlow(result.state) == null) {
                    AppLog.w("Auth", "OAuth error callback ignored: missing or mismatched state")
                    return
                }
                pendingOAuthCode.value = null
                pendingOAuthCodeVerifier.value = null
                pendingOAuthError.value = StravaAuth.sanitizeOAuthErrorCode(result.error)
            }
            StravaAuth.Callback.NotForUs -> Unit
        }
    }

    fun consumeOAuthCode(): String? {
        val code = pendingOAuthCode.value
        pendingOAuthCode.value = null
        return code
    }

    fun consumeOAuthCodeVerifier(): String? {
        val verifier = pendingOAuthCodeVerifier.value
        pendingOAuthCodeVerifier.value = null
        return verifier
    }

    fun clearOAuthError() {
        pendingOAuthError.value = null
    }

    init {
        if (restoreOnInit) scope.launch { restoreSession() }
    }

    internal suspend fun restoreSession() = refreshMutex.withLock {
        if (retired) return@withLock
        val p = context.authDataStore.data.first()
        val rawAccess = p[Keys.ACCESS]
        val rawRefresh = p[Keys.REFRESH]
        val access = rawAccess?.let { cipher.decrypt(it) }
        val refresh = rawRefresh?.let { cipher.decrypt(it) }
        if ((!rawAccess.isNullOrEmpty() && access == null) || (!rawRefresh.isNullOrEmpty() && refresh == null)) {
            // Keystore invalidation or corrupted ciphertext: clear cleanly
            context.authDataStore.edit { it.clear() }
            cachedAccess = null
            cachedRefresh = null
            _state.value = AuthState(initialized = true)
            return@withLock
        }
        if ((!rawAccess.isNullOrEmpty() && !cipher.isEncrypted(rawAccess) && access != null) ||
            (!rawRefresh.isNullOrEmpty() && !cipher.isEncrypted(rawRefresh) && refresh != null)
        ) {
            // One-time transparent migration from plaintext to encrypted storage
            context.authDataStore.edit { prefs ->
                access?.let { prefs[Keys.ACCESS] = cipher.encrypt(it) }
                refresh?.let { prefs[Keys.REFRESH] = cipher.encrypt(it) }
            }
        }
        cachedAccess = access
        cachedRefresh = refresh
        _state.value = if (!access.isNullOrEmpty()) {
            AuthState(
                initialized = true,
                loggedIn = true,
                userId = p[Keys.USER_ID],
                email = p[Keys.EMAIL],
                name = p[Keys.NAME],
                origin = p[Keys.ORIGIN],
            )
        } else {
            AuthState(initialized = true)
        }
    }

    override fun accessToken(): String? = if (retired) null else cachedAccess
    fun refreshToken(): String? = cachedRefresh

    suspend fun saveSession(auth: AuthResponse, origin: String? = null) = refreshMutex.withLock {
        check(!retired) { "Session has changed" }
        val user = auth.user
        if (origin != null) {
            require(!user?.id.isNullOrBlank() && auth.accessToken.isNotBlank()) { "Sign-in response is missing an account identity" }
        }
        val encAccess = cipher.encrypt(auth.accessToken)
        val encRefresh = cipher.encrypt(auth.refreshToken)
        context.authDataStore.edit { p ->
            p.clear()
            p[Keys.ACCESS] = encAccess
            p[Keys.REFRESH] = encRefresh
            origin?.let { p[Keys.ORIGIN] = it }
            user?.id?.let { p[Keys.USER_ID] = it }
            user?.email?.let { p[Keys.EMAIL] = it }
            user?.name?.let { p[Keys.NAME] = it }
        }
        cachedAccess = auth.accessToken
        cachedRefresh = auth.refreshToken
        _state.value = AuthState(
            initialized = true,
            loggedIn = true,
            userId = user?.id,
            email = user?.email,
            name = user?.name,
            origin = origin,
        )
        AppLog.i("Auth", "signed in")
    }

    /** Old holders of this instance can no longer read credentials or change the persisted session. */
    internal suspend fun retire() = refreshMutex.withLock {
        retired = true
        cachedAccess = null
        cachedRefresh = null
        _state.value = AuthState(initialized = true)
        pendingOAuthCode.value = null
        pendingOAuthCodeVerifier.value = null
        pendingOAuthError.value = null
    }

    /**
     * Backfills the account email if the session doesn't have one — e.g. a
     * Strava account whose email only reached the server after a later
     * sign-in with the profile:read_all scope.
     */
    suspend fun updateEmailIfMissing(email: String?) = refreshMutex.withLock {
        if (retired || email.isNullOrBlank() || !_state.value.loggedIn || !_state.value.email.isNullOrBlank()) return@withLock
        context.authDataStore.edit { p -> p[Keys.EMAIL] = email }
        _state.value = _state.value.copy(email = email)
        AppLog.i("Auth", "account email backfilled from server profile")
    }

    private suspend fun updateTokens(access: String, refresh: String) {
        cachedAccess = access
        cachedRefresh = refresh
        val encAccess = cipher.encrypt(access)
        val encRefresh = cipher.encrypt(refresh)
        context.authDataStore.edit { p ->
            p[Keys.ACCESS] = encAccess
            p[Keys.REFRESH] = encRefresh
        }
    }

    override suspend fun clear() = refreshMutex.withLock {
        if (retired) return@withLock
        context.authDataStore.edit { it.clear() }
        cachedAccess = null
        cachedRefresh = null
        _state.value = AuthState(initialized = true)
        AppLog.i("Auth", "signed out — session cleared")
    }

    /**
     * Single-flight refresh: the first caller refreshes, the rest reuse the
     * result. Returns the new access token or null when the session is gone.
     */
    override suspend fun refreshWith(apiProvider: suspend () -> RunFlowApi): String? = refreshMutex.withLock {
        if (retired) return@withLock null
        val refresh = refreshToken() ?: return@withLock null
        return@withLock try {
            val resp = apiProvider().refresh(RefreshRequest(refreshToken = refresh))
            if (resp.user != null && resp.user.id != _state.value.userId) return@withLock null
            updateTokens(resp.accessToken, resp.refreshToken)
            AppLog.i("Auth", "token refreshed")
            resp.accessToken
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            AppLog.w("Auth", "token refresh failed — session likely expired", e)
            null
        }
    }
}
