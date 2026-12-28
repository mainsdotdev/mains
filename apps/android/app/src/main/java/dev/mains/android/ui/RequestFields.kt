package dev.mains.android.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import dev.mains.android.R
import dev.mains.android.core.*
import kotlinx.serialization.json.*

internal val Prompt.title get() = when (this) {
  is Prompt.Question -> R.string.request_question
  is Prompt.Form -> R.string.request_form
  is Prompt.Link -> R.string.request_url
  Prompt.Tool -> R.string.permission
}
internal val Prompt.secret get() = when (this) {
  is Prompt.Form -> fields.any { it.secret }
  is Prompt.Question -> secret
  else -> false
}

@Composable
internal fun ChoiceRow(
  choice: Choice, checked: Boolean, enabled: Boolean, multiple: Boolean = false, onToggle: () -> Unit,
) {
  val colors = MaterialTheme.colorScheme
  Surface(shape = RoundedCornerShape(14.dp), color = if (checked) colors.primaryContainer else colors.surfaceContainer,
    modifier = Modifier.fillMaxWidth().toggleable(checked, enabled,
      role = if (multiple) Role.Checkbox else Role.RadioButton, onValueChange = { onToggle() })) {
    Row(Modifier.padding(horizontal = 14.dp, vertical = 13.dp), verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(12.dp)) {
      if (multiple) Checkbox(checked, onCheckedChange = null, enabled = enabled)
      else RadioButton(checked, onClick = null, enabled = enabled)
      Column(Modifier.weight(1f)) {
        Text(choice.label, style = MaterialTheme.typography.titleSmall)
        choice.description?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant) }
      }
    }
  }
}

@Composable
internal fun AnswerField(
  value: String, label: String, enabled: Boolean, secret: Boolean = false, type: KeyboardType = KeyboardType.Text,
  invalid: Boolean = false, change: (String) -> Unit,
) {
  OutlinedTextField(value, change, enabled = enabled, modifier = Modifier.fillMaxWidth(),
    singleLine = secret || type != KeyboardType.Text, maxLines = if (secret) 1 else 5,
    label = { Text(label) }, shape = RoundedCornerShape(14.dp), isError = invalid,
    visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None,
    keyboardOptions = KeyboardOptions(keyboardType = if (secret) KeyboardType.Password else type,
      autoCorrectEnabled = false))
}

@Composable
private fun ErrorText(text: String) {
  Text(text, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
}

@Composable
internal fun RequestFields(review: Review, available: Boolean, demo: Boolean, choose: (ApprovalAction?) -> Unit) {
  val prompt = review.request.prompt
  val enabled = available && review.delivery != Delivery.SENDING
  when (review.delivery) {
    Delivery.SENDING -> LinearProgressIndicator(Modifier.fillMaxWidth())
    Delivery.REFUSED -> ErrorText(stringResource(R.string.permission_failed))
    Delivery.UNCERTAIN -> {
      ErrorText(stringResource(R.string.permission_unknown))
      Button({ choose(null) }, Modifier.fillMaxWidth(), enabled = available) { Text(stringResource(R.string.permission_check)) }
      return
    }
    Delivery.READY -> Unit
  }
  when (prompt) {
    is Prompt.Question -> {
      var selected by remember { mutableStateOf(emptyList<String>()) }
      var answer by remember { mutableStateOf("") }
      if (prompt.multiple) Text(stringResource(R.string.request_multiple), style = MaterialTheme.typography.bodySmall)
      for (option in prompt.options) {
        ChoiceRow(option, option.value in selected, enabled, prompt.multiple) {
          answer = ""
          selected = when {
            option.value in selected -> selected - option.value
            prompt.multiple -> selected + option.value
            else -> listOf(option.value)
          }
        }
      }
      val tooLong = (if (selected.isEmpty()) answer.trim() else selected.joinToString(", ")).toByteArray().size > MAX_ANSWER
      if (prompt.other) AnswerField(answer, stringResource(if (prompt.options.isEmpty()) R.string.request_answer
        else R.string.request_custom), enabled, prompt.secret, invalid = tooLong) {
        answer = it
        selected = emptyList()
      }
      if (tooLong) ErrorText(stringResource(R.string.answer_too_long))
      Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        OutlinedButton({ choose(Decision.DENY) }, enabled = enabled) { Text(stringResource(R.string.request_skip)) }
        Button({ choose(Answer(selected, answer)) }, Modifier.weight(1f),
          enabled = enabled && !tooLong && (selected.isNotEmpty() || answer.isNotBlank())) {
          Text(stringResource(R.string.request_send))
        }
      }
    }
    is Prompt.Form -> FormFields(prompt, enabled, choose)
    is Prompt.Link -> {
      val handler = LocalUriHandler.current
      var failed by remember { mutableStateOf(false) }
      val url = prompt.url
      if (url != null) {
        Text(url, style = MaterialTheme.typography.bodyMedium)
        Button({
          if (demo || runCatching { handler.openUri(url) }.isSuccess) choose(OpenedLink) else failed = true
        }, Modifier.fillMaxWidth(), enabled = enabled) {
          Text(stringResource(if (demo) R.string.request_link_demo else R.string.request_accept))
        }
      }
      if (url == null || failed) ErrorText(stringResource(R.string.request_url_error))
      OutlinedButton({ choose(Decision.DENY) }, Modifier.fillMaxWidth(), enabled = enabled) {
        Text(stringResource(R.string.request_decline))
      }
    }
    Prompt.Tool -> Unit
  }
}

