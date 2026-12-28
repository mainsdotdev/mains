package dev.mains.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.mains.android.R
import dev.mains.android.core.*
import kotlinx.coroutines.CancellationException

private val AgentState.label get() = when (this) {
  AgentState.WORKING -> R.string.tool_active
  AgentState.IDLE -> R.string.agent_idle
  AgentState.DONE -> R.string.tool_done
  AgentState.FAILED -> R.string.tool_error
  AgentState.STOPPED -> R.string.tool_canceled
}

private val AgentState.group get() = when (this) {
  AgentState.WORKING, AgentState.IDLE -> R.string.agent_active
  AgentState.DONE -> R.string.agent_done
  AgentState.FAILED, AgentState.STOPPED -> R.string.agent_attention
}

@Composable
private fun AgentStatus(status: AgentState, live: Boolean) {
  val colors = MaterialTheme.colorScheme
  val dark = colors.surface.luminance() < .5
  val tint = when (status) {
    AgentState.WORKING -> colors.primary
    AgentState.DONE -> if (dark) Color(0xFF6BDFAF) else Color(0xFF067244)
    AgentState.IDLE -> if (dark) Color(0xFFF7C77C) else Color(0xFF885408)
    AgentState.FAILED -> colors.error
    AgentState.STOPPED -> colors.onSurfaceVariant
  }
  Row(horizontalArrangement = Arrangement.spacedBy(7.dp), verticalAlignment = Alignment.CenterVertically) {
    if (live && status == AgentState.WORKING) CircularProgressIndicator(Modifier.size(12.dp), color = tint, strokeWidth = 1.5.dp)
    else Box(Modifier.size(7.dp).background(tint, CircleShape))
    Text(stringResource(status.label), color = tint, style = MaterialTheme.typography.labelMedium)
  }
}

@Composable
internal fun AgentSummary(count: Int, open: () -> Unit) {
  val colors = MaterialTheme.colorScheme
  Surface(onClick = open, shape = CircleShape, color = colors.surfaceContainerLow,
    border = BorderStroke(1.dp, colors.onSurface.copy(.1f))) {
    Row(Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
      verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
      Glyph(R.drawable.ic_agent, size = 19)
      Text(pluralStringResource(R.plurals.agent_count, count, count), style = MaterialTheme.typography.labelLarge)
      Box(Modifier.rotate(-90f)) { Glyph(R.drawable.ic_down, size = 15) }
    }
  }
}

@Composable
private fun AgentNote(state: ChatState) {
  val label = when {
    !state.online -> R.string.agent_disconnected
    state.agents.historical -> R.string.agent_history
    state.agents.partial -> R.string.agent_partial
    else -> return
  }
  Text(stringResource(label), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
internal fun AgentDock(chat: Chat, state: ChatState, session: ChatSession, expanded: Boolean, onExpand: (Boolean) -> Unit) {
  val agents = state.agents.items
  val colors = MaterialTheme.colorScheme
  val live = state.online && !state.agents.historical
  var selected by remember(state.selection) { mutableStateOf<Long?>(null) }
  val current = agents.find { it.id == selected }
  if (current != null) key(current.id) {
    AgentSheet(chat, state, session, current) { selected = null }
  } else if (selected != null) LaunchedEffect(selected) { selected = null }
  BackHandler(expanded && selected == null) { onExpand(false) }
  Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
    if (expanded) {
      Box(Modifier.matchParentSize().background(colors.scrim.copy(.16f))
        .clickable(remember { MutableInteractionSource() }, indication = null,
          onClickLabel = stringResource(R.string.dismiss)) { onExpand(false) })
    }
    Column(Modifier.padding(horizontal = 16.dp, vertical = 3.dp).widthIn(max = 420.dp),
      horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
      if (expanded) {
        Surface(Modifier.weight(1f, fill = false).heightIn(max = 344.dp).fillMaxWidth(), shape = RoundedCornerShape(24.dp),
          color = colors.surfaceContainerHigh, shadowElevation = 5.dp, border = BorderStroke(1.dp, colors.onSurface.copy(.08f))) {
          LazyColumn(contentPadding = PaddingValues(vertical = 10.dp)) {
            if (!live || state.agents.partial) item {
              Box(Modifier.padding(horizontal = 18.dp, vertical = 6.dp)) { AgentNote(state) }
            }
            for (group in listOf(R.string.agent_active, R.string.agent_done, R.string.agent_attention)) {
              val members = agents.filter { it.state.group == group }
              if (members.isEmpty()) continue
              item("group:$group") {
                Text(stringResource(group), Modifier.padding(horizontal = 18.dp, vertical = 6.dp).semantics { heading() },
                  style = MaterialTheme.typography.labelMedium, color = colors.onSurfaceVariant)
              }
              items(members, key = { it.id }) { agent ->
                Row(Modifier.fillMaxWidth().clickable { selected = agent.id }
                  .padding(start = (16 + 14 * agent.depth.coerceAtMost(4)).dp, end = 16.dp, top = 9.dp, bottom = 9.dp),
                  horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                  Box(Modifier.size(36.dp).background(colors.primary.copy(.11f), CircleShape), contentAlignment = Alignment.Center) {
                    Glyph(R.drawable.ic_agent, size = 21, color = colors.primary)
                  }
                  Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(agent.title ?: stringResource(R.string.agent), style = MaterialTheme.typography.titleSmall,
                      maxLines = 2, overflow = TextOverflow.Ellipsis)
                    AgentStatus(agent.state, live)
                  }
                  Box(Modifier.rotate(-90f)) { Glyph(R.drawable.ic_down, size = 17, color = colors.onSurfaceVariant) }
                }
              }
            }
          }
        }
      }
      Surface(onClick = { onExpand(!expanded) }, shape = CircleShape, color = colors.surfaceContainerHigh,
        border = BorderStroke(1.dp, colors.onSurface.copy(.12f)), shadowElevation = 2.dp) {
        Row(Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
          verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
          if (live && agents.any { it.state == AgentState.WORKING }) CircularProgressIndicator(Modifier.size(17.dp), strokeWidth = 2.dp)
          else Glyph(R.drawable.ic_agent, size = 19, color = colors.primary)
          Text(pluralStringResource(R.plurals.agent_count, agents.size, agents.size), style = MaterialTheme.typography.titleSmall)
          Box(Modifier.rotate(if (expanded) 0f else 180f)) { Glyph(R.drawable.ic_down, size = 16) }
        }
      }
    }
  }
}

