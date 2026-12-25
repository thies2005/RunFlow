package com.runflow2.app.data.sync

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.runflow2.app.RunFlowApp
import com.runflow2.app.core.util.AppLog
import com.runflow2.app.widget.RunFlowWidgets
import java.util.concurrent.TimeUnit

/** Periodic background reconciliation: outbox push + server pull every 30 min. */
class SyncWorker(appContext: Context, params: WorkerParameters) :
    CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val container = (applicationContext as RunFlowApp).activeWorkspace.value ?: return Result.retry()
        val activation = inputData.getString(ACTIVATION)
        if (activation != null && activation != container.activationId) return Result.success()
        val result = container.runWorkspaceTask { container.syncManager.syncNow("worker") }
        val intervalsRetry = container.runWorkspaceTask { container.intervalsBridge.runBackgroundSyncIfDirect() }
        runCatching { RunFlowWidgets.refreshAllSuspend(applicationContext) }
        val outcome = when {
            result.failed > 0 || result.retryable || intervalsRetry -> Result.retry()
            result.skipped -> Result.success() // not logged in / disabled — nothing to do
            else -> Result.success()
        }
        AppLog.d("Sync", "worker finished: $result → $outcome")
        return outcome
    }

    companion object {
        private const val ACTIVATION = "workspace_activation"
        private const val UNIQUE_NAME = "runflow_periodic_sync"

        fun schedule(context: Context) {
            LocalHealthImportWorker.schedule(context)
            val request = PeriodicWorkRequestBuilder<SyncWorker>(30, TimeUnit.MINUTES)
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build()
                )
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                UNIQUE_NAME,
                ExistingPeriodicWorkPolicy.KEEP,
                request,
            )
        }

        /** Immediate one-shot sync (e.g. right after saving a run). */
        fun syncNow(context: Context, activationId: String) {
            val request = androidx.work.OneTimeWorkRequestBuilder<SyncWorker>()
                .setInputData(androidx.work.workDataOf(ACTIVATION to activationId))
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build()
                )
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(
                "${UNIQUE_NAME}_now",
                androidx.work.ExistingWorkPolicy.REPLACE,
                request,
            )
        }
    }
}
