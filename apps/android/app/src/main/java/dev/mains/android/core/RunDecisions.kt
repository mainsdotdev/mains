package dev.mains.android.core

import java.util.UUID
import kotlinx.serialization.json.*

internal sealed interface Proposal {
  val id: Long
}
internal data class Question(val title: String, val options: List<String>)
internal data class Questions(override val id: Long, val items: List<Question>) : Proposal
internal enum class PlanStatus { PENDING, APPLIED, DISMISSED, FAILED }
internal data class Plan(
  override val id: Long, val text: String, val status: PlanStatus, val exit: Boolean, val full: Reference? = null, val latest: Boolean = true,
) : Proposal

internal fun String.toolKey() = lowercase().filterNot { it.isWhitespace() || it == '-' || it == '_' }

internal fun JsonElement?.unwrapped(): JsonObject? {
  var value = this
  repeat(2) {
    val raw = value.stringValue() ?: return value as? JsonObject
    value = runCatching { Json.parseToJsonElement(raw) }.getOrNull()
  }
  return value as? JsonObject
}

internal fun planProposal(row: JsonObject): Plan? {
  val key = row.string("toolName")?.toolKey() ?: return null
  if (key !in setOf("plan", "createplan", "exitplanmode")) return null
  val id = row.positiveId("id") ?: return null
  val input = row["input"].unwrapped() ?: return null
  val full = when (input.string("type")) {
    "mains/deferred-plan" -> Reference(Source.PLAN, id)
    "mains/deferred-tool-output" -> Reference(Source.INPUT, id)
    else -> null
  }
  val text = if (full != null) input.string("preview").orEmpty() else input.string("plan")?.takeIf { it.isNotBlank() } ?: return null
  val marker = (row["metadata"] as? JsonObject)?.string("planStatus") ?: row["output"].unwrapped()?.string("planStatus")
  val status = when (marker) {
    "applied" -> PlanStatus.APPLIED
    "dismissed" -> PlanStatus.DISMISSED
    "pending" -> PlanStatus.PENDING
    null -> if (row.string("status") in setOf("error", "failed")) PlanStatus.FAILED else PlanStatus.PENDING
    else -> PlanStatus.FAILED
  }
  return Plan(id, text, status, key == "exitplanmode", full)
}

private fun JsonObject.answerId(clientId: String?): Long? {
  val id = positiveId("artifactId") ?: return null
  val values = this["answers"] as? JsonArray ?: return null
  return id.takeIf { clientId == "codex-async-answer-" + id && values.isNotEmpty() &&
    values.all { !it.stringValue().isNullOrBlank() } }
}

// The newest ordinary user prompt supersedes older questions. Structured
// replies are correlated by both artifact and client message identity.
internal fun latestQuestions(artifacts: JsonArray): Questions? {
  val answered = mutableSetOf<Long>()
  val rows = artifacts.mapNotNull { it as? JsonObject }.sortedWith(
    compareByDescending<JsonObject> { it.timestamp("createdAt") ?: 0 }.thenByDescending { it.positiveId("id") ?: 0 })
  for (row in rows) {
    val meta = row["metadata"] as? JsonObject ?: JsonObject(emptyMap())
    if (!meta.foreground()) continue
    if (row.string("kind") == "user-prompt") {
      val reply = meta["asyncQuestionReply"] as? JsonObject
      answered.add(reply?.answerId(meta.string("clientUserMessageId")) ?: return null)
      continue
    }
    if (meta.string("source") != "codex_async_questions") continue
    val id = row.positiveId("id") ?: continue
    val saved = meta["asyncQuestionAnswer"] as? JsonObject
    val state = meta["asyncQuestionState"] as? JsonObject
    if (id in answered || saved?.answerId(saved.string("clientUserMessageId")) == id ||
      state?.flag("dismissed") == true || state?.positiveId("supersededBy") != null) continue
    val questions = (meta["questions"] as? JsonArray)?.mapNotNull {
      val item = it as? JsonObject ?: return@mapNotNull null
      val title = item.string("title")?.trim()?.takeIf(String::isNotEmpty) ?: return@mapNotNull null
      val options = (item["options"] as? JsonArray).orEmpty().mapNotNull { it.stringValue()?.trim()?.takeIf(String::isNotEmpty) }
      Question(title, options)
    }.orEmpty()
    if (questions.isNotEmpty()) return Questions(id, questions)
  }
  return null
}

internal enum class RunAction(val channel: String) {
  ANSWER("runs:answerAsyncQuestions"), SKIP("runs:dismissAsyncQuestions"),
  APPLY("runs:decidePlan"), DISMISS("runs:decidePlan");
  val sharesData get() = this == ANSWER || this == APPLY
}

