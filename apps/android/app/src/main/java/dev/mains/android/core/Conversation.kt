package dev.mains.android.core

import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.async
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.serialization.json.*

internal val directoryChanges = setOf(
  "space:changed", "workspace:changed", "workspace:created", "workspace:updated",
  "workspace:deleted", "workspace:gitStateChanged", "collections:changed", "projects:changed",
  "providers:modelsUpdated", "providers:changed",
)

internal enum class Mode(val wire: String) { CODE("developer"), WORK("work"), CHAT("chat") }

internal val providerNames = mapOf(
  "codex" to "Codex", "claude_code" to "Claude Code", "cursor" to "Cursor",
  "pi" to "Pi", "opencode" to "OpenCode", "antigravity" to "Antigravity",
)

internal data class Space(val id: String, val name: String, val provider: String, val mode: Mode, val model: String?) {
  fun supports(mode: Mode) = mode == Mode.CODE || provider == "codex" || provider == "claude_code"
}

internal data class Card(val source: String, val title: String, val body: String, val action: String, val url: String = "")
internal data class Chat(
  val id: String, val title: String, val provider: String, val mode: Mode, val spaceId: String?,
  val model: String? = null, val project: String? = null, val pinned: Boolean = false,
  val readOnly: Boolean = false, val status: String = "succeeded", val settings: ComposerSettings? = null,
  val updated: Long = 0, val forkUnavailable: Boolean = false,
  val handoffUnavailable: Boolean = false, val previousProviders: List<String> = emptyList(),
) {
  val canFork get() = !readOnly && !active && !forkUnavailable && provider in setOf("codex", "claude_code", "cursor", "opencode", "antigravity")
  val supportsQueue get() = provider in setOf("codex", "claude_code", "antigravity")
  val canSteer get() = supportsQueue && !readOnly && status == "running"
  val active get() = status == "running" || status == "queued"
}

internal data class Directory(
  val account: String = "",
  val spaces: List<Space> = emptyList(),
  val chats: List<Chat> = emptyList(),
  val workspaceList: List<Workspace> = emptyList(),
  val collections: List<Option> = emptyList(),
  val targetGuard: Boolean = false,
  val planDecisions: Boolean = false,
  val configs: Map<String, JsonObject> = emptyMap(),
  val organization: Boolean = false,
  val codePins: Boolean = false,
  val workspaceManagement: Boolean = false,
  val idleFork: Boolean = false, val claudeMessageFork: Boolean = false, val handoff: Boolean = false,
  val goalSummary: Boolean = false, val goalControls: Boolean = false,
) {
  // Keep missing and read-only workspaces visible without making them message destinations.
  val workspaces = workspaceList.filter { it.usable }.map { Option(it.id, it.name, icon = it.project?.icon) }
  val workspaceRoots = workspaceList.filter { it.usable }.mapNotNull { row -> row.root?.let { row.id to it } }.toMap()
  fun workspace(id: String?) = workspaceList.find { it.id == id }

  fun settings(chat: Chat) = (chat.settings ?: ComposerSettings.defaults(chat.provider, chat.model, configs[chat.provider], true))
    .forMode(chat.provider, chat.mode)
  fun projects(mode: Mode) = if (mode == Mode.CODE) workspaces else collections
}

internal data class Destination(
  val space: Space, val mode: Mode, val project: String? = null, val model: String? = null,
)

