package dev.mains.android.core

import java.io.File
import java.util.Base64
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

internal data class AtlasFile(
  val ref: AtlasRef, override val name: String, override val mime: String,
  override val size: Long, override val preview: String, override val version: String,
  val canSave: Boolean,
) : RemoteFile

internal data class AtlasPage(
  val id: String, val title: String, val version: Long, val markdown: String, val offset: Int, val next: Int?,
  val cover: String?,
) {
  companion object {
    fun parse(row: JsonObject, id: String, offset: Int, version: Long?): AtlasPage {
      val actual = row.atlasNumber("version")
      require(row.required("id") == id && row.atlasNumber("offset") == offset.toLong() && actual > 0 &&
        (version == null || actual == version))
      val body = requireNotNull(row.string("markdown"))
      val count = body.scalarCount()
      require(count <= 16384)
      val next = row["nextOffset"]?.takeUnless { it == JsonNull }?.let {
        require(count > 0 && row.atlasNumber("nextOffset") == (offset + count).toLong())
        offset + count
      }
      return AtlasPage(id, row.string("title").orEmpty(), actual, body, offset, next, row.string("coverFileId"))
    }
  }
}

internal data class AtlasImage(val bytes: ByteArray, val width: Int, val height: Int)

internal class AtlasReader(
  private val account: String, private val backend: Backend?, private val cache: AtlasCache?,
  private val currentRevision: () -> Boolean, private val current: () -> Boolean,
) {
  private suspend fun check() {
    currentCoroutineContext().ensureActive()
    if (!current()) throw Disconnected()
  }

  private suspend fun read(action: AtlasRead, fields: JsonObject): JsonObject {
    check()
    val payload = buildJsonObject {
      fields.forEach { (key, value) -> put(key, value) }
      put("accountId", account.atlasId())
    }
    val result = backend?.atlasRead(action, payload) ?: throw Disconnected()
    check()
    return result
  }

  suspend fun library(query: AtlasQuery, collections: List<Option> = emptyList()): AtlasList<AtlasEntry> = withContext(Dispatchers.Default) {
    check()
    val result = if (backend == null) {
      requireNotNull(cache).library(account, query)
    } else {
      val row = read(AtlasRead.LIBRARY, query.wire())
      val page = AtlasList.parse(row)
      if (currentRevision() && query.scope in setOf("all", "favorites") && query == AtlasQuery(scope = query.scope))
        cache?.saveList(account, query.scope, row, collections)
      page
    }
    check()
    if (!currentRevision()) throw Disconnected()
    result
  }

  suspend fun tags(query: String, page: Int): AtlasList<AtlasTag> {
    require(query.length <= 64 && page in 1..100_000)
    check()
    if (backend == null) return withContext(Dispatchers.Default) {
      val result = requireNotNull(cache).tags(account, query, page)
      check()
      result
    }
    val result = read(AtlasRead.TAGS, buildJsonObject { put("query", query); put("page", page) })
    require(result.atlasNumber("page") == page.toLong())
    return AtlasList(result.atlasTags("items", 50), page, result.atlasBoolean("hasNext"))
  }

  suspend fun itemTags(id: String) = AtlasTagSelection.parse(
    read(AtlasRead.ITEM_TAGS, buildJsonObject { put("id", id.atlasId()) }), id)

  suspend fun page(id: String, offset: Int = 0, version: Long? = null) = withContext(Dispatchers.Default) {
    require(offset in 0..2097152 && (offset == 0 || version != null))
    check()
    val row = if (backend == null) requireNotNull(cache).part(account, id, offset) else
      read(AtlasRead.PAGE, buildJsonObject {
        put("id", id.atlasId())
        put("offset", offset)
        version?.let { put("version", it) }
      })
    val result = AtlasPage.parse(row, id, offset, version)
    if (backend != null) cache?.savePart(account, row)
    check()
    result
  }

  suspend fun describe(ref: AtlasRef): AtlasFile {
    val row = read(AtlasRead.DESCRIBE, buildJsonObject { put("reference", ref.wire()) })
    require(row["reference"] == ref.wire())
    val type = row.required("mimeType").lowercase().takeIf { it.length <= 128 && it.matches(mime) }
      ?: "application/octet-stream"
    return AtlasFile(ref, safeName(row.required("name")), type, row.atlasNumber("byteSize"),
      row.required("previewType"), row.required("version").also { require(it.length <= 512) },
      row["canSaveToLibrary"] == JsonPrimitive(true))
  }

  suspend fun saved(file: AtlasSource): Boolean =
    read(AtlasRead.SAVED, AtlasChange.file(account, file).data).atlasBoolean("saved")

  suspend fun download(file: AtlasFile, target: File, progress: (Float) -> Unit = {}) =
    downloadPreview(file, target, progress, ::check) { offset ->
      read(AtlasRead.CHUNK, buildJsonObject {
        put("reference", file.ref.wire())
        put("offset", offset)
        put("version", file.version)
      })
    }

  suspend fun image(ref: AtlasRef, page: AtlasPage? = null, cover: Boolean = false): AtlasImage = withContext(Dispatchers.Default) {
    val row = if (page == null) {
      read(AtlasRead.THUMB, buildJsonObject { put("reference", ref.wire()) }).also { require(it["reference"] == ref.wire()) }
    } else {
      require(ref is AtlasRef.Stored)
      val key = if (cover) "coverFileId" else "fileId"
      read(if (cover) AtlasRead.COVER else AtlasRead.IMAGE, buildJsonObject {
        put("id", page.id)
        put(key, ref.id)
        if (!cover) put("version", page.version)
      }).also {
        require(it.string("pageId") == page.id && it.string(key) == ref.id &&
          (if (cover) ref.id == page.cover else it.atlasNumber("pageVersion") == page.version))
      }
    }
    val side = if (page == null) 128L else 768L
    val limit = if (page == null) 128 * 1024 else 512 * 1024
    val width = row.atlasNumber("width")
    val height = row.atlasNumber("height")
    val encoded = row.required("base64")
    require(width in 1..side && height in 1..side && row.string("mime") in setOf("image/png", "image/jpeg") &&
      encoded.length <= (limit + 2) / 3 * 4 && row.required("version").length <= 512)
    val bytes = Base64.getDecoder().decode(encoded)
    require(bytes.size in 1..limit)
    check()
    AtlasImage(bytes, width.toInt(), height.toInt())
  }
}
