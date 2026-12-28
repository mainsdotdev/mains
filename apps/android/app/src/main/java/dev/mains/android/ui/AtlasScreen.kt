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
import android.text.format.Formatter
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

internal val ChatState.canOrganize get() = online && atlasChange == null

@Composable
internal fun AtlasStatus(state: ChatState, session: ChatSession) {
  val change = state.atlasChange
  val notice = state.atlasNotice
  val label = when {
    change?.uncertain == true -> R.string.atlas_uncertain
    change != null -> R.string.atlas_saving
    notice == AtlasNotice.REFUSED -> R.string.atlas_refused
    notice == AtlasNotice.UNSUPPORTED -> R.string.atlas_unsupported
    notice == AtlasNotice.SAVED -> R.string.atlas_saved_to
    notice == AtlasNotice.UPDATED -> R.string.atlas_updated
    else -> return
  }
  if (notice == AtlasNotice.UPDATED || notice == AtlasNotice.SAVED) {
    val context = LocalContext.current
    LaunchedEffect(state.atlasConfirmed) {
      android.widget.Toast.makeText(context, label, android.widget.Toast.LENGTH_SHORT).show()
      session.dismissAtlasNotice()
    }
    return
  }
  if (change?.uncertain == false) {
    var visible by remember(change) { mutableStateOf(false) }
    LaunchedEffect(change) { delay(500); visible = true }
    if (!visible) return
  }
  Surface(color = if (notice == AtlasNotice.REFUSED) MaterialTheme.colorScheme.errorContainer
    else MaterialTheme.colorScheme.surfaceContainerHigh) {
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 6.dp).heightIn(min = 42.dp),
      verticalAlignment = Alignment.CenterVertically) {
      Text(stringResource(label), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
      if (change?.uncertain == true) TextButton(onClick = session::checkAtlas, enabled = state.online) {
        Text(stringResource(R.string.chat_check))
      } else if (change == null) IconButton(onClick = session::dismissAtlasNotice) {
        Glyph(R.drawable.ic_close, R.string.dismiss, 16)
      }
    }
  }
}

@Composable
internal fun <T : Any> AtlasLoad(
  offlineError: Int = R.string.atlas_error,
  load: suspend () -> T, content: @Composable (T) -> Unit,
) {
  var retry by remember { mutableIntStateOf(0) }
  val result by produceState<Result<T>?>(null, retry) {
    value = null
    value = try { Result.success(load()) } catch (cancel: CancellationException) { throw cancel }
      catch (error: Exception) { Result.failure(error) }
  }
  val loaded = result?.getOrNull()
  if (loaded != null) content(loaded)
  else Box(Modifier.fillMaxWidth().heightIn(min = 144.dp).padding(22.dp), contentAlignment = Alignment.Center) {
    if (result == null) CircularProgressIndicator()
    else Column(horizontalAlignment = Alignment.CenterHorizontally) {
      Text(stringResource(if (result?.exceptionOrNull() is AtlasUnsupported) R.string.atlas_unsupported else offlineError))
      TextButton(onClick = { retry++ }) { Text(stringResource(R.string.read_again)) }
    }
  }
}

@Composable
internal fun AtlasSearch(value: String, hint: Int, update: (String) -> Unit) {
  val focus = LocalFocusManager.current
  val colors = MaterialTheme.colorScheme
  OutlinedTextField(value, update, Modifier.fillMaxWidth(), singleLine = true, shape = RoundedCornerShape(28.dp),
    leadingIcon = { Glyph(R.drawable.ic_search, size = 20) },
    placeholder = { Text(stringResource(hint), maxLines = 1, overflow = TextOverflow.Ellipsis) },
    trailingIcon = { if (value.isNotEmpty()) IconButton(onClick = { update("") }) {
      Glyph(R.drawable.ic_close, R.string.search_clear, 17)
    } },
    colors = OutlinedTextFieldDefaults.colors(unfocusedBorderColor = colors.onSurface.copy(.12f),
      unfocusedContainerColor = chromeFill(), focusedContainerColor = colors.surfaceContainerLow),
    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search), keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }))
}

private val kinds = mapOf("all" to R.string.atlas_all, "file" to R.string.atlas_file, "image" to R.string.atlas_image,
  "page" to R.string.atlas_page, "bookmark" to R.string.atlas_bookmark)
