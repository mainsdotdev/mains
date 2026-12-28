package dev.mains.android.core

import java.util.UUID
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

internal sealed interface ApprovalAction
internal enum class Decision : ApprovalAction { DENY, ONCE, SESSION }
internal data class Answer(val selected: List<String>, val text: String) : ApprovalAction
internal data class SubmitForm(val values: Map<String, JsonElement>) : ApprovalAction
internal data object CancelForm : ApprovalAction
internal data object OpenedLink : ApprovalAction
internal enum class Delivery { READY, SENDING, UNCERTAIN, REFUSED }
internal data class ApprovalKey(val run: String, val request: String, val token: String?)

internal data class ToolApproval(
  val key: ApprovalKey, val name: String, val input: JsonObject, val explanation: String,
  val expires: Long, val defaultToNo: Boolean, val onceOnly: Boolean, val unchecked: Boolean,
  val prompt: Prompt = Prompt.Tool, val serverName: String? = null,
) {
  fun allowsSession(provider: String) = prompt == Prompt.Tool && provider == "codex" && !onceOnly && !unchecked

  companion object {
    fun parse(row: JsonObject): ToolApproval? {
      fun field(key: String) = row.string(key)?.takeIf { it.isNotBlank() }
      fun missing(key: String) = row[key] == null || row[key] == JsonNull ||
        row[key] == buildJsonObject { put("\$undefined", true) }
      for (flag in listOf("autoModeUnchecked", "defaultToNo", "suppressAlwaysAllowRule", "multiSelect", "isSecret", "isOther")) {
        if (!missing(flag) && row[flag] !in listOf(JsonPrimitive(true), JsonPrimitive(false))) return null
      }
      val key = ApprovalKey(field("runId") ?: return null, field("requestId") ?: return null,
        if (missing("approvalToken")) null else field("approvalToken") ?: return null)
      val expires = (row["expiresAt"] as? JsonPrimitive)?.longOrNull ?: return null
      val input = if (missing("toolInput")) JsonObject(emptyMap()) else row["toolInput"] as? JsonObject ?: return null
      val name = field("toolName") ?: return null
      val prompt = when (row.string("kind")) {
        "tool_approval" -> Prompt.Tool
        "ask_user" -> {
          val options = if (missing("options")) emptyList() else (row["options"] as? JsonArray)?.map {
            val option = it as? JsonObject ?: return null
            Choice(option.string("label")?.takeUnless(String::isBlank) ?: return null,
              description = option.string("description"))
          } ?: return null
          Prompt.Question(options, row.flag("multiSelect"), options.isEmpty() || row.flag("isOther"), row.flag("isSecret"))
        }
        "elicitation" -> when (field("elicitationMode")) {
          "url" -> Prompt.Link(field("url")?.let(Markdown::webLink))
          "form", null -> parseForm(row["requestedSchema"])
          else -> return null
        }
        else -> return null
      }
      val explanation = listOfNotNull(field("header"), field("question") ?: input.string("message"), field("description"))
        .filterNot { it == name }.distinct().joinToString("\n")
      return ToolApproval(key, name, input, explanation, expires, row.flag("defaultToNo"),
        row.flag("suppressAlwaysAllowRule"), row.flag("autoModeUnchecked"), prompt, field("serverName"))
    }
  }
}

internal fun ToolApproval.command(action: ApprovalAction): ApprovalCommand? {
  if (action == Decision.DENY) return ApprovalCommand(key, Decision.DENY)
  return when (prompt) {
    Prompt.Tool -> (action as? Decision)?.let { ApprovalCommand(key, it) }
    is Prompt.Question -> {
      if (action !is Answer) return null
      val answer = if (action.selected.isNotEmpty()) {
        if (action.text.isNotEmpty() || !prompt.multiple && action.selected.size != 1 ||
          action.selected.distinct().size != action.selected.size ||
          action.selected.any { label -> prompt.options.none { it.value == label } }) return null
        action.selected.joinToString(", ")
      } else if (prompt.other) action.text.trim() else return null
      if (answer.isBlank() || answer.toByteArray().size > MAX_ANSWER) return null
      ApprovalCommand(key, Decision.ONCE, answer)
    }
    is Prompt.Form -> when (action) {
      CancelForm -> ApprovalCommand(key, Decision.DENY, "cancel")
      is SubmitForm -> prompt.build(action.values).answer?.let { ApprovalCommand(key, Decision.ONCE, it) }
      else -> null
    }
    is Prompt.Link -> if (action == OpenedLink && prompt.url != null) ApprovalCommand(key, Decision.ONCE) else null
  }
}

