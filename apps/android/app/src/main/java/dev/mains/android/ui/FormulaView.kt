package dev.mains.android.ui

import android.annotation.SuppressLint
import android.content.Context
import android.webkit.*
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import dev.mains.android.core.Markdown
import dev.mains.android.core.MathBlock
import java.io.ByteArrayInputStream
import kotlinx.serialization.json.JsonPrimitive

private const val ORIGIN = "https://appassets.androidplatform.net/"
private const val PAGE = """<!doctype html>
<html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self';
style-src 'unsafe-inline' 'self'; font-src 'self'; base-uri 'none'; form-action 'none'">
<link rel="stylesheet" href="katex.min.css"><link rel="stylesheet" href="message.css">
<style>
main { display:flow-root; padding:2px 0; }
body { line-height:1.5; font-family:system-ui,sans-serif; color:#202124; }
body.dark { color:#eee; }
ul,ol { padding-left:1.4em; }
li p { margin-bottom:.5em; }
[data-math=display] .katex-display { min-width:max-content; }
[data-math=inline] { display:inline-block; vertical-align:middle; max-width:100%; overflow-x:auto; }
</style>
<script defer src="katex.min.js"></script><script defer src="formula.js"></script>
</head><body><main></main></body></html>"""
private val font = Regex("fonts/KaTeX_[A-Za-z0-9-]+\\.woff2")

@Composable
internal fun FormulaView(block: MathBlock) {
  val handler = LocalUriHandler.current
  val dark = MaterialTheme.colorScheme.surface.luminance() < .5f
  val size = LocalDensity.current.fontScale * 16f
  var height by remember { mutableIntStateOf(32) }
  var failed by remember { mutableStateOf(WebView.getCurrentWebViewPackage() == null) }
  if (failed) {
    Blocks(block.fallback)
    return
  }
  AndroidView(
    modifier = Modifier.fillMaxWidth().height(height.dp),
    factory = { context ->
      FormulaPage(context, { height = it }, { failed = true }) { url -> runCatching { handler.openUri(url) } }
    },
    update = { it.display(block.html, size, dark) },
    onRelease = { it.destroy() },
  )
}

// One fixed local document per visible math section. No JS interface, DOM
// storage, remote assets or file/content access. The only message back is
// the measured height, tagged with the current streaming revision.
@SuppressLint("SetJavaScriptEnabled", "ViewConstructor")
private class FormulaPage(
  context: Context, val measured: (Int) -> Unit, val fallback: () -> Unit, val open: (String) -> Unit,
) : WebView(context) {
  private var ready = false
  private var revision = 0
  private var html = ""
  private var size = 0f
  private var dark = false

  init {
    setBackgroundColor(android.graphics.Color.TRANSPARENT)
    isVerticalScrollBarEnabled = false
    isHorizontalScrollBarEnabled = false
    settings.apply {
      allowFileAccess = false
      allowContentAccess = false
      blockNetworkLoads = true
      javaScriptEnabled = true
      textZoom = 100
      setSupportZoom(false)
    }
    webChromeClient = object : WebChromeClient() {
      override fun onReceivedTitle(view: WebView, title: String?) {
        if (title == null || title.substringBefore('/') != revision.toString()) return
        val value = title.substringAfter('/').toIntOrNull() ?: return
        if (value in 1..8000) measured(value) else if (value > 8000) fallback()
      }
    }
    val assets = context.applicationContext.assets
    webViewClient = object : WebViewClient() {
      override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
        val url = request.url.toString()
        val path = if (url.startsWith(ORIGIN)) url.removePrefix(ORIGIN) else ""
        val type = when {
          path == "katex.min.js" || path == "formula.js" -> "application/javascript"
          path == "katex.min.css" || path == "message.css" -> "text/css"
          font.matches(path) -> "font/woff2"
          else -> null
        }
        if (type != null) {
          val stream = runCatching { assets.open(path) }.getOrNull()
          if (stream != null) return WebResourceResponse(type, if (type == "font/woff2") null else "utf-8", stream)
        }
        return WebResourceResponse("text/plain", "utf-8", ByteArrayInputStream(byteArrayOf()))
      }

      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        if (request.hasGesture() && request.isForMainFrame) Markdown.webLink(request.url.toString())?.let(open)
        return true
      }

      override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        fallback()
        return true
      }

      override fun onPageFinished(view: WebView, url: String?) {
        ready = true
        render()
      }
    }
    loadDataWithBaseURL(ORIGIN, PAGE, "text/html", "utf-8", null)
  }

  fun display(content: String, pixels: Float, night: Boolean) {
    if (content == html && size == pixels && night == dark) return
    html = content
    size = pixels
    dark = night
    render()
  }

  private fun render() {
    if (!ready || html.isEmpty()) return
    val id = ++revision
    evaluateJavascript("window.renderMessage(" + JsonPrimitive(html) + "," + id + "," + size + "," + dark + ")") {
      if (id == revision && it != "true") fallback()
    }
  }
}
