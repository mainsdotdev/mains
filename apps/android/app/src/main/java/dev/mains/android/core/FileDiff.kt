package dev.mains.android.core

import java.io.IOException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

internal data class DiffLine(
  val offset: Int, val text: String, val oldNumber: Long?, val newNumber: Long?, val hunk: String?,
  val emphasis: List<IntRange> = emptyList(),
) {
  val hunkStart get() = hunk != null
  val added get() = oldNumber == null
  val removed get() = newNumber == null
}

// A bookmark at the next unread line. Keep the hunk counters, never earlier patch bodies.
internal data class DiffCursor(
  val offset: Int, val total: Int, val old: Long, val new: Long, val oldLeft: Long, val newLeft: Long,
  val hunk: String?,
)

internal data class DiffPage(
  val lines: List<DiffLine> = emptyList(), val found: Boolean = true, val binary: Boolean = false,
  val shortened: Boolean = false, val next: DiffCursor? = null,
)

private const val MAX_LINE = 16_384
private const val MAX_CHARS = 32_768
private const val MAX_ROWS = 160

// SQLite offsets count Unicode code points. Kotlin String indices count UTF-16 units.
private class PatchReader(cursor: DiffCursor?, val fetch: suspend (Int) -> Slice) {
  var total = cursor?.total
    private set
  var position = cursor?.offset ?: 0
    private set
  private var next: Int? = position
  private var chunk = ""
  private var index = 0

  data class Line(val offset: Int, val text: String, val shortened: Boolean, val size: Int)

  suspend fun line(): Line? {
    val start = position
    val text = StringBuilder()
    var kept = 0
    var shortened = false
    while (true) {
      currentCoroutineContext().ensureActive()
      if (index == chunk.length) {
        val offset = next ?: break
        val page = fetch(offset)
        currentCoroutineContext().ensureActive()
        if (total != null && total != page.total || page.validate(offset) > MAX_CHARS) throw IOException()
        total = page.total
        next = page.next
        chunk = page.text
        index = 0
        if (chunk.isEmpty()) break
      }
      val newline = chunk.indexOf('\n', index)
      val end = if (newline < 0) chunk.length else newline
      val count = chunk.codePointCount(index, end)
      val take = minOf(MAX_LINE - kept, count)
      text.append(chunk, index, if (take == count) end else chunk.offsetByCodePoints(index, take))
      if (take != count) shortened = true
      kept += take
      position += count
      index = end
      if (newline >= 0) {
        index++
        position++
        if (!shortened && text.lastOrNull() == '\r') {
          text.setLength(text.length - 1)
          kept--
        }
        break
      }
    }
    return if (position == start) null else Line(start, text.toString(), shortened, kept)
  }
}

// Git quotes paths containing control characters, quotes and (by default) non-ASCII
// bytes. Decode octal bytes before comparing both complete paths, including spaces.
private fun unquotePath(raw: String): String? {
  if (!raw.startsWith('"')) return raw
  if (raw.length < 2 || !raw.endsWith('"')) return null
  val bytes = raw.substring(1, raw.lastIndex).encodeToByteArray()
  var read = 0
  var written = 0
  while (read < bytes.size) {
    val byte = bytes[read++]
    if (byte == '"'.code.toByte()) return null
    if (byte != '\\'.code.toByte()) {
      bytes[written++] = byte
      continue
    }
    if (read >= bytes.size) return null
    val c = bytes[read].toInt().toChar()
    if (c in '0'..'7') {
      var value = 0
      val limit = minOf(bytes.size, read + 3)
      while (read < limit && bytes[read].toInt() in 48..55) value = value * 8 + bytes[read++].toInt() - 48
      if (value > 255) return null
      bytes[written++] = value.toByte()
    } else {
      read++
      val escaped = "abfnrtv\"\\".indexOf(c)
      if (escaped < 0) return null
      bytes[written++] = "\u0007\b\u000c\n\r\t\u000b\"\\"[escaped].code.toByte()
    }
  }
  return try {
    bytes.decodeToString(endIndex = written, throwOnInvalidSequence = true)
  } catch (_: java.nio.charset.CharacterCodingException) { null }
}

private fun ChangedFile.matchesPaths(paths: String): Boolean {
  val before = "a/" + (oldPath ?: path)
  val after = "b/" + path
  if (!paths.startsWith('"')) return paths.startsWith("$before ") &&
    unquotePath(paths.substring(before.length + 1)) == after
  var end = 1
  while (end < paths.length && paths[end] != '"') end += if (paths[end] == '\\') 2 else 1
  if (paths.getOrNull(end + 1) != ' ') return false
  return unquotePath(paths.substring(0, end + 1)) == before && unquotePath(paths.substring(end + 2)) == after
}

private val hunkHeader = Regex("""^@@ -([0-9]+)(?:,([0-9]+))? \+([0-9]+)(?:,([0-9]+))? @@""")

internal suspend fun readDiff(
  file: ChangedFile, cursor: DiffCursor? = null, fetch: suspend (Int) -> Slice,
): DiffPage {
  require(file.path.isNotEmpty())
  if (file.binary) return DiffPage(binary = true)
  val source = PatchReader(cursor, fetch)
  var selected = cursor != null
  var old = cursor?.old ?: 0L
  var new = cursor?.new ?: 0L
  var oldLeft = cursor?.oldLeft ?: 0L
  var newLeft = cursor?.newLeft ?: 0L
  var hunk = cursor?.hunk
  val lines = mutableListOf<DiffLine>()
  var shortened = false
  var size = 0
  var next: DiffCursor? = null
  while (true) {
    val line = source.line() ?: break
    val text = line.text
    if (text.startsWith("diff --git ")) {
      if (selected) break
      selected = !line.shortened && file.matchesPaths(text.removePrefix("diff --git "))
      continue
    }
    if (!selected) continue
    if (text == "GIT binary patch" || text.startsWith("Binary files ") && text.endsWith(" differ")) {
      return DiffPage(binary = true)
    }
    val header = hunkHeader.find(text)
    if (header != null) {
      fun number(index: Int): Long {
        val raw = header.groups[index]?.value ?: return 1
        return raw.toLongOrNull()?.takeIf { it <= 9007199254740991L } ?: throw IOException()
      }
      old = number(1)
      oldLeft = number(2)
      new = number(3)
      newLeft = number(4)
      hunk = header.value
      continue
    }
    if (oldLeft == 0L && newLeft == 0L) continue
    val prefix = text.firstOrNull()
    if (prefix != '+' && prefix != '-' && prefix != ' ') continue
    if (lines.size == MAX_ROWS || size + line.size > MAX_CHARS) {
      next = DiffCursor(line.offset, requireNotNull(source.total), old, new, oldLeft, newLeft, hunk)
      break
    }
    if (prefix != '+' && oldLeft == 0L || prefix != '-' && newLeft == 0L) throw IOException()
    lines.add(DiffLine(line.offset, text.substring(1) + if (line.shortened) "…" else "",
      old.takeUnless { prefix == '+' }, new.takeUnless { prefix == '-' }, hunk))
    if (prefix != '+') { old++; oldLeft-- }
    if (prefix != '-') { new++; newLeft-- }
    shortened = shortened || line.shortened
    hunk = null
    size += line.size
  }
  return DiffPage(emphasize(lines), found = selected, shortened = shortened, next = next)
}
