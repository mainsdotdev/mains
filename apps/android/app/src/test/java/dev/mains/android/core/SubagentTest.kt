package dev.mains.android.core

import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class SubagentTest {
  private val launch = """{"id":1,"toolId":"call","toolName":"spawnAgent","status":"done",
    "input":{"prompt":"Read Session.kt"},"metadata":{"task":{"taskId":"worker","subagentType":"test_runner"}}}"""

  private fun page(calls: String = launch, artifacts: String = "", latest: Boolean = true) =
    historyWindow(Json.parseToJsonElement("[$artifacts]").jsonArray, "r",
      Json.parseToJsonElement("[$calls]").jsonArray, latest)

  private fun event(id: String, text: String, time: Long = 5, meta: String = "", kind: String = "report") = buildJsonObject {
    put("runId", "r")
    put("ts", time)
    putJsonObject("event") {
      put("type", "artifact")
      put("kind", kind)
      put("streamId", id)
      put("content", text)
      put("metadata", Json.parseToJsonElement("""{"parentToolUseId":"call","isFromSubagent":true$meta}"""))
    }
  }

  private fun Transcript.load(page: HistoryWindow) = replace(page.messages, page.agents)

  @Test fun launchAcknowledgementAndLifecycleHaveDistinctMeanings() {
    val data = page("""$launch,
      {"id":2,"toolName":"Agent","status":"done"},
      {"id":3,"toolName":"Task","status":"done","metadata":{"task":{"taskType":"local_bash"}}},
      {"id":4,"toolName":"SendMessage","status":"done","metadata":{"task":{"taskType":"mcp_task","taskId":"a"}}},
      {"id":5,"toolName":"SendMessage","status":"done","input":{"to":"worker"}},
      {"id":6,"toolName":"Task","status":"done","metadata":{"task":{"isBackgrounded":true,"backgroundActive":false}}},
      {"id":7,"toolName":"Agent","status":"error","metadata":{"subagent":{"phase":"stopped"}}},
      {"id":8,"toolName":"Task","status":"done","metadata":{"task":{"status":"completed","error":"quota"}}},
      {"id":9,"toolName":"spawnAgent","status":"done","metadata":{"task":{"providerRunId":"2","status":"running"},
        "subagent":{"providerRunId":"1","phase":"completed","result":"obsolete"}}}""")
    val byId = data.agents.items.associateBy { it.id }
    assertEquals(6, byId.size)
    assertEquals(AgentState.WORKING, byId.getValue(1).state)
    assertEquals(AgentState.DONE, byId.getValue(2).state)
    assertEquals(AgentState.IDLE, byId.getValue(6).state)
    assertEquals(AgentState.STOPPED, byId.getValue(7).state)
    assertEquals(AgentState.FAILED, byId.getValue(8).state)
    assertEquals("quota", byId.getValue(8).error)
    assertEquals(AgentState.WORKING, byId.getValue(9).state)
    assertNull(byId.getValue(9).report)
    assertEquals(listOf(3L, 4L, 5L), data.messages.flatMap { it.tools }.map { it.id })
  }

  @Test fun continuationsUseOriginalIdentityAndNewestExecutionEvenOutOfOrder() {
    val data = page("""
      {"id":30,"toolName":"SendMessage","toolId":"c","metadata":{"task":{"taskId":"worker","providerRunId":"002","status":"failed"}}},
      {"id":20,"toolName":"SendMessage","toolId":"b","input":{"to":"worker","message":"Check again"},
        "metadata":{"task":{"taskId":"alias","providerRunId":"003","status":"completed","summary":"Summary","usage":{"durationMs":1234}}}},
      {"id":10,"toolName":"Agent","toolId":"a","input":{"description":"Review","prompt":"Original"},
        "metadata":{"task":{"taskId":"worker","providerRunId":"001"}}}""", """
      {"id":1,"runId":"r","kind":"report","content":"Answer","metadata":{"parentToolCallId":"b"}}""")
    val agent = data.agents.items.single()
    assertEquals(10L, agent.id)
    assertEquals("Review", agent.title)
    assertEquals("Original", agent.prompt)
    assertEquals(setOf("a", "b", "c", "worker", "alias"), agent.anchors)
    assertEquals(AgentState.DONE, agent.state)
    assertEquals(1234L, agent.durationMs)
    assertEquals("Summary", agent.report)
    assertEquals(listOf("Check again", "Answer"), agent.rows.map { it.text })
    assertTrue(agent.rows.first().prompt)
    assertEquals(1, data.messages.single().agentCount)
  }

  @Test fun legacyIdentitiesAndBooleanDeferredMarkersSurviveAContinuation() {
    val data = page("""
      {"id":2,"toolName":"SendMessage","input":{"to":"legacy-a","message":"More"},
        "metadata":{"task":{"taskId":"worker","status":"completed","summary":"Result body"}}},
      {"id":1,"toolName":"Agent","metadata":{"subagent":{"result":"agentId: legacy-a"}}}""", """
      {"id":4,"runId":"r","kind":"report","content":"Result","metadata":{"agentId":"worker","mobileContentDeferred":true}}""")
    val agent = data.agents.items.single()
    assertEquals(1L, agent.id)
    assertEquals(Reference(Source.MESSAGE, 4), agent.rows.last().deferred)
    assertNull(agent.report)
  }

  @Test fun nestedAgentsFollowParentsWithoutDroppingOrDuplicatingCycles() {
    val data = page("""$launch,
      {"id":2,"toolName":"Task","metadata":{"task":{"taskId":"child","parentTaskId":"worker"}}},
      {"id":3,"toolName":"Task","metadata":{"task":{"taskId":"a","parentTaskId":"b"}}},
      {"id":4,"toolName":"Task","metadata":{"task":{"taskId":"b","parentTaskId":"a"}}},
      {"id":5,"toolName":"Task","parentToolCallId":"call"}""").agents.items
    assertEquals(listOf(1L, 5L, 2L, 4L, 3L), data.map { it.id })
    assertEquals(listOf(0, 1, 1, 0, 1), data.map { it.depth })
  }

  @Test fun childHistoryIsReadOnlyAndNeverEntersTheForegroundOrCache() {
    val data = page("""$launch,
      {"id":2,"toolName":"Read","status":"done","parentToolCallId":"call","output":"session details"},
      {"id":3,"toolName":"Edit","status":"done","metadata":{"agentId":"worker","isSecret":true},"output":"hidden"},
      {"id":4,"toolName":"Agent","input":{"prompt":"hidden","isSecret":true},"metadata":{"subagent":{"result":"hidden"}}}""", """
      {"id":1,"runId":"r","kind":"report","content":"visible"},
      {"id":2,"runId":"r","kind":"report","content":"child","metadata":{"agentId":"worker"}},
      {"id":3,"runId":"r","kind":"report","content":"hidden","metadata":{"agentId":"worker","source":"assistant.reasoning_delta"}},
      {"id":4,"runId":"r","kind":"report","content":"hidden","metadata":{"parentToolUseId":"call","isSecret":true}},
      {"id":5,"runId":"r","kind":"report","content":"hidden","metadata":{"parentToolCallId":9}},
      {"id":6,"runId":"r","kind":"result","content":"hidden","metadata":{"agentId":"stranger"}}""")
    assertEquals(listOf("visible", ""), data.messages.map { it.text })
    assertTrue(data.messages.all { it.tools.isEmpty() && it.proposal == null })
    val agent = data.agents.items.single { it.id == 1L }
    assertEquals("Test runner", agent.title)
    assertEquals(listOf("session details", ""), agent.rows.mapNotNull { it.tool?.output })
    assertEquals("child", agent.rows.last().text)
    assertFalse(data.toString().contains("hidden"))
    val saved = SavedChats("owner", listOf(Chat("r", "Task", "codex", Mode.WORK, "s"))).remember("r", data.messages)
    assertEquals("visible", saved.windows.getValue("r").single().text)
    assertFalse(saved.encode().toString().contains("child"))
  }

  @Test fun boundedCumulativeFramesPreserveTheFirstDateAndAcknowledgeExactlyOnce() {
    val transcript = Transcript("r")
    assertFalse(transcript.accept(event("early", "First")))
    transcript.load(page())
    fun rows() = transcript.agents.items.single().rows
    assertEquals("First", rows().single().text)
    val long = "x".repeat(80_000) + "🚀"
    assertTrue(transcript.accept(event("early", long, 20)))
    assertEquals(long, rows().single().text)
    assertTrue(rows().single().live)
    assertFalse(transcript.accept(event("secret", "hidden", meta = ""","kind":"thinking"""")))
    val saved = page(artifacts = """{"id":1,"runId":"r","kind":"report","content":"Final",
      "metadata":{"agentId":"worker","streamId":"early"},"createdAt":"2026-01-01T00:00:00Z"}""")
    transcript.load(saved)
    transcript.load(saved)
    assertFalse(transcript.accept(event("early", "Stale")))
    assertEquals(AgentRow("stream:early", 5, "Final"), rows().single())
    for (i in 1..6) transcript.accept(event("stream$i", "piece$i", 50L + i))
    assertEquals(listOf("piece3", "piece4", "piece5", "piece6"), rows().filter { it.live }.map { it.text })
    assertEquals(1, transcript.rows.size)
    transcript.finish()
    assertTrue(rows().none { it.live })
    assertFalse(transcript.accept(event("stream6", "Late")))
    transcript.retireChildren()
    assertEquals("Final", rows().single().text)
    transcript.load(page(latest = false))
    assertTrue(transcript.agents.partial)
    assertFalse(transcript.accept(event("new", "Late")))
    assertTrue(rows().isEmpty())
  }

  @Test fun aLateToolProgressClearCannotRemoveANewerStream() {
    val transcript = Transcript("r")
    transcript.load(page("""$launch, {"id":2,"toolId":"tool","toolName":"Read","status":"running","parentToolCallId":"call"}"""))
    fun send(id: String, text: String) = transcript.accept(event(id, text,
      meta = ""","toolCallId":"tool","source":"codex_mcp_progress"""", kind = "tool_progress"))
    fun progress() = transcript.agents.items.single().rows.single().tool?.progress
    send("first", "opening")
    send("second", "reading")
    send("first", "")
    assertEquals("reading", progress())
    send("second", "")
    assertEquals("", progress())
  }

  private val deferred = page("""{"id":1,"toolName":"Task","toolId":"a",
    "metadata":{"subagent":{"result":"Complete result","invokedAt":100,"updatedAt":190}}}""",
    """{"id":2,"runId":"r","kind":"report","content":"Complete","metadata":{"parentToolUseId":"a","mobileContentDeferred":{}}}""")

  @Test fun deferredResultSuppressesDuplicateReportAndOldReadsCannotFollowAReselection() = runBlocking {
    withTimeout(5000) {
      val agent = deferred.agents.items.single()
      assertNull(agent.report)
      assertEquals(90L, agent.durationMs)
      val ref = requireNotNull(agent.rows.single().deferred)
      val chat = Chat("r", "Task", "codex", Mode.WORK, "s")
      val entered = CompletableDeferred<Unit>()
      val gate = CompletableDeferred<Unit>()
      val host = object : Backend {
        override val events = Channel<Push>(4)
        var reads = 0
        override suspend fun directory(viewed: String?) = Directory("owner", chats = listOf(chat))
        override suspend fun history(id: String) = deferred.messages
        override suspend fun window(id: String, request: HistoryRequest) = deferred
        override suspend fun models(provider: String) = emptyList<Option>()
        override suspend fun cards(provider: String) = emptyList<Card>()
        override suspend fun perform(command: Command) = error("Unexpected write")
        override suspend fun content(runId: String, ref: Reference, offset: Int): Slice {
          reads++
          entered.complete(Unit)
          gate.await()
          return Slice("x", 2, 1)
        }
        override fun close() = Unit
      }
      val session = ChatSession(this, "Test") { host }
      try {
        session.start()
        session.state.first { it.online }
        session.select(chat)
        val first = session.state.first { it.historyReady }
        assertEquals(0, host.reads)
        val request = async { runCatching { session.agentMessage("r", first.selection, 1, ref) } }
        entered.await()
        session.home()
        session.select(chat)
        session.state.first { it.historyReady && it.selection != first.selection }
        gate.complete(Unit)
        assertTrue(request.await().exceptionOrNull() is Disconnected)
        assertEquals(1, host.reads)
      } finally {
        gate.complete(Unit)
        session.dispose()
      }
    }
  }

  @Test fun pairedSessionReceivesLiveFramesAndReadsUnicodeInPlace() {
    assumeTrue(System.getenv("MAINS_ANDROID_FIXTURE") == "1")
    runBlocking {
      withTimeout(12_000) {
        val client = MainsClient()
        val computer = client.pair("http://127.0.0.1:18789".toHttpUrl(), "android-test", "Test", "0.1")
        val session = ChatSession(this, "Test", demo = true) { client.connect(computer) }
        try {
          session.start()
          session.state.first { it.online }
          session.edit("/agents")
          session.send()
          val active = session.state.first { it.agents.items.singleOrNull()?.rows?.any { row -> row.live } == true }
          assertEquals(AgentState.WORKING, active.agents.items.single().state)
          assertTrue(active.messages.none { it.text.contains("Checking") })
          val finished = session.state.first { it.agents.items.singleOrNull()?.state == AgentState.DONE }
          val agent = finished.agents.items.single()
          assertEquals("Tests", agent.title)
          assertEquals("All checks passed.", agent.report)
          assertEquals("12 passed", agent.rows.first().tool?.output)
          val row = agent.rows.single { it.deferred != null }
          val body = session.agentMessage(requireNotNull(finished.selectedId), finished.selection, agent.id, requireNotNull(row.deferred))
          assertEquals("Checked 🔎 the session. All 12 tests passed.", body)
          assertEquals(active.agents.items.single().rows.single { it.live }.time, row.time)
          assertEquals("Checked 🔎", session.state.value.agents.items.single().rows.last().text)
          assertEquals(listOf("/agents", "", "Review complete."), finished.messages.map { it.text })
          session.home()
          assertTrue(session.state.value.agents.items.isEmpty())
        } finally {
          session.dispose()
        }
      }
    }
  }
}
