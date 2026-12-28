package dev.mains.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.mains.android.R
import dev.mains.android.core.*
import kotlinx.serialization.json.JsonPrimitive

internal fun List<Option>.model(id: String) = find { it.id == id } ?:
  if (id.isBlank()) find { it.default } ?: firstOrNull() else null

@Composable
private fun level(id: String) = when (id) {
  "", "default" -> stringResource(R.string.default_model)
  "none" -> stringResource(R.string.level_none)
  "off" -> stringResource(R.string.level_off)
  "minimal" -> stringResource(R.string.level_minimal)
  "low" -> stringResource(R.string.level_low)
  "medium" -> stringResource(R.string.level_medium)
  "high" -> stringResource(R.string.level_high)
  "xhigh" -> stringResource(R.string.level_xhigh)
  "max" -> stringResource(R.string.level_max)
  "ultracode" -> "Ultracode"
  else -> id
}

@Composable
private fun permissionLabels(option: PermissionOption, provider: String): Pair<String, String?> {
  val (title, hint) = when (option.kind) {
    "read-only" -> R.string.access_read to R.string.access_read_hint
    "workspace-write" -> R.string.access_auto to R.string.access_workspace
    "danger-full-access", "full-access" -> R.string.access_full to R.string.access_risk
    "ask", "default" -> R.string.access_ask to R.string.access_ask_hint
    "auto" -> R.string.access_auto to if (provider == "claude_code") R.string.access_claude else R.string.access_auto_hint
    "acceptEdits", "accept-edits" -> R.string.access_edits to R.string.access_workspace
    "plan" -> R.string.plan_title to R.string.access_plan_hint
    "bypassPermissions" -> R.string.access_bypass to R.string.access_risk
    "dontAsk" -> R.string.access_deny to R.string.access_deny_hint
    "agent" -> R.string.access_agent to R.string.access_agent_hint
    "build" -> R.string.access_build to R.string.access_build_hint
    else -> return option.id.removePrefix("profile:") to option.detail
  }
  return stringResource(title) to (option.detail ?: stringResource(hint))
}

