package dev.mains.android.core

import kotlinx.coroutines.*
import kotlinx.serialization.json.JsonObject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

// Leave headroom for the clipboard Binder envelope and UTF-16 encoding.
private const val CLIP_LIMIT = 256 * 1024

internal enum class Link { CONNECTING, ONLINE, OFFLINE, DENIED, INCOMPATIBLE }
internal enum class Notice { REFUSED, MISSING, UNKNOWN, RETRY, HISTORY, FILE_LIMIT, FILE_ERROR, QUEUE_LIMIT, SAVE_REFUSED, SETTINGS_CHANGED }

internal data class ChatState(
  val link: Link = Link.CONNECTING,
  val directory: Directory = Directory(),
  val approvals: ApprovalState = ApprovalState(),
  val search: ChatSearch = ChatSearch(),
  val match: SearchMatch? = null,
  val change: ChangeStatus? = null,
  val atlasRevision: Long = 0,
  val atlasConnection: Long = 0,
  val atlasChange: AtlasDelivery? = null,
  val atlasNotice: AtlasNotice? = null,
  val atlasConfirmed: String? = null,
  val goal: GoalSummary? = null,
  val goalRefreshing: Boolean = false,
  val goalReadFailed: Boolean = false,
  val goalChange: GoalDelivery? = null,
  val goalRefused: Boolean = false,
  val fork: ForkDelivery? = null,
  val replyForks: Map<String, ReplyFork> = emptyMap(),
  val restoreAnchor: ReadingAnchor? = null,
  val changeRefused: Boolean = false,
  val workspaceChange: WorkspaceStatus? = null,
  val workspaceRefused: Boolean = false,
  val worktreeCreated: Boolean = false,
  val target: Destination? = null,
  val projectHome: Boolean = false,
  val mode: Mode = Mode.CHAT,
  val selectedId: String? = null,
  val messages: List<Message> = emptyList(),
  val thought: String? = null,
  val outputIds: List<Long> = emptyList(),
  val stopping: Boolean = false,
  val agents: AgentWindow = AgentWindow(),
  val models: List<Option> = emptyList(),
  val policy: JsonObject? = null,
  val loadingOptions: Boolean = false,
  val homeSettings: ComposerSettings? = null,
  val savingSettings: Boolean = false,
  val unknownSettings: Set<String> = emptySet(),
  val queues: Map<String, PhoneQueue> = emptyMap(),
  val computerQueues: List<ComputerQueue> = emptyList(),
  val cards: List<Card> = emptyList(),
  val input: DraftText = DraftText(), val contextRevision: Long = 0,
  val files: List<Attachment> = emptyList(),
  val importing: Boolean = false,
  val reading: Boolean = false,
  val historyReady: Boolean = false,
  val history: HistoryPosition = HistoryPosition(),
  val selection: Long = 0,
  val receipt: RunReceipt? = null,
  val sending: Boolean = false,
  val notice: Notice? = null,
  val disclosure: String? = null,
) {
  val draft get() = input.text
  val contextScope get() = provider?.let { ContextScope(it, workspaceId, root) }
  val selected get() = directory.chats.find { it.id == selectedId }
  fun retiring(id: String) = change?.run == id && change.action.retires
  val deleting get() = change?.action == ChatAction.DELETE && change.run == selectedId
  val online get() = link == Link.ONLINE
  val uncertain get() = notice == Notice.RETRY || notice == Notice.UNKNOWN
  val deciding get() = receipt?.delivery == Delivery.SENDING
  val awaitingCheck get() = receipt?.delivery == Delivery.UNCERTAIN
  val provider get() = selected?.provider ?: target?.space?.provider
  val composerMode get() = selected?.mode ?: mode
  val workspaceId get() = if (composerMode != Mode.CODE) null else if (selected == null) target?.project else selected?.project
  val workspace get() = directory.workspace(workspaceId)
  val root get() = directory.workspaceRoots[workspaceId]
  fun usableWorkspace(id: String?) = directory.workspace(id)?.usable == true &&
    workspaceChange?.let { it.workspaceId == id && it.action.retires } != true
  val unavailableWorkspace get() = composerMode == Mode.CODE && (selected != null || workspaceId != null) &&
    !usableWorkspace(workspaceId)
  val queue get() = queues[selectedId]
  val checkingSettings get() = selectedId in unknownSettings
  val settings: ComposerSettings? get() {
    queue?.edit?.let { return it.settings }
    selected?.let { return directory.settings(it) }
    val dest = target ?: return null
    val model = dest.model ?: dest.space.model ?: models.find { it.default }?.id ?: models.firstOrNull()?.id
    return homeSettings?.forMode(dest.space.provider, dest.mode)
      ?: ComposerSettings.defaults(dest.space.provider, model, directory.configs[dest.space.provider])
  }
  val locked get() = sending || importing || uncertain || deciding || savingSettings
  val waiting get() = fork?.blocking == true || change != null || unavailableWorkspace || match != null || awaitingCheck || checkingSettings || queue?.unknown != null || queue?.sending == true
  val canConfigure get() = online && !locked && !waiting && selected?.readOnly != true && settings != null
  val willQueue get() = queue != null || selected?.active == true && selected?.supportsQueue == true
  val canDecide get() = online && !locked && !waiting && queue?.edit == null && disclosure == null &&
    approvals.reviews.none { it.delivery == Delivery.SENDING || it.delivery == Delivery.UNCERTAIN }
  val canSend get() = online && !locked && !waiting && (draft.isNotBlank() || files.isNotEmpty()) && if (selectedId != null) {
    selected?.let { chat ->
      !chat.readOnly && (if (willQueue) chat.supportsQueue && queue?.edit?.chat?.sameTarget(chat) != false else !chat.active)
    } == true
  } else target != null && (mode != Mode.CODE || target.project != null)
}

