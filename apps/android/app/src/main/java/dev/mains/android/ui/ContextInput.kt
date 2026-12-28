package dev.mains.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.mains.android.R
import dev.mains.android.core.*
import kotlinx.coroutines.CancellationException

internal fun DraftText.styled(tint: Color) = buildAnnotatedString {
  append(text)
  for (mention in mentions) addStyle(SpanStyle(color = tint, fontWeight = FontWeight.SemiBold,
    background = tint.copy(alpha = .10f)), mention.start, mention.end)
}

private val ContextGroup.label get() = when (this) {
  ContextGroup.PLUGIN -> R.string.ctx_plugins
  ContextGroup.APP -> R.string.ctx_apps
  ContextGroup.SKILL -> R.string.ctx_skills
  ContextGroup.COMMAND -> R.string.ctx_commands
}

@Composable
private fun ContextPicker(state: ChatState, session: ChatSession, trigger: ContextTrigger?,
                          dismiss: () -> Unit, select: (ContextItem) -> Unit) {
  val colors = MaterialTheme.colorScheme
  var filter by remember { mutableStateOf("") }
  var attempt by remember { mutableIntStateOf(0) }
  var catalogue by remember(state.contextRevision, attempt) { mutableStateOf<ContextCatalogue?>(null) }
  LaunchedEffect(state.contextRevision, attempt) {
    catalogue = try {
      session.loadContext(state)
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      ContextCatalogue(failed = true)
    }
  }
  val query = trigger?.query ?: filter
  val groups = remember(catalogue, trigger?.key, query) { catalogue?.groups(trigger?.key, query).orEmpty() }
  BackHandler(onBack = dismiss)
  Column(Modifier.fillMaxWidth()) {
    Row(Modifier.fillMaxWidth().padding(start = 8.dp), verticalAlignment = Alignment.CenterVertically) {
      if (trigger == null) {
        val requester = remember { FocusRequester() }
        LaunchedEffect(Unit) { requester.requestFocus() }
        Glyph(R.drawable.ic_search, size = 17)
        Spacer(Modifier.width(8.dp))
        BasicTextField(value = filter, onValueChange = { filter = it }, singleLine = true,
          modifier = Modifier.weight(1f).focusRequester(requester), cursorBrush = SolidColor(colors.primary),
          textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.onSurface), decorationBox = { field ->
            if (filter.isEmpty()) Text(stringResource(R.string.ctx_search), color = colors.onSurfaceVariant,
              style = MaterialTheme.typography.bodyMedium)
            field()
          })
      } else {
        Text(trigger.key.toString(), style = MaterialTheme.typography.titleMedium, color = colors.primary)
        Spacer(Modifier.width(10.dp))
        Text(stringResource((groups.keys.firstOrNull() ?: when (trigger.key) {
          '/' -> ContextGroup.COMMAND
          '$' -> ContextGroup.SKILL
          else -> ContextGroup.PLUGIN
        }).label), Modifier.weight(1f), style = MaterialTheme.typography.labelLarge)
      }
      if (catalogue == null) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
      IconButton(onClick = dismiss, modifier = Modifier.size(40.dp)) { Glyph(R.drawable.ic_close, R.string.dismiss, 16) }
    }
    if (catalogue?.failed == true) Row(Modifier.padding(start = 8.dp), verticalAlignment = Alignment.CenterVertically) {
      Text(stringResource(R.string.ctx_error), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
      TextButton(onClick = { attempt++ }) { Text(stringResource(R.string.search_try)) }
    } else if (catalogue != null && groups.isEmpty()) {
      Text(stringResource(R.string.ctx_empty), Modifier.padding(8.dp), style = MaterialTheme.typography.bodySmall)
    }
    key(query, trigger?.key) {
      LazyColumn(Modifier.fillMaxWidth().heightIn(max = 182.dp)) {
        groups.forEach { (group, options) ->
          if (group != groups.keys.first() || trigger == null) item {
            Text(stringResource(group.label), Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
              color = colors.onSurfaceVariant, style = MaterialTheme.typography.labelMedium)
          }
          items(options, key = { group.name + ":" + it.name }) { option ->
            Row(Modifier.fillMaxWidth().clickable { select(option) }.heightIn(min = 50.dp)
              .padding(horizontal = 9.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(12.dp)) {
              Box(Modifier.size(23.dp), contentAlignment = Alignment.Center) {
                when (group) {
                  ContextGroup.PLUGIN -> Glyph(R.drawable.ic_plugin, size = 20, color = colors.primary)
                  ContextGroup.APP -> Glyph(R.drawable.ic_device, size = 20, color = colors.primary)
                  else -> Text(group.symbol, color = colors.primary, style = MaterialTheme.typography.titleMedium)
                }
              }
              Column(Modifier.weight(1f)) {
                Text(listOfNotNull(option.title, option.hint).joinToString(" "), maxLines = 1,
                  overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleSmall)
                option.detail?.let {
                  Text(it, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall,
                    color = colors.onSurfaceVariant)
                }
              }
            }
          }
        }
      }
    }
    HorizontalDivider(color = colors.outlineVariant)
  }
}

@Composable
internal fun ContextInput(
  state: ChatState, session: ChatSession, plugins: Boolean, closePlugins: () -> Unit,
  onFocus: (Boolean) -> Unit, leading: @Composable () -> Unit, trailing: @Composable () -> Unit,
) {
  val colors = MaterialTheme.colorScheme
  val keyboard = LocalSoftwareKeyboardController.current
  // Returning from a system picker can restart the session. Reset the editor independently
  // so that the attachment and dictation launchers still receive their pending results.
  val owner = remember(session, state.selection, state.contextScope, state.queue?.edit?.id) { Any() }
  val requester = remember(owner) { FocusRequester() }
  var focused by remember(owner) { mutableStateOf(false) }
  var field by remember(owner) { mutableStateOf(TextFieldValue(state.draft, TextRange(state.draft.length))) }
  var dismissed by remember(owner) { mutableStateOf<ContextTrigger?>(null) }
  val undo = remember(owner) { ArrayDeque<DraftEdit>() }
  val displayed = if (field.text == state.draft) field else TextFieldValue(state.draft, TextRange(state.draft.length))
  if (displayed !== field) SideEffect {
    field = displayed
    undo.clear()
    dismissed = null
  }
  val editable = !state.locked && !state.deleting
  val trigger = if (plugins || !focused || !displayed.selection.collapsed) null else state.input.trigger(displayed.selection.start)
  val scope = state.contextScope
  fun update(input: DraftText, next: TextFieldValue, record: Boolean = true) {
    val current = session.state.value
    if (current.selection != state.selection || current.contextScope != scope || current.locked || current.deleting) return
    if (current.input != input) {
      if (record) {
        if (undo.size >= 32) undo.removeFirst()
        undo.addLast(DraftEdit(current.input, field.selection.start))
      }
      session.edit(input)
      dismissed = null
    }
    field = next
  }
  if (editable && state.online && scope != null && (plugins || trigger != null && trigger != dismissed)) {
    ContextPicker(state, session, trigger, dismiss = {
      dismissed = trigger
      closePlugins()
    }) { item ->
      if (state.input == session.state.value.input && state.contextRevision == session.state.value.contextRevision) {
        val edit = state.input.insert(item, trigger?.start ?: displayed.selection.min, trigger?.end ?: displayed.selection.max, scope)
        update(edit.input, TextFieldValue(edit.input.text, TextRange(edit.caret)))
        closePlugins()
        requester.requestFocus()
        keyboard?.show()
      }
    }
  }
  Row(Modifier.fillMaxWidth().heightIn(min = 50.dp), verticalAlignment = Alignment.CenterVertically) {
    leading()
    key(owner) {
      BasicTextField(
        value = displayed,
        onValueChange = { next ->
          val current = session.state.value.input
          val edit = current.edit(next.text, next.selection.end)
          val selection = if (edit.input.text != next.text) TextRange(edit.caret)
            else TextRange(edit.input.snap(next.selection.start), edit.input.snap(next.selection.end))
          update(edit.input, if (edit.input.text == next.text) next.copy(selection = selection)
            else TextFieldValue(edit.input.text, selection))
        },
        readOnly = !editable, maxLines = 5,
        modifier = Modifier.weight(1f).focusRequester(requester).onFocusChanged {
          focused = it.isFocused
          onFocus(it.isFocused)
          if (it.isFocused) closePlugins()
        }.onPreviewKeyEvent {
          if (it.type == KeyEventType.KeyDown && it.key == Key.Z && it.isCtrlPressed && !it.isShiftPressed) {
            undo.removeLastOrNull()?.let { prior ->
              update(prior.input, TextFieldValue(prior.input.text, TextRange(prior.caret)), record = false)
            }
            true
          } else false
        }.padding(horizontal = 4.dp, vertical = 12.dp),
        textStyle = MaterialTheme.typography.bodyLarge.copy(color = colors.onSurface),
        cursorBrush = SolidColor(colors.primary),
        visualTransformation = VisualTransformation { original ->
          val value = if (original.text == state.draft) state.input.styled(colors.primary) else original
          TransformedText(value, OffsetMapping.Identity)
        },
        decorationBox = { content ->
          Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterStart) {
            if (state.draft.isEmpty()) {
              val hint = when {
                state.creatingGoal -> stringResource(R.string.goal_hint)
                state.selected != null -> stringResource(R.string.nav_continue)
                else -> stringResource(R.string.nav_start, providerNames[state.provider] ?: state.provider ?: "Mains")
              }
              Text(hint, Modifier.align(if (focused) Alignment.CenterStart else Alignment.Center),
                color = colors.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            content()
          }
        },
      )
    }
    trailing()
  }
}
