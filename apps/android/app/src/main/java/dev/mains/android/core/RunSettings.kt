package dev.mains.android.core

import java.util.UUID
import kotlinx.serialization.json.*

private val textKeys = setOf("effortLevel", "modelReasoningEffort", "permissionMode", "sandboxMode",
  "permissionProfile", "mode", "serviceTier", "agent")
private val switches = setOf("thinkingMode", "ultracode", "fastMode", "goalMode", "planMode")
private val ranked = listOf("minimal", "low", "medium", "high", "xhigh", "max")

// Provider records also contain credentials and machine-local options. Never retain or echo those.
internal fun safeConfig(value: JsonElement?) = JsonObject((value as? JsonObject).orEmpty().filter { (k, v) ->
  k in textKeys && v.stringValue() != null || k in switches && (v == JsonPrimitive(true) || v == JsonPrimitive(false))
})

internal data class Tier(val id: String, val name: String)
internal data class Option(
  val id: String, val name: String, val description: String? = null, val default: Boolean = false,
  val levels: List<String> = emptyList(), val fast: Boolean = false, val tiers: List<Tier> = emptyList(),
  val icon: String? = null,
) {
  fun efforts(provider: String): List<String> {
    if (provider == "pi") return levels
    val ordered = ((listOf("none", "default") + ranked).filter { it in levels } + levels)
      .distinct().filterNot { it == "ultracode" }
    return if (provider == "claude_code" && "xhigh" in ordered) ordered + "ultracode" else ordered
  }

  val speeds get() = if (fast && tiers.none { it.id == "fast" }) tiers + Tier("fast", "Fast") else tiers

  companion object {
    fun parse(row: JsonObject): Option? {
      val id = row.string("id")?.takeIf { it.isNotBlank() } ?: return null
      val tiers = (row["serviceTiers"] as? JsonArray).orEmpty().mapNotNull {
        val tier = it as? JsonObject ?: return@mapNotNull null
        val key = tier.string("id") ?: return@mapNotNull null
        Tier(key, tier.string("name") ?: key)
      }
      return Option(id, row.string("displayName") ?: id, row.string("description"), row.flag("isDefault"),
        (row["supportedEffortLevels"] as? JsonArray).orEmpty().mapNotNull { it.stringValue() }
          .filter { it.isNotBlank() }.distinct(), row.flag("supportsFastMode"), tiers.distinctBy { it.id })
    }
  }
}

private fun permissionKey(provider: String) = when (provider) {
  "codex" -> "sandboxMode"
  "cursor", "antigravity" -> "mode"
  "opencode" -> "agent"
  else -> "permissionMode"
}

private fun effortKey(provider: String) = if (provider == "codex") "modelReasoningEffort" else "effortLevel"

internal data class ComposerSettings(val model: String, val config: JsonObject) {
  fun wire() = buildJsonObject { put("model", model); put("config", safeConfig(config)) }
  fun with(key: String, value: JsonPrimitive) = copy(config = JsonObject(config + (key to value)))
  fun goalMode(on: Boolean) = with("goalMode", JsonPrimitive(on)).with("planMode", JsonPrimitive(false))

  fun forMode(provider: String, mode: Mode): ComposerSettings {
    val goal = config.flag("goalMode") && provider == "codex" && mode != Mode.CHAT
    val plan = config.flag("planMode") && provider == "codex" && mode == Mode.CODE && !goal
    if (goal == config.flag("goalMode") && plan == config.flag("planMode")) return this
    return with("goalMode", JsonPrimitive(goal)).with("planMode", JsonPrimitive(plan))
  }

  fun permission(provider: String): String {
    if (provider == "codex") config.string("permissionProfile")?.takeIf { it.isNotEmpty() }?.let { return "profile:" + it }
    return config.string(permissionKey(provider)).orEmpty()
  }

  fun permission(provider: String, id: String): ComposerSettings {
    if (provider != "codex") return with(permissionKey(provider), JsonPrimitive(id))
    if (id.startsWith("profile:")) return with("permissionProfile", JsonPrimitive(id.removePrefix("profile:")))
    return with("permissionProfile", JsonPrimitive("")).with("sandboxMode", JsonPrimitive(id))
  }

  fun effort(provider: String) = if (provider == "claude_code" && config.flag("ultracode")) "ultracode"
    else config.string(effortKey(provider)).orEmpty()

  fun effort(provider: String, id: String): ComposerSettings {
    val ultra = provider == "claude_code" && id == "ultracode"
    val next = with("thinkingMode", JsonPrimitive(id.isNotEmpty())).with("ultracode", JsonPrimitive(ultra))
    return if (ultra) next else next.with(effortKey(provider), JsonPrimitive(id))
  }

