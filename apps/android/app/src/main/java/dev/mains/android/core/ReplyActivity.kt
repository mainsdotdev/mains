package dev.mains.android.core

import kotlinx.serialization.json.*

internal fun JsonObject.isForegroundSource() =
  !flag("isFromSubagent") && !flag("voice") && !flag("isSecret") && anchor("agentId") == null &&
    anchor("parentToolCallId") == null && anchor("parentToolUseId") == null && string("source") != "voice_narration"

internal fun JsonObject.isThought(kind: String?) = kind == "thinking" || string("kind") == "thinking" ||
  string("source") in setOf("agent_thinking_streaming", "assistant.reasoning_delta")

internal data class Thought(val label: String, val time: Long, val turn: Long?)

private val heading = Regex("^#+\\s*")
private fun preview(value: String): String {
  val tail = value.takeLast(4096).trimStart { it.isLowSurrogate() }
  val line = tail.lineSequence().lastOrNull { it.isNotBlank() }?.trim()?.replaceFirst(heading, "").orEmpty()
  if (line.isBlank()) return ""
  val text = Markdown.excerpt(line)
  return if (text.codePointCount(0, text.length) <= 240) text else text.substring(0, text.offsetByCodePoints(0, 240)) + "…"
}

internal data class PromptActivity(
  val prompt: Long? = null, val time: Long = 0, val turn: Long? = null, val saved: Thought? = null,
  val lastReport: Long? = null, val savedStream: String? = null,
) {
  fun current(item: Thought) = if (turn != null && item.turn != null) turn == item.turn
    else item.time == 0L || item.time >= time

  companion object {
    fun read(artifacts: JsonArray, turns: JsonArray): PromptActivity {
      val prompt = artifacts.lastOrNull {
        it.jsonObject.string("kind") == "user-prompt" &&
          (it.jsonObject["metadata"] as? JsonObject)?.isForegroundSource() != false
      }?.jsonObject
      val scope = PromptActivity(prompt?.positiveId("id"), prompt?.timestamp("createdAt") ?: 0,
        (prompt?.get("metadata") as? JsonObject)?.positiveId("turnId") ?: (turns.lastOrNull() as? JsonObject)?.positiveId("id"))
      for (value in artifacts.asReversed()) {
        val row = value.jsonObject
        if (row === prompt) break
        val meta = row["metadata"] as? JsonObject ?: JsonObject(emptyMap())
        if (!meta.isForegroundSource()) continue
        val kind = row.string("kind")
        val body = row.string("content") ?: continue
        val source = when {
          meta.isThought(kind) -> body
          kind == "log" && (body.startsWith("[thinking] ") || body.startsWith("[reasoning] ")) -> body.substringAfter(' ')
          kind == "report" && body.isNotBlank() -> {
            val time = row.timestamp("createdAt") ?: 0
            val turn = meta.positiveId("turnId")
            if (scope.current(Thought("", time, turn))) return scope.copy(lastReport = time)
            continue
          }
          else -> continue
        }
        val item = Thought(preview(source), row.timestamp("createdAt") ?: 0, meta.positiveId("turnId"))
        if (scope.current(item) && item.label.isNotBlank()) return scope.copy(saved = item, savedStream = meta.string("streamId"))
      }
      return scope
    }
  }
}

// Keep only short display labels, never the raw reasoning stream or a history message.
internal class Thinking(private val settle: (String) -> Unit) {
  private val live = linkedMapOf<String, Thought>()
  private var scope = PromptActivity()
  private var suppressSaved = false
  val label get() = live.values.lastOrNull(scope::current)?.label ?: scope.saved?.label?.takeUnless { suppressSaved }

  fun replace(next: PromptActivity) {
    if (scope.prompt != next.prompt) {
      suppressSaved = false
      live.entries.removeAll { !next.current(it.value) || it.value.time == 0L && it.value.turn == null && scope.prompt != null }
    }
    next.savedStream?.let { stream ->
      live.remove("stream:$stream")
      settle("stream:$stream")
    }
    if (next.lastReport != null) live.entries.removeAll { (id, item) ->
      val retired = item.time > 0L && item.time < next.lastReport && next.current(item)
      if (retired) settle(id)
      retired
    }
    scope = next
  }

  fun accept(id: String, event: JsonObject, meta: JsonObject, time: Long) {
    live.remove(id)
    val text = preview(event.string("content").orEmpty())
    if (text.isBlank() || meta["streaming"] == JsonPrimitive(false)) {
      suppressSaved = true
      settle(id)
    } else {
      live[id] = Thought(text, time, meta.positiveId("turnId"))
      if (live.size > 4) live.remove(live.keys.first())
    }
  }

  fun clear() {
    live.keys.forEach(settle)
    live.clear()
    suppressSaved = true
    scope = scope.copy(saved = null)
  }
}

// Later foreground output can retire a stale tool preview, but never write that
// inference back to saved history. Keep the trailing parallel batch intact.
internal fun displayTools(rows: List<Message>, progress: Map<String, ToolProgress>, latestStream: Long?): List<Message> {
  var output = false
  val reversed = rows.asReversed().map { row ->
    if (row.tools.isEmpty()) {
      if (row.agentCount == 0) output = true
      row
    } else row.copy(tools = row.tools.asReversed().map { call ->
      val detail = progress[call.toolId]?.takeUnless { it.child }
      when {
        !call.active -> { output = true; call }
        detail != null -> call.copy(progress = detail.text)
        call.background -> call
        output || latestStream != null && latestStream > call.time -> call.copy(status = "done")
        else -> call
      }
    }.asReversed())
  }
  return reversed.asReversed()
}

internal val Message.reply get() = !fromUser && text.isNotBlank() && tools.isEmpty() && proposal == null && agentCount == 0

internal val ToolCall.completed get() = status in setOf("done", "completed", "succeeded", "success")

internal data class WorkSummary(val key: String, val hidden: Set<String>, val replies: Int, val calls: Int)

// Keep the original message IDs for scrolling, search, diff and fork anchors.
internal fun workSummaries(rows: List<Message>): List<WorkSummary> = buildList {
  var start = 0
  for (end in 0..rows.size) {
    if (end < rows.size && !rows[end].fromUser) continue
    val turn = rows.subList(start, end)
    start = end + 1
    val last = turn.indexOfLast { it.reply }
    if (last <= 0) continue
    val previous = turn.take(last).filter { row ->
      row.changes == null && (row.reply || row.tools.isNotEmpty() && row.tools.all { it.completed })
    }
    val replies = previous.count { it.reply }
    if (previous.isNotEmpty()) add(WorkSummary(turn.first().id, previous.mapTo(mutableSetOf()) { it.id },
      replies, previous.sumOf { it.tools.size }))
  }
}
