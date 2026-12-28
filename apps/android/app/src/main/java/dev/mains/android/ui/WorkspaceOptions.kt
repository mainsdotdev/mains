package dev.mains.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.mains.android.R
import dev.mains.android.core.*

private val WorkspaceAction.label get() = when (this) {
  WorkspaceAction.PIN -> R.string.ws_pin
  WorkspaceAction.UNPIN -> R.string.ws_unpin
  WorkspaceAction.RENAME -> R.string.ws_rename
  WorkspaceAction.WORKTREE -> R.string.ws_worktree
  WorkspaceAction.ARCHIVE -> R.string.ws_archive
  WorkspaceAction.DELETE -> R.string.ws_delete
}

private val WorkspaceAction.icon get() = when (this) {
  WorkspaceAction.PIN -> R.drawable.ic_pin
  WorkspaceAction.UNPIN -> R.drawable.ic_unpin
  WorkspaceAction.RENAME -> R.drawable.ic_rename
  WorkspaceAction.WORKTREE -> R.drawable.ic_plus
  WorkspaceAction.ARCHIVE -> R.drawable.ic_archive
  WorkspaceAction.DELETE -> R.drawable.ic_trash
}

@Composable
internal fun WorkspaceNotice(state: ChatState, session: ChatSession) {
  val pending = state.workspaceChange
  if (pending == null && !state.workspaceRefused && !state.worktreeCreated) return
  val colors = MaterialTheme.colorScheme
  Surface(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 5.dp),
    color = colors.surfaceContainer, shape = RoundedCornerShape(16.dp)) {
    Row(Modifier.padding(start = 14.dp, end = 5.dp).heightIn(min = 48.dp),
      verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
      Column(Modifier.weight(1f).padding(vertical = 10.dp)) {
        if (pending != null) {
          Text(pending.name + " · " + stringResource(pending.action.label),
            style = MaterialTheme.typography.labelLarge, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        val label = when {
          state.workspaceRefused -> R.string.ws_refused
          state.worktreeCreated -> R.string.ws_created
          pending?.uncertain == true && state.online && !state.directory.workspaceManagement -> R.string.ws_update
          pending?.uncertain == true -> R.string.ws_uncertain
          else -> R.string.ws_updating
        }
        Text(stringResource(label), style = MaterialTheme.typography.bodySmall)
      }
      when {
        pending == null -> IconButton(onClick = session::dismissWorkspaceNotice) { Glyph(R.drawable.ic_close, R.string.dismiss, 18) }
        pending.uncertain -> TextButton(onClick = session::checkWorkspaceChange,
          enabled = state.online && state.directory.workspaceManagement && !state.locked) {
          Text(stringResource(R.string.chat_check))
        }
        else -> CircularProgressIndicator(Modifier.padding(12.dp).size(18.dp), strokeWidth = 2.dp)
      }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WorkspaceOptions(item: Workspace, state: ChatState, session: ChatSession, dismiss: () -> Unit) {
  val account = remember(item.id) { state.directory.account }
  val current = state.directory.workspace(item.id)
  val colors = MaterialTheme.colorScheme
  var prompt by remember(item.id) { mutableStateOf<WorkspaceAction?>(null) }
  if (current == null || current.replica || state.directory.account != account) {
    LaunchedEffect(Unit) { dismiss() }
    return
  }
  val stale = current.name != item.name || current.project?.id != item.project?.id || current.root != item.root ||
    current.branch != item.branch || current.pinned != item.pinned || current.project?.name != item.project?.name
  fun allowed(action: WorkspaceAction) = !stale && state.canManage(current, action)
  fun submit(action: WorkspaceAction, name: String = "") {
    if (!allowed(action)) return
    session.manageWorkspace(state, current, action, name)
    dismiss()
  }
  val note = when {
    stale -> R.string.ws_stale
    !state.online -> state.link.label
    !state.directory.workspaceManagement -> R.string.ws_update
    state.change != null || state.workspaceChange != null -> R.string.chat_blocked
    !allowed(WorkspaceAction.ARCHIVE) -> R.string.ws_active
    current.pathExists == false -> R.string.ws_missing
    current.protectedBranch -> R.string.ws_protected
    else -> null
  }
  when (val action = prompt) {
    null -> ModalBottomSheet(onDismissRequest = dismiss, containerColor = colors.surface,
      sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
      Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp).padding(bottom = 22.dp)) {
        Row(Modifier.padding(start = 10.dp, bottom = 12.dp), verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(12.dp)) {
          WorkspaceLabel(current, Modifier.weight(1f), detail = true)
          IconButton(onClick = dismiss) { Glyph(R.drawable.ic_close, R.string.dismiss, 18) }
        }
        val pin = if (current.pinned) WorkspaceAction.UNPIN else WorkspaceAction.PIN
        val actions = buildList {
          add(pin)
          if (current.branch != null && current.branch != "HEAD") add(WorkspaceAction.RENAME)
          add(WorkspaceAction.WORKTREE)
          add(WorkspaceAction.ARCHIVE)
          add(WorkspaceAction.DELETE)
        }
        Surface(color = colors.surfaceContainerLow, shape = RoundedCornerShape(20.dp)) {
          Column {
            for (option in actions) {
              if (option != pin) HorizontalDivider(Modifier.padding(start = 52.dp), color = colors.onSurface.copy(alpha = .08f))
              val enabled = allowed(option)
              val tint = when {
                !enabled -> colors.onSurfaceVariant.copy(alpha = .55f)
                option == WorkspaceAction.DELETE -> colors.error
                else -> colors.onSurface
              }
              Row(Modifier.fillMaxWidth().clickable(enabled = enabled) {
                if (option == pin) submit(pin) else prompt = option
              }.heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                Glyph(option.icon, size = 20, color = tint)
                Text(stringResource(option.label), color = tint)
              }
            }
          }
        }
        if (note != null) Text(stringResource(note), Modifier.padding(start = 10.dp, top = 12.dp),
          style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
      }
    }
    WorkspaceAction.RENAME -> {
      val initial = item.branch.orEmpty()
      var value by remember { mutableStateOf(TextFieldValue(initial, TextRange(0, initial.length))) }
      val name = value.text.trim()
      val valid = validBranch(name)
      val enabled = valid && name != initial && allowed(action)
      val requester = remember { FocusRequester() }
      AlertDialog(onDismissRequest = dismiss, title = { Text(stringResource(action.label)) }, text = {
        OutlinedTextField(value, { value = it }, Modifier.fillMaxWidth().focusRequester(requester), singleLine = true,
          label = { Text(stringResource(R.string.ws_branch_name)) },
          supportingText = {
            Text(when {
              !allowed(action) -> stringResource(note ?: R.string.ws_stale)
              !valid -> stringResource(R.string.ws_invalid)
              else -> name.length.toString() + " / 240"
            })
          }, isError = !valid || !allowed(action),
          keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done, autoCorrectEnabled = false),
          keyboardActions = KeyboardActions(onDone = { if (enabled) submit(action, name) }))
        LaunchedEffect(Unit) { requester.requestFocus() }
      }, confirmButton = {
        Button(onClick = { submit(action, name) }, enabled = enabled) { Text(stringResource(R.string.settings_save)) }
      }, dismissButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.cancel)) } })
    }
    else -> {
      val delete = action == WorkspaceAction.DELETE
      val create = action == WorkspaceAction.WORKTREE
      val title = if (create) R.string.ws_worktree_title else if (delete) R.string.ws_delete_title else R.string.ws_archive_title
      val body = if (create) R.string.ws_worktree_body else if (delete) R.string.ws_delete_body else R.string.ws_archive_body
      val target = if (create) item.project?.name ?: item.name else item.name
      AlertDialog(onDismissRequest = dismiss,
        icon = { Glyph(if (create) R.drawable.ic_tree else action.icon, size = 26, color = if (delete) colors.error else colors.primary) },
        title = { Text(stringResource(title)) },
        text = {
          Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (session.demo) {
              Text(target, fontWeight = FontWeight.SemiBold)
              Text(stringResource(R.string.ws_demo_confirm))
            } else Text(stringResource(body, target))
            if (!allowed(action)) Text(stringResource(note ?: R.string.ws_stale), color = colors.error)
          }
        },
        confirmButton = {
          Button(enabled = allowed(action), onClick = { submit(action) },
            colors = if (delete) ButtonDefaults.buttonColors(containerColor = colors.error, contentColor = colors.onError)
              else ButtonDefaults.buttonColors()) {
            Text(stringResource(if (create) R.string.ws_create else action.label))
          }
        },
        dismissButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.cancel)) } })
    }
  }
}
