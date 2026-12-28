package dev.mains.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import dev.mains.android.R
import dev.mains.android.core.*
import kotlinx.coroutines.CancellationException

internal data class DiffSelection(val changes: TurnChanges, val file: ChangedFile)

@Composable
internal fun FileDiffView(
  runId: String, selection: DiffSelection, state: ChatState, session: ChatSession, close: () -> Unit,
) {
  val (changes, file) = selection
  val colors = MaterialTheme.colorScheme
  val bookmarks = remember(selection) { mutableStateListOf<DiffCursor?>(null) }
  var part by remember(selection) { mutableIntStateOf(0) }
  var attempt by remember { mutableIntStateOf(0) }
  val online = state.online && state.historyReady
  var page by remember(selection, part, attempt, online, state.selection) { mutableStateOf<DiffPage?>(null) }
  var failed by remember(selection, part, attempt, online, state.selection) { mutableStateOf(false) }
  LaunchedEffect(selection, part, attempt, online, state.selection) {
    if (!online) return@LaunchedEffect
    try {
      page = session.fileDiff(runId, state.selection, changes, file, bookmarks[part])
    } catch (cancelled: CancellationException) {
      throw cancelled
    } catch (_: Exception) {
      failed = true
    }
  }
  Dialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
    // The full-screen dialog owns a separate edge-to-edge window.
    val window = (LocalView.current.parent as? DialogWindowProvider)?.window
    val light = !isSystemInDarkTheme()
    LaunchedEffect(window, light) {
      if (window != null) WindowCompat.getInsetsController(window, window.decorView).apply {
        isAppearanceLightStatusBars = light
        isAppearanceLightNavigationBars = light
      }
    }
    Surface(Modifier.fillMaxSize(), color = colors.surface) {
      Column(Modifier.safeDrawingPadding().fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
        Row(Modifier.widthIn(max = 900.dp).fillMaxWidth().padding(start = 6.dp, end = 18.dp, top = 5.dp, bottom = 6.dp),
          verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
          IconButton(onClick = close) { Glyph(R.drawable.ic_back, R.string.diff_back, 22) }
          Column(Modifier.weight(1f)) {
            Text(file.path.substringAfterLast('/'), maxLines = 1, overflow = TextOverflow.MiddleEllipsis,
              style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            Text(file.path.substringBeforeLast('/', "").ifEmpty { stringResource(R.string.diff_title) },
              style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant, maxLines = 1,
              overflow = TextOverflow.StartEllipsis)
          }
          if (!file.binary) DiffCounts(file.additions, file.deletions)
        }
        HorizontalDivider(color = colors.onSurface.copy(alpha = .1f))
        val result = page
        key(selection, part, attempt, online) {
          LazyColumn(Modifier.weight(1f).widthIn(max = 900.dp).fillMaxWidth(),
            contentPadding = PaddingValues(start = 10.dp, end = 10.dp, top = 14.dp, bottom = 22.dp)) {
            item {
              Column(Modifier.fillMaxWidth().padding(start = 7.dp, end = 7.dp, bottom = 12.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                  Glyph(if (file.binary) R.drawable.ic_image else R.drawable.ic_diff, size = 17, color = colors.primary)
                  Text(stringResource(file.label), style = MaterialTheme.typography.labelLarge, color = colors.onSurfaceVariant)
                }
                file.oldPath?.let {
                  Text(stringResource(R.string.diff_previous_name, it), style = MaterialTheme.typography.bodySmall,
                    color = colors.onSurfaceVariant)
                }
                if (file.shared) DiffNote(R.string.diff_shared_detail)
                if (changes.undone) DiffNote(R.string.diff_undone)
                if (changes.truncated) DiffNote(R.string.diff_truncated)
              }
            }
            when {
              !state.online -> item { DiffNotice(state.link.label) }
              failed || state.notice == Notice.HISTORY && !state.historyReady -> item {
                DiffNotice(R.string.diff_unavailable) {
                  if (!state.historyReady) session.refresh()
                  attempt++
                }
              }
              result == null -> item {
                Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                  CircularProgressIndicator(Modifier.size(19.dp), strokeWidth = 2.dp)
                  DiffNote(R.string.diff_wait)
                }
              }
              result.binary -> item { DiffNotice(R.string.diff_binary_detail) }
              !result.found -> item { DiffNotice(R.string.diff_missing) }
              result.lines.isEmpty() -> item { DiffNotice(R.string.diff_empty) }
              else -> {
                val digits = result.lines.maxOf { maxOf(it.oldNumber ?: 0, it.newNumber ?: 0) }.toString().length
                itemsIndexed(result.lines, key = { _, line -> line.offset }) { index, line ->
                  val previous = result.lines.getOrNull(index - 1)
                  line.hunk?.let { header ->
                    val gap = if (previous == null) 0 else {
                      val old = previous.oldNumber
                      val new = previous.newNumber
                      when {
                        old != null && line.oldNumber != null -> line.oldNumber - old - 1
                        new != null && line.newNumber != null -> line.newNumber - new - 1
                        else -> 0
                      }
                    }
                    HunkHeader(header, gap, index > 0)
                  }
                  DiffRow(line, digits)
                }
                if (result.shortened) item { DiffNote(R.string.diff_long, Modifier.padding(12.dp)) }
              }
            }
          }
        }
        val next = result?.next
        if (part > 0 || next != null) {
          HorizontalDivider(color = colors.onSurface.copy(alpha = .12f))
          Row(Modifier.widthIn(max = 900.dp).fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { part-- }, enabled = part > 0 && state.online) {
              Glyph(R.drawable.ic_back, size = 16)
              Spacer(Modifier.width(6.dp))
              Text(stringResource(R.string.diff_prev))
            }
            Text(stringResource(R.string.diff_part, part + 1), style = MaterialTheme.typography.labelLarge)
            TextButton(onClick = {
              if (next != null) {
                if (bookmarks.size > part + 1) bookmarks.removeRange(part + 1, bookmarks.size)
                bookmarks.add(next)
                part++
              }
            }, enabled = next != null) {
              Text(stringResource(R.string.request_next))
              Spacer(Modifier.width(6.dp))
              Box(Modifier.rotate(180f)) { Glyph(R.drawable.ic_back, size = 16) }
            }
          }
        }
      }
    }
  }
}

