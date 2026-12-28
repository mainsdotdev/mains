package dev.mains.android.core

import java.io.File
import kotlin.io.path.createTempDirectory
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class AtlasTest {
  private fun row(key: String = "a", saved: Boolean = true) = buildJsonObject {
    put("key", key)
    put("kind", "file")
    put("title", "Brief")
    put("collectionId", "source")
    put("isFavorite", false)
    put("origin", "generated")
    if (saved) {
      put("savedItemId", "stored")
      put("savedCollectionId", "project")
    }
    put("file", AtlasRef.Source("run", "a".repeat(64)).wire())
    put("tags", buildJsonArray { addJsonObject { put("id", "tag"); put("name", "review") } })
  }
  private fun page(vararg rows: JsonObject) = buildJsonObject {
    put("items", JsonArray(rows.toList()))
    put("page", 1)
    put("hasNext", false)
  }
  private val entry = AtlasEntry.parse(row())
  private fun JsonObject.patch(vararg pairs: Pair<String, JsonElement>) = JsonObject(this + pairs)
  private val account = "acct"

  @Test fun filtersSendOneBoundedAccountQuery() {
    val query = AtlasQuery("search", "image", "uploads", "folder", AtlasTag("tag", "work"), 2)
    assertEquals("""{"query":"search","type":"image","scope":"uploads","page":2,"collectionId":"folder","tagId":"tag"}""",
      query.wire().toString())
    assertThrows(IllegalArgumentException::class.java) { query.copy(page = 0).wire() }
    assertThrows(IllegalArgumentException::class.java) { query.copy(text = "😀".repeat(513)).wire() }
    assertThrows(IllegalArgumentException::class.java) { query.copy(kind = "other").wire() }
  }

  @Test fun libraryRejectsDuplicateRowsExcessivePagesAndUnboundedPreviews() {
    assertThrows(IllegalArgumentException::class.java) { AtlasList.parse(page(row(), row())) }
    assertThrows(IllegalArgumentException::class.java) { AtlasList.parse(page(*Array(51) { row(it.toString()) })) }
    assertThrows(IllegalArgumentException::class.java) { AtlasEntry.parse(row().patch("preview" to JsonPrimitive("😀".repeat(241)))) }
    assertThrows(Refused::class.java) { AtlasEntry.parse(row().patch("byteSize" to JsonPrimitive(-1))) }
    assertEquals(240, AtlasEntry.parse(row().patch("preview" to JsonPrimitive("😀".repeat(240)))).preview!!.scalarCount())
  }

  @Test fun organizationUsesSavedIdentityAndRejectsImplicitSaves() {
    assertEquals("project", entry.savedCollection)
    val favorite = AtlasChange.favorite(account, entry)
    assertEquals("""{"accountId":"acct","id":"stored","isFavorite":true}""", favorite.data.toString())
    assertThrows(IllegalArgumentException::class.java) { AtlasChange.favorite(account, AtlasEntry.parse(row(saved = false))) }
    val remove = AtlasChange.move(account, entry, null)
    assertEquals("""{"accountId":"acct","id":"stored","collectionId":null}""", remove.data.toString())
    val receipt = buildJsonObject {
      put("id", "stored"); put("requestedId", "stored"); put("title", "Brief"); put("kind", "file")
      put("isFavorite", true)
    }
    favorite.verify(receipt)
    assertThrows(UnknownDelivery::class.java) { favorite.verify(receipt.patch("requestedId" to JsonPrimitive("other"))) }
    assertThrows(UnknownDelivery::class.java) { favorite.verify(receipt.patch("isFavorite" to JsonPrimitive(false))) }
    assertThrows(UnknownDelivery::class.java) { remove.verify(receipt) }
    remove.verify(receipt.patch("collectionId" to JsonNull))
  }

  @Test fun storedFilesOnlySendOneIdentityAndNeverLocalPathsOrBytes() {
    val file = AtlasFile(entry.file!!, "draft.md", "text/markdown", 5, "markdown", "v", false)
    val save = AtlasChange.file(account, file)
    assertEquals(setOf("accountId", "runId", "sourceKey", "version"), save.data.keys)
    assertThrows(IllegalArgumentException::class.java) { AtlasRef.parse(entry.file.wire().patch("itemId" to JsonPrimitive("stored"))) }
    val attachment = SentAttachment("run", "f".repeat(64), "v", 23)
    assertEquals(setOf("accountId", "version", "runId", "attachmentId"), AtlasChange.file(account, attachment).data.keys)
    val stored = file.copy(ref = AtlasRef.Stored("asset"))
    assertThrows(IllegalArgumentException::class.java) { AtlasChange.file(account, stored) }
    assertEquals(setOf("accountId", "version", "itemId"), AtlasChange.file(account, stored.copy(canSave = true)).data.keys)
    assertThrows(IllegalArgumentException::class.java) { AtlasChange.bookmark(account, "file:///private", null) }
    assertThrows(IllegalArgumentException::class.java) { AtlasChange.bookmark(account, "https://user:pass@example.org", null) }
  }

  @Test fun tagNamesNormalizeAndDeduplicateCompatibilityFormsBeforeSending() {
    assertEquals("Design crew", normalizeTag("  Ｄesign　 crew "))
    assertNull(normalizeTag("a\nb"))
    assertNull(normalizeTag("😀".repeat(33)))
    val existing = AtlasTag("id", "Design")
    val original = AtlasTagSelection("x", "a".repeat(64), listOf(existing))
    assertThrows(IllegalArgumentException::class.java) {
      AtlasChange.tags(account, original, listOf(existing, AtlasTag("design", "ｄesign")))
    }
    assertThrows(IllegalArgumentException::class.java) {
      AtlasChange.tags(account, original, List(31) { AtlasTag("$it", "$it") })
    }
    val change = AtlasChange.tags(account, original, listOf(existing, AtlasTag("New", "New")))
    assertEquals("""["id","New"]""", change.data["tags"].toString())
    assertEquals(original.revision, change.data.string("expectedRevision"))
    assertEquals(setOf("id", "accountId", "tags", "expectedRevision"), change.data.keys)
  }

  @Test fun tagSelectionValidatesRevisionAndRequestedIdentity() {
    val data = row().patch("requestedId" to JsonPrimitive("id"), "id" to JsonPrimitive("id"), "revision" to JsonPrimitive("f".repeat(64)))
    assertEquals("tag", AtlasTagSelection.parse(data, "id").tags.single().id)
    assertThrows(IllegalArgumentException::class.java) { AtlasTagSelection.parse(data, "other") }
    assertThrows(java.io.IOException::class.java) { AtlasTagSelection.parse(data.patch("revision" to JsonPrimitive("")), "id") }
    val repeated = JsonArray(List(2) { data.getValue("tags").jsonArray.first() })
    assertThrows(IllegalArgumentException::class.java) { AtlasTagSelection.parse(data.patch("tags" to repeated), "id") }
  }

  private fun part(version: Long, offset: Int = 0) = buildJsonObject {
    put("id", "notes"); put("title", "Notes"); put("version", version); put("offset", offset)
    put("markdown", "a😀"); put("nextOffset", offset + 2)
  }

  @Test fun pageChecksScalarOffsetsAndPinsVersions() {
    assertEquals(2, AtlasPage.parse(part(2), "notes", 0, null).next)
    assertThrows(IllegalArgumentException::class.java) { AtlasPage.parse(part(2), "other", 0, null) }
    assertThrows(IllegalArgumentException::class.java) { AtlasPage.parse(part(2), "notes", 0, 1) }
    assertThrows(IllegalArgumentException::class.java) {
      AtlasPage.parse(part(2).patch("nextOffset" to JsonPrimitive(3)), "notes", 0, null)
    }
  }

  @Test fun pageBlocksNeverFetchLiteralExamplesRemoteImagesOrPaths() {
    val image = "![cloud](atlas-file://image-1)"
    val notes = "~~~\n$image\n~~~\n    $image\n$$\n$image\n$$\n![example](https://example.org/pic.jpg)\n"
    val blocks = atlasBlocks(notes + image + "\n\n## Next")
    assertEquals(notes, (blocks.first() as AtlasBlock.Text).value)
    assertEquals(AtlasRef.Stored("image-1"), blocks.filterIsInstance<AtlasBlock.Image>().single().ref)
    assertNull(atlasFileLink("atlas-file://../../tmp"))
    assertNull(atlasFileLink("file:///secret"))
    assertEquals(20, atlasBlocks((image + "\n").repeat(30)).filterIsInstance<AtlasBlock.Image>().size)
  }

  private class Store : SettingsCache {
    var value: JsonObject? = null
    override suspend fun readAtlas() = value
    override suspend fun writeAtlas(value: JsonObject) { this.value = value }
    override suspend fun readSettings(account: String) = emptyMap<Pair<String, String>, ComposerSettings>()
    override suspend fun writeSettings(account: String, values: Map<Pair<String, String>, ComposerSettings>) = Unit
  }

  @Test fun offlineLibraryIsAccountScopedAndExcludesLiveData() = runBlocking {
    val store = Store()
    val cache = AtlasCache(store)
    cache.saveList(account, "all", page(row().patch("base64" to JsonPrimitive("private"), "path" to JsonPrimitive("private"))))
    cache.saveList(account, "favorites", page(row("b").patch("isFavorite" to JsonPrimitive(true))),
      listOf(Option("source", "Reports"), Option("unrelated", "Hidden")))
    assertEquals(listOf("Reports"), cache.collections(account).map { it.name })
    assertEquals("tag", cache.tags(account, "rev", 1).items.single().id)
    assertEquals(2, cache.library(account, AtlasQuery(text = "rev")).items.size)
    assertFalse(store.value.toString().contains("private"))
    assertEquals("b", cache.library(account, AtlasQuery(scope = "favorites")).items.single().key)
    assertTrue(cache.library("other", AtlasQuery()).items.isEmpty())
    cache.savePart(account, part(1, 2))
    assertEquals(1L, cache.part(account, "notes", 2).atlasNumber("version"))
    cache.savePart(account, part(2))
    assertEquals("notes", cache.library(account, AtlasQuery(kind = "page")).items.single().pageId)
    assertTrue(runCatching { cache.part(account, "notes", 2) }.isFailure)
    assertTrue(runCatching { cache.part("other", "notes", 0) }.isFailure)
  }

  @Test fun cacheEvictsOldMarkdownBeforeCrossingTwoMiB() = runBlocking {
    val store = Store()
    val cache = AtlasCache(store)
    repeat(34) { cache.savePart(account, part(1, it * 16384).patch("markdown" to JsonPrimitive("😀".repeat(16384)))) }
    assertTrue(store.value.toString().toByteArray().size < ATLAS_METADATA_LIMIT)
    assertTrue(runCatching { cache.part(account, "notes", 0) }.isFailure)
    assertEquals("notes", cache.part(account, "notes", 33 * 16384).string("id"))
  }

  @Test fun changedConnectionAndInvalidatedLibraryCannotPublishOldReads() = runBlocking {
    var owner = true
    val server = object : Backend by DemoBackend(this, text = { it.toString() }) {
      override suspend fun atlasRead(action: AtlasRead, input: JsonObject): JsonObject {
        owner = false
        return page(row())
      }
    }
    val reader = AtlasReader(account, server, null, { true }, { owner })
    assertTrue(runCatching { reader.library(AtlasQuery()) }.exceptionOrNull() is Disconnected)
    val stale = AtlasReader(account, server, null, { false }, { true })
    assertTrue(runCatching { stale.library(AtlasQuery()) }.exceptionOrNull() is Disconnected)
  }

  @Test fun interruptionRetiresPartialFileAndRefusesOversizedThumbnails() = runBlocking {
    var owner = true
    val file = AtlasFile(entry.file!!, "draft.md", "text/markdown", 6, "markdown", "v", false)
    val server = object : Backend by DemoBackend(this, text = { it.toString() }) {
      override suspend fun atlasRead(action: AtlasRead, input: JsonObject) = buildJsonObject {
        if (action == AtlasRead.THUMB) {
          put("version", "v"); put("reference", file.ref.wire()); put("width", 129); put("height", 32)
          put("mime", "image/png"); put("base64", "YQ==")
        } else {
          if (input.atlasNumber("offset") > 0) owner = false
          put("version", "v"); put("byteSize", 6); put("offset", 0); put("nextOffset", 1); put("base64", "YQ==")
        }
      }
    }
    val reader = AtlasReader(account, server, null, { true }, { owner })
    assertTrue(runCatching { reader.image(file.ref) }.isFailure)
    val dir = createTempDirectory().toFile()
    try {
      val target = File(dir, "test")
      assertTrue(runCatching { reader.download(file, target) }.exceptionOrNull() is Disconnected)
      assertFalse(target.exists())
    } finally { dir.deleteRecursively() }
  }
}
