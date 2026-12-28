package dev.mains.android.core

import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ReplyActivityTest {
  private fun event(text: String, id: String = "t", source: String = "assistant.reasoning_delta",
    kind: String = "report", meta: String = "") = Json.parseToJsonElement("""
    {"runId":"r","ts":100,"event":{"type":"artifact","kind":"$kind","streamId":"$id","content":${JsonPrimitive(text)},
      "metadata":{"source":"$source"$meta}}}
  """).jsonObject

  @Test fun bothProvidersStayOutOfProseAndTheCache() {
    val page = Transcript("r")
    page.accept(event("First\n## **Reviewing** `files`  \n"))
    assertEquals("Reviewing files", page.thought)
    page.accept(event("🧩".repeat(5000), "b", "agent_thinking_streaming", "thinking"))
    assertEquals("🧩".repeat(240) + "…", page.thought)
    page.accept(event("Hidden", "secret", meta = ""","isSecret":true"""))
    page.accept(event("Child", "child", meta = ""","agentId":"a""""))
    page.accept(event("Voice", "voice", meta = ""","voice":true"""))
    assertEquals("🧩".repeat(240) + "…", page.thought)
    assertTrue(page.rows.isEmpty())
    assertTrue(page.saved.isEmpty())
    page.accept(event("", "b"))
    assertEquals("Reviewing files", page.thought)
    assertFalse(page.accept(event("late", "b")))
    page.accept(event("answer", "a", "assistant.message_delta"))
    assertNull(page.thought)
    assertEquals("answer", page.rows.single().text)
    assertFalse(page.accept(event("late")))
  }

  @Test fun filtersPreviousTurnsAndRetiresThoughtsOnHistoryStopAndDisconnect() {
    val page = Transcript("r")
    page.replace(emptyList(), activity = PromptActivity(8, time = 101, turn = 5))
    page.accept(event("old", "old"))
    page.accept(event("wrong", "wrong", meta = ""","turnId":3"""))
    assertNull(page.thought)
    page.accept(event("new", meta = ""","turnId":5"""))
    assertEquals("new", page.thought)
    page.finish()
    assertNull(page.thought)
    page.accept(event("late", meta = ""","turnId":5"""))
    assertNull(page.thought)
    page.accept(event("next", "fresh", meta = ""","turnId":5"""))
    page.retireStreams()
    assertNull(page.thought)
    page.replace(emptyList(), AgentWindow(historical = true))
    assertFalse(page.accept(event("history")))
  }

  @Test fun storedReasoningAndLegacyLogsAreScopedToTheLastPrompt() {
    val artifacts = Json.parseToJsonElement("""[
      {"id":1,"runId":"r","kind":"report","content":"not current","metadata":{"kind":"thinking"}},
      {"id":2,"runId":"r","kind":"user-prompt","content":"hello","metadata":{"turnId":5}},
      {"id":3,"runId":"r","kind":"log","content":"[reasoning] **current**"},
      {"id":4,"runId":"r","kind":"thinking","content":"old","metadata":{"turnId":4}},
      {"id":5,"runId":"r","kind":"report","content":"secret","metadata":{"isSecret":true}}
    ]""").jsonArray
    val window = historyWindow(artifacts, "r")
    val page = Transcript("r")
    page.replace(window.messages, window.agents, window.activity)
    assertEquals("current", page.thought)
    assertEquals("hello", page.rows.single().text)
    page.retireStreams()
    page.replace(window.messages, window.agents, window.activity)
    assertNull(page.thought)
    assertNull(historyWindow(artifacts, "r", latest = false).activity.saved)
  }

  @Test fun aPersistedSnapshotReplacesItsLiveThoughtAndAReplyRetiresEarlierActivity() {
    val page = Transcript("r")
    page.accept(event("live"))
    page.replace(emptyList(), activity = PromptActivity(saved = Thought("saved", 100, null), savedStream = "t"))
    assertEquals("saved", page.thought)
    assertFalse(page.accept(event("late")))
    page.accept(event("next", "n"))
    page.replace(emptyList(), activity = PromptActivity(lastReport = 101))
    assertNull(page.thought)
    assertFalse(page.accept(event("late", "n")))
    assertFalse(page.accept(event("after completion", "x"), allowThoughts = false))
  }

  @Test fun staleCallsRetireOnlyInTheDisplayAndProgressRevivesAParallelSibling() {
    val page = Transcript("r")
    val tools = listOf(ToolCall(1,"A","running",toolId = "one"), ToolCall(2,"B","done"),
      ToolCall(3,"C","running"), ToolCall(4,"D","queued"))
    page.replace(listOf(Message(false, "", "g", tools = tools), Message(false, "", "child", agentCount = 1)))
    page.accept(event("Checking"))
    assertEquals(listOf("done","done","running","queued"), page.rows.first().tools.map { it.status })
    assertEquals(tools, page.saved.first().tools)
    page.accept(event("Reading", "p", "codex_mcp_progress", "tool_progress", ""","toolCallId":"one""""))
    assertEquals("Reading", page.rows.first().tools.first().progress)
    page.accept(event("answer", "a", "agent_message_streaming"))
    assertEquals(listOf(true,false,false,false), page.rows.first().tools.map { it.active })
    page.finish()
    assertTrue(page.rows.first().tools.none { it.active })
  }

  @Test fun backgroundMcpTaskKeepsItsOwnStatus() {
    val task = Json.parseToJsonElement("""{"id":1,"toolName":"mcp","status":"done",
      "metadata":{"task":{"taskType":"mcp_task","status":"running"}}}""").jsonObject
    val group = Message(false,"","t",tools = listOf(toolCall(task)!!))
    assertTrue(displayTools(listOf(group,Message(false,"final","f")), emptyMap(), null).first().tools.single().active)
  }

  @Test fun foldsCompletedCallsWithNoInterimTextAndKeepsInterruptedWorkVisible() {
    val rows = listOf(Message(true, "go", "q"),
      Message(false, "", "a", tools = listOf(ToolCall(1, "Bash", "completed"))),
      Message(false, "", "b", tools = listOf(ToolCall(2, "Read", "success"))),
      Message(false, "", "c", tools = listOf(ToolCall(3, "Search", "canceled"))),
      Message(false, "", "d", tools = listOf(ToolCall(4, "Edit", "running"))),
      Message(false, "final", "answer"))
    assertTrue(workSummaries(rows.dropLast(1)).isEmpty())
    assertEquals(WorkSummary("a", setOf("a", "b"), 0, 2), workSummaries(rows).single())
  }

  @Test fun foldsOnlyIntermediateWorkWithoutHidingFailuresOrTheLastAnswer() {
    val rows = listOf(Message(true,"go","q"), Message(false,"working","r1"),
      Message(false,"","t",tools = listOf(ToolCall(1,"A","done"), ToolCall(2,"B","done"))),
      Message(false,"","a",agentCount = 1), Message(false,"","err",tools = listOf(ToolCall(3,"C","error"))),
      Message(false,"last","r2"), Message(true,"next","q2"), Message(false,"only","r3"))
    val summary = workSummaries(rows).single()
    assertEquals(WorkSummary("r1",setOf("r1","t"),1,2), summary)
    assertFalse(rows[0].reply)
    assertTrue(rows.last().reply)
    assertTrue(workSummaries(rows.take(5)).isEmpty())
  }

  @Test fun copiesCompleteMarkdownWithUnicodeAndRejectsStaleSelections() = runBlocking {
    val reply = Message(false,"partial","m",deferred = Reference(Source.MESSAGE, 77))
    val chat = Chat("r", "Thread", "codex", Mode.CHAT, "s")
    val host = object : Backend {
      override val events = Channel<Push>(10)
      override suspend fun directory(viewed: String?) = Directory("o", chats = listOf(chat))
      override suspend fun history(id: String) = listOf(reply)
      override suspend fun content(runId: String, ref: Reference, offset: Int) =
        if (offset == 0) Slice("**🧩",6,3) else Slice("**!",6,null)
      override suspend fun models(provider: String) = emptyList<Option>()
      override suspend fun cards(provider: String) = emptyList<Card>()
      override suspend fun perform(command: Command) = error("No writes")
      override fun close() = Unit
    }
    val session = ChatSession(this,"test") { host }
    try {
      session.start()
      session.state.first { it.online }
      session.select(chat)
      val owner = session.state.first { it.historyReady }.selection
      assertEquals("**🧩**!", session.copyReply("r", owner, reply))
      session.home()
      assertTrue(runCatching { session.copyReply("r", owner, reply) }.exceptionOrNull() is Disconnected)
    } finally { session.dispose() }
  }
}
