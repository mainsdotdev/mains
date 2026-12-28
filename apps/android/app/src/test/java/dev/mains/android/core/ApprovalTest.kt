package dev.mains.android.core

import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assume.assumeTrue
import org.junit.Assert.*
import org.junit.Test

class ApprovalTest {
  private val chat = Chat("r", "Run", "codex", Mode.CHAT, "s", status = "running")
  private val row = buildJsonObject {
    put("kind", "tool_approval")
    put("requestId", "req")
    put("approvalToken", "opaque")
    put("toolName", "Bash")
    put("runId", "r")
    putJsonObject("toolInput") { put("command", "pwd") }
    put("expiresAt", System.currentTimeMillis() + 60_000)
  }
  private val tool = requireNotNull(ToolApproval.parse(row))

  @Test fun payloadAndScope() {
    for (kind in listOf("other", "unknown"))
      assertNull(ToolApproval.parse(JsonObject(row + ("kind" to JsonPrimitive(kind)))))
    assertNull(ToolApproval.parse(JsonObject(row - "expiresAt")))
    assertTrue(tool.allowsSession("codex"))
    assertFalse(tool.allowsSession("claude_code"))
    assertFalse(tool.copy(unchecked = true).allowsSession("codex"))
    assertFalse(tool.copy(onceOnly = true).allowsSession("codex"))
    for (decision in Decision.entries) {
      val command = ApprovalCommand(tool.key, decision)
      val arg = command.args.single().jsonObject
      assertEquals("opaque", arg.string("approvalToken"))
      assertEquals("req", arg.string("requestId"))
      assertEquals(decision != Decision.DENY, arg.flag("approved"))
      assertEquals(if (decision == Decision.SESSION) "acceptForSession" else null, arg.string("answer"))
      assertNull(arg["runId"])
    }
    val legacy = requireNotNull(ToolApproval.parse(JsonObject(row - "approvalToken")))
    assertNull(ApprovalCommand(legacy.key, Decision.ONCE).args.first().jsonObject["approvalToken"])
  }

  private inner class Host : Backend {
    override val events = Channel<Push>(16)
    var waiting = listOf(tool)
    var chats = listOf(chat, chat.copy(id = "other"))
    var account = "test"
    val sent = mutableListOf<ApprovalCommand>()
    var failure: Exception? = null
    var hold: CompletableDeferred<Unit>? = null
    override suspend fun directory(viewed: String?) = Directory(account, chats = chats)
    override suspend fun history(id: String) = emptyList<Message>()
    override suspend fun cards(provider: String) = emptyList<Card>()
    override suspend fun models(provider: String) = emptyList<Option>()
    override suspend fun perform(command: Command) = error("Unexpected")
    override fun close() = Unit
    override suspend fun approvals(runId: String?): List<ToolApproval> {
      val values = waiting.filter { runId == null || it.key.run == runId }.map { it.copy() }
      hold?.await()
      return values
    }
    override suspend fun respond(command: ApprovalCommand) {
      sent.add(command)
      failure?.let { throw it }
      waiting = waiting.filterNot { it.key == command.key }
    }
  }

  private suspend fun ChatSession.review(status: Delivery = Delivery.READY) =
    state.first { it.approvals.reviews.singleOrNull()?.delivery == status }.approvals.reviews.single().request

  private fun exercise(host: Host, check: suspend ChatSession.() -> Unit) = runBlocking {
    val session = ChatSession(this, "Test") { host }
    try {
      withTimeout(4000) {
        session.start()
        session.state.first { it.online && chat.id in it.approvals.waiting }
        session.select(host.chats.first())
        session.check()
      }
    } finally {
      session.dispose()
    }
  }

  @Test fun onlySelectedWritableRunCanDecideOnce() {
    val host = Host()
    exercise(host) {
      val old = review()
      select(host.chats.last())
      decide(old, Decision.ONCE)
      select(chat)
      val current = review()
      decide(old, Decision.DENY)
      decide(current, Decision.ONCE)
      decide(current, Decision.DENY)
      state.first { it.approvals.reviews.isEmpty() }
      assertEquals(Decision.ONCE, host.sent.single().decision)
    }
    val replica = Host().apply { chats = listOf(chat.copy(readOnly = true)) }
    exercise(replica) {
      yield()
      assertTrue(state.value.approvals.reviews.isEmpty())
      decide(tool, Decision.ONCE)
      assertTrue(replica.sent.isEmpty())
    }
  }

  @Test fun uncertainDeliverySurvivesReconnectAndReplaysOnlyTheFrozenCommand() {
    val host = Host().apply { failure = UnknownDelivery() }
    exercise(host) {
      decide(review(), Decision.DENY)
      review(Delivery.UNCERTAIN)
      pause()
      assertTrue(state.value.approvals.reviews.isEmpty())
      start()
      val fresh = review(Delivery.UNCERTAIN)
      decide(fresh, Decision.ONCE)
      assertEquals(1, host.sent.size)
      host.failure = Refused()
      decide(fresh, null)
      val stillLocked = review(Delivery.UNCERTAIN)
      assertSame(host.sent[0], host.sent[1])
      host.failure = null
      decide(stillLocked, null)
      state.first { it.approvals.reviews.isEmpty() }
      assertSame(host.sent[0], host.sent[2])
    }
  }

