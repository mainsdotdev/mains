package dev.mains.android.ui

import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import dev.mains.android.R
import dev.mains.android.core.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.withTimeoutOrNull

private fun LazyListState.edges(density: Float): HistoryEdges {
  val info = layoutInfo
  val first = info.visibleItemsInfo.firstOrNull()
  val last = info.visibleItemsInfo.lastOrNull()
  val top = when {
    !canScrollBackward -> 0f
    first?.index == 0 -> -first.offset / density
    else -> Float.POSITIVE_INFINITY
  }
  val bottom = when {
    !canScrollForward -> 0f
    last != null && last.index == info.totalItemsCount - 1 ->
      (last.offset + last.size + info.afterContentPadding - info.viewportEndOffset) / density
    else -> Float.POSITIVE_INFINITY
  }
  return HistoryEdges(top, bottom, canScrollForward || canScrollBackward)
}

// Only consumed vertical motion can change reading intent. A resize, a
// remeasure of Markdown, or our own anchor restoration cannot request a page.
private class HistoryScroll(
  private val list: LazyListState, private val session: ChatSession, private val density: Float,
) : NestedScrollConnection {
  private var towardsStart: Boolean? = null
  private var revision = -1L
  private var landing: ReadingAnchor? = null
  private var atBoundary = false

  override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
    if (source == NestedScrollSource.UserInput && available.y != 0f) {
      landing = null
      atBoundary = false
    }
    return Offset.Zero
  }

  override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
    if (consumed.y == 0f || !list.isScrollInProgress) return Offset.Zero
    if (source != NestedScrollSource.UserInput && towardsStart == null) return Offset.Zero
    val history = session.state.value.history
    if (history.paging) return Offset.Zero
    val older = consumed.y > 0f
    towardsStart = older
    session.followHistory(list.edges(density).follow(older, history))
    return Offset.Zero
  }

  override suspend fun onPostFling(consumed: Velocity, available: Velocity): Velocity {
    val older = towardsStart ?: return Velocity.Zero
    towardsStart = null
    val state = session.state.value
    if (state.online && state.match?.saved != true) {
      list.edges(density).page(older, state.history)?.let(session::historyPage)
    }
    return Velocity.Zero
  }

  fun land(history: HistoryPosition, messages: List<Message>, match: SearchMatch?, header: Boolean, count: Int,
    restore: ReadingAnchor?) {
    if (revision == history.revision || messages.isEmpty()) return
    val initial = revision < 0
    revision = history.revision
    landing = null
    atBoundary = false
    towardsStart = null
    val hit = if (match != null && (initial || revision == 1L)) messages.indexOfFirst(match::matches) else -1
    val restored = if (initial && restore != null) messages.indexOfFirst { it.id == restore.key } else -1
    when {
      restored >= 0 && restore != null -> {
        landing = restore
        list.requestScrollToItem(restored + if (header) 1 else 0, -restore.offset)
      }
      hit >= 0 -> list.requestScrollToItem(hit + if (header) 1 else 0)
      history.following -> list.requestScrollToItem(count - 1, END_OFFSET)
      initial -> return
      history.landing == HistoryDirection.OLDER || history.landing == HistoryDirection.NEWER -> {
        val layout = list.layoutInfo
        val anchors = layout.visibleItemsInfo.filter {
          it.offset + it.size > layout.viewportStartOffset && it.offset < layout.viewportEndOffset
        }.map { ReadingAnchor(it.key.toString(), it.offset) }
        val target = readingTarget(anchors, messages.map { it.id }, header, history.landing)
        if (target == null) {
          atBoundary = true
          list.requestScrollToItem(count - 1, END_OFFSET)
        } else {
          val key = messages[target.index - if (header) 1 else 0].id
          landing = anchors.find { it.key == key }
          list.requestScrollToItem(target.index, target.scrollOffset)
        }
      }
    }
  }

  // A partially visible row above the anchor can grow when its Markdown
  // is parsed off-thread. Correct the measured delta until the next gesture.
  suspend fun settle() {
    withFrameNanos { }
    if (!atBoundary && landing == null) return
    withTimeoutOrNull(1200) {
      snapshotFlow {
        val anchor = landing
        val info = list.layoutInfo
        when {
          list.isScrollInProgress -> 0
          atBoundary && list.canScrollForward -> END_OFFSET
          anchor != null -> info.visibleItemsInfo.firstOrNull { it.key == anchor.key }?.let { it.offset - anchor.offset } ?: 0
          else -> 0
        }
      }.collect { delta ->
        if (delta == END_OFFSET && atBoundary) list.scrollToItem((list.layoutInfo.totalItemsCount - 1).coerceAtLeast(0), END_OFFSET)
        else if (delta != 0 && landing != null && (if (delta < 0) list.canScrollBackward else list.canScrollForward))
          list.scrollBy(delta.toFloat())
      }
    }
  }
}

