package dev.mains.android

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.mains.android.ui.Conversations
import dev.mains.android.ui.Pairing

class MainActivity : ComponentActivity() {
  private val model by viewModels<MainsViewModel>()

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge()
    setContent {
      val state by model.screen.collectAsStateWithLifecycle()
      MainsTheme {
        Surface(Modifier.fillMaxSize()) {
          Box(Modifier.safeDrawingPadding()) {
            val session = state.session
            if (session == null) Pairing(state, model::pair, model::demo)
            else Conversations(session, model::forget, state.error)
          }
        }
      }
    }
  }
}

@Composable
internal fun MainsTheme(content: @Composable () -> Unit) {
  val colors = if (isSystemInDarkTheme()) darkColorScheme(
    primary = Color(0xff70b4ff), onPrimary = Color(0xff002c56),
    primaryContainer = Color(0xff163352), onPrimaryContainer = Color(0xffd4e7ff),
    secondary = Color(0xffc7c7cc), onSecondary = Color.Black,
    secondaryContainer = Color(0xff343438), onSecondaryContainer = Color.White,
    surface = Color.Black, onSurface = Color.White, background = Color.Black, onBackground = Color.White,
    surfaceDim = Color.Black, surfaceBright = Color(0xff38383a), surfaceTint = Color.Transparent,
    surfaceContainerLowest = Color.Black, surfaceContainerLow = Color(0xff1c1c1e),
    surfaceContainer = Color(0xff212123), surfaceContainerHigh = Color(0xff2c2c2e),
    surfaceContainerHighest = Color(0xff39393c), surfaceVariant = Color(0xff2c2c2e),
    onSurfaceVariant = Color(0xff9b9ba2), outlineVariant = Color(0xff38383a), outline = Color(0xff77777d),
    inverseSurface = Color.White, inverseOnSurface = Color.Black,
  ) else lightColorScheme(
    primary = Color(0xff0169cc), onPrimary = Color.White,
    primaryContainer = Color(0xffe1efff), onPrimaryContainer = Color(0xff003871),
    secondaryContainer = Color(0xffe7e7eb), onSecondaryContainer = Color(0xff171719),
    surface = Color.White, onSurface = Color(0xff101012), background = Color.White, onBackground = Color(0xff101012),
    surfaceContainerLowest = Color.White, surfaceContainerLow = Color(0xfff4f4f6),
    surfaceContainer = Color(0xfff0f0f2), surfaceContainerHigh = Color(0xffe9e9ec),
    surfaceContainerHighest = Color(0xffe0e0e4), surfaceTint = Color.Transparent,
    surfaceVariant = Color(0xffe6e6ea), onSurfaceVariant = Color(0xff64646b),
    outlineVariant = Color(0xffdadade), outline = Color(0xff85858d),
    inverseSurface = Color(0xff111113), inverseOnSurface = Color.White,
  )
  val type = remember {
    val base = Typography()
    base.copy(
      bodyLarge = base.bodyLarge.copy(fontSize = 16.sp, lineHeight = 23.sp, letterSpacing = 0.sp),
      bodyMedium = base.bodyMedium.copy(fontSize = 15.sp, lineHeight = 21.sp, letterSpacing = 0.sp),
      bodySmall = base.bodySmall.copy(fontSize = 13.sp, lineHeight = 18.sp, letterSpacing = 0.sp),
      labelLarge = base.labelLarge.copy(letterSpacing = 0.sp),
      titleMedium = base.titleMedium.copy(fontWeight = FontWeight.SemiBold, letterSpacing = 0.sp),
      titleLarge = base.titleLarge.copy(fontSize = 21.sp, lineHeight = 28.sp, fontWeight = FontWeight.SemiBold),
    )
  }
  MaterialTheme(colorScheme = colors, typography = type, content = content)
}
