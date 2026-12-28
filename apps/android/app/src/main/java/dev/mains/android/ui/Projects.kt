package dev.mains.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.colorResource
import androidx.compose.ui.unit.sp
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
internal fun ProjectIcon(project: Option, size: Int = 20) {
  val stored = project.icon.orEmpty().trim()
  if (stored.startsWith("emoji:") || !stored.startsWith("icon:") &&
    stored.codePoints().anyMatch { it in 0x1F000..0x1FAFF || it in 0x2600..0x27BF }) {
    Text(stored.removePrefix("emoji:"), Modifier.size(size.dp), fontSize = (size - 2).sp,
      lineHeight = size.sp, maxLines = 1)
    return
  }
  val token = stored.removePrefix("icon:").lowercase()
  val icon = when (token.substringBefore('|').trim()) {
    "heart" -> R.drawable.ic_heart
    "globe", "world" -> R.drawable.ic_world
    "earth" -> R.drawable.ic_globe
    "calendar" -> R.drawable.ic_calendar
    "notebook", "book" -> R.drawable.ic_notebook
    "compass" -> R.drawable.ic_compass
    "telescope" -> R.drawable.ic_telescope
    "gallery", "album" -> R.drawable.ic_gallery
    "image", "photo" -> R.drawable.ic_image
    "briefcase", "bag" -> R.drawable.ic_bag
    "code" -> R.drawable.ic_code
    "star" -> R.drawable.ic_star
    "mains" -> R.drawable.ic_mains
    else -> R.drawable.ic_folder
  }
  val color = when (token.substringAfter('|', "").trim()) {
    "green" -> R.color.project_green
    "red" -> R.color.project_red
    "amber", "yellow" -> R.color.project_amber
    "gray", "grey", "olive" -> R.color.project_olive
    "purple", "violet" -> R.color.project_violet
    "blue" -> R.color.project_blue
    "orange" -> R.color.project_orange
    "rose" -> R.color.project_rose
    "sky" -> R.color.project_sky
    else -> null
  }
  Glyph(icon, size = size, color = color?.let { colorResource(it) } ?: MaterialTheme.colorScheme.primary)
}

@Composable
internal fun ProjectHeading(project: Option, expanded: Boolean, enabled: Boolean, toggle: () -> Unit, start: () -> Unit) {
  val colors = MaterialTheme.colorScheme
  val toggleLabel = stringResource(if (expanded) R.string.project_collapse else R.string.project_expand, project.name)
  Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
    Row(Modifier.weight(1f).clickable(onClick = toggle, onClickLabel = toggleLabel)
      .padding(start = 6.dp, end = 4.dp).heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      ProjectIcon(project, 21)
      Text(project.name, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium,
        maxLines = 1, overflow = TextOverflow.Ellipsis)
      Glyph(if (expanded) R.drawable.ic_down else R.drawable.ic_chevron_right, size = 16, color = colors.onSurfaceVariant)
    }
    val label = stringResource(R.string.project_new, project.name)
    IconButton(onClick = start, enabled = enabled, modifier = Modifier.semantics {
      contentDescription = label
    }) { Glyph(R.drawable.ic_compose, size = 18, color = colors.onSurfaceVariant) }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ProjectPicker(
  title: Int, projects: List<Option>, current: String?, enabled: Boolean, dismiss: () -> Unit, choose: (String?) -> Unit,
) {
  val colors = MaterialTheme.colorScheme
  val atlas = title in setOf(R.string.atlas_collections, R.string.atlas_move)
  val focus = LocalFocusManager.current
  var input by remember { mutableStateOf("") }
  val query = input.trim()
  val matches = projects.filter { it.name.contains(query, ignoreCase = true) }
  ModalBottomSheet(onDismissRequest = dismiss, containerColor = colors.surface,
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
    Column(Modifier.fillMaxWidth().heightIn(max = 570.dp).padding(horizontal = 18.dp)) {
      Row(Modifier.fillMaxWidth().padding(start = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(title), Modifier.weight(1f), style = MaterialTheme.typography.titleLarge,
          fontWeight = FontWeight.SemiBold)
        IconButton(onClick = dismiss) { Glyph(R.drawable.ic_close, R.string.dismiss, 18) }
      }
      OutlinedTextField(value = input, onValueChange = { input = it }, singleLine = true,
        modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp), shape = RoundedCornerShape(18.dp),
        leadingIcon = { Glyph(R.drawable.ic_search, size = 19) },
        trailingIcon = { if (input.isNotEmpty()) IconButton(onClick = { input = "" }) {
          Glyph(R.drawable.ic_close, R.string.search_clear, 17)
        } },
        placeholder = { Text(stringResource(if (atlas) R.string.atlas_search_collection else R.string.project_search)) },
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }))
      key(query) {
        LazyColumn(Modifier.weight(1f, fill = false), contentPadding = PaddingValues(bottom = 24.dp)) {
          item {
            DestinationRow(null, current == null, enabled, when (title) {
              R.string.atlas_collections -> R.string.atlas_any_collection
              R.string.atlas_move -> R.string.atlas_no_collection
              else -> R.string.no_project
            }) { choose(null) }
            Text(stringResource(if (atlas) R.string.atlas_collections else R.string.projects), Modifier.padding(start = 13.dp, top = 23.dp, bottom = 6.dp),
              color = colors.onSurfaceVariant, style = MaterialTheme.typography.labelLarge)
          }
          items(matches, key = { it.id }) { project ->
            DestinationRow(project, project.id == current, enabled) { choose(project.id) }
          }
          if (matches.isEmpty()) item {
            Text(stringResource(if (query.isEmpty()) R.string.projects_empty else R.string.projects_no_match),
              Modifier.fillMaxWidth().padding(13.dp), style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant)
          }
        }
      }
    }
  }
}

