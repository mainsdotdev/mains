package dev.mains.android.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.mains.android.R
import dev.mains.android.core.*
import kotlinx.coroutines.CancellationException

@Composable
internal fun HandoffDialog(state: ChatState, session: ChatSession, dismiss: () -> Unit) {
  val source = remember { state }
  val chat = state.selected
  if (chat == null || !chat.sameTarget(source.selected) || source.selection != state.selection || !state.supportsHandoff) {
    LaunchedEffect(Unit) { dismiss() }
    return
  }
  val ready = state.canChange(chat, ChatAction.HANDOFF)
  var attempt by remember { mutableIntStateOf(0) }
  var targets by remember(ready, attempt) { mutableStateOf<List<Space>?>(null) }
  var failed by remember(ready, attempt) { mutableStateOf(false) }
  LaunchedEffect(ready, attempt) {
    if (ready) try {
      targets = session.handoffTargets(source)
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      failed = true
    }
  }
  val target = targets?.singleOrNull()?.takeIf { it in state.directory.spaces }
  val name = providerNames[target?.provider].orEmpty()
  AlertDialog(onDismissRequest = dismiss, title = { Text(stringResource(R.string.handoff)) },
    text = {
      Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        when {
          !ready -> Text(stringResource(R.string.handoff_busy))
          failed -> Text(stringResource(R.string.handoff_error))
          targets == null -> CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
          target == null -> Text(stringResource(R.string.handoff_empty))
          else -> {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
              ProviderMark(chat.provider)
              Text(providerNames[chat.provider].orEmpty(), style = MaterialTheme.typography.labelLarge)
              Glyph(R.drawable.ic_handoff, size = 16)
              ProviderMark(target.provider)
              Text(name, style = MaterialTheme.typography.labelLarge)
            }
            Text(stringResource(R.string.handoff_body, name))
            if (session.needsConsent(target.provider)) Text(stringResource(R.string.consent_body, name),
              style = MaterialTheme.typography.bodySmall)
            if (state.input.mentions.isNotEmpty()) Text(stringResource(R.string.handoff_draft),
              style = MaterialTheme.typography.bodySmall)
          }
        }
      }
    },
    confirmButton = {
      if (target != null && ready) Button(onClick = {
        session.handoff(source, target, consent = true)
        dismiss()
      }) { Text(stringResource(R.string.handoff_confirm, name)) }
      else if (failed && ready) TextButton(onClick = { attempt++ }) { Text(stringResource(R.string.search_try)) }
    },
    dismissButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.cancel)) } })
}

@Composable
internal fun HandoffDivider(row: Message, chat: Chat) {
  val source = row.handoffFrom?.resolve(chat) ?: return
  val target = row.endpoint?.resolve(chat) ?: return
  if (source == target || source !in providerNames || target !in providerNames) return
  Row(Modifier.fillMaxWidth().padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(7.dp, Alignment.CenterHorizontally)) {
    HorizontalDivider(Modifier.weight(.45f))
    Text(stringResource(R.string.handoff_divider), style = MaterialTheme.typography.labelMedium,
      color = MaterialTheme.colorScheme.onSurfaceVariant)
    ProviderMark(source, 16)
    Text(row.handoffFrom.model?.ifBlank { null } ?: providerNames.getValue(source), Modifier.weight(1f, false),
      maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelMedium)
    Text("→", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
    ProviderMark(target, 16)
    Text(row.endpoint.model?.ifBlank { null } ?: providerNames.getValue(target), Modifier.weight(1f, false),
      maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelMedium)
    HorizontalDivider(Modifier.weight(.45f))
  }
}
