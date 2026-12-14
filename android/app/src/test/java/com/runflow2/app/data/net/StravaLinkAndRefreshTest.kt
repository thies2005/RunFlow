package com.runflow2.app.data.net

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = android.app.Application::class, sdk = [30])
class StravaLinkAndRefreshTest {
    private lateinit var auth: AuthStore

    @Before fun setup() = runBlocking<Unit> {
        StravaAuth.clearPendingFlow()
        val context = ApplicationProvider.getApplicationContext<Context>()
        auth = AuthStore(context)
        auth.state.first { it.initialized }
        auth.clear()
    }

    @After fun tearDown() {
        StravaAuth.clearPendingFlow()
    }

    private fun begin(mode: StravaAuth.FlowMode): StravaAuth.PendingFlow =
        StravaAuth.beginFlow(serverState = "server", mode = mode)

    @Test fun `beginFlow records LINK mode and consume returns it once`() {
        val flow = begin(StravaAuth.FlowMode.LINK)
        val state = StravaAuth.stateFor(flow)
        val matched = StravaAuth.consumeMatchingFlow(state)
        assertEquals(StravaAuth.FlowMode.LINK, matched?.mode)
        assertEquals(flow.codeVerifier, matched?.codeVerifier)
        assertNull(StravaAuth.consumeMatchingFlow(state))
    }

    @Test fun `default flow mode is LOGIN`() {
        assertEquals(StravaAuth.FlowMode.LOGIN, begin(StravaAuth.FlowMode.LOGIN).mode)
        assertEquals(StravaAuth.FlowMode.LOGIN, StravaAuth.beginFlow().mode)
    }

    @Test fun `LINK callback is routed to the link channel when signed in`() = runBlocking<Unit> {
        auth.saveSession(AuthResponse("access", "refresh", user = UserDto("user-1")))
        val flow = begin(StravaAuth.FlowMode.LINK)
        auth.offerOAuthResult(StravaAuth.Callback.Authorized("pkce1.code", StravaAuth.stateFor(flow)))
        assertEquals("pkce1.code", auth.pendingStravaLinkCode.value)
        assertEquals(flow.codeVerifier, auth.pendingStravaLinkCodeVerifier.value)
        assertNull(auth.pendingOAuthCode.value)
    }

    @Test fun `LINK callback is dropped when not signed in`() {
        val flow = begin(StravaAuth.FlowMode.LINK)
        auth.offerOAuthResult(StravaAuth.Callback.Authorized("pkce1.code", StravaAuth.stateFor(flow)))
        assertNull(auth.pendingStravaLinkCode.value)
        assertNull(auth.pendingOAuthCode.value)
    }

    @Test fun `LOGIN callback is ignored when already signed in`() = runBlocking<Unit> {
        auth.saveSession(AuthResponse("access", "refresh", user = UserDto("user-1")))
        val flow = begin(StravaAuth.FlowMode.LOGIN)
        auth.offerOAuthResult(StravaAuth.Callback.Authorized("pkce1.code", StravaAuth.stateFor(flow)))
        assertNull(auth.pendingOAuthCode.value)
        assertNull(auth.pendingStravaLinkCode.value)
    }

    @Test fun `LINK error callback sets only the link error`() = runBlocking<Unit> {
        auth.saveSession(AuthResponse("access", "refresh", user = UserDto("user-1")))
        val flow = begin(StravaAuth.FlowMode.LINK)
        auth.offerOAuthResult(StravaAuth.Callback.Failed("access_denied", StravaAuth.stateFor(flow)))
        assertEquals("access_denied", auth.pendingStravaLinkError.value)
        assertNull(auth.pendingOAuthError.value)
    }

    @Test fun `forged callback with unknown state is rejected`() = runBlocking<Unit> {
        auth.saveSession(AuthResponse("access", "refresh", user = UserDto("user-1")))
        begin(StravaAuth.FlowMode.LINK)
        auth.offerOAuthResult(StravaAuth.Callback.Authorized("pkce1.code", "android_1_forged"))
        assertNull(auth.pendingStravaLinkCode.value)
    }

    @Test fun `concurrent 401 refresh short-circuits when token already rotated`() = runBlocking<Unit> {
        auth.saveSession(AuthResponse("new-access", "refresh", user = UserDto("user-1")))
        val result = auth.refreshWith("stale-access") {
            throw AssertionError("refresh must not be called when the token was already rotated")
        }
        assertEquals("new-access", result)
    }

    @Test fun `refresh proceeds when the failed token is still current`() = runBlocking<Unit> {
        auth.saveSession(AuthResponse("current", "refresh", user = UserDto("user-1")))
        var called = false
        val result = auth.refreshWith("current") {
            called = true
            throw java.io.IOException("offline")
        }
        assertNull(result)
        assertEquals(true, called)
    }
}
