package dev.mains.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.mains.android.R
import dev.mains.android.core.*
import java.text.NumberFormat

private fun GoalSummary.title(running: Boolean) = when (status) {
  "active" -> if (running) R.string.goal_running else R.string.goal_active
  "complete" -> R.string.goal_complete
  "paused" -> R.string.goal_paused
  "blocked" -> R.string.goal_blocked
  "budgetLimited" -> R.string.goal_budget
  "usageLimited" -> R.string.goal_usage_limit
  else -> R.string.goal
}

@Composable
private fun GoalSummary.usage(): String {
  val locale = LocalConfiguration.current.locales[0]
  val format = remember(locale) { NumberFormat.getIntegerInstance(locale) }
  val tokens = tokensUsed?.takeIf { it > 0 }?.let { stringResource(R.string.goal_tokens, format.format(it)) }
  val seconds = timeUsedSeconds ?: 0L
  val time = listOfNotNull(
    if (seconds >= 3600) stringResource(R.string.goal_hours, seconds / 3600) else null,
    if (seconds / 60 % 60 > 0) stringResource(R.string.goal_minutes, seconds / 60 % 60) else null,
    if (seconds % 60 > 0) stringResource(R.string.goal_seconds, seconds % 60) else null,
  ).joinToString(" ")
  return listOfNotNull(tokens, time.ifBlank { null }).joinToString(" · ")
}

