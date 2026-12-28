package dev.mains.android.core

import java.util.UUID
import kotlinx.serialization.json.*

internal data class CodeProject(
  val id: String, val name: String, val defaultBranch: String? = null, val icon: String? = null,
  val order: Int = 0, val replica: Boolean = false,
)

internal data class Workspace(
  val id: String,
  val name: String,
  val project: CodeProject? = null,
  val root: String? = null,
  val branch: String? = null,
  val baseBranch: String? = null,
  val pathExists: Boolean? = null,
  val worktree: Boolean = false,
  val replica: Boolean = false,
  val pinnedAt: Long? = null,
  val updated: Long = 0L,
) {
  val usable get() = !replica && pathExists != false
  val pinned get() = pinnedAt != null
  val protectedBranch get() = branch != null && (branch == baseBranch || branch == project?.defaultBranch)
  val canRename get() = usable && pathExists == true && !branch.isNullOrBlank() && branch != "HEAD" &&
    branch.length <= 1024 && !protectedBranch
  fun matches(query: String) = name.contains(query, true) || branch?.contains(query, true) == true ||
    project?.name?.contains(query, true) == true
}

internal val workspaceOrder = compareByDescending<Workspace> { it.pinnedAt }
  .thenBy { it.project?.order ?: Int.MAX_VALUE }.thenBy { it.project?.name.orEmpty().lowercase() }
  .thenBy { it.replica }.thenBy { it.worktree }.thenByDescending { it.updated }.thenBy { it.name.lowercase() }

internal fun readWorkspaces(
  account: String, rows: List<JsonObject>, projects: List<JsonObject>, git: List<JsonObject>,
): List<Workspace> {
  fun JsonObject.activeId(): String? {
    if (flag("isArchived") || (string("accountId") ?: account) != account) return null
    return string("id")?.takeIf { it.isNotBlank() }
  }
  val parents = projects.mapNotNull { row ->
    val id = row.activeId() ?: return@mapNotNull null
    id to CodeProject(id, row.string("name") ?: id, row.string("defaultBranch"), row.string("icon"),
      (row["sortOrder"] as? JsonPrimitive)?.intOrNull ?: 0, row.flag("isReplica"))
  }.toMap()
  val states = git.associateBy { it.string("workspaceId") }
  return rows.mapNotNull { row ->
    val id = row.activeId() ?: return@mapNotNull null
    val metadata = row["metadata"] as? JsonObject
    val replica = row.flag("isReplica")
    val state = states[id]?.takeUnless { replica }
    val branch = if (replica) metadata?.string("lastBranch") else state?.string("branch")
    Workspace(id, row.string("name")?.ifBlank { id } ?: id, parents[row.string("projectId")],
      row.string("rootPath")?.takeUnless { replica || it.isBlank() }, branch?.takeIf { it.isNotBlank() },
      row.string("baseBranch"), (state?.get("pathExists") as? JsonPrimitive)?.booleanOrNull,
      (metadata?.get("worktree") as? JsonObject)?.flag("enabled") == true, replica, row.timestamp("pinnedAt"),
      row.timestamp("updatedAt") ?: 0L)
  }.distinctBy { it.id }.sortedWith(workspaceOrder)
}

internal enum class WorkspaceAction(val wire: String) {
  PIN("setPinned"), UNPIN("setPinned"), RENAME("renameBranch"), WORKTREE("newWorktree"),
  ARCHIVE("archive"), DELETE("delete");

  val retires get() = this == ARCHIVE || this == DELETE
}

// Catch invalid Git ref syntax while typing. The paired host also checks the current branch and name.
internal fun validBranch(name: String): Boolean =
  name.length in 1..240 && name !in setOf("HEAD", "@") && !name.startsWith('-') && !name.endsWith('.') &&
    ".." !in name && "@{" !in name && name.none { it <= ' ' || it == '\u007f' || it in "~^:?*[\\" } &&
    name.split('/').none { it.isEmpty() || it.startsWith('.') || it.endsWith(".lock") }

internal data class WorkspaceStatus(
  val workspaceId: String, val name: String, val action: WorkspaceAction, val uncertain: Boolean = false,
)

internal fun ChatState.canManage(workspace: Workspace, action: WorkspaceAction): Boolean {
  if (!online || fork?.blocking == true || !directory.workspaceManagement || workspace.replica || workspaceChange != null ||
    change != null || locked || disclosure != null || workspace !in directory.workspaceList) return false
  return when (action) {
    WorkspaceAction.PIN -> !workspace.pinned
    WorkspaceAction.UNPIN -> workspace.pinned
    WorkspaceAction.RENAME -> workspace.canRename
    WorkspaceAction.WORKTREE -> workspace.project?.replica == false
    WorkspaceAction.ARCHIVE, WorkspaceAction.DELETE -> directory.chats.none {
      it.mode == Mode.CODE && it.project == workspace.id && (it.active || it.id in approvals.unconfirmed ||
        it.id in unknownSettings || it.id == receipt?.run && awaitingCheck)
    } && queues.values.none { queue ->
      queue.rows.any { it.chat.mode == Mode.CODE && it.chat.project == workspace.id }
    }
  }
}

// This command never accepts a checkout path, command line or a worktree removal option.
internal class WorkspaceChange(
  val account: String, workspace: Workspace, val action: WorkspaceAction, name: String = "",
) {
  val workspaceId = workspace.id
  val id = UUID.randomUUID().toString()
  val status = WorkspaceStatus(workspaceId, workspace.name, action)
  val args = buildJsonArray {
    require(account.isNotBlank() && workspaceId.isNotBlank() && !workspace.replica)
    add(workspaceId)
    addJsonObject {
      put("action", action.wire)
      when (action) {
        WorkspaceAction.PIN, WorkspaceAction.UNPIN -> {
          require(workspace.pinned == (action == WorkspaceAction.UNPIN))
          put("pinned", action == WorkspaceAction.PIN)
        }
        WorkspaceAction.RENAME -> {
          val branch = name.trim()
          require(workspace.canRename && validBranch(branch) && branch != workspace.branch)
          put("expectedBranch", requireNotNull(workspace.branch))
          put("branch", branch)
        }
        WorkspaceAction.WORKTREE -> require(workspace.project?.replica == false)
        WorkspaceAction.ARCHIVE, WorkspaceAction.DELETE -> Unit
      }
    }
  }

  fun verify(result: JsonElement) {
    val response = result as? JsonObject ?: throw UnknownDelivery()
    if (response.string("workspaceId") != workspaceId || response.string("action") != action.wire) throw UnknownDelivery()
  }
}
