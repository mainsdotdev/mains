package dev.mains.android.core

import java.io.IOException
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class GoalTest {
  private val revision = "a".repeat(64)
  private val goal = GoalSummary("Ship Android", "active", revision = revision)
  private val space = Space("studio", "Studio", "codex", Mode.WORK, "model")
  private val chat = Chat("one", "First", "codex", Mode.WORK, space.id, "model")
  private val other = chat.copy(id = "two")
  private val directory = Directory("a", listOf(space), listOf(chat, other), goalSummary = true, goalControls = true)

  @Test fun summaryRequiresBoundedUnambiguousProviderData() {
    val value = buildJsonObject {
      put("objective", goal.objective); put("status", goal.status); put("revision", revision)
    }
    assertEquals(goal, GoalSummary.parse(value))
    assertNull(GoalSummary.parse(JsonNull))
    assertEquals(goal.copy(revision = null), GoalSummary.parse(JsonObject(value - "revision")))
    assertEquals(goal.copy(tokensUsed = 0, timeUsedSeconds = 32700, truncated = true),
      GoalSummary.parse(buildJsonObject {
        value.forEach { (key, item) -> put(key, item) }
        put("tokensUsed", 0); put("timeUsedSeconds", 32700); put("objectiveTruncated", true)
      }))
    for ((key, invalid) in listOf(
        "objective" to JsonPrimitive(" "), "objective" to JsonPrimitive("🙂".repeat(2049)),
        "status" to JsonPrimitive(""), "status" to JsonPrimitive("a".repeat(65)),
        "tokensUsed" to JsonPrimitive(-1), "timeUsedSeconds" to JsonPrimitive("45"),
        "tokensUsed" to JsonPrimitive(5.5), "revision" to JsonPrimitive("B".repeat(64)),
        "revision" to JsonPrimitive("a".repeat(63)), "objectiveTruncated" to JsonPrimitive("true"))) {
      assertThrows(IOException::class.java) { GoalSummary.parse(JsonObject(value + (key to invalid))) }
    }
  }

  @Test fun goalModeOnlyAppliesToCodexWorkAndCodeAndIsExclusiveWithPlan() {
    val plan = ComposerSettings.defaults("codex", "model").with("planMode", JsonPrimitive(true))
    val enabled = plan.goalMode(true)
    assertFalse(enabled.config.flag("planMode"))
    assertFalse(plan.forMode("codex", Mode.WORK).config.flag("planMode"))
    for (provider in listOf("codex", "claude_code")) for (mode in Mode.entries) {
      val target = space.copy(provider = provider)
      val project = if (mode == Mode.CODE) "app" else null
      val run = chat.copy(provider = provider, mode = mode, project = project)
      val data = directory.copy(spaces = listOf(target), chats = listOf(run), workspaceList = listOf(Workspace("app", "App")))
      val expected = provider == "codex" && mode != Mode.CHAT
      val start = Command.start(data, Destination(target, mode, project), "Start", settings = enabled)
      val follow = Command.reply(data, run, "Follow up", settings = enabled)
      for (command in listOf(start, follow)) assertEquals(expected, command.settings!!.config.flag("goalMode"))
      assertEquals("Start", start.args.single().jsonObject.required("goal"))
      assertEquals("Follow up", follow.args.single().jsonObject.required("message"))
    }
  }

  @Test fun editsCountUnicodeScalarsAndNeverSaveATruncatedPreviewByDefault() {
    assertFalse(goal.validEdit("  "))
    assertFalse(goal.validEdit(" Ship Android "))
    val replacement = "😀".repeat(2048)
    val request = GoalChange(chat.id, goal, GoalAction.EDIT, " \n$replacement ")
    assertEquals(replacement, request.args[1].jsonObject.required("objective"))
    assertEquals(setOf("objective", "action", "expectedRevision"), request.args[1].jsonObject.keys)
    assertThrows(IllegalArgumentException::class.java) { GoalChange(chat.id, goal, GoalAction.EDIT, replacement + "!") }
    assertFalse(goal.copy(truncated = true).validEdit(""))
    assertTrue(goal.copy(truncated = true).validEdit("Entire replacement"))
  }

  @Test fun invalidTransitionsAreRejectedAndOnlyAppliedConfirmsAWrite() {
    val pause = GoalChange("one", goal, GoalAction.PAUSE)
    assertEquals(Json.parseToJsonElement("""["one",{"action":"pause","expectedRevision":"$revision"}]"""), pause.args)
    assertNotEquals(pause.id, GoalChange("one", goal, GoalAction.PAUSE).id)
    pause.verify(buildJsonObject { put("applied", true) })
    for (reply in listOf(JsonNull, JsonPrimitive(true), buildJsonObject { put("applied", false) },
        buildJsonObject { put("applied", "true") })) assertThrows(UnknownDelivery::class.java) { pause.verify(reply) }
    assertThrows(IllegalArgumentException::class.java) { GoalChange("one", goal, GoalAction.RESUME) }
    for (status in listOf("active", "paused", "blocked", "budgetLimited", "usageLimited", "complete", "new")) {
      val item = goal.copy(status = status)
      assertTrue(item.allows(GoalAction.CLEAR))
      assertEquals(status == "active", item.allows(GoalAction.PAUSE))
      assertEquals(status == "paused", item.allows(GoalAction.RESUME))
      assertEquals(status != "complete", item.allows(GoalAction.EDIT))
      assertFalse(GoalAction.entries.any { item.copy(revision = null).allows(it) })
    }
  }

  private inner class Host : Backend {
    override val events = Channel<Push>(64)
    var data = directory
    var summary: GoalSummary? = goal
    val reads = mutableListOf<String>()
    val writes = mutableListOf<GoalChange>()
    var read: suspend (String) -> GoalSummary? = { summary }
    var write: suspend (GoalChange) -> Unit = {}
    override suspend fun directory(viewed: String?) = data
    override suspend fun history(id: String) = emptyList<Message>()
    override suspend fun cards(provider: String) = emptyList<Card>()
    override suspend fun models(provider: String) = emptyList<Option>()
    override fun close() = Unit
    override suspend fun perform(command: Command) = error("Unexpected send")
    override suspend fun goalSummary(run: String): GoalSummary? {
      reads.add(run)
      return read(run)
    }
    override suspend fun changeGoal(request: GoalChange) {
      writes.add(request)
      write(request)
    }
    fun invalidate(run: String = chat.id) {
      events.trySend(Push("providers:mobileGoalChanged", buildJsonObject {
        put("runId", run); put("objective", "Untrusted push"); put("status", "complete")
      }))
    }
  }

  private fun scenario(setup: Host.() -> Unit = {}, test: suspend ChatSession.(Host) -> Unit) = runBlocking {
    withTimeout(4_000) {
      val host = Host().apply(setup)
      val session = ChatSession(this, "Test") { host }
      try {
        session.start()
        session.state.first { it.online }
        session.test(host)
      } finally { session.dispose() }
    }
  }

  @Test fun goalModeBelongsToTheCurrentDraftAndNeverBecomesAStoredDefault() = runBlocking {
    withTimeout(4_000) {
      val host = Host()
      val written = CompletableDeferred<Map<Pair<String, String>, ComposerSettings>>()
      val cache = object : SettingsCache {
        override suspend fun readSettings(account: String) = mapOf((space.id to space.provider) to
          ComposerSettings.defaults("codex", "model").goalMode(true))
        override suspend fun writeSettings(account: String, values: Map<Pair<String, String>, ComposerSettings>) {
          written.complete(values)
        }
      }
      val session = ChatSession(this, "Test", cache = cache) { host }
      try {
        session.start()
        session.state.first { it.online }
        session.target(Destination(space, Mode.WORK))
        val work = session.state.value
        assertFalse(work.creatingGoal)
        session.saveSettings(work, work.settings!!.goalMode(true))
        assertTrue(session.state.value.creatingGoal)
        assertFalse(written.await().values.single().config.flag("goalMode"))
        host.data = directory.copy(organization = true)
        session.refresh()
        assertTrue(session.state.first { it.directory.organization }.creatingGoal)
        session.target(Destination(space, Mode.CHAT))
        assertFalse(session.state.value.settings!!.config.flag("goalMode"))
        session.target(Destination(space, Mode.CODE))
        assertFalse(session.state.value.creatingGoal)
      } finally { session.dispose() }
    }
  }

  @Test fun newInvalidationSupersedesAnInFlightRead() = scenario { host ->
    select(chat)
    state.first { it.goal == goal }
    val release = CompletableDeferred<Unit>()
    val entered = CompletableDeferred<Unit>()
    host.read = {
      entered.complete(Unit)
      release.await()
      goal.copy(status = "paused")
    }
    host.invalidate()
    entered.await()
    host.read = { goal.copy(status = "complete") }
    host.invalidate()
    yield()
    release.complete(Unit)
    val settled = state.first { it.goal?.status == "complete" }
    assertEquals(3, host.reads.size)
    assertTrue(settled.canChangeGoal)
  }

  @Test fun goalsAreNotReadForUnsupportedComputersReplicasOrClaude() = scenario({
    data = data.copy(chats = listOf(chat.copy(provider = "claude_code"), other.copy(readOnly = true)))
  }) { host ->
    for (row in host.data.chats) {
      select(row)
      state.first { it.historyReady }
      host.invalidate(row.id)
      yield()
      assertNull(state.value.goal)
    }
    host.data = directory.copy(goalSummary = false)
    refresh()
    state.first { !it.directory.goalSummary }
    select(chat)
    state.first { it.historyReady }
    assertTrue(host.reads.isEmpty())
  }

  @Test fun summaryOnlyHostsRemainReadOnlyAndUpdatesComeFromFreshReads() = scenario({
    data = data.copy(goalControls = false)
  }) { host ->
    select(chat)
    val initial = state.first { it.goal != null }
    assertFalse(initial.canChangeGoal)
    assertFalse(changeGoal(initial, GoalAction.PAUSE))
    host.invalidate(other.id)
    host.summary = goal.copy(tokensUsed = 4321)
    host.invalidate()
    val current = state.first { it.goal?.tokensUsed == 4321L }
    assertEquals(goal.objective, current.goal?.objective)
    assertEquals(listOf(chat.id, chat.id), host.reads)
    assertTrue(host.writes.isEmpty())
  }

  @Test fun transientFailureKeepsTheLastConfirmedGoalAndNullClearsIt() = scenario { host ->
    select(chat)
    state.first { it.canChangeGoal }
    host.read = { throw IOException() }
    host.invalidate()
    val failed = state.first { it.goalReadFailed }
    assertEquals(goal, failed.goal)
    assertFalse(failed.canChangeGoal)
    host.read = { null }
    refreshGoal()
    state.first { !it.goalReadFailed && it.goal == null }
    assertTrue(host.writes.isEmpty())
  }

  @Test fun delayedReadsCannotCrossConversationOrProviderChanges() = scenario { host ->
    val late = CompletableDeferred<Unit>()
    val entered = CompletableDeferred<Unit>()
    host.read = { id ->
      if (id == chat.id) {
        entered.complete(Unit)
        withContext(NonCancellable) { late.await() }
        goal
      } else goal.copy(objective = "Second")
    }
    select(chat)
    entered.await()
    select(other)
    val second = state.first { it.goal?.objective == "Second" }
    late.complete(Unit)
    yield()
    assertEquals("Second", state.value.goal?.objective)
    host.data = directory.copy(chats = listOf(chat, other.copy(provider = "claude_code")))
    refresh()
    state.first { it.provider == "claude_code" && it.goal == null }
    assertFalse(changeGoal(second, GoalAction.CLEAR))
  }

  @Test fun newRevisionInvalidatesAnEditorButUsageTicksDoNot() = scenario { host ->
    select(chat)
    val source = state.first { it.canChangeGoal }
    host.summary = goal.copy(tokensUsed = 500)
    host.invalidate()
    state.first { it.goal?.tokensUsed == 500L }
    host.write = { request -> host.summary = goal.copy(objective = request.objective!!, revision = "b".repeat(64)) }
    assertTrue(changeGoal(source, GoalAction.EDIT, "New"))
    val current = state.first { it.goal?.objective == "New" && it.canChangeGoal }
    assertFalse(changeGoal(source, GoalAction.CLEAR))
    assertEquals(1, host.writes.size)
    assertTrue(current.canChangeGoal)
  }

  @Test fun refusingAStaleRevisionRefreshesTheAuthoritativeGoal() = scenario { host ->
    select(chat)
    val source = state.first { it.canChangeGoal }
    host.write = {
      host.summary = goal.copy(status = "blocked", revision = "b".repeat(64))
      throw Refused()
    }
    assertTrue(changeGoal(source, GoalAction.PAUSE))
    val rejected = state.first { it.goalRefused && it.goal?.status == "blocked" }
    assertNull(rejected.goalChange)
    assertFalse(changeGoal(source, GoalAction.PAUSE))
    dismissGoalError()
    assertFalse(state.value.goalRefused)
  }

  @Test fun recoveredReceiptDoesNotUndoANewerDesktopChange() = scenario { host ->
    select(chat)
    val before = state.first { it.canChangeGoal }
    host.write = { throw UnknownDelivery() }
    assertTrue(changeGoal(before, GoalAction.PAUSE))
    assertFalse(changeGoal(before, GoalAction.PAUSE))
    state.first { it.goalChange?.uncertain == true }
    host.summary = goal.copy(status = "complete", revision = "d".repeat(64))
    host.write = {}
    checkGoalChange()
    val after = state.first { it.goal?.status == "complete" && it.canChangeGoal }
    assertEquals("complete", after.goal?.status)
    assertSame(host.writes[0], host.writes[1])
  }

  @Test fun checkWorksFromHomeAndNeverOverlaysAnotherChat() = scenario { host ->
    select(chat)
    val before = state.first { it.canChangeGoal }
    host.write = { throw UnknownDelivery() }
    changeGoal(before, GoalAction.PAUSE)
    state.first { it.goalChange?.uncertain == true }
    home()
    assertNull(state.value.goal)
    host.write = {}
    checkGoalChange()
    state.first { it.goalChange == null }
    assertNull(state.value.goal)
    assertSame(host.writes[0], host.writes[1])
    assertEquals(listOf(chat.id), host.reads)
  }

  @Test fun accountChangeRetiresThePendingCommand() = scenario { host ->
    select(chat)
    val before = state.first { it.canChangeGoal }
    host.write = { throw UnknownDelivery() }
    changeGoal(before, GoalAction.PAUSE)
    state.first { it.goalChange?.uncertain == true }
    host.data = directory.copy(account = "b")
    refresh()
    state.first { it.directory.account == "b" }
    assertNull(state.value.goal)
    assertNull(state.value.goalChange)
    checkGoalChange()
    assertEquals(1, host.writes.size)
  }
}