@Composable
private fun DiffNotice(id: Int, retry: (() -> Unit)? = null) {
  Surface(color = MaterialTheme.colorScheme.surfaceContainer, shape = RoundedCornerShape(16.dp)) {
    Column(Modifier.fillMaxWidth().padding(16.dp)) {
      Text(stringResource(id), style = MaterialTheme.typography.bodyMedium)
      if (retry != null) TextButton(onClick = retry) { Text(stringResource(R.string.diff_retry)) }
    }
  }
}

@Composable
private fun HunkHeader(header: String, gap: Long, separated: Boolean) {
  val colors = MaterialTheme.colorScheme
  if (separated) {
    Box(Modifier.fillMaxWidth().padding(vertical = 11.dp), contentAlignment = Alignment.Center) {
      val quantity = gap.coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
      Text(if (gap > 0) pluralStringResource(R.plurals.diff_gap, quantity, gap) else "⋯", style = MaterialTheme.typography.bodySmall,
        color = colors.onSurfaceVariant)
    }
  }
  Text(header, Modifier.fillMaxWidth().background(colors.primaryContainer, RoundedCornerShape(topStart = 12.dp, topEnd = 12.dp))
    .padding(horizontal = 13.dp, vertical = 9.dp), fontFamily = FontFamily.Monospace, fontSize = 12.sp,
    color = colors.onPrimaryContainer)
}

@Composable
private fun DiffRow(line: DiffLine, digits: Int) {
  val colors = MaterialTheme.colorScheme
  val hue = when {
    line.added -> addedColor
    line.removed -> removedColor
    else -> Color.Transparent
  }
  val code = remember(line, hue) {
    buildAnnotatedString {
      append(line.text.ifEmpty { " " })
      val span = SpanStyle(background = hue.copy(alpha = .28f))
      for (range in line.emphasis) addStyle(span, range.first, range.last + 1)
    }
  }
  val label = stringResource(when {
    line.added -> R.string.diff_inserted_line
    line.removed -> R.string.diff_removed_line
    else -> R.string.diff_context_line
  }, line.newNumber ?: requireNotNull(line.oldNumber))
  val numberWidth = with(LocalDensity.current) { (digits.coerceIn(2, 6) * 7 + 4).sp.toDp() }
  val style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace,
    fontSize = 12.sp, lineHeight = 18.sp, textDirection = TextDirection.Ltr)
  val numberStyle = style.copy(color = colors.onSurfaceVariant, fontSize = 11.sp, textAlign = TextAlign.End)
  Row(Modifier.fillMaxWidth().background(colors.surfaceContainerLow).drawBehind {
    if (hue != Color.Transparent) {
      drawRect(hue.copy(alpha = .11f))
      drawRect(hue, size = Size(3.dp.toPx(), size.height))
    }
  }.clearAndSetSemantics { contentDescription = "$label, " + line.text }
    .padding(horizontal = 7.dp, vertical = 3.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
    Text(line.oldNumber?.toString().orEmpty(), modifier = Modifier.width(numberWidth), style = numberStyle)
    Text(line.newNumber?.toString().orEmpty(), modifier = Modifier.width(numberWidth), style = numberStyle)
    Text(if (line.added) "+" else if (line.removed) "−" else " ", Modifier.width(13.dp), style = style,
      textAlign = TextAlign.Center, color = hue, fontWeight = FontWeight.Bold)
    SelectionContainer(Modifier.weight(1f)) {
      Text(code, style = style, color = if (line.added || line.removed) colors.onSurface else colors.onSurfaceVariant)
    }
  }
}
