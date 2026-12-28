package dev.mains.android.ui

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.speech.RecognizerIntent
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.platform.LocalContext
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.mains.android.R
import dev.mains.android.core.*

internal enum class Picker(val label: Int) {
  MODE(R.string.choose_mode), PROVIDER(R.string.choose_provider),
  WORKSPACE(R.string.choose_workspace), PROJECT(R.string.choose_project),
}

@Composable
internal fun Composer(state: ChatState, session: ChatSession, demo: Boolean, pick: (Picker) -> Unit) {
  val focus = LocalFocusManager.current
  var showSettings by remember(state.selection) { mutableStateOf(false) }
  var handoff by remember(state.selection) { mutableStateOf(false) }
  var plugins by remember(state.selection, state.contextScope, state.queue?.edit?.id) { mutableStateOf(false) }
  var focused by remember(state.selection, state.contextScope, state.queue?.edit?.id) { mutableStateOf(false) }
  val chat = state.selected
  val colors = MaterialTheme.colorScheme
  val target = state.target
  if (chat != null && state.online && state.unavailableWorkspace) {
    Box(Modifier.padding(horizontal = 14.dp)) { QueuePanel(state, session) }
    Text(stringResource(R.string.ws_unavailable), Modifier.padding(18.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
    return
  }
  if (chat?.readOnly == true || (chat == null && target == null)) {
    if (chat != null && state.computerQueues.isNotEmpty()) Box(Modifier.padding(horizontal = 14.dp)) {
      QueuePanel(state, session)
    }
    if (state.online) Text(stringResource(if (chat != null) R.string.readonly else R.string.unavailable),
      Modifier.padding(22.dp), color = colors.onSurfaceVariant)
    return
  }
  val code = state.mode == Mode.CODE
  val projects = state.directory.projects(state.mode)
  val project = projects.find { it.id == target?.project }
  Column(Modifier.widthIn(max = 780.dp).fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp)) {
    if (chat == null && !state.projectHome && (code || projects.isNotEmpty())) {
      Surface(onClick = { pick(if (code) Picker.WORKSPACE else Picker.PROJECT) }, enabled = !state.locked,
        modifier = Modifier.padding(start = 4.dp, bottom = 10.dp), shape = CircleShape,
        border = chromeBorder(), color = chromeFill(), contentColor = colors.onSurface) {
        Row(Modifier.heightIn(min = 38.dp).padding(horizontal = 14.dp),
          verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          if (project == null) Glyph(R.drawable.ic_folder, size = 17) else ProjectIcon(project, 17)
          val label = project?.name ?: stringResource(if (code) R.string.choose_workspace else R.string.choose_project)
          Text(label, Modifier.weight(1f, fill = false), maxLines = 1, overflow = TextOverflow.Ellipsis,
            fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
          Glyph(R.drawable.ic_down, size = 14, color = colors.onSurfaceVariant)
        }
      }
    }
    if (state.savingSettings || state.checkingSettings) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(if (state.savingSettings) R.string.settings_loading else R.string.settings_uncertain),
          Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
        if (state.checkingSettings) TextButton(onClick = session::checkSettings, enabled = state.online && !state.locked) {
          Text(stringResource(R.string.settings_check))
        }
      }
    }
    QueuePanel(state, session)
    if (focused || state.draft.isNotEmpty() || state.files.isNotEmpty() || state.creatingGoal || state.queue?.edit != null) {
      Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp)) {
          if (chat == null && target != null) {
            Surface(onClick = { pick(Picker.PROVIDER) }, enabled = !state.locked, color = colors.surfaceContainer,
              shape = CircleShape, modifier = Modifier.weight(1f, false)) {
              Row(Modifier.padding(horizontal = 10.dp, vertical = 9.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                ProviderMark(target.space.provider, 18)
                val several = state.directory.spaces.count { it.provider == target.space.provider } > 1
                Text(if (several) target.space.name else providerNames[target.space.provider] ?: target.space.name,
                  Modifier.weight(1f, false),
                  style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Glyph(R.drawable.ic_down, R.string.choose_provider, 13)
              }
            }
          }
          if (chat != null && state.supportsHandoff) {
            Surface(onClick = { focus.clearFocus(); handoff = true }, enabled = state.online && !state.locked,
              color = colors.surfaceContainer, shape = CircleShape) {
              Row(Modifier.padding(horizontal = 10.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                ProviderMark(chat.provider, 18)
                Glyph(R.drawable.ic_handoff, R.string.handoff, 15)
              }
            }
          }
          val id = state.settings?.model.orEmpty()
          TextButton(onClick = { focus.clearFocus(); showSettings = true }, enabled = state.canConfigure,
            modifier = Modifier.weight(1f, false), contentPadding = PaddingValues(horizontal = 5.dp)) {
            if (chat != null && !state.supportsHandoff) {
              ProviderMark(chat.provider, 16)
              Spacer(Modifier.width(6.dp))
            }
            val label = state.models.model(id)?.name ?: id.ifBlank { stringResource(R.string.choose_model) }
            Text(label, Modifier.weight(1f, false), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Glyph(R.drawable.ic_down, R.string.settings_title, 16)
          }
          if (demo && chat != null && !chat.active)
            Text(stringResource(R.string.demo), style = MaterialTheme.typography.labelSmall, color = colors.onSurfaceVariant)
        }
        if (state.supportsGoalMode && (state.goal == null || state.goal.status == "complete") &&
          (chat?.active != true || state.queue?.edit != null)) {
          IconToggleButton(checked = state.creatingGoal, enabled = state.canConfigure, onCheckedChange = { on ->
            state.settings?.let { session.saveSettings(state, it.goalMode(on)) }
          }, colors = IconButtonDefaults.iconToggleButtonColors(checkedContainerColor = colors.primaryContainer,
            checkedContentColor = colors.onPrimaryContainer)) {
            Glyph(R.drawable.ic_goal, R.string.settings_goal, 21)
          }
        }
      }
    }
    Surface(shape = RoundedCornerShape(26.dp), color = chromeFill(), contentColor = colors.onSurface,
      border = chromeBorder()) {
      Column(Modifier.fillMaxWidth().padding(horizontal = 6.dp)) {
        if (state.files.isNotEmpty()) DraftFiles(state, session)
        if (state.importing) {
          val importing = stringResource(R.string.attachment_loading)
          LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 12.dp)
            .semantics { contentDescription = importing })
        }
        ContextInput(state, session, plugins, closePlugins = { plugins = false }, onFocus = { focused = it },
          leading = { AttachmentButton(state, session) { plugins = true } }) {
          val active = chat?.active == true
          val editing = state.queue?.edit != null
          if (active && !editing) {
            val stopLabel = stringResource(R.string.stop)
            FilledTonalIconButton(onClick = { focus.clearFocus(); session.stop() },
              enabled = state.online && !state.locked && !state.waiting) {
              if (state.sending) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
              else Box(Modifier.size(14.dp).background(LocalContentColor.current, RoundedCornerShape(3.dp))
                .semantics { contentDescription = stopLabel })
            }
          }
          if (!active && !editing && !state.sending && state.draft.isEmpty() && state.files.isEmpty()) {
            DictateButton(session, !state.locked && !state.deleting)
          } else if (!active || editing || state.willQueue && (state.draft.isNotBlank() || state.files.isNotEmpty())) {
            FilledIconButton(onClick = { focus.clearFocus(); session.send() }, enabled = state.canSend,
              colors = IconButtonDefaults.filledIconButtonColors(disabledContainerColor = colors.surfaceContainer,
                disabledContentColor = colors.onSurfaceVariant)) {
              when {
                state.sending -> CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                editing -> Glyph(R.drawable.ic_check, R.string.settings_save)
                state.willQueue -> Glyph(R.drawable.ic_queue, R.string.queue_add)
                else -> Glyph(R.drawable.ic_send, if (state.creatingGoal) R.string.goal_start else R.string.send)
              }
            }
          }
        }
      }
    }
  }
  if (handoff) HandoffDialog(state, session) { handoff = false }
  if (showSettings) SettingsSheet(state, session) { showSettings = false }
}

