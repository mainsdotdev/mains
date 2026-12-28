package dev.mains.android.core

internal data class ReadingAnchor(val key: String, val offset: Int)
internal data class ReadingTarget(val index: Int, val scrollOffset: Int = 0)

// Offsets are relative to the padded start of the LazyColumn. Keep the first
// surviving visible message, including the portion clipped above the viewport.
internal fun readingTarget(
  visible: List<ReadingAnchor>, keys: List<String>, header: Boolean, direction: HistoryDirection,
): ReadingTarget? {
  val first = if (header) 1 else 0
  for (anchor in visible) {
    val index = keys.indexOf(anchor.key)
    if (index >= 0) return ReadingTarget(first + index, -anchor.offset)
  }
  // No overlap: cross the common edge. Null denotes the bottom of the page.
  return if (direction == HistoryDirection.OLDER) null else ReadingTarget(first)
}

internal data class HistoryEdges(val top: Float, val bottom: Float, val scrollable: Boolean) {
  fun page(older: Boolean, history: HistoryPosition): HistoryDirection? = when {
    !scrollable || history.paging || history.failed != null -> null
    older && top < 200 && history.older -> HistoryDirection.OLDER
    !older && bottom < 100 && history.newer && history.bounds?.end != null -> HistoryDirection.NEWER
    else -> null
  }

  fun follow(older: Boolean, history: HistoryPosition): Boolean = when {
    history.newer || history.paging -> false
    bottom <= 80 -> true
    older -> false
    else -> history.following
  }

  fun showJump(history: HistoryPosition) =
    !history.paging && (history.newer || !history.following && bottom > 220)
}
