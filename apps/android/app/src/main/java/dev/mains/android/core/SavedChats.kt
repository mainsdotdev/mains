package dev.mains.android.core

import kotlinx.serialization.json.*

// A disposable, text-only projection of foreground messages from previously opened windows.
// Never retain live streams, approval forms, context, attachments, tool data or provider configs.
internal data class SavedChats(
  val account: String = "",
  val chats: List<Chat> = emptyList(),
  val windows: Map<String, List<Message>> = emptyMap(),
) {
  fun sync(directory: Directory, selected: String?): SavedChats {
    val active = directory.chats.take(100).toMutableList()
    directory.chats.find { it.id == selected && it !in active }?.let { active.add(it) }
    val rows = active.map { chat ->
      Chat(chat.id, chat.title.take(1024), chat.provider, chat.mode, chat.spaceId,
        project = chat.project, pinned = chat.pinned, readOnly = true, updated = chat.updated)
    }
    val keep = rows.map { it.id }.toSet()
    return SavedChats(directory.account, rows,
      if (account == directory.account) windows.filterKeys { it in keep } else emptyMap())
  }

  fun remember(run: String, messages: List<Message>): SavedChats {
    if (chats.none { it.id == run }) return this
    val rows = mutableListOf<Message>()
    var remaining = 128 * 1024
    for (row in messages.asReversed()) {
      if (row.live || row.proposal != null || row.tools.isNotEmpty() || row.text.isBlank() || row.id.length > 512) continue
      val text = row.text.take(remaining).trimEnd { it.isHighSurrogate() }
      if (text.isEmpty()) break
      rows.add(Message(row.fromUser, text, row.id))
      remaining -= text.length
      if (remaining <= 0 || rows.size == 400) break
    }
    val recent = (windows - run).entries.toList().takeLast(19).associate { it.toPair() }
    return copy(windows = recent + (run to rows.reversed()))
  }

  fun encode() = buildJsonObject {
    put("account", account)
    putJsonArray("chats") {
      for (chat in chats) addJsonObject {
        put("id", chat.id)
        put("title", chat.title)
        put("provider", chat.provider)
        put("mode", chat.mode.wire)
        put("space", chat.spaceId)
        put("project", chat.project)
        put("pinned", chat.pinned)
        put("updated", chat.updated)
      }
    }
    putJsonObject("windows") {
      windows.forEach { (id, rows) -> putJsonArray(id) {
        for (row in rows) addJsonObject {
          put("user", row.fromUser)
          put("text", row.text)
          put("id", row.id)
        }
      } }
    }
  }

  companion object {
    fun decode(data: JsonObject): SavedChats {
      val chats = data.rows("chats").take(101).map { row ->
        Chat(row.required("id"), row.string("title").orEmpty(), row.required("provider"),
          Mode.entries.first { it.wire == row.string("mode") }, row.string("space"),
          project = row.string("project"), pinned = row.flag("pinned"), readOnly = true,
          updated = row.getValue("updated").jsonPrimitive.long)
      }
      val windows = data.getValue("windows").jsonObject.entries.take(20).associate { (run, page) ->
        run to page.rows("messages").take(400).map { row ->
          Message(row.flag("user"), row.required("text"), row.required("id"))
        }
      }
      return SavedChats(data.required("account"), chats, windows)
    }
  }
}
