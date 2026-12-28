package dev.mains.android.core

import java.util.TreeMap
import kotlinx.serialization.json.*

internal data class ChangedFile(
  val path: String, val status: String, val additions: Int, val deletions: Int,
  val oldPath: String? = null, val binary: Boolean = false, val shared: Boolean = false,
)

internal data class TurnChanges(
  val turnId: Long, val id: String, val files: List<ChangedFile>, val additions: Int, val deletions: Int,
  val fileCount: Int = files.size, val truncated: Boolean = false, val undone: Boolean = false,
)

private fun JsonObject.count(name: String) = (get(name) as? JsonPrimitive)
  ?.takeUnless { it.isString }?.intOrNull?.takeIf { it >= 0 }

private fun JsonObject.summary(turnId: Long): TurnChanges? {
  val id = string("id")?.takeIf { it.isNotBlank() } ?: return null
  val rows = get("files") as? JsonArray ?: return null
  val files = rows.mapNotNull { entry ->
    val row = entry as? JsonObject ?: return@mapNotNull null
    val path = row.string("path")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
    val status = row.string("status") ?: return@mapNotNull null
    ChangedFile(path, status, row.count("additions") ?: return@mapNotNull null,
      row.count("deletions") ?: return@mapNotNull null, row.string("oldPath"), row.flag("binary"), row.flag("shared"))
  }
  return TurnChanges(turnId, id, files, count("additions") ?: return null, count("deletions") ?: return null,
    maxOf(rows.size, count("fileCount") ?: 0), flag("truncated"), timestamp("undoneAt") != null)
}

// Older rows can lack metadata.turnId. Only infer it from an unambiguous start time.
// Include unfinished turns and turns without changes so their rows never inherit an older diff.
internal class TurnIndex(runId: String, turns: JsonArray) {
  private val started = TreeMap<Long, Long?>()
  private val completed = mutableMapOf<Long, JsonObject>()

  init {
    for (entry in turns) {
      val turn = entry as? JsonObject ?: continue
      if (turn.string("runId")?.let { it != runId } == true) continue
      val id = turn.positiveId("id") ?: continue
      val time = turn.timestamp("startedAt") ?: turn.timestamp("createdAt")
      if (time != null) started[time] = if (started.containsKey(time)) null else id
      if (turn.string("status") == "completed" && turn["changes"] is JsonObject) completed[id] = turn
    }
  }

  fun resolve(metadata: JsonObject?, time: Long): Long? =
    metadata?.positiveId("turnId") ?: started.floorEntry(time)?.value

  fun changes(id: Long, latest: Boolean, cutoff: Long): TurnChanges? {
    val turn = completed[id] ?: return null
    if (!latest && (turn.timestamp("endedAt") ?: return null) > cutoff) return null
    return (turn["changes"] as? JsonObject)?.summary(id)
  }
}