// A command and all its arguments are frozen together. A receipt check uses this same object.
internal class Command private constructor(
  val channel: String, val args: JsonArray, val account: String, val chat: Chat?,
  val destination: Destination?, val text: String, val files: List<FileInfo> = emptyList(),
) {
  val skills get() = ((args.firstOrNull() as? JsonObject)?.get("contextSkills") as? JsonArray)?.contextItems(history = true).orEmpty()
  val id: String = UUID.randomUUID().toString()
  val settings get() = ComposerSettings.parse((args.first() as? JsonObject)?.get("conversationSettings"))
  val steering get() = channel == "runs:steer"
  val stop get() = channel == "runs:abort"
  val provider get() = chat?.provider ?: requireNotNull(destination).space.provider

  fun acceptedChat(id: String): Chat {
    if (chat != null) return chat.copy(status = "running")
    val target = requireNotNull(destination)
    return Chat(id, text.ifBlank { files.firstOrNull()?.name.orEmpty() }.take(90), target.space.provider, target.mode, target.space.id,
      settings?.model ?: target.model ?: target.space.model, target.project, status = "running", settings = settings)
  }

  companion object {
    fun start(directory: Directory, target: Destination, text: String, files: List<Attachment> = emptyList(),
              settings: ComposerSettings = ComposerSettings.defaults(target.space.provider, target.model ?: target.space.model,
                directory.configs[target.space.provider]), skills: List<ContextItem> = emptyList()): Command {
      val space = target.space
      require(directory.account.isNotBlank() && (text.isNotBlank() || files.isNotEmpty()) && space in directory.spaces && space.supports(target.mode))
      require(target.project != null || target.mode != Mode.CODE)
      if (target.project != null) require(directory.projects(target.mode).any { it.id == target.project })
      val payload = buildJsonObject {
        put("accountId", directory.account)
        if (skills.isNotEmpty()) put("contextSkills", JsonArray(skills.map { require(!it.command); it.wire }))
        if (files.isNotEmpty()) put("attachments", JsonArray(files.checked().map { it.wire() }))
        put("spaceId", space.id)
        put("providerId", space.provider)
        put("mode", target.mode.wire)
        put("goal", text)
        put("conversationSettings", settings.forMode(space.provider, target.mode).wire())
        settings.model.takeIf { it.isNotBlank() }?.let { put("model", it) }
        target.project?.let { put(if (target.mode == Mode.CODE) "workspaceId" else "collectionId", it) }
      }
      return Command("runs:execute", JsonArray(listOf(payload)), directory.account, null, target, text, files.map { it.info })
    }

    fun reply(directory: Directory, chat: Chat, text: String, files: List<Attachment> = emptyList(),
              settings: ComposerSettings = directory.settings(chat), inputId: String? = null, steer: Boolean = false,
              skills: List<ContextItem> = emptyList()): Command {
      require((text.isNotBlank() || files.isNotEmpty()) && !chat.readOnly && chat in directory.chats)
      require(if (steer) chat.canSteer && inputId != null else !chat.active)
      val payload = buildJsonObject {
        put("accountId", directory.account)
        if (skills.isNotEmpty()) put("contextSkills", JsonArray(skills.map { require(!it.command); it.wire }))
        if (files.isNotEmpty()) put("attachments", JsonArray(files.checked().map { it.wire() }))
        put("runId", chat.id)
        put("message", text)
        if (directory.targetGuard) put("expectedTarget", chat.targetGuard())
        inputId?.let { put("clientUserMessageId", it) }
        if (!steer) put("conversationSettings", settings.forMode(chat.provider, chat.mode).wire())
      }
      return Command(if (steer) "runs:steer" else "runs:continue", JsonArray(listOf(payload)), directory.account, chat, null, text, files.map { it.info })
    }

    fun abort(directory: Directory, chat: Chat): Command {
      require(chat.active && !chat.readOnly && chat in directory.chats)
      return Command("runs:abort", args(chat.id), directory.account, chat, null, "")
    }
  }
}

