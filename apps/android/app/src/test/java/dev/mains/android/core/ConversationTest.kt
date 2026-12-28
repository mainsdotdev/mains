package dev.mains.android.core

import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class ConversationTest {
  private val space = Space("studio", "Studio", "codex", Mode.CHAT, "default")
  private val chat = Chat("run1", "Question", "codex", Mode.CHAT, space.id)
  private val directory = Directory("test", listOf(space), listOf(chat),
    listOf(Workspace("local", "Mains")), listOf(Option("plan", "Planning")), true)

  @Test fun validateDestinationAndFreezeReceipt() {
    val code = Destination(space, Mode.CODE)
    assertThrows(IllegalArgumentException::class.java) { Command.start(directory, code, "hi") }
    assertThrows(IllegalArgumentException::class.java) { Command.start(directory, code.copy(project = "plan"), "hi") }
    val command = Command.start(directory, code.copy(project = "local", model = "chosen"), "hello")
    val args = command.args.single().jsonObject
    assertEquals("chosen", args.string("model"))
    assertEquals("local", args.string("workspaceId"))
    assertEquals("developer", args.string("mode"))
    assertNull(args["collectionId"])
    assertEquals("test", args.string("accountId"))
    assertEquals("hello", args.string("goal"))
    val work = Command.start(directory, Destination(space, Mode.WORK, "plan"), "hi")
    assertNotEquals(command.id, work.id)
    assertEquals("plan", work.args.first().jsonObject.string("collectionId"))
    assertNull(work.args.first().jsonObject["workspaceId"])
    val reply = Command.reply(directory, chat, "answer")
    assertEquals("runs:continue", reply.channel)
    val target = reply.args.first().jsonObject.getValue("expectedTarget").jsonObject
    assertEquals("codex", target.string("providerId"))
    assertEquals(space.id, target.string("spaceId"))
    assertNull(Command.reply(directory.copy(targetGuard = false), chat, "reply").args.first().jsonObject["expectedTarget"])
    for (blocked in listOf(chat.copy(readOnly = true), chat.copy(status = "running"))) {
      assertThrows(IllegalArgumentException::class.java) {
        Command.reply(directory.copy(chats = listOf(blocked)), blocked, "no")
      }
    }
  }

  private fun snapshot(text: String, run: String = "run1", live: Boolean = true, child: Boolean = false) =
    buildJsonObject {
      put("runId", run)
      putJsonObject("event") {
        put("type", "artifact")
        put("kind", "report")
        put("streamId", "abc")
        put("content", text)
        putJsonObject("metadata") {
          put("streaming", live)
          put("source", "assistant.message_delta")
          if (child) put("agentId", "other")
        }
      }
    }

  @Test fun cumulativeFramesNeverDuplicateOrCrossConversations() {
    val page = Transcript(chat.id)
    assertFalse(page.accept(snapshot("Hidden", child = true)))
    assertFalse(page.accept(snapshot("Other chat", "run2")))
    assertTrue(page.accept(snapshot("Mer")))
    assertTrue(page.accept(snapshot("Merhaba")))
    assertEquals("Merhaba", page.rows.single().text)
    assertTrue(page.rows.single().live)
    page.accept(snapshot("Merhaba!", live = false))
    assertFalse(page.accept(snapshot("late")))
    val saved = messages(Json.parseToJsonElement("""
      [{"id":7,"runId":"run1","kind":"report","metadata":{"streamId":"abc"},"content":"Saved"}]
    """).jsonArray, chat.id)
    page.replace(saved)
    assertFalse(page.accept(snapshot("stale")))
    assertEquals("Saved", page.rows.single().text)
    assertFalse(page.rows.single().live)
    val interrupted = Transcript(chat.id)
    interrupted.accept(snapshot("partial"))
    interrupted.finish()
    assertFalse(interrupted.accept(snapshot("after stop")))
    assertFalse(interrupted.rows.single().live)
  }

  @Test fun onlyTheAcknowledgedRunCanDisplayPreReceiptText() = runBlocking {
    val releaseReceipt = CompletableDeferred<Unit>()
    val observed = CompletableDeferred<Unit>()
    val server = object : Backend {
      override val events = Channel<Push>()
      override suspend fun directory(viewed: String?) =
        if (viewed == null) directory else directory.copy(chats = listOf(chat.copy(id = viewed, status = "running")))
      override suspend fun history(id: String) = emptyList<Message>()
      override suspend fun cards(provider: String) = emptyList<Card>()
      override suspend fun models(provider: String) = emptyList<Option>()
      override fun close() = Unit
      override suspend fun perform(command: Command): String {
        events.send(Push("runs:ephemeralEvent", snapshot("first", "new")))
        events.send(Push("runs:ephemeralEvent", snapshot("private", "other")))
        observed.complete(Unit)
        releaseReceipt.await()
        return "new"
      }
    }
    val session = ChatSession(this, "Demo", demo = true) { server }
    try {
      withTimeout(3_000) {
        session.start()
        session.state.first { it.online }
        session.edit("Hello")
        session.send()
        observed.await()
        assertTrue(session.state.value.messages.isEmpty())
        releaseReceipt.complete(Unit)
        val selected = session.state.first { it.selectedId == "new" }
        assertEquals(listOf("Hello", "first"), selected.messages.map { it.text })
        assertTrue(selected.messages.first().fromUser)
      }
    } finally {
      session.dispose()
    }
  }

  private fun fixture() = System.getenv("MAINS_ANDROID_FIXTURE") == "1"
  private suspend fun MainsClient.paired() =
    pair("http://127.0.0.1:18789".toHttpUrl(), "android-test", "Test", "0.1")

  @Test fun executeContinueAndAbortOverProductionCodec() {
    assumeTrue(fixture())
    runBlocking {
      val client = MainsClient()
      client.connect(client.paired()).use { server ->
        val data = server.directory(null)
        val send = Command.start(data, Destination(data.spaces.first(), Mode.CODE, "app"), "Test code")
        val id = server.perform(send)
        assertEquals(id, server.perform(send))
        val page = Transcript(id)
        var updates = 0
        withTimeout(12_000) {
          for (event in server.events) {
            if (event.payload.string("runId") != id) continue
            if (event.channel == "runs:ephemeralEvent" && page.accept(event.payload)) updates++
            if (event.payload.string("status") == "succeeded") break
          }
        }
        assertTrue(updates > 2)
        page.replace(server.history(id))
        assertEquals(2, page.rows.size)
        assertEquals("Test code", page.rows.first().text)
        assertTrue(page.rows.last().text.startsWith("The Android client"))
        val done = server.directory(id)
        val selected = done.chats.first { it.id == id }
        assertEquals(id, server.perform(Command.reply(done, selected, "Follow-up")))
        val active = server.directory(id)
        assertEquals(id, server.perform(Command.abort(active, active.chats.first { it.id == id })))
        assertEquals("canceled", server.directory(id).chats.first { it.id == id }.status)
        assertEquals("Follow-up", server.history(id).last().text)
      }
    }
  }

  @Test fun consentRefusalAndLostReceiptDoNotPostTwice() {
    assumeTrue(fixture())
    runBlocking {
      val client = MainsClient()
      val saved = client.paired()
      val session = ChatSession(this, "Test") { client.connect(saved) }
      try {
        session.start()
        withTimeout(15_000) {
          session.state.first { it.online }
          session.edit("/refuse")
          session.send()
          assertEquals("codex", session.state.value.disclosure)
          session.send("codex")
          session.state.first { it.notice == Notice.REFUSED }
          assertEquals("/refuse", session.state.value.draft)
          session.edit("/disconnect")
          session.send()
          session.send()
          session.state.first { it.notice == Notice.RETRY && it.online && it.directory.chats.any { c -> c.title == "/disconnect" } }
          session.retry()
          val accepted = session.state.first { it.selected != null && !it.sending }
          assertTrue(accepted.draft.isEmpty())
          val rows = session.state.first { it.messages.isNotEmpty() }.messages
          assertEquals(1, rows.count { it.fromUser })
          session.edit("unsent")
          session.home()
          assertTrue(session.state.value.draft.isEmpty())
          session.select(session.state.value.directory.chats.first { it.id == accepted.selectedId })
          assertEquals("unsent", session.state.value.draft)
          session.pause()
          session.start()
          session.state.first { it.online && it.selected?.active == false && it.messages.size == 2 }
        }
      } finally {
        session.dispose()
      }
    }
  }
}
