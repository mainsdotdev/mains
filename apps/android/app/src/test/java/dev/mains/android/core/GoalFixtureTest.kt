package dev.mains.android.core

import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class GoalFixtureTest {
  private val origin = "http://127.0.0.1:18798"
  private val http = OkHttpClient()

  private fun fixture(controls: Boolean, test: suspend ChatSession.(ChatState) -> Unit) {
    assumeTrue(System.getenv("MAINS_IOS_GOAL_FIXTURE") == "1")
    runBlocking {
      withTimeout(18_000) {
        val code = if (controls) "ios-test-goal-controls" else "ios-test"
        val payload = """{"platform":"ios","deviceName":"Test","code":"$code"}"""
        http.newCall(Request.Builder().url("$origin/pair").post(payload.toRequestBody()).build())
          .execute().use { assertTrue(it.isSuccessful) }
        val computer = Computer(origin.toHttpUrl(), "ios-fixture", "Test Mac", "fixture-device-token")
        val client = MainsClient()
        val session = ChatSession(this, "Test") { client.connect(computer) }
        try {
          session.start()
          val home = session.state.first { it.online }
          assertTrue(home.directory.goalSummary && home.directory.goalControls)
          session.target(Destination(home.directory.spaces.first { it.provider == "codex" }, Mode.WORK))
          val work = session.state.value
          assertFalse(work.creatingGoal)
          session.saveSettings(work, work.settings!!.goalMode(true))
          session.edit("Refactor the hero section")
          session.send()
          val consent = session.state.value.disclosure
          assertEquals("codex", consent)
          session.send(consent)
          val active = session.state.first { it.goal?.status == "active" && it.canChangeGoal }
          assertEquals("Refactor the hero section", active.goal!!.objective)
          assertTrue(active.selected!!.active)
          session.test(active)
        } finally { session.dispose() }
      }
    }
  }

  @Test fun iosGoalIsCreatedByWorkMessageAndUpdatesOnCompletion() = fixture(false) { active ->
    assertEquals(26438L, active.goal?.tokensUsed)
    assertEquals(14L, active.goal?.timeUsedSeconds)
    val done = state.first { it.goal?.status == "complete" && it.selected?.active == false &&
      it.messages.any { row -> row.text == "Native reply delivered." } }
    assertEquals(28000L, done.goal?.tokensUsed)
    assertEquals(20L, done.goal?.timeUsedSeconds)
    assertFalse(changeGoal(active, GoalAction.PAUSE))
    assertFalse(changeGoal(done, GoalAction.EDIT, "Too late"))
    select(done.directory.chats.single { it.id == "fixture-run" })
    assertNull(state.value.goal)
    home(Mode.WORK)
    assertFalse(state.value.creatingGoal)
  }

  @Test fun iosDropsPauseReceiptAndReplayPreservesTheActiveReply() = fixture(true) { active ->
    assertNull(active.goal?.tokensUsed)
    assertNull(active.goal?.timeUsedSeconds)
    edit("My unsent follow-up")
    assertTrue(changeGoal(active, GoalAction.EDIT, "  Make it responsive.  "))
    val edited = state.first { it.goal?.objective == "Make it responsive." && it.canChangeGoal }
    assertFalse(changeGoal(active, GoalAction.CLEAR))
    assertTrue(changeGoal(edited, GoalAction.PAUSE))
    val paused = state.first { it.online && it.goalChange?.uncertain == true && it.goal?.status == "paused" }
    assertTrue(paused.selection > active.selection)
    assertFalse(paused.canChangeGoal)
    assertTrue(paused.selected!!.active)
    assertFalse(changeGoal(paused, GoalAction.RESUME))
    checkGoalChange()
    val recovered = state.first { it.goal?.status == "paused" && it.canChangeGoal }
    assertFalse(recovered.goalRefused)
    assertTrue(changeGoal(recovered, GoalAction.RESUME))
    val resumed = state.first { it.goal?.status == "active" && it.canChangeGoal }
    assertTrue(changeGoal(resumed, GoalAction.CLEAR))
    val cleared = state.first { it.goal == null && it.goalChange == null && !it.goalRefreshing }
    assertTrue(cleared.selected!!.active)
    assertEquals(active.selectedId, cleared.selectedId)
    assertEquals("My unsent follow-up", cleared.draft)
    val observations = http.newCall(Request.Builder().url("$origin/observations").build()).execute().use {
      Json.parseToJsonElement(it.body.string()).jsonArray.map(JsonElement::jsonObject)
    }
    val calls = observations.filter { it.string("channel") == "providers:changeMobileGoal" }
    assertEquals(listOf("edit", "pause", "pause", "resume", "clear"),
      calls.map { it.getValue("args").jsonArray[1].jsonObject.required("action") })
    assertEquals(calls[1].required("commandId"), calls[2].required("commandId"))
    assertEquals(calls[1]["args"], calls[2]["args"])
    assertTrue(observations.none { it.string("channel") in setOf("runs:abort", "providers:setGoal", "providers:clearGoal") })
  }

  @Test fun androidFixtureAttachesGoalToAnExistingCodeConversation() {
    assumeTrue(System.getenv("MAINS_ANDROID_FIXTURE") == "1")
    runBlocking {
      withTimeout(12_000) {
        val client = MainsClient()
        val computer = client.pair("http://127.0.0.1:18789".toHttpUrl(), "android-test", "Test", "0.1")
        client.connect(computer).use { server ->
          val data = server.directory(null)
          val dest = Destination(data.spaces.first { it.provider == "codex" }, Mode.CODE, "app")
          val id = server.perform(Command.start(data, dest, "Start without a goal"))
          assertNull(server.goalSummary(id))
          val running = requireNotNull(server.current(id, data.account))
          server.perform(Command.abort(data.copy(chats = listOf(running)), running))
          val directory = server.directory(id)
          val chat = directory.chats.first { it.id == id }
          val settings = directory.settings(chat).goalMode(true)
          val objective = "Check the release build"
          assertEquals(id, server.perform(Command.reply(directory, chat, objective, settings = settings)))
          val active = requireNotNull(server.goalSummary(id))
          assertEquals(objective, active.objective)
          val pause = GoalChange(id, active, GoalAction.PAUSE)
          server.changeGoal(pause)
          server.changeGoal(pause)
          val paused = requireNotNull(server.goalSummary(id))
          assertEquals("paused", paused.status)
          val stale = runCatching { server.changeGoal(GoalChange(id, active, GoalAction.CLEAR)) }
          assertTrue(stale.exceptionOrNull() is Refused)
          assertEquals(paused, server.goalSummary(id))
          server.changeGoal(GoalChange(id, paused, GoalAction.CLEAR))
          assertNull(server.goalSummary(id))
          assertTrue(server.current(id, data.account)!!.active)
        }
      }
    }
  }
}
