package dev.mains.android.core

import java.io.IOException
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class ProtocolTest {
  private val prefix = "mains://pair#code=sample&endpoint="

  @Test fun matchesMobileSchemesAndDeduplicatesAddresses() {
    for (scheme in listOf("mains", "mains-native", "mains-dev", "mains-preview")) {
      val input = "$scheme://pair#code=a%2Bb&endpoint=https%3A%2F%2Fexample.org&endpoint=https://example.org/"
      val link = requireNotNull(PairingLink.parse(input, false))
      assertEquals("a+b", link.code)
      assertEquals(listOf("https://example.org/".toHttpUrl()), link.endpoints)
    }
  }

  @Test fun neverAllowsCleartextInRelease() {
    val local = prefix + "http://192.168.1.2:3000"
    assertNull(PairingLink.parse(local, false))
    assertNotNull(PairingLink.parse(local, true))
    assertNull(PairingLink.parse(prefix + "http://example.org", true))
  }

  @Test fun rejectsMalformedLinks() {
    listOf("", "file:///tmp", "https://user:pass@server", "https://server?secret",
      "https://server%23secret", "https://server&code=again").forEach {
      assertNull(PairingLink.parse(prefix + it, true))
    }
    assertNull(PairingLink.parse("mains://pair?code=test&endpoint=https://example.org", true))
    assertNull(PairingLink.parse("https://pair#code=test&endpoint=https://example.org", true))
  }

  @Test fun limitsTranscriptToForegroundText() {
    val rows = Json.parseToJsonElement("""
      [
        {"runId":"a","kind":"user-prompt","content":"Hello"},
        {"runId":"a","kind":"report","content":"Internal","metadata":{"isFromSubagent":true}},
        {"runId":"a","kind":"report","content":"Hidden","metadata":{"kind":"thinking"}},
        {"runId":"a","kind":"report","content":"Merhaba 👋"}
      ]
    """).jsonArray
    assertEquals(listOf(Message(true, "Hello", "row:0"), Message(false, "Merhaba 👋", "row:3")), messages(rows, "a"))
    assertThrows(IOException::class.java) { messages(rows, "b") }
  }

  @Test fun readFromContractFixture() {
    assumeTrue(System.getenv("MAINS_ANDROID_FIXTURE") == "1")
    runBlocking {
      val client = MainsClient()
      val computer = client.pair("http://127.0.0.1:18789".toHttpUrl(), "android-test", "Test", "0.1")
      client.connect(computer).use { server ->
        val directory = server.directory(null)
        val chat = directory.chats.single { it.id == "android-chat" }
        assertTrue(chat.pinned)
        assertTrue(directory.chats.none { it.id in setOf("other", "hidden", "mate") })
        assertEquals("Android preview", chat.title)
        assertEquals("app", directory.workspaces.single().id)
        assertEquals("plan", directory.collections.single().id)
        val models = server.models("codex")
        assertEquals("Sample", models.single { it.default }.name)
        assertTrue(models.single { it.id == "focus" }.fast)
        assertEquals("/test/mains", directory.workspaceRoots["app"])
        val policy = server.codexPermissions(directory.workspaceRoots["app"])
        assertTrue(permissions("codex", "", policy).single { it.kind == "profile" }.enabled)
        assertEquals("Android launch notes", server.cards("codex").single().title)
        val messages = server.history(chat.id)
        assertEquals("Did my phone connect?", messages.first().text)
        assertEquals("Yes, this response came from the test computer.", messages[1].text)
      }
    }
  }
}
