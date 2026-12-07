package com.runflow2.app.data.workspace

import com.runflow2.app.data.net.Api
import com.runflow2.app.data.net.AuthState
import java.security.MessageDigest

internal sealed interface WorkspaceKey {
    val storageKey: String
    val databaseName: String get() = "runflow-workspace-$storageKey.db"

    companion object {
        /** Legacy sessions did not persist their credential origin. They need a fresh sign-in. */
        fun fromSession(origin: String, session: AuthState): WorkspaceKey {
            val userId = session.userId
            return if (origin.isNotBlank() && session.initialized && session.loggedIn &&
                session.origin == origin && !userId.isNullOrBlank()
            ) Account(origin, userId) else Guest
        }
    }

    data object Guest : WorkspaceKey {
        override val storageKey = "guest"
    }

    class Account(serverUrl: String, val userId: String) : WorkspaceKey {
        val origin = Api.normalizeServerUrl(serverUrl)

        init {
            require(origin.isNotEmpty())
            require(userId.isNotBlank())
        }

        override val storageKey: String = MessageDigest.getInstance("SHA-256")
            .digest("$origin\u0000$userId".toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
    }
}
