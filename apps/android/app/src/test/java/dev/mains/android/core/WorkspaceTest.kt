package dev.mains.android.core

import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class WorkspaceTest {
  private val project = CodeProject("p", "Product", "main")
  private val item = Workspace("a", "App", project, "/work", "feature/inbox", "develop", true)
  private val other = item.copy(id = "b", name = "Docs", root = "/docs", branch = "main")
  private val space = Space("s", "Codex", "codex", Mode.CODE, "sample")
  private val data = Directory("owner", listOf(space), workspaceList = listOf(item, other), workspaceManagement = true)
  private val online = ChatState(Link.ONLINE, data)

  @Test fun onlyLiveLocalBranchesCanBeRenamedAndTheExpectedBranchIsRequired() {
    val rename = WorkspaceChange("owner", item, WorkspaceAction.RENAME, "  feature/new  ")
    assertEquals(Json.parseToJsonElement(
      """["a",{"action":"renameBranch","branch":"feature/new","expectedBranch":"feature/inbox"}]"""), rename.args)
    for (name in listOf("HEAD", "@", "x..y", "a/.b", "a.lock/b", "foo/", "-bad", "a b", "a\\b", "a\u0000",
        "a@{1}", "a//b", "a:", "a.", "a".repeat(241))) assertFalse(name, validBranch(name))
    assertTrue(validBranch("özellik/arama"))
    for (invalid in listOf(item.copy(branch = null), item.copy(branch = "HEAD"), other,
        item.copy(branch = "develop"), item.copy(pathExists = null), item.copy(pathExists = false),
        item.copy(replica = true))) {
      assertFalse(invalid.canRename)
      assertThrows(IllegalArgumentException::class.java) { WorkspaceChange("owner", invalid, WorkspaceAction.RENAME, "x") }
    }
    assertThrows(IllegalArgumentException::class.java) {
      WorkspaceChange("owner", item, WorkspaceAction.RENAME, " feature/inbox ")
    }
  }

  @Test fun minimalPayloadsAndReceiptsAreBoundToTheWorkspaceAndAction() {
    for (action in listOf(WorkspaceAction.ARCHIVE, WorkspaceAction.DELETE, WorkspaceAction.WORKTREE)) {
      val request = WorkspaceChange("owner", item, action)
      assertEquals(buildJsonArray { add("a"); addJsonObject { put("action", action.wire) } }, request.args)
      val reply = buildJsonObject { put("workspaceId", "a"); put("action", action.wire) }
      request.verify(reply)
      for (wrong in listOf(JsonNull, JsonObject(reply + ("workspaceId" to JsonPrimitive("b"))),
          JsonObject(reply + ("action" to JsonPrimitive("setPinned"))))) {
        assertThrows(UnknownDelivery::class.java) { request.verify(wrong) }
      }
    }
    assertFalse(online.copy(link = Link.OFFLINE).canManage(item, WorkspaceAction.PIN))
    assertFalse(online.copy(directory = data.copy(workspaceManagement = false)).canManage(item, WorkspaceAction.DELETE))
    assertFalse(online.canManage(item, WorkspaceAction.UNPIN))
    assertThrows(IllegalArgumentException::class.java) { WorkspaceChange("owner", item.copy(project = null), WorkspaceAction.WORKTREE) }
  }

  @Test fun theHostCannotExposeAReplicaPathOrTargetAnArchivedOrForeignWorkspace() {
    fun rows(s: String) = Json.parseToJsonElement(s).jsonArray.map { it.jsonObject }
    val list = readWorkspaces("owner", rows("""[
      {"id":"foreign","accountId":"other"},{"id":"old","isArchived":true},
      {"id":"missing","rootPath":"/gone"},
      {"id":"copy","isReplica":true,"metadata":{"lastBranch":"review"},"rootPath":"/elsewhere"},
      {"id":"local","projectId":"p","pinnedAt":"2026-12-01T12:00:00Z","metadata":{"worktree":{"enabled":true}}}
    ]"""), rows("""[{"id":"p","name":"Studio","defaultBranch":"main"}]"""), rows("""[
      {"workspaceId":"missing","pathExists":false},{"workspaceId":"copy","pathExists":true,"branch":"wrong"},
      {"workspaceId":"local","branch":"main","pathExists":true}
    ]"""))
    assertEquals(3, list.size)
    val local = list.first()
    assertTrue(local.pinned && local.worktree && local.protectedBranch && local.matches("STUDIO"))
    val replica = list.single { it.replica }
    assertNull(replica.root)
    assertEquals("review", replica.branch)
    val snapshot = data.copy(workspaceList = list)
    assertEquals("local", snapshot.workspaces.single().id)
    assertTrue(snapshot.workspaceRoots.isEmpty())
    assertFalse(online.copy(directory = snapshot).canManage(replica, WorkspaceAction.DELETE))
  }

  @Test fun runningAndPhoneQueuedChatsOnlyBlockRetiringTheirOwnWorkspace() {
    val chat = Chat("run", "Fix", "codex", Mode.CODE, "s", project = item.id)
    val entry = QueueEntry(chat, "next", emptyList(), data.settings(chat))
    for (view in listOf(online.copy(queues = mapOf(chat.id to PhoneQueue(listOf(entry)))),
        online.copy(directory = data.copy(chats = listOf(chat.copy(status = "running")))),
        online.copy(directory = data.copy(chats = listOf(chat.copy(status = "queued")))))) {
      assertFalse(view.canManage(item, WorkspaceAction.DELETE))
      assertFalse(view.canManage(item, WorkspaceAction.ARCHIVE))
      assertTrue(view.canManage(other, WorkspaceAction.DELETE))
      assertTrue(view.canManage(item, WorkspaceAction.PIN))
    }
  }

  private inner class Host : Backend {
    override val events = Channel<Push>(64)
    var snapshot = data
    var lose = false
    var refuse = false
    val requests = mutableListOf<WorkspaceChange>()
    suspend fun refresh() = events.send(Push("workspace:gitStateChanged", buildJsonObject { put("workspaceId", "a") }))
    override suspend fun directory(viewed: String?) = snapshot
    override suspend fun history(id: String) = emptyList<Message>()
    override suspend fun cards(provider: String) = emptyList<Card>()
    override suspend fun models(provider: String) = emptyList<Option>()
    override suspend fun perform(command: Command) = error("Unexpected send")
    override fun close() = Unit
    override suspend fun manage(request: WorkspaceChange) {
      requests.add(request)
      if (refuse) throw Refused()
      if (request.action.retires) snapshot = snapshot.copy(workspaceList =
        snapshot.workspaceList.filterNot { it.id == request.workspaceId })
      if (lose) throw UnknownDelivery()
    }
  }

  private fun scenario(block: suspend ChatSession.(Host) -> Unit) = runBlocking {
    withTimeout(6500) {
      val server = Host()
      val session = ChatSession(this, "Test") { server }
      try {
        session.start()
        session.state.first { it.online }
        session.block(server)
      } finally {
        session.dispose()
      }
    }
  }

  @Test fun staleBranchConfirmationAndUnavailableTargetsCannotSend() = scenario { host ->
    composeInWorkspace("a")
    val original = state.value
    edit("pending")
    host.snapshot = data.copy(workspaceList = listOf(item.copy(branch = "different"), other))
    host.refresh()
    state.first { it.workspace?.branch == "different" }
    manageWorkspace(original, item, WorkspaceAction.RENAME, "new")
    assertTrue(host.requests.isEmpty())
    host.snapshot = data.copy(workspaceList = listOf(item.copy(pathExists = false), other))
    host.refresh()
    state.first { !it.projectHome }
    assertFalse(state.value.canSend)
    assertNull(state.value.workspaceId)
    composeInWorkspace("a")
    assertFalse(state.value.projectHome)
  }

  @Test fun fixedDestinationsKeepDistinctDraftsAndOnlyTheRetiredDestinationCloses() = scenario {
    composeInWorkspace("a")
    edit("App draft")
    assertEquals("/work", state.value.root)
    composeInWorkspace("b")
    assertEquals("", state.value.draft)
    edit("Docs draft")
    target(Destination(space, Mode.CODE, "a"))
    assertEquals("/docs", state.value.root)
    composeInWorkspace("a")
    assertEquals("App draft", state.value.draft)
    manageWorkspace(state.value, other, WorkspaceAction.ARCHIVE)
    state.first { it.directory.workspace("b") == null }
    assertTrue(state.value.projectHome && state.value.canSend)
    assertEquals("App draft", state.value.draft)
    manageWorkspace(state.value, item, WorkspaceAction.DELETE)
    state.first { it.directory.workspace("a") == null }
    assertFalse(state.value.projectHome || state.value.canSend)
    assertEquals("", state.value.draft)
  }

  @Test fun earlyRemovalDoesNotRedirectAnUnconfirmedDraftAndCheckReusesTheCommand() = scenario { host ->
    composeInWorkspace("a")
    edit("pending")
    host.lose = true
    manageWorkspace(state.value, item, WorkspaceAction.ARCHIVE)
    state.first { it.workspaceChange?.uncertain == true }
    host.snapshot = host.snapshot.copy(workspaceList = listOf(other.copy(name = "Updated")))
    host.refresh()
    val pending = state.first { it.directory.workspace("b")?.name == "Updated" }
    assertEquals("a", pending.workspaceId)
    assertEquals("pending", pending.draft)
    assertFalse(pending.canSend)
    assertEquals(1, host.requests.size)
    host.lose = false
    checkWorkspaceChange()
    state.first { it.workspaceChange == null && !it.projectHome }
    assertSame(host.requests.first(), host.requests[1])
    assertNull(state.value.workspaceId)
  }

  @Test fun refusalKeepsTheWorkspaceAndAccountChangesDiscardUnresolvedReceipts() = scenario { host ->
    host.refuse = true
    manageWorkspace(state.value, item, WorkspaceAction.DELETE)
    state.first { it.workspaceRefused }
    assertEquals(item, state.value.directory.workspace("a"))
    host.refuse = false
    host.lose = true
    manageWorkspace(state.value, item, WorkspaceAction.WORKTREE)
    state.first { it.workspaceChange?.uncertain == true }
    host.snapshot = data.copy(account = "next")
    host.refresh()
    state.first { it.directory.account == "next" }
    assertNull(state.value.workspaceChange)
    checkWorkspaceChange()
    assertEquals(2, host.requests.size)
  }

  @Test fun iosFixtureShowsGitStateWithoutEnablingManagement() {
    assumeTrue(System.getenv("MAINS_IOS_FIXTURE") == "1")
    runBlocking {
      val computer = Computer("http://127.0.0.1:18792".toHttpUrl(), "ios-fixture", "Test Mac", "fixture-device-token")
      MainsClient().connect(computer).use { server ->
        val directory = server.directory(null)
        val main = requireNotNull(directory.workspace("fixture-workspace"))
        assertEquals("main", main.branch)
        assertEquals("Mains", main.project?.name)
        assertEquals("master", directory.workspace("fixture-docs")?.branch)
        assertEquals("/fixture/mains", main.root)
        assertFalse(directory.workspaceManagement)
        assertFalse(online.copy(directory = directory).canManage(main, WorkspaceAction.WORKTREE))
      }
    }
  }

  @Test fun socketManagesWorktreesAndRecoversALostCreationReceiptWithoutDuplicates() {
    assumeTrue(System.getenv("MAINS_ANDROID_FIXTURE") == "1")
    runBlocking {
      withTimeout(20000) {
        val client = MainsClient()
        val computer = client.pair("http://127.0.0.1:18789".toHttpUrl(), "android-test", "QA", "0.1")
        val session = ChatSession(this, "Test") { client.connect(computer) }
        val state = session.state
        fun manage(id: String, action: WorkspaceAction, name: String = "") {
          val source = state.value
          val workspace = requireNotNull(source.directory.workspace(id))
          assertTrue(source.canManage(workspace, action))
          session.manageWorkspace(source, workspace, action, name)
        }
        try {
          session.start()
          val initial = state.first { it.online }
          assertTrue(initial.directory.workspace("app")!!.protectedBranch)
          assertFalse(initial.directory.workspace("gone")!!.usable)
          assertEquals("feature/remote", initial.directory.workspace("copy")!!.branch)
          manage("app", WorkspaceAction.WORKTREE)
          val created = state.first { it.workspaceChange == null && it.directory.workspaceList.any { w -> w.worktree } }
          val id = created.directory.workspaceList.single { it.worktree }.id
          assertTrue(created.worktreeCreated)
          manage(id, WorkspaceAction.PIN)
          state.first { it.workspaceChange == null && it.directory.workspace(id)?.pinned == true }
          manage(id, WorkspaceAction.UNPIN)
          state.first { it.workspaceChange == null && it.directory.workspace(id)?.pinned == false }
          manage(id, WorkspaceAction.RENAME, "fixture/drop-reply")
          state.first { it.workspaceChange == null && it.directory.workspace(id)?.branch == "fixture/drop-reply" }
          manage(id, WorkspaceAction.WORKTREE)
          state.first { it.online && it.workspaceChange?.uncertain == true && it.directory.workspaceList.count { w -> w.worktree } == 2 }
          session.checkWorkspaceChange()
          val checked = state.first { it.workspaceChange == null }
          assertFalse(checked.workspaceRefused)
          val all = client.connect(computer).use { it.directory(null) }.workspaceList.filter { it.worktree }
          assertEquals(2, all.size)
          val second = all.single { it.id != id }.id
          manage(id, WorkspaceAction.ARCHIVE)
          state.first { it.workspaceChange == null && it.directory.workspace(id) == null }
          manage(second, WorkspaceAction.DELETE)
          state.first { it.workspaceChange == null && it.directory.workspace(second) == null }
          assertEquals("app", client.connect(computer).use { it.directory(null) }.workspaces.single().id)
        } finally {
          session.dispose()
        }
      }
    }
  }
}
