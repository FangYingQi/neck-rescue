package com.neckrescue.app.camera

import android.annotation.SuppressLint
import androidx.camera.core.AspectRatio
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.neckrescue.app.MonitorViewModel
import com.neckrescue.app.tracking.AiPoseResult
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.pose.PoseDetection
import com.google.mlkit.vision.pose.accurate.AccuratePoseDetectorOptions
import java.util.concurrent.Executors

@Composable
@SuppressLint("UnsafeOptInUsageError")
fun CameraPreview(viewModel: MonitorViewModel, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val executor = remember { Executors.newSingleThreadExecutor() }
    val poseDetector = remember {
        PoseDetection.getClient(
            AccuratePoseDetectorOptions.Builder()
                .setDetectorMode(AccuratePoseDetectorOptions.STREAM_MODE)
                .build(),
        )
    }
    val previewView = remember {
        PreviewView(context).apply {
            scaleType = PreviewView.ScaleType.FILL_CENTER
            implementationMode = PreviewView.ImplementationMode.COMPATIBLE
        }
    }

    AndroidView(factory = { previewView }, modifier = modifier)

    DisposableEffect(lifecycleOwner) {
        val future = ProcessCameraProvider.getInstance(context)
        val listener = Runnable {
            runCatching {
                val provider = future.get()
                val resolutionSelector = ResolutionSelector.Builder()
                    .setAspectRatioStrategy(
                        AspectRatioStrategy(
                            AspectRatio.RATIO_4_3,
                            AspectRatioStrategy.FALLBACK_RULE_AUTO,
                        ),
                    )
                    .build()
                val preview = Preview.Builder()
                    .setResolutionSelector(resolutionSelector)
                    .build()
                    .also { it.surfaceProvider = previewView.surfaceProvider }
                var lastAnalysis = 0L
                var lastJpeg = 0L
                val analysis = ImageAnalysis.Builder()
                    .setResolutionSelector(resolutionSelector)
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .build()
                    .also { useCase ->
                        useCase.setAnalyzer(executor) { image ->
                            val now = System.nanoTime()
                            if (now - lastAnalysis < 80_000_000L) {
                                image.close()
                                return@setAnalyzer
                            }
                            lastAnalysis = now
                            val frame = FrameConverter.grayFrame(image)
                            val jpeg = if (now - lastJpeg >= 180_000_000L) {
                                lastJpeg = now
                                FrameConverter.jpeg(image, viewModel.streamJpegQuality())
                            } else null
                            val mediaImage = image.image
                            if (mediaImage == null) {
                                viewModel.onMlPoseFrame(frame, jpeg, AiPoseResult())
                                image.close()
                            } else {
                                poseDetector.process(InputImage.fromMediaImage(mediaImage, image.imageInfo.rotationDegrees))
                                    .addOnSuccessListener(executor) { pose ->
                                        viewModel.onMlPoseFrame(frame, jpeg, MlPoseAnchorExtractor.extract(pose, frame))
                                    }
                                    .addOnFailureListener(executor) {
                                        viewModel.onMlPoseFrame(frame, jpeg, AiPoseResult())
                                    }
                                    .addOnCompleteListener(executor) { image.close() }
                            }
                        }
                    }
                provider.unbindAll()
                provider.bindToLifecycle(lifecycleOwner, CameraSelector.DEFAULT_FRONT_CAMERA, preview, analysis)
                viewModel.setCameraReady(true)
            }.onFailure {
                viewModel.setCameraReady(false)
            }
        }
        future.addListener(listener, ContextCompat.getMainExecutor(context))
        onDispose {
            runCatching { future.get().unbindAll() }
            executor.shutdownNow()
            poseDetector.close()
            viewModel.setCameraReady(false)
        }
    }
}