internal interface Backend : AutoCloseable {
  val events: ReceiveChannel<Push>
  suspend fun directory(viewed: String?): Directory
  suspend fun history(id: String): List<Message>
  suspend fun window(id: String, request: HistoryRequest): HistoryWindow =
    HistoryWindow(if (request.search && request.cursor != null) historyAt(id, request.cursor) else history(id))
  suspend fun historyAt(id: String, cursor: MessageCursor): List<Message> = history(id)
  suspend fun search(account: String, query: String, cursor: SearchCursor?): SearchPage = throw Refused()
  suspend fun fork(command: ForkCommand): JsonElement = throw Refused()
  suspend fun atlasRead(action: AtlasRead, input: JsonObject): JsonObject = throw Refused()
  suspend fun atlasWrite(change: AtlasChange): Unit = throw Refused()
  suspend fun goalSummary(run: String): GoalSummary? = throw Refused()
  suspend fun changeGoal(request: GoalChange): Unit = throw Refused()
  suspend fun handoffTargets(chat: Chat, directory: Directory): List<Space> = throw Refused()
  suspend fun contexts(scope: ContextScope, commands: Boolean): List<ContextItem> = throw Refused()
  suspend fun change(request: ChatChange): Unit = throw Refused()
  suspend fun manage(request: WorkspaceChange): Unit = throw Refused()
  suspend fun models(provider: String): List<Option>
  suspend fun antigravityModes(): JsonObject = throw Refused()
  suspend fun codexPermissions(root: String?): JsonObject = throw Refused()
  suspend fun save(change: SettingsChange): ComposerSettings = throw Refused()
  suspend fun current(id: String, account: String): Chat? =
    directory(id).takeIf { it.account == account }?.chats?.find { it.id == id }
  suspend fun accepted(command: Command): Boolean = false
  suspend fun computerQueue(id: String): List<ComputerQueue> = emptyList()
  suspend fun cards(provider: String): List<Card>
  suspend fun approvals(runId: String? = null): List<ToolApproval> = emptyList()
  suspend fun decide(command: RunDecision): JsonElement = throw Refused()
  suspend fun respond(command: ApprovalCommand): Unit = throw Refused()
  suspend fun perform(command: Command): String
  suspend fun content(runId: String, ref: Reference, offset: Int): Slice = throw Refused()
  suspend fun image(runId: String, id: String, side: Int): ByteArray = throw Refused()
  suspend fun describeAttachment(runId: String, info: FileInfo): SentAttachment = throw Refused()
  suspend fun document(runId: String, info: FileInfo): ByteArray = throw Refused()
  suspend fun outputs(runId: String, offset: Int): OutputPage = throw Refused()
  suspend fun outputChunk(file: RunOutput, offset: Int): JsonObject = throw Refused()
  suspend fun linkedMarkdown(runId: String, path: String): JsonObject = throw Refused()
}

internal fun args(value: String) = buildJsonArray { add(value) }

internal fun JsonObject.flag(key: String) = this[key] == JsonPrimitive(true)
internal fun JsonElement.rows(key: String): List<JsonObject> {
  val values = this as? JsonArray ?: (this as? JsonObject)?.get(key) as? JsonArray ?: throw IOException()
  return values.mapNotNull { it as? JsonObject }
}

internal class LiveBackend(private val rpc: SocketRpc, private val capabilities: Set<String>) : Backend {
  override val events get() = rpc.events
  override fun close() = rpc.close()

  override suspend fun atlasRead(action: AtlasRead, input: JsonObject) =
    rpc.invoke(action.channel, JsonArray(listOf(input))).jsonObject

  override suspend fun atlasWrite(change: AtlasChange) {
    change.verify(rpc.invoke(change.channel, change.args, change.id))
  }

  override suspend fun goalSummary(run: String): GoalSummary? {
    if ("mobileGoalSummary" !in capabilities) throw Refused()
    return GoalSummary.parse(rpc.invoke("providers:getMobileGoalSummary", args(run)))
  }

  override suspend fun changeGoal(request: GoalChange) {
    if ("mobileGoalControls" !in capabilities) throw Refused()
    request.verify(rpc.invoke("providers:changeMobileGoal", request.args, request.id))
  }

  override suspend fun handoffTargets(chat: Chat, directory: Directory) =
    rpc.invoke("runs:mobileHandoffTargets", args(chat.id)).jsonObject.handoffSpaces(chat, directory)

  override suspend fun contexts(scope: ContextScope, commands: Boolean) = withContext(Dispatchers.Default) {
    rpc.invoke(if (commands) "providers:getCommands" else "providers:getSkills", scope.args).contextItems(commands)
  }

