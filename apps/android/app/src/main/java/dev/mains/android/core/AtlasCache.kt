package dev.mains.android.core

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*

internal const val ATLAS_METADATA_LIMIT = 2 * 1024 * 1024

// A disposable, pairing-scoped index. Never persist file bytes, thumbnails, commands or drafts.
internal class AtlasCache(private val store: SettingsCache) {
  private val lock = Mutex()
  private suspend fun index(account: String): JsonObject {
    val saved = store.readAtlas()
    return if (saved?.string("account") == account) saved else buildJsonObject { put("account", account) }
  }

  private suspend fun put(account: String, key: String, value: JsonObject) {
    try {
      lock.withLock {
        val old = runCatching { index(account) }.getOrNull()
        val entries = linkedMapOf<String, JsonElement>("account" to JsonPrimitive(account))
        var left = ATLAS_METADATA_LIMIT - 4096
        fun add(name: String, row: JsonElement) {
          val size = JsonPrimitive(name).toString().toByteArray().size + row.toString().toByteArray().size + 2
          if (size <= left) { entries[name] = row; left -= size }
        }
        add(key, value)
        old?.forEach { (name, row) ->
          if (name !in entries && !(name.startsWith("part:") && key.startsWith("part:") &&
              row.jsonObject["id"] == value["id"] && row.jsonObject["version"] != value["version"])) add(name, row)
        }
        store.writeAtlas(JsonObject(entries))
      }
    } catch (cancel: CancellationException) {
      throw cancel
    } catch (_: Exception) {
      // Cache failure must never break a live read.
    }
  }

  suspend fun saveList(account: String, scope: String, row: JsonObject, collections: List<Option> = emptyList()) {
    val keys = setOf("key", "kind", "title", "origin", "date", "collectionId", "isFavorite", "savedItemId",
      "savedCollectionId", "pageId", "url", "description", "note", "preview", "fileName", "byteSize")
    val items = row.getValue("items").jsonArray.map { value ->
      val entry = value.jsonObject
      buildJsonObject {
        keys.forEach { key -> entry[key]?.let { put(key, it) } }
        (entry["file"] as? JsonObject)?.let { put("file", AtlasRef.parse(it).wire()) }
        if ("tags" in entry) put("tags", JsonArray(entry.atlasTags("tags", 60).map {
          buildJsonObject { put("id", it.id); put("name", it.name) }
        }))
      }
    }
    put(account, scope, buildJsonObject {
      put("items", JsonArray(items))
      val ids = items.mapNotNull { it.string("collectionId") }.toSet()
      putJsonArray("collections") {
        collections.filter { it.id in ids }.forEach { option ->
          addJsonObject {
            put("id", option.id)
            put("name", option.name.take(256))
            put("icon", option.icon?.take(128))
          }
        }
      }
    })
  }

  suspend fun savePart(account: String, row: JsonObject) {
    val key = "part:" + row.required("id") + ":" + row.atlasNumber("offset")
    put(account, key, JsonObject(row.filterKeys { it in setOf("id", "title", "version", "markdown", "offset", "nextOffset") }))
  }

  suspend fun part(account: String, id: String, offset: Int) =
    requireNotNull(index(account)["part:$id:$offset"] as? JsonObject)

  suspend fun collections(account: String): List<Option> = index(account).entries
    .filter { it.key == "all" || it.key == "favorites" }.flatMap { (_, row) ->
      (row.jsonObject["collections"] as? JsonArray).orEmpty().map {
        Option(it.jsonObject.required("id"), it.jsonObject.required("name"), icon = it.jsonObject.string("icon"))
      }
    }.distinctBy { it.id }

  private suspend fun entries(account: String): List<AtlasEntry> {
    val saved = index(account)
    // The most recent snapshot wins if the two page projections overlap.
    val rows = saved.entries.filter { it.key == "all" || it.key == "favorites" }.flatMap { (_, row) ->
      row.jsonObject.getValue("items").jsonArray.map { AtlasEntry.parse(it.jsonObject) }
    }
    val visited = saved.entries.filter { it.key.startsWith("part:") && it.key.endsWith(":0") }.map { (_, row) ->
      val part = row.jsonObject
      AtlasEntry.parse(buildJsonObject {
        val id = part.required("id")
        put("key", id); put("pageId", id); put("title", part.string("title"))
        put("kind", "page"); put("origin", "saved"); put("isFavorite", false)
      })
    }
    return (rows + visited).distinctBy { it.pageId ?: it.key }
  }

  suspend fun tags(account: String, query: String, page: Int): AtlasList<AtlasTag> {
    val tags = entries(account).flatMap { it.tags }.distinctBy { it.id }
      .filter { it.name.contains(query.trim(), true) }.sortedBy { it.name.lowercase() }
    return AtlasList(tags.drop((page - 1) * 50).take(50), page, tags.size > page * 50)
  }

  suspend fun library(account: String, query: AtlasQuery): AtlasList<AtlasEntry> {
    val items = entries(account).filter(query::matches)
    val page = minOf(query.page, maxOf(1, (items.size + 49) / 50))
    return AtlasList(items.drop((page - 1) * 50).take(50), page, items.size > page * 50)
  }
}
