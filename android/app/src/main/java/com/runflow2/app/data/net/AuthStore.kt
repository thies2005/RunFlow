package com.runflow2.app.data.net

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.UserNotAuthenticatedException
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
import java.security.InvalidKeyException
import java.security.KeyStore
import java.security.KeyStoreException
import java.security.ProviderException
import java.security.Security
import java.security.UnrecoverableKeyException
import java.util.Base64
import javax.crypto.AEADBadTagException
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
    val sessionExpired: Boolean = false,
)

/**
 * Bearer-token session storage. Tokens live in a private DataStore; a
 * single-flight mutex guards refresh so concurrent 401s trigger one refresh.
 */
interface SessionTokenStore {
    fun accessToken(): String?
    suspend fun clear()
    suspend fun refreshWith(apiProvider: suspend () -> RunFlowApi): String?
    suspend fun refreshWith(
        failedAccessToken: String?,
        apiProvider: suspend () -> RunFlowApi,
    ): String? = refreshWith(apiProvider)
}

/**
 * Encrypts and decrypts stored auth tokens at rest (RF-24).
 * Ciphertext format: `v1:<iv_b64>:<ct_b64>`.
 */
interface TokenCipher {
    sealed interface DecryptResult {
        data class Success(val plaintext: String) : DecryptResult
        /** Confirmed permanent key invalidation or corrupted/tampered ciphertext. */
        data class PermanentlyInvalid(val cause: Throwable? = null) : DecryptResult
        /** Transient Keystore/device-lock error — preserve persisted ciphertext. */
        data class TransientError(val cause: Throwable? = null) : DecryptResult
    }

    fun encrypt(plaintext: String): String
    fun decrypt(stored: String): String?
    fun decryptResult(stored: String): DecryptResult {
        val value = decrypt(stored)
        return if (value != null) DecryptResult.Success(value) else DecryptResult.PermanentlyInvalid()
    }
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

        private fun isPermanentInvalidation(e: Throwable): Boolean {
            var cur: Throwable? = e
            while (cur != null) {
                if (cur is KeyPermanentlyInvalidatedException) return true
                if (cur is InvalidKeyException && cur !is UserNotAuthenticatedException &&
                    cur.message?.contains("permanently invalidated", ignoreCase = true) == true
                ) {
                    return true
                }
                cur = cur.cause
            }
            return false
        }

