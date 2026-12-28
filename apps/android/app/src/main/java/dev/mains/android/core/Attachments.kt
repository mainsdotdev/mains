package dev.mains.android.core

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.util.Base64
import java.util.UUID
import kotlinx.serialization.json.*

internal const val MAX_FILES = 5
internal const val FILE_BYTES = 2 * 1024 * 1024
private const val MAX_BASE64 = 2_800_000
internal val mime = Regex("[a-zA-Z0-9!#$&^_.+-]+/[a-zA-Z0-9!#$&^_.+-]+")
private val attachmentKey = Regex("[a-f0-9]{64}")

internal data class FileInfo(
  val name: String, val type: String, val mimeType: String, val size: Long?, val attachmentId: String? = null,
)

internal fun safeName(name: String): String = name.substringAfterLast('/').substringAfterLast('\\')
  .filterNot { it.isISOControl() || it in '\u202a'..'\u202e' || it in '\u2066'..'\u2069' }
  .trim().take(180).trimEnd { it.isHighSurrogate() }.takeUnless { it.isBlank() || it == "." || it == ".." } ?: "file"

internal class FileLimit : IOException()

// Encoded once off the main thread. Provider URIs, paths and preview data stay out of the DTO.
internal class Attachment(name: String, contentType: String, bytes: ByteArray) {
  val id: String = UUID.randomUUID().toString()
  private val format = contentType.substringBefore(';').lowercase().takeIf {
    it.length <= 128 && it.matches(mime)
  } ?: "application/octet-stream"
  val info = FileInfo(safeName(name), if (format.startsWith("image/")) "image" else "document", format, bytes.size.toLong())
  init {
    if (bytes.size > FILE_BYTES) throw FileLimit()
    if (bytes.isEmpty()) throw IOException()
  }
  private val encoded = Base64.getEncoder().encodeToString(bytes)
  val encodedSize get() = encoded.length
  fun bytes(): ByteArray = Base64.getDecoder().decode(encoded)
  fun wire() = buildJsonObject {
    put("name", info.name)
    put("mimeType", format)
    put("type", info.type)
    put("data", encoded)
  }
}

internal fun List<Attachment>.checked(): List<Attachment> {
  if (size > MAX_FILES || sumOf { it.encodedSize } > MAX_BASE64) throw FileLimit()
  return this
}

internal fun List<Attachment>.remainingBytes() =
  ((MAX_BASE64 - sumOf { it.encodedSize }) / 4 * 3).coerceIn(0, FILE_BYTES)

internal fun InputStream.readLimited(limit: Int): ByteArray {
  val result = ByteArrayOutputStream()
  val buffer = ByteArray(16384)
  while (true) {
    val n = read(buffer)
    if (n < 0) break
    if (n == 0) throw IOException()
    if (result.size() + n > limit) throw FileLimit()
    result.write(buffer, 0, n)
  }
  return result.toByteArray()
}

internal fun JsonObject.files(): List<FileInfo> =
  (this["attachments"] as? JsonArray).orEmpty().take(MAX_FILES).mapNotNull {
    val file = it as? JsonObject ?: return@mapNotNull null
    val name = file.string("name") ?: return@mapNotNull null
    FileInfo(safeName(name), file.string("type") ?: "document",
      file.string("mimeType")?.takeIf { value -> value.matches(mime) } ?: "application/octet-stream",
      (file["byteSize"] as? JsonPrimitive)?.longOrNull?.takeIf { size -> size >= 0 },
      file.string("attachmentId")?.takeIf(attachmentKey::matches))
  }
