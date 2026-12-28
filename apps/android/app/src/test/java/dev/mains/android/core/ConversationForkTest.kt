package dev.mains.android.core

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ConversationForkTest {
  private val chat = Chat("run", "Test", "codex", Mode.CHAT, "space")
  private val host = Directory("account", chats = listOf(chat), idleFork = true, claudeMessageFork = true, targetGuard = true)
  private val turns = Json.parseToJsonElement("""[
    {"id":1,"runId":"run","status":"completed","metadata":{"providerTurnId":"one"}},
    {"id":2,"runId":"run","status":"started","metadata":{"providerTurnId":"two"}},
    {"id":3,"runId":"run","status":"completed","metadata":{"providerTurnId":"three","priorSession":true}},
    {"id":4,"runId":"other","status":"completed","metadata":{"providerTurnId":"four"}},
    {"id":5,"runId":"run","status":"completed","metadata":{"providerTurnId":"five","handoffProviderId":"codex"}}
  ]""").jsonArray

  private fun page(vararg extra: String, latest: Boolean = true): HistoryWindow {
    val rows = extra.mapIndexed { index, fields ->
      val id = index + 1
      Json.parseToJsonElement("""{"runId":"run","id":$id,"kind":"report","content":"reply $id",
        "metadata":{"source":"assistant.message","providerMessageId":"m$id",$fields}}""")
    }
    return historyWindow(JsonArray(rows), "run", latest = latest, turns = turns)
  }

  @Test fun onlyTheLastFinalReplyOfAnExplicitCompletedTurnCanBranchOnOlderPages() {
    val page = page(""""turnId":1""", """"turnId":1,"messagePhase":"final_answer"""",
      """"turnId":1,"messagePhase":"commentary"""", """"turnId":2""", """"turnId":3""",
      """"turnId":4""", """"turnId":5""", """"providerTurnId":"one"""", latest = false)
    assertEquals(mapOf("artifact:2" to ReplyFork("one", 2L)), page.forks)
    assertNull(page.forks.getValue("artifact:2").resolve("cursor", host))
  }

  @Test fun partialVoiceProgressAndNestedWorkCannotSupplyBoundaries() {
    for (field in listOf(""""streaming":true""", """"voice":true""", """"voiceWorkId":42""",
        """"isFromSubagent":true""", """"agentId":"child"""", """"parentToolCallId":15""",
        """"parentToolUseId":"call"""", """"messagePhase":"commentary"""")) {
      assertTrue(field, page(""""turnId":1,$field""").forks.isEmpty())
    }
  }

  @Test fun inheritedBoundariesUseProviderTurnOrCurrentArtifactButNeverTheRemoteMessageId() {
    val page = page(""""forkHistory":true,"forkTurnId":"past","providerMessageId":"m"""",
      """"forkHistory":true,"forkTurnId":"past","providerMessageId":"m"""")
    val entry = page.forks.values.single()
    assertEquals(ForkAnchor.Codex("past"), entry.resolve("codex", host))
    assertEquals(ForkAnchor.Claude(2), entry.resolve("claude_code", host))
    val claude = chat.copy(provider = "claude_code")
    val request = ForkCommand(claude, host, ForkAnchor.Claude(2))
    assertEquals(Json.parseToJsonElement("""[{"accountId":"account","sourceRunId":"run",
      "lastMessageArtifactId":2,"expectedTarget":{"providerId":"claude_code","spaceId":"space"}}]"""), request.args)
    assertFalse(request.supported(host.copy(claudeMessageFork = false)))
    assertFalse(request.supported(host.copy(account = "other")))
    assertThrows(IllegalArgumentException::class.java) { ForkCommand(chat, host, ForkAnchor.Claude(2)) }
    assertThrows(IllegalArgumentException::class.java) { ForkCommand(claude, host, ForkAnchor.Codex("past")) }
  }

  @Test fun wholeSessionFallbackOnlyAtTheLatestReplyAndOnlyForCompatibleHosts() {
    val targets = page(""""turnId":1""", """"turnId":1,"providerMessageId":" """").forks
    val latest = targets.getValue("artifact:2")
    val legacy = host.copy(claudeMessageFork = false)
    assertNull(latest.resolve("claude_code", host))
    assertEquals(ForkAnchor.Whole, latest.resolve("claude_code", legacy))
    assertEquals(ForkAnchor.Whole, latest.resolve("cursor", host))
    assertEquals(ForkAnchor.Whole, latest.resolve("antigravity", host))
    assertNull(targets.getValue("artifact:1").resolve("claude_code", legacy))
    assertNull(latest.resolve("codex", host.copy(idleFork = false)))
    assertNull(ReplyFork(latest = true).resolve("codex", host))
    val request = ForkCommand(chat, host.copy(targetGuard = false), ForkAnchor.Whole)
    assertEquals(setOf("accountId", "sourceRunId"), request.args.single().jsonObject.keys)
  }

  @Test fun codexForkIsIdleAndRejectsAmbiguousReceipts() {
    val request = ForkCommand(chat, host, ForkAnchor.Codex("turn"))
    assertEquals(Json.parseToJsonElement("""[{"accountId":"account","sourceRunId":"run","lastTurnId":"turn",
      "expectedTarget":{"providerId":"codex","spaceId":"space"}}]"""), request.args)
    for (bad in listOf("null", "{}", """{"sourceRunId":"other","runId":"new"}""",
        """{"sourceRunId":"run","runId":"run"}""", """{"sourceRunId":"run","runId":" "}""")) {
      assertThrows(UnknownDelivery::class.java) { request.verify(Json.parseToJsonElement(bad)) }
    }
  }

  @Test fun inactiveLocalSourcesWithResolvedDeliveryAreRequired() {
    val state = ChatState(link = Link.ONLINE, directory = host, selectedId = chat.id)
    assertTrue(state.canFork)
    val antigravity = chat.copy(provider = "antigravity")
    assertTrue(state.copy(directory = host.copy(chats = listOf(antigravity))).canFork)
    assertFalse(state.copy(link = Link.OFFLINE).canFork)
    assertFalse(state.copy(unknownSettings = setOf(chat.id)).canFork)
    assertFalse(state.copy(approvals = ApprovalState(unconfirmed = setOf(chat.id))).canFork)
    assertFalse(state.copy(notice = Notice.UNKNOWN).canFork)
    for (source in listOf(chat.copy(status = "running"), chat.copy(status = "queued"), chat.copy(readOnly = true),
        chat.copy(forkUnavailable = true), chat.copy(provider = "pi"), antigravity.copy(forkUnavailable = true))) {
      assertFalse(state.copy(directory = host.copy(chats = listOf(source))).canFork)
    }
    val entry = QueueEntry(chat, "queued", emptyList(), host.settings(chat))
    assertTrue(state.copy(queues = mapOf(chat.id to PhoneQueue(listOf(entry)))).canFork)
    assertFalse(state.copy(queues = mapOf(chat.id to PhoneQueue(listOf(entry.copy(status = QueueStatus.UNKNOWN))))).canFork)
    val row = Json.parseToJsonElement("""{"id":"run","accountId":"account","isArchived":false,"mode":"chat",
      "providerId":"codex","status":"failed","lastError":"This chat is archived in Codex. Restore it."}""").jsonObject
    assertFalse(requireNotNull(readChat(row, "account", listOf("codex"), null)).canFork)
  }
}
