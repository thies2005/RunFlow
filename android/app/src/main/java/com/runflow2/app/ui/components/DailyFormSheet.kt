package com.runflow2.app.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.runflow2.app.AppContainer
import com.runflow2.app.core.util.Format
import com.runflow2.app.data.db.DailyEntryEntity
import com.runflow2.app.data.sync.ReadinessChoice
import com.runflow2.app.data.sync.readinessConflictValues
import kotlinx.coroutines.launch
import java.time.LocalDate
import kotlin.math.roundToInt

private const val SLIDER_DEFAULT = 5

/**
 * Bottom sheet for editing today's daily entry (RHR / HRV / sleep / the
 * three subjective sliders / a note). Loads the existing row once as the
 * editing base; saving merges the edited fields on top of it via
 * [com.runflow2.app.data.repo.RunFlowRepository.saveManualDailyEntry], so
 * fields the form leaves blank keep their stored value (Health Connect
 * stage data like deep/REM/light sleep is never touched).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DailyFormSheet(
    container: AppContainer,
    onDismiss: () -> Unit,
) {
    var base by remember { mutableStateOf<DailyEntryEntity?>(null) }
    var loaded by remember { mutableStateOf(false) }
    val conflicts by container.repository.readinessConflicts.collectAsStateWithLifecycle(initialValue = emptyList())
    var selectedConflict by rememberSaveable { mutableStateOf<String?>(null) }
    var hideConflicts by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(conflicts.isEmpty()) {
        base = container.repository.dailyEntryByDate(LocalDate.now().toString())
        loaded = true
    }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        val conflict = conflicts.firstOrNull { it.date == selectedConflict } ?: conflicts.firstOrNull()
        if (conflict != null && !hideConflicts) {
            Column(
                modifier = Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text("Recovery edits on ${conflict.date}", style = MaterialTheme.typography.titleLarge)
                for (value in conflict.readinessConflictValues()) {
                    Text("${value.label} · Device ${value.local ?: "No value"} · Account ${value.server ?: "No value"}")
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TextButton(onClick = {
                        container.appScope.launch {
                            container.repository.resolveReadinessConflict(conflict, ReadinessChoice.LOCAL)
                        }
                    }) { Text("Keep device values") }
                    TextButton(onClick = {
                        container.appScope.launch {
                            container.repository.resolveReadinessConflict(conflict, ReadinessChoice.SERVER)
                        }
                    }) { Text("Keep account values") }
                }
                TextButton(onClick = { hideConflicts = true }) { Text("Review later") }
                if (conflicts.size > 1) {
                    TextButton(onClick = {
                        selectedConflict = conflicts[(conflicts.indexOf(conflict) + 1) % conflicts.size].date
                    }) { Text("Next conflicting day") }
                }
            }
        } else if (!loaded) {
            PixelLoadingBox(message = "Loading daily metrics…")
        } else {
            DailyFormContent(
                base = base,
                onSave = { entry ->
                    container.appScope.launch {
                        container.repository.saveManualDailyEntry(entry, base)
                    }
                    onDismiss()
                },
            )
        }
    }
}

@Composable
private fun DailyFormContent(
    base: DailyEntryEntity?,
    onSave: (DailyEntryEntity) -> Unit,
) {
    val today = remember { LocalDate.now() }

    var rhrText by rememberSaveable(base?.date) { mutableStateOf(base?.restingHr?.toString().orEmpty()) }
    var hrvText by rememberSaveable(base?.date) { mutableStateOf(base?.hrvMs.toFieldText()) }
    var sleepText by rememberSaveable(base?.date) { mutableStateOf(base?.sleepMinutes?.toString().orEmpty()) }
    var note by rememberSaveable(base?.date) { mutableStateOf(base?.note.orEmpty()) }

    // Unanswered sliders start at 5, but require an explicit choice to save it.
    var exhaustion by rememberSaveable(base?.date) { mutableStateOf(base?.exhaustionLevel ?: SLIDER_DEFAULT) }
    var exhaustionTouched by rememberSaveable(base?.date) { mutableStateOf(false) }
    var soreness by rememberSaveable(base?.date) { mutableStateOf(base?.muscleSoreness ?: SLIDER_DEFAULT) }
    var sorenessTouched by rememberSaveable(base?.date) { mutableStateOf(false) }
    var stress by rememberSaveable(base?.date) { mutableStateOf(base?.stressLevel ?: SLIDER_DEFAULT) }
    var stressTouched by rememberSaveable(base?.date) { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp)
            .padding(bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Column {
            Text(
                "Daily recovery",
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                Format.relativeDay(today),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }

        // ---- Resting heart rate ----
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionTitle(
                "Resting heart rate",
                trailing = {
                    if (base?.sourceRhr == "hc") SourceBadge()
                },
            )
            OutlinedTextField(
                value = rhrText,
                onValueChange = { rhrText = it.filter(Char::isDigit).take(3) },
                label = { Text("Beats per minute") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
        }

        // ---- HRV ----
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionTitle(
                "Heart-rate variability",
                trailing = {
                    if (base?.sourceHrv == "hc") SourceBadge()
                },
            )
            OutlinedTextField(
                value = hrvText,
                onValueChange = { hrvText = sanitizeDecimal(it).take(5) },
                label = { Text("RMSSD (ms)") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
        }

        // ---- Sleep ----
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionTitle(
                "Sleep",
                trailing = {
                    if (base?.sourceSleep == "hc") SourceBadge()
                },
            )
            OutlinedTextField(
                value = sleepText,
                onValueChange = { sleepText = it.filter(Char::isDigit).take(4) },
                label = { Text("Total minutes") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            val deep = base?.deepMinutes
            val rem = base?.remMinutes
            if (deep != null || rem != null) {
                Text(
                    buildString {
                        append("Deep ${deep ?: 0} min · REM ${rem ?: 0} min")
                        if (base?.sourceSleep == "hc") append(" (Health Connect)")
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }

        // ---- How do you feel? ----
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            SectionTitle("How do you feel?")
            Spacer(Modifier.height(4.dp))
            SliderQuestion("Exhaustion", exhaustion, answered = exhaustionTouched || base?.exhaustionLevel != null, onConfirm = { exhaustionTouched = true }) {
                exhaustion = it
                exhaustionTouched = true
            }
            SliderQuestion("Muscle soreness", soreness, answered = sorenessTouched || base?.muscleSoreness != null, onConfirm = { sorenessTouched = true }) {
                soreness = it
                sorenessTouched = true
            }
            SliderQuestion("Stress", stress, answered = stressTouched || base?.stressLevel != null, onConfirm = { stressTouched = true }) {
                stress = it
                stressTouched = true
            }
        }

        // ---- Note ----
        OutlinedTextField(
            value = note,
            onValueChange = { note = it },
            label = { Text("Note (optional)") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )

        Button(
            enabled = rhrText != base?.restingHr?.toString().orEmpty() ||
                hrvText != base?.hrvMs.toFieldText() ||
                sleepText != base?.sleepMinutes?.toString().orEmpty() ||
                note != base?.note.orEmpty() || exhaustionTouched || sorenessTouched || stressTouched,
            onClick = {
                val existing = base
                val entry = existing ?: DailyEntryEntity(
                    date = today.toString(),
                    restingHr = null,
                    hrvMs = null,
                    sleepMinutes = null,
                    deepMinutes = null,
                    remMinutes = null,
                    lightMinutes = null,
                    exhaustionLevel = null,
                    muscleSoreness = null,
                    stressLevel = null,
                    note = null,
                    sourceRhr = null,
                    sourceHrv = null,
                    sourceSleep = null,
                    updatedAt = System.currentTimeMillis(),
                    score = null,
                    state = null,
                    confidence = null,
                    componentScoresJson = null,
                )
                onSave(
                    entry.copy(
                        // Blank field = keep the stored value; on a fresh
                        // row (existing == null) that resolves to null.
                        restingHr = rhrText.toIntOrNull() ?: existing?.restingHr,
                        hrvMs = hrvText.toDoubleOrNull() ?: existing?.hrvMs,
                        sleepMinutes = sleepText.toIntOrNull() ?: existing?.sleepMinutes,
                        exhaustionLevel = if (exhaustionTouched) exhaustion else existing?.exhaustionLevel,
                        muscleSoreness = if (sorenessTouched) soreness else existing?.muscleSoreness,
                        stressLevel = if (stressTouched) stress else existing?.stressLevel,
                        note = note.trim().ifBlank { null },
                    ),
                )
            },
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text("Save")
        }

        Text(
            "Values sync to your account when signed in.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

@Composable
private fun SourceBadge() {
    InfoChip(
        text = "Health Connect",
        container = MaterialTheme.colorScheme.secondaryContainer,
        contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
    )
}

@Composable
private fun SliderQuestion(
    label: String,
    value: Int,
    answered: Boolean,
    onConfirm: () -> Unit,
    onChange: (Int) -> Unit,
) {
    Column {
        if (!answered) TextButton(onClick = onConfirm) { Text("Use $value / 10 for $label") }
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(label, style = MaterialTheme.typography.titleSmall)
            Text(
                if (answered) "$value / 10" else "Not answered",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.primary,
            )
        }
        Slider(
            value = value.toFloat(),
            onValueChange = { onChange(it.roundToInt().coerceIn(1, 10)) },
            valueRange = 1f..10f,
            steps = 9,
        )
    }
}

/** Renders 63.0 as "63" and keeps real fractions as typed decimals. */
private fun Double?.toFieldText(): String = when {
    this == null -> ""
    this % 1.0 == 0.0 -> toLong().toString()
    else -> toString()
}

/** Digits plus a single decimal point; everything else is dropped. */
private fun sanitizeDecimal(input: String): String {
    val cleaned = input.filter { it.isDigit() || it == '.' }
    val firstDot = cleaned.indexOf('.')
    if (firstDot == -1) return cleaned
    return cleaned.substring(0, firstDot + 1) +
        cleaned.substring(firstDot + 1).filter { it != '.' }
}
