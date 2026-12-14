package com.runflow2.app.core.util

import java.security.MessageDigest
import java.time.Instant
import java.util.Locale

data class DiagnosticsInfo(
    val version: String,
    val serverOrigin: String,
    val accountId: String?,
    val accountName: String?,
    val syncStatus: String?,
    val pending: Int,
    val failed: Int,
    val failedItems: List<String> = emptyList(),
)

/** Redact credentials in both log messages and stack traces before exporting them. */
internal fun redactDiagnostics(value: String): String {
    var text = value
    text = text.replace(Regex("""(?im)(authorization\s*[:=]\s*)[^\r\n]+"""), "$1[REDACTED]")
    text = text.replace(Regex("""(?i)\bBearer\s+[^\s,;"']+"""), "Bearer [REDACTED]")
    text = text.replace(Regex("""(?i)\bBasic\s+[A-Za-z0-9+/]{8,}={0,2}\b"""), "Basic [REDACTED]")
    text = text.replace(Regex("""\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b"""), "[REDACTED_JWT]")
    text = text.replace(Regex("""\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"""), "[REDACTED_EMAIL]")
    val key = "(?:authorization|access[_-]?token|refresh[_-]?token|api[_-]?key|password|client[_-]?secret|code)"
    text = text.replace(Regex("""(?i)(["']?$key["']?\s*[:=]\s*)"[^"]*""""), "$1[REDACTED]")
    text = text.replace(Regex("""(?i)(["']?$key["']?\s*[:=]\s*)'[^']*'"""), "$1[REDACTED]")
    text = text.replace(Regex("""(?i)(["']?$key["']?\s*[:=]\s*)([^\s,;&"'}]+)"""), "$1[REDACTED]")
    return text
}

private fun hashAccountId(accountId: String?): String {
    val trimmed = accountId?.trim()?.takeIf { it.isNotEmpty() } ?: return "unknown"
    val digest = MessageDigest.getInstance("SHA-256").digest(trimmed.toByteArray(Charsets.UTF_8))
    return "sha256:" + digest.take(6).joinToString("") { "%02x".format(Locale.US, it.toInt() and 0xff) }
}

fun formatDiagnostics(info: DiagnosticsInfo, entries: List<LogEntry>): String {
    val stacks = linkedMapOf<String, Int>()
    val report = buildString {
        appendLine("RunFlow diagnostics")
        appendLine("Version: ${info.version}")
        appendLine("Server: ${info.serverOrigin}")
        appendLine("Account ID: ${hashAccountId(info.accountId)}")
        appendLine("Sync: ${info.syncStatus ?: "unknown"}")
        appendLine("Queue: ${info.pending} pending, ${info.failed} failed")
        if (info.failedItems.isNotEmpty()) {
            appendLine("Failed queue items (${info.failedItems.size}):")
            info.failedItems.forEach { appendLine("  - $it") }
        }
        appendLine("Events (${entries.size}, oldest first):")
        entries.sortedBy { it.at }.forEach { entry ->
            val level = when (entry.level) { Level.ERROR -> "ERROR"; Level.WARN -> "WARN"; Level.INFO -> "INFO"; else -> "DEBUG" }
            append("${Instant.ofEpochMilli(entry.at)} $level ${entry.tag}: ${entry.message}")
            entry.error?.let { error ->
                val redacted = redactDiagnostics(error)
                val id = stacks.getOrPut(redacted) { stacks.size + 1 }
                append(" [stack $id]")
            }
            appendLine()
        }
        stacks.forEach { (stack, id) ->
            appendLine("\nStack $id:")
            appendLine(stack)
        }
    }
    return redactDiagnostics(report)
}
