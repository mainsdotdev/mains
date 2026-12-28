package dev.mains.android.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import dev.mains.android.R

@Composable
internal fun PairingArtwork() {
  val colors = MaterialTheme.colorScheme
  Box(Modifier.size(280.dp, 220.dp)) {
    Canvas(Modifier.fillMaxSize()) {
      scale(size.width / 280f, size.height / 220f, pivot = Offset.Zero) {
        val blue = colors.primary
        val center = Offset(140f, 108f)
        for (radius in listOf(99f, 76f, 53f)) {
          drawCircle(blue.copy(alpha = .045f), radius, center)
          drawCircle(blue.copy(alpha = .12f), radius, center, style = Stroke(1f))
        }
        listOf(Offset(66f, 42f), Offset(202f, 62f), Offset(113f, 181f)).forEach {
          drawCircle(blue.copy(alpha = .75f), 3f, it)
        }
        fun device(x: Float, y: Float, width: Float, height: Float, radius: Float) {
          val top = Offset(x, y)
          val bounds = Size(width, height)
          val corners = CornerRadius(radius)
          drawRoundRect(blue.copy(alpha = .13f), top + Offset(0f, 5f), bounds, corners)
          drawRoundRect(colors.surface, top, bounds, corners)
          drawRoundRect(blue, top, bounds, corners, style = Stroke(3.6f))
        }
        device(56f, 65f, 139f, 87f, 9f)
        drawLine(blue, Offset(45f, 153f), Offset(205f, 153f), 6f, StrokeCap.Round)
        device(177f, 91f, 47f, 82f, 10f)
        drawLine(blue, Offset(196f, 98f), Offset(205f, 98f), 2.6f, StrokeCap.Round)
        drawLine(blue, Offset(195f, 166f), Offset(206f, 166f), 2.6f, StrokeCap.Round)
      }
    }
    Icon(painterResource(R.drawable.ic_mains), null,
      Modifier.offset(103.dp, 90.dp).size(45.dp, 37.dp), tint = colors.primary)
    Icon(painterResource(R.drawable.ic_scan), null,
      Modifier.offset(188.dp, 119.dp).size(25.dp), tint = colors.primary)
  }
}