@Composable
private fun SettingLabel(label: Int) {
  Text(stringResource(label), Modifier.padding(top = 10.dp), style = MaterialTheme.typography.titleSmall,
    color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
private fun SelectedRow(title: String, hint: String?, selected: Boolean, enabled: Boolean = true,
                        caution: Boolean = false, onSelect: () -> Unit) {
  val colors = MaterialTheme.colorScheme
  val tint = when {
    !enabled -> colors.onSurfaceVariant.copy(alpha = .7f)
    caution -> colors.error
    selected -> colors.primary
    else -> colors.onSurface
  }
  Surface(shape = RoundedCornerShape(16.dp), color = if (selected) colors.primaryContainer else colors.surfaceContainerLow) {
    Row(Modifier.fillMaxWidth().selectable(selected, enabled = enabled, role = Role.RadioButton, onClick = onSelect)
      .heightIn(min = 54.dp).padding(horizontal = 15.dp, vertical = 11.dp),
      verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(title, color = tint, fontWeight = FontWeight.SemiBold)
        if (!hint.isNullOrBlank()) Text(hint, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
      }
      if (selected) Glyph(R.drawable.ic_check, size = 19, color = tint)
    }
  }
}

@Composable
private fun SwitchRow(label: Int, value: Boolean, onChange: (Boolean) -> Unit) {
  Row(Modifier.fillMaxWidth().toggleable(value, role = Role.Switch, onValueChange = onChange)
    .heightIn(min = 51.dp).padding(horizontal = 2.dp), verticalAlignment = Alignment.CenterVertically) {
    Text(stringResource(label), Modifier.weight(1f))
    Switch(value, onCheckedChange = null)
  }
}

@Composable
private fun ChoiceChips(label: Int, values: List<Tier>, current: String, onSelect: (String) -> Unit) {
  SettingLabel(label)
  FlowRow(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
    for ((id, name) in values) FilterChip(current == id, onClick = { onSelect(id) }, label = { Text(name) },
      shape = RoundedCornerShape(14.dp),
      colors = FilterChipDefaults.filterChipColors(selectedContainerColor = MaterialTheme.colorScheme.primary,
        selectedLabelColor = MaterialTheme.colorScheme.onPrimary))
  }
}

@Composable
private fun ModelControls(provider: String, model: Option, value: ComposerSettings, update: (ComposerSettings) -> Unit) {
  val levels = model.efforts(provider)
  val effort = value.effort(provider)
  if (levels.isEmpty() && provider == "claude_code") {
    SwitchRow(R.string.settings_thinking, value.config.flag("thinkingMode")) {
      update(value.with("thinkingMode", JsonPrimitive(it)))
    }
  } else if (levels.isNotEmpty() && !(provider == "codex" && levels.size == 1)) {
    val choices = when {
      provider == "codex" || provider == "opencode" && "default" in levels -> levels
      provider == "opencode" && levels.first() == "none" -> listOf("none", "") + levels.drop(1)
      else -> listOf("") + levels
    }
    val items = choices.map {
      Tier(it, if (it.isEmpty() && provider !in setOf("opencode", "pi")) level("off") else level(it))
    }
    val active = when {
      effort == "ultracode" && effort !in levels -> levels.last()
      effort.isEmpty() && "default" in levels -> "default"
      else -> effort
    }
    ChoiceChips(R.string.settings_effort, items, active) { update(value.effort(provider, it)) }
  }
  val speeds = (if (provider == "codex") model.speeds else model.tiers)
    .filterNot { it.id.isEmpty() || it.id == "default" || it.id == "priority" && model.tiers.any { t -> t.id == "fast" } }
  if (speeds.isNotEmpty()) {
    val stored = value.config.string("serviceTier")
    val active = if (stored == "priority" && speeds.any { it.id == "fast" }) "fast" else stored
    val options = listOf(Tier("default", stringResource(R.string.default_model))) +
      speeds.map { if (it.id == "fast") Tier(it.id, stringResource(R.string.settings_fast)) else it }
    ChoiceChips(R.string.settings_speed, options, active?.takeIf { key -> speeds.any { it.id == key } } ?: "default") {
      update(value.with("serviceTier", JsonPrimitive(it)))
    }
  } else if (model.fast) SwitchRow(R.string.settings_fast, value.config.flag("fastMode")) {
    update(value.with("fastMode", JsonPrimitive(it)))
  }
}

@Composable
private fun ColumnScope.Models(state: ChatState, model: String, choose: (Option) -> Unit) {
  var search by remember { mutableStateOf("") }
  val results = remember(state.models, search) {
    state.models.filter { it.id.contains(search.trim(), true) || it.name.contains(search.trim(), true) }
  }
  OutlinedTextField(search, { search = it }, Modifier.fillMaxWidth(), singleLine = true,
    leadingIcon = { Glyph(R.drawable.ic_search, size = 20) }, shape = RoundedCornerShape(20.dp),
    placeholder = { Text(stringResource(R.string.settings_search)) })
  LazyColumn(Modifier.weight(1f, fill = false), verticalArrangement = Arrangement.spacedBy(7.dp),
    contentPadding = PaddingValues(vertical = 14.dp)) {
    if (search.isBlank()) item {
      SelectedRow(stringResource(R.string.default_model), state.models.model("")?.name, model.isEmpty()) { choose(Option("", "")) }
    }
    if (model.isNotEmpty() && state.models.none { it.id == model } && model.contains(search.trim(), true)) item {
      SelectedRow(model, stringResource(R.string.settings_saved), selected = true, enabled = false) {}
    }
    if (results.isEmpty()) item { Text(stringResource(R.string.settings_empty), Modifier.padding(10.dp)) }
    items(results, key = { it.id }) { option ->
      val hint = listOfNotNull(option.id.takeIf { state.provider == "opencode" || it != option.name && option.description == null },
        option.description).joinToString(" · ")
      SelectedRow(option.name, hint, option.id == model) { choose(option) }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SettingsSheet(state: ChatState, session: ChatSession, dismiss: () -> Unit) {
  val source = remember { state }
  val provider = source.provider ?: return
  val initial = source.settings ?: return
  val colors = MaterialTheme.colorScheme
  var value by remember { mutableStateOf(initial) }
  var choosing by remember { mutableStateOf(false) }
  val model = state.models.model(value.model)
  val mode = source.composerMode
  val permission = value.permission(provider)
  val choices = permissions(provider, permission, state.policy)
  val code = mode == Mode.CODE
  val close = { if (choosing) choosing = false else dismiss() }
  LaunchedEffect(state.selection, state.provider) {
    if (state.selection != source.selection || state.provider != provider) dismiss()
  }
  ModalBottomSheet(onDismissRequest = dismiss, containerColor = colors.surface,
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).padding(bottom = 16.dp)) {
      Row(Modifier.padding(bottom = 14.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        ProviderMark(provider, 25)
        Column(Modifier.weight(1f)) {
          Text(stringResource(if (choosing) R.string.settings_models else R.string.settings_title),
            style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
          Text(when {
            source.queue?.edit != null -> stringResource(R.string.settings_queued)
            source.selected != null -> stringResource(R.string.settings_chat)
            else -> stringResource(R.string.settings_home, source.target?.space?.name.orEmpty())
          }, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
        }
        IconButton(onClick = close) { Glyph(R.drawable.ic_close, R.string.cancel) }
      }
      if (state.loadingOptions) LinearProgressIndicator(Modifier.fillMaxWidth())
      if (choosing) {
        Models(state, value.model) { option ->
          value = if (option.id.isEmpty()) value.select(provider, state.models.model("") ?: option).copy(model = "")
            else value.select(provider, option)
          choosing = false
        }
      } else {
        Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
          verticalArrangement = Arrangement.spacedBy(6.dp)) {
          Surface(shape = RoundedCornerShape(17.dp), color = colors.surfaceContainer) {
            Row(Modifier.fillMaxWidth().clickable { choosing = true }.padding(16.dp),
              verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
              Text(stringResource(R.string.choose_model), color = colors.onSurfaceVariant)
              Text(model?.name ?: value.model.ifBlank { stringResource(R.string.default_model) },
                Modifier.weight(1f), textAlign = TextAlign.End, maxLines = 2, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.SemiBold)
              Glyph(R.drawable.ic_down, R.string.settings_models, 17)
            }
          }
          if (state.models.isEmpty() && !state.loadingOptions) TextButton(onClick = session::refresh) {
            Text(stringResource(R.string.refresh))
          }
          if (model != null) ModelControls(provider, model, value) { value = it }
          if (code) {
            SettingLabel(R.string.settings_permissions)
            if (state.policy == null && provider in setOf("codex", "antigravity")) {
              if (!state.loadingOptions) TextButton(onClick = session::refresh) {
                Glyph(R.drawable.ic_refresh, R.string.refresh, 18)
                Spacer(Modifier.width(10.dp))
                Text(stringResource(R.string.settings_unavailable))
              }
            } else {
              if (choices.none { it.id == permission } && permission.isNotBlank()) {
                val fallback = provider == "antigravity" && permission == "auto" && choices.any { it.id == "default" }
                SelectedRow(permission, stringResource(if (fallback) R.string.settings_fallback else R.string.settings_saved),
                  true, false) {}
              }
              choices.forEach { option ->
                val (title, detail) = permissionLabels(option, provider)
                SelectedRow(title, if (option.enabled) detail else stringResource(R.string.settings_blocked),
                  option.id == permission, option.enabled,
                  option.kind in setOf("bypassPermissions", "full-access", "danger-full-access")) {
                  value = value.permission(provider, option.id)
                }
              }
            }
          }
          if (state.supportsGoalMode) {
            if (code) SwitchRow(R.string.settings_plan, value.config.flag("planMode")) { on ->
              value = value.with("planMode", JsonPrimitive(on)).with("goalMode", JsonPrimitive(false))
            }
            SwitchRow(R.string.settings_goal, value.config.flag("goalMode")) { on ->
              value = value.goalMode(on)
            }
            Text(stringResource(R.string.goal_explain), style = MaterialTheme.typography.bodySmall,
              color = colors.onSurfaceVariant)
          }
        }
        Button(onClick = { session.saveSettings(source, value); dismiss() },
          enabled = state.canConfigure && value != initial,
          modifier = Modifier.fillMaxWidth().padding(top = 14.dp).heightIn(min = 50.dp)) {
          Text(stringResource(R.string.settings_save))
        }
      }
    }
  }
}