        val DEFAULT: TokenCipher = object : TokenCipher {
            private fun resolveSecretKey(): SecretKey {
                // Only use the ephemeral JVM fallback key in non-Android unit tests where
                // the AndroidKeyStore provider is not registered; never mask real Keystore
                // errors on device with a random key that would cause AEADBadTagException.
                if (Security.getProvider(KEYSTORE_PROVIDER) == null) {
                    return jvmFallbackKey
                }
                val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
                val existing = (ks.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.secretKey
                if (existing != null) return existing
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
                return kg.generateKey()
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

            override fun decryptResult(stored: String): DecryptResult {
                if (stored.isEmpty()) return DecryptResult.PermanentlyInvalid()
                if (!isEncrypted(stored)) return DecryptResult.Success(stored) // Transparent plaintext migration read
                val body = stored.removePrefix(PREFIX)
                val sep = body.indexOf(':')
                if (sep <= 0) return DecryptResult.PermanentlyInvalid()
                val iv: ByteArray
                val ct: ByteArray
                try {
                    iv = Base64.getUrlDecoder().decode(body.substring(0, sep))
                    ct = Base64.getUrlDecoder().decode(body.substring(sep + 1))
                } catch (e: IllegalArgumentException) {
                    return DecryptResult.PermanentlyInvalid(e)
                }

                // Phase 1: load the Keystore key. Any transient Keystore/lock error must NOT
                // trigger credential wiping.
                val key = try {
                    resolveSecretKey()
                } catch (e: KeyPermanentlyInvalidatedException) {
                    return DecryptResult.PermanentlyInvalid(e)
                } catch (e: UserNotAuthenticatedException) {
                    return DecryptResult.TransientError(e)
                } catch (e: KeyStoreException) {
                    return DecryptResult.TransientError(e)
                } catch (e: UnrecoverableKeyException) {
                    return DecryptResult.TransientError(e)
                } catch (e: ProviderException) {
                    return DecryptResult.TransientError(e)
                } catch (e: Exception) {
                    return if (isPermanentInvalidation(e)) DecryptResult.PermanentlyInvalid(e)
                    else DecryptResult.TransientError(e)
                }

                // Phase 2: decrypt with the cleanly loaded key. AEADBadTagException here
                // indicates corrupted/tampered ciphertext rather than a transient Keystore outage.
                return try {
                    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                    cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
                    DecryptResult.Success(String(cipher.doFinal(ct), Charsets.UTF_8))
                } catch (e: KeyPermanentlyInvalidatedException) {
                    DecryptResult.PermanentlyInvalid(e)
                } catch (e: UserNotAuthenticatedException) {
                    DecryptResult.TransientError(e)
                } catch (e: InvalidKeyException) {
                    if (isPermanentInvalidation(e)) DecryptResult.PermanentlyInvalid(e)
                    else DecryptResult.TransientError(e)
                } catch (e: AEADBadTagException) {
                    DecryptResult.PermanentlyInvalid(e)
                } catch (e: KeyStoreException) {
                    DecryptResult.TransientError(e)
                } catch (e: UnrecoverableKeyException) {
                    DecryptResult.TransientError(e)
                } catch (e: ProviderException) {
                    DecryptResult.TransientError(e)
                } catch (e: Exception) {
                    if (isPermanentInvalidation(e)) DecryptResult.PermanentlyInvalid(e)
                    else DecryptResult.TransientError(e)
                }
            }

            override fun decrypt(stored: String): String? =
                (decryptResult(stored) as? DecryptResult.Success)?.plaintext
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

    /** Separate hand-off channel for linking Strava to an already-signed-in account. */
    val pendingStravaLinkCode = MutableStateFlow<String?>(null)
    val pendingStravaLinkCodeVerifier = MutableStateFlow<String?>(null)
    val pendingStravaLinkError = MutableStateFlow<String?>(null)

    fun offerOAuthResult(result: com.runflow2.app.data.net.StravaAuth.Callback) {
        when (result) {
            is StravaAuth.Callback.Authorized -> {
                // The runflow2:// deep link is deliverable by any app on the
                // device: only accept a code that completes an authorization
                // flow this app started (nonce-bound state, in flight, not
                // expired, single use). Restores persisted state across process death.
                val matchedFlow = StravaAuth.consumeMatchingFlow(result.state, context = context)
                if (matchedFlow == null) {
                    AppLog.w("Auth", "OAuth callback rejected: state does not match an in-app authorization flow (possible forged deep link)")
                    return
                }
                when (matchedFlow.mode) {
                    StravaAuth.FlowMode.LOGIN -> {
                        if (_state.value.loggedIn) {
                            AppLog.w("Auth", "OAuth login callback ignored: user is already signed in")
                            return
                        }
                        pendingOAuthError.value = null
                        pendingOAuthCodeVerifier.value = matchedFlow.codeVerifier
                        pendingOAuthCode.value = result.code
                    }
                    StravaAuth.FlowMode.LINK -> {
                        if (!_state.value.loggedIn) {
                            AppLog.w("Auth", "OAuth link callback ignored: no active signed-in session")
                            return
                        }
                        pendingStravaLinkError.value = null
                        pendingStravaLinkCodeVerifier.value = matchedFlow.codeVerifier
                        pendingStravaLinkCode.value = result.code
                    }
                }
            }
            is StravaAuth.Callback.Failed -> {
                // Only accept an error callback when it carries a valid state
                // matching the active in-flight flow (RF-34). Unsolicited or
                // state-less error deep links must never cancel an active flow
                // or inject arbitrary text into the UI.
                val matchedFlow = StravaAuth.consumeMatchingFlow(result.state, context = context)
                if (matchedFlow == null) {
                    AppLog.w("Auth", "OAuth error callback ignored: missing or mismatched state")
                    return
                }
                val sanitized = StravaAuth.sanitizeOAuthErrorCode(result.error)
                when (matchedFlow.mode) {
                    StravaAuth.FlowMode.LOGIN -> {
                        pendingOAuthCode.value = null
                        pendingOAuthCodeVerifier.value = null
                        pendingOAuthError.value = sanitized
                    }
                    StravaAuth.FlowMode.LINK -> {
                        pendingStravaLinkCode.value = null
                        pendingStravaLinkCodeVerifier.value = null
                        pendingStravaLinkError.value = sanitized
                    }
                }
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

    fun consumeStravaLinkCode(): String? {
        val code = pendingStravaLinkCode.value
        pendingStravaLinkCode.value = null
        return code
    }

    fun consumeStravaLinkCodeVerifier(): String? {
        val verifier = pendingStravaLinkCodeVerifier.value
        pendingStravaLinkCodeVerifier.value = null
        return verifier
    }

    fun clearStravaLinkError() {
        pendingStravaLinkError.value = null
    }

    init {
        if (restoreOnInit) scope.launch { restoreSession() }
    }

    internal suspend fun restoreSession() = refreshMutex.withLock {
        if (retired) return@withLock
        val p = context.authDataStore.data.first()
        val rawAccess = p[Keys.ACCESS]
        val rawRefresh = p[Keys.REFRESH]
        val accessRes = rawAccess?.takeIf { it.isNotEmpty() }?.let { cipher.decryptResult(it) }
        val refreshRes = rawRefresh?.takeIf { it.isNotEmpty() }?.let { cipher.decryptResult(it) }
        if (accessRes is TokenCipher.DecryptResult.TransientError || refreshRes is TokenCipher.DecryptResult.TransientError) {
            // Transient Keystore/device-lock error: keep persisted ciphertext intact for next retry
            AppLog.w("Auth", "Transient Keystore error while restoring session; preserving stored credentials")
            cachedAccess = null
            cachedRefresh = null
            _state.value = AuthState(initialized = true)
            return@withLock
        }
        if (accessRes is TokenCipher.DecryptResult.PermanentlyInvalid || refreshRes is TokenCipher.DecryptResult.PermanentlyInvalid) {
            // Confirmed Keystore invalidation or corrupted ciphertext: clear cleanly
            AppLog.w("Auth", "Stored auth tokens permanently invalidated; clearing session")
            context.authDataStore.edit { it.clear() }
            cachedAccess = null
            cachedRefresh = null
            _state.value = AuthState(initialized = true)
            return@withLock
        }
        val access = (accessRes as? TokenCipher.DecryptResult.Success)?.plaintext
        val refresh = (refreshRes as? TokenCipher.DecryptResult.Success)?.plaintext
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
        pendingStravaLinkCode.value = null
        pendingStravaLinkCodeVerifier.value = null
        pendingStravaLinkError.value = null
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
    override suspend fun refreshWith(apiProvider: suspend () -> RunFlowApi): String? =
        refreshWith(failedAccessToken = null, apiProvider = apiProvider)

    override suspend fun refreshWith(
        failedAccessToken: String?,
        apiProvider: suspend () -> RunFlowApi,
    ): String? = refreshMutex.withLock {
        if (retired) return@withLock null
        // Another concurrent 401 already rotated the token while we waited on refreshMutex.
        val currentAccess = cachedAccess
        if (!failedAccessToken.isNullOrBlank() && !currentAccess.isNullOrBlank() && currentAccess != failedAccessToken) {
            return@withLock currentAccess
        }
        val refresh = refreshToken() ?: return@withLock null
        return@withLock try {
            val resp = apiProvider().refresh(RefreshRequest(refreshToken = refresh))
            if (resp.user != null && resp.user.id != _state.value.userId) return@withLock null
            updateTokens(resp.accessToken, resp.refreshToken)
            AppLog.i("Auth", "token refreshed")
            resp.accessToken
        } catch (e: CancellationException) {
            throw e
        } catch (e: retrofit2.HttpException) {
            if (e.code() == 401 || e.code() == 403) {
                _state.value = _state.value.copy(sessionExpired = true)
                AppLog.w("Auth", "token refresh rejected (${e.code()}) — re-authentication required")
            } else {
                AppLog.w("Auth", "token refresh HTTP error (${e.code()})", e)
            }
            null
        } catch (e: Exception) {
            AppLog.w("Auth", "token refresh failed transiently", e)
            null
        }
    }
}
