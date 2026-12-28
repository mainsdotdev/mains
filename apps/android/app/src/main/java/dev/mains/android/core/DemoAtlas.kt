package dev.mains.android.core

import dev.mains.android.R
import java.time.Instant
import java.util.Base64
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*

// Deliberately session-local. Samples reuse the app's packaged media and never touch the user's library.
internal class DemoAtlas(
  private val samples: Map<RunOutput, ByteArray>, private val asset: (String) -> ByteArray, text: (Int) -> String,
) {
  private val lock = Mutex()
  private val applied = mutableSetOf<String>()
  private val rows = mutableListOf<JsonObject>()
  private val files = mutableMapOf<String, RunOutput>()
  private val revisions = mutableMapOf<String, Int>()
  private val tags = linkedMapOf("launch" to text(R.string.atlas_launch), "design" to text(R.string.atlas_design),
    "travel" to text(R.string.atlas_travel))
  private val title = text(R.string.atlas_demo_page)
  private val body = text(R.string.atlas_demo_body)
  private val source = AtlasRef.Source("outputs", "a".repeat(64))

  private fun entry(id: String, title: String, kind: String, project: String? = null, favorite: Boolean = false,
                    labels: List<String> = emptyList(), url: String? = null, file: RunOutput? = null,
                    stored: Boolean = true, days: Long = 0) = buildJsonObject {
    put("key", id)
    put("title", title)
    put("kind", kind)
    put("origin", if (stored) "saved" else "generated")
    put("date", Instant.now().minusSeconds(days * 86400).toString())
    put("isFavorite", favorite)
    put("collectionId", project)
    if (stored) put("savedItemId", id)
    put("savedCollectionId", project)
    put("tags", tagList(labels))
    if (kind == "page") {
      put("pageId", id)
      put("preview", body.substringBefore("\n"))
    }
    url?.let { put("url", it) }
    if (file != null) {
      files[id] = file
      put("file", if (stored) AtlasRef.Stored(id).wire() else source.wire())
      put("fileName", file.name)
      put("byteSize", file.size)
    }
  }

  init {
    val pdf = samples.keys.first { it.artifact == 1L }
    val photo = samples.keys.first { it.artifact == 2L }
    val notes = samples.keys.first { it.artifact == 3L }
    rows += entry("page", title, "page", "istanbul", true, listOf("travel"))
    rows += entry("clouds", text(R.string.atlas_clouds), "image", "studio", false, listOf("design"), file = photo)
    rows += entry("brief", pdf.name, "file", "studio", true, listOf("launch", "design"), file = pdf)
    rows += entry("link", "Material Design", "bookmark", "ideas", labels = listOf("design"), url = "https://m3.material.io/", days = 1)
    rows += entry("draft", notes.name, "file", file = notes, stored = false, days = 1)
  }

  private fun tagList(ids: List<String>) = buildJsonArray {
    ids.forEach { id -> addJsonObject { put("id", id); put("name", tags.getValue(id)) } }
  }

  private fun revision(id: String) = (revisions[id] ?: 0).toString().padStart(64, '0')
  private fun row(id: String) = rows.firstOrNull { it.string("savedItemId") == id } ?: throw Refused()
  private fun file(ref: JsonObject) = files[if (ref == source.wire()) "draft" else ref.required("itemId")] ?: throw Refused()
  private fun saved(input: JsonObject) = files.entries.any { (id, file) ->
    file.version == input.string("version") && rows.any { it.string("savedItemId") == id }
  }

  suspend fun read(action: AtlasRead, input: JsonObject) = lock.withLock {
    require(input.string("accountId") == "demo")
    buildJsonObject {
      when (action) {
        AtlasRead.LIBRARY -> {
          val filter = AtlasQuery(input.string("query").orEmpty(), input.required("type"), input.required("scope"),
            input.string("collectionId"), input.string("tagId")?.let { AtlasTag(it, "") })
          put("items", JsonArray(rows.filter { filter.matches(AtlasEntry.parse(it)) }))
          put("page", 1)
          put("hasNext", false)
        }
        AtlasRead.ITEM_TAGS -> {
          val id = input.required("id")
          put("id", id)
          put("requestedId", id)
          put("tags", row(id).getValue("tags"))
          put("revision", revision(id))
        }
        AtlasRead.TAGS -> {
          put("items", tagList(tags.filterValues { it.contains(input.string("query").orEmpty(), true) }.keys.toList()))
          put("page", 1)
          put("hasNext", false)
        }
        AtlasRead.PAGE -> {
          require(input.required("id") == "page")
          put("id", "page")
          put("version", 1)
          put("title", title)
          put("coverFileId", "clouds")
          put("markdown", body)
          put("offset", 0)
        }
        AtlasRead.SAVED -> put("saved", saved(input))
        AtlasRead.THUMB, AtlasRead.COVER, AtlasRead.IMAGE -> {
          val thumb = action == AtlasRead.THUMB
          if (thumb) put("reference", input.getValue("reference")) else {
            put("pageId", "page")
            put(if (action == AtlasRead.COVER) "coverFileId" else "fileId", "clouds")
            put("pageVersion", 1)
          }
          put("version", "demo-2")
          put("width", if (thumb) 128 else 768)
          put("height", if (thumb) 86 else 512)
          put("mime", "image/jpeg")
          val bytes = asset(if (thumb) "atlas-clouds-thumbnail.jpg" else "atlas-clouds-cover.jpg")
          put("base64", Base64.getEncoder().encodeToString(bytes))
        }
        AtlasRead.DESCRIBE, AtlasRead.CHUNK -> {
          val ref = input.getValue("reference").jsonObject
          val file = file(ref)
          put("version", file.version)
          put("byteSize", file.size)
          if (action == AtlasRead.DESCRIBE) {
            put("reference", ref)
            put("name", file.name)
            put("mimeType", file.mime)
            put("previewType", file.preview)
          } else {
            val bytes = samples.getValue(file)
            val start = input.atlasNumber("offset").toInt()
            val end = minOf(start + OUTPUT_CHUNK, bytes.size)
            put("offset", start)
            if (end < bytes.size) put("nextOffset", end)
            put("base64", Base64.getEncoder().encodeToString(bytes.copyOfRange(start, end)))
          }
        }
      }
    }
  }

  suspend fun write(change: AtlasChange) = lock.withLock {
    if (change.id in applied) return@withLock
    val input = change.data
    when (change.channel) {
      "atlas:saveMobileBookmark" -> {
        val url = input.required("url")
        if (rows.none { it.string("url") == url }) rows.add(0, entry(change.id, java.net.URI(url).host,
          "bookmark", input.string("collectionId"), url = url))
      }
      "atlas:saveMobileFile" -> if (!saved(input)) {
        val file = files.getValue("draft")
        if (input.string("version") != file.version) throw Refused()
        rows.removeAll { it.string("key") == "draft" }
        rows.add(0, entry("draft", file.name, "file", file = file))
      }
      else -> {
        val id = input.required("id")
        val old = row(id)
        val patch = buildJsonObject {
          input["isFavorite"]?.let { put("isFavorite", it) }
          input["collectionId"]?.let { put("collectionId", it); put("savedCollectionId", it) }
          input["tags"]?.let { selected ->
            if (input.string("expectedRevision") != revision(id)) throw Refused()
            put("tags", tagList(selected.jsonArray.map {
              val key = it.jsonPrimitive.content
              tags.keys.find { it == key || tags[it].equals(key, true) } ?: key.also { tags[key] = key }
            }))
            revisions[id] = 1 + (revisions[id] ?: 0)
          }
        }
        rows[rows.indexOf(old)] = JsonObject(old + patch)
      }
    }
    applied.add(change.id)
    Unit
  }
}
