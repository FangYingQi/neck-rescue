package com.neckrescue.app.ui

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.pm.PackageManager
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.neckrescue.app.MonitorUiState
import com.neckrescue.app.MonitorViewModel
import com.neckrescue.app.camera.CameraPreview

@Composable
fun MonitorScreen(viewModel: MonitorViewModel) {
    val context = LocalContext.current
    val state by viewModel.state.collectAsStateWithLifecycle()
    AlertEffect(state)

    var cameraGranted by remember {
        mutableStateOf(ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
    }
    val permissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        cameraGranted = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        viewModel.setPermissionDenied(!cameraGranted)
        viewModel.startRemoteServer()
    }
    LaunchedEffect(Unit) {
        val permissions = buildList {
            if (!cameraGranted) add(Manifest.permission.CAMERA)
            if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(context, Manifest.permission.NEARBY_WIFI_DEVICES) != PackageManager.PERMISSION_GRANTED) {
                add(Manifest.permission.NEARBY_WIFI_DEVICES)
            }
        }
        if (permissions.isEmpty()) viewModel.startRemoteServer() else permissionLauncher.launch(permissions.toTypedArray())
    }

    BoxWithConstraints(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).safeDrawingPadding()) {
        if (!cameraGranted) {
            PairingScreen(state, Modifier.align(Alignment.Center))
        } else if (maxWidth > maxHeight) {
            Row(Modifier.fillMaxSize()) {
                CameraHalf(viewModel, Modifier.weight(1f).fillMaxSize())
                PairingScreen(state, Modifier.weight(1f).fillMaxSize())
            }
        } else {
            Column(Modifier.fillMaxSize()) {
                CameraHalf(viewModel, Modifier.weight(1f).fillMaxWidth())
                PairingScreen(state, Modifier.weight(1f).fillMaxWidth())
            }
        }
    }
}

@Composable
private fun CameraHalf(viewModel: MonitorViewModel, modifier: Modifier = Modifier) {
    Box(modifier.background(Color.Black)) {
        CameraPreview(viewModel, Modifier.fillMaxSize())
    }
}

@Composable
private fun PairingScreen(state: MonitorUiState, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val endpoint = state.endpoint
    val pairedUrl = endpoint?.let { "${it.address}/?token=${it.pairingCode}" }
    val qr = remember(pairedUrl) { pairedUrl?.let { qrCode(it, 512) } }

    BoxWithConstraints(modifier) {
        val compact = maxHeight < 420.dp
        val qrSize = if (compact) 118.dp else 160.dp
        Column(
            modifier = Modifier.align(Alignment.Center).widthIn(max = 560.dp).fillMaxWidth().padding(horizontal = 24.dp, vertical = 14.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
        if (state.permissionDenied) {
            Text("请授予摄像头和附近设备权限", color = MaterialTheme.colorScheme.error, fontSize = 20.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(12.dp))
            Text("授权后重新打开应用。", color = Color(0xFFAAB8AE))
            return@Column
        }

        if (pairedUrl == null || qr == null) {
            Text("正在生成局域网连接地址…", fontSize = 20.sp, fontWeight = FontWeight.Bold)
            return@Column
        }

        Spacer(Modifier.height(if (compact) 5.dp else 9.dp))
        Text(
            text = "救救脖子",
            color = Color.White,
            fontSize = if (compact) 20.sp else 24.sp,
            fontWeight = FontWeight.Black,
        )
        Spacer(Modifier.height(if (compact) 8.dp else 12.dp))

        Image(
            bitmap = qr,
            contentDescription = "监督网站二维码",
            modifier = Modifier.size(qrSize).background(Color(0xFFF3F8F4), RoundedCornerShape(24.dp)).padding(10.dp),
            contentScale = ContentScale.Fit,
        )
        Spacer(Modifier.height(if (compact) 9.dp else 13.dp))
        Text(
            text = pairedUrl,
            modifier = Modifier
                .fillMaxWidth()
                .background(Color(0xFF18221C), RoundedCornerShape(16.dp))
                .clickable {
                    context.getSystemService(ClipboardManager::class.java)
                        .setPrimaryClip(ClipData.newPlainText("救救脖子监督网址", pairedUrl))
                    Toast.makeText(context, "网址已复制", Toast.LENGTH_SHORT).show()
                }
                .padding(horizontal = 18.dp, vertical = 16.dp),
            color = MaterialTheme.colorScheme.primary,
            fontSize = 16.sp,
            fontWeight = FontWeight.Bold,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(9.dp))
        Text("点击网址复制", color = Color(0xFF91A097), fontSize = 13.sp)
        }
    }
}

@Composable
private fun AlertEffect(state: MonitorUiState) {
    val context = LocalContext.current
    LaunchedEffect(state.snapshot.warning, state.soundEnabled) {
        if (!state.snapshot.warning) return@LaunchedEffect
        while (true) {
            if (state.soundEnabled) {
                ToneGenerator(AudioManager.STREAM_NOTIFICATION, 80).also { tone ->
                    tone.startTone(ToneGenerator.TONE_PROP_BEEP2, 380)
                    kotlinx.coroutines.delay(460)
                    tone.release()
                }
            }
            context.getSystemService(Vibrator::class.java)
                ?.vibrate(VibrationEffect.createOneShot(260, VibrationEffect.DEFAULT_AMPLITUDE))
            kotlinx.coroutines.delay(4_500)
        }
    }
}
