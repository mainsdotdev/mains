package dev.mains.android.core

import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class RunDecisionTest {
  private val plan = Plan(42, "## Steps", PlanStatus.PENDING, false)
  private val questions = Questions(17, listOf(Question("What?", listOf("A")), Question("When?", emptyList())))
  private val chat = Chat("run", "Test", "codex", Mode.CHAT, "studio")
  private val exit = ToolApproval(ApprovalKey("run", "live", "opaque"), "ExitPlanMode", JsonObject(emptyMap()), "",
    System.currentTimeMillis() + 60_000, false, true, false)

  private fun json(value: String) = Json.parseToJsonElement(value).jsonObject

  @Test fun onlyLatestUnansweredForegroundQuestionRemains() {
    val q = json("""{"id":12,"runId":"run","kind":"report","metadata":{"source":"codex_async_questions",
      "questions":[{"title":" Ready? ","options":[" Yes ","","No"]},{"title":"Why?"}]}}""")
    val meta = q["metadata"]!!.jsonObject
    fun modify(change: String) = JsonObject(q + ("metadata" to JsonObject(meta + json(change))))
    val rows = messages(JsonArray(listOf(q)), "run")
    assertEquals(Questions(12, listOf(Question("Ready?", listOf("Yes", "No")), Question("Why?", emptyList()))),
      rows.single().proposal)
    for (extra in listOf("""{"isFromSubagent":true}""","""{"parentToolUseId":"child"}""",
      """{"asyncQuestionState":{"dismissed":true}}""","""{"asyncQuestionState":{"supersededBy":99}}""",
      """{"asyncQuestionAnswer":{"artifactId":12,"clientUserMessageId":"codex-async-answer-12","answers":["Yes","ok"]}}""")) {
      assertNull(latestQuestions(JsonArray(listOf(modify(extra)))))
    }
    assertNull(latestQuestions(JsonArray(listOf(q, json("""{"id":13,"kind":"user-prompt"}""")))))
    val reply = json("""{"id":13,"kind":"user-prompt","metadata":{"clientUserMessageId":"codex-async-answer-12",
      "asyncQuestionReply":{"artifactId":12,"answers":["Yes","ok"]}}}""")
    assertNull(latestQuestions(JsonArray(listOf(q, reply))))
    assertTrue(messages(JsonArray(listOf(q)), "run", latest = false).none { it.proposal != null })
  }

  @Test fun plansStayOutsideToolGroupsAndRetainReferences() {
    val calls = Json.parseToJsonElement("""[
      {"id":1,"toolName":"Read","status":"done"},
      {"id":2,"toolName":"create_plan","status":"done","input":"{\"plan\":\"## Ready\"}","metadata":{"planStatus":"applied"}},
      {"id":3,"toolName":"Exit Plan Mode","status":"done","input":{"type":"mains/deferred-plan","preview":"Short"}},
      {"id":4,"toolName":"Plan","status":"done","input":{"plan":"child"},"parentToolCallId":2},
      {"id":5,"toolName":"Plan","status":"done","input":{"plan":"child"},"metadata":{"isFromSubagent":true}}
    ]""").jsonArray
    val rows = messages(JsonArray(emptyList()), "run", calls)
    assertEquals(3, rows.size)
    val plans = rows.mapNotNull { it.proposal as? Plan }
    assertEquals(Plan(2, "## Ready", PlanStatus.APPLIED, false), plans.first())
    assertEquals(Plan(3, "Short", PlanStatus.PENDING, true, Reference(Source.PLAN, 3)), plans.last())
    val other = planProposal(json("""{"id":9,"toolName":"Plan","input":{"type":"mains/deferred-tool-output"},"status":"error"}"""))
    assertEquals(Reference(Source.INPUT, 9), other?.full)
    assertEquals(PlanStatus.FAILED, other?.status)
  }

  @Test fun filtersStaleReadOnlyActiveAndUnverifiedClaudePlans() {
    val base = ChatState(link = Link.ONLINE, selectedId = chat.id, historyReady = true, approvals = ApprovalState(loaded = true),
      directory = Directory("owner", chats = listOf(chat), planDecisions = true),
      messages = listOf(Message(false, "", "plan:42", proposal = plan)))
    assertTrue(base.offers(plan))
    assertFalse(base.copy(directory = base.directory.copy(planDecisions = false)).offers(plan))
    assertFalse(base.copy(historyReady = false).offers(plan))
    assertFalse(base.copy(link = Link.OFFLINE).offers(plan))
    assertFalse(base.copy(messages = base.messages + Message(false, "", "plan:43", proposal = plan.copy(id = 43))).offers(plan))
    for (other in listOf(chat.copy(readOnly = true), chat.copy(status = "running"))) {
      assertFalse(base.copy(directory = base.directory.copy(chats = listOf(other))).offers(plan))
    }
    val claude = chat.copy(provider = "claude_code", status = "running")
    val proposal = plan.copy(exit = true)
    val active = base.copy(directory = base.directory.copy(chats = listOf(claude)),
      messages = listOf(Message(false, "", "plan:42", proposal = proposal)))
    fun withApproval(request: ToolApproval) = active.copy(approvals =
      ApprovalState(reviews = listOf(Review(request, Delivery.READY, null)), loaded = true))
    assertFalse(active.offers(proposal))
    assertFalse(withApproval(exit.copy(expires = 1)).offers(proposal))
    assertFalse(withApproval(exit.copy(key = exit.key.copy(token = null))).offers(proposal))
    assertTrue(withApproval(exit).offers(proposal))
    val cmd = requireNotNull(RunDecision.create("owner", claude, proposal, RunAction.APPLY, approval = exit.key))
    assertEquals("opaque", cmd.payload.string("approvalToken"))
    assertEquals("live", cmd.payload.string("approvalRequestId"))
    assertNull(RunDecision.create("owner", claude, proposal, RunAction.DISMISS))
  }

  @Test fun typedActionsAndChecksCannotCrossTargets() {
    for (invalid in listOf(listOf("A"), listOf("A", " "), listOf("A", "ş".repeat(16001)))) {
      assertNull(RunDecision.create("owner", chat, questions, RunAction.ANSWER, invalid))
    }
    assertNull(RunDecision.create("owner", chat, questions, RunAction.APPLY))
    assertNull(RunDecision.create("owner", chat, plan, RunAction.SKIP))
    val cmd = requireNotNull(RunDecision.create("owner", chat, questions, RunAction.ANSWER, listOf(" A ", "now")))
    assertEquals(json("""{"runId":"run","accountId":"owner","artifactId":17,"answers":["A","now"]}"""), cmd.payload)
    val check = cmd.checkDelivery()
    assertNotEquals(check.commandId, cmd.commandId)
    assertTrue(check.checking)
    assertThrows(UnknownDelivery::class.java) { check.verify(json("""{"accepted":false}""")) }
    val dismiss = requireNotNull(RunDecision.create("owner", chat, questions, RunAction.SKIP))
    assertSame(dismiss, dismiss.checkDelivery())
    val apply = requireNotNull(RunDecision.create("owner", chat, plan, RunAction.APPLY))
    assertEquals(json("""{"runId":"run","accountId":"owner","toolCallId":42,"decision":"apply"}"""), apply.payload)
    assertThrows(UnknownDelivery::class.java) { apply.verify(json("""{"status":"dismissed"}""")) }
    assertEquals(PlanStatus.DISMISSED, apply.checkDelivery().verify(json("""{"status":"dismissed"}""")))
  }

  private inner class Host(val proposal: Proposal) : Backend {
    override val events = Channel<Push>(8)
    var account = "owner"
    var current = proposal
    val commands = mutableListOf<RunDecision>()
    var failCheck = false
    override suspend fun directory(viewed: String?) = Directory(account, chats = listOf(chat), planDecisions = true)
    override suspend fun cards(provider: String) = emptyList<Card>()
    override suspend fun models(provider: String) = emptyList<Option>()
    override suspend fun perform(command: Command) = error("Unexpected")
    override suspend fun history(id: String) = listOf(Message(false, "Message", "row", proposal = current))
    override suspend fun decide(command: RunDecision): JsonElement {
      commands.add(command)
      if (!command.checking) throw Disconnected()
      if (failCheck) throw Refused()
      return if (proposal is Plan) json("""{"status":"applied"}""") else json("""{"accepted":true}""")
    }
    override fun close() = Unit
  }

  private suspend fun ChatSession.ready(item: Proposal) = state.first { it.offers(item) }

  @Test fun afterLostAcknowledgementOnlyExplicitChecksMayRun() = runBlocking {
    for (item in listOf(plan, questions)) {
      val host = Host(item)
      val session = ChatSession(this, "Test") { host }
      val action = if (item is Plan) RunAction.APPLY else RunAction.ANSWER
      val answers = if (item is Plan) emptyList() else listOf("A", "now")
      try {
        withTimeout(4000) {
          session.start()
          session.state.first { it.online }
          session.select(chat)
          val source = session.ready(item)
          session.submitDecision(source, item, action, answers)
          assertTrue(host.commands.isEmpty())
          session.submitDecision(source, item, action, answers, consent = true)
          session.submitDecision(source, item, action, answers, consent = true)
          session.state.first { it.awaitingCheck }
          session.pause()
          session.start()
          val fresh = session.ready(item)
          session.submitDecision(fresh, item, action, answers)
          assertEquals(1, host.commands.size)
          host.failCheck = true
          session.checkDecision()
          session.state.first { it.awaitingCheck }
          assertTrue(host.commands.last().checking)
          host.failCheck = false
          session.checkDecision()
          session.state.first { it.receipt == null && !it.offers(item) }
          session.refresh()
          yield()
          assertFalse(session.state.value.offers(item))
          assertEquals(listOf(false, true, true), host.commands.map { it.checking })
          assertEquals(3, host.commands.map { it.commandId }.distinct().size)
          assertEquals(host.commands.first().payload, host.commands.last().payload - "checkOnly")
        }
      } finally { session.dispose() }
    }
  }

  @Test fun staleHistoryAndOwnerCannotApply() = runBlocking {
    val host = Host(plan)
    val session = ChatSession(this, "Test", demo = true) { host }
    try {
      withTimeout(4000) {
        session.start()
        session.state.first { it.online }
        session.select(chat)
        val old = session.ready(plan)
        val newer = plan.copy(id = 43)
        host.current = newer
        session.submitDecision(old, plan, RunAction.APPLY)
        val current = session.ready(newer)
        session.submitDecision(old, plan, RunAction.APPLY)
        host.account = "new"
        session.submitDecision(current, newer, RunAction.APPLY)
        session.state.first { it.directory.account == "new" }
        assertTrue(host.commands.isEmpty())
      }
    } finally { session.dispose() }
  }

  @Test fun localPairValidatesFormAndAppliesOrDismissesLatestPlan() {
    assumeTrue(System.getenv("MAINS_ANDROID_FIXTURE") == "1")
    runBlocking {
      val client = MainsClient()
      val computer = client.pair("http://127.0.0.1:18789".toHttpUrl(), "android-test", "Test", "0.1")
      val session = ChatSession(this, "Test") { client.connect(computer) }
      try {
        withTimeout(12_000) {
          session.start()
          session.state.first { it.online }
          session.edit("/form")
          session.send()
          session.send("codex")
          val form = session.state.first { it.approvals.reviews.any { r -> r.request.prompt is Prompt.Form } }
            .approvals.reviews.single().request
          val schema = form.prompt as Prompt.Form
          session.decide(form, SubmitForm(schema.defaults))
          assertEquals(Delivery.READY, session.state.value.approvals.reviews.single().delivery)
          session.decide(form, SubmitForm(schema.defaults + ("date" to JsonPrimitive("2028-02-29"))))
          session.state.first { it.selected?.active == false && it.messages.lastOrNull()?.text == "Form accepted." }
          for (action in listOf(RunAction.DISMISS, RunAction.APPLY)) {
            session.edit("/plan")
            session.send()
            val ready = session.state.first { state ->
              state.messages.mapNotNull { it.proposal as? Plan }.any { state.offers(it) }
            }
            val latest = ready.messages.mapNotNull { it.proposal as? Plan }.maxBy { it.id }
            session.submitDecision(ready, latest, action)
            val expected = if (action == RunAction.APPLY) PlanStatus.APPLIED else PlanStatus.DISMISSED
            session.state.first { state ->
              !state.deciding && state.messages.any { it.proposal == latest.copy(status = expected) }
            }
          }
        }
      } finally { session.dispose() }
    }
  }
}
