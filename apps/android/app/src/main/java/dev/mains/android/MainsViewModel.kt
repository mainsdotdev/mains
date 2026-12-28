package dev.mains.android

import android.app.Application
import android.os.Build
import java.io.File
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import dev.mains.android.core.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import okhttp3.HttpUrl

internal data class Screen(
  val session: ChatSession? = null,
  val loading: Boolean = false,
  val error: Int? = null,
)

internal class MainsViewModel(app: Application) : AndroidViewModel(app) {
  private val store = PairingStore(app)
  private val client = MainsClient()
  private val current = MutableStateFlow(Screen())
  private var demoScope: CoroutineScope? = null
  val screen = current.asStateFlow()

  init {
    load {
      // A killed process cannot run the preview's normal close callback.
      withContext(Dispatchers.IO) {
        File(app.cacheDir, "outputs").listFiles()?.forEach { if (it.isFile) it.delete() }
      }
      store.load()?.let(::open)
    }
  }

  private fun load(action: suspend () -> Unit) {
    if (current.value.loading) return
    current.value = current.value.copy(loading = true, error = null)
    viewModelScope.launch {
      try {
        action()
        current.value = current.value.copy(loading = false)
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (failure: Exception) {
        val reason = when (failure) {
          is Refused -> R.string.code_refused
          is Incompatible -> R.string.incompatible
          else -> R.string.connection_failed
        }
        current.value = current.value.copy(loading = false, error = reason)
      }
    }
  }

  private fun open(computer: Computer) {
    current.value = Screen(ChatSession(viewModelScope, computer.name, cache = store) { client.connect(computer) })
  }

  fun pair(endpoint: HttpUrl, code: String) = load {
    val saved = client.pair(endpoint, code, Build.MODEL, BuildConfig.VERSION_NAME)
    store.save(saved)
    open(saved)
  }

  fun demo() {
    if (current.value.loading || current.value.session != null) return
    val app = getApplication<Application>()
    val scope = CoroutineScope(viewModelScope.coroutineContext + SupervisorJob(viewModelScope.coroutineContext[Job]))
    demoScope = scope
    val backend = DemoBackend(scope, { asset -> app.assets.open(asset).use { it.readBytes() } }, app::getString)
    current.value = Screen(ChatSession(viewModelScope, app.getString(R.string.demo), demo = true) { backend })
  }

  fun forget() = load {
    val session = current.value.session ?: return@load
    if (!session.demo) store.forget()
    session.dispose()
    demoScope?.cancel()
    demoScope = null
    current.value = Screen()
  }
}
