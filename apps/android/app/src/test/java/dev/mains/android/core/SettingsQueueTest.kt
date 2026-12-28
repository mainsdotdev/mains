package dev.mains.android.core

import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class SettingsQueueTest {
  private val space = Space("studio", "Studio", "codex", Mode.CODE, null)
  private val chat = Chat("one", "First", "codex", Mode.CODE, space.id, "main", "work", status = "running")
  private val second = chat.copy(id = "two", status = "succeeded")
  private val permissionPolicy = buildJsonObject {
    put("requiresNamedProfile", true)
    put("profilesSupported", true)
    putJsonArray("profiles") {
      addJsonObject { put("id", ":workspace"); put("allowed", true) }
      addJsonObject { put("id", "restricted"); put("allowed", false) }
    }
  }

  @Test fun safeSettingsRoundTripAndLegacySnapshots() {
    val provider = buildJsonObject {
      put("apiKey", "hidden"); put("realtimeVoice", "private")
      put("sandboxMode", "read-only"); put("goalMode", true); put("modelReasoningEffort", "high")
      putJsonObject("agent") { put("token", "secret") }
      put("planMode", "false")
    }
    val settings = ComposerSettings.defaults("codex", "saved", provider)
    assertEquals("read-only", settings.permission("codex"))
    assertEquals("high", settings.effort("codex"))
    assertTrue(settings.config.flag("thinkingMode"))
    assertFalse(settings.config.flag("goalMode"))
    assertEquals(settings, ComposerSettings.parse(settings.wire()))
    assertTrue(setOf("apiKey", "agent", "realtimeVoice").none { it in settings.config })
    val legacy = buildJsonObject {
      put("id", "one"); put("mode", "developer"); put("providerId", "codex"); put("accountId", "a")
      put("isArchived", false); put("model", "old"); put("status", "succeeded")
      putJsonObject("configSnapshot") { put("sandboxMode", "workspace-write"); put("planMode", true) }
    }
    val parsed = readChat(legacy, "a", providerNames.keys, provider)!!.settings!!
    assertEquals("workspace-write", parsed.permission("codex"))
    assertTrue(parsed.config.flag("planMode"))
    val row = JsonObject(legacy + ("configSnapshot" to buildJsonObject { put("conversationSettings", settings.wire()) }))
    assertEquals(settings, readChat(row, "a", providerNames.keys, null)!!.settings)
    assertNull(readChat(row, "other", providerNames.keys, null))
    assertNull(readChat(JsonObject(row + ("isArchived" to JsonPrimitive(true))), "a", providerNames.keys, null))
  }

  @Test fun profilesRespectNamedOnlyAndProviderModes() {
    val options = permissions("codex", "workspace-write", permissionPolicy)
    assertEquals("profile::workspace", options.single { it.enabled }.id)
    assertFalse(options.any { it.id == "workspace-write" })
    val settings = ComposerSettings.defaults("codex", null).permission("codex", options.single { it.enabled }.id)
    assertEquals(":workspace", settings.config.string("permissionProfile"))
    assertEquals("read-only", settings.permission("codex", "read-only").permission("codex"))
    assertTrue(permissions("codex", "", null).none { it.enabled })
    assertTrue(permissions("antigravity", "", null).isEmpty())
    val policy = buildJsonObject { putJsonArray("modes") { add("default"); add("plan") } }
    assertEquals(listOf("default", "plan"), permissions("antigravity", "", policy).map { it.id })
    for ((provider, key) in mapOf("opencode" to "agent", "pi" to "permissionMode", "claude_code" to "permissionMode",
        "cursor" to "mode", "antigravity" to "mode")) {
      assertEquals("other", ComposerSettings.defaults(provider, "").permission(provider, "other").config.string(key))
    }
  }

  @Test fun modelEffortAndTierCompatibility() {
    val deep = Option("deep", "Deep", levels = listOf("xhigh", "high", "low"))
    val mini = Option("mini", "Mini", levels = listOf("low", "medium"))
    assertEquals(listOf("low", "high", "xhigh", "ultracode"), deep.efforts("claude_code"))
    val ultra = ComposerSettings.defaults("claude_code", "deep").effort("claude_code", "ultracode")
    assertEquals("medium", ultra.select("claude_code", mini).effort("claude_code"))
    assertTrue(ultra.select("claude_code", Option("s", "S")).config.flag("thinkingMode"))
    val fast = ComposerSettings.defaults("codex", "").effort("codex", "xhigh").with("serviceTier", JsonPrimitive("priority"))
      .select("codex", mini.copy(fast = true))
    assertEquals("fast", fast.config.string("serviceTier"))
    assertEquals("medium", fast.effort("codex"))
    assertEquals("default", fast.select("codex", deep).config.string("serviceTier"))
    assertEquals("", ComposerSettings.defaults("pi", "").effort("pi", "max").select("pi", mini).effort("pi"))
    val native = Option("vendor/model", "Name", levels = listOf("low", "default", "none", "auto"))
    assertEquals(listOf("none", "default", "low", "auto"), native.efforts("opencode"))
    assertEquals("vendor/model", ComposerSettings.defaults("opencode", "").select("opencode", native).model)
  }

  private inner class Host : Backend {
    override val events = Channel<Push>(64)
    var first = chat
    var owner = "a"
    val calls = mutableListOf<Command>()
    val saves = mutableListOf<SettingsChange>()
    val checks = mutableListOf<Command>()
    var unconfirmed = false
    var confirmed = true
    var refused = false
    var hold: CompletableDeferred<Unit>? = null
    var gate: CompletableDeferred<Unit>? = null
    var projection = emptyList<ComputerQueue>()
    var work = Workspace("work", "Project", root = "/work")
    override suspend fun directory(viewed: String?) = Directory(owner, listOf(space, space.copy(id = "b")),
      listOf(first, second), listOf(work), targetGuard = true)
    override suspend fun current(id: String, account: String): Chat? {
      val snapshot = first
      gate?.complete(Unit)
      hold?.await()
      return snapshot
    }
    override suspend fun history(id: String) = emptyList<Message>()
    override suspend fun computerQueue(id: String) = projection
    override suspend fun cards(provider: String) = emptyList<Card>()
    override suspend fun models(provider: String) = listOf(Option("main", "Main"), Option("mini", "Mini"))
    override suspend fun codexPermissions(root: String?) = permissionPolicy
    override suspend fun save(change: SettingsChange): ComposerSettings {
      saves.add(change)
      if (refused) throw Refused()
      if (unconfirmed) throw UnknownDelivery()
      first = first.copy(settings = change.settings, model = change.settings.model)
      return change.settings
    }
    fun update(status: String) {
      first = first.copy(status = status)
      events.trySend(Push("runs:statusChanged", buildJsonObject { put("runId", first.id); put("status", status) }))
    }
    override suspend fun perform(command: Command): String {
      calls.add(command)
      if (unconfirmed) throw UnknownDelivery()
      if (refused) throw Refused()
      update(if (command.stop) "canceled" else "running")
      return first.id
    }
    override suspend fun accepted(command: Command): Boolean {
      checks.add(command)
      return confirmed
    }
    override fun close() = Unit
  }

  private fun scenario(block: suspend ChatSession.(Host) -> Unit) = runBlocking {
    withTimeout(6000) {
      val host = Host()
      val session = ChatSession(this, "test", demo = true) { host }
      try {
        session.start()
        session.state.first { it.online && it.models.isNotEmpty() }
        session.select(chat)
        session.state.first { it.historyReady && it.policy != null }
        session.block(host)
      } finally {
        session.dispose()
      }
    }
  }

  private fun ChatSession.queue(text: String) { edit(text); send() }

  @Test fun homePreferencesScopedAndUnconfirmedSaveReusesReceipt() = scenario { server ->
    home()
    val source = state.value
    val preferred = source.settings!!.copy(model = "mini")
    saveSettings(source, preferred)
    target(Destination(space.copy(id = "b"), Mode.CODE))
    assertEquals("main", state.value.settings?.model)
    target(Destination(space, Mode.CODE))
    assertEquals("mini", state.value.settings?.model)
    select(chat)
    assertEquals("main", state.value.settings?.model)
    server.unconfirmed = true
    saveSettings(state.value, preferred)
    state.first { it.checkingSettings && !it.savingSettings }
    queue("keep me")
    assertFalse(state.value.canSend)
    assertNull(state.value.queue)
    server.unconfirmed = false
    checkSettings()
    val saved = state.first { it.settings == preferred && !it.savingSettings }
    assertEquals("keep me", saved.draft)
    assertSame(server.saves[0], server.saves[1])
    assertEquals(chat.targetGuard(), server.saves.first().args[2])
    server.refused = true
    saveSettings(saved, preferred.copy(model = "main"))
    assertEquals(preferred, state.first { it.notice == Notice.SAVE_REFUSED }.settings)
  }

  @Test fun fifoSurvivesNavigationAndFreezesEachRowsSettings() = scenario { server ->
    queue("first")
    saveSettings(state.value, state.value.settings!!.copy(model = "mini"))
    state.first { it.settings?.model == "mini" && !it.savingSettings }
    queue("next")
    select(second)
    edit("another chat")
    server.update("succeeded")
    state.first { it.queues[chat.id]?.rows?.size == 1 }
    assertEquals("main", server.calls.single().settings?.model)
    assertEquals(second.id, state.value.selectedId)
    assertEquals("another chat", state.value.draft)
    server.update("succeeded")
    state.first { it.queues.isEmpty() }
    assertEquals(listOf("first", "next"), server.calls.map { it.text })
    assertEquals("mini", server.calls.last().settings?.model)
    assertEquals("another chat", state.value.draft)
  }

  @Test fun editingRestoresDraftAndFilesAndRevalidatesAfterReorder() = scenario { server ->
    queue("one")
    queue("two")
    val first = state.value.queue!!.rows.first().id
    changeQueued(first, 1)
    val file = Attachment("note.txt", "text/plain", byteArrayOf(5))
    edit("backup")
    importFiles(beginPicker()) { listOf(file) }
    state.first { it.files.isNotEmpty() && !it.importing }
    editQueued(first)
    assertTrue(state.value.files.isEmpty())
    edit("cancel me")
    cancelQueuedEdit()
    assertEquals("backup", state.value.draft)
    editQueued(first)
    saveSettings(state.value, state.value.settings!!.copy(model = "mini"))
    queue("changed")
    assertTrue(server.saves.isEmpty())
    assertEquals(listOf("two", "changed"), state.value.queue!!.rows.map { it.text })
    assertEquals("backup", state.value.draft)
    assertEquals(listOf(file), state.value.files)
    val oldHead = state.value.queue!!.rows.first()
    server.hold = CompletableDeferred()
    server.gate = CompletableDeferred()
    server.update("succeeded")
    server.gate!!.await()
    changeQueued(oldHead.id, null)
    server.hold!!.complete(Unit)
    state.first { it.queue == null }
    assertEquals("changed", server.calls.single().text)
    assertEquals("mini", server.calls.single().settings?.model)
    assertEquals("main", state.value.settings?.model)
    assertEquals(listOf(file), state.value.files)
  }

  @Test fun stoppedAndBackgroundQueuesRequireResume() = scenario { server ->
    queue("later")
    stop()
    state.first { it.selected?.status == "canceled" && !it.sending }
    assertEquals(PauseReason.STOPPED, state.value.queue?.pause)
    pause()
    server.first = chat.copy(status = "succeeded")
    start()
    state.first { it.online }
    assertEquals(listOf("runs:abort"), server.calls.map { it.channel })
    resumeQueue()
    state.first { it.queue == null }
    queue("background")
    pause()
    start()
    state.first { it.online }
    assertEquals(PauseReason.CONNECTION, state.value.queue?.pause)
    server.update("failed")
    resumeQueue()
    state.first { it.queue == null }
    assertEquals(listOf("", "later", "background"), server.calls.map { it.text })
  }

  @Test fun steeringChecksTheFrozenInputWithoutReposting() = scenario { server ->
    val file = Attachment("brief.txt", "text/plain", byteArrayOf(1, 2))
    importFiles(beginPicker()) { listOf(file) }
    state.first { it.files.isNotEmpty() && !it.importing }
    queue("steer")
    val id = state.value.queue!!.rows.single().id
    server.unconfirmed = true
    steer(id)
    state.first { it.queue?.unknown != null }
    val original = server.calls.single()
    val status = original.statusArgs().single().jsonObject
    assertEquals("steer", status.string("delivery"))
    assertEquals(id, status.string("clientUserMessageId"))
    assertEquals("steer", status["input"]!!.jsonObject.string("message"))
    assertEquals(setOf("expectedTarget", "message", "attachments"), status["input"]!!.jsonObject.keys)
    changeQueued(id, null)
    assertNotNull(state.value.queue)
    resumeQueue()
    state.first { it.queue == null }
    assertSame(original, server.checks.single())
    assertEquals(1, server.calls.size)
  }

  @Test fun legacyFallbackReusesPayloadAndMessageIdentity() = scenario { server ->
    queue("retry")
    server.unconfirmed = true
    server.update("succeeded")
    state.first { it.queue?.unknown != null }
    server.unconfirmed = false
    server.confirmed = false
    resumeQueue()
    state.first { it.queue == null }
    assertSame(server.calls[0], server.calls[1])
    assertEquals("queue", server.calls[0].statusArgs()[0].jsonObject.string("delivery"))
  }

  @Test fun missingWorkspacePausesAnAlreadyQueuedReplyUntilExplicitResume() = scenario { server ->
    queue("pending")
    server.work = server.work.copy(pathExists = false)
    refresh()
    state.first { it.unavailableWorkspace }
    server.update("succeeded")
    state.first { it.queue?.pause == PauseReason.TARGET }
    resumeQueue()
    assertTrue(server.calls.isEmpty())
    server.work = server.work.copy(pathExists = true)
    refresh()
    state.first { !it.unavailableWorkspace }
    assertEquals(PauseReason.TARGET, state.value.queue?.pause)
    resumeQueue()
    state.first { it.queue == null }
    assertEquals("pending", server.calls.single().text)
  }

  @Test fun scopeChangeAndCapacityNeverSendWithoutReview() = scenario { server ->
    repeat(32) { queue("message " + it) }
    queue("too many")
    assertEquals(Notice.QUEUE_LIMIT, state.value.notice)
    assertEquals("too many", state.value.draft)
    server.first = chat.copy(spaceId = "b")
    server.update("succeeded")
    state.first { it.queue?.pause == PauseReason.TARGET }
    assertTrue(server.calls.isEmpty())
    server.owner = "other"
    refresh()
    state.first { it.directory.account == "other" }
    assertTrue(state.value.queues.isEmpty())
    assertEquals("", state.value.draft)
  }

  @Test fun steerThatLosesItsActiveTurnNeverStartsAnotherOne() = scenario { server ->
    queue("only the current reply")
    server.hold = CompletableDeferred()
    server.gate = CompletableDeferred()
    steer(state.value.queue!!.rows.single().id)
    server.gate!!.await()
    server.update("succeeded")
    state.first { it.queue?.pause == PauseReason.TURN_ENDED }
    server.hold!!.complete(Unit)
    assertTrue(server.calls.isEmpty())
    assertEquals("only the current reply", state.value.queue!!.rows.single().text)
  }

  @Test fun attachmentBudgetCountsBase64AndPreservesRejectedFile() = scenario { _ ->
    val file = Attachment("full.bin", "application/octet-stream", ByteArray(FILE_BYTES))
    repeat(12) {
      importFiles(beginPicker()) { listOf(file) }
      state.first { !it.importing && it.files.isNotEmpty() }
      send()
    }
    assertEquals(11, state.value.queue?.rows?.size)
    assertEquals(Notice.QUEUE_LIMIT, state.value.notice)
    assertEquals(listOf(file), state.value.files)
  }

  @Test fun computerProjectionIsScopedAndExpiresWithoutBeingSent() = scenario { server ->
    val now = System.currentTimeMillis()
    val response = buildJsonObject {
      putJsonArray("queues") {
        for (id in listOf("one", "other")) addJsonObject {
          put("runId", id); put("expiresAt", now + 700)
          putJsonArray("messages") { addJsonObject {
            put("id", "1"); put("text", "desktop"); put("status", "queued")
            putJsonArray("attachmentNames") { add("photo.png") }
          } }
        }
      }
    }
    server.projection = computerQueues("one", response, now)
    server.events.send(Push("runs:queueChanged", buildJsonObject { put("runId", "one") }))
    val remote = state.first { it.computerQueues.isNotEmpty() }.computerQueues.single()
    assertEquals("photo.png", remote.rows.single().files.single())
    state.first { it.computerQueues.isEmpty() }
    assertTrue(server.calls.isEmpty())
  }
}
