package dev.mains.android.ui

import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.provider.MediaStore
import androidx.core.content.FileProvider
import dev.mains.android.core.PreviewFile
import java.io.File
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.*

internal fun outputDestination(context: Context, file: PreviewFile): File {
  val root = File(context.cacheDir, "outputs")
  if (!root.isDirectory && !root.mkdirs()) throw IOException()
  val extension = file.name.substringAfterLast('.', "").takeIf { it.matches(Regex("[a-zA-Z0-9]{1,16}")) } ?: "bin"
  return File(root, UUID.randomUUID().toString() + "." + extension)
}

// Publish only complete copies. MediaStore scopes this to the app's own new
// download and handles duplicate names without replacing an existing file.
internal suspend fun saveOutput(context: Context, file: PreviewFile, local: File) = withContext(Dispatchers.IO) {
  val resolver = context.contentResolver
  val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, ContentValues().apply {
    put(MediaStore.MediaColumns.DISPLAY_NAME, file.name)
    put(MediaStore.MediaColumns.MIME_TYPE, file.mime)
    put(MediaStore.MediaColumns.IS_PENDING, 1)
  }) ?: throw IOException()
  try {
    val count = local.inputStream().use { source ->
      resolver.openOutputStream(uri)?.use { sink -> source.copyTo(sink, 65536) } ?: throw IOException()
    }
    ensureActive()
    if (count != file.size || resolver.update(uri, ContentValues().apply {
        put(MediaStore.MediaColumns.IS_PENDING, 0)
      }, null, null) != 1) throw IOException()
  } catch (failure: Throwable) {
    resolver.delete(uri, null, null)
    throw failure
  }
}

internal fun sendOutput(context: Context, file: PreviewFile, local: File, share: Boolean) {
  if (!local.isFile || local.length() != file.size) throw IOException()
  val uri = FileProvider.getUriForFile(context, context.packageName + ".capture", local, file.name)
  val request = if (share) Intent(Intent.ACTION_SEND).apply {
    type = file.mime
    putExtra(Intent.EXTRA_STREAM, uri)
    putExtra(Intent.EXTRA_TITLE, file.name)
  } else Intent(Intent.ACTION_VIEW).setDataAndType(uri, file.mime)
  request.clipData = ClipData.newRawUri(file.name, uri)
  request.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
  context.startActivity(if (share) Intent.createChooser(request, null) else request)
}
