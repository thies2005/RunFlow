package com.runflow2.app.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.automirrored.outlined.Undo
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.EventNote
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.runflow2.app.data.ai.PlanChangeActionResult
import com.runflow2.app.data.net.Api
import com.runflow2.app.ui.theme.LocalRunFlowColors
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Renders structured v2 AI Coach visual cards stored as a JSON array in
 * `ChatMessageEntity.cardsJson`. Mirrors Web's `CoachVisualCards.tsx`.
 */
@Composable
fun CoachVisualCards(
    cardsJson: String,
    serverBaseUrl: String,
    onApplyPlanChange: suspend (goalId: String, operations: JsonArray, expectedPlanRevision: Int, proposalHash: String) -> PlanChangeActionResult,
    onUndoPlanChange: suspend (goalId: String, receiptId: String) -> PlanChangeActionResult,
    onPlanChanged: () -> Unit = {},
    onCreatePlan: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val cards = remember(cardsJson) {
        runCatching {
            Api.json.parseToJsonElement(cardsJson).jsonArray.mapNotNull { it as? JsonObject }
        }.getOrDefault(emptyList())
    }
    if (cards.isEmpty()) return

    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        cards.forEach { card ->
            val type = card.str("type")
            val data = card["data"] as? JsonObject ?: return@forEach
            when (type) {
                "workout_comparison" -> WorkoutComparisonCard(data)
                "decoupling_trends" -> DecouplingTrendCard(data)
                "plan_change_proposal" -> PlanChangeProposalCard(
                    data = data,
                    onApplyPlanChange = onApplyPlanChange,
                    onUndoPlanChange = onUndoPlanChange,
                    onPlanChanged = onPlanChanged,
                )
                "advanced_plan_editor" -> AdvancedPlanEditorCard(data, serverBaseUrl)
                "plan_draft_proposal" -> PlanDraftProposalCard(data, onCreatePlan)
            }
        }
    }
}

@Composable
private fun WorkoutComparisonCard(data: JsonObject) {
    val a = data["activityA"] as? JsonObject ?: return
    val b = data["activityB"] as? JsonObject ?: return
    val deltas = data["deltas"] as? JsonObject ?: return
    val sem = LocalRunFlowColors.current

    val efPct = deltas.dbl("efficiencyPct")
    val paceDelta = deltas.dbl("paceSecPerKm")
    val hrDelta = deltas.dbl("avgHrBpm")
    val decDelta = deltas.dbl("decouplingPct")
    val distDelta = deltas.dbl("distanceKm")
    val elevDelta = deltas.dbl("elevGainM")

    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainer,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "Workout Comparison",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                if (efPct != null) {
                    val positive = efPct >= 0.0
                    val pair = if (positive) sem.harmonizePair(sem.good) else sem.harmonizePair(sem.warn)
                    Surface(
                        shape = MaterialTheme.shapes.extraSmall,
                        color = pair.container,
                    ) {
                        Text(
                            "EF ${if (efPct > 0) "+" else ""}${formatDec(efPct)}%",
                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                            style = MaterialTheme.typography.labelSmall,
                            fontFamily = FontFamily.Monospace,
                            color = pair.onContainer,
                        )
                    }
                }
            }

            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ComparisonHeaderChip(
                    dotColor = sem.atl,
                    name = a.str("name") ?: "Activity A",
                    date = a.str("date").orEmpty(),
                    modifier = Modifier.weight(1f),
                )
                ComparisonHeaderChip(
                    dotColor = sem.tsb,
                    name = b.str("name") ?: "Activity B",
                    date = b.str("date").orEmpty(),
                    modifier = Modifier.weight(1f),
                )
            }

            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                ComparisonMetricRow(
                    label = "Distance",
                    valA = "${a.dbl("distanceKm")?.let(::formatDec) ?: "—"} km",
                    valB = "${b.dbl("distanceKm")?.let(::formatDec) ?: "—"} km",
                    delta = distDelta?.let { "${if (it > 0) "+" else ""}${formatDec(it)} km" } ?: "—",
                )
                ComparisonMetricRow(
                    label = "Avg Pace",
                    valA = a.str("avgPaceFormatted") ?: "—",
                    valB = b.str("avgPaceFormatted") ?: "—",
                    delta = paceDelta?.let { "${if (it > 0) "+" else ""}${it.roundToInt()}s/km" } ?: "—",
                    deltaGood = paceDelta != null && paceDelta < 0,
                )
                ComparisonMetricRow(
                    label = "Avg HR",
                    valA = a.dbl("avgHr")?.let { "${it.roundToInt()} bpm" } ?: "—",
                    valB = b.dbl("avgHr")?.let { "${it.roundToInt()} bpm" } ?: "—",
                    delta = hrDelta?.let { "${if (it > 0) "+" else ""}${it.roundToInt()} bpm" } ?: "—",
                    deltaGood = hrDelta != null && hrDelta < 0,
                )
                ComparisonMetricRow(
                    label = "Decoupling",
                    valA = a.dbl("aerobicDecoupling")?.let { "${formatDec(it)}%" } ?: "—",
                    valB = b.dbl("aerobicDecoupling")?.let { "${formatDec(it)}%" } ?: "—",
                    delta = decDelta?.let { "${if (it > 0) "+" else ""}${formatDec(it)}%" } ?: "—",
                    deltaGood = decDelta != null && decDelta < 0,
                )
                ComparisonMetricRow(
                    label = "Elevation",
                    valA = a.dbl("elevGainM")?.let { "+${it.roundToInt()} m" } ?: "—",
                    valB = b.dbl("elevGainM")?.let { "+${it.roundToInt()} m" } ?: "—",
                    delta = elevDelta?.let { "${if (it > 0) "+" else ""}${it.roundToInt()} m" } ?: "—",
                )
            }
        }
    }
}

