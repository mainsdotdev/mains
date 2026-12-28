package dev.mains.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.mains.android.R
import dev.mains.android.core.*

@Composable
internal fun Workspace.branchLabel() = when {
  pathExists == false -> stringResource(R.string.ws_missing)
  branch == "HEAD" -> stringResource(R.string.ws_detached)
  branch != null -> branch
  replica -> stringResource(R.string.ws_readonly)
  else -> stringResource(R.string.ws_no_branch)
}

@Composable
internal fun WorkspaceLabel(workspace: Workspace, modifier: Modifier = Modifier, detail: Boolean = false) {
  val colors = MaterialTheme.colorScheme
  val tint = if (workspace.usable) colors.primary else colors.onSurfaceVariant
  Row(modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(11.dp)) {
    when {
      workspace.replica -> Glyph(R.drawable.ic_lock, R.string.ws_readonly, 20, tint)
      workspace.worktree -> Glyph(R.drawable.ic_tree, R.string.ws_kind, 21, tint)
      else -> Glyph(R.drawable.ic_folder, size = 19, color = tint)
    }
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
      val project = workspace.project?.name
      val name = if (detail && project != null && !project.equals(workspace.name, true))
        project + " · " + workspace.name else workspace.name
      Text(name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold,
        maxLines = if (detail) 2 else 1, overflow = TextOverflow.Ellipsis)
      Row(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
        if (workspace.branch != null) Glyph(R.drawable.ic_branch, size = 14, color = colors.onSurfaceVariant)
        Text(workspace.branchLabel(), style = MaterialTheme.typography.bodySmall, maxLines = if (detail) 3 else 1,
          overflow = TextOverflow.Ellipsis, color = colors.onSurfaceVariant)
      }
    }
    if (workspace.pinned) Glyph(R.drawable.ic_pin, R.string.pinned, 14, tint)
  }
}

@Composable
internal fun WorkspaceRow(
  item: Workspace, state: ChatState, open: () -> Unit, manage: () -> Unit,
) {
  val colors = MaterialTheme.colorScheme
  val label = stringResource(R.string.ws_options, item.name)
  val canOpen = !state.locked && state.online && item.usable && state.directory.spaces.isNotEmpty()
  val canManage = !state.locked && !item.replica
  Surface(color = if (state.workspaceId == item.id) colors.surfaceContainer else androidx.compose.ui.graphics.Color.Transparent,
    shape = RoundedCornerShape(15.dp)) {
    Row(Modifier.fillMaxWidth().padding(start = 10.dp), verticalAlignment = Alignment.CenterVertically) {
      WorkspaceLabel(item, Modifier.weight(1f).combinedClickable(enabled = canOpen || canManage,
        onClick = { if (canOpen) open() else manage() }, onLongClickLabel = label,
        onLongClick = if (canManage) manage else null).padding(vertical = 10.dp))
      if (!item.replica) IconButton(onClick = manage, enabled = canManage,
        modifier = Modifier.semantics { contentDescription = label }) { Glyph(R.drawable.ic_more, size = 18) }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WorkspacePicker(state: ChatState, session: ChatSession, dismiss: () -> Unit) {
  val focus = LocalFocusManager.current
  val colors = MaterialTheme.colorScheme
  var query by remember { mutableStateOf("") }
  val items = state.directory.workspaceList.filter { !it.replica && it.matches(query.trim()) }
  ModalBottomSheet(onDismissRequest = dismiss, containerColor = colors.surface,
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
    Column(Modifier.fillMaxWidth().heightIn(max = 580.dp).padding(horizontal = 18.dp)) {
      Row(Modifier.fillMaxWidth().padding(start = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.choose_workspace), Modifier.weight(1f), style = MaterialTheme.typography.titleLarge,
          fontWeight = FontWeight.SemiBold)
        IconButton(onClick = dismiss) { Glyph(R.drawable.ic_close, R.string.dismiss, 18) }
      }
      OutlinedTextField(query, { query = it }, singleLine = true,
        modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp), shape = RoundedCornerShape(18.dp),
        leadingIcon = { Glyph(R.drawable.ic_search, size = 19) },
        trailingIcon = { if (query.isNotEmpty()) IconButton(onClick = { query = "" }) {
          Glyph(R.drawable.ic_close, R.string.search_clear, 17)
        } },
        placeholder = { Text(stringResource(R.string.ws_search), maxLines = 1, overflow = TextOverflow.Ellipsis) },
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }))
      key(query) {
        LazyColumn(Modifier.weight(1f, fill = false), contentPadding = PaddingValues(bottom = 22.dp)) {
          if (items.isEmpty()) item {
            Text(stringResource(if (query.isBlank()) R.string.empty_workspace else R.string.no_results),
              Modifier.padding(12.dp), color = colors.onSurfaceVariant)
          }
          items(items, key = { it.id }) { row ->
            val checked = state.workspaceId == row.id
            Surface(color = if (checked) colors.primaryContainer else colors.surfaceContainerLow,
              modifier = Modifier.padding(vertical = 3.dp), shape = RoundedCornerShape(16.dp)) {
              Row(Modifier.fillMaxWidth().semantics { selected = checked }
                .clickable(enabled = state.online && !state.locked && row.usable && state.target != null) {
                  state.target?.let { session.target(it.copy(project = row.id)) }
                  dismiss()
                }.padding(horizontal = 14.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                WorkspaceLabel(row, Modifier.weight(1f), detail = true)
                if (checked) Glyph(R.drawable.ic_check, size = 18)
              }
            }
          }
        }
      }
    }
  }
}
