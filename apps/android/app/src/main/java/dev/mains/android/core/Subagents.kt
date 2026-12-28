package dev.mains.android.core

import kotlinx.serialization.json.*

internal data class AgentWindow(
  val items: List<Subagent> = emptyList(), val partial: Boolean = false, val historical: Boolean = false,
)
internal enum class AgentState { WORKING, IDLE, DONE, FAILED, STOPPED }

internal data class AgentRow(
  val id: String, val time: Long, val text: String = "", val tool: ToolCall? = null,
  val prompt: Boolean = false, val live: Boolean = false, val deferred: Reference? = null,
) {
  private val rank get() = if (prompt) 0 else if (tool != null) 1 else 2
  companion object {
    val order = compareBy<AgentRow>({ it.time }, { it.rank }, { it.id.substringAfter(':').toLongOrNull() }, { it.id })
  }
}

internal data class Subagent(
  val id: Long, val title: String?, val detail: String?, val state: AgentState, val depth: Int,
  val anchors: Set<String>, val prompt: String?, val rows: List<AgentRow>,
  val result: String?, val error: String?, val durationMs: Long?,
) {
  val report: String? get() {
    val text = result?.trim() ?: return null
    val last = rows.lastOrNull { !it.prompt && it.tool == null } ?: return text
    val tail = last.text.trim()
    return text.takeUnless { it == tail || last.deferred != null && tail.isNotEmpty() && it.startsWith(tail) }
  }
}

private val emptyObject = JsonObject(emptyMap())
private fun JsonObject.obj(key: String) = this[key] as? JsonObject ?: emptyObject
private fun JsonObject.field(key: String) = string(key)?.takeIf { it.isNotBlank() }
private fun JsonObject.millis(key: String) = number(key)?.toLong()
internal fun JsonObject.anchor(key: String) = (this[key] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotBlank() }
private fun JsonObject.parents() = listOfNotNull(anchor("parentToolUseId"), anchor("parentToolCallId"), anchor("agentId"))
private val legacyId = Regex("""(?i)agentId:\s*([a-z0-9_-]+)""")

internal fun JsonObject.childContent(meta: JsonObject): String? {
  if (string("kind") !in setOf("report", "result", "command_result") || meta.flag("isSecret") ||
    meta.flag("voice") || meta.string("kind") == "thinking" ||
    meta.string("source") in setOf("agent_thinking_streaming", "assistant.reasoning_delta", "voice_narration")) return null
  return field("content")
}

private fun isAgent(row: JsonObject): Boolean {
  val meta = row.obj("metadata")
  val task = meta.obj("task")
  val type = task.field("taskType")
  if (type != null && type != "local_agent") return false
  val name = row.string("toolName")?.toolKey()
  return meta.obj("subagent").isNotEmpty() || task.field("subagentType") != null || type == "local_agent" ||
    name in setOf("agent", "task", "spawnagent") || name == "sendmessage" && task.field("taskId") != null
}

internal fun JsonObject.backgroundTaskState(id: Long): AgentState? =
  if (obj("metadata").obj("task").string("taskType") == "mcp_task") Execution(this, id).state() else null

private class Execution(val row: JsonObject, val id: Long) {
  private val meta = row.obj("metadata")
  val task = meta.obj("task")
  val run = task.field("providerRunId")
  // A continued task can carry the previous provider run's result until its first update.
  val agent = meta.obj("subagent").takeUnless { run != null && it.field("providerRunId")?.let { old -> old != run } == true }
    ?: emptyObject
  val input = row["input"].unwrapped() ?: emptyObject
  val secret = row.sensitiveTool(input, row["output"].unwrapped()) || task.flag("isSecret") || agent.flag("isSecret")
  val name = row.string("toolName")?.toolKey()
  val continuation = name == "sendmessage"
  val time = row.timestamp("createdAt") ?: 0L
  val keys = listOfNotNull(
    input.field("to")?.takeIf { continuation },
    task.field("taskId") ?: agent.field("agentId") ?: agent.field("result")?.let { legacyId.find(it)?.groupValues?.get(1) },
    agent.field("agentId"),
  )

  fun state(): AgentState {
    val status = task.string("status")
    val phase = agent.string("phase")
    val call = row.string("status")
    return when {
      task.field("error") != null || status == "failed" || phase == "failed" -> AgentState.FAILED
      status == "stopped" || status == "killed" || phase == "stopped" -> AgentState.STOPPED
      task.string("phase") == "completed" || status == "completed" || phase == "completed" -> AgentState.DONE
      task.flag("ambient") || task.flag("isBackgrounded") && task["backgroundActive"] == JsonPrimitive(false) -> AgentState.IDLE
      call == "error" || call == "failed" -> AgentState.FAILED
      call == "canceled" -> AgentState.STOPPED
      call == "done" && task.isEmpty() && (name == "agent" || name == "task") -> AgentState.DONE
      else -> AgentState.WORKING
    }
  }