@Composable
private fun DestinationRow(project: Option?, checked: Boolean, enabled: Boolean, emptyLabel: Int = R.string.no_project, choose: () -> Unit) {
  val colors = MaterialTheme.colorScheme
  Surface(color = if (checked) colors.primaryContainer else colors.surfaceContainerLow, shape = RoundedCornerShape(15.dp),
    modifier = Modifier.padding(vertical = 3.dp)) {
    Row(Modifier.fillMaxWidth().semantics { selected = checked }.clickable(enabled = enabled && !checked, onClick = choose)
      .heightIn(min = 54.dp).padding(horizontal = 14.dp, vertical = 10.dp),
      verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(13.dp)) {
      if (project != null) ProjectIcon(project) else Glyph(R.drawable.ic_tray, size = 20)
      Text(project?.name ?: stringResource(emptyLabel), Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
      if (checked) Glyph(R.drawable.ic_check, size = 19)
    }
  }
}

@Composable
internal fun ProjectHome(project: Option, state: ChatState, session: ChatSession) {
  val colors = MaterialTheme.colorScheme
  val workspace = state.workspace
  var options by remember { mutableStateOf<Workspace?>(null) }
  options?.let { WorkspaceOptions(it, state, session) { options = null } }
  val chats = state.directory.chats.filter { it.mode == state.mode && it.project == project.id }
  LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = 22.dp, vertical = 18.dp)) {
    item {
      Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(48.dp).background(colors.surfaceContainer, CircleShape), contentAlignment = Alignment.Center) {
          if (workspace?.worktree == true) Glyph(R.drawable.ic_tree, R.string.ws_kind, 25, colors.primary)
          else ProjectIcon(project, 25)
        }
        if (workspace != null) {
          Text(workspace.project?.name.orEmpty(), Modifier.weight(1f).padding(start = 12.dp),
            style = MaterialTheme.typography.titleMedium, color = colors.onSurfaceVariant)
          IconButton(onClick = { options = workspace }, enabled = !state.locked) {
            Glyph(R.drawable.ic_more, R.string.ws_manage)
          }
        }
      }
      Text(project.name, Modifier.padding(top = 12.dp), style = MaterialTheme.typography.headlineMedium,
        fontWeight = FontWeight.SemiBold)
      if (workspace != null) {
        Row(Modifier.padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp)) {
          Glyph(R.drawable.ic_branch, size = 17, color = colors.primary)
          Text(workspace.branchLabel(), color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
        }
      }
      Spacer(Modifier.height(22.dp))
      Text(stringResource(if (chats.isEmpty()) R.string.project_empty else R.string.recent),
        style = MaterialTheme.typography.labelLarge, color = colors.onSurfaceVariant)
    }
    items(chats, key = { it.id }) { chat ->
      Row(Modifier.fillMaxWidth().clickable(enabled = !state.locked) { session.select(chat) }
        .padding(vertical = 16.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        ProviderMark(chat.provider, 18)
        Text(chat.title.ifBlank { stringResource(R.string.untitled) }, Modifier.weight(1f),
          maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyLarge)
        if (chat.pinned) Glyph(R.drawable.ic_pin, R.string.pinned, 16, colors.onSurfaceVariant)
        Glyph(R.drawable.ic_next, size = 16, color = colors.onSurfaceVariant)
      }
    }
  }
}