  override suspend fun approvals(runId: String?): List<ToolApproval> {
    val data = rpc.invoke("runs:listPendingApprovals", runId?.let(::args) ?: JsonArray(emptyList()))
    return withContext(Dispatchers.Default) {
      data.jsonArray.mapNotNull { (it as? JsonObject)?.let(ToolApproval::parse) }
    }
  }

  override suspend fun decide(command: RunDecision): JsonElement {
    if (command.receipt.plan && "mobilePlanDecision" !in capabilities) throw Refused()
    return rpc.invoke(command.channel, command.args, command.commandId)
  }

  override suspend fun respond(command: ApprovalCommand) {
    rpc.invoke("runs:toolApprovalResponse", command.args, command.id)
  }

  override suspend fun fork(command: ForkCommand): JsonElement {
    if ("idleConversationFork" !in capabilities ||
      command.anchor is ForkAnchor.Claude && "claudeMessageFork" !in capabilities) throw Refused()
    return rpc.invoke("runs:fork", command.args, command.id)
  }

  override suspend fun perform(command: Command): String {
    val result = rpc.invoke(command.channel, command.args, command.id)
    if (command.stop) return requireNotNull(command.chat).id
    val id = result.jsonObject.required("runId")
    if (command.chat != null && id != command.chat.id) throw UnknownDelivery()
    return id
  }

  override suspend fun manage(request: WorkspaceChange) {
    if ("mobileWorkspaceManagement" !in capabilities) throw Refused()
    request.verify(rpc.invoke("workspace:mobileManage", request.args, request.id))
  }

  override suspend fun change(request: ChatChange) {
    if (request.action == ChatAction.HANDOFF && "mobileHandoffInPlace" !in capabilities) throw Refused()
    if (request.action in setOf(ChatAction.PIN, ChatAction.UNPIN, ChatAction.RENAME) &&
      "mobileChatOrganization" !in capabilities) throw Refused()
    if (request.chat.mode == Mode.CODE && request.action in setOf(ChatAction.PIN, ChatAction.UNPIN) &&
      "mobileCodePins" !in capabilities) throw Refused()
    request.verify(rpc.invoke(request.action.channel, request.args, request.id))
  }

  override suspend fun search(account: String, query: String, cursor: SearchCursor?): SearchPage {
    val page = rpc.invoke("search:conversations", searchArgs(account, query, cursor))
    return SearchPage.parse(page, cursor)
  }

  override suspend fun history(id: String) = window(id, HistoryRequest(HistoryDirection.LATEST)).messages
  override suspend fun historyAt(id: String, cursor: MessageCursor) =
    window(id, HistoryRequest(HistoryDirection.NEWER, cursor, search = true)).messages

  override suspend fun window(id: String, request: HistoryRequest): HistoryWindow {
    val page = rpc.invoke("runs:getHistory", buildJsonArray { add(request.wire(id)) })
    return withContext(Dispatchers.Default) { request.decode(page.jsonObject, id) }
  }

  override suspend fun content(runId: String, ref: Reference, offset: Int): Slice {
    val result = rpc.invoke("runs:readHistoryContent", buildJsonArray {
      addJsonObject {
        put("runId", runId)
        put("source", ref.source.wire)
        put("id", ref.id)
        put("offset", offset)
      }
    })
    return Slice.parse(result.jsonObject, offset)
  }

  override suspend fun image(runId: String, id: String, side: Int): ByteArray {
    require(side in 64..1600 && id.matches(Regex("[a-f0-9]{64}")))
    val result = rpc.invoke("runArtifacts:readAttachmentImage", buildJsonArray {
      addJsonObject {
        put("runId", runId)
        put("attachmentId", id)
        put("maxSide", side)
      }
    }).jsonObject
    val data = result.required("base64")
    if (!result.required("mime").startsWith("image/") || data.length > 2_800_000) throw IOException()
    return withContext(Dispatchers.Default) { java.util.Base64.getDecoder().decode(data) }
  }

