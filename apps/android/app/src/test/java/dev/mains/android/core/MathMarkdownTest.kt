package dev.mains.android.core

import org.commonmark.node.FencedCodeBlock
import org.junit.Assert.*
import org.junit.Test

class MathMarkdownTest {
  @Test fun protectsTeXBeforeParsingMarkdown() {
    val source = "**Test** \\(a_b\\) and \$x^2\$.\n\n\\[\\frac{1}{2}\\]\n\n\$\$a\n + b\$\$"
    val prepared = requireNotNull(MathMarkdown.prepare(source))
    assertEquals(listOf("a_b", "x^2", "\\frac{1}{2}", "a\n + b"), prepared.formulas.values.map { it.tex })
    assertEquals(listOf(false, false, true, true), prepared.formulas.values.map { it.display })
    val html = (requireNotNull(MathMarkdown.parse(source)).firstChild as MathBlock).html
    assertTrue(html.contains("<strong>Test</strong>"))
    assertTrue(html.contains("<span data-math=\"display\">\\frac{1}{2}</span>"))
    assertTrue(html.contains("<span data-math=\"inline\">a_b</span>"))
    assertFalse(html.contains("MAINSFORMULA"))
  }

  @Test fun leavesCurrencyCodeAndUnfinishedStreamsAlone() {
    val tick = "\u0060"
    for (source in listOf("pay $5 or $20", "\\\$x\\\$", "\$x + 3", "\$x\n+ y\$", "\$x$5",
      "    \$x\$", tick + "\$x\$" + tick, "~~~sh\n\$x\$\n~~~", tick.repeat(3) + "\n\\(x\\)")) {
      assertNull(source, MathMarkdown.prepare(source))
    }
    val tree = requireNotNull(MathMarkdown.parse("\$x\$\n\n~~~bash\necho \$y\$\n~~~\n\n\$z\$"))
    assertTrue(tree.firstChild is MathBlock)
    assertEquals("echo \$y\$\n", (tree.firstChild.next as FencedCodeBlock).literal)
    assertTrue(tree.lastChild is MathBlock)
  }

  @Test fun pricesAndInlineMathCanShareALine() {
    val source = "Prices from $5 to $10. Equation \$x + 2 = 3\$, or \\(x = 1\\)."
    val result = requireNotNull(MathMarkdown.prepare(source))
    assertEquals(listOf("x + 2 = 3", "x = 1"), result.formulas.values.map { it.tex })
    val html = (requireNotNull(MathMarkdown.parse(source)).firstChild as MathBlock).html
    assertTrue(html.contains("Prices from $5 to $10."))
  }

  @Test fun handlesTablePipesAndKeepsUntrustedMarkupInert() {
    val source = "| Term | Value |\n|---|---|\n| \$x_1\$ | \\(|a|\\) |\n\n" +
      "Look \$</span><script>x()</script>\$ <img src=x> [bad](javascript:alert) " +
      "![alt](https://invalid.test/i) [ok](https://example.org)"
    val html = (requireNotNull(MathMarkdown.parse(source)).firstChild as MathBlock).html
    assertTrue(html.contains("<table>"))
    assertTrue(html.contains(">|a|</span>"))
    assertTrue(html.contains("&lt;script&gt;"))
    assertTrue(html.contains("href=\"https://example.org/\""))
    for (blocked in listOf("<img", "<script>", "javascript:", "invalid.test", "MAINSFORMULA")) {
      assertFalse(blocked, html.contains(blocked))
    }
  }

  @Test fun limitsWorkAndRestoresLiteralFallback() {
    assertNull(MathMarkdown.prepare("\$x\$" + "ğ".repeat(65536)))
    assertEquals(128, MathMarkdown.prepare("\$x\$ ".repeat(500))?.formulas?.size)
    val block = requireNotNull(MathMarkdown.parse("about \$x\$")).firstChild as MathBlock
    assertEquals("about \$x\$", (block.fallback.firstChild.firstChild as org.commonmark.node.Text).literal)
  }
}
