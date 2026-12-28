package dev.mains.android.core

import java.util.UUID
import org.commonmark.node.*
import org.commonmark.node.Link as MarkdownLink
import org.commonmark.renderer.html.CoreHtmlNodeRenderer
import org.commonmark.renderer.html.HtmlRenderer

internal class MathBlock(val html: String, val fallback: Node) : CustomBlock()

internal object MathMarkdown {
  internal data class Formula(val tex: String, val display: Boolean, val original: String)
  internal class Prepared(val markdown: String, val formulas: Map<String, Formula>, val token: Regex)

  // Protect delimiters, TeX escapes, subscripts and pipes before CommonMark.
  // Bound the unsuccessful scans too, particularly on incomplete live replies.
  fun prepare(source: String): Prepared? {
    if (source.length > 131072 || ('$' !in source && '\\' !in source) || source.toByteArray().size > 131072) return null
    val prefix = "MAINSFORMULA" + UUID.randomUUID().toString().replace("-", "")
    val formulas = linkedMapOf<String, Formula>()
    val out = StringBuilder()
    var budget = 2_000_000
    var i = 0
    while (i < source.length && budget > 0 && formulas.size < 128) {
      val c = source[i]
      if ((i == 0 || source[i - 1] == '\n') && (source.startsWith("    ", i) || c == '\t')) {
        val end = source.indexOf('\n', i).let { if (it == -1) source.length else it + 1 }
        out.append(source, i, end)
        i = end
        continue
      }
      if (c == '\u0060' || source.startsWith("~~~", i)) {
        var end = i + 1
        while (end < source.length && source[end] == c) end++
        val length = end - i
        while (end < source.length) {
          if (source[end] != c) { end++; continue }
          val start = end
          while (end < source.length && source[end] == c) end++
          if (end - start == length || length >= 3 && end - start > length) break
        }
        out.append(source, i, end)
        i = end
        continue
      }
      val close = when {
        source.startsWith("$$", i) -> "$$"
        source.startsWith("\\[", i) -> "\\]"
        source.startsWith("\\(", i) -> "\\)"
        c == '$' && source.getOrNull(i + 1)?.isWhitespace() == false -> "$"
        else -> null
      }
      if (close == null) {
        val next = if (c == '\\' && i + 1 < source.length) i + 2 else i + 1
        out.append(source, i, next)
        i = next
        continue
      }
      val display = close == "$$" || close == "\\]"
      val start = i + close.length
      var end = start
      var found = false
      while (end < source.length && end - start <= 32768 && --budget > 0) {
        if (close == "$") {
          if (source[end] in "\r\n") break
          // An invalid closer may open the next expression. Do not let a
          // price consume a genuine formula appearing later on the same line.
          if (source[end] == '$' && (source[end - 1].isWhitespace() || source.getOrNull(end + 1)?.isDigit() == true)) break
        }
        if (source.startsWith(close, end) && end > start) {
          val token = prefix + formulas.size + "END"
          val next = end + close.length
          formulas[token] = Formula(source.substring(start, end), display, source.substring(i, next))
          if (display) out.append("\n\n")
          out.append(token)
          if (display) out.append("\n\n")
          i = next
          found = true
          break
        }
        end += if (source[end] == '\\') 2 else 1
      }
      if (!found) {
        out.append(source, i, start)
        i = start
      }
    }
    if (formulas.isEmpty()) return null
    out.append(source, i, source.length)
    return Prepared(out.toString(), formulas, Regex(prefix + "[0-9]+END"))
  }

  fun parse(text: String): Node? {
    val prepared = prepare(text) ?: return Markdown.parse(text)
    val tree = Markdown.parse(prepared.markdown) ?: return Markdown.parse(text)
    var rendered = 0
    val renderer = HtmlRenderer.builder().extensions(Markdown.extensions).escapeHtml(true)
      .sanitizeUrls(true).softbreak("<br>").nodeRendererFactory { context ->
        object : CoreHtmlNodeRenderer(context) {
          override fun visit(image: Image) = visitChildren(image) // Alt text only.
          override fun visit(link: MarkdownLink) {
            val url = Markdown.webLink(link.destination)
            if (url != null) context.writer.tag("a", mapOf("href" to url))
            visitChildren(link)
            if (url != null) context.writer.tag("/a")
          }

          override fun visit(text: Text) {
            var start = 0
            val html = context.writer
            for (match in prepared.token.findAll(text.literal)) {
              rendered++
              val formula = prepared.formulas.getValue(match.value)
              html.text(text.literal.substring(start, match.range.first))
              html.tag("span", mapOf("data-math" to if (formula.display) "display" else "inline"))
              html.text(formula.tex)
              html.tag("/span")
              start = match.range.last + 1
            }
            html.text(text.literal.substring(start))
            // The Android fallback uses the native renderer on this same tree.
            text.literal = prepared.token.replace(text.literal) { prepared.formulas.getValue(it.value).original }
          }
        }
      }.build()

    // Keep top-level code blocks native, with their existing copy buttons.
    val result = Document()
    var group = Document()
    var views = 0
    fun flush() {
      if (group.firstChild == null) return
      val before = rendered
      val html = renderer.render(group)
      if (rendered != before) {
        views++
        result.appendChild(MathBlock(html, group))
      } else group.children().toList().forEach(result::appendChild)
      group = Document()
    }
    for (node in tree.children().toList()) {
      if (node is FencedCodeBlock || node is IndentedCodeBlock) {
        flush()
        result.appendChild(node)
      } else group.appendChild(node)
    }
    flush()
    if (views > 8 || rendered != prepared.formulas.size) return Markdown.parse(text)
    return result
  }
}
