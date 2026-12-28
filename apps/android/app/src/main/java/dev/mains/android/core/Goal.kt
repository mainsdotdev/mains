package dev.mains.android.core

import java.io.IOException
import java.util.UUID
import kotlinx.serialization.json.*

internal const val GOAL_LIMIT = 2048
private val revisionFormat = Regex("[a-f0-9]{64}")

internal fun String.goalLength() = codePointCount(0, length)

internal enum class GoalAction { EDIT, PAUSE, RESUME, CLEAR }

internal data class GoalSummary(
  val objective: String,
  val status: String,
  val tokensUsed: Long? = null,
  val timeUsedSeconds: Long? = null,
  val revision: String? = null,
  val truncated: Boolean = false,
) {
  fun allows(action: GoalAction) = revision != null && when (action) {
    GoalAction.PAUSE -> status == "active"
    GoalAction.RESUME -> status == "paused"
    GoalAction.EDIT -> status != "complete"
    GoalAction.CLEAR -> true
  }

  fun validEdit(text: String) = allows(GoalAction.EDIT) && text.trim().let {
    it.isNotEmpty() && it.goalLength() <= GOAL_LIMIT && (truncated || it != objective)
  }

  companion object {
    fun parse(value: JsonElement): GoalSummary? {
      if (value == JsonNull) return null
      val row = value as? JsonObject ?: throw IOException()
      fun optional(key: String) = row[key]?.takeUnless { it == JsonNull }
      fun usage(key: String) = optional(key)?.let {
        (it as? JsonPrimitive)?.takeUnless { v -> v.isString }?.longOrNull?.takeIf { n -> n >= 0 } ?: throw IOException()
      }
      val objective = row.required("objective")
      val status = row.required("status")
      if (objective.goalLength() > GOAL_LIMIT || status.length > 64) throw IOException()
      val revision = optional("revision")?.let {
        row.string("revision")?.takeIf(revisionFormat::matches) ?: throw IOException()
      }
      val truncated = optional("objectiveTruncated")?.let {
        (it as? JsonPrimitive)?.takeUnless { v -> v.isString }?.booleanOrNull ?: throw IOException()
      }
      return GoalSummary(objective, status, usage("tokensUsed"), usage("timeUsedSeconds"), revision, truncated == true)
    }
  }
}

internal data class GoalDelivery(val run: String, val action: GoalAction, val uncertain: Boolean = false)

// Only the computer can establish a goal, using the message sent with goalMode enabled.
// An edit or control always refers to the specific revision the person saw.
internal class GoalChange(val run: String, summary: GoalSummary, val action: GoalAction, text: String = "") {
  val id = UUID.randomUUID().toString()
  val revision = requireNotNull(summary.revision)
  val objective = if (action == GoalAction.EDIT) text.trim() else null
  val args = buildJsonArray {
    require(run.isNotBlank() && summary.allows(action) && revisionFormat.matches(revision))
    add(run)
    addJsonObject {
      put("action", action.name.lowercase())
      put("expectedRevision", revision)
      if (objective != null) {
        require(summary.validEdit(objective))
        put("objective", objective)
      }
    }
  }

  fun verify(result: JsonElement) {
    if ((result as? JsonObject)?.flag("applied") != true) throw UnknownDelivery()
  }
}

internal val ChatState.supportsGoalMode get() = provider == "codex" && composerMode != Mode.CHAT
internal val ChatState.creatingGoal get() = supportsGoalMode && settings?.config?.flag("goalMode") == true &&
  (goal == null || goal.status == "complete")

internal data class GoalOwner(val account: String, val run: String, val space: String?, val selection: Long)
internal val ChatState.goalOwner: GoalOwner? get() {
  val chat = selected ?: return null
  if (!online || !directory.goalSummary || directory.account.isBlank() || chat.provider != "codex" ||
    chat.readOnly || match?.saved == true) return null
  return GoalOwner(directory.account, chat.id, chat.spaceId, selection)
}

internal val ChatState.canChangeGoal get() = goalOwner != null && directory.goalControls && goal?.revision != null &&
  !goalReadFailed && !goalRefreshing && goalChange == null && match == null && change?.run != selectedId
