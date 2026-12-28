package dev.mains.android.core

import java.io.IOException
import kotlinx.serialization.json.*

internal enum class HistoryDirection { LATEST, OLDER, NEWER, REFRESH }

// Same ordering as compareHistoryCursors in packages/contracts. A tool and
// an artifact can share both a millisecond and a numeric ID.
internal data class MessageCursor(val id: Long, val timestamp: Long, val source: String = "artifact") : Comparable<MessageCursor> {
  override fun compareTo(other: MessageCursor) = compareValuesBy(this, other, { it.timestamp }, { it.source }, { it.id })
  fun after() = copy(id = id + 1)
  fun wire() = buildJsonObject {
    put("source", source)
    put("id", id)
    put("timestamp", timestamp)
  }
}

private fun JsonObject.cursor(field: String): MessageCursor? {
  val value = this[field] ?: return null
  if (value == JsonNull) return null
  val data = value as? JsonObject ?: throw IOException()
  val source = data.string("source")?.takeIf { it == "artifact" || it == "tool" } ?: throw IOException()
  val time = (data["timestamp"] as? JsonPrimitive)?.takeUnless { it.isString }?.longOrNull ?: throw IOException()
  return MessageCursor(data.positiveId("id") ?: throw IOException(), time, source)
}

internal data class ActivityRange(val start: MessageCursor, val end: MessageCursor, val omitted: Int) {
  operator fun contains(key: MessageCursor) = key >= start && key < end
}

internal data class HistoryBounds(
  val start: MessageCursor? = null, val end: MessageCursor? = null, val last: MessageCursor? = null,
  val hasOlder: Boolean = false, val hasNewer: Boolean = false, val activity: ActivityRange? = null,
)

internal data class HistoryWindow(
  val messages: List<Message>, val agents: AgentWindow = AgentWindow(), val bounds: HistoryBounds = HistoryBounds(),
  val forks: Map<String, ReplyFork> = emptyMap(), val activity: PromptActivity = PromptActivity(),
  val outputIds: List<Long> = emptyList(),
)

internal data class HistoryRequest(
  val direction: HistoryDirection, val cursor: MessageCursor? = null, val end: MessageCursor? = null,
  val search: Boolean = false, val range: ActivityRange? = null,
) {
  fun wire(runId: String) = buildJsonObject {
    put("runId", runId)
    put("direction", direction.name.lowercase())
    put("profile", "mobile")
    put("deferToolOutput", true)
    if (range == null) put("conversationWindow", true)
    else putJsonObject("range") {
      put("start", range.start.wire())
      put("end", range.end.wire())
    }
    if (cursor != null) put("cursor", cursor.wire())
    if (end != null) put("end", end.wire())
  }

  fun decode(page: JsonObject, run: String): HistoryWindow {
    val artifacts = page.getValue("artifacts").jsonArray
    val tools = page["toolCalls"] as? JsonArray ?: JsonArray(emptyList())
    val start = page.cursor("start")
    val upper = page.cursor("end")
    if (start != null && upper != null && start >= upper && (artifacts.isNotEmpty() || tools.isNotEmpty())) throw IOException()
    val activity = (page["activity"] as? JsonObject)?.let {
      val a = it.cursor("start") ?: return@let null
      val b = it.cursor("end") ?: return@let null
      val count = it.positiveId("omittedCount") ?: return@let null
      if (b <= a || count > Int.MAX_VALUE) null else ActivityRange(a, b, count.toInt())
    }
    val bounds = HistoryBounds(start, upper, page.cursor("last"),
      hasOlder = page.flag("hasOlder") && start != null && (range == null || start > range.start),
      hasNewer = page.flag("hasNewer") && (range == null || upper != null && upper < range.end),
      activity = activity)
    if (range != null) return HistoryWindow(activityMessages(run, range, artifacts, tools), bounds = bounds)
    if (!search && cursor != null) {
      // A host ignoring the direction must not replace the visible window
      // with a repeated page and leave automatic paging in a loop.
      if (direction == HistoryDirection.OLDER && start != null && start >= cursor && bounds.hasOlder) throw IOException()
      if (direction == HistoryDirection.NEWER && upper != null && upper <= cursor && bounds.hasNewer) throw IOException()
    }
    val latest = !search && !bounds.hasNewer
    val outputIds = artifacts.mapNotNull {
      val item = it.jsonObject
      if (item.string("kind") in setOf("document", "image", "file", "visualization")) item.positiveId("id") else null
    }
    return historyWindow(artifacts, run, tools, latest = latest, partial = !latest || bounds.hasOlder,
      turns = page["turns"] as? JsonArray ?: JsonArray(emptyList())).copy(bounds = bounds, outputIds = outputIds)
  }
}