private fun groupedRows(rows: List<AgentRow>): List<List<AgentRow>> {
  val groups = mutableListOf<MutableList<AgentRow>>()
  for (row in rows) {
    val last = groups.lastOrNull()
    if (row.tool != null && last != null && last.first().tool != null && last.size < 24) last.add(row)
    else groups.add(mutableListOf(row))
  }
  return groups
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AgentSheet(chat: Chat, state: ChatState, session: ChatSession, agent: Subagent, dismiss: () -> Unit) {
  val colors = MaterialTheme.colorScheme
  val live = state.online && !state.agents.historical
  var task by remember { mutableStateOf(false) }
  val activity = remember(agent.rows) { groupedRows(agent.rows) }
  val report = agent.report
  val loaded = remember(state.selection) { mutableStateMapOf<Reference, String>() }
  val place = state.directory.projects(chat.mode).find { it.id == chat.project }?.name
    ?: state.directory.spaces.find { it.id == chat.spaceId }?.name
  ModalBottomSheet(onDismissRequest = dismiss, containerColor = colors.surface) {
    Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp, bottom = 12.dp),
      verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
      Glyph(R.drawable.ic_agent, size = 26, color = colors.primary)
      Column(Modifier.weight(1f)) {
        Text(agent.title ?: stringResource(R.string.agent), style = MaterialTheme.typography.titleLarge,
          maxLines = 2, overflow = TextOverflow.Ellipsis)
        Text(listOfNotNull(session.name, place).joinToString(" · "), style = MaterialTheme.typography.bodySmall,
          color = colors.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
      }
      IconButton(onClick = dismiss) { Glyph(R.drawable.ic_close, R.string.dismiss) }
    }
    HorizontalDivider(color = colors.onSurface.copy(.10f))
    LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false), contentPadding = PaddingValues(20.dp),
      verticalArrangement = Arrangement.spacedBy(16.dp)) {
      item("summary") {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            AgentStatus(agent.state, live)
            agent.durationMs?.let {
              Text(if (it < 1000) "$it ms" else "%.1f s".format(it / 1000.0),
                style = MaterialTheme.typography.labelMedium, color = colors.onSurfaceVariant)
            }
          }
          agent.detail?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant) }
          AgentNote(state)
        }
      }
      if (agent.prompt != null) item("task") {
        Surface(shape = RoundedCornerShape(16.dp), color = colors.surfaceContainer) {
          Column {
            Row(Modifier.fillMaxWidth().clickable { task = !task }.padding(15.dp), verticalAlignment = Alignment.CenterVertically) {
              Text(stringResource(R.string.agent_task), Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
              Box(Modifier.rotate(if (task) 180f else 0f)) { Glyph(R.drawable.ic_down, size = 18) }
            }
            if (task) Box(Modifier.padding(start = 15.dp, end = 15.dp, bottom = 14.dp)) { MarkdownText(agent.prompt) }
          }
        }
      }
      items(activity, key = { it.first().id }) { group ->
        val row = group.first()
        if (row.tool != null) ToolGroup(group.mapNotNull { it.tool }, chat.id, session)
        else Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
          if (row.prompt || row.live && live) Text(stringResource(if (row.prompt) R.string.agent_followup else R.string.agent_live),
            color = colors.primary, style = MaterialTheme.typography.labelMedium)
          val ref = row.deferred
          MarkdownText(loaded[ref] ?: row.text)
          if (ref != null && ref !in loaded) key(ref) {
            DeferredResponse(chat.id, state, session, agent.id, ref) { loaded[ref] = it }
          }
        }
      }
      if (report != null) item("report") {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          HorizontalDivider(color = colors.onSurface.copy(.10f))
          Text(stringResource(R.string.agent_result), style = MaterialTheme.typography.titleSmall, color = colors.onSurfaceVariant)
          MarkdownText(report)
        }
      }
      if (agent.error != null) item("error") {
        SelectionContainer { Text(agent.error, color = colors.error) }
      }
      if (activity.isEmpty() && report == null && agent.error == null) item("empty") {
        Text(stringResource(if (live && agent.state == AgentState.WORKING) R.string.agent_waiting else R.string.agent_empty),
          color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
      }
    }
  }
}

@Composable
private fun DeferredResponse(
  run: String, state: ChatState, session: ChatSession, id: Long, ref: Reference, loaded: (String) -> Unit,
) {
  var attempt by remember { mutableIntStateOf(0) }
  var failed by remember { mutableStateOf(false) }
  if (!state.online) {
    Text(stringResource(R.string.agent_connect), style = MaterialTheme.typography.bodySmall)
    return
  }
  LaunchedEffect(state.selection, attempt) {
    failed = false
    try {
      loaded(session.agentMessage(run, state.selection, id, ref))
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      failed = true
    }
  }
  if (failed) {
    Text(stringResource(R.string.read_failed), color = MaterialTheme.colorScheme.error)
    TextButton(onClick = { attempt++ }) { Text(stringResource(R.string.read_again)) }
  } else LinearProgressIndicator(Modifier.fillMaxWidth())
}