// All state changes happen on the owner scope's main dispatcher. No credentials,
// prompts or unacknowledged commands are serialized into saved activity state.
internal class ChatSession(
  private val scope: CoroutineScope,
  val name: String,
  val demo: Boolean = false,
  private val cache: SettingsCache? = null,
  private val connect: suspend () -> Backend,
) {
  private val mutable = MutableStateFlow(ChatState())
  val state = mutable.asStateFlow()
  private var view: ChatState
    get() = mutable.value
    set(value) { mutable.value = value }
  private var backend: Backend? = null
  private var connection: Job? = null
  private var refreshJob: Job? = null
  private var historyJob: Job? = null
  private var optionsJob: Job? = null
  private var commandJob: Job? = null
  private var expiryJob: Job? = null
  private var listDirty = false
  private var historyDirty = false
  private var transcript: Transcript? = null
  // A new run can publish its first snapshot before the execute response tells
  // us its ID. Keep only a few candidates and reveal only the acknowledged one.
  private val earlyStreams = linkedMapOf<String, Transcript>()
  // The project compose shortcut has its own draft. Picking a project on ordinary Home keeps the current text.
  private data class DraftKey(val run: String?, val project: String? = null, val space: String? = null, val code: Boolean = false)
  private val ChatState.draftKey get() = if (projectHome)
    DraftKey(null, target?.project, target?.space?.id, mode == Mode.CODE) else DraftKey(selectedId)
  private val drafts = mutableMapOf<DraftKey, DraftText>()
  private val catalogues = linkedMapOf<ContextScope, ContextCatalogue>()
  private var contextRequest = 0L
  private val fileDrafts = mutableMapOf<DraftKey, List<Attachment>>()
  private var importJob: Job? = null
  private var picker: Pair<String, List<String?>>? = null
  private val consents = mutableSetOf<String>()
  private var pending: Command? = null

  private val preferences = mutableMapOf<Pair<String, String>, ComposerSettings>()
  private val changes = mutableMapOf<String, SettingsChange>()
  private var saveJob: Job? = null
  private var cacheJob: Job? = null
  private var directoryRevision = 0L
  private var saved = SavedChats()
  private var savedJob: Job? = null
  private var restored = false
  private var preferencesLoaded = false
  private val finder = ChatFinder(scope, { view }, { backend }, { saved }, { view = view.copy(search = it) }) { chat, match ->
    if (view.directory.chats.none { it.id == chat.id }) {
      view = view.copy(directory = view.directory.copy(chats = view.directory.chats + chat))
      updateSaved(saved.sync(view.directory, chat.id))
    }
    navigate(chat.id, match = match)
    if (view.online) updateList(immediate = true)
  }
  private var computerJob: Job? = null
  private var projectionExpiry: Job? = null
  private val queues = MessageQueues(scope, { view }, { backend }, { id ->
    view.fork?.blocking == true || view.change != null || view.sending || view.uncertain || view.deciding || id in unsettled || id in changes ||
      (view.selectedId == id && (view.importing || view.disclosure != null))
  }, { view = view.copy(queues = it) }) { id, started ->
    if (started) {
      // The receipt may arrive before the corresponding status push. Close the idle-send window.
      val chats = view.directory.chats.map { if (it.id == id) it.copy(status = "running") else it }
      view = view.copy(directory = view.directory.copy(chats = chats))
    }
    if (view.selectedId == id) {
      syncGoal()
      loadHistory()
    }
    updateList(immediate = true)
  }

  private val atlasCache = cache?.takeUnless { demo }?.let(::AtlasCache)
  private var atlasUnsupported = false
  private val atlasChanges = PendingChanges<AtlasChange, AtlasDelivery>(scope, { backend }, { server, change ->
    try {
      server.atlasWrite(change)
    } catch (e: AtlasUnsupported) {
      atlasUnsupported = true
      throw e
    }
  }, { change, uncertain -> AtlasDelivery(change.id, uncertain) }, { status, refused ->
    view = view.copy(atlasChange = status, atlasNotice = when {
      !refused -> null
      atlasUnsupported -> AtlasNotice.UNSUPPORTED
      else -> AtlasNotice.REFUSED
    })
    atlasUnsupported = false
  }) { request, _ ->
    // A replayed receipt can predate other clients' edits. Re-read instead of patching the library.
    view = view.copy(atlasRevision = view.atlasRevision + 1, atlasChange = null, atlasConfirmed = request.id,
      atlasNotice = if (request.save) AtlasNotice.SAVED else AtlasNotice.UPDATED)
  }

  fun atlasReader(state: ChatState): AtlasReader {
    val account = state.directory.account
    val server = backend.takeIf { state.online }
    if (state.online && server == null || !state.online && state.link != Link.OFFLINE) throw Disconnected()
    return AtlasReader(account, server, atlasCache, { state.atlasRevision == view.atlasRevision }) {
      val now = view
      state.link == now.link && state.atlasConnection == now.atlasConnection && now.directory.account == account &&
        (server == null || server === backend)
    }
  }

  fun changeAtlas(request: AtlasChange): Boolean {
    if (backend == null || !view.online || view.atlasChange != null || request.account != view.directory.account) return false
    val collection = request.data.string("collectionId")
    if (collection != null && view.directory.collections.none { it.id == collection }) return false
    atlasChanges.apply(request)
    return true
  }

  fun checkAtlas() {
    if (view.online && view.atlasChange?.uncertain == true) atlasChanges.check()
  }

  fun dismissAtlasNotice() { view = view.copy(atlasNotice = null) }

  private var goalJob: Job? = null
  private var goalTarget: GoalOwner? = null
  private var goalStatus: String? = null
  private var goalDirty = false

  private fun resetGoal() {
    goalJob?.cancel()
    goalJob = null
    goalTarget = null
    goalStatus = null
    goalDirty = false
    view = view.copy(goal = null, goalReadFailed = false, goalRefreshing = false)
  }

  // The goal belongs to the selected Codex thread, independently of its current goalMode toggle.
  // A push only invalidates the read. Discard results overtaken by another push or selection.
  private fun syncGoal(force: Boolean = false) {
    val server = backend
    val owner = view.goalOwner.takeIf { server != null }
    if (owner != goalTarget) resetGoal()
    if (server == null || owner == null) return
    val status = view.selected?.status
    if (!force && goalTarget == owner && goalStatus == status) return
    goalTarget = owner
    goalStatus = status
    if (goalJob?.isActive == true) {
      goalDirty = true
      return
    }
    goalJob = scope.launch {
      do {
        goalDirty = false
        val result = runCatching { server.goalSummary(owner.run) }
        ensureActive()
        if (backend !== server || owner != view.goalOwner) return@launch
        if (!goalDirty) {
          view = view.copy(goal = result.getOrElse { view.goal }, goalRefreshing = false,
            goalReadFailed = result.isFailure)
        }
      } while (goalDirty)
    }
  }

  fun refreshGoal() {
    syncGoal(force = true)
  }

  private val goalChanges = PendingChanges<GoalChange, GoalDelivery>(scope, { backend }, { server, request ->
    try {
      server.changeGoal(request)
    } catch (error: Disconnected) {
      currentCoroutineContext().ensureActive()
      if (backend === server) {
        view = view.copy(link = Link.OFFLINE)
        server.close()
      }
      throw error
    }
  }, { request, uncertain -> GoalDelivery(request.run, request.action, uncertain) }, { delivery, refused ->
    val refresh = refused && view.goalChange?.run == view.goalOwner?.run && view.goalOwner != null
    view = view.copy(goalChange = delivery, goalRefused = refused, goalRefreshing = refresh || view.goalRefreshing)
    if (refresh) refreshGoal()
  }) { request, _ ->
    // A receipt confirms delivery, even if another device has since changed the goal.
    val selected = request.run == view.goalOwner?.run
    view = view.copy(goalChange = null, goalRefreshing = selected)
    if (selected) refreshGoal()
  }

  fun changeGoal(source: ChatState, action: GoalAction, text: String = ""): Boolean {
    val current = view.goal ?: return false
    val owner = view.goalOwner ?: return false
    if (!view.canChangeGoal || owner != source.goalOwner || current.revision != source.goal?.revision ||
      !current.allows(action) || action == GoalAction.EDIT && !current.validEdit(text)) return false
    goalChanges.apply(GoalChange(owner.run, current, action, text))
    return true
  }

  fun checkGoalChange() {
    if (view.online && view.directory.goalControls && view.goalChange?.uncertain == true) goalChanges.check()
  }

  fun dismissGoalError() {
    view = view.copy(goalRefused = false)
  }

  private val chatChanges = PendingChanges<ChatChange, ChangeStatus>(scope, { backend }, { server, request ->
    server.change(request)
    if (request.action == ChatAction.HANDOFF) {
      // A recovered receipt describes the original switch. Read the current target before unlocking sends.
      val fresh = try {
        server.current(request.chat.id, request.account)
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        throw UnknownDelivery()
      }
      currentCoroutineContext().ensureActive()
      if (backend !== server || view.directory.account != request.account) throw UnknownDelivery()
      directoryRevision++
      val chats = view.directory.chats.mapNotNull { if (it.id == request.chat.id) fresh else it }
      applyDirectory(view.directory.copy(chats = chats))
    }
  },
    { request, uncertain -> request.status.copy(uncertain = uncertain) }, { status, refused ->
    view = view.copy(change = status, changeRefused = refused)
    if (refused) {
      loadHistory()
      queues.kickAll()
      updateList(immediate = true)
    }
  }, ::changed)

  private val workspaceChanges = PendingChanges<WorkspaceChange, WorkspaceStatus>(scope, { backend }, Backend::manage,
    { request, uncertain -> request.status.copy(uncertain = uncertain) }, { status, refused ->
      view = view.copy(workspaceChange = status, workspaceRefused = refused,
        worktreeCreated = status == null && !refused && view.worktreeCreated)
      if (refused) updateList(immediate = true)
    }) { request, _ ->
      directoryRevision++
      view = view.copy(workspaceChange = null, worktreeCreated = request.action == WorkspaceAction.WORKTREE)
      if (request.action.retires) {
        val id = request.workspaceId
        if (view.projectHome && view.workspaceId == id) navigate(null)
        if (request.action == WorkspaceAction.DELETE) {
          drafts.keys.removeAll { it.code && it.project == id }
          fileDrafts.keys.removeAll { it.code && it.project == id }
        }
        val data = view.directory
        applyDirectory(data.copy(workspaceList = data.workspaceList.filterNot { it.id == id }))
      }
      // A recovered receipt may predate another device's change. Read live Git and workspace state.
      updateList(immediate = true)
    }

  fun manageWorkspace(source: ChatState, item: Workspace, action: WorkspaceAction, branch: String = "") {
    if (source.directory.account != view.directory.account || !source.canManage(item, action)) return
    val live = view.directory.workspace(item.id) ?: return
    if (live.project?.id != item.project?.id || live.name != item.name || live.root != item.root ||
      !view.canManage(live, action)) return
    if (action == WorkspaceAction.RENAME &&
      (live.branch != item.branch || branch.trim() == live.branch || !validBranch(branch.trim()))) return
    if (action.retires && view.directory.chats.any { it.mode == Mode.CODE && it.project == live.id && it.id in unsettled }) return
    workspaceChanges.apply(WorkspaceChange(view.directory.account, live, action, branch))
  }

  fun checkWorkspaceChange() {
    if (view.online && view.directory.workspaceManagement && !view.locked && view.workspaceChange?.uncertain == true) {
      workspaceChanges.check()
    }
  }

  fun dismissWorkspaceNotice() {
    view = view.copy(workspaceRefused = false, worktreeCreated = false)
  }

  private val approvals = Approvals(scope, { view = view.copy(approvals = it) }) {
    loadHistory(defer = true)
    updateList()
  }

  private fun syncApprovals(refresh: Boolean = false) =
    approvals.attach(backend, view.directory.account, view.selected, refresh)

  fun decide(request: ToolApproval, decision: ApprovalAction?) {
    if (!view.online || view.locked || view.waiting) return
    if (view.inlineApproval(request)) return
    approvals.decide(request, decision)
  }

  // Unconfirmed commands (including answers) stay private to this pairing.
  // The UI only needs the target identity, action and delivery state.
  private val unsettled = mutableMapOf<String, RunDecision>()
  private var decisionJob: Job? = null
  private data class Target(val run: String, val id: Long, val plan: Boolean)
  private val confirmed = linkedMapOf<Target, PlanStatus?>()

  fun needsConsent(provider: String) = !demo && provider !in consents

  fun submitDecision(
    source: ChatState, proposal: Proposal, action: RunAction, answers: List<String> = emptyList(), consent: Boolean = false,
  ) {
    val chat = view.selected ?: return
    if (!view.canDecide || !view.offers(proposal) || !source.offers(proposal) ||
      source.selection != view.selection || source.directory.account != view.directory.account ||
      source.selectedId != chat.id || source.selected?.provider != chat.provider ||
      source.selected?.spaceId != chat.spaceId) return
    val exit = if (proposal is Plan && proposal.exit && chat.provider == "claude_code") view.liveExit()?.key else null
    if (exit != null && exit != source.liveExit()?.key) return
    val command = RunDecision.create(view.directory.account, chat, proposal, action, answers, exit) ?: return
    if (action.sharesData && needsConsent(chat.provider)) {
      if (!consent) return
      consents.add(chat.provider)
    }
    if (action == RunAction.APPLY) queues.pause(chat.id, PauseReason.PLAN)
    deliver(command, proposal)
  }

  fun checkDecision() {
    val chat = view.selected ?: return
    val original = unsettled[chat.id] ?: return
    if (view.online && view.change == null && view.awaitingCheck && !view.locked && !chat.readOnly &&
      (!original.receipt.plan || view.directory.planDecisions)) deliver(original, null)
  }

  private fun deliver(original: RunDecision, proposal: Proposal?) {
    val server = backend ?: return
    val chat = view.selected ?: return
    val run = chat.id
    val account = view.directory.account
    val page = transcript ?: return
    val checking = proposal == null
    val command = if (checking) original.checkDelivery() else original
    val receipt = command.receipt
    view = view.copy(receipt = receipt)
    decisionJob = scope.launch {
      var dispatched = false
      try {
        // A run can change on another device while a sheet or consent dialog is open.
        if (proposal != null) {
          val rows = server.history(run)
          val pending = server.approvals(run).filter { it.expires > System.currentTimeMillis() }
          val directory = server.directory(run)
          ensureActive()
          val fresh = view.copy(directory = directory, messages = rows,
            approvals = ApprovalState(reviews = pending.map { Review(it, Delivery.READY, null) }, loaded = true))
          if (directory.account != account || fresh.selected?.provider != chat.provider ||
            fresh.selected?.spaceId != chat.spaceId || !fresh.offers(proposal) || !view.offers(proposal) ||
            view.approvals.reviews.any { it.delivery == Delivery.SENDING || it.delivery == Delivery.UNCERTAIN }) throw Refused()
          if (proposal is Plan && proposal.exit && chat.provider == "claude_code") {
            val key = fresh.liveExit()?.key ?: throw Refused()
            if (key != view.liveExit()?.key || key.request != command.payload.string("approvalRequestId") ||
              key.token != command.payload.string("approvalToken")) throw Refused()
          }
        }
        if (backend !== server || page !== transcript || view.directory.account != account ||
          view.selected?.readOnly != false || view.selected?.provider != chat.provider) throw Refused()
        unsettled[run] = original
        dispatched = true
        val result = server.decide(command)
        ensureActive()
        val status = command.verify(result)
        unsettled.remove(run)
        confirmed[Target(run, receipt.id, receipt.plan)] = status
        if (confirmed.size > 128) confirmed.remove(confirmed.keys.first())
        command.payload.string("approvalRequestId")?.let {
          approvals.confirmPlan(ApprovalKey(run, it, command.payload.string("approvalToken")))
        }
        page.replace(reconciled(run, page.saved))
        view = view.copy(receipt = null, agents = page.agents, messages = page.rows, thought = page.thought)
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        val known = !checking && (!dispatched || e is Refused)
        if (known) unsettled.remove(run)
        view = view.copy(receipt = receipt.copy(delivery = if (known) Delivery.REFUSED else Delivery.UNCERTAIN))
      } finally {
        if (isActive) {
          loadHistory()
          updateList(immediate = true)
          syncApprovals(refresh = true)
        }
      }
    }
  }

  private fun reconciled(run: String, rows: List<Message>): List<Message> = rows.mapNotNull { row ->
    val proposal = row.proposal ?: return@mapNotNull row
    val key = Target(run, proposal.id, proposal is Plan)
    if (key !in confirmed) return@mapNotNull row
    when (proposal) {
      is Plan -> if (proposal.status != PlanStatus.PENDING) row
        else row.copy(proposal = proposal.copy(status = requireNotNull(confirmed[key])))
      is Questions -> if (row.text.isBlank()) null else row.copy(proposal = null)
    }
  }

  private fun unresolved(run: String?) = unsettled[run]?.receipt?.copy(delivery = Delivery.UNCERTAIN)

  private fun updateSaved(index: SavedChats, immediate: Boolean = false) {
    if (demo || index == saved) return
    saved = index
    if (cache == null) return
    savedJob?.cancel()
    savedJob = scope.launch {
      if (!immediate) delay(350)
      runCatching { cache.writeChats(index) }
    }
  }

  fun search(query: String, more: Boolean = false) = finder.search(query, more)
  fun openHit(hit: SearchHit) = finder.open(hit)
  fun latest() = historyPage(HistoryDirection.LATEST)

  fun followHistory(follow: Boolean) {
    if (view.match != null || view.history.paging || view.history.following == follow) return
    val position = view.history.follow(follow)
    if (position == view.history) return
    view = view.copy(history = position)
    if (position.following) loadHistory()
  }

  fun historyPage(direction: HistoryDirection) {
    val id = view.selectedId ?: return
    val position = view.history
    if (view.retiring(id) || position.paging || view.match != null && view.locked) return
    if (!view.online) {
      if (direction == HistoryDirection.LATEST && !position.newer && view.match == null) {
        view = view.copy(history = position.copy(following = true, frozenEnd = null,
          landing = direction, revision = position.revision + 1))
      }
      return
    }
    if (view.match?.saved == true && direction != HistoryDirection.LATEST) return
    if (position.request(direction, view.match?.hit?.cursor) == null) return
    loadHistory(direction = direction)
  }

  fun retryHistory() = historyPage(view.history.failed ?: HistoryDirection.REFRESH)

  private var forkJob: Job? = null
  private data class ForkOrigin(val chat: Chat, val match: SearchMatch?, val position: HistoryPosition, val anchor: ReadingAnchor?)
  private val origins = ArrayDeque<ForkOrigin>()
  private var readingAnchor: ReadingAnchor? = null

  fun rememberReadingPosition(selection: Long, anchor: ReadingAnchor?) {
    if (selection == view.selection) readingAnchor = anchor
  }

  fun backFromChat() {
    if (view.locked) return
    val origin = origins.lastOrNull() ?: return home()
    fun restore() {
      origins.removeLast()
      navigate(origin.chat.id, match = origin.match, fromFork = true, restore = origin)
    }
    if (view.directory.chats.any(origin.chat::sameTarget)) return restore()

    // Search can reach beyond the recent list. The parent may have dropped
    // out of that list when the computer started including the child instead.
    val server = backend ?: return home()
    val owner = view.selection
    val account = view.directory.account
    scope.launch {
      val chat = try { server.current(origin.chat.id, account) } catch (_: Exception) { null }
      ensureActive()
      if (server !== backend || view.selection != owner || view.directory.account != account ||
        origins.lastOrNull() !== origin || view.locked) return@launch
      if (chat == null || !origin.chat.sameTarget(chat) || chat.mode != origin.chat.mode) {
        home()
        view = view.copy(notice = Notice.MISSING)
        return@launch
      }
      val data = view.directory
      view = view.copy(directory = data.copy(chats = data.chats.filterNot { it.id == chat.id } + chat))
      restore()
      updateList(immediate = true)
    }
  }

  private fun clearForks() {
    forkJob?.cancel()
    origins.clear()
    readingAnchor = null
    view = view.copy(fork = null)
  }

  fun fork(source: ChatState, row: String?, consent: Boolean = false) {
    val chat = view.selected ?: return
    val item = source.selected ?: return
    val anchor = source.forkAnchor(row) ?: return
    if (!source.canFork || !view.canFork || source.selection != view.selection || !item.sameTarget(chat) ||
      source.directory.account != view.directory.account || item.mode != chat.mode || item.project != chat.project ||
      chat.id in unsettled || chat.id in changes || view.forkAnchor(row) != anchor) return
    if (needsConsent(chat.provider)) {
      if (!consent) return
      consents.add(chat.provider)
    }
    deliverFork(ForkDelivery(ForkCommand(chat, view.directory, anchor), ForkStage.SENDING))
  }

  fun checkFork() {
    val delivery = view.fork ?: return
    if (!view.online || view.locked || view.change != null || view.workspaceChange != null) return
    when (delivery.stage) {
      ForkStage.UNCERTAIN -> if (delivery.command.supported(view.directory)) deliverFork(delivery.copy(stage = ForkStage.SENDING))
      ForkStage.CREATED, ForkStage.UNAVAILABLE -> deliverFork(delivery.copy(stage = ForkStage.OPENING))
      else -> Unit
    }
  }

  fun dismissFork() {
    if (view.fork?.blocking == false) view = view.copy(fork = null)
  }

  // Until a valid receipt arrives, retry only the exact original command.
  // After that point recovery is always a read of the acknowledged child.
  private fun deliverFork(delivery: ForkDelivery) {
    val server = backend ?: return
    val command = delivery.command
    val owner = view.selection
    val openHere = delivery.child != null || command.source.sameTarget(view.selected)
    view = view.copy(fork = delivery)
    forkJob = scope.launch {
      fun owns() = isActive && backend === server && view.fork?.command === command &&
        view.directory.account == command.account
      val child = delivery.child ?: try {
        command.verify(server.fork(command))
      } catch (e: Exception) {
        if (!owns()) return@launch
        val refused = e is Refused || e is Unauthorized || e is Incompatible
        // Socket RPC wakes command waiters before its event loop observes the disconnect.
        view = view.copy(link = if (e is Disconnected) Link.OFFLINE else view.link,
          fork = delivery.copy(stage = if (refused) ForkStage.REFUSED else ForkStage.UNCERTAIN))
        if (refused) queues.kickAll()
        return@launch
      }
      if (!owns()) return@launch
      val opening = delivery.copy(child = child, stage = ForkStage.OPENING)
      view = view.copy(fork = opening)
      val created = try {
        server.directory(child).takeIf { it.account == command.account }?.chats?.find {
          it.id == child && it.provider == command.source.provider && it.mode == command.source.mode
        }
      } catch (_: Exception) { null }
      if (!owns()) return@launch
      if (created == null) {
        view = view.copy(fork = opening.copy(stage = ForkStage.UNAVAILABLE))
      } else {
        directoryRevision++
        val chats = listOf(created) + view.directory.chats.filterNot { it.id == child }
        val show = openHere && view.selection == owner && !view.locked
        view = view.copy(directory = view.directory.copy(chats = chats),
          fork = if (show) null else opening.copy(stage = ForkStage.CREATED))
        if (show) {
          val source = view.selected
          if (source != null && command.source.sameTarget(source)) {
            val position = view.history.copy(loading = null, failed = null)
            val restorable = position.takeIf { it.request(HistoryDirection.REFRESH, view.match?.hit?.cursor) != null }
            origins.addLast(ForkOrigin(source, view.match, restorable ?: HistoryPosition(following = view.match == null),
              readingAnchor.takeUnless { position.following }))
          } else origins.clear()
          navigate(child, fromFork = true)
        }
        updateList(immediate = true)
      }
      queues.kickAll()
    }
  }

  private var offeredHandoff: Pair<Long, List<Space>>? = null

  private fun handoffReady(source: ChatState): Boolean {
    val chat = view.selected ?: return false
    return source.selection == view.selection && source.directory.account == view.directory.account &&
      chat.sameTarget(source.selected) && source.selected?.mode == chat.mode && source.selected?.project == chat.project &&
      chat.id !in unsettled && chat.id !in changes && view.canChange(chat, ChatAction.HANDOFF)
  }

  suspend fun handoffTargets(source: ChatState): List<Space> {
    offeredHandoff = null
    if (!handoffReady(source)) throw Refused()
    val chat = requireNotNull(source.selected)
    val spaces = readSelected(chat.id) { it.handoffTargets(chat, source.directory) }
    if (!handoffReady(source)) throw Refused()
    return spaces.filter { it in view.directory.spaces && it.provider != chat.provider &&
      it.provider in switchProviders && it.supports(chat.mode) }.distinctBy { it.provider }
      .also { offeredHandoff = source.selection to it }
  }

  fun handoff(source: ChatState, target: Space, consent: Boolean) {
    val (selection, spaces) = offeredHandoff ?: return
    if (selection != source.selection || target !in spaces || !handoffReady(source) || target !in view.directory.spaces) return
    val chat = view.selected ?: return
    if (target.provider == chat.provider || target.provider !in switchProviders || !target.supports(chat.mode)) return
    if (needsConsent(target.provider)) {
      if (!consent) return
      consents.add(target.provider)
    }
    offeredHandoff = null
    chatChanges.apply(ChatChange(view.directory.account, chat, ChatAction.HANDOFF, target = target))
  }

  fun changeChat(source: ChatState, item: Chat, action: ChatAction, title: String = "", collectionId: String? = null) {
    if (action == ChatAction.HANDOFF) return
    val chat = view.directory.chats.find { it.id == item.id } ?: return
    if (source.directory.account != view.directory.account || !item.sameTarget(chat) || item.mode != chat.mode ||
      chat.id in unsettled || chat.id in changes || !view.canChange(chat, action)) return
    if (action == ChatAction.RENAME && (chat.title != item.title || title.trim().length !in 1..MAX_TITLE ||
        title.trim() == chat.title)) return
    if (action == ChatAction.MOVE) {
      if (item.project != chat.project || chat.project == collectionId) return
      if (collectionId != null && (collectionId.isBlank() || view.directory.collections.none { it.id == collectionId })) return
    }
    if (action == ChatAction.DELETE && chat.title != item.title) return
    if (action.retires) {
      queues.pause(chat.id, if (action == ChatAction.DELETE) PauseReason.DELETE else PauseReason.ARCHIVE)
      if (view.selectedId == chat.id) {
        historyJob?.cancel()
        view = view.copy(reading = false, history = view.history.copy(loading = null))
      }
    }
    chatChanges.apply(ChatChange(view.directory.account, chat, action, title, collectionId))
  }

  fun checkChange() {
    if (view.online && !view.locked && view.change?.uncertain == true) chatChanges.check()
  }

  fun dismissChangeError() {
    view = view.copy(changeRefused = false)
  }

  private fun changed(request: ChatChange, replay: Boolean) {
    directoryRevision++
    val id = request.chat.id
    val retire = request.action.retires
    // Read authoritative project membership. Another device may have moved this chat since the receipt.
    val chats = view.directory.chats.mapNotNull { row ->
      when {
        row.id != id -> row
        retire -> null
        replay || request.action == ChatAction.MOVE || request.action == ChatAction.HANDOFF -> row
        request.action == ChatAction.RENAME -> row.copy(title = request.name)
        else -> row.copy(pinned = request.action == ChatAction.PIN)
      }
    }
    view = view.copy(change = null, directory = view.directory.copy(chats = chats))
    if (retire && view.selectedId == id) navigate(null)
    if (request.action == ChatAction.DELETE) {
      queues.retire(id)
      drafts.remove(DraftKey(id))
      fileDrafts.remove(DraftKey(id))
      backups.remove(id)
      earlyStreams.remove(id)
      confirmed.keys.removeAll { it.run == id }
      if (picker?.second?.getOrNull(1) == id) picker = null
    }
    updateSaved(saved.sync(view.directory, view.selectedId), immediate = retire)
    finder.refresh()
    queues.kickAll()
    updateList(immediate = true)
  }

  fun start() {
    if (connection?.isActive == true) return
    connection = scope.launch {
      if (!restored && cache != null && !demo) {
        val stored = runCatching { cache.readChats() }.getOrNull()
        ensureActive()
        if (stored != null) saved = stored
        restored = true
      }
      var retry = 1000L
      while (isActive) {
        var server: Backend? = null
        try {
          server = connect()
          var requested = view.selectedId
          var directory = server.directory(requested)
          ensureActive()
          if (!preferencesLoaded && cache != null) {
            val stored = runCatching { cache.readSettings(directory.account) }.getOrDefault(emptyMap())
            ensureActive()
            preferences.putAll(stored.mapValues { it.value.goalMode(false) })
            preferencesLoaded = true
          }
          // A saved result outside the recent list may have been opened during reconnect.
          while (requested != view.selectedId && view.selectedId != null && directory.chats.none { it.id == view.selectedId }) {
            requested = view.selectedId
            directory = server.directory(requested)
            ensureActive()
          }
          applyDirectory(directory)
          backend = server
          view = view.copy(link = Link.ONLINE, atlasConnection = view.atlasConnection + 1)
          syncGoal()
          finder.refresh()
          syncApprovals()
          loadOptions()
          readComputerQueue()
          loadHistory()
          retry = 1000L
          for (event in server.events) handle(event)
          throw Disconnected()
        } catch (failure: Exception) {
          ensureActive()
          val link = when (failure) {
            is Unauthorized, is Refused -> Link.DENIED
            is Incompatible -> Link.INCOMPATIBLE
            else -> Link.OFFLINE
          }
          if (link == Link.OFFLINE && view.directory.account.isEmpty() && saved.account.isNotEmpty()) {
            val collections = runCatching { withContext(Dispatchers.Default) { atlasCache?.collections(saved.account) } }
              .getOrNull().orEmpty()
            ensureActive()
            view = view.copy(directory = Directory(account = saved.account, chats = saved.chats, collections = collections))
            finder.refresh()
          }
          view = view.copy(link = link)
          if (link != Link.OFFLINE) return@launch
        } finally {
          if (backend === server && server != null) detach()
          server?.close()
        }
        delay(retry)
        retry = (retry * 2).coerceAtMost(15_000)
      }
    }
  }

  private fun detach() {
    resetGoal()
    goalChanges.detach()
    atlasChanges.detach()
    catalogues.clear()
    contextRequest++
    forkJob?.cancel()
    view.fork?.let { delivery ->
      when (delivery.stage) {
        ForkStage.SENDING -> view = view.copy(fork = delivery.copy(stage = ForkStage.UNCERTAIN))
        ForkStage.OPENING -> view = view.copy(fork = delivery.copy(stage = ForkStage.UNAVAILABLE))
        else -> Unit
      }
    }
    decisionJob?.cancel()
    chatChanges.detach()
    workspaceChanges.detach()
    saveJob?.cancel()
    queues.detach()
    computerJob?.cancel()
    projectionExpiry?.cancel()
    view = view.copy(computerQueues = emptyList(), savingSettings = false, unknownSettings = changes.keys.toSet(), policy = null)
    transcript?.retireStreams()
    earlyStreams.clear()
    view = view.copy(historyReady = false, thought = null, stopping = false, selection = view.selection + 1, receipt = unresolved(view.selectedId),
      history = view.history.copy(loading = null),
      messages = transcript?.rows ?: view.messages, agents = transcript?.agents ?: AgentWindow())
    backend = null
    finder.refresh()
    syncApprovals()
    refreshJob?.cancel()
    historyJob?.cancel()
    optionsJob?.cancel()
    view = view.copy(reading = false)
  }

  fun pause() {
    connection?.cancel()
    connection = null
    detach()
    view = view.copy(link = Link.CONNECTING)
  }

  fun dispose() {
    pause()
    clearForks()
    finder.clear()
    chatChanges.detach(clear = true)
    goalChanges.detach(clear = true)
    atlasChanges.detach(clear = true)
    workspaceChanges.detach(clear = true)
    savedJob?.cancel()
    saved = SavedChats()
    queues.clear()
    backups.clear()
    changes.clear()
    preferences.clear()
    cacheJob?.cancel()
    importJob?.cancel()
    picker = null
    drafts.clear()
    fileDrafts.clear()
    unsettled.clear()
    confirmed.clear()
    commandJob?.cancel()
    expiryJob?.cancel()
  }

  fun refresh() {
    if (backend == null) {
      pause()
      start()
    } else {
      updateList(immediate = true)
      finder.refresh()
      syncApprovals(refresh = true)
      refreshGoal()
      loadHistory()
      loadOptions()
      readComputerQueue()
    }
  }

  private fun applyDirectory(snapshot: Directory) {
    if (view.directory.account.isNotEmpty() && snapshot.account != view.directory.account) {
      clearForks()
      finder.clear()
      chatChanges.detach(clear = true)
      resetGoal()
      goalChanges.detach(clear = true)
      atlasChanges.detach(clear = true)
      workspaceChanges.detach(clear = true)
      savedJob?.cancel()
      saved = SavedChats()
      queues.clear()
      backups.clear()
      saveJob?.cancel()
      changes.clear()
      cacheJob?.cancel()
      preferences.clear()
      computerJob?.cancel()
      projectionExpiry?.cancel()
      drafts.clear()
      fileDrafts.clear()
      picker = null
      importJob?.cancel()
      consents.clear()
      catalogues.clear()
      contextRequest++
      decisionJob?.cancel()
      unsettled.clear()
      confirmed.clear()
      pending = null
      commandJob?.cancel()
      expiryJob?.cancel()
      earlyStreams.clear()
      historyJob?.cancel()
      transcript = null
      view = ChatState(link = view.link, selection = view.selection + 1)
    }
    // A deletion push can arrive before the original receipt. Keep its route and draft until checked.
    val pending = view.workspaceChange?.takeIf { it.action.retires }?.workspaceId
    val keep = view.directory.workspace(pending)?.takeIf { snapshot.workspace(pending) == null }
    val data = if (keep != null) snapshot.copy(workspaceList = snapshot.workspaceList + keep) else snapshot
    val first = view.directory.account.isEmpty() || view.directory.spaces.isEmpty() && data.spaces.isNotEmpty()
    val old = view.target
    val mode = if (first && data.spaces.none { it.supports(view.mode) })
      data.spaces.firstOrNull()?.mode ?: data.chats.firstOrNull()?.mode ?: Mode.CHAT else view.mode
    val space = data.spaces.find { it.id == old?.space?.id && it.provider == old.space.provider }
      ?: defaultSpace(data, mode)
    val target = space?.let {
      if (old == null || old.space.id != it.id || old.space.provider != it.provider) Destination(it, mode)
      else old.copy(space = it, project = old.project?.takeIf { id -> data.projects(mode).any { p -> p.id == id } })
    }
    val previous = view
    // A retirement push may precede its acknowledgement, even after the user opens another chat.
    val pendingRun = previous.change?.takeIf { it.action.retires }?.run
    val preserved = previous.directory.chats.find { it.id == pendingRun && data.chats.none { c -> c.id == it.id } }
    val latest = if (preserved != null) data.copy(chats = data.chats + preserved) else data
    updateSaved(saved.sync(latest, view.selectedId))
    val sameSpace = space != null && space.id == old?.space?.id && space.provider == old.space.provider && mode == old.mode
    view = view.copy(directory = latest, mode = mode, target = target,
      homeSettings = previous.homeSettings?.takeIf { sameSpace } ?: space?.let { preferences[it.id to it.provider] })
    rebindDraft()
    val priorChat = previous.selected
    if (priorChat != null && view.selected != null && !priorChat.sameTarget(view.selected)) {
      historyJob?.cancel()
      // Keep the old provider on screen until the server returns the updated turn metadata.
      val rows = view.messages.map { row ->
        val endpoint = row.endpoint
        if (endpoint?.provider != null || endpoint?.prior == true) row
        else row.copy(endpoint = TurnEndpoint(priorChat.provider, endpoint?.model ?: priorChat.model))
      }
      view = view.copy(disclosure = null, replyForks = emptyMap(), messages = rows, historyReady = false,
        history = view.history.copy(loading = null), selection = view.selection + 1)
      loadHistory()
      readComputerQueue(clear = true)
    }
    if (previous.selected?.active == true && view.selected?.active == false) {
      transcript?.let { page ->
        page.finish()
        view = view.copy(thought = null, messages = page.rows, agents = page.agents)
      }
    }
    if (previous.projectHome && (target?.project == null || target.space.id != old?.space?.id)) {
      // Never submit a project draft to a fallback space or to an unscoped conversation.
      navigate(null)
      view = view.copy(notice = Notice.MISSING)
    }
    if (view.selectedId != null && view.selected == null && !view.locked) {
      navigate(null)
      view = view.copy(notice = Notice.MISSING)
    }
    syncApprovals()
    syncGoal()
    if (first || previous.provider != view.provider || previous.root != view.root || previous.composerMode != view.composerMode) {
      if (previous.provider != view.provider) view = view.copy(models = emptyList(), cards = emptyList())
      loadOptions()
    }
  }

  private fun defaultSpace(data: Directory, mode: Mode) =
    data.spaces.find { it.mode == mode && it.supports(mode) } ?: data.spaces.find { it.supports(mode) }

  private fun updateList(immediate: Boolean = false) {
    val server = backend ?: return
    listDirty = true
    if (refreshJob?.isActive == true) return
    refreshJob = scope.launch {
      if (!immediate) delay(230)
      while (listDirty) {
        listDirty = false
        val id = view.selectedId
        try {
          val revision = directoryRevision
          val data = server.directory(id)
          ensureActive()
          if (view.selectedId == id && revision == directoryRevision) applyDirectory(data) else listDirty = true
        } catch (e: CancellationException) {
          throw e
        } catch (_: Exception) {
          server.close()
          return@launch
        }
        if (listDirty) delay(230)
      }
    }
  }

  // Explicit navigation supersedes a background refresh. Pushes during a
  // read coalesce and refresh the committed bounds, never an earlier page.
  private fun loadHistory(defer: Boolean = false, direction: HistoryDirection? = null) {
    val server = backend ?: return
    val page = transcript ?: return
    val run = page.runId
    if (view.retiring(run) || direction == null && (view.match?.saved == true || view.match != null && view.historyReady)) return
    if (direction != null) {
      historyJob?.cancel()
      view = view.copy(history = view.history.follow(false).copy(loading = direction, failed = null))
    } else if (historyJob?.isActive == true) {
      historyDirty = true
      return
    }
    val owner = view.selection
    historyDirty = false
    historyJob = scope.launch {
      if (defer) delay(160)
      var next = direction
      do {
        historyDirty = false
        val position = view.history
        val match = view.match
        val request = position.request(next ?: HistoryDirection.REFRESH, match?.hit?.cursor) ?: break
        val explicit = next != null
        next = null
        view = view.copy(reading = view.messages.isEmpty(), history = position.copy(loading = request.direction))
        fun ownsRead() = isActive && backend === server && page === transcript && view.selection == owner && !view.retiring(run)
        try {
          val window = server.window(run, request)
          ensureActive()
          if (!ownsRead()) return@launch
          if (request.direction == HistoryDirection.LATEST && window.bounds.hasNewer) throw Refused()
          // The reader may have paused or resumed while an automatic request was in flight.
          if (!explicit && view.history.following != position.following) {
            view = view.copy(reading = false, history = view.history.copy(loading = null))
            historyDirty = true
            continue
          }
          val committed = view.history.complete(request, window.bounds)
          val rows = window.messages
          val keepMatch = match?.takeUnless { explicit && request.direction == HistoryDirection.LATEST }
          val historical = keepMatch != null || committed.newer
          val activity = if (historical || view.selected?.active != true) PromptActivity() else window.activity
          page.replace(reconciled(run, rows), window.agents.copy(historical = historical), activity)
          if (keepMatch == null && !committed.newer) {
            updateSaved(saved.remember(run, page.saved))
            val receipt = view.receipt
            if (receipt != null && !view.deciding && rows.any {
                val item = it.proposal
                (item is Plan && receipt.matches(item) && item.status != PlanStatus.PENDING) ||
                  (!receipt.plan && it.id == "artifact:" + receipt.id && item == null)
              }) {
              unsettled.remove(run)
              view = view.copy(receipt = null)
            }
          } else if (keepMatch != null && page.saved.any(keepMatch::matches)) {
            updateSaved(saved.remember(run, page.saved))
          }
          view = view.copy(agents = page.agents, messages = page.rows, thought = page.thought, match = keepMatch, reading = false,
            historyReady = true, history = committed, replyForks = window.forks, outputIds = window.outputIds,
            notice = view.notice?.takeUnless { it == Notice.HISTORY && committed.failed == null })
          if (keepMatch != null) break
        } catch (e: CancellationException) {
          throw e
        } catch (_: Exception) {
          if (!ownsRead()) return@launch
          val retry = when {
            !explicit && position.failed != null -> position.failed
            request.search && position.bounds == null -> HistoryDirection.REFRESH
            else -> request.direction
          }
          view = view.copy(reading = false, historyReady = false, notice = view.notice ?: Notice.HISTORY,
            history = view.history.copy(loading = null, failed = retry))
          break
        }
        if (historyDirty) delay(160)
      } while (historyDirty)
    }
  }

  private fun loadOptions() {
    optionsJob?.cancel()
    val server = backend ?: return
    val provider = view.provider ?: return
    val root = view.root
    val code = view.composerMode == Mode.CODE
    view = view.copy(policy = null, loadingOptions = true)
    optionsJob = scope.launch {
      coroutineScope {
        launch {
          val options = runCatching { server.models(provider) }.getOrDefault(emptyList())
          ensureActive()
          view = view.copy(models = options)
        }
        if (code && provider in setOf("codex", "antigravity")) launch {
          val policy = runCatching {
            if (provider == "codex") server.codexPermissions(root) else server.antigravityModes()
          }.getOrNull()
          ensureActive()
          view = view.copy(policy = policy)
        }
        if (view.selectedId == null) launch {
          val cards = runCatching { server.cards(provider) }.getOrDefault(emptyList())
          ensureActive()
          view = view.copy(cards = cards)
        }
      }
      view = view.copy(loadingOptions = false)
    }
  }

  private fun readComputerQueue(clear: Boolean = false) {
    computerJob?.cancel()
    if (clear) {
      projectionExpiry?.cancel()
      view = view.copy(computerQueues = emptyList())
    }
    val server = backend ?: return
    val id = view.selectedId ?: return
    computerJob = scope.launch {
      while (isActive) {
        val result = try { server.computerQueue(id) } catch (_: Refused) { return@launch }
          catch (_: Exception) { null }
        ensureActive()
        if (result != null) {
          projectionExpiry?.cancel()
          view = view.copy(computerQueues = result)
          if (result.isNotEmpty()) projectionExpiry = scope.launch {
            for (expires in result.map { it.expires }.distinct().sorted()) {
              delay((expires - System.currentTimeMillis()).coerceAtLeast(0))
              view = view.copy(computerQueues = view.computerQueues.filter { it.expires > expires })
            }
          }
        }
        delay(15_000)
      }
    }
  }

  private fun handle(push: Push) {
    val payload = push.payload
    val id = payload.string("runId")
    val page = transcript?.takeIf { it.runId == id && view.match == null }
    when (push.channel) {
      "atlas:changed" -> view = view.copy(atlasRevision = view.atlasRevision + 1)
      "providers:mobileGoalChanged" -> if (id != null && id == view.selectedId) refreshGoal()
      "providers:skillsUpdated" -> if (payload.string("providerId") == view.provider) {
        view = view.copy(contextRevision = view.contextRevision + 1)
      }
      "runs:diffUpdated" -> if (page != null) loadHistory(defer = true)
      "runs:queueChanged" -> if (page != null) readComputerQueue()
      "runs:toolApprovalRequest", "runs:toolApprovalResolved" -> {
        approvals.event(push)
        if (page != null && push.channel == "runs:toolApprovalRequest") loadHistory(defer = true)
        updateList()
      }
      "runs:ephemeralEvent" -> {
        if (page != null) {
          if (page.accept(payload, allowThoughts = view.selected?.active == true || view.sending)) {
            view = view.copy(agents = page.agents, messages = page.rows, thought = page.thought)
          }
        } else if (id != null && view.sending && pending?.destination != null) {
          if (id !in earlyStreams && earlyStreams.size == 3) earlyStreams.remove(earlyStreams.keys.first())
          earlyStreams.getOrPut(id) { Transcript(id) }.accept(payload)
        }
      }
      "runs:statusChanged", "runs:updated", "runs:eventPersisted" -> {
        val status = payload.string("status")
        if (push.channel == "runs:statusChanged" && status != null) {
          if (id != null) queues.observe(id, status)
          val chats = view.directory.chats.map { if (it.id == id) it.copy(status = status) else it }
          if (status != "running" && status != "queued") {
            page?.finish()
            earlyStreams[id]?.finish()
          }
          view = view.copy(directory = view.directory.copy(chats = chats), messages = page?.rows ?: view.messages,
            agents = page?.agents ?: view.agents, thought = if (page == null) view.thought else page.thought)
        }
        if (id == view.selectedId && push.channel == "runs:statusChanged") syncGoal()
        if (page != null) loadHistory(defer = true)
        if (push.channel != "runs:eventPersisted") updateList()
      }
      "backend:homeCardsChanged", "backend:claudeHomeCardsChanged" -> loadOptions()
      in directoryChanges -> {
        updateList()
        if (push.channel.startsWith("providers:")) loadOptions()
      }
    }
  }

  private fun navigate(
    id: String?, accepted: Command? = null, match: SearchMatch? = null,
    fromFork: Boolean = false, restore: ForkOrigin? = null,
  ) {
    if (!fromFork) origins.clear()
    readingAnchor = null
    finder.clear()
    historyJob?.cancel()
    historyDirty = false
    transcript = id?.let { earlyStreams.remove(it) ?: Transcript(it) }
    if (id != null && (!view.online || view.retiring(id) || match?.saved == true)) {
      transcript?.replace(saved.windows[id].orEmpty())
    }
    if (accepted != null) transcript?.acknowledgeStart(accepted)
    val previous = view.provider
    val target = if (view.projectHome) view.target?.copy(project = null) else view.target
    view = view.copy(selectedId = id, match = match, projectHome = false, target = target, goal = null,
      historyReady = match?.saved == true, history = restore?.position ?: HistoryPosition(following = match == null),
      replyForks = emptyMap(), outputIds = emptyList(), restoreAnchor = restore?.anchor,
      selection = view.selection + 1, receipt = unresolved(id),
      messages = transcript?.rows.orEmpty(), thought = transcript?.thought, agents = transcript?.agents ?: AgentWindow(), reading = false, input = drafts[DraftKey(id)] ?: DraftText(),
      files = fileDrafts[DraftKey(id)].orEmpty(), notice = null, disclosure = null)
    rebindDraft()
    if (view.provider != previous) view = view.copy(models = emptyList(), cards = emptyList())
    loadOptions()
    readComputerQueue(clear = true)
    syncGoal()
    syncApprovals()
    loadHistory()
  }

  fun select(chat: Chat) {
    if (view.locked || chat !in view.directory.chats || chat.id == view.selectedId && view.match == null) return
    navigate(chat.id)
  }

  fun home(mode: Mode = view.selected?.mode ?: view.mode) {
    if (view.locked) return
    navigate(null)
    if (mode != view.mode) {
      val space = defaultSpace(view.directory, mode)
      choose(space?.let { Destination(it, mode) }, mode)
    }
  }

  fun composeInWorkspace(id: String) {
    if (view.directory.workspace(id)?.usable != true) return
    composeAt(Mode.CODE, id)
  }

  fun composeInProject(mode: Mode, id: String) {
    if (mode == Mode.CODE || view.directory.collections.none { it.id == id }) return
    composeAt(mode, id)
  }

  private fun composeAt(mode: Mode, id: String) {
    if (view.locked || !view.online) return
    val space = view.target?.space?.takeIf { it.supports(mode) && view.mode == mode }
      ?: defaultSpace(view.directory, mode) ?: return
    navigate(null)
    if (mode == Mode.CODE && view.worktreeCreated) dismissWorkspaceNotice()
    choose(Destination(space, mode, id), mode, projectHome = true)
  }

  private fun choose(target: Destination?, mode: Mode, projectHome: Boolean = false) {
    val previous = view
    val sameDraft = target?.space == previous.target?.space && mode == previous.mode && projectHome == previous.projectHome &&
      (!projectHome || target?.project == previous.target?.project)
    view = view.copy(target = target, mode = mode, disclosure = null, projectHome = projectHome,
      homeSettings = previous.homeSettings?.takeIf { sameDraft } ?: target?.space?.let { preferences[it.id to it.provider] })
    if (previous.draftKey != view.draftKey) {
      view = view.copy(input = drafts[view.draftKey] ?: DraftText(), files = fileDrafts[view.draftKey].orEmpty())
    }
    rebindDraft()
    if (previous.provider != view.provider || previous.root != view.root || previous.composerMode != view.composerMode) {
      if (previous.provider != view.provider) view = view.copy(models = emptyList(), cards = emptyList())
      loadOptions()
    }
  }

  fun target(value: Destination) {
    if (view.locked || view.selectedId != null || value.space !in view.directory.spaces || !value.space.supports(value.mode)) return
    if (value.project != null && view.directory.projects(value.mode).none { it.id == value.project }) return
    if (view.projectHome && (value.project != view.target?.project || value.mode != view.mode)) return
    choose(value, value.mode, view.projectHome)
  }

  private fun owner(): List<String?> {
    val chat = view.selected
    return listOf(view.directory.account, view.selectedId, chat?.provider ?: view.target?.space?.provider,
      chat?.spaceId ?: view.target?.space?.id, chat?.mode?.wire ?: view.mode.wire,
      if (chat == null) view.target?.project else chat.project, view.queue?.edit?.id)
  }

  fun beginPicker(): String {
    val key = java.util.UUID.randomUUID().toString()
    picker = key to owner()
    return key
  }

  private fun consumePicker(key: String): List<String?>? {
    val ticket = picker ?: return null
    if (ticket.first != key || view.locked || view.deleting || ticket.second != owner()) return null
    picker = null
    return ticket.second
  }

  fun finishDictation(key: String, text: String?) {
    if (consumePicker(key) != null && view.draft.isEmpty() && !text.isNullOrBlank()) edit(text)
  }

  fun importFiles(key: String, read: suspend (List<Attachment>) -> List<Attachment>) {
    val destination = consumePicker(key) ?: return
    val before = view.files
    view = view.copy(importing = true, notice = null, disclosure = null)
    importJob = scope.launch {
      try {
        val files = (before + read(before)).checked()
        ensureActive()
        if (destination == owner()) setFiles(files)
      } catch (error: Exception) {
        ensureActive()
        view = view.copy(notice = if (error is FileLimit) Notice.FILE_LIMIT else Notice.FILE_ERROR)
      } finally {
        if (isActive) view = view.copy(importing = false)
      }
    }
  }

  fun removeFile(id: String) {
    if (!view.locked && !view.deleting) setFiles(view.files.filterNot { it.id == id })
  }

  private fun setFiles(files: List<Attachment>) {
    if (files.isEmpty()) fileDrafts.remove(view.draftKey) else fileDrafts[view.draftKey] = files
    view = view.copy(files = files, notice = null, disclosure = null)
  }

  // A result must still belong to the exact connection and selected transcript.
  private suspend fun <T> readSelected(runId: String, block: suspend (Backend) -> T): T {
    val server = backend ?: throw Disconnected()
    val page = transcript?.takeIf { it.runId == runId } ?: throw Disconnected()
    val result = block(server)
    if (backend !== server || transcript !== page) throw Disconnected()
    return result
  }

  suspend fun content(runId: String, reference: Reference, offset: Int) =
    readSelected(runId) { it.content(runId, reference, offset) }

  suspend fun activityPage(
    run: String, selection: Long, range: ActivityRange, direction: HistoryDirection, cursor: MessageCursor?,
  ): HistoryWindow = readSelected(run) { server ->
    fun checkOwner() {
      val current = state.value
      if (!current.online || selection != current.selection || current.selectedId != run) throw Disconnected()
    }
    checkOwner()
    require(direction != HistoryDirection.LATEST)
    require(if (direction == HistoryDirection.REFRESH) cursor == null else
      cursor != null && cursor > range.start && cursor < range.end)
    server.window(run, HistoryRequest(direction, cursor ?: range.start,
      end = range.end.takeUnless { direction == HistoryDirection.OLDER }, range = range)).also { checkOwner() }
  }

  suspend fun copyReply(run: String, selection: Long, row: Message): String {
    require(row.reply)
    fun checkOwner() {
      val now = state.value
      if (now.selection != selection || now.selectedId != run || now.messages.none { it.id == row.id && it.deferred == row.deferred })
        throw Disconnected()
    }
    checkOwner()
    val reference = row.deferred
    if (reference == null) return row.text.also { if (it.length > CLIP_LIMIT) throw FileLimit() }
    return readSelected(run) { server -> readMessage(server, run, reference, CLIP_LIMIT, ::checkOwner) }
  }

  suspend fun agentMessage(runId: String, selection: Long, agentId: Long, ref: Reference): String =
    readSelected(runId) { server ->
      fun checkOwner() {
        val snapshot = state.value
        if (!snapshot.online || snapshot.selection != selection || snapshot.selectedId != runId ||
          snapshot.agents.items.none { it.id == agentId && it.rows.any { row -> row.deferred == ref } }) throw Disconnected()
      }
      readMessage(server, runId, ref, Int.MAX_VALUE, ::checkOwner)
    }

  private suspend fun readMessage(server: Backend, runId: String, ref: Reference, limit: Int, checkOwner: () -> Unit): String {
    require(ref.source == Source.MESSAGE)
    return withContext(Dispatchers.Default) {
      val body = StringBuilder()
      var total: Int? = null
      var offset = 0
      while (true) {
        ensureActive()
        checkOwner()
        val page = server.content(runId, ref, offset)
        checkOwner()
        page.validate(offset)
        if (total != null && total != page.total) throw Refused()
        if (page.total > limit || page.text.length > limit - body.length) throw FileLimit()
        total = page.total
        body.append(page.text)
        offset = page.next ?: break
      }
      body.toString()
    }.also { checkOwner() }
  }

  suspend fun fileDiff(
    runId: String, selection: Long, changes: TurnChanges, file: ChangedFile, cursor: DiffCursor?,
  ): DiffPage = readSelected(runId) { server ->
    fun checkOwner() {
      val snapshot = state.value
      if (!snapshot.online || snapshot.selection != selection || snapshot.selectedId != runId ||
        snapshot.messages.none { it.changes == changes }) throw Disconnected()
    }
    require(changes.turnId > 0 && file in changes.files)
    checkOwner()
    val ref = Reference(Source.DIFF, changes.turnId)
    withContext(Dispatchers.Default) {
      readDiff(file, cursor) { offset ->
        checkOwner()
        server.content(runId, ref, offset).also { checkOwner() }
      }
    }.also { checkOwner() }
  }

  fun outputReader(runId: String, selection: Long): OutputReader {
    val server = backend ?: throw Disconnected()
    val chat = view.selected?.takeIf { it.id == runId } ?: throw Disconnected()
    val account = view.directory.account
    return OutputReader(server, chat) {
      val now = state.value
      if (!now.online || now.selection != selection || now.selectedId != runId || now.retiring(runId) ||
        now.directory.account != account) throw Disconnected()
    }
  }

  suspend fun describeAttachment(runId: String, file: FileInfo) =
    readSelected(runId) { it.describeAttachment(runId, file) }

  suspend fun document(runId: String, file: FileInfo) =
    readSelected(runId) { it.document(runId, file) }

  suspend fun image(runId: String, id: String, side: Int) =
    readSelected(runId) { it.image(runId, id, side) }

  suspend fun loadContext(source: ChatState): ContextCatalogue = coroutineScope {
    val server = backend ?: throw Disconnected()
    val target = source.contextScope ?: throw Refused()
    fun current() = server === backend && view.online && view.contextScope == target &&
      view.selection == source.selection && view.directory.account == source.directory.account &&
      view.contextRevision == source.contextRevision
    if (!current()) throw Disconnected()
    val request = ++contextRequest
    suspend fun read(commands: Boolean) = try {
      server.contexts(target, commands)
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      null
    }
    val skills = async { read(false) }
    val commands = async { read(true) }
    val items = skills.await()
    val actions = commands.await()
    ensureActive()
    if (!current() || request != contextRequest) throw Disconnected()
    val old = catalogues.remove(target)
    val result = ContextCatalogue(items ?: old?.skills.orEmpty(), actions ?: old?.commands.orEmpty(),
      failed = items == null || actions == null)
    catalogues[target] = result
    if (catalogues.size > 8) catalogues.remove(catalogues.keys.first())
    result
  }

  private fun rebindDraft() {
    val safe = view.input.forScope(view.contextScope)
    if (safe !== view.input) setDraft(safe)
  }

  private fun setDraft(input: DraftText) {
    if (input.text.isEmpty()) drafts.remove(view.draftKey) else drafts[view.draftKey] = input
    view = view.copy(input = input, disclosure = null, notice = view.notice?.takeUnless { it == Notice.REFUSED })
  }

  fun edit(text: String) = edit(view.input.edit(text).input)

  fun edit(input: DraftText) {
    if (view.locked || view.deleting || input.scope?.let { it != view.contextScope } == true) return
    setDraft(input)
  }

  fun saveSettings(source: ChatState, value: ComposerSettings) {
    val provider = view.provider ?: return
    if (!view.canConfigure || source.selection != view.selection || source.selectedId != view.selectedId ||
      source.directory.account != view.directory.account || source.provider != provider || source.root != view.root || source.composerMode != view.composerMode ||
      source.target?.space?.id != view.target?.space?.id || source.selected?.spaceId != view.selected?.spaceId ||
      source.queue?.edit?.id != view.queue?.edit?.id || source.settings != view.settings) {
      if (!view.locked) view = view.copy(notice = Notice.SETTINGS_CHANGED)
      return
    }
    val current = requireNotNull(view.settings)
    if (value == current) return
    if (value != value.forMode(provider, view.composerMode)) return
    val permission = value.permission(provider)
    if (current.permission(provider) != permission && (view.composerMode != Mode.CODE ||
        permissions(provider, current.permission(provider), view.policy).none { it.id == permission && it.enabled }) ||
      value.model != current.model && value.model.isNotEmpty() && view.models.none { it.id == value.model }) {
      view = view.copy(notice = Notice.SETTINGS_CHANGED)
      return
    }
    val chat = view.selected
    val editing = view.queue?.edit
    when {
      chat == null -> {
        val space = view.target?.space ?: return
        // Starting a goal or plan is an opt-in for the draft, never a saved provider default.
        preferences[space.id to provider] = value.goalMode(false)
        view = view.copy(homeSettings = value)
        if (cache != null) {
          val account = view.directory.account
          val snapshot = preferences.toMap()
          cacheJob?.cancel()
          cacheJob = scope.launch { runCatching { cache.writeSettings(account, snapshot) } }
        }
      }
      editing != null -> queues.edit(chat.id, editing.copy(settings = value))
      else -> save(SettingsChange(chat, value, view.directory.targetGuard))
    }
  }

  fun checkSettings() {
    val change = changes[view.selectedId] ?: return
    if (view.online && !view.locked && view.change == null && change.chat.sameTarget(view.selected) && view.selected?.readOnly == false) save(change)
  }

  private fun save(change: SettingsChange) {
    val server = backend ?: return
    val id = change.chat.id
    changes[id] = change
    view = view.copy(savingSettings = true, notice = null)
    saveJob = scope.launch {
      try {
        val saved = server.save(change)
        ensureActive()
        changes.remove(id)
        directoryRevision++
        val chats = view.directory.chats.map {
          if (change.chat.sameTarget(it)) it.copy(model = saved.model.ifEmpty { null }, settings = saved) else it
        }
        view = view.copy(directory = view.directory.copy(chats = chats))
      } catch (e: Exception) {
        ensureActive()
        if (e is Refused) {
          changes.remove(id)
          view = view.copy(notice = Notice.SAVE_REFUSED)
        }
      } finally {
        if (isActive) {
          view = view.copy(savingSettings = false, unknownSettings = changes.keys.toSet())
          queues.kick(id)
        }
      }
    }
  }

  // Queue edits can outlive the selected screen. Keep the normal draft for each run separately.
  private val backups = mutableMapOf<String, Pair<DraftText, List<Attachment>>>()

  fun editQueued(row: String) {
    val chat = view.selected ?: return
    val q = view.queue ?: return
    val item = q.rows.find { it.id == row } ?: return
    if (!q.mutable || !view.canConfigure || !chat.supportsQueue) return
    val same = item.chat.sameTarget(chat)
    if (!same) queues.pause(chat.id, PauseReason.TARGET)
    backups[chat.id] = view.input to view.files
    queues.edit(chat.id, QueueEdit(row, chat, if (same) item.settings else view.directory.settings(chat)))
    edit(item.input.forScope(view.contextScope))
    setFiles(item.files)
  }

  private fun restoreDraft() {
    val (text, files) = backups.remove(view.selectedId) ?: return
    edit(text.forScope(view.contextScope))
    setFiles(files)
  }

  fun cancelQueuedEdit() {
    val id = view.selectedId ?: return
    if (view.queue?.edit == null || view.locked) return
    queues.edit(id, null)
    restoreDraft()
  }

  fun changeQueued(row: String, destination: Int?) {
    if (!view.locked && view.change == null) view.selectedId?.let { queues.change(it, row, destination) }
  }

  fun resumeQueue() {
    if (view.online && !view.locked && !view.unavailableWorkspace) view.selectedId?.let { queues.resume(it) }
  }

  fun steer(row: String) {
    val chat = view.selected ?: return
    if (view.canConfigure && chat.canSteer && view.queue?.mutable == true) queues.kick(chat.id, steer = row)
  }

  fun send(approved: String? = null) {
    if (!view.canSend) return
    val input = view.input
    if (input.scope != null && input.scope != view.contextScope) return
    val text = input.canonical()
    val provider = view.provider ?: return
    if (needsConsent(provider)) {
      if (approved != provider || view.disclosure != approved) {
        view = view.copy(disclosure = provider)
        return
      }
      consents.add(approved)
    }
    val settings = view.settings ?: return
    val chat = view.selected
    if (chat != null && view.willQueue) {
      val editing = view.queue?.edit != null
      if (!queues.enqueue(chat, input.text.trim(), view.files, settings, input)) {
        view = view.copy(notice = Notice.QUEUE_LIMIT, disclosure = null)
        return
      }
      if (editing) restoreDraft() else {
        edit("")
        setFiles(emptyList())
      }
      return
    }
    submit(if (chat == null) Command.start(view.directory, requireNotNull(view.target), text, view.files, settings, input.skills)
      else Command.reply(view.directory, chat, text, view.files, settings, skills = input.skills))
  }

  fun stop() {
    val chat = view.selected ?: return
    if (!view.online || view.locked || view.waiting || !chat.active || chat.readOnly) return
    queues.pause(chat.id, PauseReason.STOPPED)
    submit(Command.abort(view.directory, chat))
  }

  fun dismiss() {
    if (view.sending) return
    pending = null
    expiryJob?.cancel()
    view = view.copy(notice = null, disclosure = null)
  }

  fun retry() {
    val command = pending ?: return
    if (view.notice == Notice.RETRY && view.online && !view.sending && command.account == view.directory.account)
      submit(command)
  }

  private fun submit(command: Command) {
    val server = backend ?: return
    if (command !== pending) {
      expiryJob?.cancel()
      pending = command
      expiryJob = scope.launch {
        delay(60_000)
        if (pending === command && view.notice == Notice.RETRY) view = view.copy(notice = Notice.UNKNOWN)
      }
    }
    val sentDraft = view.draftKey
    view = view.copy(sending = true, stopping = command.stop, notice = null, disclosure = null)
    commandJob = scope.launch {
      try {
        val id = server.perform(command)
        ensureActive()
        pending = null
        expiryJob?.cancel()
        view = view.copy(sending = false, stopping = false)
        if (!command.stop) {
          drafts.remove(sentDraft)
          fileDrafts.remove(sentDraft)
          if (command.destination != null) view = view.copy(homeSettings = view.homeSettings?.goalMode(false))
          val chat = command.acceptedChat(id)
          val chats = listOf(chat) + view.directory.chats.filterNot { it.id == id }
          view = view.copy(directory = view.directory.copy(chats = chats), input = DraftText(), files = emptyList())
          if (view.selectedId != id) navigate(id, command)
          else if (!view.history.following) loadHistory(direction = HistoryDirection.LATEST)
          else loadHistory()
        } else loadHistory()
        syncGoal()
        updateList(immediate = true)
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        val notice = when {
          e is Refused -> Notice.REFUSED
          e is Disconnected && expiryJob?.isActive == true -> Notice.RETRY
          else -> Notice.UNKNOWN
        }
        if (notice != Notice.RETRY) {
          pending = null
          expiryJob?.cancel()
        }
        // Pending RPCs can fail before the event collector observes socket closure.
        // Never expose Retry against that same disconnected transport.
        val disconnected = e is Disconnected && backend === server
        view = view.copy(sending = false, stopping = false, notice = notice, link = if (disconnected) Link.OFFLINE else view.link)
        if (disconnected) server.close() else {
          updateList()
          loadHistory()
        }
      } finally {
        earlyStreams.clear()
        if (isActive) queues.kickAll()
      }
    }
  }
}
