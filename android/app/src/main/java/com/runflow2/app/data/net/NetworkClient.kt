package com.runflow2.app.data.net

import com.runflow2.app.core.util.AppLog
import com.runflow2.app.data.repo.AppSettings
import com.runflow2.app.data.repo.SettingsRepository
import com.runflow2.app.data.repo.mayUploadHealthDate
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import okhttp3.Authenticator
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.Route
import okhttp3.MediaType.Companion.toMediaType
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import java.util.concurrent.TimeUnit
import java.io.IOException
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

data class ReadinessRequestScope(
    val generation: Long,
    val origin: String,
    val userId: String,
    val upload: ReadinessUploadPolicy? = null,
)

data class ReadinessUploadPolicy(val date: String?, val consentSince: Long, val includeHistory: Boolean) {
    internal fun permits(policy: AppSettings): Boolean =
        policy.healthMetricsSyncEnabled && policy.healthMetricsConsentSince == consentSince &&
            policy.uploadExistingHealthEnabled == includeHistory &&
            if (date == null) includeHistory else policy.mayUploadHealthDate(date)
}

/**
 * Hard-rejects cleartext `http://` requests to any host outside loopback
 * (`localhost`, `127.0.0.1`, `::1`, `10.0.2.2`), RFC 1918 private LAN
 * (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), and Tailscale CGNAT
 * (`100.64.0.0/10`). Required because `network_security_config.xml` enables
 * `cleartextTrafficPermitted="true"` for self-hosted LAN/Tailscale instances.
 */
object CleartextGuardInterceptor : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val url = chain.request().url
        if (!url.isHttps && !Api.isCleartextAllowedHost(url.host)) {
            throw IOException("Cleartext HTTP is not permitted for host: ${url.host}")
        }
        return chain.proceed(chain.request())
    }
}

/**
 * OkHttp + Retrofit wiring: bearer-token header injection, single-flight 401
 * refresh with one automatic retry, and origin validation. A workspace client
 * keeps its origin and authenticated identity for its entire lifetime.
 */
