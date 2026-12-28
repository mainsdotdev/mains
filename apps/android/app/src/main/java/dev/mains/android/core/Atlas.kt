package dev.mains.android.core

import java.text.Normalizer
import java.util.UUID
import kotlinx.serialization.json.*

internal enum class AtlasRead(val channel: String) {
  LIBRARY("atlas:mobileLibrary"), TAGS("atlas:mobileTags"), ITEM_TAGS("atlas:readMobileTags"),
  PAGE("atlas:readMobilePage"), DESCRIBE("atlas:describeMobileFile"), CHUNK("atlas:readMobileFile"),
  THUMB("atlas:readMobileImage"), COVER("atlas:readMobilePageCover"), IMAGE("atlas:readMobilePageImage"),
  SAVED("atlas:readMobileSaveStatus")
}

internal class AtlasUnsupported : Refused()
internal val atlasKinds = setOf("all", "page", "file", "image", "bookmark")
internal val atlasScopes = setOf("all", "favorites", "saved", "generated", "uploads")
internal val atlasRevisionPattern = Regex("[a-f0-9]{64}")
internal fun String.scalarCount() = codePointCount(0, length)
internal fun String.atlasId() = apply { require(isNotBlank() && toByteArray().size <= 256 && none { it.isISOControl() }) }
internal fun JsonObject.atlasNumber(key: String): Long =
  (get(key) as? JsonPrimitive)?.takeUnless { it.isString }?.longOrNull?.takeIf { it >= 0 } ?: throw Refused()
internal fun JsonObject.atlasBoolean(key: String) = when (get(key)) {
  JsonPrimitive(true) -> true
  JsonPrimitive(false) -> false
  else -> throw Refused()
}

internal data class AtlasQuery(
  val text: String = "", val kind: String = "all", val scope: String = "all", val collection: String? = null,
  val tag: AtlasTag? = null, val page: Int = 1,
) {
  fun wire() = buildJsonObject {
    require(kind in atlasKinds && scope in atlasScopes && page in 1..100_000 && text.scalarCount() <= 512)
    put("query", text)
    put("type", kind)
    put("scope", scope)
    put("page", page)
    collection?.let { put("collectionId", it.atlasId()) }
    tag?.let { put("tagId", it.id.atlasId()) }
  }

  fun matches(row: AtlasEntry) = (kind == "all" || kind == row.kind) &&
    (collection == null || collection == row.collection) && (tag == null || row.tags.any { it.id == tag.id }) &&
    (when (scope) {
      "favorites" -> row.favorite
      "saved" -> row.savedId != null
      "uploads" -> row.origin == "attachment"
      "generated" -> row.origin == "generated"
      else -> true
    }) && (text.isBlank() || listOfNotNull(row.title, row.preview, row.url, row.description, row.note, row.fileName)
      .plus(row.tags.map { it.name }).any { it.contains(text.trim(), true) })
}

internal sealed interface AtlasRef {
  data class Stored(val id: String) : AtlasRef
  data class Source(val run: String, val key: String) : AtlasRef

  fun wire() = buildJsonObject {
    when (val ref = this@AtlasRef) {
      is Stored -> put("itemId", ref.id.atlasId())
      is Source -> {
        require(ref.key.matches(atlasRevisionPattern))
        put("runId", ref.run.atlasId())
        put("sourceKey", ref.key)
      }
    }
  }

  companion object {
    fun parse(data: JsonObject): AtlasRef {
      val ref = data.string("itemId")?.let(::Stored) ?: Source(data.required("runId"), data.required("sourceKey"))
      require(data == ref.wire())
      return ref
    }
  }
}

internal data class AtlasTag(val id: String, val name: String) {
  val canonical get() = normalizeTag(name)?.lowercase() ?: name.lowercase()
}

internal fun normalizeTag(text: String): String? {
  if (text.length > 64 || text.any { it.isISOControl() }) return null
  return Normalizer.normalize(text, Normalizer.Form.NFKC).trim().replace(Regex("[\\s\\p{Z}]+"), " ")
    .takeIf { it.length in 1..64 }
}

internal fun JsonObject.atlasTags(key: String, limit: Int): List<AtlasTag> {
  val rows = this[key] as? JsonArray ?: throw Refused()
  require(rows.size <= limit)
  val ids = mutableSetOf<String>()
  return rows.map {
    val id = it.jsonObject.required("id").atlasId()
    val name = it.jsonObject.required("name")
    require(ids.add(id) && name.length <= 256)
    AtlasTag(id, name)
  }
}

internal data class AtlasTagSelection(val id: String, val revision: String, val tags: List<AtlasTag>) {
  companion object {
    fun parse(data: JsonObject, id: String): AtlasTagSelection {
      require(data.required("id") == id && data.required("requestedId") == id)
      val revision = data.required("revision")
      require(revision.matches(atlasRevisionPattern))
      return AtlasTagSelection(id, revision, data.atlasTags("tags", 60))
    }
  }
}