internal class ApprovalCommand(val key: ApprovalKey, val decision: Decision, answer: String? = null) {
  val id = UUID.randomUUID().toString()
  val args = buildJsonArray {
    addJsonObject {
      put("requestId", key.request)
      key.token?.let { put("approvalToken", it) }
      put("approved", decision != Decision.DENY)
      if (decision == Decision.SESSION) put("answer", "acceptForSession")
      else if (answer != null) put("answer", answer)
    }
  }
}

internal data class Review(val request: ToolApproval, val delivery: Delivery, val choice: Decision?)
internal data class ApprovalState(
  val waiting: Set<String> = emptySet(), val reviews: List<Review> = emptyList(), val unavailable: Boolean = false,
  val loaded: Boolean = false, val toolRuns: Set<String> = emptySet(),
  val unconfirmed: Set<String> = emptySet(),
)

// Owned by one pairing and confined to the ChatSession dispatcher. Pushes are
// invalidations, never instructions to display or authorize the push payload.
internal class Approvals(
  private val scope: CoroutineScope,
  private val publish: (ApprovalState) -> Unit,
  private val changed: () -> Unit,
) {
  private var server: Backend? = null
  private var account = ""
  private var chat: Chat? = null
  private var index = mapOf<ApprovalKey, Long>()
  private var prompts = emptyList<ToolApproval>()
  private val attempts = mutableMapOf<ApprovalKey, ApprovalCommand>()
  private val sending = mutableMapOf<ApprovalKey, Job>()
  private val refused = mutableSetOf<ApprovalKey>()
  private var read: Job? = null
  private var indexDirty = false
  private var expiry: Job? = null
  private var loaded = false
  private var tools = emptySet<ApprovalKey>()
  private var unavailable = false

  fun attach(backend: Backend?, owner: String, selected: Chat?, refresh: Boolean = false) {
    val next = selected?.takeUnless { it.readOnly }
    val switch = owner != account || server !== backend
    val move = next?.id != chat?.id || next?.provider != chat?.provider || next?.spaceId != chat?.spaceId
    if (!switch && !move && !refresh) return
    if (switch) {
      indexDirty = true
      sending.values.forEach { it.cancel() }
      sending.clear()
      refused.clear()
      if (account != owner) attempts.clear()
      index = emptyMap()
    }
    account = owner
    server = backend
    chat = next
    if (switch || move) {
      read?.cancel()
      prompts = emptyList()
      unavailable = false
      loaded = false
      show()
    }
    if (switch || refresh || next != null || indexDirty) reload(all = switch || refresh)
  }

  fun event(push: Push) {
    val row = push.payload
    val id = row.string("requestId")
    val token = row.string("approvalToken")
    if (id != null && push.channel == "runs:toolApprovalResolved") {
      val keys = (index.keys + attempts.keys).filter {
        it.request == id && (token == null || it.token == token)
      }
      for (key in keys) remove(key)
      if (keys.isNotEmpty()) show()
      changed()
    }
    reload(all = true)
  }

  fun confirmPlan(key: ApprovalKey) {
    remove(key)
    show()
  }

  private fun remove(key: ApprovalKey) {
    index = index - key
    prompts = prompts.filterNot { it.key == key }
    refused.remove(key)
    attempts.remove(key)
    sending.remove(key)?.cancel()
  }

  private fun reload(all: Boolean = true) {
    read?.cancel()
    val backend = server ?: return
    if (all) indexDirty = true
    val run = if (indexDirty) null else chat?.id ?: return
    read = scope.launch {
      try {
        val result = backend.approvals(run)
        ensureActive()
        val now = System.currentTimeMillis()
        val current = result.filter { it.expires > now && (run == null || it.key.run == run) }
        val live = current.associate { it.key to it.expires }
        if (run == null) indexDirty = false
        val combined = (if (run == null) emptyMap() else index.filterKeys { it.run != run }) + live
        index = combined.filterKeys { it.run == chat?.id || it in attempts } +
          combined.entries.take(200).associate { it.toPair() }
        val known = if (run == null) emptySet() else tools.filterNot { it.run == run }.toSet()
        tools = known + current.filter { it.prompt == Prompt.Tool }.map { it.key }
        loaded = true
        // Only the open conversation retains tool arguments. A fresh list
        // cannot re-enable a different answer while a receipt is outstanding.
        val previous = prompts.associateBy { it.key }
        prompts = current.filter { it.key.run == chat?.id }.distinctBy { it.key }
          .map { previous[it.key]?.takeIf { old -> old == it } ?: it.copy() }
        for (key in (attempts.keys + refused).toList()) {
          if ((run == null || run == key.run) && key !in live) remove(key)
        }
        unavailable = false
      } catch (e: CancellationException) {
        throw e
      } catch (_: Exception) {
        prompts = emptyList()
        unavailable = chat != null
      }
      show()
    }
  }

  private fun show() {
    expiry?.cancel()
    val now = System.currentTimeMillis()
    for (key in index.filterValues { it <= now }.keys) remove(key)
    publish(ApprovalState(index.keys.mapTo(mutableSetOf()) { it.run }, prompts.map {
      val key = it.key
      val status = when (key) {
        in sending -> Delivery.SENDING
        in attempts -> Delivery.UNCERTAIN
        in refused -> Delivery.REFUSED
        else -> Delivery.READY
      }
      Review(it, status, attempts[key]?.decision)
    }, unavailable, loaded && !unavailable, index.keys.filter { it in tools }.mapTo(mutableSetOf()) { it.run },
      (attempts.keys + sending.keys).mapTo(mutableSetOf()) { it.run }))
    tools = tools.intersect(index.keys)
    val end = index.values.minOrNull() ?: return
    expiry = scope.launch {
      delay((end - now).coerceIn(1, 300_000))
      if (end <= System.currentTimeMillis()) changed()
      show()
    }
  }

  // The UI hands back the actual reviewed object. Even an identical-looking
  // replacement after reconnect or navigation needs a new user gesture.
  fun decide(request: ToolApproval, decision: ApprovalAction?) {
    val backend = server ?: return
    val selected = chat ?: return
    val key = request.key
    if (account.isBlank() || key.run != selected.id || key in sending ||
      prompts.none { it === request } || request.expires <= System.currentTimeMillis()) return
    val checking = decision == null
    val command = if (checking) attempts[key] ?: return else {
      if (key in attempts) return
      request.command(requireNotNull(decision)) ?: return
    }
    if (command.decision == Decision.SESSION && !request.allowsSession(selected.provider)) return
    val job = scope.launch(start = CoroutineStart.LAZY) {
      var dispatched = false
      try {
        val fresh = backend.approvals(key.run).singleOrNull { it.key == key }
        ensureActive()
        if (fresh != request || chat?.id != key.run || chat?.provider != selected.provider ||
          chat?.spaceId != selected.spaceId || prompts.none { it === request } ||
          request.expires <= System.currentTimeMillis()) {
          prompts = prompts.filterNot { it === request }
          return@launch
        }
        attempts[key] = command
        dispatched = true
        backend.respond(command)
        ensureActive()
        sending.remove(key)
        remove(key)
        changed()
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        if (!checking && (!dispatched || e is Refused)) {
          attempts.remove(key)
          refused.add(key)
        }
      } finally {
        if (isActive) {
          sending.remove(key)
          show()
          reload()
        }
      }
    }
    sending[key] = job
    show()
    job.start()
  }
}