internal data class RunReceipt(val run: String, val id: Long, val action: RunAction, val delivery: Delivery) {
  val plan get() = action == RunAction.APPLY || action == RunAction.DISMISS
  fun matches(proposal: Proposal) = id == proposal.id && plan == (proposal is Plan)
}

internal class RunDecision private constructor(
  val receipt: RunReceipt, val payload: JsonObject, val commandId: String = UUID.randomUUID().toString(),
) {
  val checking get() = payload.flag("checkOnly")
  val args = JsonArray(listOf(payload))
  val channel get() = receipt.action.channel

  fun checkDelivery() = if (receipt.action == RunAction.SKIP) this
    else RunDecision(receipt, JsonObject(payload + ("checkOnly" to JsonPrimitive(true))))

  fun verify(result: JsonElement): PlanStatus? {
    val data = result as? JsonObject
    if (receipt.action == RunAction.ANSWER && data?.flag("accepted") != true) throw UnknownDelivery()
    if (!receipt.plan) return null
    return when (data?.string("status")) {
      "applied" -> if (checking || receipt.action == RunAction.APPLY) PlanStatus.APPLIED else throw UnknownDelivery()
      "dismissed" -> if (checking || receipt.action == RunAction.DISMISS) PlanStatus.DISMISSED else throw UnknownDelivery()
      else -> throw UnknownDelivery()
    }
  }

  companion object {
    fun create(
      account: String, chat: Chat, proposal: Proposal, action: RunAction,
      answers: List<String> = emptyList(), approval: ApprovalKey? = null,
    ): RunDecision? {
      if (account.isBlank() || chat.readOnly || proposal.id <= 0) return null
      val receipt = RunReceipt(chat.id, proposal.id, action, Delivery.SENDING)
      val body = buildJsonObject {
        put("runId", chat.id)
        put("accountId", account)
        when (proposal) {
          is Questions -> {
            if (receipt.plan) return null
            put("artifactId", proposal.id)
            if (action == RunAction.ANSWER) {
              val values = answers.map { it.trim() }
              if (values.size != proposal.items.size || values.isEmpty() ||
                values.any { it.isBlank() || it.toByteArray().size > 32000 }) return null
              put("answers", JsonArray(values.map(::JsonPrimitive)))
            }
          }
          is Plan -> {
            if (!receipt.plan || proposal.status != PlanStatus.PENDING) return null
            put("toolCallId", proposal.id)
            put("decision", if (action == RunAction.APPLY) "apply" else "dismiss")
            if (proposal.exit && chat.provider == "claude_code") {
              if (!chat.active || approval?.run != chat.id || approval.token.isNullOrBlank()) return null
              put("approvalRequestId", approval.request)
              put("approvalToken", approval.token)
            } else if (chat.active) return null
          }
        }
      }
      return RunDecision(receipt, body)
    }
  }
}

internal fun ToolApproval.isPlanExit() = prompt == Prompt.Tool && name.toolKey() == "exitplanmode"

internal fun ChatState.liveExit() = approvals.reviews.map { it.request }.singleOrNull {
  it.isPlanExit() && it.key.run == selectedId && it.key.token != null && it.expires > System.currentTimeMillis()
}

// Suppress the generic ExitPlanMode card only when the live request actually
// has a matching plan card. Older computers can still ask for tool approval.
internal fun ChatState.inlineApproval(request: ToolApproval): Boolean {
  if (!request.isPlanExit() || selected?.provider != "claude_code" || !directory.planDecisions) return false
  if (!historyReady) return true
  val plan = messages.mapNotNull { it.proposal as? Plan }.maxByOrNull { it.id } ?: return false
  return plan.exit && offers(plan) && liveExit()?.key == request.key
}

internal fun ChatState.offers(proposal: Proposal): Boolean {
  val chat = selected ?: return false
  if (!online || !historyReady || history.newer || match != null || !approvals.loaded || chat.readOnly || directory.account.isBlank()) return false
  return when (proposal) {
    is Questions -> approvals.reviews.isEmpty() && messages.any { it.proposal == proposal }
    is Plan -> {
      if (!proposal.latest || !directory.planDecisions || proposal.status != PlanStatus.PENDING ||
        messages.mapNotNull { it.proposal as? Plan }.maxByOrNull { it.id } != proposal) return false
      if (chat.provider == "claude_code" && proposal.exit) chat.active && liveExit() != null else !chat.active
    }
  }
}
