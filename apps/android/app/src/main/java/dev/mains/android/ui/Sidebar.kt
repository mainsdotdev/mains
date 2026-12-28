package dev.mains.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.semantics.selected
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.ui.semantics.semantics
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.mains.android.R
import dev.mains.android.core.*

@Composable
internal fun Sidebar(state: ChatState, session: ChatSession, visibleDrawer: Boolean, close: () -> Unit, atlas: () -> Unit, settings: () -> Unit) {
  var searching by remember(state.directory.account) { mutableStateOf(false) }
  var options by remember(state.directory.account) { mutableStateOf<Chat?>(null) }
  var manage by remember(state.directory.account) { mutableStateOf<Workspace?>(null) }
  var activity by remember(state.directory.account) { mutableStateOf(false) }
  var active by remember { mutableStateOf(false) }
  var mode by remember(state.mode, state.selectedId) { mutableStateOf(state.selected?.mode ?: state.mode) }
  val data = state.directory
  val colors = MaterialTheme.colorScheme
  val modes = listOf(Mode.CODE, Mode.WORK, Mode.CHAT).filter { m -> data.spaces.any { it.supports(m) } || data.chats.any { it.mode == m } }
  val endSearch = {
    searching = false
    session.search("")
  }
  LaunchedEffect(visibleDrawer) {
    if (!visibleDrawer) {
      if (searching) endSearch()
      activity = false
      options = null
      manage = null
    }
  }
  if (searching) {
    ChatSearchView(state, session, mode, endSearch) { endSearch(); close() }
    return
  }
  manage?.let { WorkspaceOptions(it, state, session) { manage = null } }
  options?.let { ChatOptions(it, state, session) { options = null } }
  if (activity) {
    BackHandler(visibleDrawer) { activity = false }
    ActivityList(state, dismiss = { activity = false }, open = { session.select(it); close() })
    return
  }
  Column(Modifier.fillMaxSize().drawBehind {
    drawRect(Brush.radialGradient(listOf(colors.onSurface.copy(.12f), colors.surface),
      center = Offset(0f, size.height * .53f), radius = size.width * 1.15f))
  }.padding(horizontal = 18.dp)) {
    Row(Modifier.fillMaxWidth().padding(top = 5.dp, bottom = 22.dp),
      horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
      Box(Modifier.size(40.dp).background(colors.onSurface.copy(.92f), CircleShape), contentAlignment = Alignment.Center) {
        Glyph(R.drawable.ic_mains, size = 22, color = colors.surface)
      }
      Row(Modifier.weight(1f).padding(start = 4.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        for (item in modes) {
          val current = item == mode
          val width = if (current) Modifier.weight(1f, false).widthIn(max = 124.dp) else Modifier.width(46.dp)
          Surface(onClick = { mode = item }, shape = CircleShape, modifier = width.semantics { selected = current },
            color = if (current) chromeFill(true) else Color.Transparent, border = if (current) chromeBorder() else null,
            contentColor = colors.onSurface.copy(if (current) 1f else .8f)) {
            Row(Modifier.heightIn(min = 40.dp).padding(horizontal = if (current) 15.dp else 0.dp),
              horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
              verticalAlignment = Alignment.CenterVertically) {
              Glyph(item.icon, if (current) null else item.label, 22)
              if (current) Text(stringResource(item.label), fontWeight = FontWeight.SemiBold,
                style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
          }
        }
      }
      RoundAction(R.drawable.ic_close, R.string.dismiss, close, diameter = 40, size = 21)
    }
    WorkspaceNotice(state, session)
    ChangeBar(state, session)
    val code = mode == Mode.CODE
    // Older hosts and offline search caches may not include a workspace index.
    val workspaceIds = if (code && state.online && (data.workspaceManagement || data.workspaceList.isNotEmpty()))
      data.workspaceList.mapTo(mutableSetOf()) { it.id } else null
    val visible = data.chats.filter {
      (!active || it.active || it.id in state.approvals.waiting) && it.mode == mode &&
        (workspaceIds == null || it.project in workspaceIds)
    }
    val projects = data.projects(mode)
    val pinned = visible.filter { it.pinned }
    val grouped = visible.filterNot { it.pinned }.groupBy { it.project }
    val workspaces = data.workspaceList.filter { !active || !grouped[it.id].isNullOrEmpty() }
    val ids = if (code) workspaces.map { it.id }.toSet() else projects.map { it.id }.toSet()
    val recent = visible.filter { !it.pinned && it.project !in ids }
    var collapsed by remember(state.directory.account, active) { mutableStateOf(emptySet<String>()) }
    key(mode, active) {
      LazyColumn(Modifier.weight(1f).fillMaxWidth()) {
        item {
          Shortcut(R.drawable.ic_home, R.string.nav_home, !state.locked) { session.home(mode); close() }
          Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) { Shortcut(R.drawable.ic_inbox, R.string.nav_activity) { activity = true } }
            IconToggleButton(checked = active, onCheckedChange = { active = it }) {
              Glyph(R.drawable.ic_activity, R.string.active_only, 19, if (active) colors.primary else colors.onSurfaceVariant)
            }
          }
          Shortcut(R.drawable.ic_world, R.string.atlas_title, onClick = atlas)
          Spacer(Modifier.height(18.dp))
        }
        if (visible.isEmpty() && (active || ids.isEmpty())) item {
          Text(stringResource(if (active) R.string.no_results else R.string.no_chats),
            Modifier.padding(12.dp), style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant)
        }
        fun heading(icon: Int, title: Int) = item {
          Row(Modifier.padding(start = 10.dp, top = 18.dp, bottom = 7.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (icon != 0) Glyph(icon, size = 16, color = colors.onSurfaceVariant)
            Text(stringResource(title), style = wideTitle(14), color = colors.onSurfaceVariant)
          }
        }
        fun rows(chats: List<Chat>, indent: Boolean = false) {
          items(chats, key = { "chat:" + it.id }) { chat ->
            val label = stringResource(R.string.chat_options_for, chat.title.ifBlank { stringResource(R.string.untitled) })
            Surface(modifier = Modifier.padding(start = if (indent) 28.dp else 0.dp),
              color = if (state.selectedId == chat.id) colors.surfaceContainer else Color.Transparent,
              shape = RoundedCornerShape(14.dp)) {
              Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).combinedClickable(enabled = !state.locked,
                onClick = { session.select(chat); close() }, onLongClickLabel = label, onLongClick = { options = chat })
                .padding(start = 10.dp, end = 10.dp), horizontalArrangement = Arrangement.spacedBy(9.dp),
                verticalAlignment = Alignment.CenterVertically) {
                ProviderMark(chat.provider, 19)
                Column(Modifier.weight(1f)) {
                  Text(chat.title.ifBlank { stringResource(R.string.untitled) },
                    style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                  if (code && !indent) data.workspace(chat.project)?.let { workspace ->
                    Text(workspace.name + " · " + workspace.branchLabel(), style = MaterialTheme.typography.bodySmall,
                      color = colors.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                  }
                }
                if (chat.id in state.approvals.waiting && !chat.readOnly)
                  Badge { Text(stringResource(if (chat.id in state.approvals.toolRuns) R.string.permission else R.string.request_badge)) }
                else if (chat.active) CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp)
              }
            }
          }
        }
        if (pinned.isNotEmpty()) {
          heading(R.drawable.ic_pin, R.string.pinned)
          rows(pinned)
        }
        if (code) {
          val groups = workspaces.groupBy { if (it.pinned) "pinned" else "group:" + it.project?.id.orEmpty() }
          if (groups.isNotEmpty()) heading(0, R.string.projects)
          for ((key, members) in groups) {
            val project = members.first().project
            val name = when {
              key == "pinned" -> R.string.ws_pinned
              project == null -> R.string.ws_other
              else -> null
            }
            if (name != null) heading(0, name)
            else if (project != null) {
              val groupKey = "code:" + project.id
              val expanded = groupKey !in collapsed
              val available = members.filter { it.usable }
              val target = available.firstOrNull { it.id == state.workspaceId } ?: available.firstOrNull()
              item(key = groupKey) {
                ProjectHeading(Option(project.id, project.name, icon = project.icon), expanded,
                  state.online && !state.locked && target != null && data.spaces.isNotEmpty(),
                  toggle = { collapsed = if (expanded) collapsed + groupKey else collapsed - groupKey },
                  start = { if (target != null) { session.composeInWorkspace(target.id); close() } })
              }
              if (!expanded) continue
            }
            for (workspace in members) {
              item(key = "workspace:" + workspace.id) {
                WorkspaceRow(workspace, state, open = { session.composeInWorkspace(workspace.id); close() },
                  manage = { manage = workspace })
              }
              rows(grouped[workspace.id].orEmpty(), indent = true)
            }
          }
        }
        val groups = if (code) emptyList() else projects.filter { !active || !grouped[it.id].isNullOrEmpty() }
        if (groups.isNotEmpty()) heading(0, R.string.projects)
        for (project in groups) {
          val chats = grouped[project.id].orEmpty()
          val expanded = active || project.id !in collapsed
          if (!active) {
            item(key = "project:" + project.id) {
              ProjectHeading(project, expanded, state.online && !state.locked && data.spaces.any { it.supports(mode) },
                toggle = { collapsed = if (expanded) collapsed + project.id else collapsed - project.id },
                start = { session.composeInProject(mode, project.id); close() })
            }
            if (!expanded) continue
            if (chats.isEmpty()) item {
              Text(stringResource(R.string.project_empty), Modifier.padding(start = 10.dp, bottom = 12.dp),
                style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
            }
          } else item {
            Row(Modifier.padding(start = 10.dp, top = 15.dp, bottom = 6.dp),
              horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
              ProjectIcon(project, 16)
              Text(project.name, style = MaterialTheme.typography.labelMedium, color = colors.onSurfaceVariant)
            }
          }
          rows(chats, indent = !active)
        }
        if (recent.isNotEmpty()) {
          heading(0, R.string.nav_recents)
          rows(recent)
        }
      }
    }
    Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
      horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
      Surface(onClick = { session.home(mode); close() }, enabled = !state.locked, shape = CircleShape,
        color = colors.onSurface, contentColor = colors.surface, modifier = Modifier.weight(1f, false)) {
        Row(Modifier.heightIn(min = 48.dp).padding(horizontal = 24.dp),
          horizontalArrangement = Arrangement.spacedBy(9.dp), verticalAlignment = Alignment.CenterVertically) {
          Glyph(R.drawable.ic_compose, size = 20)
          Text(stringResource(R.string.nav_new), fontWeight = FontWeight.SemiBold, maxLines = 1)
        }
      }
      Surface(shape = CircleShape, color = chromeFill(), contentColor = colors.onSurface, border = chromeBorder()) {
        Row {
          IconButton(onClick = { searching = true }, modifier = Modifier.width(54.dp)) {
            Glyph(R.drawable.ic_search, R.string.search_chats, 23)
          }
          IconButton(onClick = settings, modifier = Modifier.width(54.dp)) {
            Glyph(R.drawable.ic_settings, R.string.nav_settings, 23)
          }
        }
      }
    }
  }
}

@Composable
private fun Shortcut(icon: Int, title: Int, enabled: Boolean = true, onClick: () -> Unit) {
  Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).clickable(enabled = enabled, onClick = onClick)
    .padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(13.dp)) {
    Glyph(icon, size = 24)
    Text(stringResource(title), style = wideTitle(19))
  }
}
