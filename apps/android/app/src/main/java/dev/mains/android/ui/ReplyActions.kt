package dev.mains.android.ui

import android.content.ClipData
import android.widget.Toast
import androidx.compose.animation.core.*
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import dev.mains.android.R
import dev.mains.android.core.*
import kotlinx.coroutines.*

@Composable
internal fun ReplyActions(row: Message, chat: Chat, state: ChatState, session: ChatSession) {
  if (!row.reply) return
  val clipboard = LocalClipboard.current
  val context = LocalContext.current
  val scope = rememberCoroutineScope()
  var copying by remember { mutableStateOf(false) }
  var copied by remember { mutableStateOf(false) }
  val label = stringResource(when {
    copied -> R.string.copied
    row.live -> R.string.copy_current
    else -> R.string.copy_reply
  })
  val color = MaterialTheme.colorScheme.onSurfaceVariant
  Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
    TextButton(enabled = !copying && (row.deferred == null || state.online),
      contentPadding = PaddingValues(horizontal = 4.dp),
      colors = ButtonDefaults.textButtonColors(contentColor = color,
        disabledContentColor = if (copied) MaterialTheme.colorScheme.primary else color.copy(alpha = .6f)),
      onClick = {
        scope.launch {
          copying = true
          try {
            val value = session.copyReply(chat.id, state.selection, row)
            ensureActive()
            clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("Mains", value)))
            copied = true
            delay(1400)
          } catch (e: CancellationException) {
            throw e
          } catch (e: Exception) {
            Toast.makeText(context, if (e is FileLimit) R.string.copy_large else R.string.copy_failed, Toast.LENGTH_SHORT).show()
          } finally {
            copying = false
            copied = false
          }
        }
      }) {
      if (copying && !copied) CircularProgressIndicator(Modifier.size(17.dp), strokeWidth = 2.dp)
      else Glyph(if (copied) R.drawable.ic_check else R.drawable.ic_copy, size = 17)
      Spacer(Modifier.width(7.dp))
      Text(label, style = MaterialTheme.typography.labelMedium)
    }
    if (!row.live) ForkAction(state, session, row.id)
  }
}

@Composable
internal fun WorkDisclosure(work: WorkSummary, calls: List<ToolCall>, expanded: Boolean, toggle: () -> Unit) {
  val label = when {
    calls.isEmpty() -> pluralStringResource(R.plurals.work_messages, work.replies, work.replies)
    else -> toolSummary(calls)
  }
  val action = stringResource(if (expanded) R.string.work_collapse else R.string.work_expand)
  Row(Modifier.fillMaxWidth().clickable(onClickLabel = action, onClick = toggle).heightIn(min = 40.dp),
    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
    val color = MaterialTheme.colorScheme.onSurfaceVariant
    if (!expanded) ToolIcons(calls)
    Text(label, style = MaterialTheme.typography.bodyMedium, color = color, modifier = Modifier.weight(1f, false),
      maxLines = 2, overflow = TextOverflow.Ellipsis)
    Glyph(if (expanded) R.drawable.ic_down else R.drawable.ic_chevron_right, size = 14, color = color)
  }
}

@Composable
internal fun ReplyStatus(chat: Chat, state: ChatState, tool: ToolCall?) {
  val text = when {
    state.stopping -> stringResource(R.string.reply_stopping)
    chat.status == "failed" -> stringResource(R.string.failed)
    chat.status == "canceled" -> stringResource(R.string.stopped)
    !state.online -> stringResource(R.string.reply_offline)
    chat.status == "queued" -> stringResource(R.string.tool_waiting)
    tool != null -> listOf(tool.name, tool.progress.ifBlank { tool.detail }).filter { it.isNotBlank() }.joinToString(" · ")
    else -> state.thought ?: stringResource(R.string.reply_thinking)
  }
  val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
  Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
    if (chat.active) {
      val animate = state.online && lifecycle == Lifecycle.State.RESUMED && android.animation.ValueAnimator.areAnimatorsEnabled()
      val alpha = if (animate) rememberInfiniteTransition(label = "reply").animateFloat(
        initialValue = .42f, targetValue = 1f, label = "pulse",
        animationSpec = infiniteRepeatable(tween(840), RepeatMode.Reverse)) else null
      Box(Modifier.graphicsLayer { this.alpha = alpha?.value ?: 1f }) { ProviderMark(chat.provider, 19) }
    }
    Text(text, style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis,
      color = MaterialTheme.colorScheme.onSurfaceVariant)
  }
}
