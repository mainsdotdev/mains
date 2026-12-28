package dev.mains.android.core

import java.io.IOException
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.commonmark.ext.gfm.strikethrough.Strikethrough
import org.commonmark.ext.gfm.tables.TableBlock
import org.commonmark.ext.task.list.items.TaskListItemMarker
import org.commonmark.node.*
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class RichChatTest {
  @Test fun handlesStreamingCodeTablesAndTasks() {
    val source = """
      ## Title
      - [x] **First** item
      - [ ] ~~second~~

      | A | B |
      |---|--:|
      | 1 | 2 |

      > Read [here](https://example.org)

      ~~~kotlin
      val x = "**literal**"
    """.trimIndent()
    fun all(node: Node): List<Node> = listOf(node) + node.children().flatMap { all(it) }
    val nodes = all(requireNotNull(Markdown.parse(source)))
    assertEquals(listOf(true, false), nodes.filterIsInstance<TaskListItemMarker>().map { it.isChecked })
    assertEquals(1, nodes.filterIsInstance<TableBlock>().size)
    assertTrue(nodes.any { it is Heading } && nodes.any { it is BlockQuote } && nodes.any { it is StrongEmphasis })
    assertTrue(nodes.any { it is Strikethrough })
    val block = nodes.filterIsInstance<FencedCodeBlock>().single()
    assertEquals("kotlin", block.info)
    assertEquals("val x = \"**literal**\"\n", block.literal)
    assertNull(Markdown.parse("> ".repeat(40) + "Nested"))
    assertNull(Markdown.parse("a".repeat(131073)))
  }

  @Test fun onlyHttpLinksCanLeaveTheApp() {
    for (link in listOf("file:///Users/example", "content://device/a", "javascript:alert(1)", "intent://example",
      "https://user:pass@example.com", "//example.com", "run.txt", "https://example.com/\nnext"))
      assertNull(Markdown.webLink(link))
    assertEquals("https://example.org/", Markdown.webLink("https://example.org"))
  }

  @Test fun sortsGroupsAndScopesToolProgress() {
    val tools = Json.parseToJsonElement("""
      [
        {"id":10,"toolId":"last","toolName":"Bash","status":"running","input":{"cmd":"pwd"},"createdAt":"2026-12-01T10:00:00Z"},
        {"id":3,"toolName":"Edit","status":"done","input":{"filePath":"src/A","old_string":"a","new_string":"b\nc"},"createdAt":"2026-12-01T10:00:00Z"},
        {"id":1,"toolName":"Child","status":"done","parentToolCallId":"p"},
        {"id":2,"toolName":"Hidden","status":"done","metadata":{"agentId":"child"}}
      ]
    """).jsonArray
    val artifacts = Json.parseToJsonElement("""
      [
        {"id":22,"runId":"r","kind":"report","content":"done","createdAt":"2026-12-01T10:00:01Z"},
        {"id":17,"runId":"r","kind":"user-prompt","content":"","metadata":{"attachments":[{"name":"report.pdf","type":"document"}]},
         "createdAt":"2026-12-01T10:00:00Z"}
      ]
    """).jsonArray
    val rows = messages(artifacts, "r", tools)
    assertEquals(3, rows.size)
    assertEquals("report.pdf", rows[0].files.single().name)
    assertEquals(listOf(3L, 10L), rows[1].tools.map { it.id })
    assertEquals(2, rows[1].tools.first().added)
    assertEquals(1, rows[1].tools.first().removed)
    assertEquals("pwd", rows[1].tools.last().input)
    assertEquals("done", rows.last().text)
    val page = Transcript("r")
    page.replace(rows)
    val event = Json.parseToJsonElement("""
      {"runId":"r","event":{"type":"artifact","kind":"tool_progress","content":"Checking",
        "metadata":{"source":"codex_mcp_progress","toolCallId":"last"}}}
    """).jsonObject
    assertTrue(page.accept(event))
    assertEquals("Checking", page.rows[1].tools.last().progress)
    page.finish()
    assertEquals("", page.rows[1].tools.last().progress)
    assertThrows(IOException::class.java) {
      messages(artifacts, "r", Json.parseToJsonElement("""[{"runId":"other"}]""").jsonArray)
    }
  }

  @Test fun validatesUnicodePaging() {
    fun page(next: Int) = Json.parseToJsonElement(
      """{"text":"a😉","offset":0,"nextOffset":$next,"totalChars":3}""").jsonObject
    assertEquals(2, Slice.parse(page(2), 0).next)
    assertThrows(IOException::class.java) { Slice.parse(page(3), 0) }
    assertThrows(IOException::class.java) { Slice.parse(page(2), 1) }
  }

  @Test fun respectsCountEncodedSizeAndRawLimit() {
    val one = Attachment("/tmp/note.txt", "text/plain", "Merhaba".toByteArray())
    assertEquals("note.txt", one.info.name)
    assertEquals("Merhaba", one.bytes().decodeToString())
    assertEquals(setOf("name", "type", "data", "mimeType"), one.wire().keys)
    assertEquals(5, List(5) { one }.checked().size)
    assertThrows(FileLimit::class.java) { List(6) { one }.checked() }
    assertThrows(FileLimit::class.java) { Attachment("x", "image/jpeg", ByteArray(FILE_BYTES + 1)) }
    assertThrows(FileLimit::class.java) { ByteArray(50).inputStream().readLimited(48) }
    val large = Attachment("img.png", "image/png", ByteArray(1_050_001))
    assertThrows(FileLimit::class.java) { listOf(large, large).checked() }
    assertThrows(IOException::class.java) { Attachment("empty", "text/plain", ByteArray(0)) }
  }

  @Test fun dictationOnlyFillsTheOriginalEmptyDraftOnce() = runBlocking {
    val demo = DemoBackend(this) { it.toString() }
    val session = ChatSession(this, "Demo", demo = true) { demo }
    try {
      session.start()
      withTimeout(3000) {
        val chat = session.state.first { it.online }.directory.chats.first { !it.active && !it.readOnly }
        val stale = session.beginPicker()
        session.select(chat)
        session.finishDictation(stale, "different chat")
        assertTrue(session.state.value.draft.isEmpty())
        val current = session.beginPicker()
        session.pause()
        session.start()
        session.state.first { it.online }
        session.finishDictation(current, "a draft")
        assertEquals("a draft", session.state.value.draft)
        session.edit("")
        session.finishDictation(current, "duplicate")
        assertTrue(session.state.value.draft.isEmpty())
        val changed = session.beginPicker()
        session.edit("typed")
        session.finishDictation(changed, "late result")
        assertEquals("typed", session.state.value.draft)
      }
    } finally {
      session.dispose()
    }
  }

  @Test fun draftsAndPickerResultsStayWithTheirChat() = runBlocking {
    val demo = DemoBackend(this) { it.toString() }
    val session = ChatSession(this, "Demo", demo = true) { demo }
    val file = Attachment("readme.txt", "text/plain", byteArrayOf(1))
    try {
      session.start()
      withTimeout(3000) {
        val chat = session.state.first { it.online }.directory.chats.first { !it.active && !it.readOnly }
        val stale = session.beginPicker()
        session.select(chat)
        session.importFiles(stale) { error("must not open the stale URI") }
        assertTrue(session.state.value.files.isEmpty())
        session.importFiles(session.beginPicker()) { listOf(file) }
        session.state.first { it.canSend && it.files.isNotEmpty() }
        session.home()
        assertTrue(session.state.value.files.isEmpty())
        session.select(chat)
        assertEquals(file, session.state.value.files.single())
        session.removeFile(file.id)
        assertFalse(session.state.value.canSend)
        session.importFiles(session.beginPicker()) { throw FileLimit() }
        session.state.first { it.notice == Notice.FILE_LIMIT && !it.importing }
        assertTrue(session.state.value.files.isEmpty())
      }
    } finally {
      session.dispose()
    }
  }

  @Test fun filesCanStartOrContinueWithoutText() {
    assumeTrue(System.getenv("MAINS_ANDROID_FIXTURE") == "1")
    runBlocking {
      val client = MainsClient()
      val computer = client.pair("http://127.0.0.1:18789".toHttpUrl(), "android-test", "Test", "0.1")
      val file = Attachment("note.txt", "text/plain", "Türkçe".toByteArray())
      client.connect(computer).use { server ->
        val data = server.directory(null)
        val cmd = Command.start(data, Destination(data.spaces.first(), Mode.CHAT), "", listOf(file))
        val id = server.perform(cmd)
        assertEquals(id, server.perform(cmd))
        val first = server.history(id).single()
        assertEquals(listOf(file.info), first.files)
        assertEquals("", first.text)
        val active = server.directory(id)
        server.perform(Command.abort(active, active.chats.first { it.id == id }))
        val done = server.directory(id)
        val reply = Command.reply(done, done.chats.first { it.id == id }, "", listOf(file))
        server.perform(reply)
        assertEquals(2, server.history(id).count { it.files == listOf(file.info) })
      }
    }
  }

  @Test fun matchesIosMediaAndToolFixture() {
    assumeTrue(System.getenv("MAINS_IOS_MEDIA_FIXTURE") == "1")
    runBlocking {
      val computer = Computer("http://127.0.0.1:18793".toHttpUrl(), "ios-fixture", "Test Mac", "fixture-device-token")
      MainsClient().connect(computer).use { server ->
        val rows = server.history("fixture-run")
        val files = rows.first().files
        assertEquals(listOf("photo.png", "report.pdf"), files.map { it.name })
        assertTrue(server.image("fixture-run", files.first().attachmentId!!, 256).isNotEmpty())
        val pdf = server.document("fixture-run", files[1])
        assertEquals(files[1].size, pdf.size.toLong())
        assertTrue(pdf.size > 128 * 1024)
        assertEquals("%PDF-", pdf.decodeToString(0, 5))
        val tools = rows.flatMap { it.tools }
        assertEquals(listOf("Bash", "Edit"), tools.map { it.name })
        assertEquals(300L, tools.first().durationMs)
        assertTrue(tools.first().failed)
        assertEquals("Failure preview", tools.first().output)
        assertEquals("Full tool output", server.content("fixture-run", tools.first().deferredOutput!!, 0).text)
        assertEquals(2, tools.last().added)
      }
    }
  }
}