private val scopes = mapOf("all" to R.string.atlas_all, "favorites" to R.string.atlas_favorites, "saved" to R.string.atlas_saved,
  "generated" to R.string.atlas_generated, "uploads" to R.string.atlas_uploads)

@Composable
private fun AtlasMenu(label: Int, selected: String, choices: Map<String, Int>, choose: (String) -> Unit) {
  var expanded by remember { mutableStateOf(false) }
  Box {
    FilterChip(selected != "all", { expanded = true }, shape = RoundedCornerShape(50),
      label = { Text(stringResource(if (selected == "all") label else choices.getValue(selected))) },
      trailingIcon = { Glyph(R.drawable.ic_down, size = 14) })
    MainsMenu(expanded, { expanded = false }) {
      choices.forEach { (key, name) ->
        DropdownMenuItem(text = { Text(stringResource(name)) }, trailingIcon = { if (key == selected) Glyph(R.drawable.ic_check, size = 16) },
          onClick = { expanded = false; choose(key) })
      }
    }
  }
}

@Composable
internal fun AtlasScreen(state: ChatState, session: ChatSession, close: () -> Unit) {
  var query by remember { mutableStateOf(AtlasQuery()) }
  var refresh by remember { mutableIntStateOf(0) }
  var projects by remember { mutableStateOf(false) }
  var tagFilter by remember { mutableStateOf(false) }
  var adding by remember { mutableStateOf(false) }
  var moving by remember { mutableStateOf<AtlasEntry?>(null) }
  var editing by remember { mutableStateOf<AtlasEntry?>(null) }
  var detail by remember { mutableStateOf<AtlasEntry?>(null) }
  var embedded by remember { mutableStateOf<AtlasRef?>(null) }
  val back = { if (embedded != null) embedded = null else if (detail != null) detail = null else close() }
  val account = state.directory.account
  val collections = state.directory.collections
  val selected = detail
  val colors = MaterialTheme.colorScheme
  val list = rememberLazyListState()
  val visible = selected == null
  val filtered = query.copy(page = 1) != AtlasQuery()
  fun filter(value: AtlasQuery) { query = value.copy(page = 1) }

  Dialog(onDismissRequest = back, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
    val focus = LocalFocusManager.current
    LaunchedEffect(tagFilter, editing, moving, adding, projects, detail) {
      if (tagFilter || editing != null || moving != null || adding || projects || detail != null) focus.clearFocus()
    }
    val window = (LocalView.current.parent as? DialogWindowProvider)?.window
    val light = !isSystemInDarkTheme()
    LaunchedEffect(window, light) {
      if (window != null) WindowCompat.getInsetsController(window, window.decorView).apply {
        isAppearanceLightStatusBars = light
        isAppearanceLightNavigationBars = light
      }
    }
    Surface(Modifier.fillMaxSize()) {
      Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding(), horizontalAlignment = Alignment.CenterHorizontally) {
        Row(Modifier.widthIn(max = 780.dp).fillMaxWidth().padding(horizontal = 14.dp, vertical = 6.dp),
          verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          RoundAction(R.drawable.ic_chevron_back, R.string.nav_back, back)
          Text(if (embedded != null) stringResource(R.string.atlas_open_file) else selected?.title ?: stringResource(R.string.atlas_title),
            Modifier.weight(1f), style = wideTitle(if (visible) 23 else 17),
            maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.SemiBold)
          Surface(shape = RoundedCornerShape(24.dp), color = chromeFill(), contentColor = colors.onSurface,
            border = chromeBorder()) {
            Row {
              if (visible) IconButton(onClick = { adding = true }, enabled = state.canOrganize) {
                Glyph(R.drawable.ic_plus, R.string.atlas_add_link)
              }
              IconButton(onClick = { refresh++ }, enabled = state.online) { Glyph(R.drawable.ic_refresh, R.string.refresh, 19) }
            }
          }
        }
        AtlasStatus(state, session)
        if (!state.online) Text(stringResource(if (state.link == Link.OFFLINE) R.string.atlas_offline else state.link.label),
          style = MaterialTheme.typography.labelMedium, color = colors.onSurfaceVariant, modifier = Modifier.padding(8.dp))
        Column(Modifier.widthIn(max = 780.dp).fillMaxSize()) {
          if (visible) {
            Column(Modifier.padding(horizontal = 16.dp)) {
              AtlasSearch(query.text, R.string.atlas_search) { if (it.scalarCount() <= 512) filter(query.copy(text = it)) }
              Row(Modifier.horizontalScroll(rememberScrollState()).padding(vertical = 5.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                val starred = query.scope == "favorites"
                FilterChip(starred, { filter(query.copy(scope = if (starred) "all" else "favorites")) },
                  shape = RoundedCornerShape(50), label = { Text(stringResource(R.string.atlas_favorites)) },
                  leadingIcon = { Glyph(if (starred) R.drawable.ic_star_filled else R.drawable.ic_star, size = 16) })
                FilterChip(query.tag != null, { if (query.tag != null) filter(query.copy(tag = null)) else tagFilter = true },
                  shape = RoundedCornerShape(50), label = { Text(query.tag?.name ?: stringResource(R.string.atlas_tags), maxLines = 1) },
                  leadingIcon = { Glyph(if (query.tag == null) R.drawable.ic_tag else R.drawable.ic_close, size = 16) },
                  enabled = state.online || state.link == Link.OFFLINE || query.tag != null)
                FilterChip(query.collection != null, { projects = true }, shape = RoundedCornerShape(50),
                  label = { Text(collections.find { it.id == query.collection }?.name ?: stringResource(R.string.atlas_collections),
                    maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 180.dp)) },
                  leadingIcon = { Glyph(R.drawable.ic_folder, size = 16) })
                AtlasMenu(R.string.atlas_type, query.kind, kinds) { filter(query.copy(kind = it)) }
                AtlasMenu(R.string.atlas_source, if (starred) "all" else query.scope, scopes - "favorites") {
                  filter(query.copy(scope = it))
                }
              }
              if (filtered) TextButton(onClick = { filter(AtlasQuery()) }) { Text(stringResource(R.string.atlas_clear)) }
            }
            HorizontalDivider(color = colors.outlineVariant.copy(.45f))
            LaunchedEffect(query) { list.scrollToItem(0) }
            if (state.online || state.link == Link.OFFLINE) key(query, refresh, state.atlasRevision, state.atlasConnection, state.link) {
              AtlasLoad(load = {
                delay(if (query.text.isEmpty()) 70 else 260)
                session.atlasReader(state).library(query, collections)
              }) { page ->
                if (state.online && !session.demo && query == AtlasQuery()) {
                  // Warm the independent favorites projection, including saved items beyond page one.
                  LaunchedEffect(page) {
                    try { session.atlasReader(state).library(AtlasQuery(scope = "favorites"), collections) }
                    catch (cancel: CancellationException) { throw cancel }
                    catch (_: Exception) { /* The foreground page is still usable. */ }
                  }
                }
                if (page.items.isEmpty()) {
                  Column(Modifier.fillMaxWidth().padding(28.dp), horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Glyph(R.drawable.ic_atlas, size = 36, color = colors.onSurfaceVariant)
                    Text(stringResource(if (filtered) R.string.atlas_no_results else R.string.atlas_empty),
                      style = MaterialTheme.typography.titleMedium)
                    if (!filtered) Text(stringResource(R.string.atlas_empty_hint), color = colors.onSurfaceVariant)
                  }
                }
                val days = remember(page) { page.items.groupBy {
                  runCatching { Instant.parse(it.date).atZone(ZoneId.systemDefault()).toLocalDate() }.getOrNull()
                } }
                LazyColumn(Modifier.weight(1f), state = list, contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                  verticalArrangement = Arrangement.spacedBy(9.dp)) {
                  days.forEach { (day, rows) ->
                    item { DayLabel(day) }
                    items(rows, key = { it.key }) { row ->
                      LibraryRow(row, state, session, { focus.clearFocus(); detail = row }, { moving = row }, { editing = row }) {
                        filter(query.copy(tag = it))
                      }
                    }
                  }
                }
                if (page.page > 1 || page.next) PageControls(page.page - 1, page.next) { query = query.copy(page = it + 1) }
              }
            }
          } else key(selected.key, refresh) {
            AtlasDetail(selected, embedded, state, session) { embedded = it }
          }
        }
      }
    }
    if (projects || moving != null) {
      val item = moving
      val dismiss = { projects = false; moving = null }
      ProjectPicker(if (item == null) R.string.atlas_collections else R.string.atlas_move, collections,
        if (item == null) query.collection else item.savedCollection, item == null || state.canOrganize, dismiss) {
        if (item == null) filter(query.copy(collection = it)) else session.changeAtlas(AtlasChange.move(account, item, it))
        dismiss()
      }
    }
    if (tagFilter || editing != null) AtlasTags(state, session, editing, { tagFilter = false; editing = null }) {
      filter(query.copy(tag = it))
    }
    if (adding) AtlasBookmark(state, session, query.collection) { adding = false }
  }
}

