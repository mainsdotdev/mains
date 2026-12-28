package dev.mains.android.core

import java.util.UUID
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

internal enum class PauseReason { STOPPED, FAILED, CONNECTION, TARGET, REFUSED, TURN_ENDED, UNKNOWN, PLAN, ARCHIVE, DELETE }
internal enum class QueueStatus { QUEUED, EDITING, SENDING, UNKNOWN, ERROR }

internal data class QueueEntry(
  val chat: Chat, val text: String, val files: List<Attachment>, val settings: ComposerSettings,
  val id: String = UUID.randomUUID().toString(), val status: QueueStatus = QueueStatus.QUEUED,
  val command: Command? = null, val input: DraftText = DraftText(text),
) {
  val bytes = text.encodeToByteArray().size + files.sumOf { it.encodedSize } +
    input.skills.sumOf { it.wire.toString().encodeToByteArray().size }
}

internal data class QueueEdit(val id: String, val chat: Chat, val settings: ComposerSettings)
internal data class PhoneQueue(
  val rows: List<QueueEntry> = emptyList(), val pause: PauseReason? = null,
  val edit: QueueEdit? = null, val resumed: Boolean = false,
) {
  val sending get() = rows.any { it.status == QueueStatus.SENDING }
  val unknown get() = rows.firstOrNull { it.status == QueueStatus.UNKNOWN }
  val mutable get() = !sending && unknown == null && edit == null
  fun paused(why: PauseReason) = copy(pause = if (unknown != null) PauseReason.UNKNOWN else why, resumed = false)
  fun replace(row: QueueEntry) = copy(rows = rows.map { if (it.id == row.id) row else it })
}

internal fun Command.statusArgs() = buildJsonArray {
  val payload = args.single().jsonObject
  val identity = setOf("accountId", "runId", "clientUserMessageId")
  addJsonObject {
    for (key in identity) put(key, payload.getValue(key))
    put("input", JsonObject(payload - identity))
    put("delivery", if (steering) "steer" else "queue")
  }
}

// A projection contains display data only. It cannot become a phone submission.
internal data class ComputerEntry(val text: String, val files: List<String>, val status: QueueStatus, val error: String?)
internal data class ComputerQueue(val rows: List<ComputerEntry>, val pause: String?, val expires: Long)

