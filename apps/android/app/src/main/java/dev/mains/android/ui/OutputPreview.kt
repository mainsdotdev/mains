package dev.mains.android.ui

import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.widget.Toast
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
import dev.mains.android.R
import dev.mains.android.core.*
import java.io.File
import kotlinx.coroutines.*

@Composable
internal fun OutputPreview(file: PreviewFile, session: ChatSession, state: ChatState) {
  val context = LocalContext.current
  var local by remember { mutableStateOf<File?>(null) }
  var attempt by remember { mutableIntStateOf(0) }
  var progress by remember { mutableFloatStateOf(0f) }
  var failed by remember { mutableStateOf(false) }
  val canPreview = file.mime == "application/pdf" || file.preview in setOf("markdown", "text", "image")
  val allowed = file.size <= OUTPUT_LIMIT
  val fetch = allowed && (attempt > 0 || canPreview)
  // Keep the verified revision while the Android share sheet is foregrounded.
  // A pending download still belongs to its original selection and connection.
  LaunchedEffect(fetch, attempt) {
    if (!fetch) return@LaunchedEffect
    failed = false
    progress = 0f
    var destination: File? = null
    try {
      val target = outputDestination(context, file)
      destination = target
      when (file) {
        is OutputFile -> session.outputReader(file.run, state.selection).download(file, target) { progress = it }
        is AtlasFile -> session.atlasReader(state).download(file, target) { progress = it }
      }
      local = target
      awaitCancellation()
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      failed = true
    } finally {
      destination?.delete()
    }
  }
  Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
    val ready = local
    Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
      when {
        !allowed -> Text(stringResource(R.string.output_limit), Modifier.padding(24.dp))
        !fetch || failed -> Column(Modifier.padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.spacedBy(12.dp)) {
          Glyph(R.drawable.ic_note, size = 36, color = MaterialTheme.colorScheme.primary)
          Text(stringResource(if (failed) R.string.output_error else R.string.preview_unavailable))
          Button(onClick = { attempt++ }, enabled = state.online) {
            Text(stringResource(if (failed) R.string.read_again else R.string.output_prepare))
          }
        }
        ready == null -> Column(Modifier.padding(36.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
          Text(stringResource(R.string.output_loading) + " " + (100 * progress).toInt() + "%")
          LinearProgressIndicator(progress = { progress }, modifier = Modifier.fillMaxWidth())
        }
        file.size == 0L -> Text(stringResource(R.string.output_empty_file))
        else -> FilePages(ready, file, canPreview)
      }
    }
    if (ready != null) DeliveryButtons(ready, file)
  }
}

@Composable
private fun DeliveryButtons(ready: File, file: PreviewFile) {
  val context = LocalContext.current
  val scope = rememberCoroutineScope()
  var saving by remember { mutableStateOf(false) }
  var saved by remember { mutableStateOf(false) }
  HorizontalDivider()
  Row(Modifier.fillMaxWidth().padding(14.dp), horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterHorizontally)) {
    Button(enabled = !saving && !saved, onClick = {
      saving = true
      scope.launch {
        try {
          saveOutput(context, file, ready)
          saved = true
          Toast.makeText(context, R.string.output_saved, Toast.LENGTH_SHORT).show()
        } catch (e: CancellationException) {
          throw e
        } catch (_: Exception) {
          Toast.makeText(context, R.string.output_save_failed, Toast.LENGTH_SHORT).show()
        } finally {
          saving = false
        }
      }
    }) {
      if (saving) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
      else Glyph(if (saved) R.drawable.ic_check else R.drawable.ic_download, size = 18)
      Spacer(Modifier.width(8.dp))
      Text(stringResource(if (saved) R.string.output_downloaded else R.string.output_download))
    }
    OutlinedButton(onClick = {
      runCatching { sendOutput(context, file, ready, share = true) }.onFailure {
        Toast.makeText(context, R.string.output_share_failed, Toast.LENGTH_SHORT).show()
      }
    }) {
      Glyph(R.drawable.ic_share, size = 18)
      Spacer(Modifier.width(8.dp))
      Text(stringResource(R.string.output_share))
    }
  }
}

@Composable
private fun FilePages(local: File, file: PreviewFile, canPreview: Boolean) {
  var index by remember { mutableIntStateOf(0) }
  val offsets = remember { mutableListOf(0L) }
  val context = LocalContext.current
  var bitmap by remember(index) { mutableStateOf<Bitmap?>(null) }
  var page by remember(index) { mutableStateOf<TextPage?>(null) }
  var count by remember { mutableIntStateOf(1) }
  var failed by remember(index) { mutableStateOf(!canPreview) }
  val pdf = file.mime == "application/pdf"
  LaunchedEffect(index) {
    if (!canPreview) return@LaunchedEffect
    try {
      when {
        pdf -> {
          val result = withContext(Dispatchers.IO) { renderPdfPage(local, index) }
          count = result.count
          bitmap = result.image
        }
        file.preview == "image" -> bitmap = withContext(Dispatchers.IO) {
          decodeImage(ImageDecoder.createSource(local), 2048)
        }
        else -> {
          val offset = offsets[index]
          page = withContext(Dispatchers.IO) { TextPage.read(local, offset) }
        }
      }
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      failed = true
    }
  }
  val image = bitmap
  val text = page?.text
  val next = page?.next
  Column(Modifier.fillMaxSize()) {
    Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
      when {
        failed -> Column(Modifier.padding(20.dp), horizontalAlignment = Alignment.CenterHorizontally) {
          Text(stringResource(R.string.preview_unavailable))
          TextButton(onClick = {
            runCatching { sendOutput(context, file, local, share = false) }.onFailure {
              Toast.makeText(context, R.string.output_share_failed, Toast.LENGTH_SHORT).show()
            }
          }) { Text(stringResource(R.string.output_open)) }
        }
        image != null -> Image(image.asImageBitmap(), file.name, Modifier.fillMaxSize().padding(12.dp))
        text != null -> key(index) {
          Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(18.dp)) {
            if (file.preview == "markdown") MarkdownText(text)
            else SelectionContainer { Text(text, style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace) }
          }
        }
        else -> CircularProgressIndicator()
      }
    }
    if (index > 0 || count > 1 || next != null) PageControls(index, index + 1 < count || next != null, count.takeIf { pdf }) {
      if (it == offsets.size && next != null) offsets.add(next)
      index = it
    }
  }
}

@Composable
internal fun PageControls(index: Int, hasNext: Boolean, count: Int? = null, move: (Int) -> Unit) {
  Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), horizontalArrangement = Arrangement.SpaceBetween,
    verticalAlignment = Alignment.CenterVertically) {
    IconButton(enabled = index > 0, onClick = { move(index - 1) }, modifier = Modifier.rotate(90f)) {
      Glyph(R.drawable.ic_down, R.string.previous_page, 18)
    }
    Text(if (count == null) stringResource(R.string.output_page, index + 1) else "${index + 1} / $count",
      style = MaterialTheme.typography.labelLarge)
    IconButton(enabled = hasNext, onClick = { move(index + 1) }, modifier = Modifier.rotate(-90f)) {
      Glyph(R.drawable.ic_down, R.string.next_page, 18)
    }
  }
}
