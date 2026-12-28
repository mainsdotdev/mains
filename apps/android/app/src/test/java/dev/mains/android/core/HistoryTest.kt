package dev.mains.android.core

import java.io.IOException
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import dev.mains.android.core.HistoryDirection.*

class HistoryTest {
  private val start = MessageCursor(25, 100)
  private val last = MessageCursor(44, 200, "tool")
  private val tail = HistoryBounds(start, last = last, hasOlder = true)
  private val reading = HistoryPosition(tail).follow(false)

  @Test fun cursorsUseSourceAndInclusiveStartExclusiveEndForTiedTimestamps() {
    val refresh = requireNotNull(reading.request(REFRESH))
    val payload = refresh.wire("chat")
    assertTrue(payload.flag("conversationWindow"))
    assertEquals("mobile", payload.string("profile"))
    assertEquals("refresh", payload.string("direction"))
    assertEquals(start.wire(), payload["cursor"])
    assertEquals(MessageCursor(45, 200, "tool").wire(), payload["end"])
    assertTrue(MessageCursor(99, 200) < last)
    assertEquals(start, reading.request(OLDER)?.cursor)
    assertNull(reading.request(NEWER))
    assertNull(reading.follow(true).request(REFRESH)?.end)
    assertEquals(LATEST, HistoryPosition().request(REFRESH)?.direction)
    assertEquals(HistoryRequest(NEWER, start, search = true), HistoryPosition().request(REFRESH, start))
  }

  @Test fun aPausedTailDoesNotChaseNewPromptsOrLoseTheFrozenUpperBound() {
    val newer = tail.copy(last = MessageCursor(55, 300), hasNewer = true, end = last.after())
    val frozen = reading.complete(requireNotNull(reading.request(REFRESH)), newer)
    assertFalse(frozen.follow(true).following)
    assertEquals(last.after(), frozen.request(REFRESH)?.end)
    assertEquals(last.after(), frozen.request(NEWER)?.cursor)
    val moved = frozen.complete(requireNotNull(frozen.request(NEWER)), tail.copy(last = newer.last))
    assertFalse(moved.following)
    assertTrue(moved.follow(true).following)
    assertTrue(moved.complete(HistoryRequest(LATEST), tail).following)
    assertFalse(moved.copy(failed = LATEST).follow(true).following)
  }

  @Test fun edgeNavigationNeedsMotionInTheRightDirectionAndAScrollablePage() {
    val both = reading.copy(bounds = tail.copy(end = last, hasNewer = true))
    val top = HistoryEdges(199f, 900f, true)
    val bottom = HistoryEdges(400f, 99f, true)
    assertEquals(OLDER, top.page(true, both))
    assertNull(top.page(false, both))
    assertEquals(NEWER, bottom.page(false, both))
    assertNull(bottom.page(true, both))
    assertNull(top.page(true, both.copy(loading = NEWER)))
    assertNull(bottom.page(false, both.copy(failed = NEWER)))
    assertNull(HistoryEdges(0f, 0f, false).page(true, both))
    assertTrue(top.showJump(reading))
    assertFalse(bottom.showJump(reading))
    assertTrue(bottom.showJump(both))
    assertFalse(top.follow(true, HistoryPosition(tail)))
    assertTrue(bottom.copy(bottom = 80f).follow(false, reading))
    assertFalse(bottom.copy(bottom = 0f).follow(false, both))
  }

  @Test fun landingPreservesClippedPixelsAndCrossesDisjointPagesAtTheirSharedEdge() {
    val visible = listOf(ReadingAnchor("lost", -91), ReadingAnchor("a", 22), ReadingAnchor("b", 218))
    assertEquals(ReadingTarget(3, -22), readingTarget(visible, listOf("x", "y", "a", "b"), true, OLDER))
    assertEquals(ReadingTarget(1, 91), readingTarget(visible, listOf("x", "lost", "a"), false, NEWER))
    assertNull(readingTarget(visible, listOf("x"), true, OLDER))
    assertEquals(ReadingTarget(1), readingTarget(visible, listOf("c", "d"), true, NEWER))
  }

  @Test fun invalidCursorsAndCrossConversationRowsDoNotReplaceAPage() {
    for (body in listOf(
      """{"artifacts":[],"start":{"source":"unknown","id":1,"timestamp":1}}""",
      """{"artifacts":[],"end":{"source":"tool","id":0,"timestamp":1}}""",
      """{"artifacts":[{"runId":"wrong","kind":"report","content":"hidden"}]}""",
      """{"artifacts":[],"toolCalls":[{"runId":"wrong","toolName":"Read","status":"done","id":1}]}""",
    )) {
      assertThrows(IOException::class.java) { HistoryRequest(LATEST).decode(Json.parseToJsonElement(body).jsonObject, "r") }
    }
  }

