package com.runflow2.app.data.net

import android.content.Context
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.concurrent.TimeUnit

/**
 * Strava OAuth flow:
 *
 *  1. POST <server>/api/mobile/v1/auth/strava/start with `{ codeChallenge, platform: "android" }`
 *     to register the PKCE challenge server-side and receive a server-issued single-use `state`.
 *  2. Open https://www.strava.com/oauth/authorize?...redirect_uri=<server>/api/auth/strava/callback&state=<state>
 *  3. User consents; Strava 302s to the server callback which looks up and consumes the
 *     server-stored `codeChallenge` for `state` and wraps the code in a `pkce1.` envelope.
 *  4. The app receives the App Link / deep link and accepts the code only when `state`
 *     matches the in-flight flow ([validateAndConsumeCallbackState]), then exchanges the
 *     wrapped code + `codeVerifier` via POST /api/mobile/v1/auth/login (or /auth/strava/link).
 */
object StravaAuth {
    /** Public Strava API client id (same as the Flutter app, see AGENTS.md). */
    const val CLIENT_ID = "193995"

    /** Deep-link scheme claimed by the runflow2 app family. */
    const val CALLBACK_SCHEME = "runflow2"
    const val CALLBACK_HOST = "auth"
    const val CALLBACK_PATH = "/callback"

    /** profile:read_all makes Strava return athlete.email, so the account
     *  gets a real email on the server instead of a null placeholder. */
    const val SCOPE = "read,activity:read_all,activity:write,profile:read_all"

    /**
     * State prefix the server's mobile branch routes on (`android_<epochMillis>_<nonce>`
     * or `flutter_<epochMillis>_<nonce>`).
     */
    const val STATE_PREFIX = "android_"

    /**
     * How long a pending authorization flow may complete in — mirrors the
     * server's state-timestamp recency window.
     */
    const val FLOW_TTL_MS = 10 * 60 * 1000L

    private const val NONCE_BYTES = 24
    private const val PKCE_VERIFIER_BYTES = 32
    private const val PENDING_PREFS_NAME = "runflow_oauth_pending"
    private const val PENDING_FLOW_KEY = "pending_flow_v1"
    private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()

    enum class FlowMode {
        LOGIN,
        LINK,
    }