  override suspend fun outputs(runId: String, offset: Int): OutputPage {
    val result = rpc.invoke("runs:listOutputs", buildJsonArray {
      addJsonObject { put("runId", runId); put("offset", offset) }
    })
    return OutputPage.parse(result.jsonObject, runId, offset)
  }

  override suspend fun outputChunk(file: RunOutput, offset: Int) =
    rpc.invoke("runs:readOutputFile", buildJsonArray {
      addJsonObject {
        put("runId", file.run)
        put("artifactId", file.artifact)
        put("version", file.version)
        put("offset", offset)
      }
    }).jsonObject

  override suspend fun linkedMarkdown(runId: String, path: String) =
    rpc.invoke("runs:readTextFile", buildJsonArray {
      addJsonObject { put("runId", runId); put("filePath", path) }
    }).jsonObject

  override suspend fun describeAttachment(runId: String, info: FileInfo): SentAttachment {
    val id = info.attachmentId ?: throw Refused()
    require(id.matches(Regex("[a-f0-9]{64}")))
    val descriptor = rpc.invoke("runArtifacts:describeAttachmentFile", buildJsonArray {
      addJsonObject {
        put("runId", runId)
        put("attachmentId", id)
      }
    }).jsonObject
    if (descriptor.string("runId") != runId || descriptor.string("attachmentId") != id ||
      descriptor.string("mimeType") != info.mimeType) throw IOException()
    val size = descriptor.atlasNumber("byteSize")
    if (info.size != null && size != info.size) throw IOException()
    return SentAttachment(runId, id, descriptor.required("version"), size)
  }

  override suspend fun document(runId: String, info: FileInfo): ByteArray = withContext(Dispatchers.IO) {
    val file = describeAttachment(runId, info)
    if (file.size !in 1..FILE_BYTES.toLong()) throw IOException()
    val id = file.id
    val version = file.version
    val size = file.size.toInt()
    val bytes = ByteArray(size)
    var offset = 0
    var pages = 0
    while (offset < size) {
      if (++pages > 64) throw IOException()
      val chunk = rpc.invoke("runArtifacts:readAttachmentChunk", buildJsonArray {
        addJsonObject {
          put("runId", runId)
          put("attachmentId", id)
          put("version", version)
          put("offset", offset)
        }
      }).jsonObject
      if (chunk.string("version") != version || chunk.getValue("offset").jsonPrimitive.int != offset ||
        chunk.getValue("byteSize").jsonPrimitive.int != size) throw IOException()
      val data = chunk.required("base64")
      if (data.length > 174_764) throw IOException()
      val part = java.util.Base64.getDecoder().decode(data)
      if (part.size !in 1..minOf(128 * 1024, size - offset)) throw IOException()
      val end = offset + part.size
      val next = chunk["nextOffset"]?.jsonPrimitive?.intOrNull
      if (end == size && next != null || end < size && next != end) throw IOException()
      part.copyInto(bytes, offset)
      offset = end
    }
    bytes
  }

  override suspend fun models(provider: String) =
    rpc.invoke("providers:getModels", args(provider)).rows("models").mapNotNull(Option::parse).distinctBy { it.id }

  override suspend fun antigravityModes(): JsonObject {
    val settings = rpc.invoke("providers:getMobileSettings", args("antigravity")).jsonObject
    val modes = settings["antigravityPermissionModes"] as? JsonArray ?: throw Refused()
    return buildJsonObject { put("modes", modes) }
  }

  override suspend fun codexPermissions(root: String?): JsonObject =
    rpc.invoke("providers:getCodexPermissions", buildJsonArray {
      add("codex")
      root?.let { add(it) }
    }).jsonObject.also {
      if (it["profiles"] !is JsonArray || it["requiresNamedProfile"] !in listOf(JsonPrimitive(true), JsonPrimitive(false)))
        throw Refused()
    }

  override suspend fun save(change: SettingsChange): ComposerSettings =
    ComposerSettings.parse(rpc.invoke("runs:updateConversationSettings", change.args, change.id)) ?: throw UnknownDelivery()

