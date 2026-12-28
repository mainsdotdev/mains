package dev.mains.android.ui

import android.Manifest.permission.ACCESS_LOCAL_NETWORK
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import dev.mains.android.BuildConfig
import dev.mains.android.R
import dev.mains.android.Screen
import dev.mains.android.core.PairingLink
import dev.mains.android.core.isLocalAddress
import okhttp3.HttpUrl

@Composable
internal fun Pairing(state: Screen, pair: (HttpUrl, String) -> Unit, demo: () -> Unit) {
  val context = LocalContext.current
  var manual by remember { mutableStateOf(false) }
  var error by remember { mutableStateOf<Int?>(null) }
  var review by remember { mutableStateOf<PairingLink?>(null) }
  var selected by remember { mutableIntStateOf(0) }

  fun read(input: String) {
    selected = 0
    review = PairingLink.parse(input, BuildConfig.DEBUG)
    error = if (review == null) R.string.invalid_link else null
  }
  fun connect() {
    review?.let { pair(it.endpoints[selected], it.code) }
    review = null
    error = null
  }
  val permission = rememberLauncherForActivityResult(RequestPermission()) { granted ->
    if (granted) connect() else {
      review = null
      error = R.string.network_denied
    }
  }

  Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
    Column(
      Modifier.widthIn(max = 460.dp).fillMaxSize().verticalScroll(rememberScrollState())
        .padding(horizontal = 28.dp, vertical = 24.dp),
      horizontalAlignment = Alignment.CenterHorizontally,
    ) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(painterResource(R.drawable.ic_mains), null, Modifier.width(25.dp).height(21.dp))
        Spacer(Modifier.width(8.dp))
        Text("Mains", fontWeight = FontWeight.Bold, fontSize = 23.sp, letterSpacing = (-0.7).sp)
      }
      Spacer(Modifier.weight(1f))
      PairingArtwork()
      Text(stringResource(R.string.pair_title), style = MaterialTheme.typography.headlineMedium,
        fontWeight = FontWeight.Bold, letterSpacing = (-0.6).sp, textAlign = TextAlign.Center)
      Spacer(Modifier.height(12.dp))
      Text(stringResource(R.string.pair_body), textAlign = TextAlign.Center,
        style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
      Spacer(Modifier.height(28.dp))
      Spacer(Modifier.weight(1.1f))
      if (state.loading) {
        CircularProgressIndicator()
        Spacer(Modifier.height(16.dp))
      } else {
        (error ?: state.error)?.let {
          Text(stringResource(it), Modifier.padding(bottom = 16.dp), color = MaterialTheme.colorScheme.error,
            textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyMedium)
        }
        Button(onClick = {
          error = null
          val options = GmsBarcodeScannerOptions.Builder()
            .setBarcodeFormats(Barcode.FORMAT_QR_CODE).enableAutoZoom().build()
          GmsBarcodeScanning.getClient(context, options).startScan()
            .addOnSuccessListener { read(it.rawValue.orEmpty()) }
            .addOnFailureListener { error = R.string.scanner_failed }
        }, modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp)) {
          Icon(painterResource(R.drawable.ic_scan), null)
          Spacer(Modifier.width(12.dp))
          Text(stringResource(R.string.scan), fontSize = 16.sp)
        }
        Spacer(Modifier.height(12.dp))
        FilledTonalButton(onClick = { manual = true; error = null },
          modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp),
          colors = ButtonDefaults.filledTonalButtonColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainer,
            contentColor = MaterialTheme.colorScheme.onSurface)) {
          Icon(painterResource(R.drawable.ic_link), null)
          Spacer(Modifier.width(12.dp))
          Text(stringResource(R.string.paste), fontSize = 16.sp)
        }
        Spacer(Modifier.height(12.dp))
        TextButton(onClick = demo) { Text(stringResource(R.string.try_demo)) }
      }
    }
  }
  if (manual) {
    var input by remember { mutableStateOf("") }
    AlertDialog(
      onDismissRequest = { manual = false },
      title = { Text(stringResource(R.string.paste)) },
      text = {
        OutlinedTextField(value = input, onValueChange = { input = it.take(16_384) },
          label = { Text(stringResource(R.string.link_label)) },
          placeholder = { Text("mains://pair#…") }, singleLine = true,
          keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
          visualTransformation = PasswordVisualTransformation())
      },
      dismissButton = { TextButton(onClick = { manual = false }) { Text(stringResource(R.string.cancel)) } },
      confirmButton = {
        TextButton(enabled = input.isNotBlank(), onClick = { manual = false; read(input) }) {
          Text(stringResource(R.string.review))
        }
      },
    )
  }
  review?.let { link ->
    val target = link.endpoints[selected]
    AlertDialog(
      onDismissRequest = { review = null },
      title = { Text(stringResource(R.string.confirm_title)) },
      text = {
        Column(Modifier.verticalScroll(rememberScrollState())) {
          Text(stringResource(R.string.check_address))
          link.endpoints.forEachIndexed { index, endpoint ->
            Row(Modifier.fillMaxWidth().heightIn(min = 52.dp)
              .selectable(index == selected, role = Role.RadioButton, onClick = { selected = index }),
              verticalAlignment = Alignment.CenterVertically) {
              RadioButton(selected == index, null)
              Spacer(Modifier.width(12.dp))
              Text(endpoint.toString())
            }
          }
          if (!target.isHttps) Text(stringResource(R.string.debug_warning), color = MaterialTheme.colorScheme.error)
        }
      },
      dismissButton = { TextButton(onClick = { review = null }) { Text(stringResource(R.string.cancel)) } },
      confirmButton = {
        Button(onClick = {
          if (Build.VERSION.SDK_INT >= 37 && target.isLocalAddress &&
            context.checkSelfPermission(ACCESS_LOCAL_NETWORK) != PackageManager.PERMISSION_GRANTED) {
            permission.launch(ACCESS_LOCAL_NETWORK)
          } else connect()
        }) { Text(stringResource(R.string.connect)) }
      },
    )
  }
}