internal data class AtlasEntry(
  val key: String, val title: String, val kind: String, val origin: String, val date: String,
  val favorite: Boolean, val collection: String?, val savedId: String?, val savedCollection: String?,
  val tags: List<AtlasTag>, val file: AtlasRef?, val pageId: String?, val url: String?,
  val description: String?, val note: String?, val preview: String?, val fileName: String?, val size: Long?,
  val thumbnail: AtlasRef?,
) {
  companion object {
    fun parse(row: JsonObject): AtlasEntry {
      val key = row.required("key")
      val kind = row.required("kind")
      val origin = row.required("origin")
      require(kind in atlasKinds && kind != "all" && origin in setOf("saved", "generated", "attachment"))
      val page = row.string("pageId")?.atlasId()
      val file = row["file"]?.takeUnless { it == JsonNull }?.let { AtlasRef.parse(it.jsonObject) }
      val collection = row.string("collectionId")
      val explicit = row.string("savedItemId")
      val saved = explicit ?: page ?: (file as? AtlasRef.Stored)?.id ?: key.takeIf { kind == "bookmark" && origin == "saved" }
      val thumb = when {
        kind == "image" -> file
        kind == "bookmark" && saved != null && row["hasImage"] == JsonPrimitive(true) -> AtlasRef.Stored(saved)
        else -> null
      }
      val preview = row.string("preview")
      val name = row.string("fileName")
      require((preview?.scalarCount() ?: 0) <= 240 && (name?.length ?: 0) <= 240 && key.length <= 1024)
      return AtlasEntry(key, row.string("title").orEmpty().take(4096), kind, origin, row.string("date").orEmpty(),
        row.atlasBoolean("isFavorite"), collection, saved?.atlasId(), if (explicit == null) collection else row.string("savedCollectionId"),
        if ("tags" in row) row.atlasTags("tags", 60) else emptyList(), file, page, row.string("url")?.let(Markdown::webLink),
        row.string("description"), row.string("note"), preview, name,
        row["byteSize"]?.takeUnless { it == JsonNull }?.let { row.atlasNumber("byteSize") }, thumb)
    }
  }
}

internal data class AtlasList<T>(val items: List<T>, val page: Int = 1, val next: Boolean = false) {
  companion object {
    fun parse(row: JsonObject): AtlasList<AtlasEntry> {
      val page = row.atlasNumber("page")
      val items = row.getValue("items").jsonArray
      require(items.size <= 50 && page in 1..100_000)
      val entries = items.map { AtlasEntry.parse(it.jsonObject) }
      require(entries.distinctBy { it.key }.size == entries.size)
      return AtlasList(entries, page.toInt(), row.atlasBoolean("hasNext"))
    }
  }
}

internal sealed interface AtlasSource { val version: String }
internal data class SentAttachment(val run: String, val id: String, override val version: String, val size: Long) : AtlasSource

internal data class AtlasDelivery(val id: String, val uncertain: Boolean)
internal enum class AtlasNotice { REFUSED, UPDATED, SAVED, UNSUPPORTED }

// Only permanent identities can be organized. Never send a generated row key as an item ID.
internal class AtlasChange private constructor(val channel: String, val data: JsonObject) {
  val id = UUID.randomUUID().toString()
  val account = data.required("accountId")
  val save get() = channel.startsWith("atlas:save")
  val args = JsonArray(listOf(data))

  fun verify(result: JsonElement) {
    val row = result as? JsonObject ?: throw UnknownDelivery()
    val kind = row.string("kind")
    if (row.string("id").isNullOrBlank() || row.string("title") == null ||
      kind !in atlasKinds || kind == "all") throw UnknownDelivery()
    if (save) {
      if (if (channel == "atlas:saveMobileBookmark") kind != "bookmark" else kind !in setOf("file", "image"))
        throw UnknownDelivery()
    } else {
      if (row["requestedId"] != data["id"] || listOf("collectionId", "isFavorite").any { it in data && row[it] != data[it] } ||
        "tags" in data && row.string("revision")?.matches(atlasRevisionPattern) != true) throw UnknownDelivery()
    }
  }

  companion object {
    private fun patch(account: String, entry: AtlasEntry, fields: JsonObjectBuilder.() -> Unit) =
      AtlasChange("atlas:updateMobileItem", buildJsonObject {
        put("accountId", account.atlasId())
        put("id", requireNotNull(entry.savedId).atlasId())
        fields()
      })
    fun favorite(account: String, entry: AtlasEntry) = patch(account, entry) { put("isFavorite", !entry.favorite) }
    fun move(account: String, entry: AtlasEntry, collection: String?) = patch(account, entry) {
      put("collectionId", collection?.let { JsonPrimitive(it.atlasId()) } ?: JsonNull)
    }
    fun tags(account: String, original: AtlasTagSelection, tags: List<AtlasTag>) =
      AtlasChange("atlas:setMobileTags", buildJsonObject {
        require(tags.size <= 30 && tags.distinctBy { it.canonical }.size == tags.size &&
          tags.distinctBy { it.id }.size == tags.size && tags.all { it.id.length in 1..64 })
        put("accountId", account.atlasId())
        put("id", original.id.atlasId())
        require(original.revision.matches(atlasRevisionPattern))
        put("expectedRevision", original.revision)
        put("tags", JsonArray(tags.map { JsonPrimitive(it.id) }))
      })

    fun bookmark(account: String, url: String, collection: String?) = AtlasChange("atlas:saveMobileBookmark", buildJsonObject {
      put("accountId", account.atlasId())
      put("url", requireNotNull(Markdown.webLink(url.trim())))
      collection?.let { put("collectionId", it.atlasId()) }
    })
    fun file(account: String, file: AtlasSource) = AtlasChange("atlas:saveMobileFile", buildJsonObject {
      put("accountId", account.atlasId())
      put("version", file.version)
      when (file) {
        is RunOutput -> { put("runId", file.run); put("artifactId", file.artifact) }
        is SentAttachment -> {
          require(file.id.matches(atlasRevisionPattern))
          put("runId", file.run.atlasId())
          put("attachmentId", file.id)
        }
        is AtlasFile -> {
          require(file.ref is AtlasRef.Source || file.canSave)
          file.ref.wire().forEach { (key, value) -> put(key, value) }
        }
      }
    })
  }
}
