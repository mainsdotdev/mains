package dev.mains.android.core

import java.io.File
import java.io.IOException
import java.util.Base64
import kotlin.io.path.createTempDirectory
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class OutputsTest {
  private val chat = Chat("r", "Thread", "codex", Mode.CHAT, "s")
  private val file = RunOutput("r", 31, "readme.md", "text/markdown", 6, "v1", "markdown")
  private fun chunk(offset: Int, data: String, next: Int? = null) = buildJsonObject {
    put("offset", offset)
    put("version", file.version)
    put("byteSize", file.size)
    put("base64", Base64.getEncoder().encodeToString(data.encodeToByteArray()))
    if (next != null) put("nextOffset", next)
  }

  private inner class Host(scope: CoroutineScope) : Backend by DemoBackend(scope, text = { it.toString() }) {
    var read: suspend (Int) -> JsonObject = { if (it == 0) chunk(0,"ab",2) else chunk(it,"🦊") }
    var list: (Int) -> OutputPage = { OutputPage(listOf(file)) }
    override suspend fun outputs(runId: String, offset: Int) = list(offset)
    override suspend fun directory(viewed: String?) = Directory("o", chats = listOf(chat))
    override suspend fun outputChunk(file: RunOutput, offset: Int) = read(offset)
  }

  private fun temp(test: suspend CoroutineScope.(File) -> Unit) = runBlocking {
    val dir = createTempDirectory().toFile()
    try { withTimeout(15000) { test(File(dir, "test")) } } finally { dir.deleteRecursively() }
  }

  @Test fun rejectsForeignDuplicateAndMalformedDescriptors() {
    val item = """{"runId":"r","artifactId":31,"name":"../../readme.md","mimeType":"text/markdown","byteSize":6,"version":"v1","previewType":"markdown"}"""
    fun parse(items: String, offset: String = "null") = OutputPage.parse(
      Json.parseToJsonElement("""{"items":[$items],"nextOffset":$offset}""").jsonObject, "r", 0)
    assertEquals(file, parse(item).items.single())
    assertThrows(IOException::class.java) { parse(item.replace("\"r\"", "\"s\"")) }
    assertThrows(IOException::class.java) { parse("$item,$item") }
    assertThrows(IOException::class.java) { parse(item, "0") }
    assertThrows(IOException::class.java) { parse(item, "\"10\"") }
    assertThrows(IOException::class.java) { parse(item.replace(":6,", ":-1,")) }
    assertThrows(IOException::class.java) { parse(List(101) { item }.joinToString()) }
  }

  @Test fun skipsMissingPagesAndRejectsAmbiguousNamesAndNonadvancingOffsets() = runBlocking {
    val server = Host(this)
    val reader = OutputReader(server, chat) {}
    server.list = { if (it == 0) OutputPage(emptyList(), 100) else OutputPage(listOf(file)) }
    assertEquals(file, reader.available().items.single())
    assertEquals(file, reader.resolve("file:///tmp/readme.md#anchor"))
    server.list = { OutputPage(listOf(file.copy(artifact = it + 1L)), if (it == 0) 100 else null) }
    assertTrue(runCatching { reader.resolve("readme.md") }.exceptionOrNull() is AmbiguousOutput)
    server.list = { OutputPage(emptyList(), it) }
    assertTrue(runCatching { reader.available() }.isFailure)
    server.list = { OutputPage(listOf(file.copy(run = "elsewhere"))) }
    assertTrue(runCatching { reader.available() }.isFailure)
  }

  @Test fun validatedChunksAreWrittenWithoutOverwritingAnExistingFile() = temp { dest ->
    val server = Host(this)
    val reader = OutputReader(server, chat) {}
    val progress = mutableListOf<Float>()
    reader.download(file, dest) { progress.add(it) }
    assertEquals("ab🦊", dest.readText())
    assertEquals(listOf(2f / 6f, 1f), progress)
    assertTrue(runCatching { reader.download(file, dest) }.isFailure)
    assertEquals("ab🦊", dest.readText())
  }

  @Test fun changedVersionWrongCursorSizeOrFinalFlagNeverLeavePartialFiles() = temp { dest ->
    val server = Host(this)
    val reader = OutputReader(server, chat) {}
    for ((key, value) in listOf("version" to JsonPrimitive("v2"), "offset" to JsonPrimitive(1),
      "byteSize" to JsonPrimitive(9), "nextOffset" to JsonPrimitive(6), "base64" to JsonPrimitive("!"))) {
      server.read = { if (it == 0) chunk(0,"ab",2) else JsonObject(chunk(2,"🦊") + (key to value)) }
      assertTrue(runCatching { reader.download(file, dest) }.exceptionOrNull() is IOException)
      assertFalse(dest.exists())
    }
    assertThrows(IOException::class.java) { file.decode(chunk(0,"a"),0) }
    assertThrows(IOException::class.java) { file.decode(chunk(0,"a",2),0) }
    assertThrows(IOException::class.java) { file.decode(chunk(0,"",0),0) }
    assertThrows(IOException::class.java) { file.decode(chunk(0,"x".repeat(OUTPUT_CHUNK + 1)),0) }
  }

  @Test fun rejectsOversizeAndForeignFilesBeforeReadingAnyBytes() = temp { dest ->
    val server = Host(this)
    var reads = 0
    server.read = { reads++; chunk(0,"ab🦊") }
    val reader = OutputReader(server, chat) {}
    for (bad in listOf(file.copy(size = OUTPUT_LIMIT + 1L), file.copy(run = "other"))) {
      assertTrue(runCatching { reader.download(bad, dest) }.exceptionOrNull() is Refused)
    }
    assertEquals(0, reads)
    assertFalse(dest.exists())
  }

  @Test fun cancellationAndSelectionChangesRemovePartialDownloads() = temp { dest ->
    val host = Host(this)
    val session = ChatSession(this,"fixture") { host }
    try {
      session.start()
      session.state.first { it.online }
      for (cancel in listOf(true, false)) {
        session.select(chat)
        val current = session.state.first { it.historyReady }
        val reader = session.outputReader("r", current.selection)
        val reached = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        host.read = {
          if (it == 0) chunk(0,"ab",2) else {
            reached.complete(Unit)
            release.await()
            chunk(2,"🦊")
          }
        }
        val task = async { runCatching { reader.download(file, dest) } }
        reached.await()
        if (cancel) task.cancelAndJoin()
        session.home()
        release.complete(Unit)
        if (!cancel) assertTrue(task.await().exceptionOrNull() is Disconnected)
        assertFalse(dest.exists())
      }
    } finally { session.dispose() }
  }

  @Test fun scalarSafeTextPagingRejectsInvalidUtf8AndAcceptsEmptyFiles() = temp { dest ->
    val text = "x".repeat(65535) + "🧩 Türkçe"
    dest.writeText(text)
    val first = TextPage.read(dest,0)
    assertEquals(65535L, first.next)
    val last = TextPage.read(dest, first.next!!)
    assertNull(last.next)
    assertEquals(text, first.text + last.text)
    dest.writeBytes(byteArrayOf(0xc3.toByte()))
    assertThrows(IOException::class.java) { TextPage.read(dest,0) }
    dest.writeBytes(byteArrayOf())
    assertEquals(TextPage("",null), TextPage.read(dest,0))
  }

  @Test fun rejectsExternalSchemesAndTraversalAndPreservesLiteralPlus() {
    for (link in listOf("//outside/f.md","file://outside/f.md","content://r/s.pdf","javascript:x.md",
      "data:text/plain,x.md","%2e%2e/file.md","dir/../../file.txt","x%00.md","%ZZ.md","#x.pdf","https://example.com/doc.md"))
      assertNull(link, outputPath(link))
    assertEquals("docs/a+b c.md",outputPath("./a+b%20c.md#here", "docs/base.md"))
    assertEquals("/file.pdf", outputPath("file://localhost/file.pdf:3:4"))
    assertEquals("C:/folder/file.pdf", outputPath("C:\\folder\\file.pdf"))
  }

  @Test fun androidFixtureMovesFromLiveThoughtToFoldableWorkAndADownload() {
    assumeTrue(System.getenv("MAINS_ANDROID_FIXTURE") == "1")
    temp { dest ->
      val client = MainsClient()
      val computer = client.pair("http://127.0.0.1:18789".toHttpUrl(), "android-test", "Test", "0.1")
      val session = ChatSession(this, "Test") { client.connect(computer) }
      try {
        session.start()
        session.state.first { it.online }
        session.edit("/outputs")
        session.send()
        session.send("codex")
        val thinking = session.state.first { it.thought != null }
        assertEquals("Reviewing the results", thinking.thought)
        assertFalse(thinking.messages.any { it.text.contains("Reviewing the results") })
        val ready = session.state.first { it.selected?.active == false && it.outputIds.isNotEmpty() }
        assertNull(ready.thought)
        assertEquals(1, workSummaries(ready.messages).single().calls)
        val reply = ready.messages.last()
        assertNotNull(ready.forkAnchor(reply.id))
        val reader = session.outputReader(ready.selectedId!!, ready.selection)
        val selected = reader.available().items.single()
        assertEquals(ready.outputIds.single(), selected.artifact)
        reader.download(selected, dest)
        assertTrue(dest.length() > OUTPUT_CHUNK)
        assertTrue(TextPage.read(dest, 0).text.startsWith("# Review notes"))
        assertEquals("Read the [review notes](review.md).", session.copyReply(selected.run, ready.selection, reply))
      } finally { session.dispose() }
    }
  }

  @Test fun sharedIosFixtureChecksEmptyPagesMultiChunkDownloadsAndLinkedMarkdown() {
    assumeTrue(System.getenv("MAINS_IOS_OUTPUTS_FIXTURE") == "1")
    temp { dest ->
      val url = "http://127.0.0.1:18797"
      val client = OkHttpClient()
      fun post(path: String, data: String) {
        val request = Request.Builder().url(url + path).post(data.toRequestBody()).build()
        client.newCall(request).execute().use { assertTrue(it.isSuccessful) }
      }
      post("/pair", """{"platform":"ios","deviceName":"Test","code":"ios-test"}""")
      post("/test/files","{}")
      val computer = Computer(url.toHttpUrl(), "ios-fixture", "Test Mac", "fixture-device-token")
      MainsClient().connect(computer).use { server ->
        val item = chat.copy(id = "fixture-run")
        val reader = OutputReader(server, item) {}
        val outputs = reader.available().items
        assertEquals(listOf("archive.zip","large.txt","report.pdf"), outputs.map { it.name })
        assertEquals(OUTPUT_LIMIT.toLong(), outputs.first().size)
        reader.download(outputs[1],dest)
        assertEquals(3L * 1024 * 1024, dest.length())
        assertEquals("x".repeat(65536), TextPage.read(dest,0).text)
        val pdf = File(dest.parentFile, "pdf")
        reader.download(reader.resolve("/tmp/report.pdf"),pdf)
        assertTrue(pdf.length() > OUTPUT_CHUNK)
        assertEquals("%PDF-", pdf.inputStream().use { it.readNBytes(5) }.decodeToString())
        val doc = reader.resolve("docs/notes.md") as LinkedMarkdown
        assertTrue(doc.bytes.decodeToString().contains("[a PDF](report.pdf)"))
        val code = OutputReader(server, item.copy(mode = Mode.CODE)) {}
        assertTrue(runCatching { code.resolve("docs/notes.md") }.exceptionOrNull() is Refused)
      }
    }
  }
}