@Composable
private fun DayLabel(day: LocalDate?) {
  val label = when (day) {
    null -> stringResource(R.string.atlas_older)
    LocalDate.now() -> stringResource(R.string.atlas_today)
    LocalDate.now().minusDays(1) -> stringResource(R.string.atlas_yesterday)
    else -> day.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
  }
  Text(label, Modifier.padding(start = 4.dp, top = 9.dp, bottom = 2.dp), style = MaterialTheme.typography.labelLarge,
    color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
private fun LibraryRow(row: AtlasEntry, state: ChatState, session: ChatSession, open: () -> Unit, move: () -> Unit,
                       edit: () -> Unit, tag: (AtlasTag) -> Unit) {
  val colors = MaterialTheme.colorScheme
  var menu by remember { mutableStateOf(false) }
  val account = state.directory.account
  val collection = state.directory.collections.find { it.id == (if (row.savedId == null) row.collection else row.savedCollection) }
  val info = when (row.kind) {
    "bookmark" -> row.url?.toHttpUrlOrNull()?.host
    "page" -> row.preview?.trim()?.takeIf { it.isNotEmpty() }
    else -> listOfNotNull((row.fileName ?: row.title).substringAfterLast('.', "").uppercase().takeIf { it.length in 1..10 },
      row.size?.let { Formatter.formatShortFileSize(LocalContext.current, it) }).joinToString(" · ")
  }
  Surface(shape = RoundedCornerShape(18.dp), color = colors.surfaceContainerLow) {
    Column(Modifier.fillMaxWidth().clickable(onClick = open).padding(top = 12.dp, bottom = 10.dp, start = 12.dp, end = 4.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        AtlasTile(row, session, state)
        Column(Modifier.weight(1f).padding(start = 12.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
          Text(row.title.ifEmpty { stringResource(R.string.untitled) }, style = MaterialTheme.typography.titleSmall,
            maxLines = 2, overflow = TextOverflow.Ellipsis)
          if (!info.isNullOrBlank()) Text(info, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant,
            maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        if (row.savedId != null) {
          IconButton(onClick = { session.changeAtlas(AtlasChange.favorite(account, row)) }, enabled = state.canOrganize) {
            Glyph(if (row.favorite) R.drawable.ic_star_filled else R.drawable.ic_star,
              if (row.favorite) R.string.atlas_unfavorite else R.string.atlas_favorite,
              20, if (row.favorite) Color(0xffe3a22d) else colors.onSurfaceVariant)
          }
          Box {
            IconButton(onClick = { menu = true }, enabled = state.canOrganize) {
              Glyph(R.drawable.ic_more, R.string.atlas_options, 19)
            }
            MainsMenu(menu, { menu = false }) {
              DropdownMenuItem(text = { Text(stringResource(R.string.atlas_edit_tags)) },
                leadingIcon = { Glyph(R.drawable.ic_tag, size = 18) }, onClick = { menu = false; edit() })
              DropdownMenuItem(text = { Text(stringResource(R.string.atlas_move)) },
                leadingIcon = { Glyph(R.drawable.ic_folder, size = 18) }, onClick = { menu = false; move() })
            }
          }
        } else IconButton(onClick = open) { Glyph(R.drawable.ic_next, R.string.atlas_open_file, 17) }
      }
      if (collection != null || row.tags.isNotEmpty()) {
        Row(Modifier.padding(start = 3.dp, top = 6.dp).horizontalScroll(rememberScrollState()),
          verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
          if (collection != null) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
            ProjectIcon(collection, 14)
            Text(collection.name, style = MaterialTheme.typography.labelSmall, color = colors.onSurfaceVariant)
          }
          row.tags.forEach { value ->
            Text("#" + value.name, Modifier.clickable { tag(value) }.padding(vertical = 6.dp),
              style = MaterialTheme.typography.labelMedium, color = colors.primary)
          }
        }
      }
    }
  }
}
