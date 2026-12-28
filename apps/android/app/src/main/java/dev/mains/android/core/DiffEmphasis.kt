package dev.mains.android.core

private val token = Regex("""\s+|[\p{L}\p{M}\p{N}_]+|[^\s]""")

// Compare neighboring -/+ blocks in the same hunk. Ranges are UTF-16 indices for Compose.
internal fun emphasize(rows: MutableList<DiffLine>): List<DiffLine> {
  var i = 0
  while (i < rows.size) {
    if (!rows[i].removed) { i++; continue }
    val removed = i++
    while (i < rows.size && rows[i].removed && !rows[i].hunkStart) i++
    val added = i
    while (i < rows.size && rows[i].added && !rows[i].hunkStart) i++
    repeat(minOf(added - removed, i - added)) { offset ->
      val a = rows[removed + offset]
      val b = rows[added + offset]
      val ranges = changedWords(a.text, b.text) ?: return@repeat
      rows[removed + offset] = a.copy(emphasis = ranges.first)
      rows[added + offset] = b.copy(emphasis = ranges.second)
    }
  }
  return rows
}

private fun changedWords(before: String, after: String): Pair<List<IntRange>, List<IntRange>>? {
  if (before == after || before.isBlank() || after.isBlank()) return null
  val a = token.findAll(before).map { it.value }.toList()
  val b = token.findAll(after).map { it.value }.toList()
  // Bounded longest common subsequence. Fall back to whole-line colors for large or unrelated rows.
  if (a.isEmpty() || b.isEmpty() || a.size > 40_000 / b.size) return null
  val width = b.size + 1
  val table = IntArray((a.size + 1) * width)
  for (i in a.indices.reversed()) for (j in b.indices.reversed()) {
    val at = i * width + j
    table[at] = if (a[i] == b[j]) table[at + width + 1] + 1 else maxOf(table[at + width], table[at + 1])
  }
  val left = BooleanArray(a.size) { true }
  val right = BooleanArray(b.size) { true }
  var i = 0
  var j = 0
  var matched = false
  while (i < a.size && j < b.size) {
    if (a[i] == b[j]) {
      if (a[i].isNotBlank()) matched = true
      left[i++] = false
      right[j++] = false
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i++ else j++
  }
  if (!matched) return null
  fun ranges(words: List<String>, changed: BooleanArray) = buildList {
    var offset = 0
    var start = -1
    for ((index, word) in words.withIndex()) {
      val mark = changed[index] || word.isBlank() && index > 0 && index < words.lastIndex &&
        changed[index - 1] && changed[index + 1]
      if (mark && start < 0) start = offset
      if (!mark && start >= 0) {
        add(start until offset)
        start = -1
      }
      offset += word.length
    }
    if (start >= 0) add(start until offset)
  }
  return ranges(a, left) to ranges(b, right)
}
