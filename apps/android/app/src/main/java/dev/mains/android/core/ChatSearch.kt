package dev.mains.android.core

import java.io.IOException
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

internal const val SEARCH_SIZE = 25
private const val MAX_DATE = 253402300799000L

// The backend limits queries by UTF-16 length. Avoid splitting a surrogate pair.
internal fun String.searchQuery() = trim().take(200).trimEnd { it.isHighSurrogate() }

internal data class SearchCursor(val rank: Int, val createdAt: Long, val runId: String) {
  fun wire() = buildJsonObject {
    put("rank", rank)
    put("createdAt", createdAt)
    put("runId", runId)
  }
}

internal data class SearchHit(
  val id: String, val title: String, val provider: String, val mode: Mode, val context: String?,
  val updated: Long, val snippet: String?, val cursor: MessageCursor? = null, val localKey: String? = null,
)

internal data class SearchPage(val items: List<SearchHit>, val next: SearchCursor? = null) {
  companion object {
    fun parse(value: JsonElement, previous: SearchCursor?): SearchPage {
      fun invalid(): Nothing = throw IOException()
      fun JsonObject.number(key: String) = (get(key) as? JsonPrimitive)?.takeUnless { it.isString }?.longOrNull ?: invalid()
      fun JsonObject.date(key: String) = number(key).takeIf { it in 0..MAX_DATE } ?: invalid()
      fun JsonObject.runId() = required("runId").takeIf { it.encodeToByteArray().size <= 800 } ?: invalid()
      fun JsonObject.field(key: String, bytes: Int): String? {
        val raw = get(key) ?: return null
        if (raw == JsonNull) return null
        return raw.stringValue()?.takeIf { it.encodeToByteArray().size <= bytes } ?: invalid()
      }
      val page = value as? JsonObject ?: invalid()
      val hits = page["items"] as? JsonArray ?: invalid()
      if (hits.size > SEARCH_SIZE) invalid()
      val items = hits.map { item ->
        val row = item as? JsonObject ?: invalid()
        val mode = Mode.entries.firstOrNull { it.wire == row.string("mode") } ?: invalid()
        val cursor = row["messageCursor"]?.takeUnless { it == JsonNull }?.let {
          val key = it as? JsonObject ?: invalid()
          if (key.string("source") != "artifact") invalid()
          MessageCursor(key.number("id").takeIf { id -> id in 1 until Long.MAX_VALUE } ?: invalid(), key.date("timestamp"))
        }
        SearchHit(row.runId(), row.field("title", 2048) ?: invalid(), row.required("providerId"), mode,
          row.field("context", 4096), row.date("updatedAt"), row.field("snippet", 4096), cursor)
      }
      if (items.distinctBy { it.id }.size != items.size) invalid()
      val next = page["nextCursor"]?.takeUnless { it == JsonNull }?.let {
        val key = it as? JsonObject ?: invalid()
        val rank = key.number("rank").takeIf { r -> r in 0L..4L } ?: invalid()
        SearchCursor(rank.toInt(), key.date("createdAt"), key.runId())
      }
      if (next != null && (next == previous || items.isEmpty())) invalid()
      return SearchPage(items, next)
    }
  }
}

internal data class ChatSearch(
  val query: String = "", val items: List<SearchHit> = emptyList(), val next: SearchCursor? = null,
  val loading: Boolean = false, val saved: Boolean = false, val failed: Boolean = false,
  val opening: String? = null,
)

internal data class SearchMatch(val query: String, val hit: SearchHit, val saved: Boolean) {
  fun matches(row: Message) = if (hit.localKey != null) hit.localKey == row.id
    else hit.cursor != null && hit.cursor.id == row.artifactId
}

internal fun searchArgs(account: String, query: String, cursor: SearchCursor?) = buildJsonArray {
  addJsonObject {
    put("accountId", account)
    put("query", query.searchQuery())
    put("limit", SEARCH_SIZE)
    if (cursor != null) put("cursor", cursor.wire())
  }
}

