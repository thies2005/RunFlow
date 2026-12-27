package com.runflow2.app.widget

import android.content.Context
import androidx.core.content.edit

enum class TssSportFilter(val wire: String, val label: String, val shortLabel: String) {
    ALL("ALL", "All Combined", "All"),
    RUN("RUN", "Running", "Run"),
    BIKE("BIKE", "Cycling", "Bike"),
    SWIM("SWIM", "Swimming", "Swim");

    fun next(): TssSportFilter = entries[(ordinal + 1) % entries.size]

    companion object {
        fun fromWire(value: String?): TssSportFilter =
            entries.firstOrNull { it.wire.equals(value, ignoreCase = true) } ?: ALL
    }
}

enum class FormWidgetMode(val wire: String, val label: String, val shortLabel: String, val analyticsSection: String) {
    OVERALL("OVERALL", "Overall Form", "Overall", "form"),
    RUN("RUN", "Run Form", "Run", "volume"),
    BIKE("BIKE", "Bike Form", "Bike", "cycling"),
    RECOVERY("RECOVERY", "Recovery Form", "Recovery", "recovery");

    fun next(): FormWidgetMode = entries[(ordinal + 1) % entries.size]

    companion object {
        fun fromWire(value: String?): FormWidgetMode =
            entries.firstOrNull { it.wire.equals(value, ignoreCase = true) } ?: OVERALL
    }
}

enum class PerfLoadMode(val wire: String, val label: String, val shortLabel: String, val analyticsSection: String) {
    OVERALL("OVERALL", "All Sports", "All", "form"),
    RUN("RUN", "Running", "Run", "volume"),
    BIKE("BIKE", "Cycling", "Bike", "cycling");

    fun next(): PerfLoadMode = entries[(ordinal + 1) % entries.size]

    companion object {
        fun fromWire(value: String?): PerfLoadMode =
            entries.firstOrNull { it.wire.equals(value, ignoreCase = true) } ?: OVERALL
    }
}

enum class WidgetColorStyle(val wire: String, val label: String, val description: String) {
    PIXEL_DYNAMIC("PIXEL_DYNAMIC", "Pixel Dynamic", "Matches wallpaper & system light/dark"),
    RUNFLOW_BRAND("RUNFLOW_BRAND", "RunFlow Theme", "Uses your in-app RunFlow color theme");

    companion object {
        fun fromWire(value: String?): WidgetColorStyle =
            entries.firstOrNull { it.wire.equals(value, ignoreCase = true) } ?: PIXEL_DYNAMIC
    }
}

data class WidgetConfig(
    val tssSport: TssSportFilter = TssSportFilter.ALL,
    val formMode: FormWidgetMode = FormWidgetMode.OVERALL,
    val perfLoadMode: PerfLoadMode = PerfLoadMode.OVERALL,
    val agendaSport: TssSportFilter = TssSportFilter.ALL,
    val agendaShowRest: Boolean = true,
    val agendaDays: Int = 10,
    val colorStyle: WidgetColorStyle = WidgetColorStyle.PIXEL_DYNAMIC,
)

object WidgetPrefs {
    private const val PREFS_NAME = "runflow_home_widgets"

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun load(context: Context, appWidgetId: Int): WidgetConfig {
        val p = prefs(context)
        val prefix = "w_${appWidgetId}_"
        return WidgetConfig(
            tssSport = TssSportFilter.fromWire(p.getString("${prefix}tss_sport", null)),
            formMode = FormWidgetMode.fromWire(p.getString("${prefix}form_mode", null)),
            perfLoadMode = PerfLoadMode.fromWire(p.getString("${prefix}perf_load_mode", null)),
            agendaSport = TssSportFilter.fromWire(p.getString("${prefix}agenda_sport", null)),
            agendaShowRest = p.getBoolean("${prefix}agenda_rest", true),
            agendaDays = p.getInt("${prefix}agenda_days", 10).coerceIn(7, 14),
            colorStyle = WidgetColorStyle.fromWire(p.getString("${prefix}color_style", null)),
        )
    }

    fun save(context: Context, appWidgetId: Int, config: WidgetConfig) {
        val prefix = "w_${appWidgetId}_"
        prefs(context).edit {
            putString("${prefix}tss_sport", config.tssSport.wire)
            putString("${prefix}form_mode", config.formMode.wire)
            putString("${prefix}perf_load_mode", config.perfLoadMode.wire)
            putString("${prefix}agenda_sport", config.agendaSport.wire)
            putBoolean("${prefix}agenda_rest", config.agendaShowRest)
            putInt("${prefix}agenda_days", config.agendaDays)
            putString("${prefix}color_style", config.colorStyle.wire)
        }
    }

    fun updateTssSport(context: Context, appWidgetId: Int, sport: TssSportFilter) {
        save(context, appWidgetId, load(context, appWidgetId).copy(tssSport = sport))
    }

    fun updateFormMode(context: Context, appWidgetId: Int, mode: FormWidgetMode) {
        save(context, appWidgetId, load(context, appWidgetId).copy(formMode = mode))
    }

    fun updatePerfLoadMode(context: Context, appWidgetId: Int, mode: PerfLoadMode) {
        save(context, appWidgetId, load(context, appWidgetId).copy(perfLoadMode = mode))
    }

    // Restore broadcasts arrive separately for each provider, but share one ID space.
    // Keep originals displaced by an earlier provider until their callback arrives.
    private val displaced = mutableMapOf<Int, WidgetConfig>()

    fun restore(context: Context, oldIds: IntArray, newIds: IntArray) {
        if (oldIds.size != newIds.size) return
        val originals = oldIds.map { id ->
            displaced.remove(id) ?: load(context, id).also { delete(context, id) }
        }
        newIds.forEachIndexed { index, id ->
            if (id !in oldIds) displaced[id] = load(context, id)
            save(context, id, originals[index])
        }
    }

    fun delete(context: Context, appWidgetId: Int) {
        displaced.remove(appWidgetId)
        val prefix = "w_${appWidgetId}_"
        prefs(context).edit {
            remove("${prefix}tss_sport")
            remove("${prefix}form_mode")
            remove("${prefix}perf_load_mode")
            remove("${prefix}agenda_sport")
            remove("${prefix}agenda_rest")
            remove("${prefix}agenda_days")
            remove("${prefix}color_style")
        }
    }

    fun lastRenderedDarkMode(context: Context): Boolean? {
        val p = prefs(context)
        return if (p.contains("last_dark_mode")) p.getBoolean("last_dark_mode", false) else null
    }

    fun recordRenderedDarkMode(context: Context, isDark: Boolean) {
        prefs(context).edit { putBoolean("last_dark_mode", isDark) }
    }
}
