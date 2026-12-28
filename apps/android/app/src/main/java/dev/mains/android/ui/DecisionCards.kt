package dev.mains.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.mains.android.R
import dev.mains.android.core.*

@Composable
private fun Consent(providerId: String, plan: Boolean, dismiss: () -> Unit, confirm: () -> Unit) {
  val provider = providerNames[providerId] ?: providerId
  AlertDialog(onDismissRequest = dismiss,
    title = { Text(stringResource(R.string.consent_title, provider)) },
    text = { Text(stringResource(if (plan) R.string.plan_consent_body else R.string.consent_body, provider)) },
    confirmButton = { TextButton(confirm) { Text(stringResource(if (plan) R.string.plan_consent else R.string.allow_send)) } },
    dismissButton = { TextButton(dismiss) { Text(stringResource(R.string.cancel)) } })
}

@Composable
internal fun PlanCard(plan: Plan, state: ChatState, session: ChatSession) {
  val chat = state.selected ?: return
  val colors = MaterialTheme.colorScheme
  val pending = plan.status == PlanStatus.PENDING
  var expanded by remember(plan.id, plan.status) { mutableStateOf(pending) }
  var consent by remember(state.selection, plan, state.liveExit()?.key) { mutableStateOf<ChatState?>(null) }
  val label = when (plan.status) {
    PlanStatus.PENDING -> R.string.plan_pending
    PlanStatus.APPLIED -> R.string.plan_applied
    PlanStatus.DISMISSED -> R.string.plan_dismissed
    PlanStatus.FAILED -> R.string.failed
  }
  val offered = state.offers(plan)
  Surface(color = colors.surfaceContainer, shape = RoundedCornerShape(20.dp), modifier = Modifier.fillMaxWidth()) {
    Column {
      Row(Modifier.fillMaxWidth().clickable { expanded = !expanded }.padding(horizontal = 16.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
        Glyph(R.drawable.ic_note, size = 19, color = colors.primary)
        Text(stringResource(R.string.plan_title), style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
        if (!pending || offered) Text(stringResource(label), style = MaterialTheme.typography.labelMedium,
          color = if (plan.status == PlanStatus.FAILED) colors.error else colors.onSurfaceVariant)
        Glyph(if (expanded) R.drawable.ic_down else R.drawable.ic_next, size = 16)
      }
      if (expanded) {
        if (plan.text.isNotBlank()) Box(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 14.dp)
          .heightIn(max = 360.dp).verticalScroll(rememberScrollState())) { MarkdownText(plan.text) }
        plan.full?.let { FullContent(chat.id, it, session, plan = true, enabled = state.online) }
        if (offered) {
          HorizontalDivider(color = colors.outlineVariant)
          if (state.receipt?.matches(plan) == true && state.receipt.delivery == Delivery.REFUSED)
            Text(stringResource(R.string.request_refused), Modifier.padding(12.dp), color = colors.error)
          Row(Modifier.fillMaxWidth().padding(12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
            OutlinedButton({ session.submitDecision(state, plan, RunAction.DISMISS) }, enabled = state.canDecide) {
              Text(stringResource(R.string.plan_dismiss))
            }
            Button({
              if (session.needsConsent(chat.provider)) consent = state
              else session.submitDecision(state, plan, RunAction.APPLY)
            }, enabled = state.canDecide) { Text(stringResource(R.string.plan_apply)) }
          }
        }
      }
    }
  }
  consent?.takeIf { offered && state.canDecide }?.let { source ->
    Consent(chat.provider, true, { consent = null }) {
      consent = null
      session.submitDecision(source, plan, RunAction.APPLY, consent = true)
    }
  }
}

@Composable
internal fun DecisionBar(state: ChatState, session: ChatSession) {
  val chat = state.selected ?: return
  if (!state.online || chat.readOnly) return
  if (state.awaitingCheck) {
    Surface(color = MaterialTheme.colorScheme.surfaceContainer, shape = RoundedCornerShape(16.dp),
      modifier = Modifier.padding(horizontal = 14.dp)) {
      Row(Modifier.padding(horizontal = 12.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.request_check), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
        TextButton(session::checkDecision, enabled = !state.locked) { Text(stringResource(R.string.permission_check)) }
      }
    }
    return
  }
  if (state.deciding) LinearProgressIndicator(Modifier.fillMaxWidth())
  PermissionBar(state, session)
  val questions = state.messages.firstNotNullOfOrNull { it.proposal as? Questions } ?: return
  if (state.offers(questions)) key(questions, state.selection) { QuestionsBar(chat, questions, state, session) }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun QuestionsBar(chat: Chat, questions: Questions, state: ChatState, session: ChatSession) {
  var open by remember { mutableStateOf(false) }
  var consent by remember { mutableStateOf<ChatState?>(null) }
  var index by remember { mutableIntStateOf(0) }
  val items = questions.items
  val answers = remember { mutableStateListOf<String>().apply { repeat(items.size) { add("") } } }
  val question = items[index]
  val colors = MaterialTheme.colorScheme
  Surface(onClick = { open = true }, shape = RoundedCornerShape(18.dp), color = colors.primaryContainer,
    modifier = Modifier.widthIn(max = 740.dp).fillMaxWidth().padding(horizontal = 14.dp, vertical = 5.dp)) {
    Row(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(10.dp)) {
      Glyph(R.drawable.ic_chat, size = 20)
      Column(Modifier.weight(1f)) {
        Text(stringResource(R.string.request_question) + " · " + (index + 1) + "/" + items.size,
          style = MaterialTheme.typography.labelMedium)
        Text(question.title, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
      }
      Text(stringResource(R.string.request_reply), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold)
      Glyph(R.drawable.ic_next, size = 15)
    }
  }
  if (!open) return
  ModalBottomSheet(onDismissRequest = { open = false }, containerColor = colors.surface,
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, bottom = 24.dp),
      verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.request_question) + " · " + (index + 1) + "/" + items.size,
          style = MaterialTheme.typography.labelLarge, modifier = Modifier.weight(1f))
        TextButton({ session.submitDecision(state, questions, RunAction.SKIP) }, enabled = state.canDecide) {
          Text(stringResource(R.string.request_skip))
        }
      }
      LinearProgressIndicator(progress = { (index + 1f) / items.size }, modifier = Modifier.fillMaxWidth())
      Text(question.title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
      val enabled = state.canDecide
      val answer = answers[index]
      val tooLong = answer.trim().toByteArray().size > 32_000
      key(index) {
        question.options.forEach { option ->
          ChoiceRow(Choice(option), answer == option, enabled) { answers[index] = option }
        }
        AnswerField(answer, stringResource(if (question.options.isEmpty()) R.string.request_answer else R.string.request_custom),
          enabled, invalid = tooLong) { answers[index] = it }
      }
      if (tooLong) Text(stringResource(R.string.answer_too_long), color = colors.error)
      if (state.receipt?.matches(questions) == true && state.receipt.delivery == Delivery.REFUSED)
        Text(stringResource(R.string.request_refused), color = colors.error)
      if (state.deciding) LinearProgressIndicator(Modifier.fillMaxWidth())
      val last = index == items.lastIndex
      Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        if (index > 0) OutlinedButton({ index-- }, enabled = enabled) { Text(stringResource(R.string.request_previous)) }
        Button({
          if (!last) index++
          else if (session.needsConsent(chat.provider)) consent = state
          else session.submitDecision(state, questions, RunAction.ANSWER, answers.toList())
        }, Modifier.weight(1f), enabled = enabled && !tooLong && answer.isNotBlank()) {
          Text(stringResource(if (last) R.string.request_send_all else R.string.request_next))
        }
      }
    }
  }
  consent?.let { source ->
    Consent(chat.provider, false, { consent = null }) {
      consent = null
      session.submitDecision(source, questions, RunAction.ANSWER, answers.toList(), consent = true)
    }
  }
}