  override suspend fun current(id: String, account: String): Chat? {
    val enabled = rpc.invoke("providers:getEnabled").rows("providers").mapNotNull { it.string("id") }
    val row = rpc.invoke("runs:getById", args(id)) as? JsonObject ?: return null
    return readChat(row, account, enabled, null)?.takeIf { it.id == id }
  }

  override suspend fun accepted(command: Command): Boolean =
    rpc.invoke("runs:inputStatus", command.statusArgs(), UUID.randomUUID().toString()).jsonObject.flag("accepted")

  override suspend fun computerQueue(id: String) = computerQueues(id, rpc.invoke("runs:getQueue", args(id)))

  override suspend fun cards(provider: String): List<Card> {
    val params = when {
      provider == "codex" && "managedHomeCardFeed" in capabilities -> JsonArray(emptyList())
      provider == "claude_code" && "managedClaudeHomeCards" in capabilities ->
        buildJsonArray { add(JsonNull); add(provider) }
      else -> return emptyList()
    }
    val feed = rpc.invoke("backend:homeCardFeed", params).jsonObject
    if (feed["enabled"] == JsonPrimitive(false)) return emptyList()
    val sources = (feed["snapshot"] as? JsonObject).orEmpty() + (feed["pluginSources"] as? JsonObject).orEmpty()
    val limit = (feed["sourceLimit"] as? JsonPrimitive)?.intOrNull?.coerceIn(1, 3) ?: 3
    val groups = sources.map { (key, source) ->
      val items = source as? JsonObject ?: return@map emptyList()
      if (items["available"] == JsonPrimitive(false)) return@map emptyList()
      if (items["cards"] !is JsonArray) return@map emptyList()
      items.rows("cards").mapNotNull { row ->
        val p = row["presentation"] as? JsonObject
        val sourceId = items.string("plugin") ?: key
        val label = p?.string("sourceLabel") ?: when (sourceId) {
          "gmail" -> "Gmail"
          "github" -> "GitHub"
          "google-calendar" -> "Google Calendar"
          else -> sourceId.replaceFirstChar { it.uppercase() }
        }
        val title = p?.string("title") ?: row.string("title") ?: return@mapNotNull null
        val summary = p?.string("summary") ?: row.string("summary").orEmpty()
        val priority = (p?.get("priority") as? JsonPrimitive)?.intOrNull ?: Int.MAX_VALUE
        priority to Card(label.take(60), title.take(180), summary.take(900), p?.string("action").orEmpty().take(250),
          row.string("url").orEmpty().take(2048))
      }.sortedBy { it.first }.take(limit)
    }
    val ranked = groups.flatten().filter { it.first < Int.MAX_VALUE }.sortedBy { it.first }
    val cards = ranked.ifEmpty { groups.mapNotNull { it.firstOrNull() } + groups.flatMap { it.drop(1) } }
    return cards.take(3).map { it.second }
  }

  private suspend fun optional(channel: String, key: String, params: JsonArray = JsonArray(emptyList())) =
    try { rpc.invoke(channel, params).rows(key) } catch (_: Refused) { emptyList() }

