package com.runflow2.app.data.repo

import androidx.room.withTransaction
import com.runflow2.app.core.util.Format
import com.runflow2.app.data.db.AppDatabase
import com.runflow2.app.data.db.GoalEntity
import com.runflow2.app.data.db.PlanSnapshotEntity
import com.runflow2.app.data.db.SyncQueueEntity
import com.runflow2.app.data.db.WorkoutEntity
import com.runflow2.app.data.net.Api
import com.runflow2.app.data.net.AuthStore
import com.runflow2.app.data.net.NetworkClient
import com.runflow2.app.data.hasVerifiedDate
import com.runflow2.app.data.parsePlanDate
import com.runflow2.app.data.scheduledDay
import com.runflow2.app.data.sync.SyncManager.Companion.TYPE_WORKOUT_CREATE
import com.runflow2.app.data.sync.SyncManager.Companion.TYPE_WORKOUT_DELETE
import com.runflow2.app.data.sync.SyncManager.Companion.TYPE_WORKOUT_UPDATE
import com.runflow2.app.data.workspace.WorkspaceKey
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import retrofit2.HttpException
import java.io.IOException
import java.time.LocalDate
import java.util.UUID

internal class InvalidMoveReceipt(message: String, cause: Throwable? = null) : IOException(message, cause)

sealed interface WorkoutMoveResult {
    data class Saved(val snapshotId: Long, val pending: Boolean) : WorkoutMoveResult
    data object NoChange : WorkoutMoveResult
    data class Blocked(val message: String) : WorkoutMoveResult
}

enum class WorkoutMoveChoice { KEEP_SERVER, REVIEW_AND_APPLY }

@Serializable
data class WorkoutMoveRevisions(val planRevision: Int, val workoutRevision: Int)

@Serializable
data class WorkoutMoveCanonical(val scheduledDate: String, val isCompleted: Boolean, val revision: Int)

@Serializable
data class WorkoutMoveConflict(
    val workoutId: String,
    val goalId: String,
    val expected: WorkoutMoveRevisions,
    val current: WorkoutMoveRevisions,
    val canonical: WorkoutMoveCanonical,
    val intendedDate: String,
    val snapshotId: Long,
)

sealed interface WorkoutMoveState {
    val workoutId: String
    val snapshotId: Long

    data class Pending(
        override val workoutId: String,
        override val snapshotId: Long,
        val intendedDate: String,
        val undo: Boolean,
    ) : WorkoutMoveState

    data class Review(val conflict: WorkoutMoveConflict) : WorkoutMoveState {
        override val workoutId get() = conflict.workoutId
        override val snapshotId get() = conflict.snapshotId
    }

    data class Failed(
        override val workoutId: String,
        override val snapshotId: Long,
        val intendedDate: String,
        val message: String,
    ) : WorkoutMoveState
}

