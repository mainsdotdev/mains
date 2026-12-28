package dev.mains.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.mains.android.R
import dev.mains.android.core.*

private val ChatAction.label get() = when (this) {
  ChatAction.HANDOFF -> R.string.handoff
  ChatAction.PIN -> R.string.chat_pin
  ChatAction.UNPIN -> R.string.chat_unpin
  ChatAction.RENAME -> R.string.chat_rename
  ChatAction.MOVE -> R.string.chat_move
  ChatAction.DELETE -> R.string.chat_delete
  ChatAction.ARCHIVE -> R.string.chat_archive
}

private val ChatAction.icon get() = when (this) {
  ChatAction.HANDOFF -> R.drawable.ic_handoff
  ChatAction.PIN -> R.drawable.ic_pin
  ChatAction.UNPIN -> R.drawable.ic_unpin
  ChatAction.RENAME -> R.drawable.ic_rename
  ChatAction.MOVE -> R.drawable.ic_folder
  ChatAction.DELETE -> R.drawable.ic_trash
  ChatAction.ARCHIVE -> R.drawable.ic_archive
}

@Composable
internal fun ChangeBar(state: ChatState, session: ChatSession) {
  val pending = state.change
  if (pending == null && !state.changeRefused) return
  val colors = MaterialTheme.colorScheme
  Surface(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
    color = colors.surfaceContainer, shape = RoundedCornerShape(16.dp)) {
    Row(Modifier.padding(start = 14.dp, end = 5.dp).heightIn(min = 48.dp),
      verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
      val label = when {
        pending == null -> R.string.chat_refused
        pending.action == ChatAction.HANDOFF -> if (pending.uncertain) R.string.handoff_unknown else R.string.handoff_pending
        pending.uncertain && pending.action == ChatAction.DELETE -> R.string.delete_check
        pending.uncertain -> R.string.chat_uncertain
        else -> R.string.chat_in_progress
      }
      Column(Modifier.weight(1f).padding(vertical = 9.dp)) {
        if (pending?.uncertain == true && pending.action == ChatAction.DELETE) {
          Text(pending.title.ifBlank { stringResource(R.string.untitled) }, style = MaterialTheme.typography.labelLarge,
            maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        Text(stringResource(label), style = MaterialTheme.typography.bodySmall)
      }
      when {
        pending == null -> IconButton(onClick = session::dismissChangeError) { Glyph(R.drawable.ic_close, R.string.dismiss, 18) }
        pending.uncertain -> TextButton(onClick = session::checkChange, enabled = state.online && !state.locked) {
          Text(stringResource(R.string.chat_check))
        }
        else -> CircularProgressIndicator(Modifier.padding(12.dp).size(18.dp), strokeWidth = 2.dp)
      }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ChatOptions(
  item: Chat, state: ChatState, session: ChatSession, openMenu: (() -> Unit)? = null, dismiss: () -> Unit,
) {
  val source = remember(item.id) { state }
  val chat = state.directory.chats.find { it.id == item.id }
  val focus = LocalFocusManager.current
  val colors = MaterialTheme.colorScheme
  var dialog by remember(item.id) { mutableStateOf<ChatAction?>(null) }
  LaunchedEffect(Unit) { focus.clearFocus() }
  if (chat == null || !item.sameTarget(chat) || source.directory.account != state.directory.account || item.title != chat.title ||
    dialog == ChatAction.MOVE && item.project != chat.project) {
    LaunchedEffect(Unit) { dismiss() }
    return
  }
  fun submit(action: ChatAction, name: String = "") {
    session.changeChat(source, item, action, name)
    dismiss()
  }
  when (dialog) {
    ChatAction.HANDOFF -> HandoffDialog(state, session, dismiss)
    ChatAction.RENAME -> {
      var value by remember { mutableStateOf(TextFieldValue(chat.title, TextRange(0, chat.title.length))) }
      val text = value.text.trim()
      val enabled = state.canChange(chat, ChatAction.RENAME) && text.length in 1..MAX_TITLE && text != chat.title
      val requester = remember { FocusRequester() }
      AlertDialog(onDismissRequest = dismiss, title = { Text(stringResource(R.string.chat_rename)) }, text = {
        OutlinedTextField(value, { value = it }, Modifier.fillMaxWidth().focusRequester(requester),
          singleLine = true, label = { Text(stringResource(R.string.chat_name)) },
          supportingText = { Text(text.length.toString() + " / " + MAX_TITLE) }, isError = text.length > MAX_TITLE,
          keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
          keyboardActions = KeyboardActions(onDone = { if (enabled) submit(ChatAction.RENAME, text) }))
        LaunchedEffect(Unit) { requester.requestFocus() }
      }, confirmButton = {
        Button(enabled = enabled, onClick = { submit(ChatAction.RENAME, text) }) { Text(stringResource(R.string.settings_save)) }
      }, dismissButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.cancel)) } })
    }
    ChatAction.MOVE -> ProjectPicker(R.string.chat_move, state.directory.collections, chat.project,
      state.canChange(chat, ChatAction.MOVE), dismiss) { destination ->
      session.changeChat(source, item, ChatAction.MOVE, collectionId = destination)
      dismiss()
    }
    ChatAction.DELETE -> AlertDialog(onDismissRequest = dismiss,
      icon = { Glyph(R.drawable.ic_trash, size = 26, color = colors.error) },
      title = { Text(stringResource(R.string.chat_confirm_delete)) },
      text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
          val label = if (session.demo) R.string.chat_delete_demo else R.string.chat_delete_info
          Text(stringResource(label, chat.title.ifBlank { stringResource(R.string.untitled) }))
          Text(stringResource(R.string.chat_delete_local))
        }
      },
      confirmButton = {
        Button(enabled = state.canChange(chat, ChatAction.DELETE), onClick = { submit(ChatAction.DELETE) },
          colors = ButtonDefaults.buttonColors(containerColor = colors.error, contentColor = colors.onError)) {
          Text(stringResource(R.string.chat_delete))
        }
      },
      dismissButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.cancel)) } })
    ChatAction.ARCHIVE -> AlertDialog(onDismissRequest = dismiss,
      icon = { Glyph(R.drawable.ic_archive, size = 26) },
      title = { Text(stringResource(R.string.chat_confirm_archive)) },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
          Text(stringResource(R.string.chat_archive_info, chat.title.ifBlank { stringResource(R.string.untitled) }))
          if (chat.id in state.queues) Text(stringResource(R.string.chat_archive_queue))
        }
      },
      confirmButton = {
        Button(enabled = state.canChange(chat, ChatAction.ARCHIVE), onClick = { submit(ChatAction.ARCHIVE) }) {
          Text(stringResource(R.string.chat_archive))
        }
      },
      dismissButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.cancel)) } })
    else -> ModalBottomSheet(onDismissRequest = dismiss, containerColor = colors.surface,
      sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
      Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp).padding(bottom = 22.dp)) {
        Row(Modifier.padding(start = 10.dp, bottom = 12.dp), verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(12.dp)) {
          ProviderMark(chat.provider, 23)
          Column(Modifier.weight(1f)) {
            Text(chat.title.ifBlank { stringResource(R.string.untitled) }, maxLines = 2, overflow = TextOverflow.Ellipsis,
              style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            Text(listOfNotNull(providerNames[chat.provider], chat.model, stringResource(chat.mode.label),
              state.directory.projects(chat.mode).find { it.id == chat.project }?.name,
              state.directory.workspace(chat.project)?.branch?.takeIf { chat.mode == Mode.CODE }).joinToString(" · "),
              style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
          }
          RoundAction(R.drawable.ic_close, R.string.dismiss, dismiss, diameter = 38, size = 18)
        }
        if (openMenu != null) Row(Modifier.fillMaxWidth().padding(bottom = 10.dp),
          horizontalArrangement = Arrangement.spacedBy(12.dp)) {
          @Composable
          fun Shortcut(icon: Int, label: Int, action: () -> Unit) {
            Surface(onClick = { dismiss(); action() }, enabled = !state.locked, modifier = Modifier.weight(1f), color = chromeFill(),
              contentColor = colors.onSurface, border = chromeBorder(), shape = RoundedCornerShape(25.dp)) {
              Row(Modifier.heightIn(min = 48.dp).padding(horizontal = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
                verticalAlignment = Alignment.CenterVertically) {
                Glyph(icon, size = 20)
                Text(stringResource(label), style = MaterialTheme.typography.labelLarge)
              }
            }
          }
          Shortcut(R.drawable.ic_sidebar, R.string.open_menu, openMenu)
          Shortcut(R.drawable.ic_compose, R.string.new_chat) { session.home() }
        }
        val pin = if (chat.pinned) ChatAction.UNPIN else ChatAction.PIN
        val note = when {
          !state.online -> state.link.label
          chat.readOnly -> R.string.readonly
          state.change != null || state.queues[chat.id]?.mutable == false ||
            chat.id in state.unknownSettings || chat.id in state.approvals.unconfirmed ||
            state.receipt?.run == chat.id && state.awaitingCheck -> R.string.chat_blocked
          chat.active -> R.string.chat_archive_active
          !state.directory.organization || chat.mode == Mode.CODE && !state.directory.codePins -> R.string.chat_unsupported
          else -> null
        }
        Surface(color = colors.surfaceContainerLow, shape = RoundedCornerShape(20.dp)) {
          Column {
            if (state.selectedId == chat.id) ForkAction(state, session, dismiss = dismiss)
            val actions = buildList {
              add(pin)
              if (chat == state.selected && state.supportsHandoff) add(ChatAction.HANDOFF)
              add(ChatAction.RENAME)
              if (chat.mode != Mode.CODE) add(ChatAction.MOVE)
              add(ChatAction.ARCHIVE)
              add(ChatAction.DELETE)
            }
            for (action in actions) {
              val enabled = state.canChange(chat, action)
              if (action != pin) HorizontalDivider(Modifier.padding(start = 52.dp), color = colors.onSurface.copy(alpha = .08f))
              Row(Modifier.fillMaxWidth().clickable(enabled = enabled) {
                if (action == pin) submit(action) else dialog = action
              }.heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.CenterVertically) {
                val tint = when {
                  !enabled -> colors.onSurfaceVariant.copy(alpha = .55f)
                  action == ChatAction.DELETE -> colors.error
                  else -> colors.onSurface
                }
                Glyph(action.icon, size = 20, color = tint)
                Text(stringResource(action.label), color = tint)
              }
            }
          }
        }
        if (note != null) Text(stringResource(note), Modifier.padding(start = 10.dp, top = 12.dp),
          style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
      }
    }
  }
}
