package dev.mains.android.core

import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class HandoffTest {
  private val codex = Space("studio", "Studio", "codex", Mode.CHAT, "codex")
  private val claude = Space("writer", "Claude", "claude_code", Mode.WORK, "sonnet")
  private val chat = Chat("one", "My chat", "codex", Mode.CHAT, "studio")
  private val data = Directory("owner", listOf(codex, claude), listOf(chat), handoff = true)
  private val ready = ChatState(link = Link.ONLINE, directory = data, selectedId = chat.id, historyReady = true)

  @Test fun targetsRequireTheExactSourceAndAnAvailableSpace() {
    val value = Json.parseToJsonElement("""{"runId":"one","sourceProviderId":"codex","sourceSpaceId":"studio",
      "targets":[{"providerId":"codex","spaceId":"studio"},{"providerId":"claude_code","spaceId":"wrong"},
      {"providerId":"claude_code","spaceId":"writer"},{"providerId":"claude_code","spaceId":"writer"}]}""").jsonObject
    assertEquals(listOf(claude), value.handoffSpaces(chat, data))
    assertTrue(value.handoffSpaces(chat, data.copy(spaces = listOf(codex))).isEmpty())
    for (key in listOf("runId", "sourceProviderId", "sourceSpaceId")) {
      assertThrows(Refused::class.java) { JsonObject(value + (key to JsonPrimitive("other"))).handoffSpaces(chat, data) }
    }
  }

  @Test fun payloadAndReceiptRequireSameIdentityAndConfirmedTarget() {
    val switch = ChatChange("owner", chat.copy(spaceId = null), ChatAction.HANDOFF, target = claude)
    assertEquals("runs:handoffInPlace", switch.action.channel)
    assertEquals(Json.parseToJsonElement("""[{"runId":"one","sourceProviderId":"codex","sourceSpaceId":null,
       "targetProviderId":"claude_code","targetSpaceId":"writer"}]"""), switch.args)
    val receipt = Json.parseToJsonElement("""{"id":"one","providerId":"claude_code","spaceId":"writer",
      "accountId":"owner","mode":"chat","isArchived":false,"status":"succeeded","previousProviderIds":["codex"]}""").jsonObject
    switch.verify(receipt)
    assertEquals(listOf("codex"), readChat(receipt, "owner", listOf("claude_code"), null)!!.previousProviders)
    for (key in listOf("id", "providerId", "spaceId", "accountId", "mode", "assistantId")) {
      assertThrows(UnknownDelivery::class.java) { switch.verify(JsonObject(receipt + (key to JsonPrimitive("foreign")))) }
    }
    for (key in listOf("isReplica", "isArchived")) {
      assertThrows(UnknownDelivery::class.java) { switch.verify(JsonObject(receipt + (key to JsonPrimitive(true)))) }
    }
    assertThrows(IllegalArgumentException::class.java) { ChatChange("owner", chat, ChatAction.HANDOFF, target = codex) }
  }

  @Test fun activeRunsReviewsQueuesAndMissingCapabilityBlockHandoff() {
    assertTrue(ready.canChange(chat, ChatAction.HANDOFF))
    val computer = ComputerQueue(listOf(ComputerEntry("wait", emptyList(), QueueStatus.QUEUED, null)), null, Long.MAX_VALUE)
    val blocked = listOf(ready.copy(directory = data.copy(handoff = false)), ready.copy(stopping = true),
      ready.copy(queues = mapOf(chat.id to PhoneQueue())), ready.copy(computerQueues = listOf(computer)),
      ready.copy(approvals = ApprovalState(waiting = setOf(chat.id))), ready.copy(savingSettings = true),
      ready.copy(messages = listOf(Message(false, "", "id", proposal = Plan(1, "plan", PlanStatus.PENDING, false)))))
    blocked.forEach { assertFalse(it.canChange(chat, ChatAction.HANDOFF)) }
    for (run in listOf(chat.copy(status = "running"), chat.copy(status = "queued"), chat.copy(readOnly = true),
      chat.copy(handoffUnavailable = true), chat.copy(mode = Mode.CODE), chat.copy(provider = "pi"))) {
      assertFalse(ready.copy(directory = data.copy(chats = listOf(run))).canChange(run, ChatAction.HANDOFF))
    }
  }

  @Test fun turnMetadataPreservesOldAttributionAndIgnoresSteersAndGaps() {
    val turns = Json.parseToJsonElement("""[
      {"id":13,"turnIndex":5,"model":"sonnet"},
      {"id":11,"turnIndex":1,"model":"o","metadata":{"priorSession":true,"handoffProviderId":"codex"}},
      {"id":12,"turnIndex":2,"model":"opus","metadata":{"handoffProviderId":"claude_code"}}]""").jsonArray
    val prompts = buildJsonArray {
      for (i in 1..5) addJsonObject {
        put("id", i); put("runId", "one"); put("content", "hello"); put("kind", if (i == 2) "report" else "user-prompt")
        putJsonObject("metadata") {
          if (i == 2) put("turnId", 11)
          if (i == 4) put("delivery", "steer")
        }
      }
    }
    val rows = messages(prompts, "one", turns = turns)
    assertEquals("codex", rows[1].endpoint?.resolve(chat))
    assertEquals("o", rows[2].handoffFrom?.model)
    assertEquals("opus", rows[2].endpoint?.model)
    assertEquals("opus", rows[3].endpoint?.model)
    assertNull(rows[3].handoffFrom)
    assertNull(rows[4].handoffFrom)
    val prior = TurnEndpoint(null, "not-a-provider", true)
    assertNull(prior.resolve(chat))
    assertNull(prior.resolve(chat.copy(previousProviders = listOf("codex", "claude_code"))))
    assertEquals("claude_code", prior.resolve(chat.copy(previousProviders = listOf("claude_code"))))
  }

  @Test fun consentSelectionAndDraftOwnershipSurviveRoundTrip() = runBlocking {
    withTimeout(6_000) {
      val host = DemoBackend(this, text = { it.toString() })
      val session = ChatSession(this, "test") { host }
      try {
        session.start()
        val first = session.state.first { it.online }.directory.chats.first { it.id == "design" }
        session.select(first)
        val source = session.state.first { it.historyReady }
        val target = session.handoffTargets(source).single()
        session.home()
        session.handoff(source, target, true)
        assertNull(session.state.value.change)
        session.select(first)
        val open = session.state.first { it.historyReady }
        val skill = session.loadContext(open).skills.first()
        session.edit(DraftText("Hello ").insert(skill, 6, 6, open.contextScope!!).input)
        session.importFiles(session.beginPicker()) { listOf(Attachment("hi.txt", "text/plain", byteArrayOf(1))) }
        val loaded = session.state.first { it.files.isNotEmpty() && !it.importing }
        session.handoff(loaded, target, true)
        assertNull(session.state.value.change)
        session.handoffTargets(loaded)
        session.handoff(loaded, target, false)
        assertNull(session.state.value.change)
        session.handoff(loaded, target, true)
        val after = session.state.first { it.provider == "claude_code" && it.change == null && it.historyReady }
        assertEquals(first.id, after.selectedId)
        assertEquals("Hello ", after.draft)
        assertEquals(loaded.files, after.files)
        assertTrue(after.input.skills.isEmpty())
        assertFalse(session.needsConsent("claude_code"))
        assertTrue(session.needsConsent("codex"))
        assertEquals("codex", after.messages.last().endpoint?.resolve(after.selected!!))
        session.handoff(after, session.handoffTargets(after).single(), true)
        val back = session.state.first { it.change == null && it.provider == "codex" && it.historyReady }
        assertEquals(first.id, back.selectedId)
        assertEquals(loaded.files, back.files)
        assertTrue(back.input.skills.isEmpty())
      } finally { session.dispose() }
    }
  }

  @Test fun realSocketRecoversDroppedReceiptWithoutSwitchingTwice() {
    assumeTrue(System.getenv("MAINS_ANDROID_FIXTURE") == "1")
    runBlocking {
      withTimeout(22_000) {
        val client = MainsClient()
        val computer = client.pair("http://127.0.0.1:18789".toHttpUrl(), "android-test", "Test", "0.1")
        val session = ChatSession(this, "test") { client.connect(computer) }
        try {
          session.start()
          val dir = session.state.first { it.online }.directory
          assertTrue(dir.handoff)
          val studio = dir.spaces.first { it.provider == "codex" }
          session.target(Destination(studio, Mode.CHAT))
          session.edit("Lose handoff receipt")
          session.send()
          session.send("codex")
          val before = session.state.first { it.selected?.active == false && it.historyReady && it.messages.size >= 2 }
          val space = session.handoffTargets(before).single()
          session.edit("keep this")
          session.handoff(before, space, true)
          session.state.first { it.change?.uncertain == true }
          val reconnected = session.state.first { it.online && it.provider == "claude_code" }
          assertFalse(reconnected.canSend)
          session.checkChange()
          val after = session.state.first { it.change == null && it.historyReady }
          assertFalse(after.changeRefused)
          assertEquals(before.selectedId, after.selectedId)
          assertEquals("keep this", after.draft)
          assertEquals("claude_code", after.provider)
          val plugin = session.loadContext(after).skills.single { it.group == ContextGroup.PLUGIN }
          session.edit(DraftText().insert(plugin, 0, 0, after.contextScope!!).input)
          session.send()
          // The idle push arrives before the refresh containing the completed turn.
          val reply = session.state.first { state ->
            state.selected?.active == false && state.messages.count { !it.fromUser && it.artifactId != null } == 2
          }
          assertEquals("source prompt", "codex", reply.messages.first().endpoint?.resolve(reply.selected!!))
          val prompt = reply.messages.last { it.fromUser }
          assertEquals("prior turn", "codex", prompt.handoffFrom?.resolve(reply.selected!!))
          assertEquals("github", prompt.skills.single().name)
          assertEquals("\$github", prompt.text)
          session.handoff(reply, session.handoffTargets(reply).single(), true)
          val back = session.state.first { it.provider == "codex" && it.change == null }
          assertEquals(before.selectedId, back.selectedId)
        } finally { session.dispose() }
      }
    }
  }
}
