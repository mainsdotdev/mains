package dev.mains.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import kotlinx.serialization.json.JsonPrimitive
import dev.mains.android.R
import dev.mains.android.core.*
import kotlinx.coroutines.CancellationException

private val ToolCall.command get() = name.lowercase() in setOf("bash", "shell", "terminal", "exec_command", "command_execution")
private enum class ToolKind(val icon: Int, val verb: Int?, val summary: Int?) {
  COMMAND(R.drawable.ic_terminal, R.string.nav_ran, R.string.nav_summary_ran),
  SEARCH(R.drawable.ic_search, R.string.nav_searched, R.string.nav_summary_searched),
  READ(R.drawable.ic_note, R.string.nav_read, R.string.nav_summary_read),
  WRITE(R.drawable.ic_compose, R.string.nav_wrote, R.string.nav_summary_wrote),
  EDIT(R.drawable.ic_compose, R.string.nav_edited, R.string.nav_summary_edited),
  OTHER(R.drawable.ic_note, null, null),
}

private val ToolCall.kind get() = when {
  command -> ToolKind.COMMAND
  else -> when (name.lowercase()) {
    "edit", "apply_patch", "edit_file", "multiedit" -> ToolKind.EDIT
    "write", "write_file" -> ToolKind.WRITE
    "grep", "search", "glob", "websearch", "webfetch", "web_search", "toolsearch", "tool_search" -> ToolKind.SEARCH
    "read", "read_file" -> ToolKind.READ
    else -> ToolKind.OTHER
  }
}

@Composable
internal fun toolSummary(calls: List<ToolCall>): String {
  val kinds = calls.map { it.kind }.distinct()
  if (calls.any { !it.completed }) return stringResource(R.string.tool_count, calls.size)
  if (ToolKind.OTHER in kinds || kinds.size > 2) {
    return pluralStringResource(R.plurals.work_calls, calls.size, calls.size)
  }
  return kinds.mapIndexed { index, kind ->
    val phrase = stringResource(requireNotNull(kind.summary))
    if (index == 0) phrase else phrase.replaceFirstChar { it.lowercase() }
  }.joinToString(", ")
}

@Composable
internal fun ToolIcons(calls: List<ToolCall>) {
  val icons = calls.map { it.kind.icon }.distinct().take(3).ifEmpty { listOf(R.drawable.ic_activity) }
  Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
    for (icon in icons) Glyph(icon, size = 17, color = MaterialTheme.colorScheme.onSurfaceVariant)
  }
}

