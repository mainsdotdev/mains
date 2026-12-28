package dev.mains.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.mains.android.R
import dev.mains.android.core.*

@Composable
internal fun ForkAction(state: ChatState, session: ChatSession, row: String? = null, dismiss: () -> Unit = {}) {
  val anchor = state.forkAnchor(row) ?: return
  val chat = state.selected ?: return
  val whole = anchor == ForkAnchor.Whole
  val label = stringResource(if (whole) R.string.fork_whole else R.string.fork_here)
  var consent by remember(state.selection, row, anchor) { mutableStateOf<ChatState?>(null) }
  val click = {
    if (session.needsConsent(chat.provider)) consent = state
    else {
      session.fork(state, row)
      dismiss()
    }
  }
  if (row == null) {
    val tint = MaterialTheme.colorScheme.onSurface.copy(alpha = if (state.canFork) 1f else .55f)
    Row(Modifier.fillMaxWidth().clickable(enabled = state.canFork, onClick = click)
      .heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 12.dp),
      horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.CenterVertically) {
      Glyph(R.drawable.ic_fork, size = 20, color = tint)
      Text(label, color = tint)
    }
    HorizontalDivider(Modifier.padding(start = 52.dp), color = MaterialTheme.colorScheme.onSurface.copy(alpha = .08f))
  } else {
    TextButton(onClick = click, enabled = state.canFork, contentPadding = PaddingValues(horizontal = 4.dp),
      colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onSurfaceVariant)) {
      Glyph(R.drawable.ic_fork, size = 17)
      Spacer(Modifier.width(7.dp))
      Text(label, style = MaterialTheme.typography.labelMedium)
    }
  }
  consent?.let { original ->
    AlertDialog(onDismissRequest = { consent = null },
      icon = { ProviderMark(chat.provider, 28) },
      title = { Text(label) },
      text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
          Text(stringResource(if (whole) R.string.fork_consent_whole else R.string.fork_consent))
          Text(stringResource(R.string.consent_body, providerNames[chat.provider] ?: chat.provider))
        }
      },
      confirmButton = {
        Button(enabled = state.canFork, onClick = {
          consent = null
          session.fork(original, row, consent = true)
          dismiss()
        }) { Text(stringResource(R.string.fork_allow)) }
      },
      dismissButton = { TextButton(onClick = { consent = null }) { Text(stringResource(R.string.cancel)) } })
  }
}

@Composable
internal fun ForkNotice(state: ChatState, session: ChatSession) {
  val delivery = state.fork ?: return
  val supported = delivery.command.supported(state.directory)
  val label = when (delivery.stage) {
    ForkStage.SENDING -> R.string.fork_sending
    ForkStage.UNCERTAIN -> if (supported) R.string.fork_uncertain else R.string.fork_unsupported
    ForkStage.REFUSED -> R.string.fork_refused
    ForkStage.OPENING -> R.string.fork_opening
    ForkStage.CREATED -> R.string.fork_ready
    ForkStage.UNAVAILABLE -> R.string.fork_unavailable
  }
  Surface(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
    color = MaterialTheme.colorScheme.surfaceContainer, shape = RoundedCornerShape(16.dp)) {
    Row(Modifier.padding(start = 14.dp, end = 5.dp).heightIn(min = 48.dp),
      verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
      Text(stringResource(label), Modifier.weight(1f).padding(vertical = 9.dp), style = MaterialTheme.typography.bodySmall)
      when (delivery.stage) {
        ForkStage.SENDING, ForkStage.OPENING -> CircularProgressIndicator(Modifier.padding(12.dp).size(18.dp), strokeWidth = 2.dp)
        ForkStage.REFUSED -> Unit
        else -> {
          val check = delivery.stage == ForkStage.UNCERTAIN
          TextButton(onClick = session::checkFork, enabled = state.online && !state.locked && (!check || supported) &&
            state.change == null && state.workspaceChange == null) {
            Text(stringResource(if (check) R.string.chat_check else R.string.fork_open))
          }
        }
      }
      if (!delivery.blocking) IconButton(onClick = session::dismissFork) { Glyph(R.drawable.ic_close, R.string.dismiss, 18) }
    }
  }
}