    private val httpClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(10, TimeUnit.SECONDS)
            .writeTimeout(10, TimeUnit.SECONDS)
            .addInterceptor(CleartextGuardInterceptor)
            .addNetworkInterceptor(CleartextGuardInterceptor)
            .build()
    }

    private fun safeNormalizedBaseUrl(baseUrl: String): String =
        runCatching { Api.normalizeServerUrl(baseUrl) }
            .getOrElse { baseUrl.trimEnd('/') }

    /** Server callback endpoint the browser is redirected to after consent. */
    fun callbackUriFor(baseUrl: String): String = "${safeNormalizedBaseUrl(baseUrl)}/api/auth/strava/callback"

    /** Server endpoint that binds the PKCE codeChallenge and issues a single-use state. */
    fun startEndpointFor(baseUrl: String): String = "${safeNormalizedBaseUrl(baseUrl)}/api/mobile/v1/auth/strava/start"

    /**
     * An authorization flow this app started. Kept in memory and mirrored
     * (encrypted, short-lived, single-use) in private SharedPreferences when a
     * Context is supplied so Android process death while Chrome/Custom Tabs is
     * in the foreground does not break returning to the app.
     */
    data class PendingFlow(
        val nonce: String,
        val createdAtMillis: Long,
        val expiresAtMillis: Long,
        val codeVerifier: String = newCodeVerifier(),
        val codeChallenge: String = computeCodeChallenge(codeVerifier),
        val serverState: String? = null,
        val mode: FlowMode = FlowMode.LOGIN,
    )

    /**
     * The one flow currently in flight, if any. Volatile: begun from the UI
     * thread, consumed from the main activity's deep-link handler.
     */
    @Volatile
    private var pendingFlow: PendingFlow? = null

    /** Cryptographically random per-flow nonce (SecureRandom, 192 bits, hex). */
    fun newNonce(): String {
        val bytes = ByteArray(NONCE_BYTES)
        SecureRandom().nextBytes(bytes)
        return bytes.joinToString("") { "%02x".format(it) }
    }

    /** RFC 7636 PKCE code_verifier (43 chars base64url without padding). */
    fun newCodeVerifier(): String {
        val bytes = ByteArray(PKCE_VERIFIER_BYTES)
        SecureRandom().nextBytes(bytes)
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }

    /** RFC 7636 S256 code_challenge = BASE64URL(SHA256(ASCII(code_verifier))). */
    fun computeCodeChallenge(verifier: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII))
        return Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
    }

    private fun persistPendingFlow(context: Context?, flow: PendingFlow?) {
        if (context == null) return
        runCatching {
            val prefs = context.applicationContext.getSharedPreferences(PENDING_PREFS_NAME, Context.MODE_PRIVATE)
            if (flow == null) {
                prefs.edit().remove(PENDING_FLOW_KEY).apply()
            } else {
                val json = buildJsonObject {
                    put("nonce", flow.nonce)
                    put("createdAtMillis", flow.createdAtMillis)
                    put("expiresAtMillis", flow.expiresAtMillis)
                    put("codeVerifier", flow.codeVerifier)
                    put("codeChallenge", flow.codeChallenge)
                    flow.serverState?.let { put("serverState", it) }
                    put("mode", flow.mode.name)
                }.toString()
                val encrypted = TokenCipher.DEFAULT.encrypt(json)
                prefs.edit().putString(PENDING_FLOW_KEY, encrypted).apply()
            }
        }
    }

    private fun loadPersistedPendingFlow(context: Context?): PendingFlow? {
        if (context == null) return null
        return runCatching {
            val prefs = context.applicationContext.getSharedPreferences(PENDING_PREFS_NAME, Context.MODE_PRIVATE)
            val stored = prefs.getString(PENDING_FLOW_KEY, null)?.takeIf { it.isNotBlank() } ?: return@runCatching null
            val decrypted = TokenCipher.DEFAULT.decrypt(stored) ?: return@runCatching null
            val obj = Json.parseToJsonElement(decrypted).jsonObject
            val nonce = obj["nonce"]?.jsonPrimitive?.contentOrNull ?: return@runCatching null
            val createdAt = obj["createdAtMillis"]?.jsonPrimitive?.longOrNull ?: return@runCatching null
            val expiresAt = obj["expiresAtMillis"]?.jsonPrimitive?.longOrNull ?: return@runCatching null
            val verifier = obj["codeVerifier"]?.jsonPrimitive?.contentOrNull ?: return@runCatching null
            val challenge = obj["codeChallenge"]?.jsonPrimitive?.contentOrNull ?: computeCodeChallenge(verifier)
            val serverState = obj["serverState"]?.jsonPrimitive?.contentOrNull
            val mode = obj["mode"]?.jsonPrimitive?.contentOrNull?.let {
                runCatching { FlowMode.valueOf(it) }.getOrNull()
            } ?: FlowMode.LOGIN
            PendingFlow(
                nonce = nonce,
                createdAtMillis = createdAt,
                expiresAtMillis = expiresAt,
                codeVerifier = verifier,
                codeChallenge = challenge,
                serverState = serverState,
                mode = mode,
            )
        }.getOrNull()
    }

    /** Starts an authorization flow: mints the PKCE verifier/challenge and binds [serverState]. */
    fun beginFlow(
        nowMillis: Long = System.currentTimeMillis(),
        serverState: String? = null,
        codeVerifier: String = newCodeVerifier(),
        mode: FlowMode = FlowMode.LOGIN,
        context: Context? = null,
    ): PendingFlow {
        val flow = PendingFlow(
            nonce = newNonce(),
            createdAtMillis = nowMillis,
            expiresAtMillis = nowMillis + FLOW_TTL_MS,
            codeVerifier = codeVerifier,
            codeChallenge = computeCodeChallenge(codeVerifier),
            serverState = serverState,
            mode = mode,
        )
        pendingFlow = flow
        persistPendingFlow(context, flow)
        return flow
    }

    /** Drops any in-flight flow (also used by tests to reset the singleton). */
    fun clearPendingFlow(context: Context? = null) {
        pendingFlow = null
        persistPendingFlow(context, null)
    }

    /**
     * The state a flow's callback must carry back verbatim. Uses the server-issued
     * state when present (production flow) and never embeds `codeChallenge` in `state`.
     */
    fun stateFor(flow: PendingFlow): String =
        flow.serverState ?: "${STATE_PREFIX}${flow.createdAtMillis}_${flow.nonce}"

    /**
     * Calls `POST <baseUrl>/api/mobile/v1/auth/strava/start` with `{ codeChallenge, platform: "android" }`
     * to obtain a server-issued single-use `state`. Returns `null` on failure.
     */
    internal fun requestServerState(
        baseUrl: String,
        codeChallenge: String,
        client: OkHttpClient = httpClient,
    ): String? {
        val payload = buildJsonObject {
            put("codeChallenge", codeChallenge)
            put("platform", "android")
        }.toString()
        val request = Request.Builder()
            .url(startEndpointFor(baseUrl))
            .post(payload.toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return runCatching {
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) return@use null
                val bodyText = response.body?.string() ?: return@use null
                val obj = Json.parseToJsonElement(bodyText).jsonObject
                val state = obj["state"]?.jsonPrimitive?.contentOrNull?.trim()
                state?.takeIf { it.startsWith("android_") || it.startsWith("flutter_") }
            }
        }.getOrNull()
    }

    /**
     * Builds the Strava consent page URL for [flow] using the server-issued `state`.
     */
    fun authorizeUrl(baseUrl: String, flow: PendingFlow): String {
        val state = stateFor(flow)
        return "https://www.strava.com/oauth/authorize" +
            "?client_id=${url(CLIENT_ID)}" +
            "&redirect_uri=${url(callbackUriFor(baseUrl))}" +
            "&response_type=code" +
            "&approval_prompt=force" +
            "&scope=${url(SCOPE)}" +
            "&state=${url(state)}"
    }

    /**
     * Decides whether an arriving callback's [state] completes the flow this
     * app started. Accepts only an exact match with the in-flight state while
     * the flow is live; consumes the flow on success (single use) and on
     * expiry.
     */
    fun validateAndConsumeCallbackState(
        state: String?,
        nowMillis: Long = System.currentTimeMillis(),
        context: Context? = null,
    ): Boolean = consumeMatchingFlow(state, nowMillis, context) != null

    /**
     * Validates [state] against the active in-flight flow (restoring from
     * encrypted storage if the process was killed while in the browser) and
     * consumes + returns the [PendingFlow] on match.
     */
    fun consumeMatchingFlow(
        state: String?,
        nowMillis: Long = System.currentTimeMillis(),
        context: Context? = null,
    ): PendingFlow? {
        val flow = pendingFlow ?: loadPersistedPendingFlow(context) ?: return null
        if (nowMillis >= flow.expiresAtMillis) {
            clearPendingFlow(context)
            return null
        }
        if (state != stateFor(flow)) return null
        clearPendingFlow(context)
        return flow
    }

    /** Maps raw OAuth error codes to a fixed allowlist of safe user-facing messages (RF-34). */
    fun sanitizeOAuthErrorCode(rawError: String?): String = when (rawError?.trim()?.lowercase()) {
        "access_denied" -> "access_denied"
        "invalid_state" -> "invalid_state"
        "missing_code" -> "missing_code"
        else -> "oauth_failed"
    }

    /** Result of parsing an incoming OAuth deep link. */
    sealed interface Callback {
        data class Authorized(val code: String, val state: String?) : Callback
        data class Failed(val error: String, val state: String? = null) : Callback
        data object NotForUs : Callback
    }

    /**
     * Accepts both return paths:
     *  - the verified App Link  https://runflow.schuelken.uk/auth/app-callback?code=…
     *    (host mirrors the manifest intent-filter)
     *  - the custom-scheme link runflow2://auth/callback?code=…
     */
    fun parseCallback(raw: String): Callback {
        val uri = runCatching { URI(raw) }.getOrNull() ?: return Callback.NotForUs
        val scheme = uri.scheme?.lowercase() ?: return Callback.NotForUs
        val path = uri.path ?: ""
        val appLinkHost = runCatching { URI(Api.DEFAULT_BASE_URL).host?.lowercase() }.getOrNull()
        val isAppLink = scheme == "https" &&
            uri.host?.lowercase() == appLinkHost &&
            (path == "/auth/app-callback" || path == "/auth/app-callback/")
        val isCustom = scheme == CALLBACK_SCHEME &&
            uri.host?.equals(CALLBACK_HOST, ignoreCase = true) == true &&
            (path == CALLBACK_PATH || path == "$CALLBACK_PATH/")
        if (!isAppLink && !isCustom) return Callback.NotForUs
        val query = parseQuery(uri.rawQuery)
        val state = query["state"]
        query["error"]?.let { return Callback.Failed(it, state) }
        val code = query["code"]
        return when {
            code.isNullOrEmpty() -> Callback.Failed("missing_code", state)
            !code.startsWith("pkce1.") -> Callback.Failed("invalid_code", state)
            else -> Callback.Authorized(code, state)
        }
    }

    private fun parseQuery(rawQuery: String?): Map<String, String> {
        if (rawQuery.isNullOrEmpty()) return emptyMap()
        val out = mutableMapOf<String, String>()
        for (pair in rawQuery.split('&')) {
            if (pair.isEmpty()) continue
            val idx = pair.indexOf('=')
            if (idx < 0) {
                out[decode(pair)] = ""
            } else {
                out[decode(pair.substring(0, idx))] = decode(pair.substring(idx + 1))
            }
        }
        return out
    }

    private fun url(v: String) = URLEncoder.encode(v, Charsets.UTF_8.name())
    private fun decode(v: String) = URLDecoder.decode(v, Charsets.UTF_8.name())

    /**
     * Registers the PKCE challenge with the server (`POST /api/mobile/v1/auth/strava/start`)
     * to obtain a server-issued `state`, then opens the Strava consent page in a Custom Tab
     * (falling back to the default browser). Fails closed if the server cannot issue a state.
     */
    suspend fun openForAuthorization(
        context: Context,
        baseUrl: String,
        mode: FlowMode = FlowMode.LOGIN,
    ): Boolean {
        val normalizedBaseUrl = runCatching { Api.normalizeServerUrl(baseUrl) }.getOrNull() ?: return false
        val verifier = newCodeVerifier()
        val challenge = computeCodeChallenge(verifier)
        val serverState = withContext(Dispatchers.IO) {
            runCatching { requestServerState(normalizedBaseUrl, challenge) }.getOrNull()
        } ?: return false

        val flow = beginFlow(serverState = serverState, codeVerifier = verifier, mode = mode, context = context)
        val uri = android.net.Uri.parse(authorizeUrl(normalizedBaseUrl, flow))
        return withContext(Dispatchers.Main.immediate) {
            val customTabs = androidx.browser.customtabs.CustomTabsIntent.Builder()
                .setShowTitle(true)
                .build()
            val viaCustomTab = runCatching {
                customTabs.launchUrl(context, uri)
                true
            }.getOrDefault(false)
            if (viaCustomTab) return@withContext true
            // No Custom Tabs provider (or launch failed) — plain browser.
            val opened = runCatching {
                context.startActivity(
                    android.content.Intent(
                        android.content.Intent.ACTION_VIEW,
                        uri,
                    ).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
                )
                true
            }.getOrDefault(false)
            if (!opened) clearPendingFlow(context)
            opened
        }
    }
}
