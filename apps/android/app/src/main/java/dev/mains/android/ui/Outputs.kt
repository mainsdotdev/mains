package dev.mains.android.ui

import android.text.format.Formatter
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import dev.mains.android.R
import dev.mains.android.core.*
import kotlinx.coroutines.CancellationException

internal val LocalOutputLink = compositionLocalOf<((String) -> Unit)?> { null }

internal class Outputs {
  var open by mutableStateOf(false)
  var file by mutableStateOf<OutputFile?>(null)
  var href by mutableStateOf<String?>(null)
  private var fromList = false
  private var parent: OutputFile? = null

  fun link(value: String) {
    if (!open) fromList = false
    href = value
    open = true
  }

  fun resolved(next: OutputFile) {
    parent = file?.takeUnless { it == next }
    file = next
    href = null
  }

  fun showList() {
    parent = null
    file = null
    href = null
    fromList = true
    open = true
  }

  fun back() {
    when {
      href != null -> {
        href = null
        open = file != null || fromList
      }
      file != null -> {
        file = parent
        parent = null
        open = file != null || fromList
      }
      else -> open = false
    }
  }
}

@Composable
internal fun OutputButton(chat: Chat, state: ChatState, session: ChatSession, outputs: Outputs) {
  var first by remember(state.selection) { mutableStateOf<OutputPage?>(null) }
  var refresh by remember { mutableIntStateOf(0) }
  var failed by remember { mutableStateOf(false) }
  var loading by remember { mutableStateOf(false) }
  LaunchedEffect(state.selection, state.online, chat.status, chat.updated, state.outputIds, refresh) {
    if (!state.online) return@LaunchedEffect
    failed = false
    loading = true
    try {
      first = session.outputReader(chat.id, state.selection).available()
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      failed = true
    } finally {
      loading = false
    }
  }
  if (!first?.items.isNullOrEmpty() || failed && state.outputIds.isNotEmpty()) {
    RoundAction(R.drawable.ic_outputs, R.string.outputs, outputs::showList, enabled = state.online, size = 20)
  }
  if (outputs.open) {
    Dialog(onDismissRequest = outputs::back, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
      val window = (LocalView.current.parent as? DialogWindowProvider)?.window
      val light = !isSystemInDarkTheme()
      LaunchedEffect(window, light) {
        if (window != null) WindowCompat.getInsetsController(window, window.decorView).apply {
          isAppearanceLightStatusBars = light
          isAppearanceLightNavigationBars = light
        }
      }
      Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.surface) {
        val file = outputs.file
        val href = outputs.href
        val list = rememberLazyListState()
        val offsets = remember { mutableStateListOf(0) }
        var index by remember { mutableIntStateOf(0) }
        Column(Modifier.fillMaxSize().safeDrawingPadding(), horizontalAlignment = Alignment.CenterHorizontally) {
          Row(Modifier.widthIn(max = 780.dp).fillMaxWidth().padding(horizontal = 6.dp, vertical = 5.dp),
            verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = outputs::back) { Glyph(R.drawable.ic_back, R.string.dismiss) }
            Column(Modifier.weight(1f)) {
              Text(if (href == null && file != null) file.name else stringResource(R.string.outputs),
                style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold,
                maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
              Text(if (href == null && file != null) file.subtitle() else chat.title, style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (file == null && href == null) IconButton(enabled = state.online && !loading, onClick = {
              index = 0
              offsets.clear()
              offsets.add(0)
              refresh++
            }) { Glyph(R.drawable.ic_refresh, R.string.refresh, 19) }
          }
          HorizontalDivider(color = MaterialTheme.colorScheme.onSurface.copy(.1f))
          AtlasStatus(state, session)
          if (file is RunOutput && href == null && !chat.readOnly) AtlasSaveButton(file, session, state)
          Box(Modifier.widthIn(max = 780.dp).fillMaxSize(), contentAlignment = Alignment.Center) {
            when {
              href != null -> key(href) { ResolveOutput(chat, state, session, outputs, href) }
              file != null -> key(file) {
                CompositionLocalProvider(LocalOutputLink provides outputs::link) { OutputPreview(file, session, state) }
              }
              else -> {
                var page by remember(state.selection, index, refresh) { mutableStateOf<OutputPage?>(null) }
                var error by remember(state.selection, index, refresh) { mutableStateOf(false) }
                LaunchedEffect(state.selection, index, refresh, state.online) {
                  if (index > 0 && state.online) try {
                    page = session.outputReader(chat.id, state.selection).available(offsets[index])
                  } catch (e: CancellationException) {
                    throw e
                  } catch (_: Exception) { error = true }
                }
                val current = if (index == 0) first else page
                when {
                  !state.online -> Text(stringResource(state.link.label))
                  error || index == 0 && failed -> Text(stringResource(R.string.output_page_error))
                  current == null || loading && index == 0 -> CircularProgressIndicator()
                  current.items.isEmpty() -> Text(stringResource(R.string.output_empty))
                  else -> Column(Modifier.fillMaxSize()) {
                    LazyColumn(Modifier.weight(1f), state = list, contentPadding = PaddingValues(16.dp),
                      verticalArrangement = Arrangement.spacedBy(10.dp)) {
                      items(current.items, key = { it.artifact }) { item ->
                        OutputRow(item) { outputs.resolved(item) }
                      }
                    }
                    if (index > 0 || current.next != null) PageControls(index, current.next != null) { target ->
                      if (target > index && current.next != null) {
                        while (offsets.size > target) offsets.removeAt(offsets.lastIndex)
                        offsets.add(current.next)
                      }
                      index = target
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}

@Composable
private fun ResolveOutput(chat: Chat, state: ChatState, session: ChatSession, outputs: Outputs, href: String) {
  var error by remember { mutableIntStateOf(0) }
  LaunchedEffect(state.selection, state.online, href) {
    if (!state.online) return@LaunchedEffect
    try {
      val base = (outputs.file as? LinkedMarkdown)?.relativePath
      val file = session.outputReader(chat.id, state.selection).resolve(href, base)
      outputs.resolved(file)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      error = if (e is AmbiguousOutput) R.string.output_conflict else R.string.output_error
    }
  }
  if (!state.online) Text(stringResource(state.link.label))
  else if (error == 0) CircularProgressIndicator()
  else Column(Modifier.padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
    Text(stringResource(error))
    TextButton(onClick = outputs::showList) { Text(stringResource(R.string.outputs)) }
  }
}

@Composable
private fun OutputFile.subtitle(): String {
  val extension = name.substringAfterLast('.', "").uppercase().takeIf { it.length in 1..10 } ?: mime
  return extension + " · " + Formatter.formatShortFileSize(LocalContext.current, size)
}

@Composable
private fun OutputRow(file: RunOutput, select: () -> Unit) {
  val colors = MaterialTheme.colorScheme
  Surface(shape = RoundedCornerShape(18.dp), color = colors.surfaceContainerLow) {
    Row(Modifier.fillMaxWidth().clickable(onClick = select).padding(14.dp),
      verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
      val image = file.preview == "image"
      val tint = when {
        image -> colors.tertiary
        file.mime == "application/pdf" -> colors.error
        else -> colors.primary
      }
      Box(Modifier.size(44.dp).background(tint.copy(.1f), RoundedCornerShape(13.dp)), contentAlignment = Alignment.Center) {
        Glyph(if (image) R.drawable.ic_image else R.drawable.ic_note, size = 23, color = tint)
      }
      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(file.name, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.MiddleEllipsis)
        Text(file.subtitle(), color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
      }
      Glyph(R.drawable.ic_next, size = 17, color = colors.onSurfaceVariant)
    }
  }
}
