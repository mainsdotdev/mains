package dev.mains.android.ui

import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import dev.mains.android.R
import dev.mains.android.core.*
import kotlin.math.abs

private val PauseReason.message get() = when (this) {
  PauseReason.STOPPED -> R.string.queue_stopped
  PauseReason.FAILED -> R.string.queue_failed
  PauseReason.CONNECTION -> R.string.queue_connection
  PauseReason.TARGET -> R.string.queue_target
  PauseReason.REFUSED -> R.string.queue_refused
  PauseReason.TURN_ENDED -> R.string.queue_ended
  PauseReason.UNKNOWN -> R.string.queue_check_hint
  PauseReason.ARCHIVE -> R.string.queue_archive
  PauseReason.DELETE -> R.string.queue_delete
  PauseReason.PLAN -> R.string.queue_plan
}

private val QueueStatus.label get() = when (this) {
  QueueStatus.QUEUED -> R.string.queue_pending
  QueueStatus.SENDING -> R.string.queue_sending
  QueueStatus.EDITING -> R.string.queue_editing
  QueueStatus.UNKNOWN -> R.string.queue_unknown
  QueueStatus.ERROR -> R.string.queue_error
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun QueuePanel(state: ChatState, session: ChatSession) {
  val q = state.queue
  val colors = MaterialTheme.colorScheme
  val remote = state.computerQueues.sumOf { it.rows.size }
  val first = q?.rows?.firstOrNull()
  if (first == null && remote == 0) return
  var open by remember(state.selectedId) { mutableStateOf(false) }
  if (q?.edit != null) {
    Row(verticalAlignment = Alignment.CenterVertically) {
      Text(stringResource(R.string.queue_editing), Modifier.weight(1f), color = colors.primary, style = MaterialTheme.typography.labelLarge)
      TextButton(onClick = session::cancelQueuedEdit, enabled = !state.locked) { Text(stringResource(R.string.cancel)) }
    }
    return
  }
  val paused = q?.pause != null
  val summary = when {
    q?.sending == true -> stringResource(R.string.queue_sending)
    q?.unknown != null -> stringResource(R.string.queue_unknown)
    paused -> stringResource(R.string.queue_paused)
    q != null -> stringResource(R.string.queue_waiting, q.rows.size)
    else -> stringResource(R.string.queue_remote, remote)
  }
  val preview = first?.let { it.text.ifEmpty { it.files.firstOrNull()?.info?.name.orEmpty() } }
    ?: state.computerQueues.firstOrNull()?.rows?.firstOrNull()?.text
  Surface(onClick = { open = true }, shape = RoundedCornerShape(18.dp),
    color = colors.surfaceContainer, modifier = Modifier.padding(bottom = 7.dp)) {
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 14.dp, vertical = 7.dp),
      verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
      Glyph(if (q == null) R.drawable.ic_device else R.drawable.ic_queue, R.string.queue_title, 19,
        if (paused) colors.error else colors.primary)
      Text(summary, style = MaterialTheme.typography.labelLarge, color = if (paused) colors.error else colors.onSurface)
      Text(preview.orEmpty(), Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis,
        color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
      if (remote > 0 && q != null) Glyph(R.drawable.ic_device, size = 16)
      Box(Modifier.rotate(180f)) { Glyph(R.drawable.ic_down, size = 16) }
    }
  }
  if (!open) return
  val list = rememberLazyListState()
  ModalBottomSheet(onDismissRequest = { open = false }, containerColor = colors.surface,
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 18.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.queue_title), Modifier.weight(1f), style = MaterialTheme.typography.titleLarge,
          fontWeight = FontWeight.SemiBold)
        IconButton(onClick = { open = false }) { Glyph(R.drawable.ic_close, R.string.cancel) }
      }
      if (q != null) {
        if (q.pause != null) {
          Row(verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(q.pause.message), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall,
              color = colors.onSurfaceVariant)
            TextButton(onClick = session::resumeQueue, enabled = state.online && !state.locked && state.change == null && !q.sending &&
              !state.checkingSettings && !state.awaitingCheck && !state.unavailableWorkspace) {
              Text(stringResource(if (q.unknown != null) R.string.permission_check else R.string.queue_resume))
            }
          }
        } else if (state.selected?.canSteer == true) Text(stringResource(R.string.queue_wait),
          color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
      }
      LazyColumn(state = list, verticalArrangement = Arrangement.spacedBy(9.dp),
        contentPadding = PaddingValues(top = 14.dp, bottom = 24.dp)) {
        if (q != null) {
          item { QueueHeading(stringResource(R.string.queue_here, q.rows.size)) }
          itemsIndexed(q.rows, key = { _, row -> row.id }) { index, row ->
            PhoneRow(row, index, q, state, session, list) { open = false }
          }
        }
        if (remote > 0) item { QueueHeading(stringResource(R.string.queue_remote, remote)) }
        for (queue in state.computerQueues) {
          if (queue.pause != null) item { Text(queue.pause, style = MaterialTheme.typography.bodySmall, color = colors.error) }
          itemsIndexed(queue.rows) { i, entry ->
            Surface(shape = RoundedCornerShape(18.dp), color = colors.surfaceContainerLow) {
              Column(Modifier.fillMaxWidth().padding(15.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Text((i + 1).toString() + " · " + stringResource(entry.status.label),
                  style = MaterialTheme.typography.labelMedium, color = colors.onSurfaceVariant)
                QueueText(entry.text, entry.files)
                if (entry.error != null) Text(entry.error, style = MaterialTheme.typography.bodySmall, color = colors.error)
              }
            }
          }
        }
      }
    }
  }
}