@Composable
private fun FormFields(form: Prompt.Form, enabled: Boolean, choose: (ApprovalAction) -> Unit) {
  var values by remember { mutableStateOf(form.defaults) }
  var result by remember { mutableStateOf(FormResult()) }
  if (form.unsupported.isNotEmpty()) {
    ErrorText(stringResource(R.string.form_unsupported) + "\n" + form.unsupported.joinToString(", "))
  } else {
    for (field in form.fields) {
      val name = field.name
      val raw = values[name]
      val label = field.label + if (field.required) " *" else ""
      val error = result.errors[name]
      fun update(value: JsonElement?) {
        values = if (value == null) values - name else values + (name to value)
        result = FormResult(errors = result.errors - name)
      }
      Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
        when (field.type) {
          FieldType.TEXT, FieldType.NUMBER -> {
            val keyboard = when {
              field.type == FieldType.NUMBER -> KeyboardType.Decimal
              field.format == "email" -> KeyboardType.Email
              field.format == "uri" -> KeyboardType.Uri
              else -> KeyboardType.Text
            }
            AnswerField(raw.stringValue().orEmpty(), label, enabled, field.secret, keyboard, error != null) {
              update(JsonPrimitive(it))
            }
          }
          FieldType.BOOLEAN -> ChoiceRow(Choice(label), raw == JsonPrimitive(true), enabled, multiple = true) {
            update(JsonPrimitive(raw != JsonPrimitive(true)))
          }
          FieldType.CHOICE, FieldType.MULTIPLE -> {
            Text(label, style = MaterialTheme.typography.titleSmall)
            val multi = field.type == FieldType.MULTIPLE
            val items = (raw as? JsonArray).orEmpty()
            for (choice in field.choices) {
              val item = JsonPrimitive(choice.value)
              val checked = if (multi) item in items else item == raw
              ChoiceRow(choice, checked, enabled, multi) {
                if (multi) update(JsonArray(if (checked) items - item else items + item))
                else update(if (checked) null else item)
              }
            }
          }
        }
        field.description?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        error?.let { ErrorText(stringResource(it.message, it.bound)) }
      }
    }
    result.error?.let { ErrorText(stringResource(it)) }
    Button(onClick = {
      result = form.build(values)
      if (result.answer != null) choose(SubmitForm(values))
    }, enabled = enabled, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.request_submit)) }
  }
  Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
    TextButton({ choose(CancelForm) }, enabled = enabled) { Text(stringResource(R.string.request_cancel)) }
    TextButton({ choose(Decision.DENY) }, enabled = enabled) { Text(stringResource(R.string.request_decline)) }
  }
}
