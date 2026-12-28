package dev.mains.android.core

import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.net.URLDecoder
import java.util.Base64
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

internal const val OUTPUT_LIMIT = 100 * 1024 * 1024
internal const val OUTPUT_CHUNK = 128 * 1024
private const val TEXT_PAGE = 64 * 1024

internal sealed interface PreviewFile {
  val name: String
  val mime: String
  val size: Long
  val preview: String
}

internal sealed interface OutputFile : PreviewFile { val run: String }
internal sealed interface RemoteFile : PreviewFile, AtlasSource

internal data class RunOutput(
  override val run: String, val artifact: Long, override val name: String, override val mime: String,
  override val size: Long, override val version: String, override val preview: String,
) : OutputFile, RemoteFile

internal class LinkedMarkdown(override val run: String, val relativePath: String, val bytes: ByteArray) : OutputFile {
  override val name = safeName(relativePath)
  override val size = bytes.size.toLong()
  override val preview = "markdown"
  override val mime = "text/markdown"
}

private fun JsonObject.integer(key: String) = (this[key] as? JsonPrimitive)?.takeUnless { it.isString }?.longOrNull
  ?.takeIf { it >= 0 } ?: throw IOException()
private fun JsonObject.nextOffset(): Int? = if (this["nextOffset"] == null || this["nextOffset"] == JsonNull) null
  else integer("nextOffset").takeIf { it <= Int.MAX_VALUE }?.toInt() ?: throw IOException()

internal data class OutputPage(val items: List<RunOutput>, val next: Int? = null) {
  companion object {
    fun parse(value: JsonObject, run: String, offset: Int): OutputPage {
      val list = value["items"] as? JsonArray ?: throw IOException()
      val next = value.nextOffset()
      if (list.size > 100 || next != null && next <= offset) throw IOException()
      val seen = mutableSetOf<Long>()
      return OutputPage(list.map {
        val data = it as? JsonObject ?: throw IOException()
        val id = data.positiveId("artifactId") ?: throw IOException()
        if (data.string("runId") != run || !seen.add(id)) throw IOException()
        val type = data.required("mimeType").lowercase().takeIf { it.length <= 128 && it.matches(mime) }
          ?: "application/octet-stream"
        RunOutput(run, id, safeName(data.required("name")), type, data.integer("byteSize"),
          data.required("version").takeIf { it.length <= 512 } ?: throw IOException(), data.required("previewType"))
      }, next)
    }
  }
}

internal fun RemoteFile.decode(chunk: JsonObject, offset: Int): ByteArray {
  if (chunk.string("version") != version || chunk.integer("offset") != offset.toLong() ||
    chunk.integer("byteSize") != size) throw IOException()
  val encoded = chunk.string("base64")?.takeIf { it.length <= 174764 } ?: throw IOException()
  val bytes = try { Base64.getDecoder().decode(encoded) } catch (_: IllegalArgumentException) { throw IOException() }
  val end = offset + bytes.size
  val next = chunk.nextOffset()
  if (bytes.size > OUTPUT_CHUNK || bytes.isEmpty() && size != 0L || end > size ||
    (if (end.toLong() == size) next != null else next != end)) throw IOException()
  return bytes
}

internal class AmbiguousOutput : IOException()

// These strings are references on the paired computer. Never convert them to
// Android File paths or pass them to an intent.
private val scheme = Regex("^[a-zA-Z][a-zA-Z0-9+.-]*:")
private val drive = Regex("^[a-zA-Z]:/")
private val lineNumber = Regex(":\\d+(?::\\d+)?$")
internal fun outputPath(href: String, base: String? = null): String? {
  if (href.isBlank() || href.length > 4096) return null
  var path = try {
    URLDecoder.decode(href.replace("+", "%2B"), "UTF-8").replace('\\', '/')
  } catch (_: IllegalArgumentException) { return null }
  if (path.any { it.isISOControl() } || path.contains('�')) return null
  if (path.startsWith("file:", true)) {
    path = path.drop(5)
    if (path.startsWith("//localhost/", true)) path = path.drop(11)
    else if (path.startsWith("///")) path = path.drop(2)
    if (!path.startsWith('/')) return null
  }
  if (path.startsWith("//") || scheme.containsMatchIn(path) && !drive.containsMatchIn(path)) return null
  path = path.substringBefore('?').substringBefore('#').replace(lineNumber, "")
  if (!path.startsWith('/') && !drive.containsMatchIn(path) && base != null && '/' in base)
    path = base.substringBeforeLast('/') + "/" + path
  val parts = mutableListOf<String>()
  for (part in path.split('/')) when (part) {
    ".", "" -> Unit
    ".." -> if (parts.isEmpty()) return null else parts.removeAt(parts.lastIndex)
    else -> parts.add(part)
  }
  val name = parts.lastOrNull() ?: return null
  if (!name.contains('.') || name != safeName(name)) return null
  return (if (path.startsWith('/')) "/" else "") + parts.joinToString("/")
}

