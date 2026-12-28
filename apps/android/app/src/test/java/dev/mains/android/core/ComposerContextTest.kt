package dev.mains.android.core

import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class ComposerContextTest {
  private val skills = Json.parseToJsonElement("""{"skills":[null,{"name":""},{"name":false},{"name":" "},
    {"name":"hidden","userInvokable":false},{"name":"hidden"},
    {"name":"review","displayName":"Code review","path":"/private/demo","shortDescription":"Look for bugs",
     "source":"project","userInvokable":true,"secret":"redacted"},{"name":"review"},
    {"name":"git","displayName":"GitHub","scope":"plugin"},{"name":"calendar","scope":"mac_app"}]}""").contextItems()
  private val commands = Json.parseToJsonElement("""[{"name":"hide","userFacing":false},
    {"name":"compact","argumentHint":"[focus]"},{"name":"compact"}]""").contextItems(commands = true)
  private val scope = ContextScope("codex", null, null)

  @Test fun catalogueFiltersBeforeDisplayAndWhitelistsContextFields() {
    assertEquals(listOf("review", "git", "calendar"), skills.map { it.name })
    assertEquals(listOf("compact"), commands.map { it.name })
    assertEquals("project", skills.first().wire.string("scope"))
    assertEquals(setOf("name", "scope", "displayName", "path", "shortDescription"), skills.first().wire.keys)
    assertEquals("[focus]", commands.first().hint)
    val menu = ContextCatalogue(skills, commands)
    assertEquals(ContextGroup.PLUGIN, menu.groups('@', "").keys.first())
    assertEquals(ContextGroup.COMMAND, menu.groups('/', "").keys.first())
    assertEquals(ContextGroup.SKILL, menu.groups('$', "").keys.first())
    assertEquals(listOf(ContextGroup.SKILL), menu.groups('@', "BUGS").keys.toList())
    assertEquals(listOf(ContextGroup.PLUGIN), menu.groups(null, "").keys.toList())
    assertTrue(menu.groups('$', "compact").isEmpty())
    assertEquals(listOf(ContextGroup.APP), menu.groups('@', "Calendar").keys.toList())
  }

  @Test fun triggersMatchOnlyAtWordBoundariesAndUseTheCaret() {
    for (value in listOf("name@host", "https://path", "cost\$5", "@query ", "no")) {
      assertNull(DraftText(value).trigger(value.length))
    }
    val draft = DraftText("😀\n@gi tail")
    val trigger = draft.trigger(6)!!
    assertEquals(ContextTrigger(3, 6, '@', "gi"), trigger)
    val added = draft.insert(skills[1], trigger.start, trigger.end, scope)
    assertEquals("😀\n\$git tail", added.input.canonical())
    assertEquals("tail", added.input.text.substring(added.caret))
    assertNull(added.input.trigger(added.caret))
    val command = DraftText("/c").insert(commands.single(), 0, 2, scope)
    assertEquals("/compact ", command.input.text)
    assertTrue(command.input.skills.isEmpty())
    assertNull(command.input.scope)
  }

  @Test fun editingExpandsPartialDeletesAndRebasesAdjacentUnicodeMentions() {
    val one = DraftText("😀 ").insert(skills.first(), 3, 3, scope)
    val two = one.input.insert(skills[1], one.caret, one.caret, scope).input
    assertEquals("😀 \$review \$git", two.canonical())
    val prefix = two.edit("hi " + two.text, 3).input
    assertEquals("hi 😀 \$review \$git", prefix.canonical())
    val end = prefix.mentions.first().end
    val deleted = prefix.edit(prefix.text.removeRange(end - 1, end), end - 1)
    assertEquals(listOf("git"), deleted.input.skills.map { it.name })
    assertEquals("hi 😀  \$git", deleted.input.canonical())
    assertEquals("hi 😀 ".length, deleted.caret)
    val replaced = two.edit("😀 New text ", "😀 New text".length)
    assertTrue(replaced.input.skills.isEmpty())
    assertEquals("😀 New text", replaced.input.canonical())
    assertTrue(DraftText(two.text).skills.isEmpty())
    assertTrue(DraftText("\$review").skills.isEmpty())
  }

  @Test fun scopeChangeDropsOnlySelectionsAndPreservesText() {
    val selected = DraftText("  before ").insert(skills.first(), 9, 9, scope).input
    val input = selected.edit(selected.text + "after").input
    assertSame(input, input.forScope(scope))
    for (other in listOf(scope.copy(provider = "claude_code"), scope.copy(workspace = "a"), scope.copy(root = "/repo"))) {
      assertEquals(DraftText("  before after"), input.forScope(other))
    }
    assertEquals("[\"codex\",\"/repo\"]", scope.copy(workspace = "id", root = "/repo").args.toString())
    assertEquals("[\"codex\"]", scope.args.toString())
  }

  @Test fun canonicalMentionsAreDeduplicatedAndBoundToEveryDelivery() {
    val one = DraftText().insert(skills.first(), 0, 0, scope)
    val twice = one.input.insert(skills.first(), one.caret, one.caret, scope).input
    val chat = Chat("1", "test", "codex", Mode.CHAT, "studio")
    val space = Space("studio", "Studio", "codex", Mode.CHAT, null)
    val directory = Directory("a", spaces = listOf(space), chats = listOf(chat))
    val active = chat.copy(status = "running")
    val text = twice.canonical()
    assertEquals("\$review \$review", text)
    val start = Command.start(directory, Destination(space, Mode.CHAT), text, skills = twice.skills)
    val reply = Command.reply(directory, chat, text, skills = twice.skills)
    val steer = Command.reply(directory.copy(chats = listOf(active)), active, text, inputId = "one",
      steer = true, skills = twice.skills)
    for (command in listOf(start, reply, steer)) {
      val payload = command.args.single().jsonObject
      assertEquals(text, payload.string(if (command === start) "goal" else "message"))
      assertEquals(skills.first().wire, payload.getValue("contextSkills").jsonArray.single())
      assertNull(command.skills.single().wire.string("path"))
    }
    assertNull(Command.reply(directory, chat, text).args.single().jsonObject["contextSkills"])
    assertEquals(steer.args.single().jsonObject["contextSkills"],
      steer.statusArgs().single().jsonObject["input"]!!.jsonObject["contextSkills"])
  }

  @Test fun historyRequiresRecordedMetadataAndNeverCachesPaths() {
    val chat = Chat("one", "one", "codex", Mode.CHAT, "studio")
    val prompt = messages(buildJsonArray {
      addJsonObject {
        put("runId", chat.id); put("kind", "user-prompt"); put("content", "\$review \$reviewer \$review!")
        putJsonObject("metadata") { put("skills", JsonArray(skills.map { it.wire })) }
      }
    }, chat.id).single()
    assertEquals("✦ Code review \$reviewer ✦ Code review!", prompt.displayPrompt().text)
    assertNull(prompt.skills.first().wire["path"])
    assertTrue(prompt.copy(skills = emptyList()).displayPrompt().mentions.isEmpty())
    val saved = SavedChats("a", listOf(chat)).remember(chat.id, listOf(prompt))
    assertTrue(saved.windows.getValue(chat.id).single().skills.isEmpty())
    assertFalse(saved.encode().toString().contains("/private"))
  }

  @Test fun lazyReadsRetainSuccessfulSourcesAndIgnoreForeignOrStaleResults() = runBlocking {
    withTimeout(5_000) {
      var calls = 0
      var fail = false
      var gate: CompletableDeferred<Unit>? = null
      val server = object : Backend by DemoBackend(this, text = { it.toString() }) {
        override val events = kotlinx.coroutines.channels.Channel<Push>(8)
        override suspend fun contexts(scope: ContextScope, commands: Boolean): List<ContextItem> {
          calls++
          gate?.await()
          if (!commands && fail) throw Refused()
          return if (commands) this@ComposerContextTest.commands else skills
        }
      }
      val session = ChatSession(this, "test") { server }
      try {
        session.start()
        val home = session.state.first { it.online }
        assertEquals(0, calls)
        val all = session.loadContext(home)
        assertFalse(all.failed)
        fail = true
        val partial = session.loadContext(home)
        assertTrue(partial.failed)
        assertEquals(all.skills, partial.skills)
        assertEquals(all.commands, partial.commands)
        server.events.let { events ->
          events.send(Push("providers:skillsUpdated",
            buildJsonObject { put("providerId", "other") }))
          events.send(Push("providers:skillsUpdated", buildJsonObject { put("providerId", home.provider) }))
        }
        val fresh = session.state.first { it.contextRevision > home.contextRevision }
        assertEquals(home.contextRevision + 1, fresh.contextRevision)
        gate = CompletableDeferred()
        val pending = async { runCatching { session.loadContext(fresh) } }
        while (calls < 6) yield()
        session.target(Destination(home.directory.spaces.last(), Mode.CHAT))
        gate.complete(Unit)
        assertTrue(pending.await().exceptionOrNull() is Disconnected)
        assertTrue(session.loadContext(session.state.value).skills.isEmpty())
      } finally { session.dispose() }
    }
  }

  @Test fun queuedEditAndSteerPreserveMetadataAndRestoreTheOtherDraft() = runBlocking {
    withTimeout(4_000) {
      val sent = CompletableDeferred<Command>()
      val server = object : Backend by DemoBackend(this, text = { it.toString() }) {
        override suspend fun perform(command: Command): String {
          sent.complete(command)
          return command.chat!!.id
        }
      }
      val session = ChatSession(this, "test", demo = true) { server }
      try {
        session.start()
        session.select(session.state.first { it.online }.directory.chats.first { it.active && it.provider == "codex" })
        val open = session.state.first { it.historyReady }
        val input = DraftText().insert(skills.first(), 0, 0, open.contextScope!!).input
        session.edit(input)
        session.send()
        val id = session.state.value.queue!!.rows.single().id
        session.edit("normal")
        session.editQueued(id)
        assertEquals(input, session.state.value.input)
        session.send()
        assertEquals("normal", session.state.value.draft)
        session.steer(id)
        val command = sent.await()
        assertTrue(command.steering)
        assertEquals("\$review", command.text)
        assertEquals("review", command.skills.single().name)
      } finally { session.dispose() }
    }
  }

  @Test fun iosHostDiscoversProjectContextAndEchoesOnlyTheSelectedSkill() {
    assumeTrue(System.getenv("MAINS_IOS_FIXTURE") == "1")
    runBlocking {
      val computer = Computer("http://127.0.0.1:18792".toHttpUrl(), "ios-fixture", "Test Mac", "fixture-device-token")
      MainsClient().connect(computer).use { server ->
        val directory = server.directory(null)
        val space = directory.spaces.first { it.provider == "codex" }
        val project = ContextScope(space.provider, "repo", "/tmp/project")
        val skill = server.contexts(project, false).single()
        assertEquals("project", skill.wire.string("scope"))
        assertEquals("/tmp/project/.agents/skills/review/SKILL.md", skill.wire.string("path"))
        assertEquals("/review", server.contexts(project, true).single().title)
        val home = server.contexts(scope, false).single()
        assertEquals("user", home.wire.string("scope"))
        val command = Command.start(directory, Destination(space, Mode.CHAT), home.token, skills = listOf(home))
        val id = server.perform(command)
        val prompt = server.history(id).first { it.fromUser }
        assertEquals(home.token, prompt.text)
        assertEquals("✦ Fixture review", prompt.displayPrompt().text)
      }
    }
  }
}