internal fun Directory.localHits(query: String, windows: Map<String, List<Message>>): List<SearchHit> {
  val q = query.searchQuery()
  if (q.isEmpty()) return emptyList()
  return chats.mapNotNull { chat ->
    val row = windows[chat.id]?.lastOrNull { !it.live && it.text.contains(q, true) }
    val context = projects(chat.mode).find { it.id == chat.project }?.name
    if (row == null && !chat.title.contains(q, true) && context?.contains(q, true) != true) return@mapNotNull null
    val snippet = row?.text?.let {
      val start = (it.indexOf(q, ignoreCase = true) - 65).coerceAtLeast(0)
      (if (start > 0) "…" else "") + it.drop(start).trimStart { c -> c.isLowSurrogate() }
        .take(340).trimEnd { c -> c.isHighSurrogate() }
    }
    SearchHit(chat.id, chat.title, chat.provider, chat.mode, context,
      chat.updated, snippet, localKey = row?.id)
  }.sortedByDescending { it.title.contains(q, true) }
}

// A search and its optional open belong to one connection, query and selection.
internal class ChatFinder(
  private val scope: CoroutineScope,
  private val state: () -> ChatState,
  private val backend: () -> Backend?,
  private val saved: () -> SavedChats,
  private val update: (ChatSearch) -> Unit,
  private val select: (Chat, SearchMatch?) -> Unit,
) {
  private var job: Job? = null

  fun clear() {
    job?.cancel()
    update(ChatSearch())
  }

  fun refresh() {
    val query = state().search.query
    if (query.isNotBlank()) search(query)
  }

  fun search(input: String, more: Boolean = false) {
    val query = input.searchQuery()
    if (query.isEmpty()) return clear()
    val before = state()
    val previous = before.search
    val cursor = if (more) {
      if (previous.loading || previous.query != query || previous.opening != null) return
      previous.next ?: return
    } else null
    job?.cancel()
    val loading = if (more) previous.copy(loading = true, failed = false) else ChatSearch(query, loading = true)
    update(loading)
    val server = backend()?.takeIf { before.online }
    job = scope.launch {
      if (!more) delay(230)
      val account = before.directory.account
      val page = if (server == null) null else try {
        server.search(account, query, cursor)
      } catch (e: Exception) {
        ensureActive()
        null
      }
      ensureActive()
      if (state().directory.account != account || state().search != loading) return@launch
      if (page == null && more) {
        update(previous.copy(failed = true))
      } else if (page == null) {
        val windows = saved().windows
        val directory = state().directory
        val hits = withContext(Dispatchers.Default) { directory.localHits(query, windows) }
        ensureActive()
        update(ChatSearch(query, hits, saved = true))
      } else {
        val items = (loading.items + page.items).distinctBy { it.id }
        val stalled = more && items.size == loading.items.size && page.next != null
        update(ChatSearch(query, items, page.next.takeUnless { stalled }, failed = stalled))
      }
    }
  }

  fun open(hit: SearchHit) {
    val source = state()
    val search = source.search
    if (source.locked || search.opening != null || hit !in search.items) return
    job?.cancel()
    val server = backend()
    val opening = search.copy(opening = hit.id, loading = false)
    update(opening)
    job = scope.launch {
      val known = source.directory.chats.find { it.id == hit.id }
      // Search can reach beyond runs:getAll. Obtain the actual run before navigating.
      val chat = known ?: try {
        server?.current(hit.id, source.directory.account)
      } catch (e: Exception) {
        ensureActive()
        null
      }
      ensureActive()
      val current = state()
      if (source.selection != current.selection || source.directory.account != current.directory.account ||
        current.search != opening || server !== backend()) return@launch
      if (chat == null || chat.id != hit.id || chat.mode != hit.mode || chat.provider != hit.provider || current.locked) {
        update(opening.copy(opening = null, failed = true))
        return@launch
      }
      val match = if (hit.cursor != null || hit.localKey != null) SearchMatch(search.query, hit, search.saved) else null
      select(chat, match)
    }
  }
}