  fun select(provider: String, option: Option): ComposerSettings {
    var next = copy(model = option.id)
    val levels = option.efforts(provider)
    val current = effort(provider)
    if (current.isNotEmpty() && current !in levels) {
      when {
        provider == "pi" -> next = next.effort(provider, "")
        current == "ultracode" -> {
          next = next.effort(provider, levels.lastOrNull().orEmpty())
          if (levels.isEmpty()) next = next.with("thinkingMode", JsonPrimitive(config.flag("thinkingMode")))
        }
        levels.isNotEmpty() -> {
          val rank = ranked.indexOf(current).let { if (it < 0) ranked.size else it }
          next = next.effort(provider, levels.minBy { kotlin.math.abs(ranked.indexOf(it).coerceAtLeast(0) - rank) })
        }
      }
    }
    val stored = config.string("serviceTier").orEmpty()
    if (provider == "codex" && stored.isNotEmpty() && stored != "default") {
      val ids = option.speeds.map { it.id }
      val tier = if (stored == "priority" && "fast" in ids) "fast" else stored
      next = next.with("serviceTier", JsonPrimitive(if (tier in ids) tier else "default"))
    }
    return next
  }

  companion object {
    fun parse(value: JsonElement?): ComposerSettings? {
      val row = value as? JsonObject ?: return null
      if (row["config"] !is JsonObject) return null
      return ComposerSettings(row.string("model") ?: return null, safeConfig(row["config"]))
    }

    fun defaults(provider: String, model: String?, config: JsonObject? = null, existing: Boolean = false): ComposerSettings {
      val permission = when (provider) {
        "claude_code", "antigravity" -> "auto"
        "codex" -> "workspace-write"
        "cursor" -> "agent"
        "opencode" -> "build"
        "pi" -> "full-access"
        else -> "default"
      }
      return ComposerSettings(model.orEmpty(), buildJsonObject {
        for (key in switches) put(key, false)
        put("thinkingMode", provider == "codex" && !config?.string("modelReasoningEffort").isNullOrEmpty())
        for (key in listOf("effortLevel", "modelReasoningEffort", "serviceTier")) put(key, "")
        put(permissionKey(provider), permission)
        if (provider == "codex") put("permissionProfile", "")
        safeConfig(config).forEach { (k, v) -> if (existing || k != "goalMode" && k != "planMode") put(k, v) }
      })
    }
  }
}

internal data class PermissionOption(val id: String, val kind: String = id, val detail: String? = null, val enabled: Boolean = true)

internal fun permissions(provider: String, current: String, policy: JsonObject?): List<PermissionOption> {
  if (provider != "codex") return when (provider) {
    "claude_code" -> listOf("default", "auto", "acceptEdits", "plan", "bypassPermissions", "dontAsk")
    "cursor" -> listOf("ask", "agent", "plan")
    "antigravity" -> listOf("default", "accept-edits", "auto", "plan").filter { mode ->
      (policy?.get("modes") as? JsonArray).orEmpty().any { it.stringValue() == mode }
    }
    "opencode" -> listOf("build", "plan")
    "pi" -> listOf("default", "full-access")
    else -> emptyList()
  }.map { PermissionOption(it) }

  val aliases = mapOf("read-only" to ":read-only", "workspace-write" to ":workspace",
    "danger-full-access" to ":danger-full-access")
  val profiles = (policy?.get("profiles") as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
    .mapNotNull { p -> p.string("id")?.takeIf { it.isNotBlank() }?.let { it to p } }.toMap()
  val modes = policy?.get("allowedSandboxModes")
  val named = policy?.flag("requiresNamedProfile") == true
  fun allowed(p: JsonObject?) = policy?.flag("profilesSupported") == true && p?.flag("allowed") == true
  return aliases.map { (sandbox, alias) ->
    val profile = profiles[alias]
    val native = "profile:" + alias
    val blocked = policy == null || named || modes != null && modes != JsonNull &&
      (modes as? JsonArray).orEmpty().none { it.stringValue() == sandbox }
    val useProfile = profile != null && (allowed(profile) && (current == native || blocked) || blocked && (current == native || named))
    if (useProfile) PermissionOption(native, sandbox, profile?.string("description"), allowed(profile))
    else PermissionOption(sandbox, enabled = !blocked)
  } + profiles.filterKeys { it !in aliases.values }.map { (id, p) ->
    PermissionOption("profile:" + id, "profile", p.string("description"), allowed(p))
  }
}

internal fun Chat.targetGuard() = buildJsonObject { put("providerId", provider); put("spaceId", spaceId) }
internal fun Chat.sameTarget(other: Chat?) = other != null && id == other.id && provider == other.provider && spaceId == other.spaceId

internal class SettingsChange(val chat: Chat, val settings: ComposerSettings, guarded: Boolean) {
  val id: String = UUID.randomUUID().toString()
  val args = buildJsonArray {
    add(chat.id)
    add(settings.wire())
    if (guarded) add(chat.targetGuard())
  }
}
