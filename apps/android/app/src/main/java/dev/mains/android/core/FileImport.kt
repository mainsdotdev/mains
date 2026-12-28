package dev.mains.android.core

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.provider.OpenableColumns
import androidx.core.graphics.scale
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal fun decodeImage(bytes: ByteArray, maxSide: Int): Bitmap =
  decodeImage(ImageDecoder.createSource(ByteBuffer.wrap(bytes)), maxSide)

internal fun decodeImage(src: ImageDecoder.Source, maxSide: Int): Bitmap {
  return ImageDecoder.decodeBitmap(src) { decoder, info, _ ->
    val width = info.size.width
    val height = info.size.height
    if (width < 1 || height < 1 || width.toLong() * height > 120_000_000L) throw IOException()
    val scale = (maxSide.toDouble() / maxOf(width, height)).coerceAtMost(1.0)
    decoder.setTargetSize((width * scale).toInt().coerceAtLeast(1), (height * scale).toInt().coerceAtLeast(1))
    decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
  }
}

private const val SOURCE_PHOTO_BYTES = 24 * 1024 * 1024

private fun photo(name: String, source: ByteArray, limit: Int): Attachment {
  val bitmap = decodeImage(source, 1920)
  try {
    for (side in listOf(1920, 1280, 800, 480)) {
      val factor = (side.toDouble() / maxOf(bitmap.width, bitmap.height)).coerceAtMost(1.0)
      val scaled = bitmap.scale((bitmap.width * factor).toInt().coerceAtLeast(1),
        (bitmap.height * factor).toInt().coerceAtLeast(1), true)
      try {
        for (quality in listOf(88, 70, 52)) {
          val output = ByteArrayOutputStream()
          if (scaled.compress(Bitmap.CompressFormat.JPEG, quality, output) && output.size() <= limit)
            return Attachment(name, "image/jpeg", output.toByteArray())
        }
      } finally {
        if (scaled !== bitmap) scaled.recycle()
      }
    }
    throw FileLimit()
  } finally {
    bitmap.recycle()
  }
}

internal suspend fun importPhoto(file: File, current: List<Attachment>): List<Attachment> = withContext(Dispatchers.IO) {
  if (file.length() > SOURCE_PHOTO_BYTES || current.size >= MAX_FILES) throw FileLimit()
  val bytes = file.inputStream().use { it.readLimited(SOURCE_PHOTO_BYTES) }
  listOf(photo("Camera.jpg", bytes, current.remainingBytes()))
}

internal suspend fun importSelection(
  resolver: ContentResolver, uris: List<Uri>, current: List<Attachment>, photos: Boolean,
): List<Attachment> = withContext(Dispatchers.IO) {
  if (uris.size > MAX_FILES - current.size) throw FileLimit()
  val added = mutableListOf<Attachment>()
  for ((index, uri) in uris.withIndex()) {
    if (uri.scheme != ContentResolver.SCHEME_CONTENT) throw IOException()
    val remaining = (current + added).remainingBytes()
    if (remaining < 1) throw FileLimit()
    if (photos) {
      val bytes = resolver.openInputStream(uri)?.use { it.readLimited(SOURCE_PHOTO_BYTES) } ?: throw IOException()
      val name = "Photo-" + (current.size + index + 1) + ".jpg"
      added.add(photo(name, bytes, remaining / (uris.size - index)))
    } else {
      val fields = arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
      val name = resolver.query(uri, fields, null, null, null)?.use { cursor ->
        if (!cursor.moveToFirst()) throw IOException()
        val size = cursor.getColumnIndex(OpenableColumns.SIZE)
        if (size >= 0 && !cursor.isNull(size) && cursor.getLong(size) > remaining) throw FileLimit()
        cursor.getString(cursor.getColumnIndexOrThrow(OpenableColumns.DISPLAY_NAME))
      } ?: "file"
      val data = resolver.openInputStream(uri)?.use { it.readLimited(remaining) } ?: throw IOException()
      added.add(Attachment(name, resolver.getType(uri) ?: "application/octet-stream", data))
    }
  }
  added
}
