package dev.mains.android.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextGeometricTransform
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

// Match the provider recorded for this turn, including older handoff turns.
internal fun providerAccent(id: String?) = when (id) {
  "claude_code" -> Color(0xffd97857)
  "codex" -> Color(0xff0169cc)
  "cursor" -> Color(0xff737373)
  "pi" -> Color(0xff0d9487)
  "opencode" -> Color(0xff5c6bff)
  "antigravity" -> Color(0xff4285f5)
  else -> Color(0xff007aff)
}

internal fun wideTitle(size: Int, weight: FontWeight = FontWeight.SemiBold, scale: Float = 1.24f) =
  TextStyle(fontSize = size.sp, lineHeight = (size + 7).sp, fontWeight = weight,
    letterSpacing = (-.25).sp, textGeometricTransform = TextGeometricTransform(scaleX = scale))

@Composable
internal fun chromeFill(selected: Boolean = false) = if (isSystemInDarkTheme()) {
  if (selected) Color(0xff303032) else Color(0xff212122)
} else if (selected) Color(0xffe4e4e8) else Color(0xfff5f5f7)

// A thin rim gives native opaque controls definition over the transcript without sampling it.
@Composable
internal fun chromeBorder(): BorderStroke {
  val ink = MaterialTheme.colorScheme.onSurface
  val edge = if (isSystemInDarkTheme()) .21f else .13f
  return BorderStroke(.8.dp, Brush.verticalGradient(
    0f to ink.copy(edge), .25f to ink.copy(.085f), .65f to ink.copy(.065f), 1f to ink.copy(edge * .85f)))
}

@Composable
internal fun RoundAction(
  icon: Int, description: Int, onClick: () -> Unit, modifier: Modifier = Modifier,
  enabled: Boolean = true, diameter: Int = 44, size: Int = 23,
) {
  val colors = MaterialTheme.colorScheme
  Box(modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp), contentAlignment = Alignment.Center) {
    Surface(onClick = onClick, enabled = enabled, shape = CircleShape, color = chromeFill(),
      contentColor = colors.onSurface.copy(if (enabled) 1f else .45f), border = chromeBorder(),
      modifier = Modifier.size(diameter.dp)) {
      Box(contentAlignment = Alignment.Center) { Glyph(icon, description, size) }
    }
  }
}

@Composable
internal fun MainsMenu(expanded: Boolean, onDismissRequest: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
  DropdownMenu(expanded = expanded, onDismissRequest = onDismissRequest,
    shape = RoundedCornerShape(21.dp), containerColor = chromeFill(), border = chromeBorder(),
    tonalElevation = 0.dp, shadowElevation = 4.dp, content = content)
}
