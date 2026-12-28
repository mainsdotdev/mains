package dev.mains.android.core

import java.net.URI
import java.net.URLDecoder
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

// Only the explicitly selected endpoint receives the one-time code or device token.
internal class PairingLink(val code: String, val endpoints: List<HttpUrl>) {
  companion object {
    private val schemes = setOf("mains", "mains-dev", "mains-preview", "mains-native")

    fun parse(input: String, debug: Boolean): PairingLink? {
      if (input.length > 16_384) return null
      val uri = runCatching { URI(input.trim()) }.getOrNull() ?: return null
      if (uri.scheme !in schemes || uri.rawAuthority != "pair" ||
        uri.rawPath.isNotEmpty() || uri.rawQuery != null) return null
      val fragment = uri.rawFragment ?: return null
      val fields = fragment.split("&").map {
        URLDecoder.decode(it.substringBefore('='), "UTF-8") to
          URLDecoder.decode(it.substringAfter('=', ""), "UTF-8")
      }
      val code = fields.singleOrNull { it.first == "code" }?.second ?: return null
      if (code.isBlank() || code.length > 1024) return null
      val endpoints = fields.filter { it.first == "endpoint" }.mapNotNull { (_, raw) ->
        val url = raw.toHttpUrlOrNull() ?: return@mapNotNull null
        url.takeIf {
          (it.isHttps || (debug && it.isLocalAddress)) &&
            it.username.isEmpty() && it.password.isEmpty() &&
            it.query == null && it.fragment == null
        }
      }.distinct().take(8)
      return if (endpoints.isEmpty()) null else PairingLink(code, endpoints)
    }
  }
}

internal val HttpUrl.isLocalAddress: Boolean
  get() {
    val address = host.removeSuffix(".")
    if (address.contains(':')) {
      val prefix = address.substringBefore(':').toIntOrNull(16) ?: 0
      return address == "::1" || prefix in 0xfc00..0xfdff || prefix in 0xfe80..0xfebf
    }
    if (!address.contains('.') || address.endsWith(".local")) return true
    val octets = address.split('.').map { it.toIntOrNull() ?: return false }
    if (octets.size != 4 || octets.any { it !in 0..255 }) return false
    val (a, b) = octets
    return a == 10 || a == 127 || (a == 172 && b in 16..31) ||
      (a == 192 && b == 168) || (a == 169 && b == 254)
  }

internal class Computer(
  val endpoint: HttpUrl,
  val id: String,
  val name: String,
  val token: String,
)
