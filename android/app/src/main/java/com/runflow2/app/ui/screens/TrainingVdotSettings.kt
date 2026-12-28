package com.runflow2.app.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.runflow2.app.core.util.DistanceUnit
import com.runflow2.app.core.util.Format
import com.runflow2.app.data.db.ProfileEntity
import com.runflow2.app.data.repo.RunFlowRepository
import com.runflow2.app.domain.analytics.AnalyticsBundle
import com.runflow2.app.domain.analytics.TrainingVdot
import com.runflow2.app.domain.analytics.TrainingVdotSource
import com.runflow2.app.domain.person.Personalization
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

internal val TrainingVdotSource.label: String get() = when (this) {
    TrainingVdotSource.MANUAL -> "Manual"
    TrainingVdotSource.AUTO_BEST_EFFORT -> "Best effort"
    TrainingVdotSource.GOAL_FALLBACK -> "Active goal"
    TrainingVdotSource.DEFAULT -> "Default"
}

@Composable
internal fun TrainingVdotSettings(
    repository: RunFlowRepository,
    profile: ProfileEntity,
    analytics: AnalyticsBundle,
    useImperial: Boolean,
) {
    val scope = rememberCoroutineScope()
    val key = "${profile.autoEstimateVdot}|${profile.manualVdot}|${profile.vdotCorrection}"
    var auto by rememberSaveable(key) { mutableStateOf(profile.autoEstimateVdot) }
    var manualText by rememberSaveable(key) {
        mutableStateOf(profile.manualVdot?.toString() ?: Format.oneDecimal(analytics.effectiveVdot))
    }
    var factor by rememberSaveable(key) { mutableStateOf(profile.vdotCorrection.coerceIn(0.5, 1.5)) }
    var clearManual by rememberSaveable(key) { mutableStateOf(false) }
    val manual = manualText.replace(',', '.').toDoubleOrNull()?.takeIf { it in 20.0..85.0 }
    val valid = auto || manual != null
    val current = analytics.trainingVdot
    val estimate = if (factor == analytics.vdotCorrection) current.autoEstimatedVdot else {
        val raw = analytics.rawVdot ?: current.autoEstimatedVdot
            ?.takeIf { analytics.vdotCorrection > 0.0 }
            ?.div(analytics.vdotCorrection)
        TrainingVdot.corrected(raw, factor)
    }
    val preview = TrainingVdot.resolve(auto, manual, estimate, current.currentVdot)
    val unit = if (useImperial) DistanceUnit.IMPERIAL else DistanceUnit.METRIC
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text("Running VDOT", style = MaterialTheme.typography.titleMedium)
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
            listOf("Auto", "Manual").forEachIndexed { index, label ->
                SegmentedButton(
                    selected = auto == (index == 0),
                    onClick = { auto = index == 0; clearManual = false },
                    shape = SegmentedButtonDefaults.itemShape(index, 2),
                    label = { Text(label) },
                )
            }
        }
        if (auto) {
            Text(
                if (estimate != null) "Best run of at least 5 km in the last 90 days. Correction applies only to this estimate."
                else "No qualifying run in the last 90 days. Using the ${if (current.currentVdot != null) "active goal" else "default"} without correction.",
                style = MaterialTheme.typography.bodySmall,
            )
            Text("VDOT correction · ${"%.2f".format(factor)}×")
            Slider(
                value = factor.toFloat().coerceIn(0.5f, 1.5f),
                onValueChange = { factor = ((it * 100).roundToInt() / 100.0).coerceIn(0.5, 1.5) },
                valueRange = 0.5f..1.5f,
                steps = 99,
            )
            if (profile.manualVdot != null) {
                TextButton(onClick = { clearManual = !clearManual }) {
                    Text(if (clearManual) "Keep saved manual VDOT" else "Clear saved manual VDOT (${profile.manualVdot})")
                }
            }
        } else {
            OutlinedTextField(
                value = manualText,
                onValueChange = { manualText = it },
                modifier = Modifier.fillMaxWidth(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                singleLine = true,
                label = { Text("Manual VDOT") },
                isError = !valid,
                supportingText = { Text(if (valid) "Used directly for training paces." else "Enter a number from 20 to 85.") },
            )
        }
        if (valid) {
            Text("VDOT ${Format.oneDecimal(preview.value)} · ${preview.source.label}", style = MaterialTheme.typography.titleSmall)
            TrainingPaceRows(preview.value, unit)
        }
        val savedManual = if (!auto) manual else if (clearManual) null else profile.manualVdot
        val savedFactor = if (auto) factor else profile.vdotCorrection
        Button(
            enabled = valid && (profile.autoEstimateVdot != auto || profile.manualVdot != savedManual ||
                savedFactor != profile.vdotCorrection),
            onClick = {
                scope.launch {
                    repository.saveProfile(repository.profileOnce().copy(
                        autoEstimateVdot = auto, manualVdot = savedManual, vdotCorrection = savedFactor,
                    ))
                }
            },
        ) { Text("Save VDOT") }
    }
}

@Composable
internal fun TrainingPaceRows(vdot: Double, unit: DistanceUnit) {
    val paces = Personalization.trainingPaces(vdot)
    val rows = listOf(
        "Easy (E)" to Format.paceRange(paces.easy.minSecPerKm.toDouble(), paces.easy.maxSecPerKm.toDouble(), unit),
        "Marathon (M)" to Format.pace(paces.marathon.toDouble(), unit),
        "Threshold (T)" to Format.pace(paces.threshold.toDouble(), unit),
        "Interval (I)" to Format.pace(paces.interval.toDouble(), unit),
        "Repetition (R)" to Format.pace(paces.repetition.toDouble(), unit),
    )
    rows.forEach { (name, pace) ->
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(name, style = MaterialTheme.typography.bodyMedium)
            Text("$pace /${Format.distanceUnitLabel(unit)}", style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.primary)
        }
    }
}
