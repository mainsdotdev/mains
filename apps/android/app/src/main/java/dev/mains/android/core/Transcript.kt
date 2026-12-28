package dev.mains.android.core

import java.io.IOException
import kotlinx.serialization.json.*

internal data class Message(val fromUser: Boolean, val text: String, val id: String, val live: Boolean = false,
  val files: List<FileInfo> = emptyList(), val tools: List<ToolCall> = emptyList(), val deferred: Reference? = null,
  val proposal: Proposal? = null, val artifactId: Long? = null, val changes: TurnChanges? = null, val agentCount: Int = 0,
  val skills: List<ContextItem> = emptyList(), val endpoint: TurnEndpoint? = null, val handoffFrom: TurnEndpoint? = null,
)

internal fun JsonObject.hasDeferredMessage() = flag("mobileContentDeferred") || this["mobileContentDeferred"] is JsonObject

internal fun JsonObject.foreground() = isForegroundSource() && !isThought(null)

internal fun messages(
  artifacts: JsonArray, runId: String, tools: JsonArray = JsonArray(emptyList()), latest: Boolean = true,
  turns: JsonArray = JsonArray(emptyList()),
): List<Message> = historyWindow(artifacts, runId, tools, latest, turns).messages

internal fun historyWindow(
  artifacts: JsonArray, runId: String, tools: JsonArray = JsonArray(emptyList()), latest: Boolean = true,
  turns: JsonArray = JsonArray(emptyList()), partial: Boolean = !latest,
): HistoryWindow {
  val projection = AgentProjection(tools, artifacts)
  val agents = AgentWindow(projection.items, partial, historical = !latest)
  val turnIndex = TurnIndex(runId, turns)
  val providers = HandoffTurns(runId, turns)
  data class Entry(val time: Long, val index: Long, val row: Message, val turn: Long?)
  fun entry(source: JsonObject, index: Long, message: Message): Entry {
    val time = source.timestamp("createdAt") ?: 0
    return Entry(time, index, message, turnIndex.resolve(source["metadata"] as? JsonObject, time))
  }
  val rows = linkedMapOf<String, Entry>()
  val questions = if (latest) latestQuestions(artifacts) else null
  for ((index, value) in artifacts.withIndex()) {
    val row = value.jsonObject
    if (row.string("runId") != runId) throw IOException()
    val kind = row.string("kind")
    if (kind != "user-prompt" && kind != "report" && kind != "result" && kind != "command_result") continue
    val metadata = row["metadata"] as? JsonObject
    if (metadata?.foreground() == false) continue
    val files = if (kind == "user-prompt") metadata?.files().orEmpty() else emptyList()
    val text = row.string("content").orEmpty()
    val proposal = questions?.takeIf { it.id == row.positiveId("id") }
    if (text.isBlank() && files.isEmpty() && proposal == null) continue
    val stream = metadata?.string("streamId")?.takeIf { it.isNotBlank() }
    val artifact = (row["id"] as? JsonPrimitive)?.contentOrNull
    val id = when {
      stream != null -> "stream:" + stream
      artifact != null -> "artifact:" + artifact
      else -> "row:" + index
    }
    val number = artifact?.toLongOrNull()
    val deferred = if (number != null && metadata?.hasDeferredMessage() == true)
      Reference(Source.MESSAGE, number) else null
    val skills = if (kind == "user-prompt") (metadata?.get("skills") as? JsonArray)?.contextItems(history = true).orEmpty()
      else emptyList()
    val message = Message(kind == "user-prompt", text, id, files = files, deferred = deferred,
      proposal = proposal, artifactId = number, skills = skills)
    val item = entry(row, number ?: index.toLong(), message)
    rows[id] = item.copy(row = providers.attribute(message, metadata, item.turn))
  }
  for (value in tools) {
    val row = value.jsonObject
    if (row.string("runId")?.let { it != runId } == true) throw IOException()
    val root = row.positiveId("id")
    if (root in projection.rootIds) {
      if (row === projection.first && root != null) {
        val key = "agents:$root"
        rows[key] = entry(row, root, Message(false, "", key, agentCount = agents.items.size))
      }
      continue
    }
    if (row["parentToolCallId"] is JsonPrimitive && row["parentToolCallId"] != JsonNull || (row["metadata"] as? JsonObject)?.foreground() == false) continue
    val plan = planProposal(row)
    if (plan != null) {
      val id = "plan:" + plan.id
      rows[id] = entry(row, plan.id,
        Message(false, "", id, proposal = plan.copy(latest = latest)))
      continue
    }
    val call = toolCall(row) ?: continue
    val id = "tool:" + call.id
    rows[id] = entry(row, call.id, Message(false, "", id, tools = listOf(call)))
  }
  val sorted = rows.values.sortedWith(compareBy({ it.time }, { it.row.tools.isNotEmpty() }, { it.index }))
  val activity = if (latest) PromptActivity.read(artifacts, turns) else PromptActivity()
  val window = sorted.takeLast(400)
  val cutoff = window.lastOrNull()?.time ?: return HistoryWindow(emptyList(), agents, activity = activity)
  val anchors = mutableMapOf<Long, String>()
  for (entry in window) {
    if (!entry.row.fromUser && entry.turn != null) anchors[entry.turn] = entry.row.id
  }
  val result = mutableListOf<Message>()
  for ((_, _, row, turn) in window) {
    val changes = if (turn != null && anchors[turn] == row.id) turnIndex.changes(turn, latest, cutoff) else null
    val last = result.lastOrNull()
    if (row.tools.isNotEmpty() && last != null && last.tools.isNotEmpty() && last.tools.size < 24 && last.changes == null) {
      result[result.lastIndex] = last.copy(tools = last.tools + row.tools, changes = changes)
    } else result.add(if (changes == null) row else row.copy(changes = changes))
  }
  return HistoryWindow(result, agents, forks = replyForks(runId, result, artifacts, turns, latest), activity = activity)
}