@Composable
private fun QueueHeading(text: String) {
  Text(text, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.titleSmall)
}

@Composable
private fun QueueText(text: String, files: List<String>) {
  if (text.isNotEmpty()) Text(text, maxLines = 5, overflow = TextOverflow.Ellipsis)
  if (files.isNotEmpty()) Row(verticalAlignment = Alignment.CenterVertically) {
    Glyph(R.drawable.ic_attach, size = 16)
    Text(files.joinToString(" · "), Modifier.padding(start = 5.dp), style = MaterialTheme.typography.bodySmall)
  }
}

@Composable
private fun PhoneRow(row: QueueEntry, index: Int, q: PhoneQueue, state: ChatState, session: ChatSession,
                     list: LazyListState, close: () -> Unit) {
  val colors = MaterialTheme.colorScheme
  val mutable = q.mutable && !state.locked && state.change == null
  val reorder = mutable && q.rows.size > 1
  var offset by remember(row.id, reorder) { mutableFloatStateOf(0f) }
  val drag = stringResource(R.string.queue_drag)
  Surface(shape = RoundedCornerShape(18.dp), color = colors.surfaceContainerLow,
    shadowElevation = if (offset == 0f) 0.dp else 6.dp,
    modifier = Modifier.fillMaxWidth().zIndex(if (offset == 0f) 0f else 1f).graphicsLayer { translationY = offset }) {
    Column(Modifier.padding(horizontal = 14.dp).padding(top = 5.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        if (reorder) Box(Modifier.size(44.dp).semantics { contentDescription = drag }
          .pointerInput(row.id, index, q.rows.size) {
            detectDragGestures(onDragCancel = { offset = 0f }, onDragEnd = {
              val visible = list.layoutInfo.visibleItemsInfo.filter { it.index in 1..q.rows.size }
              val source = visible.find { it.key == row.id }
              if (source != null) {
                val center = source.offset + source.size / 2f + offset
                val target = visible.minBy { abs(it.offset + it.size / 2f - center) }
                session.changeQueued(row.id, target.index - 1)
              }
              offset = 0f
            }) { change, amount -> change.consume(); offset += amount.y }
          }, contentAlignment = Alignment.Center) { Glyph(R.drawable.ic_drag, size = 20, color = colors.onSurfaceVariant) }
        val model = state.models.model(row.settings.model)?.name ?: row.settings.model
        Text(listOf((index + 1).toString(), stringResource(row.status.label), model).filter { it.isNotEmpty() }.joinToString(" · "),
          Modifier.weight(1f).padding(vertical = 10.dp), style = MaterialTheme.typography.labelMedium,
          color = colors.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (reorder) {
          IconButton(onClick = { session.changeQueued(row.id, index - 1) }, enabled = index > 0) {
            Box(Modifier.rotate(180f)) { Glyph(R.drawable.ic_down, R.string.queue_up, 18) }
          }
          IconButton(onClick = { session.changeQueued(row.id, index + 1) }, enabled = index < q.rows.lastIndex) {
            Glyph(R.drawable.ic_down, R.string.queue_down, 18)
          }
        }
      }
      QueueText(row.text, row.files.map { it.info.name })
      FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        if (state.selected?.canSteer == true && row.status == QueueStatus.QUEUED && q.pause == null)
          TextButton(onClick = { session.steer(row.id) }, enabled = mutable && state.canConfigure) {
            Text(stringResource(R.string.queue_steer))
          }
        TextButton(onClick = { session.editQueued(row.id); close() }, enabled = mutable && state.canConfigure) {
          Text(stringResource(R.string.queue_edit))
        }
        TextButton(onClick = { session.changeQueued(row.id, null) }, enabled = mutable,
          colors = ButtonDefaults.textButtonColors(contentColor = colors.error)) {
          Text(stringResource(R.string.queue_remove))
        }
      }
    }
  }
}