@Composable
private fun ComparisonHeaderChip(
    dotColor: Color,
    name: String,
    date: String,
    modifier: Modifier = Modifier,
) {
    Surface(
        shape = MaterialTheme.shapes.small,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        modifier = modifier,
    ) {
        Column(Modifier.padding(8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Box(Modifier.size(8.dp).background(dotColor, CircleShape))
                Text(
                    name,
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.Medium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (date.isNotBlank()) {
                Text(
                    date,
                    style = MaterialTheme.typography.labelSmall,
                    fontFamily = FontFamily.Monospace,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                )
            }
        }
    }
}

@Composable
private fun ComparisonMetricRow(
    label: String,
    valA: String,
    valB: String,
    delta: String,
    deltaGood: Boolean = false,
) {
    val sem = LocalRunFlowColors.current
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(
            label,
            modifier = Modifier.weight(1.1f),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
            valA,
            modifier = Modifier.weight(1f),
            style = MaterialTheme.typography.labelSmall,
            fontFamily = FontFamily.Monospace,
            color = MaterialTheme.colorScheme.onSurface,
        )
        Text(
            valB,
            modifier = Modifier.weight(1f),
            style = MaterialTheme.typography.labelSmall,
            fontFamily = FontFamily.Monospace,
            color = MaterialTheme.colorScheme.onSurface,
        )
        Text(
            delta,
            modifier = Modifier.weight(1f),
            style = MaterialTheme.typography.labelSmall,
            fontFamily = FontFamily.Monospace,
            color = if (deltaGood) sem.good else MaterialTheme.colorScheme.onSurface,
        )
    }
}

@Composable
private fun DecouplingTrendCard(data: JsonObject) {
    val pointsArr = data["points"] as? JsonArray ?: return
    val points = pointsArr.mapNotNull { el ->
        val obj = el as? JsonObject ?: return@mapNotNull null
        val pct = obj.dbl("decouplingPct") ?: return@mapNotNull null
        Pair(obj.str("date").orEmpty(), pct)
    }
    val sport = data.str("sport") ?: "RUN"
    val days = data.int("days") ?: 0
    val sampleCount = data.int("sampleCount") ?: points.size
    val avgDec = data.dbl("avgDecouplingPct") ?: 0.0
    val avgEf = data.dbl("avgEfficiencyFactor")
    val efUnit = data.str("efficiencyUnit").orEmpty()
    val trendDelta = data.dbl("trendDeltaPct") ?: 0.0
    val improving = trendDelta <= 0.0
    val sem = LocalRunFlowColors.current

    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainer,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "${if (sport == "RIDE") "Cycling Pw:HR" else "Running Pa:HR"} (${days}d · $sampleCount)",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                val pair = if (improving) sem.harmonizePair(sem.good) else sem.harmonizePair(sem.warn)
                Surface(shape = MaterialTheme.shapes.extraSmall, color = pair.container) {
                    Text(
                        "${if (trendDelta > 0) "+" else ""}${formatDec(trendDelta)}%",
                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                        style = MaterialTheme.typography.labelSmall,
                        fontFamily = FontFamily.Monospace,
                        color = pair.onContainer,
                    )
                }
            }

            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = MaterialTheme.colorScheme.surfaceContainerHigh,
                    modifier = Modifier.weight(1f),
                ) {
                    Column(Modifier.padding(8.dp)) {
                        Text("Avg Decoupling", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(
                            "${formatDec(avgDec)}%",
                            style = MaterialTheme.typography.titleSmall,
                            fontFamily = FontFamily.Monospace,
                            fontWeight = FontWeight.SemiBold,
                            color = when {
                                avgDec <= 5.0 -> sem.good
                                avgDec <= 8.0 -> sem.warn
                                else -> sem.statusVeryFatigued
                            },
                        )
                    }
                }
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = MaterialTheme.colorScheme.surfaceContainerHigh,
                    modifier = Modifier.weight(1f),
                ) {
                    Column(Modifier.padding(8.dp)) {
                        Text(
                            if (efUnit.isNotBlank()) "Avg EF ($efUnit)" else "Avg EF",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            avgEf?.let(::formatDec) ?: "—",
                            style = MaterialTheme.typography.titleSmall,
                            fontFamily = FontFamily.Monospace,
                            fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                    }
                }
            }

            if (points.size >= 2) {
                val maxVal = max(10.0, points.maxOf { abs(it.second) })
                val outlineColor = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f)
                Canvas(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(64.dp)
                        .semantics { contentDescription = "Aerobic decoupling trend across ${points.size} sessions, average ${formatDec(avgDec)} percent" },
                ) {
                    val h = size.height
                    val w = size.width
                    val yFive = h - ((5.0 / maxVal) * (h - 8f)).toFloat() - 4f
                    drawLine(
                        color = outlineColor,
                        start = Offset(0f, yFive),
                        end = Offset(w, yFive),
                        strokeWidth = 2f,
                        pathEffect = PathEffect.dashPathEffect(floatArrayOf(8f, 6f), 0f),
                    )
                    val slotW = w / points.size
                    val barW = (slotW * 0.65f).coerceIn(6f, 28f)
                    points.forEachIndexed { idx, (_, pct) ->
                        val barH = (((pct.coerceAtLeast(0.0) / maxVal) * (h - 8f)).toFloat()).coerceAtLeast(4f)
                        val x = idx * slotW + (slotW - barW) / 2f
                        val fill = when {
                            pct <= 5.0 -> sem.good
                            pct <= 8.0 -> sem.warn
                            else -> sem.statusVeryFatigued
                        }
                        drawRoundRect(
                            color = fill,
                            topLeft = Offset(x, h - barH - 2f),
                            size = Size(barW, barH),
                            cornerRadius = CornerRadius(4f, 4f),
                        )
                    }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(points.first().first, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text("5% durability line", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(points.last().first, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}

@Composable
private fun PlanChangeProposalCard(
    data: JsonObject,
    onApplyPlanChange: suspend (goalId: String, operations: JsonArray, expectedPlanRevision: Int, proposalHash: String) -> PlanChangeActionResult,
    onUndoPlanChange: suspend (goalId: String, receiptId: String) -> PlanChangeActionResult,
    onPlanChanged: () -> Unit,
) {
    val goalId = data.str("goalId") ?: return
    val operations = data["operations"] as? JsonArray ?: return
    val proposalHash = data.str("proposalHash") ?: return
    val basePlanRevision = data.int("basePlanRevision") ?: 0
    val reason = data.str("reason")
    val changes = (data["changes"] as? JsonArray)?.mapNotNull { it as? JsonObject }.orEmpty()
    val advisories = (data["safetyAdvisories"] as? JsonArray)?.mapNotNull { it as? JsonObject }.orEmpty()

    val scope = rememberCoroutineScope()
    val sem = LocalRunFlowColors.current
    var status by rememberSaveable(proposalHash) { mutableStateOf("idle") }
    var receiptId by rememberSaveable(proposalHash) { mutableStateOf<String?>(null) }
    var errorMsg by rememberSaveable(proposalHash) { mutableStateOf<String?>(null) }

    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainer,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.45f)),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Icon(Icons.Outlined.EventNote, contentDescription = null, modifier = Modifier.size(18.dp), tint = MaterialTheme.colorScheme.primary)
                    Text(
                        "Proposed Plan Adjustment",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
                val count = if (changes.isNotEmpty()) changes.size else operations.size
                Text(
                    "$count change${if (count == 1) "" else "s"}",
                    style = MaterialTheme.typography.labelSmall,
                    fontFamily = FontFamily.Monospace,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            if (!reason.isNullOrBlank()) {
                Text(reason, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }

            if (changes.isNotEmpty()) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = MaterialTheme.colorScheme.surfaceContainerHigh,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(Modifier.padding(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        changes.forEach { c ->
                            val explicitSummary = c.str("summary")?.takeIf { it.isNotBlank() }
                            val line = if (explicitSummary != null) {
                                explicitSummary
                            } else {
                                val before = c["before"] as? JsonObject ?: return@forEach
                                val after = c["after"] as? JsonObject ?: return@forEach
                                val bDate = before.str("scheduledDate").orEmpty()
                                val aDate = after.str("scheduledDate").orEmpty()
                                val bDur = before.dbl("targetDuration")
                                val aDur = after.dbl("targetDuration")
                                val parts = buildList {
                                    if (bDate != aDate && aDate.isNotBlank()) add("Move: $bDate → $aDate")
                                    if (bDur != aDur && aDur != null) add("Reduce: ${((bDur ?: 0.0) / 60.0).roundToInt()}m → ${(aDur / 60.0).roundToInt()}m")
                                }
                                if (parts.isNotEmpty()) parts.joinToString(" · ") else "Update on $aDate"
                            }
                            Text(
                                line,
                                style = MaterialTheme.typography.labelSmall,
                                fontFamily = FontFamily.Monospace,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                        }
                    }
                }
            }

            if (advisories.isNotEmpty()) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = sem.harmonizePair(sem.warn).container,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(Modifier.padding(8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Icon(Icons.Outlined.WarningAmber, contentDescription = null, modifier = Modifier.size(16.dp), tint = sem.harmonizePair(sem.warn).onContainer)
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            advisories.forEach { adv ->
                                Text(
                                    adv.str("message") ?: adv.str("code") ?: "",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = sem.harmonizePair(sem.warn).onContainer,
                                )
                            }
                        }
                    }
                }
            }

            if (errorMsg != null) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = MaterialTheme.colorScheme.errorContainer,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        errorMsg!!,
                        modifier = Modifier.padding(8.dp),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onErrorContainer,
                    )
                }
            }

            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                when (status) {
                    "applied", "undoing" -> {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            Icon(Icons.Outlined.Check, contentDescription = null, modifier = Modifier.size(16.dp), tint = sem.good)
                            Text("Applied to plan", style = MaterialTheme.typography.labelMedium, color = sem.good, fontWeight = FontWeight.Medium)
                        }
                        Spacer(Modifier.weight(1f))
                        if (receiptId != null) {
                            OutlinedButton(
                                enabled = status != "undoing",
                                onClick = {
                                    if (status == "undoing") return@OutlinedButton
                                    val rid = receiptId ?: return@OutlinedButton
                                    status = "undoing"
                                    errorMsg = null
                                    scope.launch {
                                        when (val res = onUndoPlanChange(goalId, rid)) {
                                            PlanChangeActionResult.Undone -> {
                                                status = "undone"
                                                onPlanChanged()
                                            }
                                            is PlanChangeActionResult.Conflict -> {
                                                status = "applied"
                                                errorMsg = res.message
                                            }
                                            is PlanChangeActionResult.Error -> {
                                                status = "applied"
                                                errorMsg = res.message
                                            }
                                            is PlanChangeActionResult.Applied -> status = "applied"
                                        }
                                    }
                                },
                            ) {
                                Icon(Icons.AutoMirrored.Outlined.Undo, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(4.dp))
                                Text(if (status == "undoing") "Undoing…" else "Undo")
                            }
                        }
                    }
                    "undone" -> {
                        Text(
                            "Change undone — original plan restored.",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    else -> {
                        Button(
                            enabled = status != "applying",
                            onClick = {
                                if (status == "applying") return@Button
                                status = "applying"
                                errorMsg = null
                                scope.launch {
                                    when (val res = onApplyPlanChange(goalId, operations, basePlanRevision, proposalHash)) {
                                        is PlanChangeActionResult.Applied -> {
                                            receiptId = res.receiptId
                                            status = "applied"
                                            onPlanChanged()
                                        }
                                        is PlanChangeActionResult.Conflict -> {
                                            status = "error"
                                            errorMsg = res.message
                                        }
                                        is PlanChangeActionResult.Error -> {
                                            status = "error"
                                            errorMsg = res.message
                                        }
                                        PlanChangeActionResult.Undone -> status = "undone"
                                    }
                                }
                            },
                        ) {
                            if (status == "applying") {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(16.dp),
                                    strokeWidth = 2.dp,
                                    color = MaterialTheme.colorScheme.onPrimary,
                                )
                                Spacer(Modifier.width(6.dp))
                                Text("Applying…")
                            } else {
                                Icon(Icons.Outlined.Check, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(6.dp))
                                Text("Approve & Apply")
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun AdvancedPlanEditorCard(data: JsonObject, serverBaseUrl: String) {
    val uriHandler = LocalUriHandler.current
    val rawUrl = data.str("url")
    val goalId = data.str("goalId")
    val path = when {
        rawUrl != null && rawUrl.startsWith("/plan-advanced") -> rawUrl
        !goalId.isNullOrBlank() -> "/plan-advanced/$goalId"
        else -> "/plan-advanced"
    }
    val fullUrl = serverBaseUrl.trimEnd('/') + path

    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainer,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
                data.str("title") ?: "Advanced Plan Editor (Web)",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurface,
            )
            data.str("reason")?.takeIf { it.isNotBlank() }?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (serverBaseUrl.startsWith("http://") || serverBaseUrl.startsWith("https://")) {
                OutlinedButton(onClick = { runCatching { uriHandler.openUri(fullUrl) } }) {
                    Text("Open on Web")
                    Spacer(Modifier.width(6.dp))
                    Icon(Icons.AutoMirrored.Outlined.OpenInNew, contentDescription = null, modifier = Modifier.size(16.dp))
                }
            }
        }
    }
}

@Composable
private fun PlanDraftProposalCard(data: JsonObject, onCreatePlan: (() -> Unit)?) {
    val name = data.str("name") ?: "New Training Plan Blueprint"
    val sport = data.str("sport")
    val raceType = data.str("raceType")
    val raceDate = data.str("raceDate")
    val weeks = data.int("weeks")
    val volume = data.str("weeklyVolumeHint")
    val method = data.str("method")
    val rationale = data.str("rationale")
    val phases = (data["phases"] as? JsonArray)?.mapNotNull { it as? JsonObject }.orEmpty()
    val sampleWeek = (data["sampleWeek"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }.orEmpty()

    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainer,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.4f)),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(
                        Icons.Outlined.EventNote,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.size(18.dp),
                    )
                    Text(
                        name,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (weeks != null) {
                    Text(
                        "${weeks}w",
                        style = MaterialTheme.typography.labelSmall,
                        fontFamily = FontFamily.Monospace,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            val meta = listOfNotNull(
                sport,
                raceType?.replace('_', ' '),
                raceDate?.let { "Race $it" },
                volume,
                method,
            )
            if (meta.isNotEmpty()) {
                Text(
                    meta.joinToString(" · "),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            if (!rationale.isNullOrBlank()) {
                Text(
                    rationale,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            if (phases.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        "Phases",
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    phases.forEach { p ->
                        val pName = p.str("name") ?: return@forEach
                        val pWeeks = p.int("weeks")?.let { " (${it}w)" }.orEmpty()
                        val pFocus = p.str("focus")?.let { " — $it" }.orEmpty()
                        Text(
                            "• $pName$pWeeks$pFocus",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }

            if (sampleWeek.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        "Sample Week",
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    sampleWeek.forEach { line ->
                        Text(
                            line,
                            style = MaterialTheme.typography.labelSmall,
                            fontFamily = FontFamily.Monospace,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                    }
                }
            }

            if (onCreatePlan != null) {
                Button(onClick = onCreatePlan) {
                    Text("Open Plan Wizard")
                }
            }
        }
    }
}

private fun JsonObject.str(key: String): String? =
    (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

private fun JsonObject.dbl(key: String): Double? =
    (this[key] as? JsonPrimitive)?.doubleOrNull

private fun JsonObject.int(key: String): Int? =
    (this[key] as? JsonPrimitive)?.intOrNull

private fun formatDec(v: Double): String =
    if (v % 1.0 == 0.0) v.roundToInt().toString() else "%.1f".format(v)