internal class OutputReader(private val server: Backend, private val chat: Chat, private val checkOwner: () -> Unit) {
  private suspend fun check() {
    currentCoroutineContext().ensureActive()
    checkOwner()
  }

  private suspend fun page(offset: Int): OutputPage {
    check()
    val data = server.outputs(chat.id, offset)
    check()
    if (data.items.size > 100 || data.items.any { it.run != chat.id } ||
      data.next != null && data.next <= offset) throw IOException()
    return data
  }

  // Missing or removed files can leave a completely empty page.
  suspend fun available(start: Int = 0): OutputPage {
    require(start >= 0)
    var offset = start
    repeat(128) {
      val page = page(offset)
      if (page.items.isNotEmpty() || page.next == null) return page
      offset = page.next
    }
    throw IOException()
  }

  suspend fun resolve(href: String, base: String? = null): OutputFile {
    val path = outputPath(href, base) ?: throw Refused()
    val name = path.substringAfterLast('/')
    var offset = 0
    var found: RunOutput? = null
    repeat(128) {
      val page = page(offset)
      for (file in page.items) if (file.name == name) {
        if (found != null) throw AmbiguousOutput()
        found = file
      }
      if (page.next == null) {
        found?.let { return it }
        if (name.substringAfterLast('.').lowercase() !in setOf("md", "markdown") ||
          chat.mode == Mode.CODE && (chat.provider != "antigravity" || chat.readOnly)) throw Refused()
        check()
        val doc = server.linkedMarkdown(chat.id, path)
        check()
        val relative = outputPath(doc.required("relativePath")) ?: throw Refused()
        val data = doc.string("content")?.encodeToByteArray() ?: throw Refused()
        if (relative.startsWith('/') || drive.containsMatchIn(relative) || data.size > FILE_BYTES ||
          relative.substringAfterLast('/') != name) throw Refused()
        return LinkedMarkdown(chat.id, relative, data)
      }
      offset = page.next
    }
    throw IOException()
  }

  suspend fun download(file: OutputFile, destination: File, progress: (Float) -> Unit = {}) {
    if (file.run != chat.id) throw Refused()
    downloadPreview(file, destination, progress, ::check) { server.outputChunk(file as RunOutput, it) }
  }
}

// The caller owns a completed file. Cancellation and failures remove every partial file.
internal suspend fun downloadPreview(
  file: PreviewFile, destination: File, progress: (Float) -> Unit, validate: suspend () -> Unit,
  read: suspend (Int) -> JsonObject,
) {
  if (file.size !in 0..OUTPUT_LIMIT.toLong()) throw Refused()
  var created = false
  try {
    withContext(Dispatchers.IO) {
      validate()
      if (!destination.createNewFile()) throw IOException()
      created = true
      destination.outputStream().buffered().use { sink ->
        when (file) {
          is LinkedMarkdown -> sink.write(file.bytes)
          is RemoteFile -> {
            var offset = 0
            var count = 0
            do {
              validate()
              if (++count > 4096) throw IOException()
              val chunk = read(offset)
              validate()
              val part = file.decode(chunk, offset)
              sink.write(part)
              offset += part.size
              progress(if (file.size == 0L) 1f else offset.toFloat() / file.size)
            } while (offset < file.size)
          }
        }
      }
      validate()
    }
    validate()
  } catch (failure: Throwable) {
    if (created) destination.delete()
    throw failure
  }
}

internal data class TextPage(val text: String, val next: Long?) {
  companion object {
    fun read(file: File, offset: Long): TextPage = RandomAccessFile(file, "r").use { input ->
      val size = input.length()
      if (offset !in 0..size || size > OUTPUT_LIMIT) throw IOException()
      input.seek(offset)
      val bytes = ByteArray(minOf(TEXT_PAGE.toLong(), size - offset).toInt())
      input.readFully(bytes)
      for (trim in 0..if (offset + bytes.size < size) 3 else 0) {
        val length = bytes.size - trim
        val text = try { bytes.decodeToString(0, length, throwOnInvalidSequence = true) }
          catch (_: java.nio.charset.CharacterCodingException) { continue }
        return@use TextPage(text, (offset + length).takeIf { it < size })
      }
      throw IOException()
    }
  }
}
