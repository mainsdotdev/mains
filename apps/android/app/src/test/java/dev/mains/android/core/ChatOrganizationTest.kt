package dev.mains.android.core

import java.io.IOException
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class ChatOrganizationTest {
  private val space = Space("workspace", "Studio", "codex", Mode.CHAT, "sample")
  private val chat = Chat("one", "First", "codex", Mode.CHAT, space.id)
  private val other = chat.copy(id = "two", title = "Second", mode = Mode.CODE, project = "code")
  private val data = Directory("owner", listOf(space), listOf(chat, other),
    workspaceList = listOf(Workspace("code", "Code")), collections = listOf(Option("studio", "Studio"), Option("ideas", "Ideas")), organization = true, codePins = true)
  private val row = buildJsonObject {
    put("id", chat.id); put("title", "New name"); put("providerId", "codex"); put("accountId", data.account)
    put("mode", "chat"); put("isArchived", false); put("isReplica", false); put("pinnedAt", JsonNull)
  }

  @Test fun actionsUseNarrowPayloadsAndRejectMalformedAcknowledgements() {
    val rename = ChatChange("owner", chat, ChatAction.RENAME, "  New name  ")
    assertEquals("runs:rename", rename.action.channel)
    assertEquals(setOf("runId", "title"), rename.args.single().jsonObject.keys)
    assertEquals("New name", rename.name)
    rename.verify(row)
    for (field in listOf("id", "title", "accountId", "mode")) {
      assertThrows(UnknownDelivery::class.java) { rename.verify(JsonObject(row + (field to JsonPrimitive("foreign")))) }
    }
    assertThrows(UnknownDelivery::class.java) { rename.verify(JsonObject(row + ("isReplica" to JsonPrimitive(true)))) }
    val pin = ChatChange("owner", chat, ChatAction.PIN)
    assertEquals("runs:setPinned", pin.action.channel)
    assertEquals(setOf("runId", "accountId", "pinned"), pin.args.single().jsonObject.keys)
    assertThrows(UnknownDelivery::class.java) { pin.verify(row) }
    pin.verify(JsonObject(row + ("pinnedAt" to JsonPrimitive("2026-02-01T10:00:00Z"))))
    val archive = ChatChange("owner", chat, ChatAction.ARCHIVE)
    assertEquals(args(chat.id), archive.args)
    assertThrows(UnknownDelivery::class.java) { archive.verify(row) }
    archive.verify(JsonObject(row + ("isArchived" to JsonPrimitive(true))))
    for (title in listOf("", "  ", "😀".repeat(121), "First")) {
      assertThrows(IllegalArgumentException::class.java) { ChatChange("owner", chat, ChatAction.RENAME, title) }
    }
    assertEquals(240, ChatChange("owner", chat, ChatAction.RENAME, "😀".repeat(120)).name.length)
  }

  @Test fun enforceCapabilitiesActivityAndUnresolvedDeliveryGuards() {
    val ready = ChatState(directory = data, link = Link.ONLINE)
    val legacy = ready.copy(directory = data.copy(organization = false))
    assertTrue(ready.canChange(other, ChatAction.PIN))
    assertFalse(ready.copy(directory = data.copy(codePins = false)).canChange(other, ChatAction.PIN))
    assertFalse(ready.canChange(other.copy(project = null), ChatAction.PIN))
    assertFalse(legacy.canChange(chat, ChatAction.RENAME))
    assertTrue(legacy.canChange(other, ChatAction.ARCHIVE))
    for (status in listOf("running", "queued")) assertFalse(ready.canChange(chat.copy(status = status), ChatAction.ARCHIVE))
    for (action in ChatAction.entries) {
      assertFalse(ready.canChange(chat.copy(readOnly = true), action))
      assertFalse(ready.copy(link = Link.OFFLINE).canChange(chat, action))
      assertFalse(ready.copy(change = ChangeStatus(other.id, ChatAction.PIN)).canChange(chat, action))
      assertFalse(ready.copy(unknownSettings = setOf(chat.id)).canChange(chat, action))
      assertFalse(ready.copy(approvals = ApprovalState(unconfirmed = setOf(chat.id))).canChange(chat, action))
    }
  }

  @Test fun searchPayloadAndCursorValidation() {
    val key = SearchCursor(3, 20, "previous")
    val args = searchArgs("owner", "  " + "x".repeat(199) + "😀", key).single().jsonObject
    assertEquals("owner", args.string("accountId"))
    assertEquals(25, args["limit"]!!.jsonPrimitive.int)
    assertEquals(199, args.required("query").length)
    assertEquals(key.wire(), args["cursor"])
    val hit = buildJsonObject {
      put("runId", "one"); put("title", "hello"); put("mode", "chat"); put("updatedAt", 4)
      put("providerId", "codex"); put("messageCursor", MessageCursor(7, 4).wire())
    }
    fun response(item: JsonObject, count: Int = 1) = buildJsonObject {
      put("items", JsonArray(List(count) { item })); put("nextCursor", key.wire())
    }
    assertEquals(7L, SearchPage.parse(response(hit), null).items.single().cursor?.id)
    assertThrows(IOException::class.java) { SearchPage.parse(response(hit), key) }
    for (n in listOf(0, 2, 26)) assertThrows(IOException::class.java) { SearchPage.parse(response(hit, n), null) }
    for ((field, bad) in listOf("updatedAt" to JsonPrimitive(-1), "snippet" to JsonPrimitive("ü".repeat(2049)),
        "messageCursor" to MessageCursor(0, 10).wire(),
        "messageCursor" to JsonObject(MessageCursor(1, 2).wire() + ("source" to JsonPrimitive("tool"))))) {
      assertThrows(IOException::class.java) { SearchPage.parse(response(JsonObject(hit + (field to bad))), null) }
    }
    val rows = messages(buildJsonArray { addJsonObject {
      put("runId", chat.id); put("id", 7); put("kind", "report"); put("content", "hi")
      putJsonObject("metadata") { put("streamId", "abc") }
    } }, chat.id)
    assertTrue(SearchMatch("hi", SearchPage.parse(response(hit), null).items.single(), false).matches(rows.single()))
  }

  @Test fun savedProjectionIsBoundedAndNeverContainsLiveOrInteractiveData() {
    val chats = List(103) { chat.copy(id = it.toString(), model = "private-model") }
    val directory = data.copy(chats = chats)
    var saved = SavedChats().sync(directory, "102")
    for (i in 0..25) saved = saved.remember(i.toString(), listOf(
      Message(true, "hello", "1"), Message(false, "live", "2", live = true),
      Message(false, "secret", "3", proposal = Questions(3, listOf(Question("request", emptyList())))),
    ))
    assertEquals(101, saved.chats.size)
    assertEquals("102", saved.chats.last().id)
    assertEquals(20, saved.windows.size)
    assertFalse(saved.windows.containsKey("0"))
    val encoded = saved.encode()
    for (phrase in listOf("private-model", "live", "secret", "request")) assertFalse(encoded.toString().contains(phrase))
    assertEquals(saved, SavedChats.decode(encoded))
    assertTrue(saved.sync(directory.copy(account = "new"), null).windows.isEmpty())
    assertTrue(saved.sync(data, null).windows.isEmpty())
    assertEquals(20, directory.localHits("HELLO", saved.windows).size)
  }

  private inner class Host : Backend {
    override val events = Channel<Push>(64)
    var directory = data
    val requests = mutableListOf<ChatChange>()
    var lose = false
    var refuse = false
    var barrier: CompletableDeferred<Unit>? = null
    val reading = CompletableDeferred<Unit>()
    val searching = CompletableDeferred<Unit>()
    val release = CompletableDeferred<Unit>()
    override suspend fun directory(viewed: String?): Directory {
      val snapshot = directory
      barrier?.let { reading.complete(Unit); it.await() }
      return snapshot
    }
    override suspend fun history(id: String) = listOf(Message(true, "Hello $id", "prompt"))
    override suspend fun cards(provider: String) = emptyList<Card>()
    override suspend fun models(provider: String) = emptyList<Option>()
    override suspend fun perform(command: Command) = error("Competing send")
    override fun close() = Unit
    override suspend fun search(account: String, query: String, cursor: SearchCursor?): SearchPage {
      if (query == "blocked") withContext(NonCancellable) { searching.complete(Unit); release.await() }
      if (query == "hello") throw Refused()
      return SearchPage(listOf(SearchHit("one", query, "codex", Mode.CHAT, null, 0, null)))
    }
    override suspend fun change(request: ChatChange) {
      requests.add(request)
      if (refuse) throw Refused()
      if (lose) throw UnknownDelivery()
      if (requests.count { it.id == request.id } > 1) return
      directory = directory.copy(chats = directory.chats.mapNotNull { current ->
        if (current.id != request.chat.id) current else when (request.action) {
          ChatAction.HANDOFF -> error("Unexpected handoff")

          ChatAction.RENAME -> current.copy(title = request.name)
          ChatAction.PIN -> current.copy(pinned = true)
          ChatAction.UNPIN -> current.copy(pinned = false)
          ChatAction.MOVE -> current.copy(project = request.collectionId)
          ChatAction.DELETE, ChatAction.ARCHIVE -> null
        }
      })
    }
  }

  private fun scenario(block: suspend ChatSession.(Host) -> Unit) = runBlocking {
    withTimeout(5500) {
      val server = Host()
      val session = ChatSession(this, "test") { server }
      try {
        session.start()
        session.state.first { it.online }
        session.select(chat)
        session.state.first { it.historyReady }
        session.block(server)
      } finally {
        server.release.complete(Unit)
        session.dispose()
      }
    }
  }

  @Test fun projectCommandsUseExactDestinationsAndRejectInvalidReceipts() {
    for (mode in listOf(Mode.CHAT, Mode.WORK)) {
      val item = chat.copy(mode = mode)
      val move = ChatChange("owner", item, ChatAction.MOVE, collectionId = "studio")
      assertEquals("runs:moveToCollection", move.action.channel)
      val params = move.args.single().jsonObject
      assertEquals(setOf("runId", "accountId", "collectionId"), params.keys)
      assertEquals("studio", params.string("collectionId"))
      assertEquals("owner", params.string("accountId"))
      val moved = JsonObject(row + mapOf("spaceId" to JsonPrimitive(space.id), "mode" to JsonPrimitive(mode.wire),
        "collectionId" to JsonPrimitive("studio")))
      move.verify(moved)
      val remove = ChatChange("owner", item.copy(project = "studio"), ChatAction.MOVE)
      assertEquals(JsonNull, remove.args.single().jsonObject["collectionId"])
      remove.verify(JsonObject(moved + ("collectionId" to JsonNull)))
      assertThrows(UnknownDelivery::class.java) { remove.verify(moved) }
      assertThrows(UnknownDelivery::class.java) { remove.verify(JsonObject(moved - "collectionId")) }
      assertThrows(UnknownDelivery::class.java) { move.verify(JsonObject(moved + ("accountId" to JsonPrimitive("other")))) }
      assertThrows(IllegalArgumentException::class.java) { ChatChange("owner", item, ChatAction.MOVE) }
    }
    assertThrows(IllegalArgumentException::class.java) { ChatChange("owner", other, ChatAction.MOVE, collectionId = "studio") }
    val delete = ChatChange("owner", other, ChatAction.DELETE)
    assertEquals("runs:delete", delete.action.channel)
    assertEquals(args(other.id), delete.args)
    delete.verify(JsonNull)
    delete.verify(buildJsonObject { put("\$undefined", true) })
    for (wrong in listOf(row, JsonPrimitive(true), buildJsonObject { put("\$undefined", false) },
        buildJsonObject { put("\$undefined", true); put("extra", 1) })) {
      assertThrows(UnknownDelivery::class.java) { delete.verify(wrong) }
    }
    for (status in listOf("running", "queued")) {
      assertFalse(ChatState(link = Link.ONLINE).canChange(chat.copy(status = status), ChatAction.DELETE))
      assertThrows(IllegalArgumentException::class.java) { ChatChange("owner", chat.copy(status = status), ChatAction.DELETE) }
    }
  }

  @Test fun projectShortcutProtectsDraftAndAttachmentsAcrossNavigationAndRemoval() = scenario { server ->
    home()
    edit("personal")
    composeInProject(Mode.CHAT, "studio")
    assertTrue(state.value.projectHome)
    assertEquals("studio", state.value.target?.project)
    assertEquals("", state.value.draft)
    edit("work in progress")
    val file = Attachment("notes.txt", "text/plain", byteArrayOf(42))
    importFiles(beginPicker()) { listOf(file) }
    state.first { !it.importing }
    composeInProject(Mode.CHAT, "ideas")
    assertTrue(state.value.files.isEmpty())
    assertEquals("", state.value.draft)
    home()
    assertEquals("personal", state.value.draft)
    assertNull(state.value.target?.project)
    composeInProject(Mode.CHAT, "studio")
    assertEquals("work in progress", state.value.draft)
    assertSame(file, state.value.files.single())
    server.directory = data.copy(collections = emptyList())
    refresh()
    val back = state.first { !it.projectHome }
    assertNull(back.target?.project)
    assertTrue(back.files.isEmpty())
    assertEquals("personal", back.draft)
    composeInProject(Mode.WORK, "studio")
    assertFalse(state.value.projectHome)
  }

  @Test fun movingKeepsTheChatDraftSpaceAndTranscriptAndRejectsStaleChoices() = scenario { server ->
    edit("draft")
    val original = state.value
    changeChat(original, chat, ChatAction.MOVE, collectionId = "gone")
    changeChat(original, other, ChatAction.MOVE, collectionId = "studio")
    changeChat(original, chat, ChatAction.MOVE)
    assertNull(state.value.change)
    assertTrue(server.requests.isEmpty())
    changeChat(original, chat, ChatAction.MOVE, collectionId = "studio")
    val moved = state.first { it.selected?.project == "studio" }
    assertEquals(original.selection, moved.selection)
    assertEquals(original.target, moved.target)
    assertEquals(original.draft, moved.draft)
    assertSame(original.messages, moved.messages)
    changeChat(original, chat, ChatAction.MOVE, collectionId = "ideas")
    assertNull(state.value.change)
    changeChat(moved, moved.selected!!, ChatAction.MOVE)
    state.first { it.change == null && it.selected?.project == null }
    assertEquals(listOf("studio", null), server.requests.map { it.collectionId })
  }

  @Test fun receiptCheckReadsCurrentProjectWithoutRevertingANewerMove() = scenario { server ->
    server.lose = true
    changeChat(state.value, chat, ChatAction.MOVE, collectionId = "studio")
    state.first { it.change?.uncertain == true }
    server.directory = data.copy(chats = listOf(chat.copy(project = "ideas"), other))
    refresh()
    state.first { it.selected?.project == "ideas" }
    server.lose = false
    checkChange()
    val after = state.first { it.change == null }
    assertEquals("ideas", after.selected?.project)
    assertSame(server.requests.first(), server.requests.last())
  }

  @Test fun deleteKeepsDraftAndQueuedFilesUntilAcknowledgedAndClearsOnlyItsChat() = scenario { server ->
    server.directory = data.copy(chats = listOf(chat.copy(status = "running"), other))
    refresh()
    state.first { it.selected?.active == true }
    edit("queued")
    send()
    send("codex")
    assertEquals("queued", state.value.queue!!.rows.single().text)
    // The phone goes to background while the host finishes the turn. This pauses auto-delivery.
    pause()
    server.directory = data
    start()
    state.first { it.online && it.selected?.active == false }
    assertEquals(PauseReason.CONNECTION, state.value.queue?.pause)
    edit("local draft")
    val file = Attachment("draft.txt", "text/plain", byteArrayOf(1))
    importFiles(beginPicker()) { listOf(file) }
    state.first { !it.importing }
    server.lose = true
    changeChat(state.value, chat, ChatAction.DELETE)
    assertNotNull(state.value.change)
    val waiting = state.first { it.change?.uncertain == true }
    assertEquals("local draft", waiting.draft)
    assertSame(file, waiting.files.single())
    assertEquals(PauseReason.DELETE, waiting.queue?.pause)
    assertFalse(waiting.canSend)
    select(other)
    edit("other draft")
    server.directory = data.copy(chats = listOf(other))
    pause()
    server.lose = false
    start()
    val reconnected = state.first { it.online }
    assertTrue(chat in reconnected.directory.chats)
    assertTrue(chat.id in reconnected.queues)
    checkChange()
    val acknowledged = state.first { it.change == null && chat.id !in it.queues }
    assertEquals(other.id, acknowledged.selectedId)
    assertEquals("other draft", acknowledged.draft)
    assertSame(server.requests.first(), server.requests.last())
    server.directory = data
    refresh()
    state.first { chat in it.directory.chats }
    select(chat)
    assertEquals("", state.value.draft)
    assertTrue(state.value.files.isEmpty())
  }

  @Test fun refusedDeletePreservesOpenChatAndDraft() = scenario { server ->
    server.refuse = true
    edit("keep")
    changeChat(state.value, chat, ChatAction.DELETE)
    val after = state.first { it.changeRefused }
    assertEquals(chat, after.selected)
    assertEquals("keep", after.draft)
    assertEquals("Hello one", after.messages.single().text)
  }

  @Test fun staleSearchCannotReplaceNewResultsAndOlderHostsUseSavedMessages() = scenario { server ->
    search("blocked")
    server.searching.await()
    search("newer")
    state.first { it.search.items.singleOrNull()?.title == "newer" }
    server.release.complete(Unit)
    delay(40)
    assertEquals("newer", state.value.search.items.single().title)
    search("hello")
    val result = state.first { it.search.saved }
    openHit(result.search.items.single())
    val opened = state.first { it.match != null }
    assertEquals("Hello one", opened.messages.single().text)
    assertTrue(opened.match!!.matches(opened.messages.single()))
    latest()
    state.first { it.match == null && it.historyReady }
  }

  @Test fun unknownChangeBlocksSendsAndRechecksOriginalAcrossReconnects() = scenario { server ->
    server.lose = true
    changeChat(state.value, chat, ChatAction.RENAME, "First attempt")
    state.first { it.change?.uncertain == true }
    select(other)
    edit("keep draft")
    send()
    assertFalse(state.value.canSend)
    changeChat(state.value, other, ChatAction.PIN)
    pause()
    server.lose = false
    server.directory = data.copy(chats = listOf(chat.copy(title = "Newer on desktop"), other))
    start()
    state.first { it.online }
    checkChange()
    val after = state.first { it.change == null && it.directory.chats.first().title == "Newer on desktop" }
    assertSame(server.requests.first(), server.requests.last())
    assertEquals(2, server.requests.size)
    assertEquals(other.id, after.selectedId)
    assertEquals("keep draft", after.draft)
    assertTrue(after.canSend)
  }

  @Test fun archiveFencesStaleReadsAndKeepsOnlyMatchingNavigationAndDraft() = scenario { server ->
    edit("still here")
    server.barrier = CompletableDeferred()
    refresh()
    server.reading.await()
    changeChat(state.value, other, ChatAction.ARCHIVE)
    val archived = state.first { it.directory.chats.size == 1 }
    assertEquals(chat.id, archived.selectedId)
    server.barrier!!.complete(Unit)
    delay(350)
    assertEquals(listOf(chat), state.value.directory.chats)
    changeChat(state.value, chat, ChatAction.ARCHIVE)
    state.first { it.directory.chats.isEmpty() && it.selectedId == null }
    server.directory = data
    refresh()
    state.first { it.directory.chats.isNotEmpty() }
    select(chat)
    assertEquals("still here", state.value.draft)
  }

  @Test fun explicitRefusalDoesNotChangeConversation() = scenario { server ->
    server.refuse = true
    changeChat(state.value, chat, ChatAction.ARCHIVE)
    state.first { it.changeRefused }
    assertEquals(chat, state.value.selected)
    assertNull(state.value.change)
  }

  @Test fun searchExcerptsKeepReadableLabelsAndCode() {
    val markdown = "## Key **bindings**\n\nTry [Search](https://example.org) and `cmd+k`.\n\n```kt\nfind()\n```"
    assertEquals("Key bindings Try Search and cmd+k. find()", Markdown.excerpt(markdown))
  }

  @Test fun pendingQueueWritesBlockProjectMovesAndDeletion() {
    val entry = QueueEntry(chat, "queued", emptyList(), data.settings(chat))
    for (status in listOf(QueueStatus.SENDING, QueueStatus.UNKNOWN)) {
      val queue = PhoneQueue(listOf(entry.copy(status = status)))
      val busy = ChatState(link = Link.ONLINE, directory = data, queues = mapOf(chat.id to queue))
      assertFalse(busy.canChange(chat, ChatAction.DELETE))
      assertFalse(busy.canChange(chat, ChatAction.MOVE))
      assertTrue(busy.canChange(other, ChatAction.DELETE))
    }
  }

  @Test fun pairedProjectMoveRemovalAndDeletionReplay() {
    assumeTrue(System.getenv("MAINS_ANDROID_FIXTURE") == "1")
    runBlocking {
      val client = MainsClient()
      val computer = client.pair("http://127.0.0.1:18789".toHttpUrl(), "android-test", "QA", "0.1")
      client.connect(computer).use { server ->
        val data = server.directory(null)
        val project = data.collections.single()
        assertEquals("plan", project.id)
        val target = Destination(data.spaces.last(), Mode.WORK, project.id)
        val id = server.perform(Command.start(data, target, "Sketches for the new studio"))
        val active = server.current(id, data.account)!!
        assertEquals(project.id, active.project)
        server.perform(Command.abort(data.copy(chats = listOf(active)), active))
        val chat = server.current(id, data.account)!!
        val original = server.history(id)
        server.change(ChatChange(data.account, chat, ChatAction.MOVE))
        val outside = server.current(id, data.account)!!
        assertNull(outside.project)
        val move = ChatChange(data.account, outside, ChatAction.MOVE, collectionId = project.id)
        server.change(move)
        server.change(move)
        val moved = server.current(id, data.account)!!
        assertEquals(project.id, moved.project)
        assertEquals(chat.spaceId, moved.spaceId)
        assertEquals(original, server.history(id))
        val delete = ChatChange(data.account, moved, ChatAction.DELETE)
        server.change(delete)
        server.change(delete)
        assertNull(server.current(id, data.account))
        assertFalse(server.search(data.account, "studio", null).items.any { it.id == id })
      }
    }
  }

  @Test fun lostDeleteReplyRequiresExplicitConfirmationBeforeCleanup() {
    assumeTrue(System.getenv("MAINS_ANDROID_FIXTURE") == "1")
    runBlocking {
      withTimeout(12000) {
        val client = MainsClient()
        val computer = client.pair("http://127.0.0.1:18789".toHttpUrl(), "android-test", "QA", "0.1")
        val id = client.connect(computer).use { server ->
          val data = server.directory(null)
          val id = server.perform(Command.start(data, Destination(data.spaces.first(), Mode.CHAT), "Lose delete receipt"))
          val run = server.current(id, data.account)!!
          server.perform(Command.abort(data.copy(chats = listOf(run)), run))
          id
        }
        val session = ChatSession(this, "fixture") { client.connect(computer) }
        try {
          session.start()
          val initial = session.state.first { it.online }
          val request = initial.directory.chats.single { it.id == id }
          session.select(request)
          session.state.first { it.historyReady }
          session.edit("retain until confirmed")
          session.changeChat(session.state.value, request, ChatAction.DELETE)
          val waiting = session.state.first { it.online && it.change?.uncertain == true }
          assertEquals(id, waiting.selectedId)
          assertEquals("retain until confirmed", waiting.draft)
          assertFalse(waiting.canSend)
          session.checkChange()
          val done = session.state.first { it.change == null }
          assertFalse(done.changeRefused)
          assertNull(done.selectedId)
          assertFalse(done.directory.chats.any { it.id == id })
          assertTrue(done.messages.isEmpty())
        } finally {
          session.dispose()
        }
      }
    }
  }

  @Test fun reconnectAfterLostRenameReceiptUsesTheOriginalCommand() {
    assumeTrue(System.getenv("MAINS_ANDROID_FIXTURE") == "1")
    runBlocking {
      withTimeout(12000) {
        val client = MainsClient()
        val computer = client.pair("http://127.0.0.1:18789".toHttpUrl(), "android-test", "QA", "0.1")
        val id = client.connect(computer).use { server ->
          val data = server.directory(null)
          val id = server.perform(Command.start(data, Destination(data.spaces.first(), Mode.CHAT), "Check a receipt"))
          val run = server.current(id, data.account)!!
          server.perform(Command.abort(data.copy(chats = listOf(run)), run))
          id
        }
        val session = ChatSession(this, "fixture") { client.connect(computer) }
        try {
          session.start()
          val connected = session.state.first { it.online }
          val chat = connected.directory.chats.single { it.id == id }
          session.select(chat)
          val opened = session.state.first { it.historyReady }
          val title = "Lose rename receipt"
          session.changeChat(opened, chat, ChatAction.RENAME, title)
          session.state.first { it.online && it.change?.uncertain == true && it.selected?.title == title }
          session.checkChange()
          val verified = session.state.first { it.change == null }
          assertFalse(verified.changeRefused)
          assertEquals(title, verified.selected?.title)
          session.changeChat(verified, verified.selected!!, ChatAction.ARCHIVE)
          session.state.first { it.selectedId == null && it.change == null }
        } finally {
          session.dispose()
        }
      }
    }
  }

  @Test fun exerciseOrganizationAgainstPairedAndroidFixture() {
    assumeTrue(System.getenv("MAINS_ANDROID_FIXTURE") == "1")
    runBlocking {
      val client = MainsClient()
      val computer = client.pair("http://127.0.0.1:18789".toHttpUrl(), "android-test", "QA", "0.1")
      client.connect(computer).use { server ->
        val initial = server.directory(null)
        val id = server.perform(Command.start(initial, Destination(initial.spaces.first(), Mode.CODE, "app"), "Orbit sample"))
        val run = server.current(id, initial.account)!!
        server.perform(Command.abort(initial.copy(chats = listOf(run)), run))
        val stopped = server.current(id, initial.account)!!
        val pinned = ChatChange(initial.account, stopped, ChatAction.PIN)
        server.change(pinned)
        server.change(pinned)
        val data = server.directory(id)
        assertTrue(data.codePins && data.organization)
        val favorite = data.chats.single { it.id == id }
        assertTrue(favorite.pinned)
        server.change(ChatChange(data.account, favorite, ChatAction.UNPIN))
        val rename = ChatChange(data.account, stopped, ChatAction.RENAME, "  Orbital itinerary ")
        server.change(rename)
        val renamed = server.search(data.account, "orbital", null).items.single { it.id == id }
        assertEquals("Orbital itinerary", renamed.title)
        server.change(ChatChange(data.account, stopped, ChatAction.ARCHIVE))
        assertNull(server.current(id, data.account))
        assertTrue(server.search(data.account, "orbital", null).items.none { it.id == id })
      }
    }
  }
}
