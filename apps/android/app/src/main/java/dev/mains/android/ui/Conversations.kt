package dev.mains.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.mains.android.R
import dev.mains.android.core.*
import kotlinx.coroutines.launch

internal val Mode.label get() = when (this) {
  Mode.CHAT -> R.string.mode_chat
  Mode.WORK -> R.string.mode_work
  Mode.CODE -> R.string.mode_code
}
internal val Mode.icon get() = when (this) {
  Mode.CHAT -> R.drawable.ic_chat
  Mode.WORK -> R.drawable.ic_bag
  Mode.CODE -> R.drawable.ic_code
}
internal val Link.label get() = when (this) {
  Link.ONLINE -> R.string.connected
  Link.CONNECTING -> R.string.connecting
  Link.OFFLINE -> R.string.offline
  Link.DENIED -> R.string.access_refused
  Link.INCOMPATIBLE -> R.string.incompatible
}

@Composable
internal fun Glyph(icon: Int, description: Int? = null, size: Int = 22, color: Color = LocalContentColor.current) {
  Icon(painterResource(icon), description?.let { stringResource(it) }, Modifier.size(size.dp), tint = color)
}

@Composable
internal fun ProviderMark(id: String, size: Int = 20) {
  when (id) {
    "claude_code" -> Glyph(R.drawable.ic_claude, size = size, color = providerAccent(id))
    "codex" -> Glyph(R.drawable.ic_codex, size = size, color = providerAccent(id))
    else -> Glyph(R.drawable.ic_mains, size = size)
  }
}

