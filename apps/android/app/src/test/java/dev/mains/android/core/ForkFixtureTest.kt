package dev.mains.android.core

import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

// Exercise the same WebSocket commands and receipt store as the native iOS tests.
class ForkFixtureTest {
  private val origin = "http://127.0.0.1:18796"
  private val client = OkHttpClient()

  private fun post(path: String, json: String) {
    val request = Request.Builder().url(origin + path).post(json.toRequestBody()).build()
    client.newCall(request).execute().use { assertTrue(it.isSuccessful) }
  }

  private fun runFixture(code: String, behavior: String, claude: Boolean) {
    assumeTrue(System.getenv("MAINS_IOS_FORK_FIXTURE") == "1")
    runBlocking {
      withTimeout(16_000) {
        post("/pair", """{"platform":"ios","deviceName":"Test","code":"$code"}""")
        post("/test/fork", """{"behavior":"two-replies"}""")
        val computer = Computer(origin.toHttpUrl(), "ios-fixture", "Test Mac", "fixture-device-token")
        val session = ChatSession(this, "Test") { MainsClient().connect(computer) }
        try {
          session.start()
          val directory = session.state.first { it.online }.directory
          session.select(directory.chats.first { it.id == "fixture-run" })
          val original = session.state.first { it.historyReady }
          val reply = original.messages.single { it.text == "Answer 1" }
          val anchor = if (claude) ForkAnchor.Claude(requireNotNull(reply.artifactId)) else ForkAnchor.Codex("native-1")
          assertEquals(anchor, original.forkAnchor(reply.id))
          session.edit("Source draft")
          post("/test/fork", """{"behavior":"$behavior"}""")
          session.fork(original, reply.id, consent = true)
          if (behavior == "refuse") {
            val rejected = session.state.first { it.fork?.stage == ForkStage.REFUSED }
            assertTrue(rejected.canSend)
            assertEquals(original.selectedId, rejected.selectedId)
            return@withTimeout
          }
          val unknown = session.state.first { it.fork?.stage == ForkStage.UNCERTAIN && it.online }
          if (behavior == "disconnect") assertTrue(unknown.selection > original.selection)
          assertFalse(unknown.canSend)
          session.checkFork()
          val branch = session.state.first { it.historyReady && it.selectedId != original.selectedId }
          assertEquals(directory.chats.size + 1, branch.directory.chats.size)
          assertEquals(listOf("Question 1", "Answer 1"), branch.messages.map { it.text })
          assertFalse(requireNotNull(branch.selected).active)
          assertEquals("", branch.draft)
          val inherited = branch.messages.last()
          if (claude) {
            assertNotEquals(reply.artifactId, inherited.artifactId)
            assertEquals(ForkAnchor.Claude(requireNotNull(inherited.artifactId)), branch.forkAnchor(inherited.id))
          } else assertEquals(anchor, branch.forkAnchor(inherited.id))
          session.fork(branch, inherited.id)
          val next = session.state.first { it.historyReady && it.selectedId != branch.selectedId }
          assertEquals(branch.messages.map { it.text }, next.messages.map { it.text })
          session.backFromChat()
          session.backFromChat()
          val restored = session.state.first { it.historyReady && it.selectedId == original.selectedId }
          assertEquals("Source draft", restored.draft)
          assertEquals(original.messages, restored.messages)
        } finally {
          session.dispose()
        }
      }
    }
  }

  @Test fun androidHostValidatesTargetAndOnlyContinuesTheNewBranch() {
    assumeTrue(System.getenv("MAINS_ANDROID_FIXTURE") == "1")
    runBlocking {
      val transport = MainsClient()
      val pairing = transport.pair("http://127.0.0.1:18789".toHttpUrl(), "android-test", "Test", "0.1")
      transport.connect(pairing).use { server ->
        val directory = server.directory(null)
        val original = directory.chats.single { it.id == "android-chat" }
        val page = server.window(original.id, HistoryRequest(HistoryDirection.LATEST))
        val anchor = requireNotNull(page.forks.values.single().resolve(original.provider, directory))
        val command = ForkCommand(original, directory, anchor)
        val child = command.verify(server.fork(command))
        assertEquals(child, command.verify(server.fork(command)))
        val snapshot = server.directory(child)
        val chat = snapshot.chats.single { it.id == child }
        assertFalse(chat.active)
        assertEquals(page.messages.map { it.text }, server.history(child).map { it.text })
        assertEquals(child, server.perform(Command.reply(snapshot, chat, "Only in the branch")))
        withTimeout(12_000) {
          for (push in server.events) {
            if (push.payload.string("runId") == child && push.payload.string("status") == "succeeded") break
          }
        }
        assertEquals(4, server.history(child).size)
        assertEquals(page.messages, server.history(original.id))
      }
    }
  }

  @Test fun codexChecksReceiptAfterDisconnect() = runFixture("ios-test", "disconnect", false)
  @Test fun claudeChecksReceiptAndUsesNewArtifactInChild() = runFixture("ios-test-claude-fork", "unknown", true)
  @Test fun explicitRefusalReleasesComposer() = runFixture("ios-test", "refuse", false)
}
