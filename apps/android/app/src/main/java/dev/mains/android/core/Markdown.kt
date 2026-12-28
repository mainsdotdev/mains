package dev.mains.android.core

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.commonmark.ext.gfm.strikethrough.StrikethroughExtension
import org.commonmark.ext.gfm.tables.TableCell
import org.commonmark.ext.gfm.tables.TablesExtension
import org.commonmark.ext.task.list.items.TaskListItemsExtension
import org.commonmark.node.Block
import org.commonmark.node.Node
import org.commonmark.node.Code
import org.commonmark.node.Text
import org.commonmark.node.FencedCodeBlock
import org.commonmark.node.IndentedCodeBlock
import org.commonmark.node.SoftLineBreak
import org.commonmark.node.HardLineBreak
import org.commonmark.parser.Parser

internal fun Node.children() = generateSequence(firstChild) { it.next }

internal object Markdown {
  val extensions = listOf(
    TablesExtension.create(), StrikethroughExtension.create(), TaskListItemsExtension.create(),
  )
  private val parser = Parser.builder().extensions(extensions).build()

  // Large or unusually deep documents remain selectable plain text.
  fun parse(text: String): Node? {
    if (text.length > 131072) return null
    val root = parser.parse(text)
    var blocks = 0
    var cells = 0
    fun fits(node: Node, depth: Int): Boolean {
      if (depth > 24 || node is Block && ++blocks > 600 || node is TableCell && ++cells > 600) return false
      return node.children().all { fits(it, depth + 1) }
    }
    return root.takeIf { fits(it, 0) }
  }

  private val space = Regex("\\s+")

  // Search excerpts are display-only. Do not render links, math or entire rich message trees in a result row.
  fun excerpt(text: String): String {
    val root = parse(text) ?: return text
    val result = StringBuilder()
    fun visit(node: Node) {
      when (node) {
        is Text -> result.append(node.literal)
        is Code -> result.append(node.literal)
        is FencedCodeBlock -> result.append(node.literal)
        is IndentedCodeBlock -> result.append(node.literal)
        is SoftLineBreak, is HardLineBreak -> result.append(' ')
        else -> node.children().forEach(::visit)
      }
      if (node is Block) result.append(' ')
    }
    visit(root)
    return result.toString().trim().replace(space, " ").ifEmpty { text }
  }

  fun webLink(destination: String): String? {
    if (destination.length > 4096 || destination.any { it.isISOControl() }) return null
    val url = destination.toHttpUrlOrNull() ?: return null
    if (url.username.isNotEmpty() || url.password.isNotEmpty()) return null
    return url.toString()
  }
}
