package dev.mains.android.core

import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.*
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody

private const val PROTOCOL_VERSION = 1
private const val MAX_MESSAGE_BYTES = 4 * 1024 * 1024

internal open class Refused : IOException()
internal class ResponseBusy : Refused()
internal class Incompatible : IOException()

internal fun JsonObject.string(key: String): String? =
  (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content

internal fun JsonObject.required(key: String): String =
  string(key)?.takeIf { it.isNotBlank() } ?: throw IOException()

private fun JsonObject.backendId(): String {
  if (get("protocolVersion")?.jsonPrimitive?.intOrNull != PROTOCOL_VERSION) throw Incompatible()
  return required("backendId")
}

internal class MainsClient {
  private val http = OkHttpClient.Builder()
    .followRedirects(false)
    .followSslRedirects(false)
    .retryOnConnectionFailure(false)
    .pingInterval(20, TimeUnit.SECONDS)
    .callTimeout(12, TimeUnit.SECONDS)
    .build()

  suspend fun pair(endpoint: HttpUrl, code: String, device: String, version: String): Computer =
    withContext(Dispatchers.IO) {
      val body = buildJsonObject {
        put("code", code)
        put("deviceName", device)
        put("platform", "android")
        put("appVersion", version)
      }
      val request = Request.Builder()
        .url(endpoint.newBuilder().addPathSegment("pair").build())
        .post(body.toString().toRequestBody("application/json".toMediaType()))
        .build()
      http.newCall(request).execute().use { response ->
        if (!response.isSuccessful) throw Refused()
        val bytes = response.peekBody(65_537).bytes()
        if (bytes.size > 65_536) throw IOException()
        val reply = Json.parseToJsonElement(bytes.decodeToString()).jsonObject
        val backend = reply.getValue("backend").jsonObject
        reply.required("deviceId")
        val token = reply.required("deviceToken")
        if (!token.matches(Regex("[a-zA-Z0-9._~-]{1,2048}"))) throw IOException()
        Computer(endpoint, backend.backendId(), backend.required("name"), token)
      }
    }

  suspend fun connect(computer: Computer): LiveBackend {
    val request = Request.Builder().url(computer.endpoint)
      .header("Sec-WebSocket-Protocol", "mains.v1, mains.token." + computer.token).build()
    val connection = SocketRpc()
    val socket = http.newWebSocket(request, connection)
    try {
      val descriptor = connection.invoke("backend:describe").jsonObject
      if (descriptor.backendId() != computer.id) throw Incompatible()
      val capabilities = (descriptor["capabilities"] as? JsonArray)
        ?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }?.toSet().orEmpty()
      return LiveBackend(connection, capabilities)
    } catch (failure: Throwable) {
      socket.cancel()
      throw failure
    }
  }
}

internal class Disconnected : IOException()
internal class UnknownDelivery : IOException()
internal class Unauthorized : IOException()
internal data class Push(val channel: String, val payload: JsonObject)

// Requests can overlap with events, model discovery and history reads on this socket.
internal class SocketRpc : WebSocketListener() {
  private val opened = kotlinx.coroutines.CompletableDeferred<WebSocket>()
  private val sequence = java.util.concurrent.atomic.AtomicLong()
  private val pending = java.util.concurrent.ConcurrentHashMap<Long, kotlinx.coroutines.CompletableDeferred<JsonObject>>()
  private val closed = java.util.concurrent.atomic.AtomicBoolean()
  val events = Channel<Push>(64)

  override fun onOpen(webSocket: WebSocket, response: Response) {
    socketRef = webSocket
    if (response.header("Sec-WebSocket-Protocol") != "mains.v1" || !opened.complete(webSocket)) {
      webSocket.cancel()
      close(Incompatible())
    }
  }

  override fun onMessage(webSocket: WebSocket, text: String) {
    if (closed.get()) return
    if (text.length > MAX_MESSAGE_BYTES || text.toByteArray().size > MAX_MESSAGE_BYTES) return close()
    val frame = runCatching { Json.parseToJsonElement(text).jsonObject }.getOrNull() ?: return close()
    when (frame.string("kind")) {
      "response" -> {
        val id = (frame["id"] as? JsonPrimitive)?.longOrNull ?: return close()
        val result = frame["result"] as? JsonObject ?: return close()
        pending[id]?.complete(result)
      }
      "event" -> {
        val channel = frame.string("channel") ?: return
        if (!channel.startsWith("runs:") && channel !in directoryChanges && channel != "providers:skillsUpdated" &&
          channel != "providers:mobileGoalChanged" && channel != "atlas:changed" &&
          !channel.endsWith("HomeCardsChanged") && channel != "backend:homeCardsChanged") return
        val payload = frame["payload"] as? JsonObject ?: JsonObject(emptyMap())
        // Overflow is a gap. Reconnect for an authoritative snapshot.
        if (events.trySend(Push(channel, payload)).isFailure) close()
      }
    }
  }

  suspend fun invoke(channel: String, args: JsonArray = JsonArray(emptyList()), commandId: String? = null): JsonElement {
    val id = sequence.incrementAndGet()
    val reply = kotlinx.coroutines.CompletableDeferred<JsonObject>()
    pending[id] = reply
    try {
      if (closed.get()) throw Disconnected()
      val frame = buildJsonObject {
        put("kind", "invoke")
        put("id", id)
        put("channel", channel)
        put("args", args)
        commandId?.let { put("commandId", it) }
      }
      val result = withTimeoutOrNull(if (commandId == null && channel != "providers:getSkills" && channel != "providers:getCommands") 15_000L else 30_000L) {
        val encoded = withContext(Dispatchers.Default) {
          val value = frame.toString()
          if (value.length > MAX_MESSAGE_BYTES || value.toByteArray().size > MAX_MESSAGE_BYTES) throw Refused()
          value
        }
        if (!opened.await().send(encoded)) throw Disconnected()
        reply.await()
      } ?: throw IOException()
      if (result["success"] == JsonPrimitive(false)) {
        val error = result.string("error") ?: throw IOException()
        if (commandId != null && (error.startsWith("Command outcome is unknown") ||
            error.startsWith("Could not verify the previous command result") ||
            listOf("uncertain", "delivery is unknown", "still being delivered", "timed out",
              "connection closed", "disposed", "saving its status failed", "delivery has not been confirmed").any { error.contains(it, ignoreCase = true) })) throw UnknownDelivery()
        if (channel.startsWith("atlas:") && listOf("not available to paired devices", "Unknown channel", "No handler")
            .any { error.contains(it, true) }) throw AtlasUnsupported()
        if (channel == "runs:continue" && (error.contains("already has an active response", true) ||
            error.contains("already starting a response", true))) throw ResponseBusy()
        throw Refused()
      }
      if (result["success"] != JsonPrimitive(true)) throw IOException()
      return result["data"] ?: JsonNull
    } finally {
      pending.remove(id)
    }
  }

  override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) =
    close(if (response?.code in listOf(401, 403)) Unauthorized() else Disconnected())
  override fun onClosing(webSocket: WebSocket, code: Int, reason: String) = close()

  fun close(error: Exception = Disconnected()) {
    if (!closed.compareAndSet(false, true)) return
    if (!opened.completeExceptionally(error)) {
      // The socket is already open and owned by this RPC instance.
      socketRef?.cancel()
    }
    pending.values.forEach { it.completeExceptionally(error) }
    events.close(error)
  }

  @Volatile private var socketRef: WebSocket? = null
}
