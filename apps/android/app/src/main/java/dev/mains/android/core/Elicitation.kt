package dev.mains.android.core

import com.google.re2j.Pattern
import dev.mains.android.R
import java.net.URI
import java.time.LocalDate
import java.time.OffsetDateTime
import kotlinx.serialization.json.*

internal fun JsonElement?.stringValue() = (this as? JsonPrimitive)?.takeIf { it.isString }?.content
internal fun JsonObject.number(name: String) = (get(name) as? JsonPrimitive)
  ?.takeUnless { it.isString }?.doubleOrNull?.takeIf { it.isFinite() }
internal fun JsonObject.positiveId(name: String) = (get(name) as? JsonPrimitive)
  ?.takeUnless { it.isString }?.longOrNull?.takeIf { it in 1..9007199254740991L }

internal data class Choice(val value: String, val label: String = value, val description: String? = null)
internal sealed interface Prompt {
  data object Tool : Prompt
  data class Question(val options: List<Choice>, val multiple: Boolean, val other: Boolean, val secret: Boolean) : Prompt
  data class Link(val url: String?) : Prompt
  data class Form(val fields: List<FormField>, val unsupported: List<String>) : Prompt {
    val defaults get() = fields.mapNotNull { field -> field.initial?.let { field.name to it } }.toMap()

    // Convert only schema fields. Numbers stay editable as text until submission.
    fun build(draft: Map<String, JsonElement>): FormResult {
      if (unsupported.isNotEmpty() || draft.keys.any { name -> fields.none { it.name == name } })
        return FormResult(error = R.string.form_unsupported)
      val errors = mutableMapOf<String, FieldError>()
      val values = buildJsonObject {
        for (field in fields) {
          val value = field.normalize(draft[field.name])
          val error = field.validate(value)
          if (error != null) errors[field.name] = error
          else if (value != null) put(field.name, value)
        }
      }
      if (errors.isNotEmpty()) return FormResult(errors = errors)
      val answer = values.toString()
      return if (answer.toByteArray().size > MAX_ANSWER) FormResult(error = R.string.answer_too_long)
      else FormResult(answer)
    }
  }
}

internal const val MAX_ANSWER = 128 * 1024
internal data class FormResult(val answer: String? = null, val errors: Map<String, FieldError> = emptyMap(), val error: Int? = null)
internal data class FieldError(val message: Int, val bound: String = "")
internal enum class FieldType { TEXT, NUMBER, BOOLEAN, CHOICE, MULTIPLE }

private val secretName = Regex("password|secret|token|api[-_]?key|credential", RegexOption.IGNORE_CASE)
private val email = Regex("""[^\s@]+@[^\s@]+\.[^\s@]+""")
private val date = Regex("""\d{4}-\d{2}-\d{2}""")
private val dateTime = Regex("""\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})""")

