package dev.mains.android.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.mains.android.R
import dev.mains.android.core.ChangedFile
import dev.mains.android.core.TurnChanges

internal val addedColor: Color
  @Composable get() = if (isSystemInDarkTheme()) Color(0xFF64D9A1) else Color(0xFF087644)

internal val removedColor: Color
  @Composable get() = if (isSystemInDarkTheme()) Color(0xFFFF9293) else Color(0xFFB52C3C)

@Composable
internal fun DiffCounts(added: Int, removed: Int) {
  val label = pluralStringResource(R.plurals.diff_additions, added, added) + ", " +
    pluralStringResource(R.plurals.diff_deletions, removed, removed)
  Row(Modifier.clearAndSetSemantics { contentDescription = label }, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
    val style = MaterialTheme.typography.labelMedium.copy(fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold)
    Text("+$added", color = addedColor, style = style, maxLines = 1)
    Text("−$removed", color = removedColor, style = style, maxLines = 1)
  }
}

internal val ChangedFile.label: Int get() = when (status) {
  "added" -> R.string.diff_added
  "deleted" -> R.string.diff_deleted
  "renamed" -> R.string.diff_renamed
  else -> R.string.diff_modified
}

@Composable
private fun ChangedFileRow(file: ChangedFile, open: () -> Unit) {
  val colors = MaterialTheme.colorScheme
  val tint = when (file.status) {
    "added" -> addedColor
    "deleted" -> removedColor
    else -> colors.primary
  }
  val icon = when {
    file.binary -> R.drawable.ic_image
    file.status == "renamed" -> R.drawable.ic_rename
    file.path.endsWith(".md") || file.path.endsWith(".txt") -> R.drawable.ic_note
    else -> R.drawable.ic_code
  }
  val detail = listOfNotNull(file.path.substringBeforeLast('/', "").ifEmpty { null },
    if (file.oldPath != null) stringResource(R.string.diff_previous_name, file.oldPath) else stringResource(file.label),
    if (file.shared) stringResource(R.string.diff_shared) else null).joinToString(" · ")
  Row(Modifier.fillMaxWidth().clickable(onClickLabel = stringResource(R.string.diff_open, file.path), onClick = open)
    .heightIn(min = 58.dp).padding(horizontal = 14.dp, vertical = 10.dp),
    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
    Glyph(icon, size = 19, color = tint)
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
      Text(file.path.substringAfterLast('/'), style = MaterialTheme.typography.titleSmall,
        maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
      Text(detail, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant,
        maxLines = if (file.shared || file.oldPath != null) 2 else 1, overflow = TextOverflow.Ellipsis)
    }
    if (file.binary) Text(stringResource(R.string.diff_binary), style = MaterialTheme.typography.labelSmall,
      color = colors.onSurfaceVariant)
    else DiffCounts(file.additions, file.deletions)
    Box(Modifier.rotate(-90f)) { Glyph(R.drawable.ic_down, size = 14, color = colors.onSurfaceVariant) }
  }
}

@Composable
internal fun ChangesCard(changes: TurnChanges, open: (ChangedFile) -> Unit) {
  var expanded by rememberSaveable(changes.id) { mutableStateOf(false) }
  val colors = MaterialTheme.colorScheme
  val border = colors.onSurface.copy(alpha = .10f)
  Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(18.dp), color = colors.surfaceContainerLow,
    border = BorderStroke(1.dp, border)) {
    Column {
      Surface(color = colors.surfaceContainer) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 14.dp),
          verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
          Glyph(R.drawable.ic_diff, size = 19)
          val title = if (changes.undone) stringResource(R.string.diff_undone)
            else pluralStringResource(R.plurals.diff_files, changes.fileCount, changes.fileCount)
          Text(title, Modifier.weight(1f), fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.titleSmall)
          DiffCounts(changes.additions, changes.deletions)
        }
      }
      val files = changes.files
      for ((index, file) in (if (expanded) files else files.take(2)).withIndex()) {
        if (index > 0) HorizontalDivider(Modifier.padding(start = 44.dp), color = border)
        ChangedFileRow(file) { open(file) }
      }
      if (files.size > 2) {
        HorizontalDivider(color = border)
        Row(Modifier.fillMaxWidth().clickable { expanded = !expanded }.heightIn(min = 48.dp)
          .padding(horizontal = 15.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
          Text(if (expanded) stringResource(R.string.diff_less)
            else pluralStringResource(R.plurals.diff_more, files.size - 2, files.size - 2),
            Modifier.weight(1f), style = MaterialTheme.typography.labelLarge, color = colors.primary)
          Box(Modifier.rotate(if (expanded) 180f else 0f)) { Glyph(R.drawable.ic_down, size = 15, color = colors.primary) }
        }
      }
      if (changes.fileCount > files.size || changes.truncated) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
          if (changes.fileCount > files.size) DiffNote(R.string.diff_omitted)
          if (changes.truncated) DiffNote(R.string.diff_truncated)
        }
      }
    }
  }
}

@Composable
internal fun DiffNote(id: Int, modifier: Modifier = Modifier) {
  Text(stringResource(id), modifier, color = MaterialTheme.colorScheme.onSurfaceVariant,
    style = MaterialTheme.typography.bodySmall)
}
