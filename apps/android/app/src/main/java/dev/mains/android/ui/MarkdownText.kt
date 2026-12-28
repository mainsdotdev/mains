package dev.mains.android.ui

import android.content.ClipData
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.style.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.mains.android.R
import dev.mains.android.core.atlasFileLink
import dev.mains.android.core.Markdown
import dev.mains.android.core.MathMarkdown
import dev.mains.android.core.MathBlock
import dev.mains.android.core.children
import dev.mains.android.core.outputPath
import kotlinx.coroutines.*
import org.commonmark.ext.gfm.strikethrough.Strikethrough
import org.commonmark.ext.gfm.tables.*
import org.commonmark.ext.task.list.items.TaskListItemMarker
import org.commonmark.node.*
import org.commonmark.node.Text as Literal

@Composable
internal fun MarkdownText(text: String) {
  var root by remember { mutableStateOf<Node?>(null) }
  var fallback by remember { mutableStateOf(false) }
  LaunchedEffect(text) {
    val parsed = withContext(Dispatchers.Default) { MathMarkdown.parse(text) }
    root = parsed
    fallback = parsed == null
  }
  SelectionContainer {
    val tree = root
    if (tree != null) Blocks(tree)
    else if (fallback) Text(text)
    else Spacer(Modifier.height(20.dp))
  }
}

@Composable
internal fun Blocks(parent: Node) {
  val colors = MaterialTheme.colorScheme
  val styles = MaterialTheme.typography
  Column(verticalArrangement = Arrangement.spacedBy(13.dp)) {
    for (node in parent.children()) {
      when (node) {
        is MathBlock -> FormulaView(node)
        is Heading -> Text(inline(node), Modifier.semantics { heading() },
          style = when (node.level) {
            1 -> styles.titleLarge.copy(fontSize = 22.sp, lineHeight = 30.sp)
            2 -> styles.titleLarge.copy(fontSize = 20.sp, lineHeight = 28.sp)
            else -> styles.titleMedium.copy(fontSize = 18.sp, lineHeight = 26.sp)
          }, fontWeight = FontWeight.Bold)
        is org.commonmark.node.Paragraph -> Text(inline(node), style = styles.bodyLarge)
        is FencedCodeBlock -> CodeBlock(node.info.orEmpty(), node.literal.removeSuffix("\n"))
        is IndentedCodeBlock -> CodeBlock("", node.literal.removeSuffix("\n"))
        is HtmlBlock -> Text(node.literal.trimEnd())
        is ThematicBreak -> HorizontalDivider(color = colors.onSurface.copy(.18f))
        is BlockQuote -> Row(Modifier.height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
          Box(Modifier.fillMaxHeight().width(3.dp).background(colors.primary.copy(.5f)))
          CompositionLocalProvider(LocalContentColor provides colors.onSurfaceVariant) { Blocks(node) }
        }
        is ListBlock -> Column(verticalArrangement = Arrangement.spacedBy(if (node.isTight) 8.dp else 12.dp)) {
          val start = (node as? OrderedList)?.markerStartNumber ?: 1
          for ((index, item) in node.children().withIndex()) {
            val task = item.firstChild as? TaskListItemMarker
            Row(Modifier.padding(start = 11.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
              Text(when {
                task != null -> if (task.isChecked) "☑" else "☐"
                node is OrderedList -> (start + index).toString() + "."
                else -> "•"
              }, color = if (task?.isChecked == true) colors.primary else colors.onSurfaceVariant,
                style = styles.bodyLarge, modifier = Modifier.widthIn(min = 14.dp), textAlign = TextAlign.Center)
              Blocks(item)
            }
          }
        }
        is TableBlock -> MarkdownTable(node)
      }
    }
  }
}

@Composable
private fun inline(node: Node): AnnotatedString {
  val colors = MaterialTheme.colorScheme
  val handler = LocalUriHandler.current
  val openFile = LocalOutputLink.current
  val openAtlas = LocalAtlasFile.current
  return remember(node, colors, handler, openFile, openAtlas) {
    buildAnnotatedString {
      fun visit(n: Node, linksAllowed: Boolean) {
        fun contents(links: Boolean = linksAllowed) = n.children().forEach { visit(it, links) }
        when (n) {
          is Literal -> append(n.literal)
          is Code -> withStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = colors.onSurface.copy(.08f))) {
            append(n.literal)
          }
          is StrongEmphasis -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { contents() }
          is Emphasis -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { contents() }
          is Strikethrough -> withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough)) { contents() }
          is HardLineBreak, is SoftLineBreak -> append('\n')
          is HtmlInline -> append(n.literal)
          is Image -> contents(false)
          is Link -> {
            val url = if (linksAllowed) Markdown.webLink(n.destination) else null
            val atlas = if (linksAllowed && openAtlas != null) atlasFileLink(n.destination) else null
            if (atlas != null && openAtlas != null) {
              withLink(LinkAnnotation.Clickable(n.destination, TextLinkStyles(SpanStyle(color = colors.primary,
                textDecoration = TextDecoration.Underline))) { openAtlas(atlas) }) { contents(false) }
            } else if (url == null && linksAllowed && openFile != null && outputPath(n.destination) != null) {
              withLink(LinkAnnotation.Clickable(n.destination, TextLinkStyles(SpanStyle(color = colors.primary,
                textDecoration = TextDecoration.Underline))) { openFile(n.destination) }) { contents(false) }
            } else if (url == null) contents(false)
            else withLink(LinkAnnotation.Url(url, TextLinkStyles(SpanStyle(color = colors.primary,
              textDecoration = TextDecoration.Underline))) { runCatching { handler.openUri(url) } }) {
              contents(false)
            }
          }
          else -> contents()
        }
      }
      visit(node, true)
    }
  }
}

