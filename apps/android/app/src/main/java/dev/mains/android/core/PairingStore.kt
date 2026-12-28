package dev.mains.android.core

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import okhttp3.HttpUrl.Companion.toHttpUrl

internal interface SettingsCache {
  suspend fun readAtlas(): JsonObject? = null
  suspend fun writeAtlas(value: JsonObject) = Unit
  suspend fun readChats(): SavedChats = SavedChats()
  suspend fun writeChats(index: SavedChats) = Unit
  suspend fun readSettings(account: String): Map<Pair<String, String>, ComposerSettings>
  suspend fun writeSettings(account: String, values: Map<Pair<String, String>, ComposerSettings>)
}

/** Pairing, preferences and the disposable chat search cache live outside backup. */
internal class PairingStore(context: Context) : SettingsCache {
  private val atlasFile = AtomicFile(File(context.noBackupFilesDir, "atlas.v1"))
  private val chatFile = AtomicFile(File(context.noBackupFilesDir, "search.v1"))
  private val settingsFile = AtomicFile(File(context.noBackupFilesDir, "composer.v1"))
  private val settingsLock = Mutex()
  private val file = AtomicFile(File(context.noBackupFilesDir, "computer.v1"))
  private val alias = "mains.pairing.v1"
  private val keys by lazy { KeyStore.getInstance("AndroidKeyStore").apply { load(null) } }

  private fun createKey(): SecretKey {
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(KeyGenParameterSpec.Builder(alias,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .build())
    return generator.generateKey()
  }

  suspend fun save(computer: Computer) = withContext(Dispatchers.IO) {
    settingsLock.withLock { settingsFile.delete(); chatFile.delete(); atlasFile.delete() }
    val data = buildJsonObject {
      put("endpoint", computer.endpoint.toString())
      put("id", computer.id)
      put("name", computer.name)
      put("token", computer.token)
    }
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, createKey())
    check(cipher.iv.size == 12)
    val bytes = cipher.iv + cipher.doFinal(data.toString().encodeToByteArray())
    val stream = file.startWrite()
    try {
      stream.write(bytes)
      file.finishWrite(stream)
    } catch (error: Exception) {
      file.failWrite(stream)
      throw error
    }
  }

  suspend fun load(): Computer? = withContext(Dispatchers.IO) {
    if (!file.baseFile.exists()) return@withContext null
    val bytes = file.readFully()
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, keys.getKey(alias, null), GCMParameterSpec(128, bytes, 0, 12))
    val data = Json.parseToJsonElement(cipher.doFinal(bytes, 12, bytes.size - 12).decodeToString()).jsonObject
    fun field(key: String) = data.getValue(key).jsonPrimitive.content
    Computer(field("endpoint").toHttpUrl(), field("id"), field("name"), field("token"))
  }

  // The pairing key changes on re-pair. Only allowlisted per-space preferences enter this cache.
  override suspend fun writeSettings(account: String, values: Map<Pair<String, String>, ComposerSettings>) =
    withContext(Dispatchers.IO) {
      settingsLock.withLock {
        val key = keys.getKey(alias, null) ?: return@withLock
        val data = buildJsonObject {
          put("account", account)
          putJsonArray("spaces") {
            values.forEach { (owner, settings) -> addJsonObject {
              put("space", owner.first)
              put("provider", owner.second)
              put("settings", settings.wire())
            } }
          }
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        check(cipher.iv.size == 12)
        val bytes = cipher.iv + cipher.doFinal(data.toString().encodeToByteArray())
        val stream = settingsFile.startWrite()
        try {
          stream.write(bytes)
          settingsFile.finishWrite(stream)
        } catch (error: Exception) {
          settingsFile.failWrite(stream)
          throw error
        }
      }
    }

  override suspend fun readSettings(account: String) = withContext(Dispatchers.IO) {
    settingsLock.withLock {
      if (!settingsFile.baseFile.exists()) return@withLock emptyMap()
      val bytes = settingsFile.readFully()
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, keys.getKey(alias, null), GCMParameterSpec(128, bytes, 0, 12))
      val data = Json.parseToJsonElement(cipher.doFinal(bytes, 12, bytes.size - 12).decodeToString()).jsonObject
      if (data.string("account") != account) return@withLock emptyMap()
      data.rows("spaces").mapNotNull { row ->
        val settings = ComposerSettings.parse(row["settings"]) ?: return@mapNotNull null
        (row.required("space") to row.required("provider")) to settings
      }.toMap()
    }
  }

  override suspend fun readChats(): SavedChats = withContext(Dispatchers.IO) {
    readCache(chatFile, 32 * 1024 * 1024)?.let { SavedChats.decode(it) } ?: SavedChats()
  }
  override suspend fun writeChats(index: SavedChats) = writeCache(chatFile, 32 * 1024 * 1024) { index.encode() }
  override suspend fun readAtlas() = readCache(atlasFile, ATLAS_METADATA_LIMIT)
  override suspend fun writeAtlas(value: JsonObject) = writeCache(atlasFile, ATLAS_METADATA_LIMIT) { value }

  private suspend fun readCache(target: AtomicFile, limit: Int): JsonObject? = withContext(Dispatchers.IO) {
    settingsLock.withLock {
      if (!target.baseFile.exists() || target.baseFile.length() > limit) return@withLock null
      val bytes = target.readFully()
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, keys.getKey(alias, null), GCMParameterSpec(128, bytes, 0, 12))
      cipher.updateAAD(target.baseFile.name.encodeToByteArray())
      val data = cipher.doFinal(bytes, 12, bytes.size - 12)
      Json.parseToJsonElement(data.decodeToString()).jsonObject
    }
  }

  private suspend fun writeCache(target: AtomicFile, limit: Int, value: () -> JsonObject) = withContext(Dispatchers.IO) {
    settingsLock.withLock {
      val key = keys.getKey(alias, null) ?: return@withLock
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, key)
      check(cipher.iv.size == 12)
      cipher.updateAAD(target.baseFile.name.encodeToByteArray())
      val bytes = cipher.iv + cipher.doFinal(value().toString().encodeToByteArray())
      check(bytes.size <= limit)
      val stream = target.startWrite()
      try {
        stream.write(bytes)
        target.finishWrite(stream)
      } catch (error: Exception) {
        target.failWrite(stream)
        throw error
      }
    }
  }

  suspend fun forget() = withContext(Dispatchers.IO) {
    settingsLock.withLock { settingsFile.delete(); chatFile.delete(); atlasFile.delete() }
    file.delete()
    if (keys.containsAlias(alias)) keys.deleteEntry(alias)
  }
}
