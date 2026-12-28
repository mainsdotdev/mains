package dev.mains.android.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.animation.animateContentSize
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.mains.android.R
import dev.mains.android.core.Card
import dev.mains.android.core.ChatSession
import dev.mains.android.core.ChatState
import java.time.LocalTime

@Composable
internal fun Home(state: ChatState, session: ChatSession) {
  val colors = MaterialTheme.colorScheme
  val greeting = when (LocalTime.now().hour) {
    in 6..11 -> R.string.morning
    in 12..17 -> R.string.afternoon
    in 18..21 -> R.string.evening
    else -> R.string.night
  }
  var chosen by remember(state.cards, state.target?.space?.id) { mutableStateOf<Card?>(null) }
  var expanded by remember(state.cards, state.target?.space?.id) { mutableStateOf(false) }
  Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
    Column(Modifier.widthIn(max = 490.dp).fillMaxWidth().verticalScroll(rememberScrollState())
      .padding(horizontal = 22.dp, vertical = 18.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(greeting), Modifier.weight(1f), style = wideTitle(23, scale = 1.22f))
        if (expanded) IconButton(onClick = { expanded = false }) {
          Glyph(R.drawable.ic_close, R.string.nav_cards_close, 18)
        }
      }
      if (state.cards.isNotEmpty()) {
        Spacer(Modifier.height(18.dp))
        val shape = RoundedCornerShape(25.dp)
        val rim = BorderStroke(1.dp, colors.onSurface.copy(alpha = .12f))
        val layers = if (expanded) 0 else (state.cards.size - 1).coerceAtMost(2)
        Box(Modifier.fillMaxWidth().animateContentSize().padding(bottom = (layers * 7).dp)) {
          for (layer in layers downTo 1) {
            Surface(Modifier.matchParentSize().offset(y = (layer * 7).dp).padding(horizontal = (layer * 7).dp),
              color = colors.surfaceContainerLow, border = rim, shape = shape) {}
          }
          Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            for (card in if (expanded) state.cards else state.cards.take(1)) {
              val showAll = stringResource(R.string.nav_cards)
              Surface(onClick = { if (layers > 0) expanded = true else chosen = card }, enabled = !state.locked,
                modifier = Modifier.semantics { if (layers > 0) onClick(label = showAll, action = null) },
                color = colors.surfaceContainerLow, border = rim, shape = shape) {
                Row(Modifier.fillMaxWidth().heightIn(min = 68.dp).padding(horizontal = 18.dp, vertical = 11.dp),
                  verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                  val symbol = when (card.source.lowercase()) {
                    "calendar", "takvim", "google calendar" -> "🗓️"
                    "github" -> "🛠️"
                    "gmail", "mail", "outlook" -> "📬"
                    else -> "📝"
                  }
                  Text(symbol, fontSize = 30.sp, lineHeight = 36.sp)
                  Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(card.title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold,
                      maxLines = if (expanded) 2 else 1, overflow = TextOverflow.Ellipsis)
                    Text(card.body.ifBlank { card.source }, style = MaterialTheme.typography.bodyMedium,
                      maxLines = if (expanded) 2 else 1, overflow = TextOverflow.Ellipsis, color = colors.onSurfaceVariant)
                  }
                }
              }
            }
          }
        }
      } else if (state.draft.isBlank()) {
        val recents = state.directory.chats.filter { it.mode == state.mode }.take(3)
        if (recents.isNotEmpty()) {
          Spacer(Modifier.height(30.dp))
          Text(stringResource(R.string.recent), style = MaterialTheme.typography.labelLarge, color = colors.onSurfaceVariant)
          Spacer(Modifier.height(10.dp))
          for (chat in recents) {
            Surface(onClick = { session.select(chat) }, enabled = !state.locked, color = Color.Transparent,
              shape = RoundedCornerShape(15.dp)) {
              Row(Modifier.fillMaxWidth().padding(14.dp), horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically) {
                ProviderMark(chat.provider)
                Text(chat.title.ifBlank { stringResource(R.string.untitled) }, Modifier.weight(1f), maxLines = 1,
                  overflow = TextOverflow.Ellipsis)
                Glyph(R.drawable.ic_next, size = 16)
              }
            }
          }
        }
      }
    }
  }
  chosen?.let { card ->
    val context = listOf(card.action, card.title, card.body, card.url).filter { it.isNotBlank() }.distinct().joinToString("\n\n")
    AlertDialog(onDismissRequest = { chosen = null },
      title = { Text(card.source) },
      text = { Text(context, Modifier.verticalScroll(rememberScrollState())) },
      confirmButton = {
        TextButton(onClick = {
          session.edit(listOf(state.draft, context).filter { it.isNotBlank() }.joinToString("\n\n"))
          chosen = null
        }) { Text(stringResource(R.string.use_card)) }
      },
      dismissButton = { TextButton(onClick = { chosen = null }) { Text(stringResource(R.string.cancel)) } })
  }
}
