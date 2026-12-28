package dev.mains.android.ui

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.mains.android.R
import dev.mains.android.core.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AtlasTags(state: ChatState, session: ChatSession, entry: AtlasEntry?, dismiss: () -> Unit, choose: (AtlasTag) -> Unit) {
  var original by remember { mutableStateOf<AtlasTagSelection?>(null) }
  var selection by remember { mutableStateOf(emptyList<AtlasTag>()) }
  var input by remember { mutableStateOf("") }
  var page by remember { mutableIntStateOf(1) }
  var request by remember { mutableStateOf<String?>(null) }
  var reload by remember { mutableIntStateOf(0) }
  val edit = entry != null
  val colors = MaterialTheme.colorScheme
  val source = original
  val confirmed = request != null && state.atlasConfirmed == request
  LaunchedEffect(confirmed) { if (confirmed) dismiss() }
  val busy = state.atlasChange != null
  val conflict = request != null && !busy && !confirmed
  val unavailable = !state.online || busy
  fun search(value: String) { input = value; page = 1 }
  fun selected(tag: AtlasTag) = selection.any { it.canonical == tag.canonical || it.id == tag.id }
  fun toggle(tag: AtlasTag) {
    if (!edit) { choose(tag); dismiss(); return }
    if (selected(tag)) selection = selection.filterNot { it.canonical == tag.canonical || it.id == tag.id }
    else if (selection.size < 30) { selection = selection + tag; search("") }
  }
  ModalBottomSheet(onDismissRequest = dismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    containerColor = colors.surface) {
    Column(Modifier.fillMaxWidth().fillMaxHeight(.86f).padding(horizontal = 20.dp).imePadding()) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
          Text(stringResource(if (edit) R.string.atlas_edit_tags else R.string.atlas_tags),
            style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
          if (entry != null) Text(entry.title, style = MaterialTheme.typography.bodySmall,
            maxLines = 1, overflow = TextOverflow.Ellipsis, color = colors.onSurfaceVariant)
        }
        IconButton(onClick = dismiss) { Glyph(R.drawable.ic_close, R.string.dismiss, 18) }
      }
      if (!state.online) Text(stringResource(state.link.label))
      if (edit && source == null && state.online) key(state.atlasConnection, reload) {
        AtlasLoad(load = { session.atlasReader(state).itemTags(requireNotNull(entry?.savedId)) }) {
          LaunchedEffect(it) { original = it; selection = it.tags }
        }
      }
      if (source != null && source.tags.size > 30) {
        Text(stringResource(R.string.atlas_tags_large))
      } else if (!edit || source != null) {
        if (source != null) {
          if (conflict || busy) AtlasStatus(state, session)
          if (conflict) Text(stringResource(R.string.atlas_tag_conflict), style = MaterialTheme.typography.bodySmall,
            color = colors.error)
          Row(verticalAlignment = Alignment.CenterVertically) {
            Text(selection.size.toString() + " / 30", Modifier.weight(1f), color = colors.onSurfaceVariant)
            TextButton(enabled = !unavailable, onClick = {
              original = null; request = null; reload++; search(""); session.dismissAtlasNotice()
            }) { Text(stringResource(R.string.atlas_reload)) }
            Button(enabled = !unavailable && !conflict && selection.toSet() != source.tags.toSet() &&
              selection.all { it.id.length in 1..64 }, onClick = {
              val change = AtlasChange.tags(state.directory.account, source, selection)
              if (session.changeAtlas(change)) request = change.id
            }) { Text(stringResource(R.string.settings_save)) }
          }
          Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(7.dp)) {
            selection.forEach { tag ->
              InputChip(true, { toggle(tag) }, { Text(tag.name) }, enabled = !busy,
                trailingIcon = { Glyph(R.drawable.ic_close, size = 14) })
            }
          }
        }
        Spacer(Modifier.height(8.dp))
        AtlasSearch(input, if (edit) R.string.atlas_tag_input else R.string.atlas_search_tags) {
          if (it.length <= 64) search(it)
        }
        val normalized = normalizeTag(input)
        if (edit && (selection.size >= 30 || normalized == null && input.isNotEmpty() || input.length == 64))
          Text(stringResource(R.string.atlas_tag_limit), color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        if (state.online || !edit && state.link == Link.OFFLINE) key(input, page, state.link, state.atlasConnection, state.atlasRevision, reload) {
          AtlasLoad(load = {
            if (input.isNotBlank()) delay(240)
            session.atlasReader(state).tags(input, page)
          }) { result ->
            val create = if (edit && normalized != null) AtlasTag(normalized, normalized).takeUnless { tag ->
              selected(tag) || result.items.any { it.canonical == tag.canonical || it.id == tag.id }
            } else null
            LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(vertical = 10.dp)) {
              if (create != null) item {
                TextButton(onClick = { toggle(create) }, enabled = !unavailable && selection.size < 30) {
                  Glyph(R.drawable.ic_plus, size = 16)
                  Spacer(Modifier.width(8.dp))
                  Text(stringResource(R.string.atlas_create_tag, create.name))
                }
              }
              if (result.items.isEmpty() && create == null) item {
                Text(stringResource(R.string.atlas_no_tags), Modifier.padding(12.dp))
              }
              items(result.items, key = { it.id }) { tag ->
                val checked = selected(tag)
                val enabled = !edit || !busy && (checked || selection.size < 30 && tag.id.length <= 64)
                Row(Modifier.fillMaxWidth().clickable(enabled) { toggle(tag) }.heightIn(min = 54.dp).padding(horizontal = 10.dp),
                  verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                  Glyph(R.drawable.ic_tag, size = 18, color = colors.onSurfaceVariant)
                  Text(tag.name, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
                  if (edit) Checkbox(checked, null, enabled = enabled)
                }
              }
            }
            if (page > 1 || result.next) PageControls(page - 1, result.next) { page = it + 1 }
          }
        }
      }
    }
  }
}

@Composable
internal fun AtlasBookmark(state: ChatState, session: ChatSession, initial: String?, dismiss: () -> Unit) {
  var input by remember { mutableStateOf("") }
  var project by remember { mutableStateOf(initial) }
  var picking by remember { mutableStateOf(false) }
  var request by remember { mutableStateOf<String?>(null) }
  val projects = state.directory.collections
  LaunchedEffect(state.atlasConfirmed) { if (request != null && request == state.atlasConfirmed) dismiss() }
  AlertDialog(onDismissRequest = dismiss, title = { Text(stringResource(R.string.atlas_add_link)) },
    text = {
      Column(Modifier.verticalScroll(rememberScrollState())) {
        if (request != null) AtlasStatus(state, session)
        OutlinedTextField(input, { if (it.length <= 4096) input = it }, singleLine = true,
          label = { Text(stringResource(R.string.atlas_url)) }, placeholder = { Text("https://") })
        TextButton(onClick = { picking = true }) {
          Glyph(R.drawable.ic_folder, size = 17)
          Spacer(Modifier.width(8.dp))
          Text(projects.find { it.id == project }?.name ?: stringResource(R.string.atlas_no_collection))
        }
      }
    }, confirmButton = {
      Button(onClick = {
        val change = AtlasChange.bookmark(state.directory.account, input, project)
        if (session.changeAtlas(change)) request = change.id
      }, enabled = state.canOrganize && Markdown.webLink(input.trim()) != null &&
        (project == null || projects.any { it.id == project })) { Text(stringResource(R.string.settings_save)) }
    }, dismissButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.cancel)) } })
  if (picking) ProjectPicker(R.string.atlas_move, projects, project, true, { picking = false }) {
    project = it; picking = false
  }
}
