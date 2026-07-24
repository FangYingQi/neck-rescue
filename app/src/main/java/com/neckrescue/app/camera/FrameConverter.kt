package com.neckrescue.app.camera

import android.graphics.ImageFormat
import android.graphics.Rect
import android.graphics.YuvImage
import androidx.camera.core.ImageProxy
import com.neckrescue.app.tracking.GrayFrame
import java.io.ByteArrayOutputStream

object FrameConverter {
    fun grayFrame(image: ImageProxy): GrayFrame {
        val plane = image.planes[0]
        val buffer = plane.buffer.duplicate()
        val width = image.width
        val height = image.height
        val output = ByteArray(width * height)
        val rowStride = plane.rowStride
        val pixelStride = plane.pixelStride
        for (row in 0 until height) {
            val rowStart = row * rowStride
            for (column in 0 until width) {
                output[row * width + column] = buffer.get(rowStart + column * pixelStride)
            }
        }
        return GrayFrame(
            width = width,
            height = height,
            data = output,
            rotationDegrees = image.imageInfo.rotationDegrees,
            timestampNanos = image.imageInfo.timestamp,
        )
    }

    fun jpeg(image: ImageProxy, quality: Int = 65): ByteArray? {
        if (image.format != ImageFormat.YUV_420_888 || image.planes.size < 3) return null
        val width = image.width
        val height = image.height
        val nv21 = ByteArray(width * height * 3 / 2)
        copyLuma(image, nv21)
        copyChroma(image, nv21, width * height)
        return ByteArrayOutputStream().use { stream ->
            val encoded = YuvImage(nv21, ImageFormat.NV21, width, height, null)
                .compressToJpeg(Rect(0, 0, width, height), quality, stream)
            if (encoded) stream.toByteArray() else null
        }
    }

    private fun copyLuma(image: ImageProxy, output: ByteArray) {
        val plane = image.planes[0]
        val buffer = plane.buffer.duplicate()
        for (row in 0 until image.height) {
            val rowStart = row * plane.rowStride
            for (column in 0 until image.width) {
                output[row * image.width + column] = buffer.get(rowStart + column * plane.pixelStride)
            }
        }
    }

    private fun copyChroma(image: ImageProxy, output: ByteArray, offset: Int) {
        val u = image.planes[1]
        val v = image.planes[2]
        val uBuffer = u.buffer.duplicate()
        val vBuffer = v.buffer.duplicate()
        var target = offset
        for (row in 0 until image.height / 2) {
            for (column in 0 until image.width / 2) {
                output[target++] = vBuffer.get(row * v.rowStride + column * v.pixelStride)
                output[target++] = uBuffer.get(row * u.rowStride + column * u.pixelStride)
            }
        }
    }
}