internal data class FormField(
  val name: String, val type: FieldType, val schema: JsonObject, val required: Boolean, val choices: List<Choice>,
) {
  val label = schema.string("title")?.takeUnless { it.isBlank() } ?: name
  val description = schema.string("description")
  val format = schema.string("format")
  val secret = type == FieldType.TEXT && (format == "password" || schema.flag("writeOnly") || secretName.containsMatchIn(name))
  val initial = schema["default"]?.takeIf { it != JsonNull }?.let {
    if (type == FieldType.NUMBER && it is JsonPrimitive) JsonPrimitive(it.content) else it
  }

  fun normalize(value: JsonElement?): JsonElement? = when (type) {
    FieldType.BOOLEAN -> value ?: JsonPrimitive(false)
    FieldType.MULTIPLE -> value ?: JsonArray(emptyList())
    FieldType.NUMBER -> {
      val text = value.stringValue()?.trim()
      when {
        text == null -> value
        text.isEmpty() -> null
        else -> text.toLongOrNull()?.let(::JsonPrimitive) ?: text.toDoubleOrNull()?.takeIf(Double::isFinite)
          ?.let(::JsonPrimitive) ?: value
      }
    }
    FieldType.CHOICE, FieldType.TEXT -> {
      val raw = value.stringValue()
      val result = if (type == FieldType.CHOICE) raw else raw?.trim()
      if (result == null) value else result.takeIf { it.isNotEmpty() }?.let(::JsonPrimitive)
    }
  }

  fun validate(value: JsonElement?): FieldError? {
    if (value == null) return if (required) FieldError(R.string.field_required) else null
    fun bound(key: String, message: Int) = FieldError(message, schema.getValue(key).toString())
    fun below(n: Double, key: String) = schema.number(key)?.let { n < it } == true
    fun above(n: Double, key: String) = schema.number(key)?.let { n > it } == true
    val invalid = FieldError(R.string.field_invalid)
    when (type) {
      FieldType.BOOLEAN -> if (value != JsonPrimitive(true) && value != JsonPrimitive(false)) return invalid
      FieldType.NUMBER -> {
        val n = (value as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull?.takeIf(Double::isFinite)
          ?: return FieldError(R.string.field_number)
        if (schema.string("type") == "integer" && n % 1 != 0.0) return FieldError(R.string.field_integer)
        if (below(n, "minimum")) return bound("minimum", R.string.field_min)
        if (above(n, "maximum")) return bound("maximum", R.string.field_max)
      }
      FieldType.MULTIPLE -> {
        val selected = value as? JsonArray ?: return invalid
        if (selected.distinct().size != selected.size || selected.any { item -> choices.none { it.value == item.stringValue() } })
          return invalid
        if (below(selected.size.toDouble(), "minItems")) return bound("minItems", R.string.field_min_items)
        if (above(selected.size.toDouble(), "maxItems")) return bound("maxItems", R.string.field_max_items)
      }
      FieldType.CHOICE, FieldType.TEXT -> {
        val text = value.stringValue() ?: return invalid
        if (required && text.isBlank()) return FieldError(R.string.field_required)
        if (type == FieldType.CHOICE && choices.none { it.value == text }) return invalid
        val length = text.codePointCount(0, text.length).toDouble()
        if (below(length, "minLength")) return bound("minLength", R.string.field_min_length)
        if (above(length, "maxLength")) return bound("maxLength", R.string.field_max_length)
        schema.string("pattern")?.let {
          // Provider-supplied expressions must not backtrack on the UI thread.
          val regex = runCatching { Pattern.compile(it) }.getOrNull() ?: return FieldError(R.string.form_unsupported)
          if (!regex.matcher(text).find()) return invalid
        }
        when (format) {
          "email" -> if (!email.matches(text)) return FieldError(R.string.field_email)
          "uri" -> if (!runCatching { URI(text).isAbsolute }.getOrDefault(false)) return FieldError(R.string.field_url)
          "date" -> if (!date.matches(text) || runCatching { LocalDate.parse(text) }.isFailure) return FieldError(R.string.field_date)
          "date-time" -> if (!dateTime.matches(text) || runCatching { OffsetDateTime.parse(text) }.isFailure)
            return FieldError(R.string.field_time)
        }
      }
    }
    return null
  }
}

private fun choices(node: JsonObject, titled: String): List<Choice>? {
  val values = node["enum"] as? JsonArray
  val names = node["enumNames"] as? JsonArray
  if (!values.isNullOrEmpty()) return values.mapIndexed { i, item ->
    val value = item.stringValue() ?: return null
    Choice(value, names?.getOrNull(i).stringValue() ?: value)
  }
  val list = node[titled] as? JsonArray ?: return null
  return list.takeIf { it.isNotEmpty() }?.map {
    val entry = it as? JsonObject ?: return null
    val value = entry.string("const") ?: return null
    Choice(value, entry.string("title") ?: value)
  }
}

internal fun parseForm(raw: JsonElement?): Prompt.Form {
  val invalid = Prompt.Form(emptyList(), listOf("schema"))
  val schema = raw as? JsonObject ?: return invalid
  if ("type" in schema && schema.string("type") != "object") return invalid
  val properties = schema["properties"] as? JsonObject ?: if ("properties" in schema) return invalid else JsonObject(emptyMap())
  val required = (schema["required"] as? JsonArray)?.map { it.stringValue() ?: return invalid }?.toSet()
    ?: if ("required" in schema) return invalid else emptySet()
  val unsupported = (required - properties.keys).toMutableList()
  val fields = mutableListOf<FormField>()
  for ((name, value) in properties) {
    val node = value as? JsonObject
    if (node == null) { unsupported.add(name); continue }
    val type = node.string("type")
    val options = if (type == "array") (node["items"] as? JsonObject)?.let { choices(it, "anyOf") }
      else choices(node, "oneOf")
    val kind = when (type) {
      "array" -> if (options != null) FieldType.MULTIPLE else null
      "string" -> if (options != null) FieldType.CHOICE else FieldType.TEXT
      "number", "integer" -> FieldType.NUMBER
      "boolean" -> FieldType.BOOLEAN
      else -> null
    }
    if (kind == null || (("enum" in node || "oneOf" in node) && kind != FieldType.CHOICE)) {
      unsupported.add(node.string("title") ?: name)
    } else fields.add(FormField(name, kind, node, name in required, options.orEmpty()))
  }
  return Prompt.Form(fields, unsupported)
}
