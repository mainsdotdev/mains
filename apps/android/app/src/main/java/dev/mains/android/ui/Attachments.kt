package dev.mains.android.ui

import android.net.Uri
import android.text.format.Formatter
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.window.Dialog
import androidx.core.content.FileProvider
import dev.mains.android.R
import dev.mains.android.core.*
import java.io.File
import java.io.IOException
import kotlinx.coroutines.*

@Composable
internal fun AttachmentButton(state: ChatState, session: ChatSession, plugins: () -> Unit) {
  val context = LocalContext.current.applicationContext
  var menu by remember { mutableStateOf(false) }
  var request by rememberSaveable { mutableStateOf("") }
  val directory = File(context.cacheDir, "captures")
  fun selected(uris: List<Uri>, photos: Boolean) {
    if (uris.isNotEmpty()) session.importFiles(request) { current ->
      importSelection(context.contentResolver, uris, current, photos)
    }
  }
  val files = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { selected(it, false) }
  val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(MAX_FILES)) { selected(it, true) }
  val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { taken ->
    val file = File(directory, "$request.jpg")
    if (!taken) file.delete()
    else session.importFiles(request) { current ->
      try { importPhoto(file, current) } finally { file.delete() }
    }
  }
  fun launch(block: () -> Unit) {
    menu = false
    request = session.beginPicker()
    try { block() } catch (_: Exception) {
      File(directory, "$request.jpg").delete()
      session.importFiles(request) { throw IOException() }
    }
  }
  Box {
    IconButton(onClick = { menu = true }, enabled = !state.locked && !state.deleting) {
      Glyph(R.drawable.ic_plus, R.string.ctx_menu, 25)
    }
    MainsMenu(expanded = menu, onDismissRequest = { menu = false }) {
      DropdownMenuItem(text = { Text(stringResource(R.string.ctx_plugins)) }, leadingIcon = { Glyph(R.drawable.ic_plugin) },
        enabled = state.online, onClick = { menu = false; plugins() })
      HorizontalDivider()
      val canAttach = state.files.size < MAX_FILES
      Text(stringResource(R.string.file_size_hint), Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
        style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
      DropdownMenuItem(enabled = canAttach, text = { Text(stringResource(R.string.choose_file)) }, leadingIcon = { Glyph(R.drawable.ic_folder) },
        onClick = { launch { files.launch(arrayOf("*/*")) } })
      DropdownMenuItem(enabled = canAttach, text = { Text(stringResource(R.string.choose_photo)) }, leadingIcon = { Glyph(R.drawable.ic_image) },
        onClick = { launch { photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) } })
      DropdownMenuItem(enabled = canAttach, text = { Text(stringResource(R.string.take_photo)) }, leadingIcon = { Glyph(R.drawable.ic_camera) },
        onClick = {
          launch {
            directory.mkdirs()
            val file = File(directory, "$request.jpg")
            if (!file.createNewFile()) throw IOException()
            camera.launch(FileProvider.getUriForFile(context, context.packageName + ".capture", file))
          }
        })
    }
  }
}

@Composable
internal fun DraftFiles(state: ChatState, session: ChatSession) {
  Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(top = 6.dp),
    horizontalArrangement = Arrangement.spacedBy(8.dp)) {
    for (file in state.files) key(file.id) {
      FileTile(file.info, draft = file, remove = { session.removeFile(file.id) }, enabled = !state.locked && !state.deleting)
    }
  }
}

@Composable
internal fun SentFile(info: FileInfo, runId: String, session: ChatSession, online: Boolean) {
  FileTile(info, runId = runId, session = session, online = online)
}