  @Test fun freshEvidenceAndIncarnationAreRequiredBeforeDispatch() {
    val host = Host()
    exercise(host) {
      val old = review()
      val newer = tool.copy(key = tool.key.copy(token = "new"), unchecked = true)
      host.waiting = listOf(newer)
      decide(old, Decision.ONCE)
      state.first { it.approvals.reviews.firstOrNull()?.request == newer }
      val current = review()
      decide(current, Decision.SESSION)
      decide(old, Decision.ONCE)
      assertTrue(host.sent.isEmpty())
      host.events.send(Push("runs:toolApprovalResolved", row))
      yield()
      assertEquals(newer, review())
      host.waiting = emptyList()
      host.events.send(Push("runs:toolApprovalResolved", buildJsonObject {
        put("requestId", "req")
        put("approvalToken", "new")
      }))
      state.first { it.approvals.reviews.isEmpty() }
      assertTrue(host.sent.isEmpty())
    }
  }

  @Test fun resolvingOneOfSeveralRequestsLeavesOthersIntact() {
    val next = tool.copy(key = ApprovalKey(chat.id, "second", "opaque-2"), name = "Edit")
    val other = tool.copy(key = ApprovalKey("other", "third", "opaque-3"))
    val host = Host().apply { waiting = listOf(tool, next, other) }
    exercise(host) {
      val reviews = state.first { it.approvals.reviews.size == 2 }.approvals.reviews
      assertEquals(listOf(tool, next), reviews.map { it.request })
      decide(reviews.last().request, Decision.DENY)
      val first = review()
      assertEquals(tool, first)
      assertEquals(next.key, host.sent.single().key)
      decide(first, Decision.ONCE)
      state.first { it.approvals.reviews.isEmpty() }
      assertEquals(listOf(next.key, tool.key), host.sent.map { it.key })
      assertEquals(setOf("other"), state.value.approvals.waiting)
      select(host.chats.last())
      assertEquals(other, review())
    }
  }

  @Test fun expiryWhileCheckingCannotSend() {
    val host = Host().apply { waiting = listOf(tool.copy(expires = System.currentTimeMillis() + 450)) }
    exercise(host) {
      val current = review()
      host.hold = CompletableDeferred()
      decide(current, Decision.ONCE)
      state.first { it.approvals.reviews.isEmpty() }
      host.hold?.complete(Unit)
      decide(current, Decision.ONCE)
      yield()
      assertTrue(host.sent.isEmpty())
    }
  }

  @Test fun refusalCanBeReviewedAndChangingAccountInvalidatesThePrompt() {
    val host = Host().apply { failure = Refused() }
    exercise(host) {
      decide(review(), Decision.ONCE)
      val original = review(Delivery.REFUSED)
      host.account = "another"
      refresh()
      state.first { it.directory.account == "another" }
      decide(original, Decision.DENY)
      assertNull(state.value.selectedId)
      assertTrue(state.value.approvals.reviews.isEmpty())
      assertEquals(1, host.sent.size)
    }
  }

  @Test fun pairsReceivesEditApprovesOnceAndStreamsMath() {
    assumeTrue(System.getenv("MAINS_ANDROID_FIXTURE") == "1")
    runBlocking {
      val client = MainsClient()
      val computer = client.pair("http://127.0.0.1:18789".toHttpUrl(), "android-test", "Test", "0.1")
      val session = ChatSession(this, "Test", demo = true) { client.connect(computer) }
      try {
        withTimeout(12_000) {
          session.start()
          session.state.first { it.online }
          session.edit("/approve")
          session.send()
          val request = session.review()
          assertEquals("area.py", request.input.string("file_path"))
          assertEquals(session.state.value.selectedId, request.key.run)
          session.decide(request, Decision.ONCE)
          session.state.first {
            it.approvals.reviews.isEmpty() && it.selected?.active == false &&
              it.messages.lastOrNull()?.text == "Simulated edit approved."
          }
          session.edit("/math")
          session.send()
          val partial = session.state.first {
            it.selected?.active == true && it.messages.lastOrNull()?.text?.startsWith("The integral") == true
          }
          assertNotNull(MathMarkdown.parse(partial.messages.last().text))
          val full = session.state.first { it.selected?.active == false && it.messages.lastOrNull()?.text?.endsWith("$$") == true }
          val block = requireNotNull(MathMarkdown.parse(full.messages.last().text)).firstChild as MathBlock
          assertTrue(block.html.contains("\\frac{1}{3}"))
        }
      } finally {
        session.dispose()
      }
    }
  }
}
