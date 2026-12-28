package dev.mains.android.core

import kotlinx.serialization.json.*

internal data class ContextScope(val provider: String, val workspace: String?, val root: String?) {
  val args get() = buildJsonArray { add(provider); root?.let { add(it) } }
}

internal fun Directory.contextFor(chat: Chat): ContextScope {
  val workspace = chat.project.takeIf { chat.mode == Mode.CODE }
  return ContextScope(chat.provider, workspace, workspaceRoots[workspace])
}

internal enum class ContextGroup(val symbol: String) {
  PLUGIN("◇"), APP("▣"), SKILL("✦"), COMMAND("/")
}

// Only allow the context fields understood by execute and continue. Host paths are opaque.
internal data class ContextItem(val name: String, val group: ContextGroup, val wire: JsonObject, val hint: String? = null) {
  val command get() = group == ContextGroup.COMMAND
  val title get() = if (command) "/$name" else wire.string("displayName")?.ifBlank { null } ?: name
  val label get() = if (command) title else "${group.symbol} $title"
  val detail get() = wire.string("shortDescription")?.ifBlank { null } ?: wire.string("description")
  val token get() = if (command) title else "\$$name"

  fun matches(query: String) = query.isBlank() || listOf(name, title, detail, wire.string("description"), hint)
    .any { it?.contains(query, ignoreCase = true) == true }
}

internal fun JsonElement.contextItems(commands: Boolean = false, history: Boolean = false): List<ContextItem> {
  val seen = mutableSetOf<String>()
  return rows(if (commands) "commands" else "skills").mapNotNull { row ->
    val name = row.string("name")?.takeIf { it.isNotBlank() && it.none(Char::isISOControl) } ?: return@mapNotNull null
    if (!seen.add(name) || !history && row[if (commands) "userFacing" else "userInvokable"] == JsonPrimitive(false))
      return@mapNotNull null
    val scope = row.string("scope")?.ifBlank { null } ?: row.string("source")
    val group = if (commands) ContextGroup.COMMAND else when (scope?.lowercase()) {
      "plugin" -> ContextGroup.PLUGIN
      "mac", "mac_app", "computer" -> ContextGroup.APP
      else -> ContextGroup.SKILL
    }
    val data = buildJsonObject {
      put("name", name)
      scope?.let { put("scope", it) }
      row.string("displayName")?.let { put("displayName", it) }
      if (!history) for (key in listOf("description", "shortDescription", "path", "iconSmall", "iconLarge", "brandColor"))
        row.string(key)?.let { put(key, it) }
    }
    ContextItem(name, group, data, row.string("argumentHint").takeIf { commands })
  }
}

internal data class ContextCatalogue(
  val skills: List<ContextItem> = emptyList(), val commands: List<ContextItem> = emptyList(), val failed: Boolean = false,
) {
  fun groups(trigger: Char?, filter: String): Map<ContextGroup, List<ContextItem>> {
    val visible = skills.filter { (trigger != null || it.group == ContextGroup.PLUGIN) && it.matches(filter) }
    val matches = if (trigger == null || trigger == '$') emptyList() else commands.filter { it.matches(filter) }
    val grouped = (visible + matches).groupBy { it.group }
    val preferred = when (trigger) {
      '/' -> ContextGroup.COMMAND
      '$' -> ContextGroup.SKILL
      else -> ContextGroup.PLUGIN
    }
    return grouped.toSortedMap(compareBy { if (it == preferred) -1 else it.ordinal })
  }
}

internal data class ContextTrigger(val start: Int, val end: Int, val key: Char, val query: String)
internal data class Mention(val start: Int, val end: Int, val item: ContextItem)
internal data class DraftEdit(val input: DraftText, val caret: Int)