// LazyColumn clamps an offset beyond the last row to the end, including
// very tall final replies that occupy several viewports.
private const val END_OFFSET = 1_000_000

@Composable
internal fun HistoryView(
  chat: Chat, state: ChatState, session: ChatSession, showStatus: Boolean,
  content: @Composable (Message, Boolean) -> Unit,
) {
  val list = rememberLazyListState()
  val density = LocalDensity.current.density
  val scroll = remember(list, session, density) { HistoryScroll(list, session, density) }
  val history = state.history
  val rows = state.messages
  val summaries = remember(rows) { workSummaries(rows).associateBy { it.key } }
  val toolRows = remember(rows) { rows.filter { it.tools.isNotEmpty() }.associateBy { it.id } }
  val summarized = remember(summaries) { summaries.values.flatMapTo(mutableSetOf()) { it.hidden } }
  val expanded = remember(chat.id, state.directory.account) { mutableStateMapOf<String, Boolean>() }
  val tail = rows.indexOfLast { it.fromUser } + 1
  val current = rows.getOrNull(tail)?.id?.takeIf { chat.active && !history.newer && state.match == null }
  val target = state.match?.let { rows.firstOrNull(it::matches)?.id } ?: state.restoreAnchor?.key
  SideEffect {
    if (current != null && current !in expanded) expanded[current] = true
    if (expanded.size > 512) expanded.keys.retainAll(rows.mapTo(mutableSetOf()) { it.id })
  }
  fun open(work: WorkSummary) = expanded[work.key] ?: (work.key == current || target in work.hidden)
  val messages = if (summaries.isEmpty()) rows else buildList {
    val hidden = mutableSetOf<String>()
    for (row in rows) {
      summaries[row.id]?.let { work ->
        add(Message(false, "", "work:" + work.key))
        if (!open(work)) hidden.addAll(work.hidden)
      }
      if (row.id !in hidden) add(row)
    }
  }
  val turn = rows.subList(tail, rows.size)
  val activeRow = turn.lastOrNull { it.tools.any(ToolCall::active) }
  val tool = activeRow?.tools?.lastOrNull(ToolCall::active)
  val status = showStatus && when {
    !state.online || state.stopping || chat.status != "running" -> true
    tool != null -> activeRow != rows.lastOrNull()
    else -> turn.none { it.live }
  }
  val range = history.bounds?.activity
  var activity by remember(state.selection) { mutableStateOf<ActivityRange?>(null) }
  activity?.let { frozen -> ActivitySheet(chat, state, session, frozen) { activity = null } }
  val header = history.older || range != null
  val newer = history.newer && history.bounds?.end != null
  val count = messages.size + listOf(header, status, newer).count { it }
  val dock = if (state.agents.items.isEmpty()) 0.dp else 56.dp
  val jump by remember(history, list, density) { derivedStateOf { list.edges(density).showJump(history) } }

  SideEffect { scroll.land(history, messages, state.match, header, count, state.restoreAnchor) }
  LaunchedEffect(list, state.selection, history.following) {
    if (history.following) return@LaunchedEffect
    snapshotFlow {
      val layout = list.layoutInfo
      layout.visibleItemsInfo.firstOrNull {
        it.offset + it.size > layout.viewportStartOffset && !it.key.toString().startsWith("history:")
      }?.let { ReadingAnchor(it.key.toString(), it.offset) }
    }.collect { session.rememberReadingPosition(state.selection, it) }
  }
  LaunchedEffect(scroll, history.revision) { scroll.settle() }
  LaunchedEffect(list, history.following, state.match) {
    if (!history.following || state.match != null) return@LaunchedEffect
    // Follow growth of the last row too. Releasing a drag away from the
    // bottom switches off this collector before it can move the reader.
    snapshotFlow {
      if (!list.isScrollInProgress && list.canScrollForward) list.layoutInfo.totalItemsCount else 0
    }.collect { total ->
      if (total > 0 && session.state.value.history.following && !list.isScrollInProgress) {
        list.scrollToItem(total - 1, END_OFFSET)
      }
    }
  }

  Box(Modifier.fillMaxSize().padding(bottom = dock)) {
    LazyColumn(modifier = Modifier.fillMaxSize().nestedScroll(scroll), state = list,
      contentPadding = PaddingValues(start = 16.dp, top = 38.dp, end = 16.dp, bottom = 16.dp),
      verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.Top)) {
      if (header) item("history:head") {
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
          if (history.older) PageButton(HistoryDirection.OLDER, state, session)
          if (range != null) OutlinedButton({ activity = range }, enabled = state.online) {
            Glyph(R.drawable.ic_activity, size = 18)
            Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.history_omitted, range.omitted))
          }
        }
      }
      items(messages, key = { it.id }) { row ->
        val work = if (row.id.startsWith("work:")) summaries[row.id.removePrefix("work:")] else null
        if (work == null) content(row, row.id in summarized) else {
          val visible = open(work)
          val calls = remember(toolRows, work) { work.hidden.flatMap { toolRows[it]?.tools.orEmpty() } }
          WorkDisclosure(work, calls, visible) {
            if (!visible) session.followHistory(false)
            expanded[work.key] = !visible
          }
        }
      }
      if (status) item("history:status") {
        val toolVisible by remember(list, activeRow?.id) {
          derivedStateOf { activeRow != null && list.layoutInfo.visibleItemsInfo.any { it.key == activeRow.id } }
        }
        if (!toolVisible || !state.online || state.stopping || chat.status != "running") ReplyStatus(chat, state, tool)
      }
      if (newer) item("history:end") {
        Box(Modifier.fillMaxWidth().padding(bottom = if (state.match == null) 52.dp else 0.dp),
          contentAlignment = Alignment.Center) { PageButton(HistoryDirection.NEWER, state, session) }
      }
    }
    if (history.paging && messages.isNotEmpty()) LinearProgressIndicator(Modifier.fillMaxWidth().align(Alignment.TopCenter))
    if (jump && state.match == null && (state.online || !history.newer)) {
      RoundAction(R.drawable.ic_jump_down, R.string.history_jump, session::latest,
        Modifier.align(Alignment.BottomCenter).padding(bottom = 2.dp), diameter = 40, size = 25)
    }
  }
}