/** The account DB owns the durable request. A connection fence guards each send and response. */
internal class WorkoutMoves(
    private val db: AppDatabase,
    private val auth: AuthStore,
    private val network: NetworkClient,
    private val settings: SettingsRepository?,
) {
    private val workouts = db.workoutDao()
    private val goals = db.goalDao()
    private val snapshots = db.planSnapshotDao()
    private val queue = db.syncQueueDao()

    companion object {
        const val TYPE_WORKOUT_MOVE = "workout_move"
        private const val MOVE = TYPE_WORKOUT_MOVE
        private const val WAITING_UNDO = "workout_move_waiting_undo"
        private const val REVIEW = "workout_move_review"
        private const val FAILED = "workout_move_rejected"
        private const val DATE_MASK = "[\"scheduledDate\"]"
        private val stateTypes = listOf(MOVE, WAITING_UNDO, REVIEW, FAILED)
        private val legacyTypes = listOf(TYPE_WORKOUT_CREATE, TYPE_WORKOUT_UPDATE, TYPE_WORKOUT_DELETE)
        private val planSyncDisabled = WorkoutMoveResult.Blocked("Enable plan & workout sync in Settings to move synced workouts.")
        private val unavailable = WorkoutMoveResult.Blocked("Sync with an updated server to move this workout.")
        private val busy = WorkoutMoveResult.Blocked("Resolve the pending workout edits before moving this workout.")
        private val unavailableWorkspace = WorkoutMoveResult.Blocked("Return to the plan’s signed-in workspace and try again.")
        private val changed = WorkoutMoveResult.Blocked("This workout changed after it was moved. Review its current date.")
        private val legacyDate = WorkoutMoveResult.Blocked(
            "This workout’s date is unconfirmed. Review it, then confirm the date before moving it.",
        )
    }

    private data class Account(val userId: String, val origin: String, val generation: Long)

    @Serializable
    private data class Intent(
        val goalId: String,
        val date: String,
        val undo: Boolean = false,
        val message: String? = null,
    )

    @Serializable
    private data class BeforeDate(
        val id: String,
        val scheduledDate: Long,
        val scheduledDateLocal: String,
        val scheduledDateSource: String? = null,
    )

    @Serializable
    private data class Receipt(
        val scheduledDate: String,
        val planRevision: Int,
        val workoutRevision: Int,
        val snapshotId: String? = null,
    )

    @Serializable
    private data class ConflictResponse(
        val error: String,
        val workoutId: String,
        val goalId: String,
        val expected: WorkoutMoveRevisions,
        val current: WorkoutMoveRevisions,
        val canonical: WorkoutMoveCanonical,
        val resolution: String,
    )

    fun states(goalId: String): Flow<List<WorkoutMoveState>> =
        db.invalidationTracker.createFlow("sync_queue", "plan_snapshots", "workouts").map {
            db.withTransaction {
                val rows = stateTypes.flatMap { queue.allForType(it) }.sortedBy { it.id }
                val undoSnapshots = rows.filter { it.entityType == WAITING_UNDO && !it.dead }.map { it.snapshotId }.toSet()
                rows.mapNotNull { item ->
                    val id = item.snapshotId ?: return@mapNotNull null
                    if (item.entityType == REVIEW) {
                        val conflict = decode<WorkoutMoveConflict>(item.payloadJson) ?: return@mapNotNull null
                        return@mapNotNull WorkoutMoveState.Review(conflict).takeIf { conflict.goalId == goalId }
                    }
                    val intent = if (item.entityType == MOVE) {
                        snapshots.targetedById(id, goalId, item.localId)?.receipt()?.let {
                            Intent(goalId, it.scheduledDate, undo = item.body()?.containsKey("undoSnapshotId") == true)
                        }
                    } else decode<Intent>(item.payloadJson)
                    if (intent?.goalId != goalId) return@mapNotNull null
                    when {
                        item.dead || item.entityType == FAILED -> WorkoutMoveState.Failed(
                            item.localId, id, intent.date, intent.message ?: "Workout edit rejected. Sync and review this workout.",
                        )
                        item.entityType == MOVE && id in undoSnapshots -> null
                        else -> WorkoutMoveState.Pending(item.localId, id, intent.date, intent.undo)
                    }
                }
            }
        }

    fun ownsQueueType(type: String): Boolean = type in stateTypes

    fun sendsQueueType(type: String): Boolean = type == MOVE || type == WAITING_UNDO

    suspend fun hasActiveEdit(workoutId: String): Boolean =
        hasOptimisticDate(workoutId) || queue.pendingFor(WAITING_UNDO, workoutId).isNotEmpty()

    suspend fun hasOptimisticDate(workoutId: String): Boolean =
        queue.pendingFor(MOVE, workoutId).isNotEmpty() || queue.pendingFor(REVIEW, workoutId).isNotEmpty()

    suspend fun dismissFailed(workoutId: String) {
        db.withTransaction {
            queue.allForType(FAILED).filter { it.localId == workoutId }.forEach { queue.markCompleted(it.id) }
        }
    }

    suspend fun move(workoutId: String, date: LocalDate): WorkoutMoveResult {
        val goalId = workouts.byId(workoutId)?.goalId ?: return changed
        return requestMove(goalId, workoutId, date, confirmLegacyDate = false)
    }

    /**
     * Records the day the user confirmed for a legacy row whose date is only a
     * device-zone reading (`hasVerifiedDate` is false). Unlike a Move it does
     * not need the day to change: the confirmation is the point. A synced plan
     * takes its day from the server, so there this is an ordinary [move].
     */
    suspend fun confirmDate(workoutId: String, date: LocalDate): WorkoutMoveResult {
        val workout = workouts.byId(workoutId) ?: return changed
        val localOnly = goals.byId(workout.goalId)?.isLocalOnly == true
        return requestMove(workout.goalId, workoutId, date, confirmLegacyDate = localOnly)
    }

    private suspend fun requestMove(
        goalId: String,
        workoutId: String,
        date: LocalDate,
        confirmLegacyDate: Boolean,
    ): WorkoutMoveResult {
        if (parsePlanDate(date.toString()) == null || date.year == 0) {
            return WorkoutMoveResult.Blocked("Choose a date between years 0001 and 9999.")
        }
        val goal = goals.byId(goalId) ?: return changed
        return if (goal.isLocalOnly) db.withTransaction { applyMove(goal.id, workoutId, date, null, confirmLegacyDate) }
        else forAccount { account -> applyMove(goal.id, workoutId, date, account) }
    }

    private suspend fun applyMove(
        goalId: String,
        workoutId: String,
        date: LocalDate,
        account: Account?,
        confirmLegacyDate: Boolean = false,
    ): WorkoutMoveResult {
        val goal = goals.byId(goalId) ?: return changed
        val workout = workouts.byId(workoutId)?.takeIf { it.goalId == goalId } ?: return changed
        if (goal.isLocalOnly != (account == null)) return unavailableWorkspace
        if (hasActiveEdit(workoutId) || hasLegacyEdit(workoutId) || workout.dirty) return busy
        if (account == null) {
            val verified = workout.hasVerifiedDate
            // A legacy day is this device's reading of millis stored in a zone that
            // is no longer known. Moving from it would record a guess as the
            // "before" day, so the user confirms the day first (see [confirmDate]).
            if (!verified && !confirmLegacyDate) return legacyDate
            if ((verified || !confirmLegacyDate) && workout.scheduledDay() == date) return WorkoutMoveResult.NoChange
            return saveLocalMove(goal, workout, date)
        }
        if (settings?.settingsOnce()?.uploadPlansEnabled == false) return planSyncDisabled
        if (!goal.revisionedMoveAvailable) return unavailable
        val base = verifiedBase(goal, workout) ?: return WorkoutMoveResult.Blocked(
            "Sync the plan to confirm this workout’s date and revisions before moving it.",
        )
        if (workout.scheduledDateLocal == date.toString()) return WorkoutMoveResult.NoChange
        return enqueueMove(account, workout, date, base, undoServerId = null)
    }

    suspend fun undo(goalId: String, workoutId: String, snapshotId: Long): WorkoutMoveResult {
        val goal = goals.byId(goalId) ?: return changed
        return if (goal.isLocalOnly) db.withTransaction { requestUndo(goalId, workoutId, snapshotId, null) }
        else forAccount { account -> requestUndo(goalId, workoutId, snapshotId, account) }
    }

    private suspend fun requestUndo(
        goalId: String,
        workoutId: String,
        snapshotId: Long,
        account: Account?,
    ): WorkoutMoveResult {
        val goal = goals.byId(goalId) ?: return changed
        if (goal.isLocalOnly != (account == null)) return unavailableWorkspace
        val workout = workouts.byId(workoutId)?.takeIf { it.goalId == goalId } ?: return changed
        val snapshot = snapshots.targetedById(snapshotId, goalId, workoutId) ?: return changed
        val before = snapshot.before() ?: return changed
        val receipt = snapshot.receipt() ?: return changed
        if (snapshot.actorId != account?.userId) return unavailableWorkspace
        if (account == null) {
            if (!workout.matches(receipt)) return changed
            val planRevision = nextRevision(goal.planRevision) ?: return changed
            val revision = nextRevision(workout.revision) ?: return changed
            goals.upsert(goal.copy(planRevision = planRevision))
            workouts.upsert(workout.restoreDate(before).copy(revision = revision))
            return WorkoutMoveResult.Saved(snapshotId, pending = false)
        }

        val pending = queue.pendingFor(MOVE, workoutId)
        val original = pending.singleOrNull { it.snapshotId == snapshotId }
        val waiting = queue.pendingFor(WAITING_UNDO, workoutId)
        if (waiting.any { it.snapshotId == snapshotId }) return WorkoutMoveResult.Saved(snapshotId, pending = true)
        if (pending.any { it.snapshotId != snapshotId } || waiting.isNotEmpty() ||
            queue.pendingFor(REVIEW, workoutId).isNotEmpty()) return busy
        if (original != null && original.lastAttemptAt == null) {
            if (hasLegacyEdit(workoutId) || !workout.matches(receipt)) return changed
            if (queue.deleteUnattemptedSnapshotEdit(original.id, snapshotId) == 1) {
                workouts.upsert(workout.restoreDate(before).copy(dirty = false))
                return WorkoutMoveResult.Saved(snapshotId, pending = false)
            }
        }
        if (original == null && receipt.snapshotId == null) return changed
        queue.insert(
            SyncQueueEntity(
                entityType = WAITING_UNDO,
                localId = workoutId,
                payloadJson = Api.json.encodeToString(Intent(goalId, before.scheduledDateLocal, undo = true)),
                snapshotId = snapshotId,
                workspaceGeneration = account.generation,
            ),
        )
        return WorkoutMoveResult.Saved(snapshotId, pending = true)
    }

    suspend fun resolve(conflict: WorkoutMoveConflict, choice: WorkoutMoveChoice): WorkoutMoveResult = forAccount { account ->
        val item = queue.pendingFor(REVIEW, conflict.workoutId).singleOrNull()
        if (item == null || decode<WorkoutMoveConflict>(item.payloadJson) != conflict) return@forAccount changed
        val snapshot = snapshots.targetedById(conflict.snapshotId, conflict.goalId, conflict.workoutId)
        if (snapshot?.actorId != account.userId) return@forAccount unavailableWorkspace
        val goal = goals.byId(conflict.goalId) ?: return@forAccount changed
        val workout = workouts.byId(conflict.workoutId)?.takeIf { it.goalId == goal.id } ?: return@forAccount changed
        val date = parsePlanDate(conflict.canonical.scheduledDate) ?: return@forAccount changed
        val laterEdit = hasLegacyEdit(workout.id)
        val current = if ((workout.revision ?: -1) > conflict.current.workoutRevision) {
            workout.copy(dirty = laterEdit)
        } else {
            workout.withDate(date, "server").copy(
                dirty = laterEdit,
                revision = conflict.current.workoutRevision,
                isCompleted = if (laterEdit) workout.isCompleted else conflict.canonical.isCompleted,
                completedAt = workout.completedAt.takeIf { laterEdit || conflict.canonical.isCompleted },
                activityId = workout.activityId.takeIf { laterEdit || conflict.canonical.isCompleted },
            )
        }
        when (choice) {
            WorkoutMoveChoice.KEEP_SERVER -> {
                updateGoalRevision(goal, conflict.current.planRevision)
                workouts.upsert(current)
                queue.markCompleted(item.id)
                WorkoutMoveResult.Saved(conflict.snapshotId, pending = false)
            }
            WorkoutMoveChoice.REVIEW_AND_APPLY -> {
                if (laterEdit) return@forAccount busy
                if (settings?.settingsOnce()?.uploadPlansEnabled == false) return@forAccount planSyncDisabled
                if (!goal.revisionedMoveAvailable) return@forAccount unavailable
                if (current.revision != conflict.current.workoutRevision) return@forAccount changed
                val intended = parsePlanDate(conflict.intendedDate) ?: return@forAccount changed
                updateGoalRevision(goal, conflict.current.planRevision)
                queue.markCompleted(item.id)
                if (current.scheduledDateLocal == intended.toString()) {
                    workouts.upsert(current)
                    WorkoutMoveResult.Saved(conflict.snapshotId, pending = false)
                } else {
                    enqueueMove(account, current, intended, conflict.current, undoServerId = null)
                }
            }
        }
    }

    /** True when a queue entry was sent and acknowledged. Deferrals leave the original row intact. */
    suspend fun push(item: SyncQueueEntity): Boolean {
        return when (item.entityType) {
            MOVE -> send(item)
            WAITING_UNDO -> resolveUndo(item)
            else -> false
        }
    }

    private suspend fun send(item: SyncQueueEntity): Boolean {
        val account = account() ?: throw IOException("Workout edit requires the account workspace")
        val key = item.idempotencyKey ?: throw InvalidMoveReceipt("Workout edit missing its request key")
        val id = item.snapshotId ?: throw InvalidMoveReceipt("Workout edit missing its snapshot")
        val body = item.body() ?: throw InvalidMoveReceipt("Invalid workout edit")
        val start = fenced(account) {
            val current = queue.pendingById(item.id)?.takeIf { it == item } ?: return@fenced null
            val workout = workouts.byId(current.localId) ?: return@fenced null
            val goal = goals.byId(workout.goalId)?.takeUnless { it.isLocalOnly } ?: return@fenced null
            val snapshot = snapshots.targetedById(id, goal.id, workout.id) ?: return@fenced null
            val intent = snapshot.receipt() ?: return@fenced null
            if (snapshot.actorId != account.userId || snapshot.requestKey != key || hasEarlierLegacyEdit(item)) return@fenced null
            if (item.lastAttemptAt == null && !goal.revisionedMoveAvailable) {
                reject(item, goal.id, intent.scheduledDate, 428)
                return@fenced null
            }
            val api = network.api()
            if (queue.markAttemptStarted(item.id, System.currentTimeMillis()) == 1) Triple(goal.id, intent, api) else null
        } ?: return false
        val (goalId, intent, api) = start
        val response = try {
            api.patchWorkout(item.localId, body, key)
        } catch (error: HttpException) {
            if (error.code() == 409) {
                val server = error.response()?.errorBody()?.string()?.let { decode<ConflictResponse>(it) }
                if (server?.isValidFor(item, goalId) != true) throw InvalidMoveReceipt("Unrecognized workout conflict")
                fenced(account) {
                    if (queue.pendingById(item.id) != null) {
                        saveConflict(item, WorkoutMoveConflict(
                            item.localId, goalId, server.expected, server.current, server.canonical, intent.scheduledDate, id,
                        ))
                    }
                }
                return false
            }
            if (error.code() in 400..499 && error.code() !in setOf(401, 408, 429)) {
                fenced(account) {
                    if (queue.pendingById(item.id) != null) reject(item, goalId, intent.scheduledDate, error.code())
                }
                return false
            }
            throw error
        } catch (error: kotlinx.serialization.SerializationException) {
            throw InvalidMoveReceipt("Unreadable workout edit receipt", error)
        } catch (error: KotlinNullPointerException) {
            // Retrofit received a successful status with no body for a non-null result.
            throw InvalidMoveReceipt("Missing workout edit receipt", error)
        }
        val date = parsePlanDate(response.scheduledDate)
        val planRevision = response.planRevision
        val revision = response.revision
        val serverSnapshotId = response.snapshotId
        if (response.id != item.localId || response.goalId != goalId || date?.toString() != intent.scheduledDate ||
            (response.scheduledDateLocal != null && response.scheduledDateLocal != intent.scheduledDate) ||
            planRevision == null || planRevision <= (item.expectedPlanRevision ?: Int.MAX_VALUE) ||
            revision == null || revision <= (item.expectedWorkoutRevision ?: Int.MAX_VALUE) || serverSnapshotId.isNullOrBlank()) {
            throw InvalidMoveReceipt("Workout edit receipt is incomplete")
        }
        return fenced(account) {
            val current = queue.pendingById(item.id) ?: return@fenced false
            val receipt = Receipt(intent.scheduledDate, planRevision, revision, serverSnapshotId)
            if (snapshots.recordTargetedResult(id, goalId, current.localId, planRevision, revision, serverSnapshotId, Api.json.encodeToString(receipt)) != 1) {
                throw InvalidMoveReceipt("Workout edit receipt lost its local snapshot")
            }
            queue.advanceWorkoutEdits(goalId, item.localId, requireNotNull(item.expectedPlanRevision),
                requireNotNull(item.expectedWorkoutRevision), planRevision, revision)
            goals.byId(goalId)?.let { updateGoalRevision(it, planRevision) }
            workouts.byId(current.localId)?.let { workout ->
                if (workout.goalId == goalId) {
                    val dirty = hasLegacyEdit(workout.id) || queue.pendingFor(MOVE, workout.id).any { it.id != item.id }
                    val acknowledged = if (workout.scheduledDateLocal == intent.scheduledDate) {
                        workout.copy(scheduledDateSource = "server")
                    } else workout
                    workouts.upsert(acknowledged.copy(
                        revision = maxOf(workout.revision ?: revision, revision),
                        dirty = dirty,
                    ))
                }
            }
            queue.markCompleted(item.id)
            true
        }
    }

    private suspend fun resolveUndo(item: SyncQueueEntity): Boolean {
        val account = account() ?: throw IOException("Workout undo requires the account workspace")
        val id = item.snapshotId ?: return false
        val intent = decode<Intent>(item.payloadJson) ?: return false
        val start = fenced(account) {
            if (queue.pendingById(item.id) == null || queue.pendingFor(MOVE, item.localId).isNotEmpty()) return@fenced null
            val snapshot = snapshots.targetedById(id, intent.goalId, item.localId) ?: return@fenced null
            if (snapshot.actorId != account.userId) return@fenced null
            val receipt = snapshot.receipt()?.takeIf { it.snapshotId != null } ?: return@fenced null
            receipt to network.api()
        } ?: return false
        val (receipt, api) = start
        val serverGoal = api.plans().goals.firstOrNull { it.id == intent.goalId }
        if (serverGoal != null && !serverGoal.hasCompleteWorkoutList) throw IOException("Incomplete plan during undo")
        val server = serverGoal?.workouts?.firstOrNull { it.id == item.localId }
        val planRevision = serverGoal?.planRevision
        val workoutRevision = server?.revision
        val date = parsePlanDate(server?.scheduledDateLocal)
        return fenced(account) {
            if (queue.pendingById(item.id) == null) return@fenced false
            val goal = goals.byId(intent.goalId)
            val workout = workouts.byId(item.localId)
            if (serverGoal == null || server == null || goal == null || workout == null || workout.goalId != goal.id) {
                reject(item, intent.goalId, intent.date, 404)
                return@fenced false
            }
            if (!serverGoal.revisionedMoveAvailable || planRevision == null || planRevision < 0 ||
                workoutRevision == null || workoutRevision < 0 || date == null) {
                reject(item, intent.goalId, intent.date, 428)
                return@fenced false
            }
            val base = WorkoutMoveRevisions(planRevision, workoutRevision)
            if (workoutRevision != receipt.workoutRevision || date.toString() != receipt.scheduledDate) {
                saveConflict(item, WorkoutMoveConflict(
                    workout.id, goal.id, WorkoutMoveRevisions(receipt.planRevision, receipt.workoutRevision), base,
                    WorkoutMoveCanonical(date.toString(), server.isCompleted, workoutRevision), intent.date, id,
                ))
                return@fenced false
            }
            if (hasLegacyEdit(workout.id)) {
                reject(item, intent.goalId, intent.date, 422, "A later workout edit is pending. Sync and review before moving it again.")
                return@fenced false
            }
            val target = parsePlanDate(intent.date) ?: throw InvalidMoveReceipt("Workout undo is missing its original date")
            updateGoalRevision(goal, planRevision)
            enqueueMove(account, workout.withDate(date, "server").copy(revision = workoutRevision), target, base, receipt.snapshotId)
            queue.markCompleted(item.id)
            false // The next outbox batch will send the keyed inverse.
        }
    }

    private suspend fun saveConflict(item: SyncQueueEntity, conflict: WorkoutMoveConflict) {
        queue.insert(item.copy(
            id = 0, entityType = REVIEW, payloadJson = Api.json.encodeToString(conflict),
            retryCount = 0, lastAttemptAt = null, idempotencyKey = null,
        ))
        queue.markCompleted(item.id)
        queue.pendingFor(WAITING_UNDO, item.localId).filter { it.snapshotId == item.snapshotId }
            .forEach { queue.markCompleted(it.id) }
    }

    private suspend fun reject(item: SyncQueueEntity, goalId: String, date: String, code: Int, reason: String? = null) {
        val message = reason ?: when (code) {
            404 -> "This workout or its Move history is no longer available on the server."
            428 -> "The server no longer supports this Move. Sync the plan after updating the server."
            else -> "Server rejected this workout edit (HTTP $code). Review the workout on the web."
        }
        if (item.entityType == MOVE) {
            val workout = workouts.byId(item.localId)?.takeIf { it.goalId == goalId }
            val snapshot = item.snapshotId?.let { snapshots.targetedById(it, goalId, item.localId) }
            val before = snapshot?.before()
            if (workout != null && before != null && workout.scheduledDateLocal == date) {
                workouts.upsert(workout.restoreDate(before).copy(
                    dirty = hasLegacyEdit(workout.id),
                    revision = null, // A fresh pull must verify the base after rejection.
                ))
            }
        }
        queue.allForType(FAILED).filter { it.localId == item.localId }.forEach { queue.markCompleted(it.id) }
        queue.insert(item.copy(
            id = 0, entityType = FAILED, payloadJson = Api.json.encodeToString(Intent(goalId, date, message = message)),
            retryCount = 0, lastAttemptAt = null, idempotencyKey = null, dead = true,
        ))
        queue.markCompleted(item.id)
        queue.pendingFor(WAITING_UNDO, item.localId).filter { it.snapshotId == item.snapshotId }
            .forEach { queue.markCompleted(it.id) }
    }

    private suspend fun enqueueMove(
        account: Account,
        workout: WorkoutEntity,
        date: LocalDate,
        base: WorkoutMoveRevisions,
        undoServerId: String?,
    ): WorkoutMoveResult.Saved {
        queue.allForType(FAILED).filter { it.localId == workout.id }.forEach { queue.markCompleted(it.id) }
        val key = UUID.randomUUID().toString()
        val snapshot = insertSnapshot(workout, base, base, date, account.userId, key)
        val body = buildJsonObject {
            put("expectedPlanRevision", base.planRevision)
            put("expectedWorkoutRevision", base.workoutRevision)
            if (undoServerId == null) put("scheduledDate", date.toString())
            else put("undoSnapshotId", undoServerId)
        }
        queue.insert(SyncQueueEntity(
            entityType = MOVE,
            localId = workout.id,
            payloadJson = body.toString(),
            idempotencyKey = key,
            expectedPlanRevision = base.planRevision,
            expectedWorkoutRevision = base.workoutRevision,
            workspaceGeneration = account.generation,
            snapshotId = snapshot,
        ))
        workouts.upsert(workout.withDate(date, "pending_move").copy(dirty = true))
        return WorkoutMoveResult.Saved(snapshot, pending = true)
    }

    private suspend fun saveLocalMove(goal: GoalEntity, workout: WorkoutEntity, date: LocalDate): WorkoutMoveResult {
        val base = WorkoutMoveRevisions(goal.planRevision ?: 0, workout.revision ?: 0)
        val planRevision = nextRevision(base.planRevision) ?: return changed
        val workoutRevision = nextRevision(base.workoutRevision) ?: return changed
        val result = WorkoutMoveRevisions(planRevision, workoutRevision)
        val snapshot = insertSnapshot(workout, base, result, date, actorId = null, requestKey = null)
        goals.upsert(goal.copy(planRevision = planRevision))
        workouts.upsert(workout.withDate(date, "local").copy(revision = workoutRevision))
        return WorkoutMoveResult.Saved(snapshot, pending = false)
    }

    private suspend fun insertSnapshot(
        workout: WorkoutEntity,
        base: WorkoutMoveRevisions,
        result: WorkoutMoveRevisions,
        date: LocalDate,
        actorId: String?,
        requestKey: String?,
    ): Long = snapshots.insertSnapshot(PlanSnapshotEntity(
        goalId = workout.goalId,
        createdAtEpochMs = System.currentTimeMillis(),
        workoutsJson = Api.json.encodeToString(listOf(
            BeforeDate(workout.id, workout.scheduledDate, workout.scheduledDay().toString(), workout.scheduledDateSource),
        )),
        scope = PlanSnapshotEntity.TARGETED_WORKOUT,
        targetWorkoutId = workout.id,
        changedFieldsJson = DATE_MASK,
        requestKey = requestKey,
        actorId = actorId,
        basePlanRevision = base.planRevision,
        baseWorkoutRevision = base.workoutRevision,
        resultPlanRevision = result.planRevision.takeIf { requestKey == null },
        resultWorkoutRevision = result.workoutRevision.takeIf { requestKey == null },
        canonicalResponseJson = Api.json.encodeToString(Receipt(date.toString(), result.planRevision, result.workoutRevision)),
    ))

    private suspend fun updateGoalRevision(goal: GoalEntity, revision: Int) {
        if ((goal.planRevision ?: -1) < revision) goals.upsert(goal.copy(planRevision = revision))
    }

    private suspend fun hasLegacyEdit(workoutId: String): Boolean =
        legacyTypes.any { queue.pendingFor(it, workoutId).isNotEmpty() }

    private suspend fun hasEarlierLegacyEdit(item: SyncQueueEntity): Boolean =
        legacyTypes.any { queue.pendingFor(it, item.localId).any { row -> row.id < item.id } }

    private fun verifiedBase(goal: GoalEntity, workout: WorkoutEntity): WorkoutMoveRevisions? {
        val planRevision = goal.planRevision?.takeIf { it >= 0 } ?: return null
        val revision = workout.revision?.takeIf { it >= 0 } ?: return null
        if (parsePlanDate(workout.scheduledDateLocal) == null || workout.scheduledDateSource != "server") return null
        return WorkoutMoveRevisions(planRevision, revision)
    }

    private fun account(): Account? {
        val origin = network.baseUrl
        val scope = WorkspaceKey.fromSession(origin, auth.state.value) as? WorkspaceKey.Account ?: return null
        return Account(scope.userId, scope.origin, network.connectionGeneration())
    }

    private suspend fun <T> fenced(account: Account, block: suspend () -> T): T =
        network.withConnectionFence(account.generation) {
            db.withTransaction {
                if (account() != account) throw IOException("Workout edit workspace changed")
                block()
            }
        }

    private suspend fun forAccount(block: suspend (Account) -> WorkoutMoveResult): WorkoutMoveResult {
        val account = account() ?: return unavailableWorkspace
        return try {
            fenced(account) { block(account) }
        } catch (_: IOException) {
            unavailableWorkspace
        }
    }

    private fun WorkoutEntity.withDate(date: LocalDate, source: String): WorkoutEntity = copy(
        scheduledDate = Format.epochMillis(date),
        scheduledDateLocal = date.toString(),
        scheduledDateSource = source,
    )

    private fun WorkoutEntity.restoreDate(before: BeforeDate): WorkoutEntity = copy(
        scheduledDate = before.scheduledDate,
        scheduledDateLocal = before.scheduledDateLocal,
        scheduledDateSource = before.scheduledDateSource,
    )

    private fun WorkoutEntity.matches(receipt: Receipt): Boolean =
        (revision ?: 0) == receipt.workoutRevision && scheduledDateLocal == receipt.scheduledDate

    private fun PlanSnapshotEntity.before(): BeforeDate? =
        if (changedFieldsJson != DATE_MASK) null else decode<List<BeforeDate>>(workoutsJson)?.singleOrNull()
            ?.takeIf { it.id == targetWorkoutId && parsePlanDate(it.scheduledDateLocal) != null }

    private fun PlanSnapshotEntity.receipt(): Receipt? = canonicalResponseJson?.let { decode<Receipt>(it) }

    private fun SyncQueueEntity.body(): JsonObject? = decode<JsonObject>(payloadJson)

    private fun ConflictResponse.isValidFor(item: SyncQueueEntity, goalId: String): Boolean =
        error == "REVISION_CONFLICT" && resolution == "REVIEW_CURRENT_STATE" &&
            workoutId == item.localId && this.goalId == goalId &&
            expected.planRevision == item.expectedPlanRevision && expected.workoutRevision == item.expectedWorkoutRevision &&
            current.planRevision >= 0 && current.workoutRevision >= 0 &&
            canonical.revision == current.workoutRevision && parsePlanDate(canonical.scheduledDate) != null

    private inline fun <reified T> decode(value: String): T? =
        runCatching { Api.json.decodeFromString<T>(value) }.getOrNull()
}

internal fun nextRevision(current: Int?): Int? = (current ?: 0).takeIf { it in 0 until Int.MAX_VALUE }?.plus(1)