internal fun computerQueues(id: String, value: JsonElement, now: Long = System.currentTimeMillis()): List<ComputerQueue> =
  value.rows("queues").filter { it.string("runId") == id }.take(32).mapNotNull { queue ->
    val expires = (queue["expiresAt"] as? JsonPrimitive)?.longOrNull ?: return@mapNotNull null
    if (expires <= now) return@mapNotNull null
    val rows = (queue["messages"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>().take(32).mapNotNull entry@{ row ->
      val status = QueueStatus.entries.find { it.name.lowercase() == row.string("status") } ?: return@entry null
      val names = (row["attachmentNames"] as? JsonArray).orEmpty().take(5).mapNotNull { it.stringValue()?.let(::safeName) }
      ComputerEntry(row.string("text").orEmpty().take(4096), names, status, row.string("error")?.take(1024))
    }
    if (rows.isEmpty()) null else ComputerQueue(rows, queue.string("pauseReason")?.take(1024), minOf(expires, now + 60_000))
  }

// The session owns this consumer, so it keeps working when its conversation leaves the screen.
// All mutations run on the same dispatcher as ChatSession. Reads are cancellable until admission.
internal class MessageQueues(
  private val scope: CoroutineScope,
  private val state: () -> ChatState,
  private val server: () -> Backend?,
  private val blocked: (String) -> Boolean,
  private val publish: (Map<String, PhoneQueue>) -> Unit,
  private val delivered: (String, Boolean) -> Unit,
) {
  private val queues get() = state().queues
  private data class Attempt(val job: Job, val steering: Boolean)
  private val jobs = mutableMapOf<String, Attempt>()

  private fun set(id: String, q: PhoneQueue) {
    publish(if (q.rows.isEmpty()) queues - id else queues + (id to q))
  }

  fun clear() {
    jobs.values.toList().forEach { it.job.cancel() }
    jobs.clear()
    publish(emptyMap())
  }

  fun retire(id: String) {
    jobs.remove(id)?.job?.cancel()
    if (id in queues) publish(queues - id)
  }

  fun detach() {
    jobs.values.toList().forEach { it.job.cancel() }
    jobs.clear()
    publish(queues.mapValues { (_, q) ->
      q.copy(rows = q.rows.map {
        if (it.status == QueueStatus.SENDING) it.copy(status = QueueStatus.UNKNOWN) else it
      }).paused(q.pause ?: PauseReason.CONNECTION)
    })
  }

  fun pause(id: String, reason: PauseReason) {
    val q = queues[id] ?: return
    if (!q.sending) jobs.remove(id)?.job?.cancel()
    set(id, q.paused(reason))
  }

  fun observe(id: String, status: String) {
    val q = queues[id] ?: return
    // A terminal push during the preflight read must never turn a Steer into a new turn.
    if (jobs[id]?.steering == true && !q.sending && status != "running") {
      pause(id, PauseReason.TURN_ENDED)
    } else if (!q.resumed && q.pause == null && status in setOf("canceled", "failed")) {
      pause(id, if (status == "failed") PauseReason.FAILED else PauseReason.STOPPED)
    } else if (status != "running" && status != "queued") kick(id)
  }

  fun enqueue(chat: Chat, text: String, files: List<Attachment>, settings: ComposerSettings,
              input: DraftText = DraftText(text)): Boolean {
    val q = queues[chat.id] ?: PhoneQueue()
    val editing = q.edit?.id
    val entry = QueueEntry(chat, text, files, settings, editing ?: UUID.randomUUID().toString(), input = input)
    val rest = queues.values.flatMap { it.rows }.filterNot { it.id == editing }
    if (rest.size >= 32 || rest.sumOf { it.bytes.toLong() } + entry.bytes > 32L * 1024 * 1024) return false
    set(chat.id, if (editing == null) q.copy(rows = q.rows + entry) else q.replace(entry).copy(edit = null))
    kick(chat.id)
    return true
  }

  fun edit(id: String, editing: QueueEdit?) {
    val q = queues[id] ?: return
    set(id, q.copy(edit = editing))
    kick(id)
  }

  fun change(id: String, row: String, destination: Int?) {
    val q = queues[id]?.takeIf { it.mutable } ?: return
    val item = q.rows.find { it.id == row } ?: return
    val rows = q.rows.toMutableList()
    rows.remove(item)
    if (destination != null) rows.add(destination.coerceIn(0, rows.size), item)
    set(id, q.copy(rows = rows))
    kick(id)
  }

  fun resume(id: String) {
    val q = queues[id] ?: return
    if (q.sending || q.edit != null || blocked(id)) return
    val pending = q.unknown
    if (pending != null) {
      kick(id, check = pending)
      return
    }
    set(id, q.copy(rows = q.rows.map { it.copy(status = QueueStatus.QUEUED) }, pause = null, resumed = true))
    kick(id)
  }

  fun kickAll() = queues.keys.forEach { kick(it) }

  fun kick(id: String, steer: String? = null, check: QueueEntry? = null, wait: Long = 0) {
    val q = queues[id]
    if (q?.sending == true) return
    jobs.remove(id)?.job?.cancel()
    val backend = server() ?: return
    if (q == null || q.edit != null || !state().online || check == null && (q.unknown != null ||
        q.pause != null && steer == null)) return
    val entry = when {
      check != null -> check
      steer != null -> q.rows.find { it.id == steer && it.status == QueueStatus.QUEUED } ?: return
      else -> q.rows.first()
    }
    val account = state().directory.account
    val job = scope.launch(start = CoroutineStart.LAZY) {
      var retry = 10_000L
      var command = check?.command
      try {
        delay(wait)
        if (blocked(id)) return@launch
        if (command == null) {
          val fresh = backend.current(id, account)
          ensureActive()
          if (server() !== backend || queues[id] !== q || blocked(id)) return@launch
          if (fresh == null || fresh.readOnly || !entry.chat.sameTarget(fresh) ||
              entry.input.scope?.let { it != state().directory.contextFor(fresh) } == true ||
              fresh.mode == Mode.CODE && !state().usableWorkspace(fresh.project)) {
            pause(id, PauseReason.TARGET)
            return@launch
          }
          if (steer != null) {
            if (!fresh.canSteer) {
              pause(id, PauseReason.TURN_ENDED)
              return@launch
            }
          } else if (fresh.status != "succeeded" && !(q.resumed && fresh.status in setOf("failed", "canceled"))) {
            if (fresh.status in setOf("failed", "canceled")) observe(id, fresh.status)
            return@launch
          }
          command = Command.reply(state().directory.copy(chats = listOf(fresh)), fresh, entry.input.canonical(),
            entry.files, entry.settings, entry.id, steer != null, entry.input.skills)
        }
        val frozen = command
        set(id, q.replace(entry.copy(status = QueueStatus.SENDING, command = frozen)).copy(resumed = false))
        // A missing status endpoint on an older computer falls back to the exact original receipt.
        val accepted = check != null && try { backend.accepted(frozen) } catch (_: Refused) { false }
        ensureActive()
        if (!accepted) {
          if (entry.chat.mode == Mode.CODE && !state().usableWorkspace(entry.chat.project)) throw UnknownDelivery()
          if (backend.perform(frozen) != id) throw UnknownDelivery()
        }
        ensureActive()
        val current = queues[id] ?: return@launch
        val next = current.copy(rows = current.rows.filterNot { it.id == entry.id })
        set(id, if (check != null && next.pause == PauseReason.UNKNOWN) next.copy(pause = null) else next)
        retry = 500
        delivered(id, check == null && !frozen.steering)
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        ensureActive()
        val current = queues[id] ?: return@launch
        if (e is ResponseBusy && command?.steering == false && check == null) {
          set(id, current.replace(entry))
          retry = 1000
        } else if (command == null) {
          set(id, current.paused(PauseReason.CONNECTION))
        } else if (e is Refused && check == null) {
          set(id, current.replace(entry.copy(status = QueueStatus.ERROR)).paused(
            if (steer != null) PauseReason.TURN_ENDED else PauseReason.REFUSED))
        } else {
          set(id, current.replace(entry.copy(status = QueueStatus.UNKNOWN, command = command)).paused(PauseReason.UNKNOWN))
        }
      } finally {
        if (isActive) {
          jobs.remove(id)
          kick(id, wait = retry)
        }
      }
    }
    jobs[id] = Attempt(job, steer != null)
    job.start()
  }
}
