package dev.mains.android.core

import java.io.IOException
import java.time.Instant
import kotlinx.serialization.json.*

internal enum class Source(val wire: String) {
  MESSAGE("artifact"), INPUT("tool-input"), OUTPUT("tool-output"), PLAN("plan"), DIFF("turn-diff")
}
internal data class Reference(val source: Source, val id: Long)
internal data class Slice(val text: String, val total: Int, val next: Int?) {
  fun validate(offset: Int): Int {
    val length = text.codePointCount(0, text.length)
    if (offset < 0 || total < offset || length > total - offset) throw IOException()
    val end = offset + length
    if (end == total && next != null || end < total && (length == 0 || next != end)) throw IOException()
    return length
  }

  companion object {
    fun parse(data: JsonObject, offset: Int): Slice {
      val text = data.string("text") ?: throw IOException()
      val total = data["totalChars"]?.jsonPrimitive?.intOrNull ?: throw IOException()
      val next = data["nextOffset"]?.jsonPrimitive?.intOrNull
      if (data["offset"]?.jsonPrimitive?.intOrNull != offset) throw IOException()
      return Slice(text, total, next).also { it.validate(offset) }
    }
  }
}

internal data class ToolCall(
  val id: Long, val name: String, val status: String, val detail: String = "",
  val input: String = "", val output: String = "", val error: String = "",
  val diff: String = "", val durationMs: Long? = null,
  val deferredInput: Reference? = null, val deferredOutput: Reference? = null,
  val toolId: String? = null, val progress: String = "", val time: Long = 0, val background: Boolean = false,
) {
  val active get() = status == "running" || status == "queued"
  val failed get() = status == "failed" || status == "error"
  val added = diff.lineSequence().count { it.startsWith("+") && !it.startsWith("+++") }
  val removed = diff.lineSequence().count { it.startsWith("-") && !it.startsWith("---") }
}

internal fun JsonObject.timestamp(field: String): Long? {
  val value = (this[field] as? JsonObject)?.string("\$date") ?: string(field) ?: return null
  return runCatching { Instant.parse(value).toEpochMilli() }.getOrNull()
}

private val pretty = Json { prettyPrint = true }
private val ansi = Regex("\u001B\\[[0-9;?]*[ -/]*[@-~]")
private fun String.clean() = take(32_768).replace(ansi, "")
private fun JsonObject?.firstString(vararg keys: String) =
  keys.firstNotNullOfOrNull { this?.string(it)?.takeIf(String::isNotBlank) }.orEmpty()

private fun JsonElement?.preview(): String {
  if (this == null || this == JsonNull || (this as? JsonObject)?.flag("\$undefined") == true) return ""
  if (this is JsonPrimitive) return content.clean()
  if (this is JsonObject && string("type") in listOf("mains/deferred-tool-output", "mains/deferred-plan"))
    return string("preview").orEmpty().clean()
  return pretty.encodeToString(JsonElement.serializer(), this).clean()
}

private fun diff(input: JsonObject?, result: JsonObject?): String {
  val patch = (result?.get("structuredPatch") as? JsonArray).orEmpty().flatMap { hunk ->
    ((hunk as? JsonObject)?.get("lines") as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
  }
  if (patch.isNotEmpty()) return patch.joinToString("\n").clean()
  val raw = input.firstString("patch", "_raw", "input")
  if (raw.contains("*** Update File:") || raw.startsWith("*** Begin Patch") || raw.startsWith("diff --git")) return raw.clean()
  val old = input.firstString("old_string", "oldString", "oldText")
  val new = input.firstString("new_string", "newString", "newText")
  return buildList {
    if (old.isNotEmpty()) addAll(old.lines().map { "- " + it })
    if (new.isNotEmpty()) addAll(new.lines().map { "+ " + it })
  }.joinToString("\n").clean()
}

internal fun JsonObject.sensitiveTool(input: JsonObject?, output: JsonObject?): Boolean {
  // Never expose a secret answer, default or deferred output in the raw
  // inspector, even when a provider returns the full interaction in history.
  fun sensitive(data: JsonObject?): Boolean {
    if (data == null) return false
    if (data.flag("isSecret") || (data["questions"] as? JsonArray).orEmpty().any {
        (it as? JsonObject)?.flag("isSecret") == true
      }) return true
    return "requestedSchema" in data && parseForm(data["requestedSchema"]).fields.any { it.secret }
  }
  return sensitive(input) || sensitive(output) || (this["metadata"] as? JsonObject)?.flag("isSecret") == true
}

internal fun toolCall(row: JsonObject): ToolCall? {
  val id = (row["id"] as? JsonPrimitive)?.longOrNull ?: return null
  val name = row.string("toolName")?.take(140) ?: return null
  val raw = row.string("status") ?: return null
  val task = row.backgroundTaskState(id)
  val background = task != null
  val status = when (task) {
    null -> raw
    AgentState.WORKING -> "running"
    AgentState.IDLE -> "queued"
    AgentState.DONE -> "done"
    AgentState.FAILED -> "error"
    AgentState.STOPPED -> "canceled"
  }
  val time = row.timestamp("createdAt") ?: 0
  val input = row["input"].unwrapped()
  val output = row["output"].unwrapped()
  if (row.sensitiveTool(input, output))
    return ToolCall(id, name, status, time = time, background = background)
  val command = name.lowercase() in setOf("bash", "shell", "terminal", "exec_command", "command_execution")
  val path = input.firstString("file_path", "filePath", "path", "filename", "file")
  val detail = if (path.isNotEmpty()) safeName(path) else
    input.firstString("description", "command", "cmd", "pattern", "query", "url", "_title", "title", "name", "preview")
  val inputText = if (command) input.firstString("command", "cmd") else ""
  val outputText = output.firstString("stdout", "content", "text")
  val stderr = output.firstString("stderr")
  val started = row.timestamp("startedAt")
  val end = row.timestamp("endedAt")
  val duration = if (started != null && end != null && end >= started) end - started else null
  val from = when (input?.string("type")) {
    "mains/deferred-tool-output" -> Reference(Source.INPUT, id)
    "mains/deferred-plan" -> Reference(Source.PLAN, id)
    else -> null
  }
  val to = if (output?.string("type") == "mains/deferred-tool-output") Reference(Source.OUTPUT, id) else null
  return ToolCall(id, name, status, detail.take(300).replace('\n', ' '),
    inputText.ifBlank { row["input"].preview() }.clean(),
    outputText.ifBlank { row["output"].preview() }.clean(),
    listOfNotNull(row.string("error"), stderr).filter(String::isNotBlank).distinct().joinToString("\n").clean(),
    diff(input, output), duration, from, to, row.string("toolId"), time = time, background = background)
}
