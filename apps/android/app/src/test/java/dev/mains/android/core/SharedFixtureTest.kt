package dev.mains.android.core

import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class SharedFixtureTest {
  // The iOS fixture accepts iOS pairing requests only. Test its unmodified
  // WebSocket implementation with the loopback-only device it provisions.
  @Test fun startsConversationInAnExistingIosProject() {
    assumeTrue(System.getenv("MAINS_IOS_FIXTURE") == "1")
    runBlocking {
      val computer = Computer("http://127.0.0.1:18792".toHttpUrl(), "ios-fixture", "Test Mac", "fixture-device-token")
      MainsClient().connect(computer).use { server ->
        val directory = server.directory(null)
        val project = directory.collections.single { it.id == "fixture-kitchen" }
        assertEquals("Kitchen Notes", project.name)
        assertEquals("icon:heart|amber", project.icon)
        val space = directory.spaces.first { it.supports(Mode.WORK) }
        val target = Destination(space, Mode.WORK, project.id)
        val id = server.perform(Command.start(directory, target, "Kitchen project"))
        val created = server.current(id, directory.account)!!
        assertEquals(project.id, created.project)
        assertEquals(Mode.WORK, created.mode)
        assertEquals(space.id, created.spaceId)
        withTimeout(10_000) {
          for (event in server.events) {
            if (event.payload.string("runId") == id && event.payload.string("status") == "succeeded") break
          }
        }
      }
    }
  }

  @Test fun readsHomeAndReconcilesNativeReply() {
    assumeTrue(System.getenv("MAINS_IOS_FIXTURE") == "1")
    runBlocking {
      val computer = Computer("http://127.0.0.1:18792".toHttpUrl(), "ios-fixture", "Test Mac", "fixture-device-token")
      MainsClient().connect(computer).use { server ->
        val data = server.directory(null)
        assertEquals("fixture-account", data.account)
        assertFalse(data.spaces.any { it.provider == "copilot_cli" })
        assertTrue(server.cards("codex").any { it.title == "Release checklist needs review" })
        assertTrue(server.models("codex").isNotEmpty())
        val chat = data.chats.first { it.id == "fixture-run" }
        assertEquals("Hello from the computer.", server.history(chat.id)[1].text)
        val id = server.perform(Command.start(data, Destination(data.spaces.first(), Mode.CHAT), "Native Android"))
        val page = Transcript(id)
        var partial = false
        withTimeout(10_000) {
          for (push in server.events) {
            if (push.payload.string("runId") != id) continue
            if (page.accept(push.payload)) partial = true
            if (push.payload.string("status") == "succeeded") break
          }
        }
        assertTrue(partial)
        page.replace(server.history(id))
        assertEquals(listOf("Native Android", "Native reply delivered."), page.rows.map { it.text })
      }
    }
  }

  @Test fun reviewsToolRequestsAgainstTheIosBroker() {
    assumeTrue(System.getenv("MAINS_IOS_FIXTURE") == "1")
    runBlocking {
      val origin = "http://127.0.0.1:18792"
      val computer = Computer(origin.toHttpUrl(), "ios-fixture", "Test Mac", "fixture-device-token")
      val http = OkHttpClient.Builder().followRedirects(false).build()
      MainsClient().connect(computer).use { server ->
        for (unchecked in listOf(false, true)) {
          val request = Request.Builder().url("$origin/test/inbox")
            .post("""{"autoModeUnchecked":$unchecked}""".toRequestBody()).build()
          http.newCall(request).execute().use { assertTrue(it.isSuccessful) }
          withTimeout(4000) {
            for (push in server.events) if (push.channel == "runs:toolApprovalRequest") break
          }
          val prompt = server.approvals("inbox-waiting").single()
          assertEquals("npm test", prompt.input.string("command"))
          assertEquals("inbox-incarnation", prompt.key.token)
          assertEquals(unchecked, prompt.unchecked)
          assertEquals(!unchecked, prompt.allowsSession("codex"))
          server.respond(ApprovalCommand(prompt.key, if (unchecked) Decision.DENY else Decision.SESSION))
          withTimeout(4000) {
            for (push in server.events) if (push.channel == "runs:toolApprovalResolved") {
              assertEquals(prompt.key.request, push.payload.string("requestId"))
              break
            }
          }
          assertTrue(server.approvals().none { it.key == prompt.key })
        }
      }
    }
  }

  @Test fun answersSecretAndAsyncQuestionsAgainstIos() {
    assumeTrue(System.getenv("MAINS_IOS_FIXTURE") == "1")
    runBlocking {
      val origin = "http://127.0.0.1:18792"
      val computer = Computer(origin.toHttpUrl(), "ios-fixture", "Test Mac", "fixture-device-token")
      val http = OkHttpClient.Builder().followRedirects(false).build()
      fun create(questions: Boolean) {
        val req = Request.Builder().url("$origin/test/decisions")
          .post("""{"questions":$questions}""".toRequestBody()).build()
        http.newCall(req).execute().use { assertTrue(it.isSuccessful) }
      }
      MainsClient().connect(computer).use { server ->
        val directory = server.directory("fixture-run")
        val chat = directory.chats.first { it.id == "fixture-run" }
        create(false)
        val request = server.approvals(chat.id).single()
        val question = request.prompt as Prompt.Question
        assertTrue(question.secret && question.other)
        assertEquals("Review", question.options.single().value)
        server.respond(requireNotNull(request.command(Answer(emptyList(), "Fixture reply"))))
        assertTrue(server.approvals(chat.id).isEmpty())
        for (action in listOf(RunAction.ANSWER, RunAction.SKIP)) {
          create(true)
          val questions = server.history(chat.id).firstNotNullOf { it.proposal as? Questions }
          assertEquals("What next?", questions.items.single().title)
          val command = requireNotNull(RunDecision.create(directory.account, chat, questions, action, listOf("Plan")))
          if (action == RunAction.ANSWER) {
            val check = command.checkDelivery()
            val before = server.decide(check)
            assertThrows(UnknownDelivery::class.java) { check.verify(before) }
          }
          command.verify(server.decide(command))
          if (action == RunAction.ANSWER) command.verify(server.decide(command.checkDelivery()))
          assertTrue(server.history(chat.id).none { it.proposal == questions })
        }
      }
    }
  }

  @Test fun saveModelSteerCheckAndDrainOverTheIosTransport() {
    assumeTrue(System.getenv("MAINS_IOS_FIXTURE") == "1")
    runBlocking {
      val origin = "http://127.0.0.1:18792"
      val computer = Computer(origin.toHttpUrl(), "ios-fixture", "Test Mac", "fixture-device-token")
      val client = MainsClient()
      val session = ChatSession(this, "Fixture", demo = true) { client.connect(computer) }
      withTimeout(16_000) {
        try {
          session.start()
          val home = session.state.first { it.online && it.models.isNotEmpty() }
          val codex = home.directory.spaces.first { it.provider == "codex" }
          session.target(Destination(codex, Mode.CHAT))
          val source = session.state.first { it.provider == "codex" && !it.loadingOptions }
          val model = source.models.first { it.id == "fixture-balanced" }
          assertEquals(listOf("fast", "ultrafast"), model.speeds.map { it.id })
          val preferred = source.settings!!.select("codex", model).effort("codex", "high")
          assertFalse("realtimeVoice" in preferred.config)
          session.saveSettings(source, preferred)
          session.edit("Take your time")
          session.send()
          val active = session.state.first { it.selected?.canSteer == true && it.historyReady && !it.loadingOptions }
          val run = active.selectedId!!
          val deep = active.settings!!.select("codex", active.models.first { it.id == "fixture-deep" })
          session.saveSettings(active, deep)
          session.state.first { it.settings == deep && !it.savingSettings }

          client.connect(computer).use { audit ->
            val policy = audit.codexPermissions(null)
            val choices = permissions("codex", "workspace-write", policy)
            assertFalse(choices.first { it.id == "danger-full-access" }.enabled)
            assertTrue(choices.first { it.id == "profile:review" }.enabled)
            val record = audit.current(run, home.directory.account)!!
            assertEquals(deep, record.settings)
            val save = SettingsChange(record, deep.copy(model = "fixture-save-unknown"), true)
            assertTrue(runCatching { audit.save(save) }.exceptionOrNull() is UnknownDelivery)
            assertEquals(save.settings, audit.save(save))
            assertEquals(deep, audit.save(SettingsChange(record, deep, true)))
          }
          val queue = """{"runId":"$run","producerId":"test","revision":1,"messages":[{"id":"row","status":"queued","text":"From desktop","attachmentNames":["test.md"]}]}"""
          OkHttpClient().newCall(Request.Builder().url("$origin/test/queue").post(queue.toRequestBody()).build())
            .execute().use { assertTrue(it.isSuccessful) }
          session.state.first { it.computerQueues.singleOrNull()?.rows?.firstOrNull()?.text == "From desktop" }
          session.edit("Unconfirmed accepted steer")
          session.send()
          session.steer(session.state.value.queue!!.rows.single().id)
          session.state.first { it.queue?.unknown != null }
          session.resumeQueue()
          session.state.first { it.queue == null }
          session.edit("After stop")
          session.send()
          session.stop()
          session.state.first { it.selected?.status == "canceled" && !it.sending }
          session.resumeQueue()
          val result = session.state.first { it.queue == null && it.messages.any { row -> row.text == "After stop" } }
          val prompts = result.messages.filter { it.fromUser }.map { it.text }
          assertEquals(listOf("Take your time", "Unconfirmed accepted steer", "After stop"), prompts)
          assertEquals(1, result.computerQueues.size)
        } finally {
          session.dispose()
        }
      }
    }
  }

  @Test fun pageAllChatsAndOpenHistoricalArtifactBeyondRecentLimit() {
    assumeTrue(System.getenv("MAINS_IOS_FIXTURE") == "1")
    runBlocking {
      val origin = "http://127.0.0.1:18792"
      val computer = Computer(origin.toHttpUrl(), "ios-fixture", "Test Mac", "fixture-device-token")
      val client = MainsClient()
      client.connect(computer).use { server ->
        val account = server.directory(null).account
        if (server.search(account, "Deepneedle", null).items.isEmpty()) {
          val request = Request.Builder().url("$origin/test/search-data").post("{}".toRequestBody()).build()
          OkHttpClient().newCall(request).execute().use { assertTrue(it.isSuccessful) }
        }
        val found = mutableSetOf<String>()
        var cursor: SearchCursor? = null
        do {
          val page = server.search(account, "Telescope", cursor)
          assertTrue(page.items.size in 1..25)
          page.items.forEach { assertTrue(found.add(it.id)) }
          cursor = page.next
        } while (cursor != null)
        assertEquals(140, found.size)
        assertFalse(server.directory(null).chats.any { it.id == "old-search-000" })
      }
      withTimeout(15_000) {
        val session = ChatSession(this, "Test") { client.connect(computer) }
        try {
          session.start()
          session.state.first { it.online }
          session.search("Deepneedle")
          val hit = session.state.first { it.search.items.isNotEmpty() }.search.items.single()
          assertEquals("old-search-000", hit.id)
          assertEquals(10001L, hit.cursor?.id)
          session.openHit(hit)
          val page = session.state.first { it.selectedId == hit.id && it.historyReady }
          assertTrue(page.messages.size <= 200)
          assertTrue(page.messages.single { page.match!!.matches(it) }.text.startsWith("Deepneedle"))
          session.refresh()
          session.latest()
          val latest = session.state.first { it.selectedId == hit.id && it.historyReady && it.match == null }
          assertEquals("Telescope answer 149", latest.messages.last().text)
          assertFalse(latest.messages.any { it.artifactId == 10001L })
        } finally {
          session.dispose()
        }
      }
    }
  }
}
