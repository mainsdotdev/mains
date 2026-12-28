package dev.mains.android.core

import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ForkSessionTest {
  private class Server(val demo: DemoBackend) : Backend by demo {
    val calls = mutableListOf<ForkCommand>()
    var reply: suspend (ForkCommand) -> JsonElement = demo::fork
    var failRead = false
    var omitParent = false
    var account = "demo"
    override suspend fun fork(command: ForkCommand): JsonElement {
      calls.add(command)
      return reply(command)
    }
    override suspend fun directory(viewed: String?): Directory {
      if (failRead && viewed?.startsWith("fork:") == true) throw Disconnected()
      val data = demo.directory(viewed).copy(account = account)
      return if (omitParent && viewed != "journal") data.copy(chats = data.chats.filterNot { it.id == "journal" }) else data
    }
  }

  private fun runSession(test: suspend ChatSession.(Server, ChatState) -> Unit) = runBlocking {
    withTimeout(5000) {
      val server = Server(DemoBackend(this) { it.toString() })
      val session = ChatSession(this, "Test") { server }
      try {
        session.start()
        session.select(session.state.first { it.online }.directory.chats.single { it.id == "journal" })
        session.test(server, session.state.first { it.historyReady })
      } finally {
        session.dispose()
      }
    }
  }

  @Test fun staleOrUnapprovedSelectionCannotForkAndDoubleTapOnlySubmitsOnce() = runSession { server, source ->
    fork(source, "note:26")
    assertTrue(needsConsent("codex"))
    fork(source.copy(selection = source.selection - 1), "note:26", true)
    fork(source.copy(replyForks = mapOf("note:26" to ReplyFork("wrong"))), "note:26", true)
    fork(source, "question:26", true)
    assertNull(state.value.fork)
    assertTrue(needsConsent("codex"))
    fork(source, "note:26", true)
    fork(source, "note:26", true)
    val child = state.first { it.historyReady && it.selectedId != source.selectedId }
    assertFalse(needsConsent("codex"))
    assertEquals(1, server.calls.size)
    assertEquals("note:26", child.messages.last().id)
    assertEquals(52, server.demo.history(requireNotNull(child.selectedId)).size)
    assertEquals(56, server.demo.history("journal").size)
    assertEquals(child.selectedId, server.calls.single().verify(server.demo.fork(server.calls.single())))
    assertEquals(source.settings, child.settings)
    assertEquals(source.selected?.spaceId, child.selected?.spaceId)
    assertFalse(requireNotNull(child.selected).pinned)
  }

  @Test fun olderPageReadingPositionDraftAndFilesRemainWithParent() = runSession { _, source ->
    historyPage(HistoryDirection.OLDER)
    val page = state.first { it.history.revision > source.history.revision }
    val spot = ReadingAnchor("note:22", -52)
    rememberReadingPosition(page.selection, spot)
    edit("Unsent text")
    val file = Attachment("example.txt", "text/plain", byteArrayOf(1))
    importFiles(beginPicker()) { listOf(file) }
    val ready = state.first { it.files.isNotEmpty() && !it.importing }
    fork(ready, "note:22", true)
    val child = state.first { it.selectedId != page.selectedId && it.historyReady }
    assertEquals("", child.draft)
    assertTrue(child.files.isEmpty())
    assertNull(child.queue)
    assertEquals("note:22", child.messages.last().id)
    backFromChat()
    val parent = state.first { it.selectedId == page.selectedId && it.historyReady }
    assertEquals(page.messages, parent.messages)
    assertEquals(spot, parent.restoreAnchor)
    assertEquals("Unsent text", parent.draft)
    assertEquals(listOf(file), parent.files)
  }

  @Test fun backFetchesTheOriginalWhenItFallsOutsideTheRecentList() = runSession { server, source ->
    server.omitParent = true
    fork(source, "note:26", true)
    state.first { it.historyReady && it.selectedId != "journal" && it.directory.chats.none { c -> c.id == "journal" } }
    backFromChat()
    val restored = state.first { it.historyReady && it.selectedId == "journal" }
    assertEquals(source.messages, restored.messages)
    assertEquals(source.selected, restored.selected)
  }

  @Test fun ambiguousReplyCanBeCheckedFromHomeWithOriginalIdentity() = runSession { server, source ->
    server.reply = { server.demo.fork(it); JsonNull }
    fork(source, null, true)
    state.first { it.fork?.stage == ForkStage.UNCERTAIN }
    home()
    edit("New chat")
    dismissFork()
    assertFalse(state.value.canSend)
    send()
    server.reply = server.demo::fork
    checkFork()
    val home = state.first { it.fork?.stage == ForkStage.CREATED }
    assertNull(home.selectedId)
    assertTrue(home.canSend)
    assertSame(server.calls.first(), server.calls.last())
    assertEquals(2, server.calls.size)
    assertEquals(source.directory.chats.size + 1, home.directory.chats.size)
    checkFork()
    val child = state.first { it.historyReady && it.selectedId == home.fork?.child }
    assertEquals("note:28", child.messages.last().id)
    assertEquals(2, server.calls.size)
  }

  @Test fun lateReceiptNeverTakesOverAnotherConversation() = runSession { server, source ->
    val wait = CompletableDeferred<Unit>()
    server.reply = { wait.await(); server.demo.fork(it) }
    fork(source, "note:26", true)
    select(source.directory.chats.single { it.id == "trip" })
    state.first { it.historyReady }
    wait.complete(Unit)
    val trip = state.first { it.fork?.stage == ForkStage.CREATED }
    assertEquals("trip", trip.selectedId)
    assertTrue(trip.messages.none { it.id == "note:26" })
    dismissFork()
    assertNull(state.value.fork)
  }

  @Test fun acknowledgedForkOnlyRetriesChildRead() = runSession { server, source ->
    server.failRead = true
    fork(source, "note:26", true)
    val failed = state.first { it.fork?.stage == ForkStage.UNAVAILABLE }
    assertEquals("journal", failed.selectedId)
    edit("Parent")
    assertTrue(state.value.canSend)
    server.failRead = false
    checkFork()
    state.first { it.historyReady && it.selectedId == failed.fork?.child }
    assertEquals(1, server.calls.size)
  }

  @Test fun accountReplacementDropsOldReceiptAndNavigation() = runSession { server, source ->
    val wait = CompletableDeferred<Unit>()
    val started = CompletableDeferred<Unit>()
    server.reply = { command ->
      started.complete(Unit)
      withContext(NonCancellable) {
        wait.await()
        buildJsonObject { put("sourceRunId", command.source.id); put("runId", "old-child") }
      }
    }
    fork(source, "note:26", true)
    started.await()
    try {
      server.account = "new"
      refresh()
      state.first { it.directory.account == "new" }
    } finally { wait.complete(Unit) }
    yield()
    assertNull(state.value.fork)
    assertNull(state.value.selectedId)
    assertTrue(needsConsent("codex"))
  }
}