class NetworkClient(
    private val authStore: SessionTokenStore?,
    initialBaseUrl: String = "",
    private val settings: SettingsRepository? = null,
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
    serverUrlFlow: Flow<String>? = settings?.settings?.map { it.serverUrl },
    private val workspaceBound: Boolean = false,
    private val workspaceUserId: String? = null,
) {
    @Volatile
    var previousBaseUrl: String? = Api.normalizeServerUrl(initialBaseUrl)
        internal set

    @Volatile
    internal var onOriginSwitched: (() -> Unit)? = null

    @Volatile
    var baseUrl: String = Api.normalizeServerUrl(initialBaseUrl)
        private set

    @Volatile private var cachedApi: RunFlowApi? = null
    private val apiLock = Any()
    private val generation = AtomicLong(0)
    private val lifecycleMutex = Mutex()
    @Volatile private var retired = false
    private data class RequestGeneration(val value: Long)

    internal fun retire() {
        retired = true
        invalidateConnection()
    }

    private fun matchesWorkspace(origin: String): Boolean {
        if (retired || baseUrl != origin) return false
        if (!workspaceBound) return true
        val session = (authStore as? AuthStore)?.state?.value ?: return false
        return session.initialized && if (workspaceUserId == null) !session.loggedIn
        else session.loggedIn && session.userId == workspaceUserId && session.origin == origin
    }

    fun connectionGeneration(): Long = generation.get()
    fun invalidateConnection() {
        generation.incrementAndGet()
        cancelRequests()
    }

    private fun cancelRequests() {
        okHttp.dispatcher.cancelAll()
        refreshDispatcher.cancelAll()
        if (streamingOkHttpInitialized) streamingOkHttp.dispatcher.cancelAll()
    }
    suspend fun <T> withConnectionFence(expected: Long, block: suspend () -> T): T = lifecycleMutex.withLock {
        val policy = settings?.settingsOnce()
        if (generation.get() != expected || !matchesWorkspace(baseUrl) ||
            (policy != null && (!policy.connectionEnabled || policy.serverUrl.isBlank() ||
                (workspaceBound && Api.normalizeServerUrl(policy.serverUrl) != baseUrl)))) {
            throw IOException("Server connection changed")
        }
        block()
    }
    suspend fun awaitConnectionWrites() = lifecycleMutex.withLock { }

    private val originReady = CompletableDeferred<Unit>()
    private val originState = MutableStateFlow<Result<String>?>(null)

    suspend fun awaitReady() = originReady.await()

    suspend fun awaitOrigin(serverUrls: Flow<String>) {
        if (workspaceBound) {
            if (!matchesWorkspace(Api.normalizeServerUrl(serverUrls.first()))) throw IOException("Workspace changed")
            return
        }
        combine(originState, serverUrls) { origin, url -> origin to Api.normalizeServerUrl(url) }
            .first { (origin, desired) -> origin != null && (origin.isFailure || origin.getOrNull() == desired) }
            .first!!.getOrThrow()
    }

    internal fun observeServerUrl(serverUrlFlow: Flow<String>, scope: CoroutineScope): Job = scope.launch {
        var first = true
        try {
            serverUrlFlow.collect { rawUrl ->
                val normalized = Api.normalizeServerUrl(rawUrl)
                if (!first && previousBaseUrl != normalized) {
                    AppLog.i("Net", "Server origin changed from $previousBaseUrl to $normalized — clearing session")
                    invalidateConnection()
                    awaitConnectionWrites()
                    authStore?.clear()
                    onOriginSwitched?.invoke()
                }
                previousBaseUrl = normalized
                synchronized(apiLock) {
                    if (baseUrl != normalized) {
                        baseUrl = normalized
                        cachedApi = null
                    }
                }
                first = false
                originState.value = Result.success(normalized)
                originReady.complete(Unit)
            }
        } catch (e: CancellationException) {
            originState.value = Result.failure(e)
            originReady.cancel(e)
            throw e
        } catch (e: Exception) {
            AppLog.e("Net", "Server settings observation failed", e)
            originState.value = Result.failure(e)
            originReady.completeExceptionally(e)
        }
    }

    internal fun requestAllowed(policy: com.runflow2.app.data.repo.AppSettings, method: String, path: String): Boolean {
        if (method == "GET" || method == "HEAD") return true
        return when {
            path.startsWith("/api/mobile/v1/activities") -> policy.uploadActivitiesEnabled ||
                (method == "DELETE" && path.matches(Regex("/api/mobile/v1/activities(/[^/]+)?")))
            path.startsWith("/api/mobile/v1/readiness") -> policy.healthMetricsSyncEnabled
            path.startsWith("/api/mobile/v1/user/profile") || path.startsWith("/api/mobile/v1/workouts") ||
                path.startsWith("/api/mobile/v1/goals") || path.startsWith("/api/plans") ||
                path.startsWith("/api/plan-advanced/") -> policy.uploadPlansEnabled
            else -> true
        }
    }

    private fun isAuthEndpoint(path: String): Boolean =
        path.endsWith("/auth/refresh") || path.endsWith("/auth/email-login") ||
            path.endsWith("/auth/register") || path.endsWith("/auth/login") ||
            path.endsWith("/auth/forgot-password") ||
            path.endsWith("/auth/reset-password")

    private fun permitsReadiness(request: Request, origin: String, policy: AppSettings?): Boolean {
        val scope = request.tag(ReadinessRequestScope::class.java) ?: return true
        return scope.origin == origin && scope.generation == generation.get() &&
            (authStore as? AuthStore)?.state?.value?.userId == scope.userId &&
            policy?.healthMetricsSyncEnabled == true && scope.upload?.permits(policy) != false
    }

    private val authHeaderInterceptor = Interceptor { chain ->
        val request = chain.request()
        val requestGeneration = generation.get()
        val policy = settings?.let { runBlocking { it.settingsOnce() } }
        if (policy != null && (!policy.connectionEnabled || policy.serverUrl.isBlank())) throw IOException("Server connection is disabled")
        val origin = request.url.newBuilder().encodedPath("/").query(null).fragment(null).build().toString().removeSuffix("/")
        if (policy != null && Api.normalizeServerUrl(policy.serverUrl) != origin) throw IOException("Server origin changed")
        if (policy != null && !requestAllowed(policy, request.method, request.url.encodedPath)) throw IOException("Upload consent is disabled")
        fun addAuthorization(): Request = synchronized(apiLock) {
            if (origin != baseUrl) throw IOException("Server origin changed; retry the request")
            if (requestGeneration != generation.get() || !matchesWorkspace(origin)) throw IOException("Workspace changed")
            val authEndpoint = isAuthEndpoint(request.url.encodedPath)
            val token = authStore?.accessToken()
            if (workspaceBound && !authEndpoint && token.isNullOrEmpty()) throw IOException("Sign in first")
            val builder = request.newBuilder().tag(RequestGeneration::class.java, RequestGeneration(requestGeneration))
            if (!authEndpoint && !token.isNullOrEmpty()) builder.header("Authorization", "Bearer $token")
            else if (workspaceBound) builder.removeHeader("Authorization")
            builder.build()
        }
        val readiness = request.tag(ReadinessRequestScope::class.java)
        val authed = if (readiness == null) addAuthorization() else runBlocking {
            // Readiness additionally fences the active upload policy at bearer capture.
            withConnectionFence(readiness.generation) {
                if (!permitsReadiness(request, origin, settings?.settingsOnce())) {
                    throw IOException("Readiness sync scope or consent changed")
                }
                addAuthorization()
            }
        }
        val response = chain.proceed(authed)
        val currentPolicy = settings?.let { runBlocking { it.settingsOnce() } }
        if (!matchesWorkspace(origin) || !permitsReadiness(request, origin, currentPolicy) || generation.get() != requestGeneration || (currentPolicy != null &&
                (!currentPolicy.connectionEnabled || currentPolicy.serverUrl.isBlank() || Api.normalizeServerUrl(currentPolicy.serverUrl) != origin ||
                    !requestAllowed(currentPolicy, request.method, request.url.encodedPath)))) {
            response.close()
            throw IOException("Server connection changed")
        }
        response
    }

    private val tokenAuthenticator = object : Authenticator {
        override fun authenticate(route: Route?, response: Response): Request? {
            if (isAuthEndpoint(response.request.url.encodedPath)) return null
            // One retry per request: give up if we already refreshed for it.
            if (responseCount(response) >= 2) {
                AppLog.w("Net", "giving up on ${response.request.url.encodedPath} after repeated 401s")
                return null
            }
            val requestUrl = response.request.url
            val requestOrigin = requestUrl.newBuilder().encodedPath("/").query(null).fragment(null).build()
            val origin = requestOrigin.toString().removeSuffix("/")
            if (!matchesWorkspace(origin)) return null
            // Bind refresh to the server which issued the 401, never a later setting.
            val originalApi = createApi(requestOrigin.toString(), refreshClient)
            AppLog.i("Net", "401 on ${requestUrl.encodedPath} — refreshing session")
            val refreshGeneration = response.request.tag(RequestGeneration::class.java)?.value ?: return null
            val newToken = runBlocking {
                try {
                    withConnectionFence(refreshGeneration) {
                        val tagged = response.request.tag(ReadinessRequestScope::class.java) != null
                        if (tagged && !permitsReadiness(response.request, origin, settings?.settingsOnce())) {
                            throw IOException("Readiness sync scope or consent changed")
                        }
                        val failedToken = response.request.header("Authorization")
                            ?.removePrefix("Bearer ")
                            ?.trim()
                            ?.takeIf { it.isNotEmpty() }
                        val updated = authStore?.refreshWith(failedToken) {
                            if (baseUrl != origin) throw IOException("Server origin changed during refresh")
                            originalApi
                        }
                        if (tagged && !permitsReadiness(response.request, origin, settings?.settingsOnce())) {
                            throw IOException("Readiness sync scope or consent changed")
                        }
                        updated
                    }
                } catch (_: IOException) { null }
            } ?: run {
                AppLog.w("Net", "token refresh failed — request left unauthenticated")
                return null
            }
            if (!matchesWorkspace(origin) || generation.get() != refreshGeneration) return null
            return response.request.newBuilder()
                .header("Authorization", "Bearer $newToken")
                .build()
        }

        private fun responseCount(response: Response): Int {
            var count = 1
            var prior = response.priorResponse
            while (prior != null) {
                count++
                prior = prior.priorResponse
            }
            return count
        }
    }

    val okHttp: OkHttpClient by lazy { OkHttpClient.Builder()
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .addInterceptor(CleartextGuardInterceptor)
        .addNetworkInterceptor(CleartextGuardInterceptor)
        .addInterceptor(authHeaderInterceptor)
        .authenticator(tokenAuthenticator)
        .build() }

    // Authenticators block the calling dispatcher slot until refresh completes.
    // Even when every per-host slot is occupied, rotation must be able to run.
    private val refreshDispatcher = okhttp3.Dispatcher()
    private val refreshClient by lazy { okHttp.newBuilder().dispatcher(refreshDispatcher).build() }

    @Volatile private var streamingOkHttpInitialized = false

    /**
     * Shares connection pool, auth interceptor, and token authenticator with [okHttp],
     * but grants a 120s read timeout for long-running Deep-mode AI Coach SSE streams.
     */
    val streamingOkHttp: OkHttpClient by lazy {
        okHttp.newBuilder()
            .readTimeout(120, TimeUnit.SECONDS)
            .callTimeout(180, TimeUnit.SECONDS)
            .build()
            .also { streamingOkHttpInitialized = true }
    }

    init {
        if (serverUrlFlow == null) {
            originState.value = Result.success(baseUrl)
            originReady.complete(Unit)
        }
        else observeServerUrl(serverUrlFlow, scope)
        settings?.let { store -> scope.launch { store.settings.collect { if (!it.connectionEnabled || it.serverUrl.isBlank()) cancelRequests() } } }
    }

    fun api(): RunFlowApi {
        if (retired) throw IOException("Workspace changed")
        if (baseUrl.isBlank()) throw IOException("No server configured")
        cachedApi?.let { return it }
        synchronized(apiLock) {
            cachedApi?.let { return it }
            return createApi(baseUrl).also { cachedApi = it }
        }
    }

    private fun createApi(origin: String, client: OkHttpClient = okHttp): RunFlowApi = Retrofit.Builder()
        .baseUrl(if (origin.endsWith("/")) origin else "$origin/")
        .client(client)
        .addConverterFactory(Api.json.asConverterFactory("application/json".toMediaType()))
        .build()
        .create(RunFlowApi::class.java)

    /** Force a rebuild after the server URL setting changes. */
    fun reset() = synchronized(apiLock) { cachedApi = null }
}
