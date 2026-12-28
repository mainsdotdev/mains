package dev.mains.android.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.SecureFlagPolicy
import dev.mains.android.R
import dev.mains.android.core.*
import kotlinx.coroutines.delay
import kotlinx.serialization.json.*

@Composable
private fun Remaining(end: Long) {
  var seconds by remember(end) { mutableLongStateOf(0) }
  LaunchedEffect(end) {
    do {
      seconds = ((end - System.currentTimeMillis() + 999) / 1000).coerceAtLeast(0)
      delay(1000)
    } while (seconds > 0)
  }
  Text(stringResource(R.string.permission_time, seconds / 60, seconds % 60),
    style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PermissionBar(state: ChatState, session: ChatSession) {
  val chat = state.selected ?: return
  val reviews = state.approvals.reviews.filterNot {
    state.inlineApproval(it.request)
  }
  val colors = MaterialTheme.colorScheme
  if (state.approvals.unavailable) {
    TextButton(onClick = session::refresh) {
      Glyph(R.drawable.ic_refresh, size = 16)
      Spacer(Modifier.width(6.dp))
      Text(stringResource(R.string.request_failed) + " · " + stringResource(R.string.refresh))
    }
    return
  }
  val first = reviews.firstOrNull() ?: return
  val prompt = first.request.prompt
  var open by remember(state.selection) { mutableStateOf<ToolApproval?>(null) }
  val current = reviews.firstOrNull { it.request === open }
  LaunchedEffect(current?.request) { if (current == null) open = null }
  Surface(onClick = { open = first.request }, shape = RoundedCornerShape(18.dp),
    modifier = Modifier.widthIn(max = 740.dp).fillMaxWidth().padding(horizontal = 14.dp, vertical = 5.dp),
    color = colors.primaryContainer) {
    Row(Modifier.padding(horizontal = 15.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(10.dp)) {
      Glyph(when (prompt) {
        is Prompt.Question -> R.drawable.ic_chat
        is Prompt.Form -> R.drawable.ic_note
        is Prompt.Link -> R.drawable.ic_link
        Prompt.Tool -> R.drawable.ic_terminal
      }, size = 22)
      Column(Modifier.weight(1f)) {
        Text(if (reviews.size == 1) stringResource(prompt.title) +
          (if (prompt == Prompt.Tool) " · " + first.request.name else first.request.serverName?.let { " · " + it }.orEmpty())
          else stringResource(R.string.request_count, reviews.size),
          style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Remaining(first.request.expires)
      }
      Text(stringResource(when (prompt) {
        is Prompt.Question -> R.string.request_reply
        is Prompt.Form -> R.string.request_fill
        else -> R.string.review
      }), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold)
      Glyph(R.drawable.ic_next, size = 15)
    }
  }
  if (current != null) {
    ModalBottomSheet(onDismissRequest = { open = null }, containerColor = colors.surface,
      properties = ModalBottomSheetProperties(securePolicy = if (current.request.prompt.secret)
        SecureFlagPolicy.SecureOn else SecureFlagPolicy.Inherit),
      sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
      key(current.request) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, bottom = 24.dp),
          verticalArrangement = Arrangement.spacedBy(14.dp)) {
          Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ProviderMark(chat.provider)
            Text(stringResource(current.request.prompt.title), style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
            Remaining(current.request.expires)
          }
          val tool = current.request
          SelectionContainer {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
              if (tool.prompt == Prompt.Tool) {
                Text(tool.name, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
                if (tool.explanation.isNotBlank()) Text(tool.explanation)
              } else {
                tool.serverName?.let { Text(it, style = MaterialTheme.typography.labelLarge) }
                Text(tool.explanation.ifBlank { tool.name }, style = MaterialTheme.typography.titleLarge,
                  fontWeight = FontWeight.SemiBold)
              }
            }
          }
          if (tool.unchecked || tool.defaultToNo) Text(
            stringResource(if (tool.unchecked) R.string.permission_unchecked else R.string.permission_caution),
            style = MaterialTheme.typography.bodyMedium, color = colors.error)
          val available = !state.locked && !state.awaitingCheck && state.online
          if (tool.prompt == Prompt.Tool) {
            PermissionInput(tool.input)
            PermissionActions(chat.provider, current, available) { session.decide(tool, it) }
          } else {
            RequestFields(current, available, session.demo) { session.decide(tool, it) }
          }
          if (reviews.size > 1) TextButton(onClick = {
            open = reviews[(reviews.indexOf(current) + 1) % reviews.size].request
          }, modifier = Modifier.align(Alignment.CenterHorizontally)) {
            Text(stringResource(R.string.permission_more) + " · " + (reviews.indexOf(current) + 1) + "/" + reviews.size)
            Glyph(R.drawable.ic_next, size = 16)
          }
        }
      }
    }
  }
}

private val pretty = Json { prettyPrint = true }

@Composable
private fun PermissionInput(input: JsonObject) {
  if (input.isEmpty()) return
  val fields = input["args"] as? JsonObject ?: input
  fun field(vararg names: String) = names.firstNotNullOfOrNull { fields.string(it) }
  val command = field("command", "fullCommandText", "cmd")
  val folder = field("cwd", "resolvedWorkingDirectory")
  val path = field("fileName", "filePath", "file_path", "path", "file", "notebook_path")
  val patch = field("diff", "patch", "args", "input")
  val before = field("old_string", "oldString", "old_str")
  val after = field("new_string", "newString", "new_str")
  if (command != null) CodeBlock("Shell", command, wrap = true)
  if (folder != null) {
    Text(stringResource(R.string.permission_folder), style = MaterialTheme.typography.labelLarge)
    SelectionContainer { Text(folder, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodyMedium) }
  }
  if (path != null) SelectionContainer { Text(path, fontFamily = FontFamily.Monospace) }
  val diff = patch ?: listOfNotNull(before?.prependIndent("- "), after?.prependIndent("+ ")).joinToString("\n")
  if (diff.isNotEmpty()) CodeBlock("Diff", diff, diff = true)
  // Keep every field inspectable, even when a provider wraps its arguments.
  val simple = fields === input && command != null &&
    input.keys.all { it == "command" || it == "cwd" } && input.string("command") != null &&
    ("cwd" !in input || input.string("cwd") != null)
  if (!simple) {
    val raw = remember(input) { pretty.encodeToString(JsonObject.serializer(), input) }
    CodeBlock(stringResource(R.string.permission_args), raw, wrap = true)
  }
}

@Composable
private fun PermissionActions(provider: String, review: Review, enabled: Boolean, choose: (Decision?) -> Unit) {
  var confirm by remember { mutableStateOf(false) }
  val colors = MaterialTheme.colorScheme
  when (review.delivery) {
    Delivery.SENDING -> LinearProgressIndicator(Modifier.fillMaxWidth())
    Delivery.UNCERTAIN -> {
      val label = when (review.choice) {
        Decision.ONCE -> R.string.permission_one
        Decision.SESSION -> R.string.permission_session
        else -> R.string.permission_deny
      }
      Text(stringResource(label), style = MaterialTheme.typography.titleSmall)
      Text(stringResource(R.string.permission_unknown), color = colors.error)
      Button(onClick = { choose(null) }, enabled = enabled, modifier = Modifier.fillMaxWidth()) {
        Text(stringResource(R.string.permission_check))
      }
    }
    else -> {
      if (review.delivery == Delivery.REFUSED) Text(stringResource(R.string.permission_failed), color = colors.error)
      Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        OutlinedButton({ choose(Decision.DENY) }, enabled = enabled, modifier = Modifier.weight(1f)) {
          Text(stringResource(R.string.permission_deny), color = colors.error)
        }
        Button({ choose(Decision.ONCE) }, enabled = enabled, modifier = Modifier.weight(1.45f)) {
          Text(stringResource(R.string.permission_one))
        }
      }
      if (review.request.allowsSession(provider)) {
        TextButton({ confirm = true }, modifier = Modifier.fillMaxWidth(), enabled = enabled) {
          Text(stringResource(R.string.permission_session))
        }
        if (confirm) AlertDialog(onDismissRequest = { confirm = false },
          title = { Text(stringResource(R.string.permission_session)) },
          text = { Text(stringResource(R.string.permission_confirm)) },
          confirmButton = {
            TextButton({ confirm = false; choose(Decision.SESSION) }, enabled = enabled) {
              Text(stringResource(R.string.permission_session))
            }
          },
          dismissButton = { TextButton({ confirm = false }) { Text(stringResource(R.string.cancel)) } })
      }
    }
  }
}