@Composable
internal fun Conversations(session: ChatSession, forget: () -> Unit, error: Int?) {
  val state by session.state.collectAsStateWithLifecycle()
  LifecycleStartEffect(session) {
    session.start()
    onStopOrDispose { session.pause() }
  }
  val drawer = rememberDrawerState(DrawerValue.Closed)
  val scope = rememberCoroutineScope()
  val focus = LocalFocusManager.current
  var atlas by remember(session, state.directory.account) { mutableStateOf(false) }
  if (atlas) AtlasScreen(state, session) { atlas = false }
  var showComputer by remember { mutableStateOf(false) }
  var forgetting by remember { mutableStateOf(false) }
  var options by remember(state.selectedId, state.directory.account) { mutableStateOf<Chat?>(null) }
  var picker by remember { mutableStateOf<Picker?>(null) }
  val closeDrawer = { scope.launch { drawer.close() }; Unit }
  val back: () -> Unit = {
    when {
      drawer.isOpen -> closeDrawer()
      state.match != null && state.online -> session.latest()
      state.queue?.edit != null -> session.cancelQueuedEdit()
      state.selectedId != null || state.projectHome -> session.backFromChat()
      else -> forget()
    }
  }
  BackHandler(drawer.isOpen || state.selectedId != null || state.projectHome || session.demo, onBack = back)
  var settings by remember(state.selection) { mutableStateOf(false) }
  if (settings) SettingsSheet(state, session) { settings = false }
  LaunchedEffect(drawer.targetValue, state.selectedId, state.sending) { focus.clearFocus() }

  ModalNavigationDrawer(
    drawerState = drawer,
    gesturesEnabled = !state.locked || drawer.isOpen,
    drawerContent = {
      Surface(Modifier.widthIn(max = 540.dp).fillMaxSize()) {
        Sidebar(state, session, drawer.isOpen || drawer.targetValue == DrawerValue.Open, closeDrawer,
          { closeDrawer(); atlas = true }, { showComputer = true })
      }
    },
  ) {
    Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
      val chat = state.selected
      val outputs = remember(chat?.id, session, state.directory.account) { Outputs() }
      Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        if (chat != null || state.projectHome) {
          RoundAction(R.drawable.ic_chevron_back, R.string.nav_back, back, enabled = !state.locked)
        } else {
          RoundAction(R.drawable.ic_menu_lines, R.string.open_menu, { scope.launch { drawer.open() } })
        }
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
          if (chat != null) {
            Text(chat.title.ifBlank { stringResource(R.string.untitled) },
              Modifier.clickable(enabled = !state.locked, onClickLabel = stringResource(R.string.chat_options)) {
                options = chat
              }.padding(vertical = 10.dp), style = wideTitle(18), maxLines = 1, overflow = TextOverflow.Ellipsis)
          } else if (state.projectHome && state.mode == Mode.CODE) {
            Text(stringResource(R.string.ws_title), style = wideTitle(18))
          }
        }
        if (chat != null) {
          key(chat.id, outputs) { OutputButton(chat, state, session, outputs) }
          RoundAction(R.drawable.ic_more, R.string.chat_options, { options = chat }, enabled = !state.locked)
        } else {
          Box {
            var menu by remember { mutableStateOf(false) }
            RoundAction(R.drawable.ic_tune, R.string.settings_title, { menu = true }, enabled = !state.locked)
            MainsMenu(expanded = menu, onDismissRequest = { menu = false }) {
              DropdownMenuItem(text = { Text(stringResource(state.mode.label)) },
                leadingIcon = { Glyph(state.mode.icon) }, onClick = { menu = false; picker = Picker.MODE })
              state.target?.let { target ->
                DropdownMenuItem(text = { Text(providerNames[target.space.provider] ?: target.space.name) },
                  leadingIcon = { ProviderMark(target.space.provider) },
                  onClick = { menu = false; picker = Picker.PROVIDER })
              }
              DropdownMenuItem(text = { Text(stringResource(R.string.settings_title)) }, enabled = state.canConfigure,
                leadingIcon = { Glyph(R.drawable.ic_settings) }, onClick = { menu = false; settings = true })
            }
          }
        }
      }
      if (!drawer.isOpen) {
        WorkspaceNotice(state, session)
        ChangeBar(state, session)
        GoalNotice(state, session)
        if (!atlas && !outputs.open && state.atlasChange?.uncertain == true) AtlasStatus(state, session)
        ForkNotice(state, session)
      }
      if (!state.online || state.notice != null || error != null) {
        StatusBar(state, session, error)
      }
      Box(Modifier.weight(1f).widthIn(max = 780.dp).fillMaxWidth()) {
        val project = if (state.projectHome) state.directory.projects(state.mode).find { it.id == state.target?.project } else null
        when {
          chat != null -> key(chat.id, state.match) {
            CompositionLocalProvider(LocalOutputLink provides if (state.online) outputs::link else null) {
              Conversation(chat, state, session)
            }
          }
          project != null -> key(project.id) { ProjectHome(project, state, session) }
          else -> Home(state, session)
        }
      }
      if (state.match != null) MatchBar(state, session) else {
        DecisionBar(state, session)
        GoalBar(state, session)
        Composer(state, session, session.demo) { picker = it }
      }
    }
  }
  options?.let {
    ChatOptions(it, state, session, openMenu = { scope.launch { drawer.open() } }) { options = null }
  }
  picker?.let { ChoiceDialog(it, state, session) { picker = null } }
  if (showComputer) AlertDialog(
    onDismissRequest = { showComputer = false },
    icon = { Glyph(R.drawable.ic_device, R.string.computer, 29) },
    title = { Text(session.name) },
    text = { Text(stringResource(if (session.demo) R.string.local_demo else state.link.label)) },
    confirmButton = { TextButton(onClick = { showComputer = false; session.refresh() }, enabled = !state.sending) {
      Text(stringResource(R.string.refresh))
    } },
    dismissButton = { TextButton(onClick = {
      showComputer = false
      if (session.demo) forget() else forgetting = true
    }, enabled = !state.sending) {
      Text(stringResource(if (session.demo) R.string.exit_demo else R.string.forget))
    } },
  )
  if (forgetting) AlertDialog(
    onDismissRequest = { forgetting = false },
    title = { Text(stringResource(R.string.forget_title)) },
    text = { Text(stringResource(R.string.forget_info)) },
    confirmButton = { TextButton(onClick = { forgetting = false; forget() }) { Text(stringResource(R.string.forget)) } },
    dismissButton = { TextButton(onClick = { forgetting = false }) { Text(stringResource(R.string.cancel)) } },
  )
  state.disclosure?.let { id ->
    val provider = providerNames[id] ?: id
    AlertDialog(
      onDismissRequest = session::dismiss,
      title = { Text(stringResource(R.string.consent_title, provider)) },
      text = { Text(stringResource(R.string.consent_body, provider)) },
      confirmButton = { TextButton(onClick = { session.send(id) }, enabled = state.canSend) {
        Text(stringResource(R.string.allow_send))
      } },
      dismissButton = { TextButton(onClick = session::dismiss) { Text(stringResource(R.string.cancel)) } },
    )
  }
}