@Composable
private fun DictateButton(session: ChatSession, enabled: Boolean) {
  val context = LocalContext.current
  var request by rememberSaveable { mutableStateOf("") }
  val speech = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
    val words = if (result.resultCode == Activity.RESULT_OK)
      result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull() else null
    session.finishDictation(request, words)
  }
  IconButton(enabled = enabled, onClick = {
    request = session.beginPicker()
    try {
      speech.launch(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true))
    } catch (_: ActivityNotFoundException) {
      session.finishDictation(request, null)
      Toast.makeText(context, R.string.nav_dictation_unavailable, Toast.LENGTH_SHORT).show()
    }
  }) { Glyph(R.drawable.ic_mic, R.string.nav_dictate, 24) }
}

@Composable
internal fun ChoiceDialog(picker: Picker, state: ChatState, session: ChatSession, dismiss: () -> Unit) {
  val data = state.directory
  val target = state.target
  val options = when (picker) {
    Picker.MODE -> Mode.entries.filter { mode ->
      (!state.projectHome || mode != Mode.CODE) && data.spaces.any { it.supports(mode) }
    }
      .map { Option(it.wire, stringResource(it.label)) }
    Picker.PROVIDER -> data.spaces.filter { it.supports(state.mode) }.map {
      val provider = providerNames[it.provider] ?: it.provider
      Option(it.id, if (provider == it.name) it.name else it.name + " · " + provider)
    }
    Picker.PROJECT -> {
      ProjectPicker(R.string.choose_project, data.collections, target?.project, !state.locked && target != null, dismiss) { id ->
        if (target != null) session.target(target.copy(project = id))
        dismiss()
      }
      return
    }
    Picker.WORKSPACE -> {
      WorkspacePicker(state, session, dismiss)
      return
    }
  }
  val current = when (picker) {
    Picker.MODE -> state.mode.wire
    Picker.PROVIDER -> target?.space?.id
    else -> target?.project.orEmpty()
  }
  AlertDialog(onDismissRequest = dismiss, title = { Text(stringResource(picker.label)) },
    confirmButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.cancel)) } },
    text = {
      if (options.isEmpty()) Text(stringResource(R.string.unavailable))
      LazyColumn(Modifier.heightIn(max = 410.dp)) {
        items(options) { item ->
          Row(Modifier.fillMaxWidth().clickable {
            when (picker) {
              Picker.MODE -> {
                val mode = Mode.entries.first { it.wire == item.id }
                if (state.projectHome && target?.project != null) session.composeInProject(mode, target.project)
                else session.home(mode)
              }
              Picker.PROVIDER -> session.target(Destination(data.spaces.first { it.id == item.id }, state.mode, target?.project))
              else -> Unit
            }
            dismiss()
          }.padding(vertical = 15.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            if (picker == Picker.MODE) Glyph(Mode.entries.first { it.wire == item.id }.icon, size = 20)
            if (picker == Picker.PROVIDER) ProviderMark(data.spaces.first { it.id == item.id }.provider)
            Text(item.name, Modifier.weight(1f), fontWeight = if (current == item.id) FontWeight.Bold else FontWeight.Normal)
            if (current == item.id) Glyph(R.drawable.ic_check, size = 18, color = MaterialTheme.colorScheme.primary)
          }
        }
      }
    },
  )
}
