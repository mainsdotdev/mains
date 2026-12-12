import Foundation
import Testing
@testable import MainsCore

@Test func streamedProseRecognizesEitherMathOpenerWhenItArrives() throws {
    let prose = String(repeating: "Özet 👩🏽‍💻 **Markdown** and [notes](report.pdf).\n\n", count: 64)
    #expect(MathMarkdown.prepare(prose) == nil)
    let inline = try #require(MathMarkdown.prepare(prose + "$x$"))
    let display = try #require(MathMarkdown.prepare(prose + #"\[y\]"#))
    #expect(inline.formulas.map(\.tex) == ["x"])
    #expect(display.formulas.map(\.tex) == ["y"])
    #expect(display.formulas.first?.display == true)
}

@Test func mathTablesKeepSemanticHeaderAndBodyRowsIncludingEmptyCells() throws {
    let document = try #require(MathMarkdown.prepare("$x$\n\n| Measure | Current state | Target |\n|---|---|---|\n| | | |"))
    let html = document.html
    #expect(html.contains("<table><thead><tr><th"))
    #expect(html.contains("</tr></thead><tbody><tr><td"))
    #expect(html.components(separatedBy: "<th style=").count - 1 == 3)
    #expect(html.components(separatedBy: "<td style=").count - 1 == 3)
    #expect(html.contains("</tbody></table>"))
}

@Test func mathRecognizesInlineDisplayAndEscapedDelimitersWithoutConsumingCodeOrCurrency() throws {
    let source = #"Inline $x_1^2$ and \(\frac{a}{b}\). Display: $$\sum_{i=1}^n i$$ and \[\begin{matrix}a&b\\c&d\end{matrix}\]. `code $x$` costs $5 and $10; \$20."#
    let document = try #require(MathMarkdown.prepare(source))
    #expect(document.formulas.count == 4)
    #expect(document.formulas.map(\.display) == [false, false, true, true])
    #expect(document.formulas[1].tex == #"\frac{a}{b}"#)
    #expect(document.html.contains("data-math=\"display\""))
    #expect(document.html.contains("<code>code $x$</code>"))
    #expect(MathMarkdown.prepare("```tex\n$x$\n```\n~~~\n$$y$$\n~~~") == nil)
    #expect(MathMarkdown.prepare(#"Unclosed $x and \(unfinished; prices $5 and $10."#) == nil)
}

@Test func mathHTMLRetainsMarkdownAndLinksWhileEscapingUntrustedTeXAndHTML() throws {
    let source = #"**Bold** [output](report.pdf) [notes](/atlas/page-123) [unsafe](javascript:alert) $\text{</span><script>alert(1)</script>}$"# + "\n\n| Value | Math |\n| --- | --- |\n| a | $x^2$ |"
    let document = try #require(MathMarkdown.prepare(source))
    let html = document.html
    #expect(html.contains("<strong>Bold</strong>") && html.contains("href=\"report.pdf\""))
    #expect(html.contains("href=\"/atlas/page-123\""))
    #expect(!html.contains("href=\"javascript:") && !html.contains("<script>"))
    #expect(html.contains("&lt;script&gt;") && html.contains("<table>"))
    #expect(document.formulas.count == 2)
    #expect(MathMarkdown.prepare(String(repeating: "x", count: 128 * 1024 + 1) + "$y$") == nil)
}