@Composable
internal fun ToolGroup(tools: List<ToolCall>, runId: String, session: ChatSession, summarized: Boolean = false) {
  val colors = MaterialTheme.colorScheme
  val muted = colors.onSurfaceVariant
  val green = if (colors.surface.luminance() < .5) Color(0xFF6BDFAF) else Color(0xFF067244)
  var expanded by remember { mutableStateOf(false) }
  var open by remember { mutableStateOf<Long?>(null) }
  val group = !summarized && tools.size > 1
  Column(Modifier.fillMaxWidth()) {
    if (group) {
      val summary = tools.firstOrNull { it.active } ?: tools.firstOrNull { it.failed } ?: tools.firstOrNull { !it.completed }
      Row(Modifier.fillMaxWidth().clickable { expanded = !expanded }.heightIn(min = 42.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (!expanded) ToolIcons(tools)
        Text(toolSummary(tools), Modifier.weight(1f, false), style = MaterialTheme.typography.bodyMedium, color = muted,
          maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (summary != null) StateLabel(summary, green)
        Expander(expanded)
      }
    }
    if (!group || expanded) for (call in tools) key(call.id) {
      val show = open == call.id
      val bring = remember { BringIntoViewRequester() }
      LaunchedEffect(show) {
        if (show) {
          withFrameNanos { }
          bring.bringIntoView()
        }
      }
      Column(Modifier.bringIntoViewRequester(bring)) {
        Row(Modifier.fillMaxWidth().clickable { open = if (show) null else call.id }.heightIn(min = 38.dp),
          verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          Glyph(call.kind.icon, size = 17, color = muted)
          val verb = call.kind.verb?.takeIf { call.completed && call.detail.isNotBlank() && !show }
          Text(verb?.let { stringResource(it) } ?: call.name, Modifier.widthIn(max = 146.dp), color = muted,
            style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium,
            maxLines = 1, overflow = TextOverflow.Ellipsis)
          if (call.detail.isNotBlank()) Text(call.detail, Modifier.weight(1f, false), style = MaterialTheme.typography.bodyMedium,
            maxLines = if (show) 3 else 1, overflow = TextOverflow.Ellipsis, color = muted)
          if (call.diff.isNotEmpty()) {
            Text("+" + call.added, style = MaterialTheme.typography.labelSmall, color = green)
            Text("−" + call.removed, style = MaterialTheme.typography.labelSmall, color = colors.error)
          }
          if (!call.completed) StateLabel(call, green)
          Expander(show)
        }
        if (call.progress.isNotEmpty()) Text(call.progress, Modifier.padding(start = 25.dp, bottom = 5.dp),
          style = MaterialTheme.typography.bodySmall, color = colors.primary, maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (show) {
          Row(Modifier.padding(start = 10.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (call.completed) StateLabel(call, green)
            call.durationMs?.let {
              Text(if (it < 1000) "$it ms" else "%.1f s".format(it / 1000.0),
                style = MaterialTheme.typography.labelSmall, color = muted)
            }
          }
          ToolDetails(call, runId, session)
        }
      }
    }
  }
}

@Composable
private fun StateLabel(call: ToolCall, green: Color) {
  val colors = MaterialTheme.colorScheme
  val (label, color) = when {
    call.failed -> R.string.tool_error to colors.error
    call.status == "queued" -> R.string.tool_waiting to colors.primary
    call.active -> R.string.tool_active to colors.primary
    call.status in setOf("canceled", "cancelled", "aborted", "stopped") -> R.string.tool_canceled to colors.onSurfaceVariant
    call.completed -> R.string.tool_done to green
    else -> null to colors.onSurfaceVariant
  }
  Row(Modifier.background(color.copy(.09f), CircleShape).padding(horizontal = 8.dp, vertical = 4.dp),
    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
    if (call.active) CircularProgressIndicator(Modifier.size(11.dp), strokeWidth = 1.5.dp)
    Text(label?.let { stringResource(it) } ?: call.status.take(20), color = color, style = MaterialTheme.typography.labelSmall)
  }
}

@Composable
private fun Expander(expanded: Boolean) {
  Glyph(if (expanded) R.drawable.ic_down else R.drawable.ic_chevron_right, size = 14, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
private fun ToolDetails(call: ToolCall, runId: String, session: ChatSession) {
  Column(Modifier.fillMaxWidth().padding(start = 10.dp, end = 10.dp, bottom = 12.dp),
    verticalArrangement = Arrangement.spacedBy(8.dp)) {
    if (call.diff.isNotEmpty()) Preview(R.string.tool_patch, call.diff, diff = true)
    if (call.input.isNotBlank() && (call.diff.isEmpty() || call.deferredInput != null))
      Preview(if (call.command) R.string.tool_command else R.string.tool_input, call.input)
    call.deferredInput?.let { FullContent(runId, it, session) }
    if (call.output.isNotBlank()) Preview(R.string.tool_output, call.output)
    call.deferredOutput?.let { FullContent(runId, it, session) }
    if (call.error.isNotBlank()) Preview(R.string.tool_failure, call.error, error = true)
    if (call.input.isBlank() && call.output.isBlank() && call.error.isBlank() && call.diff.isBlank() &&
      call.deferredInput == null && call.deferredOutput == null) {
      Text(stringResource(R.string.tool_empty), Modifier.padding(8.dp), style = MaterialTheme.typography.bodySmall)
    }
  }
}

@Composable
private fun Preview(label: Int, text: String, diff: Boolean = false, error: Boolean = false) {
  val preview = remember(text) { text.take(2400).lineSequence().take(16).joinToString("\n") }
  var full by remember { mutableStateOf(false) }
  CodeBlock(stringResource(label), if (full || preview == text) text else preview + "\n…", diff, error)
  if (preview != text && !full) TextButton(onClick = { full = true }) { Text(stringResource(R.string.read_more)) }
}

@Composable
internal fun FullContent(runId: String, ref: Reference, session: ChatSession, plan: Boolean = false, enabled: Boolean = true) {
  var show by remember(runId, ref) { mutableStateOf(false) }
  val title = stringResource(if (plan) R.string.plan_full else when (ref.source) {
    Source.MESSAGE -> R.string.full_message
    Source.INPUT, Source.PLAN -> R.string.full_input
    Source.OUTPUT -> R.string.full_output
    Source.DIFF -> return // Only the file viewer may page through a turn patch.
  })
  TextButton(onClick = { show = true }, enabled = enabled) { Text(title) }
  if (!show) return
  Dialog(onDismissRequest = { show = false }) {
    Surface(shape = RoundedCornerShape(24.dp)) {
      Column(Modifier.fillMaxWidth().fillMaxHeight(.83f).padding(16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
          Text(title, Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
          IconButton(onClick = { show = false }) { Glyph(R.drawable.ic_close, R.string.dismiss) }
        }
        var request by remember { mutableIntStateOf(0) }
        var failed by remember { mutableStateOf(false) }
        var busy by remember { mutableStateOf(true) }
        var next by remember { mutableStateOf<Int?>(0) }
        var total by remember { mutableStateOf<Int?>(null) }
        var text by remember { mutableStateOf("") }
        LaunchedEffect(request) {
          val offset = next ?: return@LaunchedEffect
          busy = true
          failed = false
          try {
            val page = session.content(runId, ref, offset)
            check(total == null || total == page.total)
            total = page.total
            next = page.next
            text += page.text
          } catch (e: CancellationException) {
            throw e
          } catch (_: Exception) {
            failed = true
          } finally {
            busy = false
          }
        }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
          if (text.isNotEmpty()) {
            if (plan) {
              val body = remember(text) {
                if (ref.source == Source.PLAN) text else JsonPrimitive(text).unwrapped()?.string("plan") ?: text
              }
              MarkdownText(body)
            } else if (ref.source == Source.MESSAGE) MarkdownText(text)
            else CodeBlock(title, text)
          }
          if (failed) Text(stringResource(R.string.read_failed))
        }
        if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        else if (next != null) TextButton(onClick = { request++ }) {
          Text(stringResource(if (failed) R.string.read_again else R.string.read_more))
        }
      }
    }
  }
}
