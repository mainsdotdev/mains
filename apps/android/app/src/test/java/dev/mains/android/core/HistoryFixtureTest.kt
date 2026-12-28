package dev.mains.android.core

import dev.mains.android.core.HistoryDirection.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class HistoryFixtureTest {
  private val origin = "http://127.0.0.1:18795"
  private fun post(path: String, json: String = "{}") {
    val req = Request.Builder().url(origin + path).post(json.toRequestBody()).build()
    OkHttpClient().newCall(req).execute().use { assertTrue(it.isSuccessful) }
  }

  private fun runFixture(code: String, test: suspend ChatSession.(ChatState) -> Unit) {
    assumeTrue(System.getenv("MAINS_IOS_HISTORY_FIXTURE") == "1")
    runBlocking {
      withTimeout(12_000) {
        post("/pair", """{"platform":"ios","deviceName":"Test","code":"$code"}""")
        if (code == "ios-test") post("/test/long-activity")
        val computer = Computer(origin.toHttpUrl(), "ios-fixture", "Test Mac", "fixture-device-token")
        val session = ChatSession(this, "Test") { MainsClient().connect(computer) }
        try {
          session.start()
          val directory = session.state.first { it.online }.directory
          session.select(directory.chats.first { it.id == "fixture-run" })
          session.test(session.state.first { it.historyReady })
        } finally {
          session.dispose()
        }
      }
    }
  }

  private suspend fun ChatSession.move(direction: HistoryDirection): ChatState {
    val before = state.value.history.revision
    historyPage(direction)
    return state.first { it.history.revision > before }
  }

  @Test fun overlappingPagesAndLiveAppendsKeepTheReaderInPlace() = runFixture("ios-test-paging") { latest ->
    assertEquals(6, latest.messages.size)
    assertTrue(latest.history.older)
    assertTrue(latest.history.following)
    val first = move(OLDER)
    assertEquals(12, first.messages.size)
    assertEquals(latest.messages, first.messages.takeLast(6))
    val second = move(OLDER)
    val third = move(OLDER)
    assertEquals(18, third.messages.size)
    assertTrue(third.history.newer)
    assertEquals(second.messages.take(12), third.messages.takeLast(12))
    val back = move(NEWER)
    assertEquals(second.messages, back.messages)
    assertFalse(back.history.following)
    assertFalse(back.history.newer)
    post("/test/append-history")
    val refreshed = state.first { it.history.newer }
    assertEquals(back.messages, refreshed.messages)
    assertEquals(back.history.frozenEnd, refreshed.history.frozenEnd)
    val jumped = move(LATEST)
    assertEquals("The latest response arrived.", jumped.messages.last().text)
    assertTrue(jumped.history.following)
    assertFalse(jumped.history.newer)
  }

  @Test fun disjointPagesCrossTheBoundaryWithoutDuplicates() = runFixture("ios-test-paging-disjoint") { latest ->
    val older = move(OLDER)
    assertEquals(6, older.messages.size)
    assertTrue(older.history.newer)
    assertTrue(older.messages.none { it in latest.messages })
    assertEquals(older.messages.last().artifactId!! + 1, latest.messages.first().artifactId)
    assertEquals(latest.messages, move(NEWER).messages)
  }

  @Test fun activityPagesStayInsideTheirRangeAndDoNotMoveTheTranscript() = runFixture("ios-test") { initial ->
    val range = requireNotNull(initial.history.bounds?.activity)
    assertEquals(91, range.omitted)
    assertEquals("Visible answer 44", initial.messages.last().text)
    suspend fun read(direction: HistoryDirection, cursor: MessageCursor? = null) =
      activityPage("fixture-run", initial.selection, range, direction, cursor)
    val recent = read(REFRESH)
    assertEquals(200, recent.messages.sumOf { it.tools.size })
    assertTrue(recent.bounds.hasOlder)
    assertFalse(recent.bounds.hasNewer)
    val middle = read(OLDER, recent.bounds.start)
    assertTrue(middle.bounds.hasNewer)
    val first = read(OLDER, middle.bounds.start)
    assertFalse(first.bounds.hasOlder)
    assertEquals(451, listOf(first, middle, recent).flatMap { it.messages }.flatMap { it.tools }.distinctBy { it.id }.size)
    assertEquals(recent.messages, read(NEWER, middle.bounds.end).messages)
    assertEquals(initial.messages, state.value.messages)
    assertEquals(initial.history, state.value.history)
  }
}
