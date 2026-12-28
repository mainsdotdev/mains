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
import android.graphics.BitmapFactory
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalUriHandler
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal val LocalAtlasFile = compositionLocalOf<((AtlasRef) -> Unit)?> { null }

@Composable
private fun AtlasPicture(
  ref: AtlasRef, session: ChatSession, state: ChatState, modifier: Modifier,
  page: AtlasPage? = null, cover: Boolean = false, fallback: @Composable () -> Unit = {},
) {
  val bitmap by produceState<android.graphics.Bitmap?>(null, ref, page?.version, state.atlasConnection, state.link, state.atlasRevision) {
    value = null
    if (!state.online) return@produceState
    try {
      val image = session.atlasReader(state).image(ref, page, cover)
      value = withContext(Dispatchers.Default) {
        val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        val bytes = image.bytes
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
        require(opts.outWidth == image.width && opts.outHeight == image.height && opts.outMimeType in setOf("image/png", "image/jpeg"))
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
      }
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) { /* Older hosts and missing previews use the category glyph. */ }
  }
  Box(modifier, contentAlignment = Alignment.Center) {
    val shown = bitmap
    if (shown == null) fallback()
    else Image(shown.asImageBitmap(), null, Modifier.fillMaxSize(),
      contentScale = if (page == null || cover) ContentScale.Crop else ContentScale.Fit)
  }
}

@Composable
internal fun AtlasTile(row: AtlasEntry, session: ChatSession, state: ChatState) {
  val (icon, tint) = when (row.kind) {
    "bookmark" -> R.drawable.ic_link to Color(0xff269f8c)
    "image" -> R.drawable.ic_image to Color(0xff9272dc)
    "page" -> R.drawable.ic_note to MaterialTheme.colorScheme.primary
    else -> R.drawable.ic_outputs to if (row.fileName?.endsWith(".pdf", true) == true) MaterialTheme.colorScheme.error
      else Color(0xff528ee6)
  }
  Box(Modifier.size(46.dp).clip(RoundedCornerShape(13.dp)).background(tint.copy(.11f)), contentAlignment = Alignment.Center) {
    if (row.thumbnail == null) Glyph(icon, size = 22, color = tint)
    else AtlasPicture(row.thumbnail, session, state, Modifier.fillMaxSize()) { Glyph(icon, size = 22, color = tint) }
  }
}

@Composable
internal fun AtlasSaveButton(file: AtlasSource, session: ChatSession, state: ChatState) {
  var request by remember(file) { mutableStateOf<String?>(null) }
  var present by remember(file) { mutableStateOf(false) }
  val saved = present || request != null && request == state.atlasConfirmed
  LaunchedEffect(file, state.online, state.atlasRevision, state.atlasConnection) {
    if (state.online) try {
      present = session.atlasReader(state).saved(file)
    } catch (cancel: CancellationException) { throw cancel }
      catch (_: Exception) { /* Hosts may support saving without the status probe. */ }
  }
  TextButton(onClick = {
    val change = AtlasChange.file(state.directory.account, file)
    if (session.changeAtlas(change)) request = change.id
  }, enabled = state.canOrganize && !saved) {
    Glyph(if (saved) R.drawable.ic_check else R.drawable.ic_atlas, size = 18)
    Spacer(Modifier.width(8.dp))
    Text(stringResource(if (saved) R.string.atlas_saved_to else R.string.atlas_save))
  }
}

@Composable
internal fun ColumnScope.AtlasDetail(entry: AtlasEntry, embedded: AtlasRef?, state: ChatState, session: ChatSession, open: (AtlasRef) -> Unit) {
  val ref = embedded ?: entry.file
  when {
    ref != null -> {
      if (!state.online) Text(stringResource(R.string.atlas_offline_file), Modifier.padding(24.dp))
      else key(ref, state.atlasConnection) {
        AtlasLoad(load = { session.atlasReader(state).describe(ref) }) { file ->
          Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp).heightIn(min = 42.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Text(file.name, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.MiddleEllipsis,
              style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (file.canSave || ref is AtlasRef.Source && entry.savedId == null) AtlasSaveButton(file, session, state)
          }
          OutputPreview(file, session, state)
        }
      }
    }
    entry.pageId != null -> PageReader(entry.pageId, session, state, open)
    entry.url != null -> {
      val handler = LocalUriHandler.current
      Column(Modifier.verticalScroll(rememberScrollState()).padding(22.dp), verticalArrangement = Arrangement.spacedBy(15.dp)) {
        AtlasTile(entry, session, state)
        Text(entry.title, style = MaterialTheme.typography.headlineSmall)
        SelectionContainer { Text(entry.url, color = MaterialTheme.colorScheme.primary) }
        listOfNotNull(entry.description, entry.note).filter { it.isNotBlank() }.forEach { SelectionContainer { Text(it) } }
        Button(onClick = { runCatching { handler.openUri(entry.url) } }) { Text(stringResource(R.string.atlas_open_url)) }
      }
    }
    else -> Text(stringResource(R.string.atlas_error), Modifier.padding(24.dp))
  }
}

@Composable
private fun ColumnScope.PageReader(id: String, session: ChatSession, state: ChatState, open: (AtlasRef) -> Unit) {
  var index by remember { mutableIntStateOf(0) }
  val offsets = remember { mutableListOf(0) }
  var version by remember { mutableStateOf<Long?>(null) }
  if (!state.online && state.link != Link.OFFLINE) return
  key(index, state.link, state.atlasConnection) {
    AtlasLoad(offlineError = if (state.online) R.string.atlas_error else R.string.atlas_offline_page,
      load = { session.atlasReader(state).page(id, offsets[index], version) }) { page ->
      LaunchedEffect(page.version) { version = page.version }
      val blocks = remember(page) { atlasBlocks(page.markdown) }
      CompositionLocalProvider(LocalAtlasFile provides open) {
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(bottom = 24.dp)) {
          if (index == 0) {
            if (page.cover != null && state.online) item {
              AtlasPicture(AtlasRef.Stored(page.cover), session, state, Modifier.fillMaxWidth().height(172.dp), page, true)
            }
            item { Text(page.title, Modifier.padding(20.dp), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold) }
          }
          items(blocks) { block ->
            Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp)) {
              when (block) {
                is AtlasBlock.Text -> SelectionContainer { MarkdownText(block.value) }
                is AtlasBlock.Image -> {
                  AtlasPicture(block.ref, session, state, Modifier.fillMaxWidth().height(210.dp).clip(RoundedCornerShape(14.dp))
                    .background(MaterialTheme.colorScheme.surfaceContainerLow)
                    .clickable(onClickLabel = stringResource(R.string.atlas_open_file)) { open(block.ref) }, page) {
                    Glyph(R.drawable.ic_image, R.string.atlas_open_file)
                  }
                  if (block.caption.isNotBlank()) Text(block.caption, style = MaterialTheme.typography.bodySmall)
                }
              }
            }
          }
        }
      }
      if (index > 0 || page.next != null) PageControls(index, page.next != null) {
        version = page.version
        if (it == offsets.size && page.next != null) offsets.add(page.next)
        index = it
      }
    }
  }
}