@Composable
private fun StatusBar(state: ChatState, session: ChatSession, error: Int?) {
  val key = error ?: if (!state.online) state.link.label else when (state.notice) {
    Notice.QUEUE_LIMIT -> R.string.queue_limit
    Notice.SAVE_REFUSED -> R.string.settings_refused
    Notice.SETTINGS_CHANGED -> R.string.settings_changed
    Notice.FILE_LIMIT -> R.string.file_limit
    Notice.FILE_ERROR -> R.string.file_error
    Notice.MISSING -> R.string.run_missing
    Notice.HISTORY -> R.string.history_error
    Notice.UNKNOWN, Notice.RETRY -> R.string.unknown
    Notice.REFUSED -> R.string.refused
    else -> return
  }
  Surface(color = MaterialTheme.colorScheme.surfaceContainer, shape = RoundedCornerShape(16.dp),
    modifier = Modifier.padding(horizontal = 14.dp)) {
    Row(Modifier.fillMaxWidth().padding(start = 14.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
      Text(stringResource(key), Modifier.weight(1f).padding(vertical = 10.dp), style = MaterialTheme.typography.bodySmall)
      if (state.online && state.notice == Notice.RETRY) {
        TextButton(onClick = session::retry, modifier = Modifier.widthIn(max = 144.dp)) { Text(stringResource(R.string.check_delivery)) }
      }
      if (!state.online || state.notice == Notice.HISTORY) {
        if (state.link != Link.CONNECTING) IconButton(onClick = {
          if (state.online && state.notice == Notice.HISTORY) session.retryHistory() else session.refresh()
        }) {
          Glyph(R.drawable.ic_refresh, R.string.refresh, 19)
        }
      } else IconButton(onClick = session::dismiss) { Glyph(R.drawable.ic_close, R.string.dismiss, 18) }
    }
  }
}

@Composable
private fun Conversation(chat: Chat, state: ChatState, session: ChatSession) {
  val messages = state.messages
  var agentsOpen by remember(state.selection) { mutableStateOf(false) }
  val showAgents = state.agents.items.isNotEmpty()
  var diff by remember(chat.id, state.directory.account) { mutableStateOf<DiffSelection?>(null) }
  diff?.let { selected ->
    if (messages.any { it.changes == selected.changes }) {
      FileDiffView(chat.id, selected, state, session) { diff = null }
    } else LaunchedEffect(selected) { diff = null }
  }
  val match = state.match
  val status = match == null && !state.history.newer &&
    (chat.active && state.approvals.reviews.isEmpty() && messages.none { it.proposal?.let(state::offers) == true } ||
      chat.status in setOf("canceled", "failed"))
  if (messages.isEmpty() && !status && !state.history.older && !state.history.newer && state.history.bounds?.activity == null) {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
      if (state.reading) CircularProgressIndicator()
      else Text(stringResource(if (!state.online) R.string.search_no_saved else R.string.no_messages), color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    return
  }
  HistoryView(chat, state, session, status) { row, summarized ->
    val highlight = if (match?.matches(row) == true)
      Modifier.fillMaxWidth().border(1.5.dp, MaterialTheme.colorScheme.primary, RoundedCornerShape(19.dp))
        .background(MaterialTheme.colorScheme.primary.copy(alpha = .06f), RoundedCornerShape(19.dp)).padding(12.dp)
    else Modifier
    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
      Box(highlight) {
        if (row.agentCount > 0) AgentSummary(row.agentCount) { agentsOpen = true }
        else Column {
          ChatMessage(row, chat, state, session, summarized)
          ReplyActions(row, chat, state, session)
        }
      }
      row.changes?.let { changes ->
        ChangesCard(changes) { file -> diff = DiffSelection(changes, file) }
      }
    }
  }
  if (showAgents) AgentDock(chat, state, session, agentsOpen) { agentsOpen = it }
}

@Composable
internal fun ChatMessage(row: Message, chat: Chat, state: ChatState, session: ChatSession, summarized: Boolean = false) {
  if (row.proposal is Plan && state.match != null) {
    MarkdownText(row.proposal.text)
  } else if (row.proposal is Plan) {
    PlanCard(row.proposal, state, session)
  } else if (row.tools.isNotEmpty()) {
    ToolGroup(row.tools, chat.id, session, summarized)
  } else if (row.fromUser) {
    HandoffDivider(row, chat)
    Column(Modifier.fillMaxWidth().padding(start = 56.dp), horizontalAlignment = Alignment.End,
      verticalArrangement = Arrangement.spacedBy(6.dp)) {
      for (file in row.files) SentFile(file, chat.id, session, state.online)
      if (row.text.isNotBlank()) Surface(shape = RoundedCornerShape(24.dp),
        color = providerAccent(if (row.endpoint == null) chat.provider else row.endpoint.resolve(chat)), contentColor = Color.White) {
        val input = remember(row.text, row.skills) { row.displayPrompt() }
        SelectionContainer { Text(input.styled(Color.White),
          Modifier.padding(horizontal = 16.dp, vertical = 12.dp), color = Color.White) }
      }
      row.deferred?.let { FullContent(chat.id, it, session) }
    }
  } else {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
      if (chat.previousProviders.isNotEmpty() || row.endpoint?.prior == true) Row(
        horizontalArrangement = Arrangement.spacedBy(7.dp), verticalAlignment = Alignment.CenterVertically) {
        val provider = if (row.endpoint == null) chat.provider else row.endpoint.resolve(chat)
        if (provider != null) ProviderMark(provider, 19)
        Text(providerNames[provider] ?: provider ?: stringResource(R.string.handoff_prior),
          style = MaterialTheme.typography.labelLarge)
      }
      if (row.text.isNotBlank()) MarkdownText(row.text)
      row.deferred?.let { FullContent(chat.id, it, session) }
    }
  }
}