  fun duration(): Long? {
    val start = agent.millis("invokedAt")
    val end = agent.millis("updatedAt")
    return (task.obj("usage").millis("durationMs")
      ?: if (start != null && end != null) end - start
      else row.timestamp("endedAt")?.minus(row.timestamp("startedAt") ?: time))?.coerceAtLeast(0)
  }
}

private class AgentBuilder(val first: Execution) {
  private var latest = first
  private var run = first.run
  private var parentTask = first.task.anchor("parentTaskId")
  private var parentTool = first.row.anchor("parentToolCallId")
  val anchors = mutableSetOf<String>()
  val rows = mutableMapOf<String, AgentRow>()

  fun parent(index: Map<String, AgentBuilder>) = (index[parentTask] ?: index[parentTool])?.takeUnless { it === this }

  fun add(call: Execution) {
    anchors.addAll(call.keys)
    call.row.anchor("toolId")?.let { anchors.add(it) }
    if (call.continuation && !call.secret) call.input.field("message")?.let {
      val id = "prompt:" + call.id
      rows[id] = AgentRow(id, call.time, it, prompt = true)
    }
    val order = call.run?.let { next -> run?.let { next.compareTo(it) } } ?: 0
    if (order < 0 || order == 0 && call.id < latest.id) return
    latest = call
    run = call.run ?: run
    if ("parentTaskId" in call.task) {
      parentTask = call.task.anchor("parentTaskId")
      if (parentTask == null) parentTool = null
    }
  }

  fun build(depth: Int): Subagent {
    val type = (first.agent.field("agentType") ?: first.task.field("subagentType") ?: first.input.field("subagent_type"))
      ?.replace('_', ' ')?.replace('-', ' ')?.replaceFirstChar { it.uppercase() }
    val description = first.input.field("description") ?: first.task.field("description") ?: first.agent.field("prompt")?.substringBefore('\n')
    val preferDescription = description != null && first.name in setOf("agent", "task", "sendmessage")
    val title = if (preferDescription) description else type
    val detail = if (preferDescription) type else description
    val prompt = first.agent.field("prompt") ?: first.input.field("prompt")
    val state = latest.state()
    val error = latest.agent.field("error") ?: latest.task.field("error") ?: latest.row.field("error")?.takeIf { state == AgentState.FAILED }
    val result = latest.agent.field("result") ?: latest.task.field("summary")
    return Subagent(first.id, title.takeUnless { first.secret }, detail.takeUnless { first.secret }, state, depth, anchors,
      prompt.takeUnless { first.secret }, rows.values.sortedWith(AgentRow.order), result.takeUnless { latest.secret },
      error.takeUnless { latest.secret }, latest.duration())
  }
}

// Resolve identities once per mobile window. Never request a separate tool catalogue.
internal class AgentProjection(tools: JsonArray, artifacts: JsonArray) {
  private val roots = tools.mapNotNull {
    val row = it.jsonObject
    val id = row.positiveId("id") ?: return@mapNotNull null
    if (isAgent(row)) Execution(row, id) else null
  }.sortedWith(compareBy({ it.continuation }, { it.id }))
  val rootIds = roots.mapTo(mutableSetOf()) { it.id }
  val first = roots.minWithOrNull(compareBy({ it.time }, { it.id }))?.row
  val items: List<Subagent>