@Composable
internal fun GoalNotice(state: ChatState, session: ChatSession) {
  val uncertain = state.goalChange?.uncertain == true
  if (!uncertain && !state.goalRefused) return
  Surface(Modifier.widthIn(max = 780.dp).fillMaxWidth().padding(horizontal = 14.dp, vertical = 4.dp),
    color = MaterialTheme.colorScheme.surfaceContainerHigh, shape = RoundedCornerShape(18.dp)) {
    Row(Modifier.padding(start = 14.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
      Text(stringResource(if (uncertain) R.string.goal_unknown else R.string.goal_refused),
        Modifier.weight(1f).padding(vertical = 10.dp), style = MaterialTheme.typography.bodySmall)
      if (uncertain) {
        TextButton(onClick = session::checkGoalChange, enabled = state.online && state.directory.goalControls) {
          Text(stringResource(R.string.goal_check))
        }
      } else IconButton(onClick = session::dismissGoalError) { Glyph(R.drawable.ic_close, R.string.dismiss, 16) }
    }
  }
}

@Composable
internal fun GoalBar(state: ChatState, session: ChatSession) {
  val owner = state.goalOwner ?: return
  val goal = state.goal
  val colors = MaterialTheme.colorScheme
  var editor by remember(owner) { mutableStateOf<ChatState?>(null) }
  var clearing by remember(owner) { mutableStateOf<ChatState?>(null) }
  var details by remember(owner) { mutableStateOf(false) }
  editor?.let { GoalEditor(it, state, session) { editor = null } }
  clearing?.let { source ->
    val current = source.goal?.revision == goal?.revision
    AlertDialog(onDismissRequest = { clearing = null }, title = { Text(stringResource(R.string.goal_clear_title)) },
      text = { Text(stringResource(if (current) R.string.goal_clear_body else R.string.goal_changed)) },
      confirmButton = {
        TextButton(enabled = current && state.canChangeGoal, onClick = {
          session.changeGoal(source, GoalAction.CLEAR)
          clearing = null
        }) { Text(stringResource(R.string.goal_clear), color = if (current && state.canChangeGoal) colors.error else Color.Unspecified) }
      },
      dismissButton = { TextButton(onClick = { clearing = null }) { Text(stringResource(R.string.cancel)) } })
  }
  if (goal == null && !(state.goalReadFailed && state.creatingGoal)) return
  val pending = state.goalChange?.takeIf { it.run == owner.run && !it.uncertain }
  Surface(Modifier.widthIn(max = 780.dp).fillMaxWidth().padding(horizontal = 14.dp).padding(top = 3.dp),
    shape = RoundedCornerShape(21.dp), color = colors.surfaceContainer) {
    Column(Modifier.fillMaxWidth().padding(start = 15.dp, end = 8.dp, top = 6.dp, bottom = 10.dp)) {
      if (goal != null) {
        val title = stringResource(goal.title(state.selected?.status == "running"))
        val usage = goal.usage()
        val dark = colors.surface.luminance() < .5f
        val tint = when (goal.status) {
          "active", "complete" -> if (dark) Color(0xFF69D9A0) else Color(0xFF007344)
          "blocked", "budgetLimited", "usageLimited" -> if (dark) Color(0xFFFFBC73) else Color(0xFF924B00)
          else -> colors.onSurfaceVariant
        }
        val header: @Composable (Modifier) -> Unit = { modifier ->
          Column(modifier.padding(vertical = 5.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
              if (pending != null || state.goalRefreshing) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
              else Glyph(if (goal.status == "complete") R.drawable.ic_check else R.drawable.ic_goal, size = 17, color = tint)
              Text(title, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
            }
            if (usage.isNotEmpty()) Text(usage, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
          }
        }
        val controls: @Composable () -> Unit = {
          Row(verticalAlignment = Alignment.CenterVertically) {
            if (goal.allows(GoalAction.EDIT)) IconButton(enabled = state.canChangeGoal, onClick = { editor = state }) {
              Glyph(R.drawable.ic_rename, R.string.goal_edit, 18)
            }
            val pause = goal.allows(GoalAction.PAUSE)
            if (pause || goal.allows(GoalAction.RESUME)) {
              FilledTonalIconButton(enabled = state.canChangeGoal, onClick = {
                session.changeGoal(state, if (pause) GoalAction.PAUSE else GoalAction.RESUME)
              }) {
                if (pause) Glyph(R.drawable.ic_pause, R.string.goal_pause, 19)
                else Glyph(R.drawable.ic_play, R.string.goal_resume, 18)
              }
            }
            IconButton(enabled = state.canChangeGoal, onClick = { clearing = state }) {
              Glyph(R.drawable.ic_trash, R.string.goal_clear, 18, if (state.canChangeGoal) colors.error else LocalContentColor.current)
            }
          }
        }
        if (state.directory.goalControls && goal.revision != null) {
          BoxWithConstraints(Modifier.fillMaxWidth()) {
            if (maxWidth < 290.dp || LocalDensity.current.fontScale > 1.2f) {
              Column {
                header(Modifier.fillMaxWidth())
                Box(Modifier.align(Alignment.End)) { controls() }
              }
            } else Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
              header(Modifier.weight(1f))
              controls()
            }
          }
        } else header(Modifier.fillMaxWidth())
        val objective = goal.objective + if (goal.truncated) "…" else ""
        Text(objective, Modifier.fillMaxWidth().clickable { details = true }.padding(top = 3.dp, end = 7.dp, bottom = 2.dp),
          style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (details) AlertDialog(onDismissRequest = { details = false }, title = { Text(title) }, text = {
          SelectionContainer { Text(objective, Modifier.verticalScroll(rememberScrollState())) }
        }, confirmButton = { TextButton(onClick = { details = false }) { Text(stringResource(R.string.dismiss)) } })
      }
      if (state.goalReadFailed) Row(verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.goal_read_error), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
        TextButton(onClick = session::refreshGoal) { Text(stringResource(R.string.refresh)) }
      }
    }
  }
}

@Composable
private fun GoalEditor(source: ChatState, state: ChatState, session: ChatSession, close: () -> Unit) {
  val goal = requireNotNull(source.goal)
  var field by remember {
    val initial = if (goal.truncated) "" else goal.objective
    mutableStateOf(TextFieldValue(initial, TextRange(initial.length)))
  }
  val text = field.text
  var submitted by remember { mutableStateOf(false) }
  val requester = remember { FocusRequester() }
  val current = goal.revision == state.goal?.revision
  val saving = submitted && state.goalChange?.uncertain == false
  val length = text.trim().goalLength()
  val hint = when {
    !current -> R.string.goal_changed
    submitted && state.goalRefused -> R.string.goal_refused
    length > GOAL_LIMIT -> R.string.goal_limit
    goal.truncated -> R.string.goal_truncated
    else -> null
  }
  LaunchedEffect(submitted, state.goalChange, state.goalRefused) {
    if (submitted && !saving && !state.goalRefused) close()
  }
  AlertDialog(onDismissRequest = { if (!saving) close() }, title = { Text(stringResource(R.string.goal_edit)) },
    text = {
      LaunchedEffect(Unit) { requester.requestFocus() }
      OutlinedTextField(value = field, onValueChange = { field = it },
        enabled = !saving, modifier = Modifier.fillMaxWidth().focusRequester(requester), minLines = 4, maxLines = 7,
        label = { Text(stringResource(R.string.goal_objective)) },
        isError = !current || length > GOAL_LIMIT || submitted && state.goalRefused,
        supportingText = { Text(if (hint == null) "$length / $GOAL_LIMIT" else stringResource(hint)) })
    },
    confirmButton = {
      Button(enabled = current && state.canChangeGoal && goal.validEdit(text), onClick = {
        submitted = session.changeGoal(source, GoalAction.EDIT, text)
      }) {
        if (saving) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
        else Text(stringResource(R.string.settings_save))
      }
    },
    dismissButton = { TextButton(enabled = !saving, onClick = close) { Text(stringResource(R.string.cancel)) } })
}