@Composable
private fun PageButton(direction: HistoryDirection, state: ChatState, session: ChatSession) {
  TextButton(onClick = { session.historyPage(direction) }, enabled = state.online && !state.history.paging) {
    if (state.history.loading == direction) {
      CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
      Spacer(Modifier.width(8.dp))
    }
    Text(stringResource(if (direction == HistoryDirection.OLDER) R.string.history_older else R.string.history_newer))
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ActivitySheet(chat: Chat, state: ChatState, session: ChatSession, range: ActivityRange, dismiss: () -> Unit) {
  var page by remember { mutableStateOf<HistoryWindow?>(null) }
  var direction by remember { mutableStateOf(HistoryDirection.REFRESH) }
  var attempt by remember { mutableIntStateOf(0) }
  var loading by remember { mutableStateOf(true) }
  var error by remember { mutableStateOf(false) }
  fun load(next: HistoryDirection) {
    direction = next
    loading = true
    attempt++
  }
  LaunchedEffect(attempt) {
    val cursor = when (direction) {
      HistoryDirection.OLDER -> page?.bounds?.start
      HistoryDirection.NEWER -> page?.bounds?.end
      else -> null
    }
    error = false
    try {
      page = session.activityPage(chat.id, state.selection, range, direction, cursor)
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      error = true
    } finally {
      loading = false
    }
  }
  ModalBottomSheet(onDismissRequest = dismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    containerColor = MaterialTheme.colorScheme.surface) {
    Column(Modifier.fillMaxWidth().fillMaxHeight(.92f)) {
      Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.history_activity), Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
        IconButton(onClick = dismiss) { Glyph(R.drawable.ic_close, R.string.dismiss) }
      }
      if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
      if (error) Row(Modifier.padding(horizontal = 18.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.history_error), Modifier.weight(1f), color = MaterialTheme.colorScheme.error)
        TextButton(onClick = { load(direction) }) { Text(stringResource(R.string.read_again)) }
      }
      key(page?.bounds?.start) {
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), contentPadding = PaddingValues(18.dp),
          verticalArrangement = Arrangement.spacedBy(16.dp)) {
          if (!loading && !error && page?.messages.isNullOrEmpty()) item { Text(stringResource(R.string.history_empty)) }
          items(page?.messages.orEmpty(), key = { it.id }) { row ->
            if (row.id.startsWith("child:")) {
              Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(stringResource(R.string.history_child), style = MaterialTheme.typography.labelMedium)
                MarkdownText(row.text)
                row.deferred?.let { FullContent(chat.id, it, session) }
              }
            } else ChatMessage(row, chat, state, session)
          }
        }
      }
      Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp), horizontalArrangement = Arrangement.SpaceBetween) {
        TextButton({ load(HistoryDirection.OLDER) }, enabled = !loading && page?.bounds?.hasOlder == true) {
          Text(stringResource(R.string.history_back))
        }
        TextButton({ load(HistoryDirection.NEWER) }, enabled = !loading && page?.bounds?.hasNewer == true) {
          Text(stringResource(R.string.history_next))
        }
      }
    }
  }
}
