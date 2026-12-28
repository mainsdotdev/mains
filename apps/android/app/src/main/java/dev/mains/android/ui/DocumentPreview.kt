package dev.mains.android.ui

import android.graphics.Bitmap
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.core.graphics.createBitmap
import dev.mains.android.R
import dev.mains.android.core.FILE_BYTES
import dev.mains.android.core.FileInfo
import java.io.File
import kotlinx.coroutines.*

internal fun FileInfo.canPreview() = (size == null || size <= FILE_BYTES) &&
  (mimeType.startsWith("text/") || mimeType in setOf("application/pdf", "application/json", "application/xml",
    "application/javascript") || name.substringAfterLast('.').lowercase() in setOf("txt", "md", "csv", "log", "json"))

internal data class PdfPage(val count: Int, val image: Bitmap)

// PdfRenderer needs a seekable descriptor. Unlink the private file as soon as
// it is open so there is no persistent copy after the descriptor closes.
private fun renderPage(directory: File, bytes: ByteArray, index: Int): PdfPage {
  val temp = File.createTempFile("preview-", ".pdf", directory)
  try {
    temp.writeBytes(bytes)
    return renderPdfPage(temp, index, unlink = true)
  } finally {
    temp.delete()
  }
}

internal fun renderPdfPage(file: File, index: Int, unlink: Boolean = false): PdfPage {
  ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { fd ->
    if (unlink) file.delete()
    PdfRenderer(fd).use { renderer ->
      renderer.openPage(index).use { page ->
        val scale = 1440f / maxOf(page.width, page.height).coerceAtLeast(1)
        val bitmap = createBitmap((page.width * scale).toInt().coerceAtLeast(1), (page.height * scale).toInt().coerceAtLeast(1))
        bitmap.eraseColor(android.graphics.Color.WHITE)
        page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
        return PdfPage(renderer.pageCount, bitmap)
      }
    }
  }
}

@Composable
internal fun DocumentPreview(file: FileInfo, read: suspend () -> ByteArray) {
  val directory = LocalContext.current.cacheDir
  var page by remember(file) { mutableIntStateOf(0) }
  var count by remember(file) { mutableIntStateOf(1) }
  var attempt by remember(file) { mutableIntStateOf(0) }
  var bytes by remember(file) { mutableStateOf<ByteArray?>(null) }
  var failed by remember(file) { mutableStateOf(false) }
  var bitmap by remember(file, page) { mutableStateOf<Bitmap?>(null) }
  var parts by remember(file) { mutableStateOf<List<String>>(emptyList()) }
  LaunchedEffect(file, page, attempt) {
    failed = false
    try {
      val data = bytes ?: read().also { bytes = it }
      if (file.mimeType == "application/pdf") {
        val result = withContext(Dispatchers.IO) { renderPage(directory, data, page) }
        count = result.count
        bitmap = result.image
      } else if (parts.isEmpty()) {
        parts = withContext(Dispatchers.Default) {
          val text = data.decodeToString(throwOnInvalidSequence = true)
          buildList {
            var start = 0
            while (start < text.length) {
              var end = minOf(start + 8192, text.length)
              if (text[end - 1].isHighSurrogate()) end--
              add(text.substring(start, end))
              start = end
            }
          }
        }
        count = parts.size
      }
    } catch (cancelled: CancellationException) {
      throw cancelled
    } catch (_: Exception) {
      failed = true
    }
  }
  val image = bitmap
  when {
    failed -> {
      Text(stringResource(R.string.preview_unavailable))
      TextButton(onClick = { bytes = null; attempt++ }) { Text(stringResource(R.string.read_again)) }
    }
    image != null -> Image(image.asImageBitmap(), file.name, Modifier.fillMaxWidth().heightIn(max = 420.dp))
    parts.isNotEmpty() -> key(page) {
      SelectionContainer {
        Text(parts[page], Modifier.heightIn(max = 380.dp).verticalScroll(rememberScrollState()),
          style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace)
      }
    }
    else -> LinearProgressIndicator(Modifier.fillMaxWidth())
  }
  if (count > 1) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween,
    verticalAlignment = Alignment.CenterVertically) {
    IconButton(onClick = { page-- }, enabled = page > 0, modifier = Modifier.rotate(90f)) {
      Glyph(R.drawable.ic_down, R.string.previous_page, 17)
    }
    Text((page + 1).toString() + " / " + count, style = MaterialTheme.typography.labelLarge)
    IconButton(onClick = { page++ }, enabled = page + 1 < count, modifier = Modifier.rotate(-90f)) {
      Glyph(R.drawable.ic_down, R.string.next_page, 17)
    }
  }
}