  init {
    val index = mutableMapOf<String, AgentBuilder>()
    val builders = mutableListOf<AgentBuilder>()
    for (call in roots) {
      val owner = call.keys.firstNotNullOfOrNull { index[it] } ?: AgentBuilder(call).also { builders.add(it) }
      owner.add(call)
      call.keys.forEach { index[it] = owner }
      call.row.anchor("toolId")?.let { index.putIfAbsent(it, owner) }
    }
    if (builders.isNotEmpty()) {
      for (value in tools) {
        val row = value.jsonObject
        if (row.positiveId("id") in rootIds) continue
        val owner = index[row.anchor("parentToolCallId")] ?: row.obj("metadata").parents().firstNotNullOfOrNull { index[it] } ?: continue
        val tool = toolCall(row) ?: continue
        val key = "tool:" + tool.id
        owner.rows[key] = AgentRow(key, row.timestamp("createdAt") ?: 0, tool = tool)
      }
      for (value in artifacts) {
        val row = value.jsonObject
        val meta = row.obj("metadata")
        val owner = meta.parents().firstNotNullOfOrNull { index[it] } ?: continue
        val text = row.childContent(meta) ?: continue
        val id = row.positiveId("id") ?: continue
        val key = meta.field("streamId")?.let { "stream:$it" } ?: "artifact:$id"
        val ref = if (meta.hasDeferredMessage()) Reference(Source.MESSAGE, id) else null
        owner.rows[key] = AgentRow(key, row.timestamp("createdAt") ?: 0, text, deferred = ref)
      }
    }
    val sorted = builders.sortedByDescending { it.first.id }
    val children = sorted.groupBy { it.parent(index) }
    items = buildList {
      val visited = mutableSetOf<AgentBuilder>()
      val stack = ArrayDeque<Pair<AgentBuilder, Int>>()
      for (root in children[null].orEmpty() + sorted) {
        stack.add(root to 0)
        while (stack.isNotEmpty()) {
          val (agent, depth) = stack.removeLast()
          if (!visited.add(agent)) continue
          add(agent.build(depth))
          children[agent].orEmpty().asReversed().forEach { stack.add(it to depth + 1) }
        }
      }
    }
  }
}

internal data class ToolProgress(val stream: String?, val text: String, val child: Boolean)

// Child snapshots can precede their launch row. Retain at most four complete
// cumulative frames, then reconcile by stream ID, keeping the first timestamp.
internal class AgentStreams {
  private data class Preview(val parents: List<String>, val row: AgentRow)
  private val previews = mutableMapOf<String, Preview>()
  private val dates = mutableMapOf<String, Long>()
  private val settled = linkedSetOf<String>()
  private var saved = AgentWindow()
  var window = saved
    private set

  private fun settle(key: String) {
    settled.add(key)
    if (settled.size > 512) settled.remove(settled.first())
  }

  fun replace(page: AgentWindow, progress: Map<String, ToolProgress>) {
    if (page.historical) retire()
    val retained = mutableSetOf<String>()
    saved = page.copy(items = page.items.map { agent ->
      val rows = agent.rows.map { row ->
        if (row.id.startsWith("stream:")) {
          settle(row.id)
          retained.add(row.id)
          dates[row.id] = previews.remove(row.id)?.row?.time ?: dates[row.id] ?: row.time
        }
        dates[row.id]?.let { row.copy(time = it) } ?: row
      }
      if (rows == agent.rows) agent else agent.copy(rows = rows.sortedWith(AgentRow.order))
    })
    dates.keys.retainAll(retained)
    refresh(progress)
  }

  // Terminal status may precede the persisted artifact. Freeze its preview
  // until the next history read so the sheet retains both text and position.
  fun finish() {
    previews.replaceAll { key, preview ->
      settle(key)
      preview.copy(row = preview.row.copy(live = false))
    }
    refresh(emptyMap())
  }

  fun retire() {
    previews.clear()
    window = saved
  }

  fun accept(payload: JsonObject, event: JsonObject, meta: JsonObject, progress: Map<String, ToolProgress>): Boolean {
    val id = "stream:" + (event.field("streamId") ?: return false)
    val parents = meta.parents()
    if (id in settled || id in dates || parents.isEmpty()) return false
    val text = event.childContent(meta) ?: return false
    val live = meta["streaming"] != JsonPrimitive(false)
    if (!live) settle(id)
    val time = previews[id]?.row?.time ?: payload.millis("ts") ?: System.currentTimeMillis()
    if (id !in previews && previews.size == 4) previews.remove(previews.minBy { it.value.row.time }.key)
    previews[id] = Preview(parents, AgentRow(id, time, text, live = live))
    val previous = window
    refresh(progress)
    return previous != window
  }

  fun refresh(progress: Map<String, ToolProgress>) {
    if (saved.historical || previews.isEmpty() && progress.isEmpty()) {
      window = saved
      return
    }
    val owners = previews.values.groupBy { preview ->
      preview.parents.firstNotNullOfOrNull { anchor -> saved.items.find { anchor in it.anchors }?.id }
    }
    window = saved.copy(items = saved.items.map { agent ->
      val extra = owners[agent.id].orEmpty()
      if (extra.isEmpty() && progress.isEmpty()) return@map agent
      val rows = agent.rows.map { row ->
        val tool = row.tool
        val detail = progress[tool?.toolId]
        if (detail == null || tool?.active != true) row else row.copy(tool = tool.copy(progress = detail.text))
      }
      agent.copy(rows = if (extra.isEmpty()) rows else (rows + extra.map { it.row }).sortedWith(AgentRow.order))
    })
  }
}