@Composable
private fun MarkdownTable(table: TableBlock) {
  val rows = remember(table) { table.children().flatMap { it.children() }.map { row ->
    row.children().filterIsInstance<TableCell>().toList()
  }.toList() }
  val columns = rows.firstOrNull()?.size ?: return
  if (columns == 0) return
  val cells = rows.map { row -> row.map { inline(it) } }
  val colors = MaterialTheme.colorScheme
  val body = MaterialTheme.typography.bodyMedium
  val head = body.copy(fontWeight = FontWeight.SemiBold)
  val measure = rememberTextMeasurer()
  val density = LocalDensity.current
  val natural = remember(table, density, body) {
    List(columns) { col ->
      val pixels = cells.mapIndexed { index, row ->
        row.getOrNull(col)?.let { measure.measure(it, if (index == 0) head else body, softWrap = false).size.width } ?: 0
      }.maxOrNull() ?: 0
      with(density) { (pixels.toDp() + 26.dp).coerceIn(86.dp, 260.dp) }
    }
  }
  Surface(modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(13.dp), color = colors.surface,
    border = BorderStroke(1.dp, colors.onSurface.copy(.13f))) {
    BoxWithConstraints {
      val extra = (maxWidth - natural.reduce { a, b -> a + b }).coerceAtLeast(0.dp) / columns
      Column(Modifier.horizontalScroll(rememberScrollState())) {
        for ((index, row) in rows.withIndex()) {
          Row(Modifier.background(if (index == 0) colors.surfaceContainer else Color.Transparent)) {
            for (col in 0 until columns) {
              Text(cells[index].getOrNull(col) ?: AnnotatedString(""),
                Modifier.width(natural[col] + extra).padding(horizontal = 12.dp, vertical = 9.dp),
                style = if (index == 0) head else body, textAlign = when (row.getOrNull(col)?.alignment) {
                  TableCell.Alignment.RIGHT -> TextAlign.End
                  TableCell.Alignment.CENTER -> TextAlign.Center
                  else -> TextAlign.Start
                })
            }
          }
          if (index < rows.lastIndex) HorizontalDivider(
            Modifier.width(natural.reduce { a, b -> a + b } + extra * columns), color = colors.onSurface.copy(.08f))
        }
      }
    }
  }
}

@Composable
internal fun CodeBlock(language: String, value: String, diff: Boolean = false, error: Boolean = false, wrap: Boolean = false) {
  val colors = MaterialTheme.colorScheme
  val scope = rememberCoroutineScope()
  val clipboard = LocalClipboard.current
  var copied by remember(value) { mutableStateOf(false) }
  val title = language.replace('\\', '/').substringAfterLast('/').ifBlank {
    androidx.compose.ui.res.stringResource(R.string.mode_code)
  }
  val code = remember(value, diff, colors, error) {
    if (!diff) AnnotatedString(value) else buildAnnotatedString {
      value.lineSequence().forEachIndexed { index, line ->
        if (index != 0) append('\n')
        val color = when {
          line.startsWith("+") -> if (colors.surface.luminance() < .5) Color(0xFF72DCA3) else Color(0xFF097346)
          line.startsWith("-") -> colors.error
          else -> colors.onSurface
        }
        withStyle(SpanStyle(color = color)) { append(line) }
      }
    }
  }
  Surface(modifier = Modifier.fillMaxWidth(), color = colors.surfaceContainer,
    shape = RoundedCornerShape(15.dp), border = BorderStroke(1.dp, colors.onSurface.copy(.06f))) {
    Column {
      Row(Modifier.fillMaxWidth().padding(start = 14.dp, end = 2.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.labelMedium,
          maxLines = 1, overflow = TextOverflow.Ellipsis, color = colors.onSurfaceVariant)
        IconButton(enabled = value.isNotEmpty(), onClick = {
          scope.launch {
            clipboard.setClipEntry(ClipEntry(ClipData.newPlainText(title, value)))
            copied = true
            delay(1500)
            copied = false
          }
        }) {
          Glyph(if (copied) R.drawable.ic_check else R.drawable.ic_copy, if (copied) R.string.copied else R.string.copy_code, 18)
        }
      }
      SelectionContainer {
        val scroll = if (wrap) Modifier else Modifier.horizontalScroll(rememberScrollState())
        Text(code, scroll.padding(start = 14.dp, end = 14.dp, bottom = 14.dp),
          fontFamily = FontFamily.Monospace, fontSize = 14.sp, lineHeight = 21.sp, softWrap = wrap,
          color = if (error) colors.error else colors.onSurface)
      }
    }
  }
}
