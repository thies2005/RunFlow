package com.runflow2.app.core.export

import android.content.Context
import com.runflow2.app.core.util.Format
import com.runflow2.app.data.db.GoalEntity
import com.runflow2.app.data.db.WorkoutEntity
import com.runflow2.app.data.repo.date
import com.runflow2.app.data.repo.type
import java.io.File

/**
 * Builds the CSV export of a plan's workouts — same columns and metric
 * values as the web export engine (`/api/mobile/v1/goals/[id]/export?format=csv`):
 * Date, Day, Type, Description, Distance (km), Duration, Pace, Phase,
 * Intensity Zone. Pure Kotlin so the row mapping is unit-testable.
 */
class PlanCsvExporter {

    companion object {
        private val FORMULA_LEADING = Regex("^[\\s\\u0000-\\u001F]*[=+\\-@\\t\\r]")

        /** Neutralizes CSV formula injection and quotes text cells when needed (RF-35). */
        fun csvCell(value: String, alwaysQuote: Boolean = false): String {
            val safe = if (FORMULA_LEADING.containsMatchIn(value)) "'$value" else value
            val needsQuoting = alwaysQuote ||
                safe.contains('"') ||
                safe.contains(',') ||
                safe.contains('\n') ||
                safe.contains('\r')
            return if (needsQuoting) {
                "\"${safe.replace("\"", "\"\"")}\""
            } else {
                safe
            }
        }

        fun fileName(goal: GoalEntity): String {
            val slug = goal.raceType
                .lowercase()
                .replace(Regex("[^a-z0-9_-]"), "-")
                .trim('-')
                .take(40)
                .ifBlank { "training" }
            return "runflow-$slug-plan.csv"
        }
    }

    fun build(workouts: List<WorkoutEntity>): String {
        val headers = listOf("Date", "Day", "Type", "Description", "Distance (km)", "Duration", "Pace", "Phase", "Intensity Zone")
        val lines = mutableListOf(headers.joinToString(","))
        for (w in workouts.sortedBy { it.scheduledDate }) {
            // server-pulled rows carry the raw web enum in workoutType;
            // device-generated rows keep it in webWorkoutType (RIDE collapsed
            // from LONG_RIDE etc.) — prefer it so the CSV matches the web
            val rawType = w.webWorkoutType?.takeIf { it.isNotBlank() } ?: w.workoutType
            val row = listOf(
                csvCell(w.date().toString()),
                csvCell(Format.dayShort(w.date().dayOfWeek)),
                csvCell(rawType.replace('_', ' ')),
                csvCell(displayTitle(w), alwaysQuote = true),
                w.targetDistanceKm?.let { String.format(java.util.Locale.ENGLISH, "%.1f", it) } ?: "-",
                w.targetDurationSec?.let { Format.duration(it) } ?: "-",
                w.targetPaceSecPerKm?.let { Format.pace(it.toDouble()) } ?: "-",
                csvCell(w.phase.replace('_', ' ')),
                "", // intensity zone: not stored locally
            )
            lines += row.joinToString(",")
        }
        return lines.joinToString("\n")
    }

    private fun displayTitle(w: WorkoutEntity): String =
        w.customName?.takeIf { it.isNotBlank() } ?: w.description
}

/** Writes the plan CSV into `cache/exports/` (same naming as the PDF export). */
fun exportCsvToCache(context: Context, goal: GoalEntity, workouts: List<WorkoutEntity>, workspaceStorageKey: String? = null): File {
    val dir = exportDirectory(context, workspaceStorageKey)
    val file = File(dir, PlanCsvExporter.fileName(goal))
    require(file.canonicalPath.startsWith(dir.canonicalPath + File.separator)) {
        "Export path escapes cache directory"
    }
    file.writeText(PlanCsvExporter().build(workouts), Charsets.UTF_8)
    return file
}
