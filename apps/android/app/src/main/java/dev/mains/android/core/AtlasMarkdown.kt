package dev.mains.android.core

private val storedLink = Regex("atlas-file://([a-zA-Z0-9_-]{1,128})/?")
internal fun atlasFileLink(href: String): AtlasRef.Stored? =
  storedLink.matchEntire(href)?.groupValues?.get(1)?.let { AtlasRef.Stored(it) }

internal sealed interface AtlasBlock {
  data class Text(val value: String) : AtlasBlock
  data class Image(val ref: AtlasRef.Stored, val caption: String) : AtlasBlock
}

private val inlineImage = Regex("""^ {0,3}!\[(.*)]\(\s*<?atlas-file://([A-Za-z0-9_-]{1,128})>?(?:\s+["'][^"']*["'])?\s*\)\s*$""")

// A standalone, stored image block can request a bounded derivative. Literal examples never do.
internal fun atlasBlocks(body: String): List<AtlasBlock> = buildList {
  val text = StringBuilder()
  var fence = ""
  var math = ""
  var images = 0
  fun flush() {
    if (text.isNotBlank()) add(AtlasBlock.Text(text.toString()))
    text.clear()
  }
  var start = 0
  while (start < body.length) {
    val end = body.indexOf('\n', start).let { if (it < 0) body.length else it + 1 }
    val line = body.substring(start, end)
    start = end
    val token = line.trim()
    val indented = line.takeWhile { it == ' ' || it == '\t' }.sumOf { c -> if (c == '\t') 4L else 1L } >= 4L
    when {
      fence.isNotEmpty() -> if (!indented && token.startsWith(fence) && token.all { it == fence.first() }) fence = ""
      math.isNotEmpty() -> if (token.endsWith(math)) math = ""
      indented -> Unit
      token.startsWith("~~~") || token.startsWith("```") -> fence = token.takeWhile { it == token[0] }
      token == "\\[" -> math = "\\]"
      token.startsWith("$$") && !token.drop(2).contains("$$") -> math = "$$"
      images < 20 -> {
        val match = inlineImage.matchEntire(line)
        if (match != null) {
          flush()
          add(AtlasBlock.Image(AtlasRef.Stored(match.groupValues[2]), match.groupValues[1].take(240)))
          images++
          continue
        }
      }
    }
    text.append(line)
  }
  flush()
}