// A paused tail keeps its exclusive upper bound across refreshes. Moving
// through pages and resuming live follow are distinct user actions.
internal data class HistoryPosition(
  val bounds: HistoryBounds? = null, val following: Boolean = true, val frozenEnd: MessageCursor? = null,
  val loading: HistoryDirection? = null, val failed: HistoryDirection? = null,
  val landing: HistoryDirection? = null, val revision: Long = 0,
) {
  val older get() = bounds?.hasOlder == true && bounds.start != null
  val newer get() = bounds?.hasNewer == true
  val paging get() = loading != null && loading != HistoryDirection.REFRESH

  fun follow(value: Boolean): HistoryPosition {
    if (value && (newer || paging || failed != null)) return this
    return copy(following = value, frozenEnd = if (value) null else frozenEnd ?: bounds?.end ?: bounds?.last?.after())
  }

  fun request(direction: HistoryDirection, match: MessageCursor? = null): HistoryRequest? {
    if (match != null && bounds == null && direction != HistoryDirection.LATEST)
      return HistoryRequest(HistoryDirection.NEWER, match, search = true)
    return when (direction) {
      HistoryDirection.OLDER -> if (older) HistoryRequest(direction, bounds?.start, search = match != null) else null
      HistoryDirection.NEWER -> if (newer && bounds?.end != null) HistoryRequest(direction, bounds.end, search = match != null) else null
      HistoryDirection.LATEST -> HistoryRequest(direction)
      HistoryDirection.REFRESH -> when {
        bounds == null || bounds.start == null && following -> HistoryRequest(HistoryDirection.LATEST)
        !following && frozenEnd == null -> null
        else -> HistoryRequest(direction, bounds.start, frozenEnd, search = match != null)
      }
    }
  }

  fun complete(request: HistoryRequest, next: HistoryBounds): HistoryPosition {
    val refresh = request.direction == HistoryDirection.REFRESH
    val live = !request.search && !next.hasNewer && (request.direction == HistoryDirection.LATEST || refresh && following)
    return copy(bounds = next, following = live,
      frozenEnd = if (live) null else next.end ?: request.end ?: next.last?.after(),
      loading = null, failed = if (refresh && failed != HistoryDirection.REFRESH) failed else null,
      landing = if (refresh) landing else request.direction, revision = if (refresh) revision else revision + 1)
  }
}

// Range pages are independent of the conversation. A legacy host can ignore
// "range", so check each returned item against the frozen bounds here too.
private fun activityMessages(run: String, range: ActivityRange, artifacts: JsonArray, tools: JsonArray): List<Message> {
  val rows = sortedMapOf<MessageCursor, Message>()
  for (value in artifacts) {
    val row = value.jsonObject
    if (row.string("runId") != run) continue
    val id = row.positiveId("id") ?: continue
    val key = MessageCursor(id, row.timestamp("createdAt") ?: continue)
    if (key !in range) continue
    val meta = row["metadata"] as? JsonObject ?: JsonObject(emptyMap())
    if (meta.flag("isSecret")) continue
    val fromUser = row.string("kind") == "user-prompt" && meta.foreground()
    val text = if (fromUser) row.string("content").orEmpty() else row.childContent(meta) ?: continue
    val files = if (fromUser) meta.files() else emptyList()
    if (files.isEmpty() && text.isBlank()) continue
    val prefix = if (meta.foreground()) "artifact:" else "child:"
    rows[key] = Message(fromUser, text, prefix + id, files = files,
      deferred = if (meta.hasDeferredMessage()) Reference(Source.MESSAGE, id) else null, artifactId = id)
  }
  for (value in tools) {
    val row = value.jsonObject
    if (row.string("runId")?.let { it != run } == true) continue
    val id = row.positiveId("id") ?: continue
    val key = MessageCursor(id, row.timestamp("createdAt") ?: continue, "tool")
    if (key !in range) continue
    val call = toolCall(row) ?: continue
    rows[key] = Message(false, "", "tool:$id", tools = listOf(call))
  }
  val result = mutableListOf<Message>()
  for (row in rows.values) {
    val last = result.lastOrNull()
    if (row.tools.isNotEmpty() && last != null && last.tools.size in 1..23)
      result[result.lastIndex] = last.copy(tools = last.tools + row.tools)
    else result.add(row)
  }
  return result
}
