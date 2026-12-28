package dev.mains.android.core

import java.util.UUID
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

internal enum class ChatAction(val channel: String) {
  HANDOFF("runs:handoffInPlace"), PIN("runs:setPinned"), UNPIN("runs:setPinned"), RENAME("runs:rename"),
  MOVE("runs:moveToCollection"), ARCHIVE("runs:archive"), DELETE("runs:delete");

  val retires get() = this == ARCHIVE || this == DELETE
}

internal const val MAX_TITLE = 240
internal data class ChangeStatus(
  val run: String, val action: ChatAction, val uncertain: Boolean = false, val title: String = "",
)

internal fun ChatState.canChange(chat: Chat, action: ChatAction): Boolean {
  if (!online || locked || fork?.blocking == true || change != null || workspaceChange != null || disclosure != null || chat.readOnly ||
    chat.id in unknownSettings || chat.id in approvals.unconfirmed ||
    receipt?.run == chat.id && (deciding || awaitingCheck)) return false
  if (queues[chat.id]?.mutable == false) return false
  return when (action) {
    ChatAction.HANDOFF -> supportsHandoff && chat == selected && !chat.active && !stopping && !waiting &&
      queue == null && computerQueues.none { it.rows.isNotEmpty() } && chat.id !in approvals.waiting &&
      chat.id !in approvals.toolRuns && approvals.reviews.none { it.request.key.run == chat.id } &&
      historyReady && !history.newer && messages.none {
        val plan = it.proposal as? Plan
        it.proposal is Questions || plan?.latest == true && plan.status == PlanStatus.PENDING
      }
    ChatAction.ARCHIVE, ChatAction.DELETE -> !chat.active
    ChatAction.MOVE -> chat.mode != Mode.CODE
    ChatAction.RENAME -> directory.organization
    ChatAction.PIN, ChatAction.UNPIN -> directory.organization && chat.pinned == (action == ChatAction.UNPIN) &&
      (chat.mode != Mode.CODE || directory.codePins && chat.project != null)
  }
}

// One command survives navigation and reconnects. A malformed success is still unconfirmed.
internal class ChatChange(
  val account: String, val chat: Chat, val action: ChatAction, title: String = "", val collectionId: String? = null,
  val target: Space? = null,
) {
  val name = title.trim()
  val id = UUID.randomUUID().toString()
  val status = ChangeStatus(chat.id, action, title = chat.title)
  val args = buildJsonArray {
    require(account.isNotBlank() && !chat.readOnly)
    when (action) {
      ChatAction.HANDOFF -> addJsonObject {
        require(!chat.active && !chat.handoffUnavailable && chat.provider in switchProviders)
        require(target != null && target.provider in switchProviders && target.provider != chat.provider && target.id.isNotBlank())
        put("runId", chat.id)
        put("sourceProviderId", chat.provider)
        put("sourceSpaceId", chat.spaceId?.let(::JsonPrimitive) ?: JsonNull)
        put("targetProviderId", target.provider)
        put("targetSpaceId", target.id)
      }
      ChatAction.MOVE -> addJsonObject {
        require(chat.mode != Mode.CODE && collectionId != chat.project && (collectionId == null || collectionId.isNotBlank()))
        put("runId", chat.id)
        put("accountId", account)
        put("collectionId", collectionId?.let(::JsonPrimitive) ?: JsonNull)
      }
      ChatAction.ARCHIVE, ChatAction.DELETE -> {
        require(!chat.active)
        add(chat.id)
      }
      ChatAction.RENAME -> addJsonObject {
        require(name.isNotEmpty() && name.length <= MAX_TITLE && name != chat.title)
        put("runId", chat.id)
        put("title", name)
      }
      ChatAction.PIN, ChatAction.UNPIN -> addJsonObject {
        require(chat.pinned == (action == ChatAction.UNPIN) && (chat.mode != Mode.CODE || chat.project != null))
        put("runId", chat.id)
        put("accountId", account)
        put("pinned", action == ChatAction.PIN)
      }
    }
  }

  fun verify(value: JsonElement) {
    if (action == ChatAction.DELETE) {
      // The WebSocket codec tags a void command result. Older peers may return JSON null.
      if (value != JsonNull && value != buildJsonObject { put("\$undefined", true) }) throw UnknownDelivery()
      return
    }
    val row = value as? JsonObject ?: throw UnknownDelivery()
    if (row.string("id") != chat.id || row.string("accountId") != account ||
      row.string("assistantId") != null || row.flag("isReplica") || row.string("providerId") !in providerNames ||
      row.string("mode") != chat.mode.wire || row["isArchived"] != JsonPrimitive(action == ChatAction.ARCHIVE))
      throw UnknownDelivery()
    val valid = when (action) {
      ChatAction.DELETE -> false // Only a void result, handled above, confirms deletion.
      ChatAction.ARCHIVE -> true
      ChatAction.HANDOFF -> row.string("providerId") == target?.provider && row.string("spaceId") == target?.id
      ChatAction.MOVE -> row["collectionId"] == (collectionId?.let(::JsonPrimitive) ?: JsonNull) &&
        row.string("providerId") == chat.provider && row.string("spaceId") == chat.spaceId
      ChatAction.RENAME -> row.string("title") == name
      ChatAction.PIN, ChatAction.UNPIN -> {
        val pinned = row.timestamp("pinnedAt")
        (chat.mode != Mode.CODE || !row.string("workspaceId").isNullOrBlank()) &&
          if (action == ChatAction.PIN) pinned != null else row["pinnedAt"] == null || row["pinnedAt"] == JsonNull
      }
    }
    if (!valid) throw UnknownDelivery()
  }
}

// All callbacks run on ChatSession's dispatcher. No write is replayed on reconnect.
internal class PendingChanges<T : Any, S>(
  private val scope: CoroutineScope,
  private val backend: () -> Backend?,
  private val send: suspend (Backend, T) -> Unit,
  private val status: (T, Boolean) -> S,
  private val update: (S?, Boolean) -> Unit,
  private val complete: (T, Boolean) -> Unit,
) {
  private var job: Job? = null
  private var pending: T? = null
  fun detach(clear: Boolean = false) {
    job?.cancel()
    if (clear) pending = null
    update(pending?.let { status(it, true) }, false)
  }

  fun check() {
    pending?.let { apply(it, true) }
  }

  fun apply(request: T, checking: Boolean = false) {
    val server = backend() ?: return
    if (job?.isActive == true || pending != null && pending !== request) return
    pending = request
    update(status(request, false), false)
    job = scope.launch {
      try {
        send(server, request)
      } catch (error: Exception) {
        ensureActive()
        if (error is Refused || error is Unauthorized || error is Incompatible) {
          pending = null
          update(null, true)
        } else update(status(request, true), false)
        return@launch
      }
      ensureActive()
      pending = null
      complete(request, checking)
    }
  }
}
