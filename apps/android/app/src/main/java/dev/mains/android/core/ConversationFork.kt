package dev.mains.android.core

import java.util.UUID
import kotlinx.serialization.json.*

internal sealed interface ForkAnchor {
  data object Whole : ForkAnchor
  data class Codex(val turnId: String) : ForkAnchor
  data class Claude(val artifactId: Long) : ForkAnchor
}

internal data class ReplyFork(val codex: String? = null, val claude: Long? = null, val latest: Boolean = false) {
  fun resolve(provider: String, directory: Directory): ForkAnchor? = when {
    !directory.idleFork -> null
    provider == "codex" -> codex?.let(ForkAnchor::Codex)
    provider == "claude_code" && directory.claudeMessageFork -> claude?.let(ForkAnchor::Claude)
    latest -> ForkAnchor.Whole
    else -> null
  }
}

// The timeline may estimate turn ownership for display. A fork must use persisted
// boundaries, including those on inherited replies that no longer have a local turn.
internal fun replyForks(run: String, rows: List<Message>, artifacts: JsonArray, turns: JsonArray, latest: Boolean): Map<String, ReplyFork> {
  val owners = turns.filterIsInstance<JsonObject>().filter { it.string("runId")?.let { id -> id == run } != false }
    .associateBy { it.positiveId("id") }
  val reports = artifacts.map { it.jsonObject }.filter { it.string("kind") == "report" }.associateBy { it.positiveId("id") }
  val seenCodex = mutableSetOf<String>()
  val seenClaude = mutableSetOf<String>()
  val result = mutableMapOf<String, ReplyFork>()
  var last = latest
  for (row in rows.asReversed()) {
    if (row.fromUser || row.live || row.text.isBlank() || row.proposal != null) continue
    val newest = last
    last = false
    val id = row.artifactId ?: continue
    val meta = reports[id]?.get("metadata") as? JsonObject ?: JsonObject(emptyMap())
    if (!meta.foreground() || meta.flag("streaming") || meta["voiceWorkId"].let { it != null && it != JsonNull } ||
      meta.string("messagePhase") == "commentary") continue
    val turnId = meta.positiveId("turnId")
    val turn = turnId?.let(owners::get)
    val details = turn?.get("metadata") as? JsonObject
    if (details?.flag("priorSession") == true || details?.anchor("handoffProviderId") != null) continue
    val inherited = meta.flag("forkHistory")
    val completed = turn?.string("status") == "completed"
    val source = meta.string("source")
    val codex = when {
      source != "agent_message" && source != "assistant.message" -> null
      inherited -> meta.string("forkTurnId")
      completed -> details?.string("providerTurnId")
      else -> null
    }?.takeIf { it.isNotBlank() && seenCodex.add(it) }

    // Claude's provider ID is only evidence of a saved message. The computer
    // resolves it again from its own artifact, even for a fork of a fork.
    val message = meta.string("providerMessageId")
    val claude = id.takeIf {
      source == "assistant.message" && !message.isNullOrBlank() &&
        meta.string("messagePhase").let { it == null || it == "final_answer" } &&
        (inherited || completed) && seenClaude.add(if (inherited) "message:$message" else "turn:$turnId")
    }
    if (codex != null || claude != null || newest) result[row.id] = ReplyFork(codex, claude, newest)
  }
  return result
}

internal class ForkCommand(val source: Chat, directory: Directory, val anchor: ForkAnchor) {
  val id = UUID.randomUUID().toString()
  val account = directory.account
  val args = buildJsonArray {
    require(source.canFork && supported(directory))
    addJsonObject {
      put("sourceRunId", source.id)
      put("accountId", account)
      if (directory.targetGuard) put("expectedTarget", source.targetGuard())
      when (anchor) {
        is ForkAnchor.Codex -> put("lastTurnId", anchor.turnId)
        is ForkAnchor.Claude -> put("lastMessageArtifactId", anchor.artifactId)
        ForkAnchor.Whole -> Unit
      }
    }
  }

  fun supported(directory: Directory) = directory.idleFork && account.isNotBlank() && account == directory.account &&
    when (anchor) {
      is ForkAnchor.Codex -> source.provider == "codex" && anchor.turnId.isNotBlank()
      is ForkAnchor.Claude -> source.provider == "claude_code" && directory.claudeMessageFork && anchor.artifactId > 0
      ForkAnchor.Whole -> true
    }

  fun verify(receipt: JsonElement): String {
    val result = receipt as? JsonObject ?: throw UnknownDelivery()
    if (result.string("sourceRunId") != source.id) throw UnknownDelivery()
    return result.string("runId")?.takeIf { it.isNotBlank() && it != source.id } ?: throw UnknownDelivery()
  }
}

internal enum class ForkStage { SENDING, UNCERTAIN, REFUSED, OPENING, CREATED, UNAVAILABLE }

internal data class ForkDelivery(val command: ForkCommand, val stage: ForkStage, val child: String? = null) {
  val blocking get() = stage == ForkStage.SENDING || stage == ForkStage.UNCERTAIN || stage == ForkStage.OPENING
}

internal fun ChatState.forkAnchor(row: String?): ForkAnchor? {
  val chat = selected ?: return null
  if (!directory.idleFork || !chat.canFork || match?.saved == true) return null
  if (row == null) return ForkAnchor.Whole
  if (!historyReady) return null
  return replyForks[row]?.resolve(chat.provider, directory)
}

internal val ChatState.canFork get() = online && !locked && change == null && workspaceChange == null &&
  !unavailableWorkspace && !awaitingCheck && !checkingSettings && disclosure == null &&
  fork?.blocking != true && queue?.mutable != false && selectedId !in approvals.unconfirmed &&
  selected?.canFork == true && directory.idleFork && match?.saved != true && !history.paging
