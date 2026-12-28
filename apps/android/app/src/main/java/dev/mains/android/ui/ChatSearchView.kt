package dev.mains.android.ui

import android.text.format.DateUtils
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.mains.android.R
import dev.mains.android.core.*

@Composable
private fun marked(text: String, query: String) = buildAnnotatedString {
  append(text)
  if (query.isEmpty()) return@buildAnnotatedString
  val colors = MaterialTheme.colorScheme
  val accent = SpanStyle(color = colors.onPrimaryContainer, background = colors.primaryContainer, fontWeight = FontWeight.Bold)
  var at = text.indexOf(query, ignoreCase = true)
  while (at >= 0) {
    addStyle(accent, at, at + query.length)
    at = text.indexOf(query, at + query.length, true)
  }
}

@Composable
private fun ResultHeading(text: Int) {
  Text(stringResource(text), Modifier.padding(start = 10.dp, top = 18.dp, bottom = 6.dp),
    style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
internal fun ChatSearchView(state: ChatState, session: ChatSession, mode: Mode, back: () -> Unit, close: () -> Unit) {
  val search = state.search
  val query = search.query
  val colors = MaterialTheme.colorScheme
  var input by remember { mutableStateOf(query) }
  val requester = remember { FocusRequester() }
  val focus = LocalFocusManager.current
  var opening by remember { mutableStateOf<String?>(null) }
  BackHandler { back() }
  LaunchedEffect(Unit) { requester.requestFocus() }
  LaunchedEffect(state.selection, query, opening) {
    if (opening != null && state.selectedId == opening && query.isEmpty()) close()
  }

  Column(Modifier.fillMaxSize().padding(horizontal = 12.dp)) {
    Row(Modifier.fillMaxWidth().padding(top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
      RoundAction(R.drawable.ic_chevron_back, R.string.search_back, back)
      Spacer(Modifier.width(12.dp))
      Text(stringResource(R.string.search_open), Modifier.weight(1f),
        style = wideTitle(19))
    }
    Surface(shape = RoundedCornerShape(26.dp), color = chromeFill(), border = chromeBorder()) {
      Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.heightIn(min = 50.dp)) {
        Spacer(Modifier.width(14.dp))
        Glyph(R.drawable.ic_search, size = 19, color = colors.onSurfaceVariant)
        BasicTextField(input, {
          input = it.take(200).trimEnd { c -> c.isHighSurrogate() }
          opening = null
          session.search(input)
        }, Modifier.weight(1f).focusRequester(requester).padding(horizontal = 10.dp, vertical = 13.dp),
          singleLine = true, textStyle = MaterialTheme.typography.bodyLarge.copy(color = colors.onSurface),
          keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
          keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }),
          cursorBrush = SolidColor(colors.primary), decorationBox = { field ->
            if (input.isEmpty()) Text(stringResource(R.string.search_chats), color = colors.onSurfaceVariant)
            field()
          })
        if (input.isNotEmpty()) IconButton(onClick = {
          input = ""
          opening = null
          session.search("")
          requester.requestFocus()
        }) { Glyph(R.drawable.ic_close, R.string.search_clear, 18) }
      }
    }
    if (search.loading) LinearProgressIndicator(Modifier.fillMaxWidth().padding(top = 6.dp))
    if (search.saved || !state.online) Text(stringResource(R.string.search_local_hint),
      Modifier.padding(horizontal = 10.dp, vertical = 9.dp), style = MaterialTheme.typography.bodySmall,
      color = colors.onSurfaceVariant)
    val workspaces = state.directory.workspaceList.filter { query.isNotBlank() && it.matches(query) }
    val projects = if (query.isEmpty() || mode == Mode.CODE || !state.online) emptyList()
      else state.directory.collections.filter { it.name.contains(query, true) }
    val recent = if (query.isEmpty()) state.directory.chats.take(8) else emptyList()
    key(query) {
      LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 18.dp)) {
        if (query.isBlank()) {
          item {
            Text(stringResource(R.string.search_hint), Modifier.padding(start = 10.dp, end = 10.dp, top = 15.dp),
              style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant)
            if (recent.isNotEmpty()) ResultHeading(R.string.recent)
          }
          items(recent, key = { "recent:" + it.id }) { chat ->
            Row(Modifier.fillMaxWidth().clickable(enabled = !state.locked) { session.select(chat); close() }
              .padding(horizontal = 10.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(10.dp)) {
              ProviderMark(chat.provider, 17)
              Text(chat.title.ifBlank { stringResource(R.string.untitled) }, style = MaterialTheme.typography.bodyMedium,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
          }
        } else if (!search.loading && !search.failed && search.items.isEmpty() && workspaces.isEmpty() && projects.isEmpty()) {
          item { Text(stringResource(R.string.no_results), Modifier.padding(14.dp), color = colors.onSurfaceVariant) }
        }
        if (projects.isNotEmpty()) item { ResultHeading(R.string.projects) }
        items(projects, key = { "project:" + it.id }) { project ->
          Row(Modifier.fillMaxWidth().clickable(enabled = !state.locked && state.directory.spaces.any { it.supports(mode) }) {
            session.composeInProject(mode, project.id)
            close()
          }.padding(horizontal = 10.dp, vertical = 14.dp), horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically) {
            ProjectIcon(project, 18)
            Text(marked(project.name, query), Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
            Glyph(R.drawable.ic_next, size = 15, color = colors.onSurfaceVariant)
          }
        }
        if (search.items.isNotEmpty()) item {
          ResultHeading(if (search.saved) R.string.search_saved else R.string.search_chats_heading)
        }
        items(search.items, key = { "hit:" + it.id }) { hit ->
          Surface(shape = RoundedCornerShape(15.dp), color = colors.surface) {
            Row(Modifier.fillMaxWidth().clickable(enabled = !state.locked && search.opening == null) {
              opening = hit.id
              focus.clearFocus()
              session.openHit(hit)
            }.padding(horizontal = 10.dp, vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
              Box(Modifier.padding(top = 2.dp)) {
                if (search.opening == hit.id) CircularProgressIndicator(Modifier.size(17.dp), strokeWidth = 2.dp)
                else ProviderMark(hit.provider, 17)
              }
              Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(marked(hit.title.ifBlank { stringResource(R.string.untitled) }, query),
                  style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                val age = if (hit.updated > 0) DateUtils.getRelativeTimeSpanString(hit.updated, System.currentTimeMillis(),
                  DateUtils.MINUTE_IN_MILLIS, DateUtils.FORMAT_ABBREV_RELATIVE).toString() else null
                Text(listOfNotNull(hit.context, stringResource(hit.mode.label), age).joinToString(" · "),
                  style = MaterialTheme.typography.labelSmall, color = colors.onSurfaceVariant,
                  maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (!hit.snippet.isNullOrBlank()) {
                  val excerpt = remember(hit.snippet, query) {
                    val plain = Markdown.excerpt(hit.snippet)
                    if (!plain.contains(query, true) && hit.snippet.contains(query, true)) hit.snippet else plain
                  }
                  Text(marked(excerpt, query), style = MaterialTheme.typography.bodySmall, maxLines = 3,
                    overflow = TextOverflow.Ellipsis, color = colors.onSurfaceVariant)
                }
              }
            }
          }
          HorizontalDivider(Modifier.padding(start = 37.dp), color = colors.onSurface.copy(alpha = .08f))
        }
        if (search.failed) item {
          Text(stringResource(R.string.search_failed), Modifier.padding(horizontal = 10.dp), color = colors.error)
        }
        if (search.next != null || search.failed) item {
          TextButton(onClick = { session.search(query, search.next != null) },
            enabled = !search.loading && search.opening == null, modifier = Modifier.fillMaxWidth()) {
            Text(stringResource(if (search.failed) R.string.search_try else R.string.search_more))
          }
        }
        if (workspaces.isNotEmpty()) item { ResultHeading(R.string.search_workspaces) }
        items(workspaces, key = { "workspace:" + it.id }) { workspace ->
          Row(Modifier.fillMaxWidth().clickable(enabled = state.online && !state.locked && workspace.usable &&
            state.directory.spaces.isNotEmpty()) {
            session.composeInWorkspace(workspace.id)
            close()
          }.padding(horizontal = 10.dp, vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Glyph(if (workspace.worktree) R.drawable.ic_tree else R.drawable.ic_folder, size = 18)
            Column {
              Text(marked(workspace.name, query), style = MaterialTheme.typography.titleSmall)
              val label = listOfNotNull(workspace.project?.name?.takeUnless { it.equals(workspace.name, true) },
                if (workspace.replica && workspace.branch != null) stringResource(R.string.ws_readonly) else null,
                workspace.branchLabel()).joinToString(" · ")
              Text(marked(label, query), style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
            }
          }
        }
      }
    }
  }
}

@Composable
internal fun MatchBar(state: ChatState, session: ChatSession) {
  val match = state.match ?: return
  Surface(color = MaterialTheme.colorScheme.surfaceContainer, shape = RoundedCornerShape(20.dp),
    modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp)) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 6.dp),
      verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
      Glyph(R.drawable.ic_search, size = 18)
      Column(Modifier.weight(1f)) {
        val label = when {
          state.history.revision <= 1 && !state.reading && state.messages.none { match.matches(it) } -> R.string.search_moved
          match.saved -> R.string.search_saved
          else -> R.string.search_match
        }
        Text(stringResource(label), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(match.query, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleSmall)
      }
      TextButton(onClick = session::latest, enabled = state.online && !state.history.paging) { Text(stringResource(R.string.search_latest)) }
    }
  }
}