  override suspend fun directory(viewed: String?): Directory = kotlinx.coroutines.coroutineScope {
    val account = rpc.invoke("account:get").jsonObject.required("id")
    val spaces = async { optional("space:getAll", "spaces") }
    val providers = async { optional("providers:getEnabled", "providers").mapNotNull { row ->
      row.string("id")?.let { it to safeConfig(row["config"]) }
    }.toMap() }
    val workspaces = async { optional("workspace:list", "workspaces") }
    val projects = async { optional("projects:list", "projects") }
    val git = async { optional("workspace:listGitStates", "states") }
    val collections = async {
      optional("collections:list", "collections", buildJsonArray { addJsonObject { put("accountId", account) } })
    }
    val pins = async {
      if ("mobileChatOrganization" in capabilities) {
        val params = if ("mobileCodePins" in capabilities) buildJsonArray { add(true) } else JsonArray(emptyList())
        optional("runs:listPinned", "runs", params).take(100)
      } else emptyList()
    }
    val recent = rpc.invoke("runs:getAll", buildJsonArray { add(100) }).rows("runs").take(100)
    val list = (pins.await() + recent).toMutableList()
    if (viewed != null && list.none { it.string("id") == viewed }) {
      try { (rpc.invoke("runs:getById", args(viewed)) as? JsonObject)?.let { list.add(it) } } catch (_: Refused) {}
    }
    val configs = providers.await()
    val enabled = configs.keys
    val available = spaces.await().filter { !it.flag("isArchived") }
      .sortedBy { (it["sortOrder"] as? JsonPrimitive)?.intOrNull ?: 0 }.mapNotNull { row ->
        val provider = row.string("providerId") ?: return@mapNotNull null
        if (provider !in enabled || provider !in providerNames) return@mapNotNull null
        val mode = Mode.entries.find { it.wire == row.string("mode") } ?: return@mapNotNull null
        Space(row.required("id"), row.string("name") ?: provider, provider, mode, row.string("model"))
      }
    val workspaceList = readWorkspaces(account, workspaces.await(), projects.await(), git.await())
    fun targets(rows: List<JsonObject>) = rows.filter {
      !it.flag("isArchived") && !it.flag("isReplica") && (it.string("accountId") ?: account) == account
    }.mapNotNull { row ->
      val id = row.string("id")?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
      Option(id, row.string("name")?.ifBlank { id } ?: id, icon = row.string("icon"))
    }.distinctBy { it.id }
    val chats = list.mapNotNull { readChat(it, account, enabled, configs[it.string("providerId")]) }.distinctBy { it.id }
    Directory(account, available, chats, workspaceList, targets(collections.await()),
      "mobileRunTargets" in capabilities, "mobilePlanDecision" in capabilities, configs,
      "mobileChatOrganization" in capabilities, "mobileCodePins" in capabilities, "mobileWorkspaceManagement" in capabilities,
      idleFork = "idleConversationFork" in capabilities, claudeMessageFork = "claudeMessageFork" in capabilities,
      handoff = "mobileHandoffInPlace" in capabilities,
      goalSummary = "mobileGoalSummary" in capabilities, goalControls = "mobileGoalControls" in capabilities)
  }
}

internal fun readChat(row: JsonObject, account: String, enabled: Collection<String>, defaults: JsonObject?): Chat? {
  if (row.string("accountId") != account || row["isArchived"] != JsonPrimitive(false) || row.string("assistantId") != null) return null
  val mode = Mode.entries.find { it.wire == row.string("mode") } ?: return null
  val provider = row.required("providerId")
  val snapshot = row["configSnapshot"] as? JsonObject
  val settings = ComposerSettings.parse(snapshot?.get("conversationSettings")) ?: ComposerSettings.defaults(
    provider, row.string("model"), JsonObject(defaults.orEmpty() + safeConfig(snapshot)), existing = true)
  return Chat(row.required("id"), row.string("title").orEmpty().trim(), provider, mode,
    row.string("spaceId"), settings.model.ifEmpty { null }, row.string(if (mode == Mode.CODE) "workspaceId" else "collectionId"),
    (row["pinnedAt"] as? JsonObject)?.string("\$date") != null || row.string("pinnedAt") != null,
    row.flag("isReplica") || provider !in providerNames || provider !in enabled, row.required("status"), settings, row.timestamp("updatedAt") ?: 0,
    handoffUnavailable = row.flag("handoffUnavailable"),
    previousProviders = (row["previousProviderIds"] as? JsonArray)?.mapNotNull {
      (it as? JsonPrimitive)?.contentOrNull?.takeIf(String::isNotBlank)
    }?.distinct().orEmpty(),
    forkUnavailable = row.flag("forkUnavailable") || (provider == "codex" && row.string("status") == "failed" &&
      row.string("lastError")?.startsWith("This chat is archived in Codex.") == true))
}