@Composable
private fun FileTile(
  info: FileInfo, draft: Attachment? = null, runId: String? = null, session: ChatSession? = null,
  online: Boolean = true, remove: (() -> Unit)? = null, enabled: Boolean = true,
) {
  val colors = MaterialTheme.colorScheme
  var preview by remember(info) { mutableStateOf(false) }
  val context = LocalContext.current
  val label = stringResource(R.string.preview_file, info.name)
  val type = info.name.substringAfterLast('.', "").takeIf { it.length in 1..8 && it.all(Char::isLetterOrDigit) }
    ?.uppercase() ?: info.mimeType.substringAfter('/').substringBefore('+').uppercase().take(14)
  val size = info.size?.let { Formatter.formatShortFileSize(context, it) }
  val image = info.type == "image" && (draft != null || info.attachmentId != null && online)
  suspend fun bytes(side: Int): ByteArray = if (draft != null) withContext(Dispatchers.Default) { draft.bytes() }
    else requireNotNull(session).image(requireNotNull(runId), requireNotNull(info.attachmentId), side)
  Surface(shape = RoundedCornerShape(15.dp), color = colors.surfaceContainer) {
    Row(verticalAlignment = Alignment.CenterVertically) {
      Row(Modifier.semantics { contentDescription = label }.clickable { preview = true }.padding(9.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Box(Modifier.size(42.dp).clip(RoundedCornerShape(9.dp)).background(colors.primaryContainer),
          contentAlignment = Alignment.Center) {
          if (image) FileImage(info, 256, false) { bytes(256) }
          else Glyph(if (info.type == "image") R.drawable.ic_image else R.drawable.ic_note, size = 21, color = colors.primary)
        }
        Column(Modifier.widthIn(max = 148.dp)) {
          Text(info.name, maxLines = 1, overflow = TextOverflow.MiddleEllipsis, style = MaterialTheme.typography.labelLarge)
          Text(listOfNotNull(type, size).joinToString(" · "), style = MaterialTheme.typography.labelSmall,
            color = colors.onSurfaceVariant)
        }
      }
      if (remove != null) {
        val removeLabel = stringResource(R.string.remove_file, info.name)
        IconButton(modifier = Modifier.semantics { contentDescription = removeLabel }, enabled = enabled, onClick = remove) {
          Box(Modifier.size(24.dp).background(colors.onSurface.copy(.08f), CircleShape), contentAlignment = Alignment.Center) {
            Glyph(R.drawable.ic_close, size = 15)
          }
        }
      }
    }
  }
  if (preview) Dialog(onDismissRequest = { preview = false }) {
    Surface(shape = RoundedCornerShape(22.dp)) {
      Column(Modifier.fillMaxWidth().padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
          Text(info.name, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
          IconButton(onClick = { preview = false }) { Glyph(R.drawable.ic_close, R.string.dismiss) }
        }
        Text(listOfNotNull(info.mimeType, size).joinToString(" · "), style = MaterialTheme.typography.bodySmall)
        if (draft == null && runId != null && session != null && !session.demo && info.attachmentId != null) {
          val state by session.state.collectAsStateWithLifecycle()
          if (state.selectedId == runId && state.selected?.readOnly == false) {
            val source by produceState<SentAttachment?>(null, runId, info, state.atlasConnection) {
              value = null
              if (state.online) try { value = session.describeAttachment(runId, info) }
              catch (cancel: CancellationException) { throw cancel }
              catch (_: Exception) { /* The preview remains available without a versioned descriptor. */ }
            }
            AtlasStatus(state, session)
            source?.let { AtlasSaveButton(it, session, state) }
          }
        }
        if (image) {
          Box(Modifier.fillMaxWidth().heightIn(min = 120.dp, max = 460.dp), contentAlignment = Alignment.Center) {
            FileImage(info, 1600, true) { bytes(1600) }
          }
        } else if (info.canPreview() && (draft != null || info.attachmentId != null && online)) {
          DocumentPreview(info) {
            if (draft != null) withContext(Dispatchers.Default) { draft.bytes() }
            else requireNotNull(session).document(requireNotNull(runId), info)
          }
        } else Text(stringResource(R.string.preview_unavailable), color = MaterialTheme.colorScheme.onSurfaceVariant)
      }
    }
  }
}

@Composable
private fun FileImage(info: FileInfo, side: Int, large: Boolean, read: suspend () -> ByteArray) {
  var failed by remember(info) { mutableStateOf(false) }
  val bitmap by produceState<androidx.compose.ui.graphics.ImageBitmap?>(null, info, side) {
    try {
      val data = read()
      value = withContext(Dispatchers.Default) { decodeImage(data, side).asImageBitmap() }
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      failed = true
    }
  }
  val image = bitmap
  when {
    image != null -> Image(image, info.name, if (large) Modifier.fillMaxWidth() else Modifier.fillMaxSize(),
      contentScale = if (large) ContentScale.Fit else ContentScale.Crop)
    failed && large -> Text(stringResource(R.string.preview_unavailable))
    failed -> Glyph(R.drawable.ic_image)
    else -> CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
  }
}
