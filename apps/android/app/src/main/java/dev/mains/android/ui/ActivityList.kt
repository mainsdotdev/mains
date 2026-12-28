package dev.mains.android.ui

import android.text.format.DateUtils
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.mains.android.R
import dev.mains.android.core.Chat
import dev.mains.android.core.ChatState
import kotlinx.coroutines.delay
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

@Composable
internal fun ActivityList(state: ChatState, dismiss: () -> Unit, open: (Chat) -> Unit) {
  val colors = MaterialTheme.colorScheme
  val now by produceState(System.currentTimeMillis()) {
    while (true) {
      delay(DateUtils.MINUTE_IN_MILLIS)
      value = System.currentTimeMillis()
    }
  }
  val zone = ZoneId.systemDefault()
  val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
  val groups = remember(state.directory.chats, zone) {
    state.directory.chats.sortedByDescending { it.updated }.groupBy { chat ->
      chat.updated.takeIf { it > 0 }?.let { Instant.ofEpochMilli(it).atZone(zone).toLocalDate() }
    }
  }
  Column(Modifier.fillMaxSize()) {
    RoundAction(R.drawable.ic_chevron_back, R.string.nav_back, dismiss,
      Modifier.padding(start = 14.dp, top = 4.dp))
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(20.dp)) {
      item { Text(stringResource(R.string.nav_activity), style = wideTitle(34, FontWeight.Bold)) }
      if (groups.isEmpty()) item {
        Text(stringResource(R.string.nav_activity_empty), Modifier.padding(top = 28.dp), color = colors.onSurfaceVariant)
      }
      groups.forEach { (date, chats) ->
        item {
          Row(Modifier.fillMaxWidth().padding(start = 5.dp, top = 20.dp, end = 5.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically) {
            val day = when (date) {
              today -> stringResource(R.string.atlas_today)
              today.minusDays(1) -> stringResource(R.string.atlas_yesterday)
              null -> stringResource(R.string.nav_earlier)
              else -> date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
            }
            Text(day, Modifier.weight(1f), style = wideTitle(18))
            Text(chats.size.toString(), color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
          }
        }
        itemsIndexed(chats, key = { _, chat -> chat.id }) { index, chat ->
          val top = if (index == 0) 25.dp else 0.dp
          val bottom = if (index == chats.lastIndex) 25.dp else 0.dp
          Surface(shape = RoundedCornerShape(top, top, bottom, bottom), color = colors.surfaceContainerLow) {
            Column {
              if (index > 0) HorizontalDivider(thickness = .5.dp, color = colors.onSurface.copy(.13f))
              Row(Modifier.fillMaxWidth().heightIn(min = 62.dp).clickable(enabled = !state.locked) { open(chat) }
                .padding(horizontal = 15.dp, vertical = 9.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(11.dp)) {
                val waiting = chat.id in state.approvals.waiting
                val status = when {
                  waiting -> R.drawable.ic_pause to R.string.nav_pending
                  chat.active -> R.drawable.ic_activity to R.string.nav_running
                  chat.status == "failed" -> R.drawable.ic_close to R.string.failed
                  chat.status == "succeeded" -> R.drawable.ic_ring_check to R.string.nav_completed
                  else -> R.drawable.ic_chat to R.string.nav_activity
                }
                Glyph(status.first, status.second, 16, when {
                  waiting || chat.active -> colors.primary
                  chat.status == "failed" -> colors.error
                  else -> colors.onSurfaceVariant
                })
                Column(Modifier.weight(1f)) {
                  Text(chat.title.ifBlank { stringResource(R.string.untitled) }, maxLines = 1, overflow = TextOverflow.Ellipsis)
                  val time = if (chat.updated > 0) DateUtils.getRelativeTimeSpanString(chat.updated, now,
                    DateUtils.MINUTE_IN_MILLIS, DateUtils.FORMAT_ABBREV_RELATIVE).toString() else stringResource(status.second)
                  val project = state.directory.projects(chat.mode).find { it.id == chat.project }?.name
                  Text(listOfNotNull(time, project).joinToString(" · "), maxLines = 1, overflow = TextOverflow.Ellipsis,
                    color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
                }
                ProviderMark(chat.provider, 21)
                Glyph(R.drawable.ic_chevron_right, size = 15)
              }
            }
          }
        }
      }
    }
  }
}