  @Test fun activityUsesTheFrozenRangeEvenWhenTheHostIgnoresIt() {
    val range = ActivityRange(MessageCursor(2, 0), MessageCursor(8, 0, "tool"), 2)
    val request = HistoryRequest(REFRESH, range.start, range.end, range = range)
    assertFalse(request.wire("r").flag("conversationWindow"))
    val window = request.decode(Json.parseToJsonElement("""
      {"artifacts":[
        {"id":1,"runId":"r","createdAt":"1970-01-01T00:00:00Z","kind":"report","content":"outside"},
        {"id":2,"runId":"r","createdAt":"1970-01-01T00:00:00Z","kind":"report","content":"inside","metadata":{"agentId":"a"}},
        {"id":3,"runId":"r","createdAt":"1970-01-01T00:00:00Z","kind":"report","content":"secret","metadata":{"isSecret":true}},
        {"id":4,"runId":"other","createdAt":"1970-01-01T00:00:00Z","kind":"report","content":"wrong"},
        {"id":5,"runId":"r","createdAt":"1970-01-01T00:00:00Z","kind":"report","content":"reasoning","metadata":{"kind":"thinking"}}],
       "toolCalls":[
        {"id":7,"toolName":"Read","status":"done","parentToolCallId":"a","createdAt":"1970-01-01T00:00:00Z"},
        {"id":8,"toolName":"Write","status":"done","createdAt":"1970-01-01T00:00:00Z"}],
       "start":{"source":"artifact","id":1,"timestamp":0},"end":{"source":"tool","id":8,"timestamp":0},
       "hasOlder":true,"hasNewer":true}
    """).jsonObject, "r")
    assertEquals(listOf("child:2", "tool:7"), window.messages.map { it.id })
    assertFalse(window.bounds.hasOlder)
    assertFalse(window.bounds.hasNewer)
  }

  private val chat = Chat("r", "Thread", "codex", Mode.CHAT, "s")
  private fun window(text: String, bounds: HistoryBounds = tail) =
    HistoryWindow(listOf(Message(false, text, text)), AgentWindow(historical = bounds.hasNewer), bounds)

  private inner class Host(val respond: suspend (HistoryRequest) -> HistoryWindow) : Backend {
    override val events = Channel<Push>(10)
    override suspend fun directory(viewed: String?) = Directory("owner", chats = listOf(chat))
    override suspend fun history(id: String) = error("Expected a bounded read")
    override suspend fun window(id: String, request: HistoryRequest) = respond(request)
    override suspend fun models(provider: String) = emptyList<Option>()
    override suspend fun cards(provider: String) = emptyList<Card>()
    override suspend fun perform(command: Command) = error("No writes")
    override fun close() = Unit
  }

  private suspend fun ChatSession.open() {
    start()
    state.first { it.online }
    select(chat)
    state.first { it.historyReady }
  }

  @Test fun failedNavigationPreservesThePageAndRetryUsesTheOriginalDirection() = runBlocking {
    withTimeout(5000) {
      val attempts = mutableListOf<HistoryRequest>()
      val host = Host { request ->
        attempts.add(request)
        when (attempts.size) {
          1 -> window("tail")
          2, 4 -> throw IOException()
          3 -> window("old", HistoryBounds(MessageCursor(1, 0), start, last, hasNewer = true))
          else -> window("latest")
        }
      }
      val session = ChatSession(this, "Mac") { host }
      try {
        session.open()
        session.historyPage(OLDER)
        val failure = session.state.first { it.history.failed == OLDER }
        assertEquals("tail", failure.messages.single().text)
        assertFalse(failure.history.following)
        session.retryHistory()
        session.state.first { it.history.newer }
        assertEquals(attempts[1], attempts[2])
        session.latest()
        val old = session.state.first { it.history.failed == LATEST }
        assertEquals("old", old.messages.single().text)
        assertFalse(old.history.following)
        session.retryHistory()
        session.state.first { it.history.following && it.messages.single().text == "latest" }
        assertEquals(attempts[3], attempts[4])
      } finally { session.dispose() }
    }
  }

  @Test fun pausingDuringRefreshDiscardsTheMovingTailAndRereadsFrozenBounds() = runBlocking {
    withTimeout(5000) {
      val gate = CompletableDeferred<Unit>()
      val started = CompletableDeferred<Unit>()
      val requests = mutableListOf<HistoryRequest>()
      val host = Host { request ->
        requests.add(request)
        when (requests.size) {
          1 -> window("before")
          2 -> {
            started.complete(Unit)
            gate.await()
            window("late")
          }
          else -> window("before", tail.copy(end = last.after(), hasNewer = true))
        }
      }
      val session = ChatSession(this, "Mac") { host }
      try {
        session.open()
        session.refresh()
        started.await()
        session.followHistory(false)
        gate.complete(Unit)
        val paused = session.state.first { it.history.newer }
        assertEquals("before", paused.messages.single().text)
        assertFalse(paused.history.following)
        assertNull(requests[1].end)
        assertEquals(last.after(), requests[2].end)
        assertEquals(start, requests[2].cursor)
        assertTrue(paused.agents.historical)
      } finally {
        gate.complete(Unit)
        session.dispose()
      }
    }
  }

  @Test fun historyResponseAfterReselectionCannotMoveTheNewReader() = runBlocking {
    withTimeout(5000) {
      val gate = CompletableDeferred<Unit>()
      val started = CompletableDeferred<Unit>()
      val host = Host { request ->
        if (request.direction == OLDER) {
          started.complete(Unit)
          withContext(NonCancellable) { gate.await() }
          window("stale")
        } else window("correct")
      }
      val session = ChatSession(this, "Mac") { host }
      try {
        session.open()
        session.historyPage(OLDER)
        started.await()
        session.home()
        session.select(chat)
        session.state.first { it.historyReady }
        session.followHistory(false)
        gate.complete(Unit)
        yield()
        assertEquals("correct", session.state.value.messages.single().text)
        assertFalse(session.state.value.history.following)
      } finally {
        gate.complete(Unit)
        session.dispose()
      }
    }
  }
}
