package dev.mains.android.core

import java.time.Instant
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class TurnChangesTest {
  private fun at(second: Int) = buildJsonObject { put("\$date", Instant.ofEpochSecond(second.toLong()).toString()) }
  private fun turn(
    id: Int, start: Int, end: Int?, run: String = "r", status: String = "completed", include: Boolean = true,
  ) = buildJsonObject {
    put("runId", run)
    put("id", id)
    put("status", status)
    put("startedAt", at(start))
    if (end != null) put("endedAt", at(end))
    if (include) putJsonObject("changes") {
      put("id", "change-$id")
      put("fileCount", 6)
      put("truncated", true)
      put("undoneAt", at(30))
      put("additions", 3)
      put("deletions", 2)
      putJsonArray("files") {
        addJsonObject {
          put("path", "src/New.kt")
          put("oldPath", "src/Old.kt")
          put("status", "renamed")
          put("additions", 3)
          put("deletions", 2)
          put("binary", false)
          put("shared", true)
        }
      }
    } else putJsonObject("changes") { put("\$undefined", true) }
  }

  private fun row(id: Int, time: Int, turn: Int? = null, kind: String = "report") = buildJsonObject {
    put("id", id)
    put("runId", "r")
    put("kind", kind)
    put("content", "row $id")
    put("createdAt", at(time))
    put("toolName", "Bash")
    put("status", "done")
    if (turn != null) putJsonObject("metadata") { put("turnId", turn) }
  }

  @Test fun anchorsEachCompletedTurnAtItsLastVisibleResponseAndHonorsHistoryCutoffs() {
    val turns = JsonArray(listOf(turn(1, 0, 8), turn(2, 10, 20), turn(3, 22, null, status = "running")))
    val artifacts = JsonArray(listOf(row(1, 1, kind = "user-prompt"), row(2, 4), row(3, 8),
      row(4, 10, kind = "user-prompt"), row(5, 15)))
    val latest = messages(artifacts, "r", turns = turns)
    assertEquals(listOf(null, null, 1L, null, 2L), latest.map { it.changes?.turnId })
    val past = messages(artifacts, "r", turns = turns, latest = false)
    val change = past.mapNotNull { it.changes }.single()
    assertEquals(1L, change.turnId)
    assertEquals(6, change.fileCount)
    assertTrue(change.undone && change.truncated)
    assertEquals(ChangedFile("src/New.kt", "renamed", 3, 2, "src/Old.kt", shared = true), change.files.single())
    assertNull(messages(JsonArray(listOf(row(6, 25))), "r", turns = turns).single().changes)
  }

  @Test fun ambiguousTimesUnknownIdsForeignRunsAndPromptsCannotClaimAChange() {
    val tied = JsonArray(listOf(turn(1, 0, 3), turn(2, 0, 4)))
    val rows = JsonArray(listOf(row(1, 2), row(2, 3, 2), row(3, 5, 91), row(4, 6, 1, kind = "user-prompt")))
    assertEquals(listOf(null, 2L, null, null), messages(rows, "r", turns = tied).map { it.changes?.turnId })
    for (ignored in listOf(turn(1, 0, 1, run = "another"), turn(1, 0, 1, include = false))) {
      assertNull(messages(JsonArray(listOf(row(1, 2, 1))), "r", turns = JsonArray(listOf(ignored))).single().changes)
    }
    val unknown = JsonArray(listOf(turn(1, 0, 1), turn(2, 2, 4, include = false)))
    assertNull(messages(JsonArray(listOf(row(1, 5))), "r", turns = unknown).single().changes)
  }

  @Test fun foldedToolsKeepTheirOwnFootersAndSavedSearchExcludesFileMetadata() {
    val turns = JsonArray(listOf(turn(1, 0, 5), turn(2, 6, 12)))
    val tools = JsonArray(listOf(row(1, 2, 1), row(2, 4, 1), row(3, 9, 2)))
    val folded = messages(JsonArray(emptyList()), "r", tools, turns = turns)
    assertEquals(listOf(2, 1), folded.map { it.tools.size })
    assertEquals(listOf(1L, 2L), folded.map { it.changes?.turnId })
    val rows = messages(JsonArray(listOf(row(4, 10, 2))), "r", tools, turns = turns)
    assertEquals(listOf(1L, null, 2L), rows.map { it.changes?.turnId })
    val chat = Chat("r", "Task", "codex", Mode.WORK, "s")
    val saved = SavedChats("account", listOf(chat)).remember("r", rows)
    assertEquals("row 4", saved.windows.getValue("r").single().text)
    assertNull(saved.windows.getValue("r").single().changes)
    assertFalse(saved.encode().toString().contains("New.kt"))
  }

  @Test fun anOldDiffReadCannotFollowTheUserBackToTheSameConversation() = runBlocking {
    withTimeout(5000) {
      val change = DemoDiff.summary
      val file = change.files.first()
      val chat = Chat("r", "Task", "codex", Mode.WORK, "s")
      val entered = CompletableDeferred<Unit>()
      val gate = CompletableDeferred<Unit>()
      val host = object : Backend {
        override val events = Channel<Push>(4)
        var reads = 0
        override suspend fun directory(viewed: String?) = Directory("owner", chats = listOf(chat))
        override suspend fun history(id: String) = listOf(Message(false, "Done", "a", changes = change))
        override suspend fun models(provider: String) = emptyList<Option>()
        override suspend fun cards(provider: String) = emptyList<Card>()
        override suspend fun perform(command: Command) = error("No writes")
        override suspend fun content(runId: String, ref: Reference, offset: Int): Slice {
          assertEquals(Reference(Source.DIFF, change.turnId), ref)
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
        val request = async { runCatching { session.fileDiff("r", first.selection, change, file, null) } }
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

  @Test fun iosFixturePushRefreshesTheSummaryAndServesUnicodePatchInSmallChunks() {
    assumeTrue(System.getenv("MAINS_IOS_DIFF_FIXTURE") == "1")
    runBlocking {
      withTimeout(12_000) {
        val origin = "http://127.0.0.1:18794"
        val http = OkHttpClient()
        fun post(path: String, json: String) {
          val req = Request.Builder().url(origin + path).post(json.toRequestBody()).build()
          http.newCall(req).execute().use { assertTrue(it.isSuccessful) }
        }
        post("/pair", """{"platform":"ios","deviceName":"Test","code":"ios-test"}""")
        val computer = Computer(origin.toHttpUrl(), "ios-fixture", "Test Mac", "fixture-device-token")
        val session = ChatSession(this, "Test") { MainsClient().connect(computer) }
        try {
          session.start()
          val directory = session.state.first { it.online }.directory
          session.select(directory.chats.first { it.id == "fixture-run" })
          val initial = session.state.first { it.historyReady }
          assertTrue(initial.messages.none { it.changes != null })
          post("/test/turn-changes", "{}")
          val updated = session.state.first { it.messages.any { row -> row.changes != null } }
          val changes = requireNotNull(updated.messages.last().changes)
          assertEquals(91L, changes.turnId)
          assertTrue(changes.undone && changes.truncated)
          assertEquals(5, changes.fileCount)
          val file = changes.files.single()
          assertEquals("src/café.swift", file.path)
          val page = session.fileDiff("fixture-run", updated.selection, changes, file, null)
          assertEquals(listOf("old", "café 👋", "new e\u0301"), page.lines.map { it.text })
          assertNull(page.next)
        } finally {
          session.dispose()
        }
      }
    }
  }
}
