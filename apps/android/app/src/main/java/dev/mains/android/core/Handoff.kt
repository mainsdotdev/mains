package dev.mains.android.core

import kotlinx.serialization.json.*

internal val switchProviders = setOf("codex", "claude_code")
internal val ChatState.supportsHandoff get() = directory.handoff && selected?.let {
  it.provider in switchProviders && !it.readOnly && !it.handoffUnavailable && (it.mode != Mode.CODE || it.project != null)
} == true

internal fun JsonObject.handoffSpaces(chat: Chat, directory: Directory): List<Space> {
  if (string("runId") != chat.id || string("sourceProviderId") != chat.provider ||
    this["sourceSpaceId"] != (chat.spaceId?.let(::JsonPrimitive) ?: JsonNull)) throw Refused()
  return rows("targets").mapNotNull { target ->
    val provider = target.string("providerId")
    directory.spaces.find { it.provider == provider && it.provider in switchProviders && it.provider != chat.provider &&
      it.id == target.string("spaceId") && it.supports(chat.mode) }
  }.distinctBy { it.provider }
}

internal data class TurnEndpoint(val provider: String?, val model: String?, val prior: Boolean = false) {
  fun resolve(chat: Chat) = provider ?: if (prior) chat.previousProviders.singleOrNull() else chat.provider
}

// Keep the unresolved endpoints with the page. Older hosts only mark priorSession.
// Resolve them against the current directory, never by guessing a provider from a model.
internal class HandoffTurns(run: String, turns: JsonArray) {
  private data class Turn(val id: Long, val index: Long?, val endpoint: TurnEndpoint)
  private val ordered = turns.mapNotNull {
    val row = it as? JsonObject ?: return@mapNotNull null
    if (row.string("runId")?.let { id -> id != run } == true) return@mapNotNull null
    val meta = row["metadata"] as? JsonObject
    Turn(row.positiveId("id") ?: return@mapNotNull null, (row["turnIndex"] as? JsonPrimitive)?.longOrNull,
      TurnEndpoint(meta?.string("handoffProviderId"), row.string("model"), meta?.flag("priorSession") == true))
  }.sortedBy { it.index ?: it.id }
  private val enabled = ordered.any { it.endpoint.prior || it.endpoint.provider != null }
  private val byId = ordered.indices.associateBy { ordered[it].id }
  private var index = -1

  fun attribute(message: Message, meta: JsonObject?, inferred: Long?): Message {
    if (!enabled || meta?.flag("forkHistory") == true) return message
    val explicit = meta?.positiveId("turnId")
    if (!message.fromUser) {
      val turn = if (explicit != null) byId[explicit] else byId[inferred] ?: index
      return message.copy(endpoint = turn?.let { ordered.getOrNull(it)?.endpoint })
    }
    val starts = meta?.string("delivery") != "steer"
    if (explicit != null) index = byId[explicit] ?: return message
    else if (starts || index < 0) index++
    val turn = ordered.getOrNull(index) ?: return message
    val before = ordered.getOrNull(index - 1)
    val from = before?.takeIf { starts && it.index != null && turn.index != null &&
      turn.index > it.index && turn.index - it.index == 1L }?.endpoint
    return message.copy(endpoint = turn.endpoint, handoffFrom = from)
  }
}