// UTF-16 offsets match Compose selections. Plain clipboard text never creates a selection.
internal data class DraftText(
  val text: String = "", val mentions: List<Mention> = emptyList(), val scope: ContextScope? = null,
) {
  val skills get() = mentions.map { it.item }.distinctBy { it.name }
  fun canonical() = buildString {
    var offset = 0
    for (m in mentions) {
      append(text, offset, m.start)
      append(m.item.token)
      offset = m.end
    }
    append(text, offset, text.length)
  }.trim()

  fun forScope(target: ContextScope?): DraftText {
    if (scope == null || scope == target) return this
    return DraftText(buildString {
      var offset = 0
      for (m in mentions) {
        append(text, offset, m.start)
        offset = m.end
        if (text.getOrNull(offset) == ' ' && (isEmpty() || last().isWhitespace())) offset++
      }
      append(text, offset, text.length)
    })
  }

  fun trigger(caret: Int): ContextTrigger? {
    if (caret !in 1..text.length) return null
    var start = caret
    while (start > 0 && !text[start - 1].isWhitespace()) start--
    if (start == caret || text[start] !in "@$/" || mentions.any { it.start < caret && it.end > start }) return null
    return ContextTrigger(start, caret, text[start], text.substring(start + 1, caret))
  }

  fun snap(offset: Int): Int {
    val m = mentions.find { offset > it.start && offset < it.end } ?: return offset
    return if (offset - m.start < m.end - offset) m.start else m.end
  }

  fun insert(item: ContextItem, start: Int, end: Int, target: ContextScope): DraftEdit {
    require(scope == null || scope == target)
    val prefix = if (start > 0 && !text[start - 1].isWhitespace()) " " else ""
    val through = if (text.getOrNull(end) == ' ') end + 1 else end
    return replace(start, through, prefix + item.label + " ", item.takeUnless { it.command }, target)
  }

  // Anchor the diff at the new caret so adjacent identical mentions are unambiguous.
  fun edit(next: String, caret: Int = next.length): DraftEdit {
    if (next == text || mentions.isEmpty()) return DraftEdit(if (next == text) this else DraftText(next), caret)
    var start = 0
    while (start < minOf(text.length, caret) && text[start] == next[start]) start++
    var suffix = 0
    while (suffix < minOf(text.length - start, next.length - caret) &&
      text[text.lastIndex - suffix] == next[next.lastIndex - suffix]) suffix++
    return replace(start, text.length - suffix, next.substring(start, next.length - suffix))
  }

  private fun replace(start: Int, end: Int, content: String, item: ContextItem? = null, target: ContextScope? = scope): DraftEdit {
    val left = mentions.find { start > it.start && start < it.end }?.start ?: start
    val right = mentions.find { end > it.start && end < it.end }?.end ?: end
    val delta = content.length - (right - left)
    val caret = left + content.length
    val next = buildList {
      addAll(mentions.filter { it.end <= left })
      if (item != null) add(Mention(caret - 1 - item.label.length, caret - 1, item))
      for (m in mentions) if (m.start >= right) add(m.copy(start = m.start + delta, end = m.end + delta))
    }
    return DraftEdit(DraftText(text.replaceRange(left, right, content), next, target.takeIf { next.isNotEmpty() }), caret)
  }
}

// Rebuild display labels only for exact mentions attested by the stored prompt.
internal fun Message.displayPrompt(): DraftText {
  if (skills.isEmpty()) return DraftText(text)
  val tokens = skills.sortedByDescending { it.token.length }
  val ranges = mutableListOf<Mention>()
  val result = buildString {
    var i = 0
    while (i < text.length) {
      val item = if (text[i] != '$' || i > 0 && !text[i - 1].isWhitespace()) null else tokens.find {
        val end = i + it.token.length
        text.startsWith(it.token, i) && (end == text.length || text[end].isWhitespace() || text[end] in ".,!?;:)]}")
      }
      if (item == null) append(text[i++]) else {
        ranges.add(Mention(length, length + item.label.length, item))
        append(item.label)
        i += item.token.length
      }
    }
  }
  return DraftText(result, ranges)
}
