package dev.mains.android.core

import java.io.File
import kotlin.io.path.createTempDirectory
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class AtlasFixtureTest {
  private fun fixture(android: Boolean = false, test: suspend ChatSession.(String) -> Unit) {
    assumeTrue(System.getenv(if (android) "MAINS_ANDROID_FIXTURE" else "MAINS_IOS_ATLAS_FIXTURE") == "1")
    runBlocking {
      withTimeout(20000) {
        val client = MainsClient()
        val computer = if (android) client.pair("http://127.0.0.1:18789".toHttpUrl(), "android-test", "Test", "0.1")
        else {
          val origin = "http://127.0.0.1:18799"
          val payload = """{"platform":"ios","deviceName":"Test","code":"ios-test"}"""
          OkHttpClient().newCall(Request.Builder().url("$origin/pair").post(payload.toRequestBody()).build())
            .execute().use { assertTrue(it.isSuccessful) }
          Computer(origin.toHttpUrl(), "ios-fixture", "Test Mac", "fixture-device-token")
        }
        val session = ChatSession(this, "Test") { client.connect(computer) }
        try {
          session.start()
          val home = session.state.first { it.online }
          session.test(home.directory.account)
        } finally { session.dispose() }
      }
    }
  }

  private fun ChatSession.reader() = atlasReader(state.value)
  private suspend fun ChatSession.commit(request: AtlasChange) {
    assertTrue(changeAtlas(request))
    val done = state.first { it.atlasChange == null || it.atlasChange?.uncertain == true }
    assertEquals(request.id, done.atlasConfirmed)
  }

  @Test fun libraryIsAccountWideAndChangesDoNotMoveTheSourceOrAlterDrafts() = fixture { account ->
    select(state.value.directory.chats.first { it.id == "fixture-run" })
    edit("unsent")
    val before = state.value
    val rows = reader().library(AtlasQuery())
    assertEquals(50, rows.items.size)
    assertTrue(rows.next)
    assertEquals(5, reader().library(AtlasQuery(page = 2)).items.size)
    val item = reader().library(AtlasQuery(kind = "image", text = "Sample")).items.single()
    assertEquals(2, reader().library(AtlasQuery(scope = "favorites")).items.size)
    commit(AtlasChange.favorite(account, item))
    assertEquals(3, reader().library(AtlasQuery(scope = "favorites")).items.size)
    assertFalse(changeAtlas(AtlasChange.move(account, item, "retired")))
    commit(AtlasChange.move(account, item, "fixture-kitchen"))
    val moved = reader().library(AtlasQuery(collection = "fixture-kitchen", scope = "favorites")).items.single()
    assertEquals(item.savedId, moved.savedId)
    assertEquals("fixture-kitchen", moved.savedCollection)
    commit(AtlasChange.move(account, moved, null))
    commit(AtlasChange.favorite(account, moved))
    assertTrue(reader().library(AtlasQuery(collection = "fixture-kitchen")).items.isEmpty())
    assertEquals(before.selectedId, state.value.selectedId)
    assertEquals(before.selected?.project, state.value.selected?.project)
    assertEquals(before.mode, state.value.mode)
    assertEquals("unsent", state.value.draft)
  }

  @Test fun tagsUseFreshRevisionAndPreserveNamesAfterConflictingEdit() = fixture { account ->
    val research = reader().tags("searc", 1).items.single()
    val entry = reader().library(AtlasQuery(kind = "page", tag = research)).items.single()
    val original = reader().itemTags(entry.savedId!!)
    assertEquals(listOf(research), original.tags)
    val work = reader().tags("work", 1).items.single()
    commit(AtlasChange.tags(account, original, listOf(work, AtlasTag("İstanbul", "İstanbul"))))
    assertTrue(changeAtlas(AtlasChange.tags(account, original, emptyList())))
    state.first { it.atlasNotice == AtlasNotice.REFUSED }
    val fresh = reader().itemTags(original.id)
    assertNotEquals(original.revision, fresh.revision)
    assertEquals(listOf("Work", "İstanbul"), fresh.tags.map { it.name })
    assertEquals(entry.key, reader().library(AtlasQuery(tag = fresh.tags.last())).items.single().key)
    commit(AtlasChange.tags(account, fresh, emptyList()))
    assertTrue(reader().itemTags(original.id).tags.isEmpty())
  }

  @Test fun pagesUseScalarOffsetsAndFilesUseBoundedVerifiedChunks() = fixture {
    val page = reader().page("fixture-atlas-page")
    assertEquals(16384, page.next)
    assertTrue(page.markdown.endsWith("😀"))
    assertEquals("İstanbul 🌍", reader().page(page.id, page.next!!, page.version).markdown)
    assertTrue(runCatching { reader().page(page.id, page.next, page.version + 1) }.isFailure)
    val image = reader().image(AtlasRef.Stored("fixture-atlas-image"))
    assertEquals(1, image.width)
    val ref = reader().library(AtlasQuery(kind = "file")).items.single().file!!
    val file = reader().describe(ref)
    val dir = createTempDirectory().toFile()
    try {
      val target = File(dir, "test")
      assertTrue(runCatching { reader().download(file.copy(version = "stale"), target) }.isFailure)
      assertFalse(target.exists())
      reader().download(file, target)
      assertEquals(file.size, target.length())
      assertTrue(target.length() > OUTPUT_CHUNK)
    } finally { dir.deleteRecursively() }
  }

  @Test fun saveFromOutputAndBookmarkCanBeFilteredAndOrganized() = fixture { account ->
    commit(AtlasChange.bookmark(account, "https://example.com/link?utm_source=example", "fixture-kitchen"))
    commit(AtlasChange.bookmark(account, "https://example.com/link", "fixture-kitchen"))
    val book = reader().library(AtlasQuery(kind = "bookmark", collection = "fixture-kitchen")).items.single()
    assertNotNull(book.url)
    val output = RunOutput("fixture-run", 503, "notes.md", "text/markdown", 151219, "a".repeat(64), "markdown")
    commit(AtlasChange.file(account, output))
    val saved = reader().library(AtlasQuery(kind = "file", text = "notes.md")).items.single()
    assertEquals("notes.md", reader().describe(saved.file!!).name)
    commit(AtlasChange.favorite(account, saved))
    assertTrue(reader().library(AtlasQuery(kind = "file", scope = "favorites")).items.any { it.key == saved.key })
  }

  @Test fun droppedAndroidReceiptSurvivesNavigationAndBlocksOtherWrites() = fixture(android = true) { account ->
    val request = AtlasChange.bookmark(account, "https://example.org/lost-atlas-receipt", "plan")
    val before = state.value
    assertTrue(changeAtlas(request))
    assertFalse(changeAtlas(request))
    val pending = state.first { it.atlasChange?.uncertain == true && it.online && it.atlasConnection != before.atlasConnection }
    assertEquals(request.id, pending.atlasChange?.id)
    assertTrue(runCatching { atlasReader(before).library(AtlasQuery()) }.isFailure)
    home(Mode.WORK)
    assertFalse(changeAtlas(AtlasChange.bookmark(account, "https://example.org/another", null)))
    checkAtlas()
    state.first { it.atlasConfirmed == request.id }
    assertNull(state.value.atlasChange)
    val saved = reader().library(AtlasQuery(collection = "plan", text = "example.org")).items.single()
    assertEquals("https://example.org/lost-atlas-receipt", saved.url)
  }
}
