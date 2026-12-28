package dev.mains.android.core

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ElicitationTest {
  private fun request(kind: String, body: JsonObjectBuilder.() -> Unit) = requireNotNull(ToolApproval.parse(buildJsonObject {
    put("requestId", "q")
    put("runId", "test")
    put("toolName", "Input")
    put("kind", kind)
    put("approvalToken", "incarnation")
    put("expiresAt", 4102444800000L)
    body()
  }))
  private fun json(source: String) = Json.parseToJsonElement(source).jsonObject

  @Test fun optionsAndTypedResponsesAreExclusive() {
    val q = request("ask_user") {
      put("question", "Where?")
      put("multiSelect", true)
      put("isOther", true)
      put("isSecret", true)
      putJsonArray("options") {
        addJsonObject { put("label", "A"); put("description", "First") }
        addJsonObject { put("label", "B") }
      }
    }
    val prompt = q.prompt as Prompt.Question
    assertTrue(prompt.secret)
    assertEquals("First", prompt.options.first().description)
    assertFalse(q.allowsSession("codex"))
    val input = q.command(Answer(listOf("A", "B"), ""))!!.args.single().jsonObject
    assertEquals("A, B", input.string("answer"))
    assertTrue(input.flag("approved"))
    assertEquals("incarnation", input.string("approvalToken"))
    assertEquals("custom", q.command(Answer(emptyList(), " custom "))!!.args.single().jsonObject.string("answer"))
    val one = q.copy(prompt = prompt.copy(multiple = false, other = false))
    assertNull(one.command(Answer(listOf("A", "B"), "")))
    assertNull(one.command(Answer(emptyList(), "custom")))
    for (bad in listOf(Decision.SESSION, Decision.ONCE, CancelForm, OpenedLink,
      Answer(listOf("C"), ""), Answer(listOf("B", "B"), ""), Answer(listOf("A"), "x"),
      Answer(emptyList(), "  "), Answer(emptyList(), "ü".repeat(70_000)))) assertNull(q.command(bad))
    assertFalse(q.command(Decision.DENY)!!.args.single().jsonObject.flag("approved"))
  }

  private val schema = json("""
    {"type":"object","required":["name","count","access"],
      "properties":{
        "name":{"type":"string","minLength":2,"maxLength":6},
        "count":{"type":"integer","minimum":1,"maximum":4,"default":2},
        "tags":{"type":"array","minItems":1,"maxItems":2,"items":{"type":"string",
          "anyOf":[{"const":"red","title":"Ruby"},{"const":"blue"},{"const":"green"}]}},
        "access":{"type":"string","oneOf":[{"const":"r","title":"Reader"},{"const":"w","title":"Writer"}]},
        "enabled":{"type":"boolean","default":true},
        "date":{"type":"string","format":"date"},
        "start":{"type":"string","format":"date-time"},
        "url":{"type":"string","format":"uri"},
        "email":{"type":"string","format":"email"},
        "api_key":{"type":"string","pattern":"^[A-Z]{2}$"}
      }}
  """)

  @Test fun typedValuesDefaultsAndSchemaValidation() {
    val form = parseForm(schema)
    assertTrue(form.unsupported.isEmpty())
    assertTrue(form.fields.single { it.name == "api_key" }.secret)
    assertEquals("Reader", form.fields.single { it.name == "access" }.choices.first().label)
    assertEquals("Ruby", form.fields.single { it.name == "tags" }.choices.first().label)
    val invalid = form.build(form.defaults + json("""{"count":"1.5","access":"Reader","name":"😀","date":"2026-02-29",
      "email":"test","start":"2025-01-02","url":"bad","tags":["red","red"],"api_key":"no"}"""))
    assertNull(invalid.answer)
    assertEquals(setOf("count","access","name","date","email","start","url","tags","api_key"), invalid.errors.keys)
    val valid = form.defaults + json("""{"name":"  😀A ","access":"r","tags":["blue"],"date":"2024-02-29",
      "start":"2024-03-01T12:20:00+03:00","api_key":"AB","url":"https://example.org","email":"a@example.org"}""")
    val built = json(requireNotNull(form.build(valid).answer))
    assertEquals(JsonPrimitive(2), built["count"])
    assertEquals("😀A", built.string("name"))
    assertTrue(built.flag("enabled"))
    for (raw in listOf("0","5","NaN","Infinity","1.25")) assertNull(form.build(valid + ("count" to JsonPrimitive(raw))).answer)
    assertNull(form.build(valid + ("extra" to JsonPrimitive("forbidden"))).answer)
    for (tags in listOf("[]","[\"x\"]","[\"red\",\"blue\",\"green\"]"))
      assertNull(form.build(valid + ("tags" to Json.parseToJsonElement(tags))).answer)
  }

  @Test fun unsupportedSchemasNeverProducePartialReplies() {
    for (s in listOf("""{"properties":{"obj":{"type":"object"}}}""",
      """{"required":["absent"]}""","""{"properties":{"x":{"type":"array","items":{"type":"string"}}}}""",
      """{"type":"array"}""","""{"properties":{"x":{"type":"string","enum":[3]}}}""")) {
      val form = parseForm(json(s))
      assertTrue(form.unsupported.isNotEmpty())
      assertNull(form.build(emptyMap()).answer)
    }
  }

  @Test fun formSubmissionCancellationDeclineAndLinkAreDistinct() {
    val form = request("elicitation") {
      put("elicitationMode", "form")
      put("requestedSchema", json("""{"properties":{"food":{"type":"string","enum":["t"],"enumNames":["Tea"]}}}"""))
    }
    val answer = form.command(SubmitForm(mapOf("food" to JsonPrimitive("t"))))!!.args.single().jsonObject
    assertEquals("""{"food":"t"}""", answer.string("answer"))
    assertTrue(answer.flag("approved"))
    val cancel = form.command(CancelForm)!!.args.single().jsonObject
    assertFalse(cancel.flag("approved"))
    assertEquals("cancel", cancel.string("answer"))
    assertNull(form.command(Decision.DENY)!!.args.single().jsonObject["answer"])
    assertNull(form.command(Decision.ONCE))
    fun link(url: String) = request("elicitation") { put("elicitationMode", "url"); put("url", url) }
    for (url in listOf("file:///data", "javascript:alert(1)", "https://a:b@example.org"))
      assertNull(link(url).command(OpenedLink))
    assertTrue(link("https://example.org").command(OpenedLink)!!.args.single().jsonObject.flag("approved"))
  }

  @Test fun secretQuestionAndFormEvidenceStaysOutOfToolInspector() {
    val row = json("""{"id":51,"toolName":"AskUserQuestion","status":"done","output":{"answer":"hidden"},"error":"hidden"}""")
    for (input in listOf(json("""{"isSecret":true}"""), json("""{"questions":[{"isSecret":true}]}"""),
      json("""{"requestedSchema":{"properties":{"token":{"type":"string","default":"hidden"}}}}"""))) {
      val call = toolCall(JsonObject(row + ("input" to input)))
      assertEquals(ToolCall(51, "AskUserQuestion", "done"), call)
    }
  }
}
