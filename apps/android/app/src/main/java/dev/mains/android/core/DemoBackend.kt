package dev.mains.android.core

import dev.mains.android.R
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.serialization.json.*

// Exercise the same stream → history transition as a paired computer without network access.
internal class DemoBackend(
  private val scope: CoroutineScope, private val asset: (String) -> ByteArray = { throw Refused() },
  private val text: (Int) -> String,
) : Backend {
  override val events = Channel<Push>(64)
  private val agents = DemoSubagents(text)
  private val answers = mutableMapOf<String, Job>()
  private val spaces = listOf(
    Space("studio", "Codex", "codex", Mode.CHAT, null),
    Space("writing", "Claude Code", "claude_code", Mode.WORK, null),
  )
  private val projects = listOf(
    Option("istanbul", text(R.string.istanbul), icon = "icon:globe|green"),
    Option("studio", text(R.string.demo_studio), icon = "icon:heart|amber"),
    Option("ideas", text(R.string.demo_ideas), icon = "icon:telescope|violet"),
  )
  private val codeProject = CodeProject("app", "Mains", "main", icon = "icon:mains|olive")
  private val workspaces = mutableListOf(
    Workspace("mains", "Mains", codeProject, branch = "main", baseBranch = "main", pathExists = true),
    Workspace("search", text(R.string.demo_search_workspace), codeProject, branch = "feature/search",
      baseBranch = "main", pathExists = true, worktree = true),
    Workspace("notes", text(R.string.demo_docs_workspace), CodeProject("docs", "Docs", "main", icon = "icon:notebook|violet"),
      branch = "docs/getting-started", baseBranch = "main", pathExists = true),
  )
  private val chats = mutableListOf(
    Chat("journal", text(R.string.history_demo), "codex", Mode.CHAT, "studio", pinned = true),
    Chat("outputs", text(R.string.output_demo), "codex", Mode.CHAT, "studio", pinned = true),
    Chat("rich", text(R.string.demo_tools), "codex", Mode.CHAT, "studio", pinned = true),
    Chat("workshop", text(R.string.demo_decisions), "codex", Mode.CHAT, "studio", pinned = true, status = "running"),
    Chat("math", text(R.string.demo_math), "codex", Mode.CHAT, "studio", pinned = true, status = "running"),
    Chat("agents", text(R.string.agent_demo), "codex", Mode.CHAT, "studio", pinned = true),
    Chat("design", text(R.string.design_chat), "codex", Mode.CHAT, "studio", pinned = true),
    Chat("trip", text(R.string.trip_chat), "claude_code", Mode.CHAT, "writing", project = "istanbul"),
    Chat("goal", text(R.string.goal_demo), "codex", Mode.WORK, "studio", model = "codex", pinned = true),
    Chat("work", text(R.string.brief), "claude_code", Mode.WORK, "writing"),
    Chat("code", text(R.string.code_chat), "codex", Mode.CODE, "studio", project = "mains"),
  ).apply {
    val now = System.currentTimeMillis()
    indices.forEach { index -> this[index] = this[index].copy(updated = now - (index * 120 + 2) * 60_000L) }
  }
  private val goals = mutableMapOf<String, GoalSummary>()
  private var revision = 0L
  private val history = mutableMapOf<String, MutableList<Message>>()
  private fun seed(id: String, question: Int, answer: Int) {
    history[id] = mutableListOf(Message(true, text(question), "q"), Message(false, text(answer), "a"))
  }
  private val media = linkedMapOf<Pair<String, String>, String>()

  private val samples by lazy {
    val markdown = text(R.string.output_example).encodeToByteArray()
    fun sample(id: Long, name: String, mime: String, type: String, data: ByteArray) =
      RunOutput("outputs", id, name, mime, data.size.toLong(), "demo-$id", type) to data
    mapOf(
      sample(1, "launch-brief.pdf", "application/pdf", "native", asset("iphone-launch-brief.pdf")),
      sample(2, "cover.jpg", "image/jpeg", "image", asset("atlas-clouds.jpg")),
      sample(3, "review.md", "text/markdown", "markdown", markdown),
    )
  }

  private val atlas by lazy { DemoAtlas(samples, asset, text) }
  override suspend fun atlasRead(action: AtlasRead, input: JsonObject) =
    withContext(Dispatchers.IO) { atlas.read(action, input) }
  override suspend fun atlasWrite(change: AtlasChange) = withContext(Dispatchers.IO) { atlas.write(change) }

  override suspend fun outputs(runId: String, offset: Int) = withContext(Dispatchers.IO) {
    OutputPage(if (runId == "outputs" && offset == 0) samples.keys.toList() else emptyList())
  }

  override suspend fun outputChunk(file: RunOutput, offset: Int): JsonObject {
    val bytes = samples[file] ?: throw Refused()
    val end = minOf(bytes.size, offset + OUTPUT_CHUNK)
    return buildJsonObject {
      put("version", file.version)
      put("byteSize", bytes.size)
      put("offset", offset)
      if (end < bytes.size) put("nextOffset", end)
      put("base64", java.util.Base64.getEncoder().encodeToString(bytes.copyOfRange(offset, end)))
    }
  }

  override suspend fun document(runId: String, info: FileInfo) = read(runId, requireNotNull(info.attachmentId))
  override suspend fun image(runId: String, id: String, side: Int) = read(runId, id)

  private suspend fun read(runId: String, id: String): ByteArray {
    val data = media[runId to id] ?: throw Refused()
    return withContext(Dispatchers.Default) { java.util.Base64.getDecoder().decode(data) }
  }

  private var request: ToolApproval? = ToolApproval(
    ApprovalKey("math", "demo", "demo-1"), "Bash", buildJsonObject {
      put("command", "python3 -c 'print(1 / 3)'")
      put("cwd", "~/Mains")
    }, text(R.string.demo_math_review), System.currentTimeMillis() + 300_000, false, false, false,
  )

  private fun workshop(id: String, label: Int, prompt: Prompt) = ToolApproval(
    ApprovalKey("workshop", id, "demo-" + id), "Mains", JsonObject(emptyMap()), text(label),
    System.currentTimeMillis() + 300_000, false, false, false, prompt,
  )
  private var step: ToolApproval? = workshop("topics", R.string.demo_topics, Prompt.Question(listOf(
    Choice(text(R.string.demo_topic_one), description = text(R.string.demo_topic_desc)),
    Choice(text(R.string.demo_topic_two), description = text(R.string.demo_topic_desc_two)),
  ), multiple = true, other = true, secret = false))

  private fun form() = parseForm(buildJsonObject {
    put("type", "object")
    putJsonArray("required") { add("name"); add("size"); add("place") }
    putJsonObject("properties") {
      putJsonObject("name") { put("type", "string"); put("title", text(R.string.demo_event_name)); put("minLength", 2) }
      putJsonObject("size") {
        put("type", "integer"); put("title", text(R.string.demo_size))
        put("default", 8); put("minimum", 2); put("maximum", 30)
      }
      putJsonObject("place") {
        put("type", "string"); put("title", text(R.string.demo_place)); put("default", "office")
        putJsonArray("enum") { add("office"); add("online") }
        putJsonArray("enumNames") { add(text(R.string.demo_office)); add(text(R.string.demo_remote)) }
      }
      putJsonObject("reading") { put("type", "boolean"); put("title", text(R.string.demo_material)) }
    }
  })

  override suspend fun approvals(runId: String?) = listOfNotNull(request, step).filter { runId == null || it.key.run == runId }

  override suspend fun respond(command: ApprovalCommand) {
    when (command.key) {
      request?.key -> {
        request = null
        val result = if (command.decision == Decision.DENY) R.string.demo_denied else R.string.demo_allowed
        history.getValue("math").add(Message(false, text(result), "decision"))
        status("math", "succeeded")
      }
      step?.key -> {
        val rows = history.getValue("workshop")
        if (command.decision == Decision.DENY) {
          step = null
          rows.add(Message(false, text(R.string.demo_skipped), "skip"))
          status("workshop", "succeeded")
        } else if (command.key.request == "topics") {
          step = workshop("details", R.string.demo_details, form())
          events.trySend(Push("runs:toolApprovalRequest", buildJsonObject { put("runId", "workshop") }))
        } else {
          step = null
          val questions = Questions(10, listOf(
            Question(text(R.string.demo_length), listOf(text(R.string.demo_short), text(R.string.demo_long))),
            Question(text(R.string.demo_format), listOf(text(R.string.demo_talk), text(R.string.demo_team))),
          ))
          rows.add(Message(false, text(R.string.demo_last), "artifact:10", proposal = questions))
          status("workshop", "succeeded")
        }
      }
      else -> throw Refused()
    }
    events.trySend(Push("runs:toolApprovalResolved", buildJsonObject {
      put("requestId", command.key.request)
      put("approvalToken", command.key.token)
    }))
  }

  override suspend fun decide(command: RunDecision): JsonElement {
    val receipt = command.receipt
    if (receipt.run != "workshop" || command.checking) throw Refused()
    val rows = history.getValue("workshop")
    val index = rows.indexOfFirst { row -> row.proposal?.let(receipt::matches) == true }
    if (index == -1) throw Refused()
    val result = when (val item = rows[index].proposal) {
      is Questions -> {
        rows[index] = rows[index].copy(proposal = null)
        (command.payload["answers"] as? JsonArray)?.let { values ->
          rows.add(Message(true, values.joinToString(" · ") { it.stringValue().orEmpty() }, "answer"))
        }
        rows.add(Message(false, text(R.string.demo_preview), "preview"))
        rows.add(Message(false, "", "plan:11", proposal = Plan(11, text(R.string.demo_plan_text), PlanStatus.PENDING, false)))
        buildJsonObject { put("accepted", true) }
      }
      is Plan -> {
        if (item.status != PlanStatus.PENDING) throw Refused()
        val apply = receipt.action == RunAction.APPLY
        rows[index] = rows[index].copy(proposal = item.copy(status = if (apply) PlanStatus.APPLIED else PlanStatus.DISMISSED))
        rows.add(Message(false, text(if (apply) R.string.demo_applied else R.string.demo_dismissed), "result"))
        buildJsonObject { put("status", if (apply) "applied" else "dismissed") }
      }
      null -> throw Refused()
    }
    events.trySend(Push("runs:eventPersisted", buildJsonObject { put("runId", receipt.run) }))
    return result
  }

  init {
    seed("workshop", R.string.demo_event, R.string.demo_intro)
    val math = buildString {
      appendLine("## " + text(R.string.demo_math_h))
      appendLine(text(R.string.demo_math_a) + " \\(f(x)\\) " + text(R.string.demo_math_b))
      appendLine("\\[ A = \\int_a^b f(x)\\,dx \\]")
      appendLine(text(R.string.demo_math_c).replace("{curve}", "\$y = x^2\$"))
      appendLine("\$\$\\int_0^1 x^2\\,dx = \\left[\\frac{x^3}{3}\\right]_0^1 = \\frac{1}{3}\$\$")
      append("**" + text(R.string.demo_math_d) + "**")
    }
    history["math"] = mutableListOf(Message(true, text(R.string.demo_math_q), "q"), Message(false, math, "a"))
    val sample = buildString {
      appendLine("## " + text(R.string.demo_tools_heading))
      appendLine(text(R.string.demo_tools_lead))
      appendLine()
      appendLine("~~~kotlin")
      appendLine("val query = input.trim()")
      appendLine("val results = chats.filter {")
      appendLine("    it.title.contains(query, true)")
      appendLine("}")
      appendLine("~~~")
      appendLine()
      appendLine("**" + text(R.string.demo_tools_check) + "**")
      appendLine()
      appendLine("| " + text(R.string.tool_input) + " | " + text(R.string.tool_output) + " |")
      appendLine("| --- | --- |")
      appendLine("| " + text(R.string.demo_tools_a) + " | " + text(R.string.demo_tools_c) + " |")
      appendLine("| " + text(R.string.demo_tools_b) + " | " + text(R.string.demo_tools_d) + " |")
      appendLine()
      append("> " + text(R.string.demo_tools_note))
    }
    history["rich"] = mutableListOf(
      Message(true, text(R.string.demo_tools_question), "prompt"),
      Message(false, text(R.string.demo_step), "step"),
      Message(false, "", "tools", tools = listOf(
        ToolCall(1, "Edit", "done", "Search.kt", diff = "- val query = input\n+ val query = input.trim()", durationMs = 172),
        ToolCall(2, "Bash", "done", "./gradlew test", input = "./gradlew test",
          output = "SearchTest > blankQuery PASSED\nSearchTest > twoWords PASSED\n\nBUILD SUCCESSFUL", durationMs = 2480),
      )),
      Message(false, sample, "reply"),
    )
    history["outputs"] = mutableListOf(
      Message(true, text(R.string.output_question), "q"),
      Message(false, text(R.string.output_step), "step"),
      Message(false, "", "tools", tools = listOf(
        ToolCall(1, "Read", "done", "launch-brief.pdf", durationMs = 198),
        ToolCall(2, "Write", "done", "review.md", input = text(R.string.output_example), durationMs = 327),
      )),
      Message(false, text(R.string.output_answer), "answer"),
    )
    seed("design", R.string.design_question, R.string.design_answer)
    seed("trip", R.string.trip_question, R.string.trip_answer)
    seed("work", R.string.brief_question, R.string.brief_summary)
    seed("goal", R.string.goal_demo_prompt, R.string.goal_demo_answer)
    goals["goal"] = GoalSummary(text(R.string.goal_demo_prompt), "paused", 26438, 74, nextRevision())
    val notes = listOf(R.string.history_demo_one, R.string.history_demo_two, R.string.history_demo_three, R.string.history_demo_four)
    history["journal"] = mutableListOf<Message>().apply {
      for (day in 1..28) {
        add(Message(true, text(R.string.history_demo_question).format(day), "question:$day"))
        add(Message(false, text(R.string.history_demo_reply).format(day, text(notes[(day - 1) % notes.size])), "note:$day"))
      }
    }
    history["agents"] = mutableListOf(
      Message(true, text(R.string.agent_demo_prompt), "q"),
      Message(false, "", "agents:1", agentCount = 2),
      Message(false, text(R.string.agent_demo_reply), "a"),
    )
    history["code"] = mutableListOf(
      Message(true, text(R.string.diff_demo_prompt), "q"),
      Message(false, text(R.string.diff_demo_reply), "a", changes = DemoDiff.summary),
    )
  }

  override suspend fun directory(viewed: String?): Directory {
    approvals(null).filter { it.expires <= System.currentTimeMillis() }.forEach {
      respond(ApprovalCommand(it.key, Decision.DENY))
    }
    return Directory("demo", spaces, chats.toList(),
      workspaces.sortedWith(workspaceOrder), projects, true, planDecisions = true,
      organization = true, codePins = true, workspaceManagement = true, idleFork = true, claudeMessageFork = true, handoff = true,
      goalSummary = true, goalControls = true)
  }
  private val applied = mutableSetOf<String>()

  override suspend fun manage(request: WorkspaceChange) {
    if (request.id in applied) return
    val index = workspaces.indexOfFirst { it.id == request.workspaceId }
    if (index < 0 || request.account != "demo") throw Refused()
    val row = workspaces[index]
    val change = request.args[1].jsonObject
    if (row.replica) throw Refused()
    when (request.action) {
      WorkspaceAction.PIN, WorkspaceAction.UNPIN ->
        workspaces[index] = row.copy(pinnedAt = if (change.flag("pinned")) System.currentTimeMillis() else null)
      WorkspaceAction.ARCHIVE, WorkspaceAction.DELETE -> {
        if (chats.any { it.mode == Mode.CODE && it.project == row.id && it.active }) throw Refused()
        workspaces.removeAt(index)
      }
      WorkspaceAction.RENAME -> {
        val name = change.required("branch")
        if (!row.canRename || change.string("expectedBranch") != row.branch ||
          workspaces.any { it.project == row.project && it.branch == name }) throw Refused()
        workspaces[index] = row.copy(branch = name)
      }
      WorkspaceAction.WORKTREE -> {
        val project = row.project ?: throw Refused()
        val name = "worktree-" + request.id.take(6)
        workspaces.add(Workspace(request.id, name, project, branch = name, baseBranch = project.defaultBranch,
          pathExists = true, worktree = true, updated = System.currentTimeMillis()))
      }
    }
    applied.add(request.id)
    events.trySend(Push("workspace:changed", buildJsonObject { put("workspaceId", row.id) }))
  }

  override suspend fun contexts(scope: ContextScope, commands: Boolean): List<ContextItem> = buildJsonArray {
    fun item(name: String, title: String, description: Int, group: String) = addJsonObject {
      put("name", name)
      put("displayName", title)
      put("description", text(description))
      put("scope", group)
    }
    if (commands) {
      item("review", "", R.string.ctx_review_detail, "command")
      item("compact", "", R.string.ctx_compact, "command")
    } else {
      item("github", "GitHub", R.string.ctx_github, "plugin")
      item("figma", "Figma", R.string.ctx_figma, "plugin")
      item("code-review", text(R.string.ctx_review), R.string.ctx_review_detail, "user")
      item("summary", text(R.string.ctx_summary), R.string.ctx_compact, "user")
    }
  }.contextItems(commands)

  private fun nextRevision() = (++revision).toString(16).padStart(64, '0')

  private fun setGoal(id: String, goal: GoalSummary?) {
    if (goal == null) goals.remove(id) else goals[id] = goal
    events.trySend(Push("providers:mobileGoalChanged", buildJsonObject { put("runId", id) }))
  }

  override suspend fun goalSummary(run: String) = goals[run]?.takeIf {
    chats.any { chat -> chat.id == run && chat.provider == "codex" }
  }

  override suspend fun changeGoal(request: GoalChange) {
    if (request.id in applied) return
    val current = goalSummary(request.run) ?: throw Refused()
    if (current.revision != request.revision || !current.allows(request.action)) throw Refused()
    val updated = when (request.action) {
      GoalAction.EDIT -> current.copy(objective = requireNotNull(request.objective), truncated = false)
      GoalAction.PAUSE -> current.copy(status = "paused")
      GoalAction.RESUME -> current.copy(status = "active")
      GoalAction.CLEAR -> null
    }
    applied.add(request.id)
    setGoal(request.run, updated?.copy(revision = nextRevision()))
  }

  private fun beginGoal(command: Command, id: String) {
    val objective = command.text.trim()
    if (command.provider != "codex" || command.settings?.config?.flag("goalMode") != true ||
      objective.isEmpty() || goals[id]?.status?.let { it != "complete" } == true) return
    val truncated = objective.goalLength() > GOAL_LIMIT
    val summary = if (truncated) objective.substring(0, objective.offsetByCodePoints(0, GOAL_LIMIT)) else objective
    setGoal(id, GoalSummary(summary, "active", revision = nextRevision(), truncated = truncated))
  }

  override suspend fun handoffTargets(chat: Chat, directory: Directory) =
    spaces.filter { it.provider != chat.provider && !chat.active }

  override suspend fun change(request: ChatChange) {
    if (request.id in applied) return
    val i = chats.indexOfFirst { it.id == request.chat.id }
    if (request.account != "demo" || i < 0 || chats[i].readOnly) throw Refused()
    val item = chats[i]
    when (request.action) {
      ChatAction.HANDOFF -> {
        val target = request.target ?: throw Refused()
        if (!item.sameTarget(request.chat) || target !in handoffTargets(item, directory(item.id))) throw Refused()
        goals.remove(item.id)
        history[item.id]?.replaceAll { row -> row.copy(endpoint = row.endpoint ?: TurnEndpoint(item.provider, item.model)) }
        chats[i] = item.copy(provider = target.provider, spaceId = target.id, settings = null,
          model = models(target.provider).first().id, previousProviders = (item.previousProviders + item.provider).distinct())
      }
      ChatAction.PIN, ChatAction.UNPIN -> chats[i] = item.copy(pinned = request.action == ChatAction.PIN)
      ChatAction.RENAME -> chats[i] = item.copy(title = request.name)
      ChatAction.MOVE -> {
        if (item.mode == Mode.CODE || request.collectionId != null && projects.none { it.id == request.collectionId }) throw Refused()
        chats[i] = item.copy(project = request.collectionId)
      }
      ChatAction.DELETE, ChatAction.ARCHIVE -> {
        if (item.active) throw Refused()
        chats.removeAt(i)
        goals.remove(item.id)
        if (request.action == ChatAction.DELETE) {
          history.remove(item.id)
          answers.remove(item.id)?.cancel()
          media.keys.removeAll { it.first == item.id }
          if (this.request?.key?.run == item.id) this.request = null
          if (step?.key?.run == item.id) step = null
        }
      }
    }
    applied.add(request.id)
    events.trySend(Push("runs:updated", buildJsonObject { put("runId", item.id) }))
  }

  override suspend fun search(account: String, query: String, cursor: SearchCursor?): SearchPage {
    if (account != "demo") throw Refused()
    val matches = directory(null).localHits(query, history).map { hit ->
      val index = if (hit.id in journals) history[hit.id]?.indexOfFirst { it.id == hit.localKey } ?: -1 else -1
      if (index < 0) hit else hit.copy(cursor = journalKey(index))
    }
    val offset = cursor?.let { key -> matches.indexOfFirst { it.id == key.runId } + 1 } ?: 0
    val page = matches.drop(offset).take(SEARCH_SIZE)
    return SearchPage(page, if (offset + page.size < matches.size) SearchCursor(0, 0, page.last().id) else null)
  }

  override suspend fun history(id: String) = history[id].orEmpty().toList()

  private fun journalKey(index: Int) = MessageCursor(index + 1L, 1_700_000_000_000L + index)

  // Small overlapping windows make both edges easy to try on a phone.
  private fun journal(rows: List<Message>, request: HistoryRequest): HistoryWindow {
    val anchors = rows.indices.filter { rows[it].fromUser }
    fun seek(key: MessageCursor?) = anchors.indexOfFirst { key != null && journalKey(it) >= key }
      .takeIf { it >= 0 } ?: anchors.size
    val at = seek(request.cursor)
    val first = when (request.direction) {
      HistoryDirection.LATEST -> (anchors.size - 4).coerceAtLeast(0)
      HistoryDirection.OLDER -> (at - 4).coerceAtLeast(0)
      HistoryDirection.NEWER -> (minOf(at + 4, anchors.size) - 12).coerceAtLeast(0)
      HistoryDirection.REFRESH -> maxOf(at, seek(request.end) - 12)
    }
    val start = anchors.getOrNull(first) ?: rows.size
    val end = when (request.direction) {
      HistoryDirection.LATEST -> null
      HistoryDirection.OLDER -> anchors.getOrNull(first + 12)?.let(::journalKey)
      HistoryDirection.NEWER -> anchors.getOrNull(at + 4)?.let(::journalKey)
      HistoryDirection.REFRESH -> request.end
    }
    val stop = if (end == null) rows.size else rows.indices.firstOrNull { journalKey(it) >= end } ?: rows.size
    val bounds = HistoryBounds(journalKey(start), end, rows.indices.lastOrNull()?.let(::journalKey), start > 0, stop < rows.size)
    return HistoryWindow(rows.subList(minOf(start, stop), stop), bounds = bounds)
  }

  private val journals = mutableSetOf("journal")
  private val forkReceipts = mutableMapOf<String, JsonObject>()

  private fun Message.isReply() = !fromUser && !live && text.isNotBlank() && tools.isEmpty() && proposal == null

  override suspend fun window(id: String, request: HistoryRequest): HistoryWindow {
    val rows = history(id)
    val page = when (id) {
      in journals -> journal(rows, request)
      "agents" -> HistoryWindow(rows, agents.agents().copy(historical = request.search, partial = request.search))
      else -> super.window(id, request)
    }
    val targets = page.messages.filter { it.isReply() && it.id != "step" && it.endpoint == null }.associate { row ->
      row.id to ReplyFork(codex = row.id, claude = rows.indexOf(row) + 1L)
    }
    return page.copy(forks = targets)
  }

  // Only the offline sample owns its history. Real branches are created on the computer.
  override suspend fun fork(command: ForkCommand): JsonElement {
    forkReceipts[command.id]?.let { return it }
    val source = chats.firstOrNull { it.canFork && command.source.sameTarget(it) } ?: throw Refused()
    if (command.account != "demo") throw Refused()
    val rows = history(source.id)
    val through = when (val anchor = command.anchor) {
      is ForkAnchor.Codex -> rows.indexOfFirst { it.id == anchor.turnId && it.isReply() }
      is ForkAnchor.Claude -> rows.indices.firstOrNull { it + 1L == anchor.artifactId && rows[it].isReply() } ?: throw Refused()
      ForkAnchor.Whole -> rows.lastIndex
    }
    if (through < 0) throw Refused()
    val child = "fork:" + command.id
    val title = text(R.string.fork_demo).format(source.title)
    chats.add(0, source.copy(id = child, title = title, pinned = false, status = "succeeded", updated = System.currentTimeMillis()))
    history[child] = rows.take(through + 1).filter { it.fromUser || it.isReply() }.mapTo(mutableListOf()) {
      Message(it.fromUser, it.text, it.id, skills = it.skills, endpoint = it.endpoint, handoffFrom = it.handoffFrom)
    }
    if (source.id in journals) journals.add(child)
    return buildJsonObject {
      put("sourceRunId", source.id)
      put("runId", child)
    }.also { forkReceipts[command.id] = it }
  }

  override suspend fun content(runId: String, ref: Reference, offset: Int): Slice {
    if (ref.source != Source.DIFF || history[runId]?.none { it.changes?.turnId == ref.id } != false) throw Refused()
    return DemoDiff.read(offset)
  }
  override suspend fun models(provider: String) = if (provider == "codex")
    listOf(Option("codex", "Codex", default = true, levels = listOf("low", "medium", "high", "xhigh"), fast = true),
      Option("mini", "Codex Mini", levels = listOf("low", "medium", "high")))
  else listOf(Option("sonnet", "Sonnet", default = true, levels = listOf("low", "medium", "high")),
    Option("opus", "Opus", levels = listOf("low", "medium", "high", "xhigh", "max"), fast = true))

  override suspend fun codexPermissions(root: String?) = buildJsonObject {
    put("profilesSupported", true)
    put("requiresNamedProfile", false)
    putJsonArray("profiles") { addJsonObject { put("id", "review"); put("allowed", true) } }
    putJsonArray("allowedSandboxModes") { add("read-only"); add("workspace-write") }
  }

  override suspend fun save(change: SettingsChange): ComposerSettings {
    val i = chats.indexOfFirst { change.chat.sameTarget(it) }
    if (i < 0) throw Refused()
    chats[i] = chats[i].copy(settings = change.settings, model = change.settings.model.ifBlank { null })
    return change.settings
  }

  override suspend fun cards(provider: String) = listOf(
    Card(text(R.string.calendar), text(R.string.brief), text(R.string.brief_summary), text(R.string.brief_question)),
    Card("GitHub", text(R.string.code_chat), text(R.string.code_summary), text(R.string.code_question)),
    Card(text(R.string.notes), text(R.string.trip_chat), text(R.string.trip_summary), text(R.string.trip_question)),
  )

  private fun status(id: String, status: String) {
    val index = chats.indexOfFirst { it.id == id }
    chats[index] = chats[index].copy(status = status, updated = System.currentTimeMillis())
    events.trySend(Push("runs:statusChanged", buildJsonObject {
      put("runId", id)
      put("status", status)
    }))
  }

  override suspend fun perform(command: Command): String {
    val id = command.chat?.id ?: command.id
    if (command.stop) {
      approvals(id).forEach { respond(ApprovalCommand(it.key, Decision.DENY)) }
      answers.remove(id)?.cancel()
      if (id == "agents") agents.stop()
      status(id, "canceled")
      return id
    }
    if (command.steering) {
      if (chats.none { it.id == id && it.canSteer }) throw Refused()
    } else {
      chats.removeAll { it.id == id }
      chats.add(0, command.acceptedChat(id).copy(updated = System.currentTimeMillis()))
    }
    val rows = history.getOrPut(id) { mutableListOf() }
    val items = command.args.first().jsonObject["attachments"] as? JsonArray
    val files = command.files.mapIndexed { index, info ->
      if (items == null) info else {
        val fileId = command.id + "-" + index
        media[id to fileId] = items[index].jsonObject.required("data")
        while (media.size > 8) media.remove(media.keys.first())
        info.copy(attachmentId = fileId)
      }
    }
    val prior = rows.lastOrNull { it.fromUser }?.endpoint
    rows.add(Message(true, command.text, "prompt:" + command.id, files = files, skills = command.skills,
      endpoint = TurnEndpoint(command.provider, command.settings?.model), handoffFrom = prior?.takeIf { it.provider != command.provider }))
    if (command.steering) {
      events.trySend(Push("runs:eventPersisted", buildJsonObject { put("runId", id) }))
      return id
    }
    beginGoal(command, id)
    if (id == "agents" && command.text.trim() == "/agents") {
      status(id, "running")
      answers[id] = scope.launch {
        agents.replay(command.id) { events.trySend(it) }
        rows.add(Message(false, text(R.string.agent_demo_reply), "answer:" + command.id))
        answers.remove(id)
        status(id, "succeeded")
      }
      return id
    }
    val answer = text(when {
      files.isNotEmpty() -> R.string.demo_files
      command.text.contains(text(R.string.trip_question)) -> R.string.trip_answer
      command.text.contains(text(R.string.code_question)) -> R.string.code_answer
      command.text.contains(text(R.string.brief_question)) -> R.string.brief_summary
      else -> R.string.demo_reply
    })
    answers[id] = scope.launch {
      delay(300)
      events.trySend(Push("runs:ephemeralEvent", buildJsonObject {
        put("runId", id)
        putJsonObject("event") {
          put("type", "artifact")
          put("kind", "thinking")
          put("content", text(R.string.demo_thought))
          put("streamId", "thought-" + command.id)
          putJsonObject("metadata") { put("source", "agent_thinking_streaming") }
        }
      }))
      // Simulated usage changes do not invalidate an open editor. Pausing the goal
      // leaves the response stream and the independent Stop action intact.
      if (id in goals) repeat(8) {
        delay(1000)
        val goal = goals[id]
        if (goal?.status == "active") setGoal(id, goal.copy(tokensUsed = (goal.tokensUsed ?: 0) + 480,
          timeUsedSeconds = (goal.timeUsedSeconds ?: 0) + 1))
      } else delay(1300)
      var length = 0
      while (length < answer.length) {
        delay(110)
        length = (length + 4).coerceAtMost(answer.length)
        events.trySend(Push("runs:ephemeralEvent", buildJsonObject {
          put("runId", id)
          putJsonObject("event") {
            put("type", "artifact")
            put("kind", "report")
            put("content", answer.take(length))
            put("streamId", command.id)
            putJsonObject("metadata") {
              put("source", "agent_message_streaming")
              put("streaming", length != answer.length)
            }
          }
        }))
      }
      rows.add(Message(false, answer, "stream:" + command.id))
      goals[id]?.takeIf { it.status == "active" }?.let { goal ->
        setGoal(id, goal.copy(status = "complete", revision = nextRevision()))
      }
      answers.remove(id)
      status(id, "succeeded")
    }
    return id
  }

  // The in-memory computer survives lifecycle stops. Its owner cancels the demo scope on exit.
  override fun close() = Unit
}