// Each instance belongs to one selection. The server pushes cumulative text, then
// persists the same stream under an artifact ID. Use the stream key in both paths.
internal class Transcript(val runId: String) {
  private var stored = emptyList<Message>()
  val saved get() = stored
  private var acceptedPrompt: Message? = null

  fun acknowledgeStart(command: Command) {
    require(command.destination != null)
    acceptedPrompt = Message(true, command.text, "accepted:" + command.id, files = command.files, skills = command.skills)
  }

  private val streams = linkedMapOf<String, Message>()
  private val settled = linkedSetOf<String>()
  private val progress = mutableMapOf<String, ToolProgress>()
  private val children = AgentStreams()
  val agents get() = children.window
  private val thinking = Thinking(::settle)
  private val dates = mutableMapOf<String, Long>()
  val thought get() = thinking.label
  val rows get() = if (agents.historical) displayTools(stored, emptyMap(), null) else
    listOfNotNull(acceptedPrompt) + displayTools(stored, progress, dates.values.maxOrNull()) + streams.values

  fun replace(history: List<Message>, window: AgentWindow? = null, activity: PromptActivity? = null) {
    if (activity != null) thinking.replace(activity)
    if (window?.historical == true) retireStreams()
    if (window != null) children.replace(window, progress)
    if (history.any { it.fromUser }) acceptedPrompt = null
    stored = history
    for (row in stored) {
      if (row.id.startsWith("stream:")) {
        streams.remove(row.id)
        dates.remove(row.id)
        settle(row.id)
      }
    }
  }

  private fun settle(id: String) {
    settled.add(id)
    if (settled.size > 512) settled.remove(settled.first())
  }

  fun retireChildren() {
    children.retire()
    progress.entries.removeAll { it.value.child }
  }

  fun retireStreams() {
    retireChildren()
    streams.clear()
    dates.clear()
    progress.clear()
    thinking.clear()
  }

  fun finish() {
    thinking.clear()
    progress.values.forEach { it.stream?.let { stream -> settle("progress:$stream") } }
    progress.clear()
    children.finish()
    streams.replaceAll { id, row -> settle(id); row.copy(live = false) }
  }

  fun accept(payload: JsonObject, allowThoughts: Boolean = true): Boolean {
    if (payload.string("runId") != runId) return false
    val event = payload["event"] as? JsonObject ?: return false
    if (event.string("type") != "artifact") return false
    val meta = event["metadata"] as? JsonObject ?: return false
    if (agents.historical || meta.flag("isSecret")) return false
    if (event.string("kind") == "tool_progress" && meta.string("source") == "codex_mcp_progress") {
      val call = meta.string("toolCallId") ?: return false
      val text = event.string("content").orEmpty().take(200)
      val stream = event.string("streamId")
      if (stream != null && "progress:$stream" in settled) return false
      if (text.isBlank()) {
        if (stream != null) settle("progress:$stream")
        if (progress[call]?.stream == stream) progress.remove(call)
      } else if (progress.size < 64 || call in progress) progress[call] = ToolProgress(stream, text, !meta.foreground())
      children.refresh(progress)
      return true
    }
    val time = (payload["ts"] as? JsonPrimitive)?.longOrNull ?: 0L
    if (meta.isThought(event.string("kind"))) {
      if (!allowThoughts || !meta.isForegroundSource()) return false
      val key = event.string("streamId")?.takeIf { it.isNotBlank() } ?: return false
      val id = "stream:$key"
      if (id in settled) return false
      thinking.accept(id, event, meta, time)
      return true
    }
    if (!meta.foreground()) return children.accept(payload, event, meta, progress)
    if (event.string("kind") != "report") return false
    if (meta.string("source") !in setOf("agent_message_streaming", "assistant.message_delta")) return false
    val stream = event.string("streamId")?.takeIf { it.isNotBlank() } ?: return false
    val id = "stream:" + stream
    if (id in settled || stored.any { it.id == id }) return false
    val text = event.string("content") ?: return false
    val live = meta["streaming"] != JsonPrimitive(false)
    if (!live) settle(id)
    if (text.isEmpty()) {
      dates.remove(id)
      return streams.remove(id) != null
    }
    thinking.clear()
    if (streams.size >= 8 && id !in streams) {
      val oldest = streams.keys.first()
      streams.remove(oldest)
      dates.remove(oldest)
    }
    dates.putIfAbsent(id, if (time > 0) time else Long.MAX_VALUE)
    streams[id] = Message(false, text.take(65536), id, live)
    return true
  }
}
