package com.neckrescue.app.tracking

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

class PatchTrackingEngineTest {
    private val points = mapOf(
        AnchorKind.HEAD to SensorPoint(0.28f, 0.28f),
        AnchorKind.SHOULDER to SensorPoint(0.52f, 0.55f),
        AnchorKind.TORSO to SensorPoint(0.61f, 0.78f),
    )

    @Test
    fun immutableTemplatesFollowSmallTranslation() {
        val tracker = PatchTrackingEngine()
        assertTrue(tracker.initialize(frame(), points))
        val shifted = frame(shiftX = 5, shiftY = 3, timestamp = 2)
        val result = tracker.update(shifted)
        assertTrue("result=$result", result.quality >= 60)
        assertEquals(TrackingPhase.TRACKING, result.phase)
        result.anchors.forEach { observation ->
            val original = points.getValue(observation.kind)
            val expectedX = original.x + 5f / 159f
            val expectedY = original.y + 3f / 119f
            assertTrue("${observation.kind} x=${observation.point.x}, expected=$expectedX, result=$result", abs(observation.point.x - expectedX) < 0.025f)
            assertTrue("${observation.kind} y=${observation.point.y}, expected=$expectedY, result=$result", abs(observation.point.y - expectedY) < 0.025f)
        }
    }

    @Test
    fun trackerReturnsToOriginalReferenceAfterTemporaryLoss() {
        val tracker = PatchTrackingEngine()
        assertTrue(tracker.initialize(frame(), points))
        repeat(20) { tracker.update(blankFrame(it.toLong() + 2)) }
        val recovered = tracker.update(frame(shiftX = 7, shiftY = 0, timestamp = 30))
        assertTrue("recovered=$recovered", recovered.quality >= 45)
        assertTrue(recovered.phase == TrackingPhase.TRACKING || recovered.phase == TrackingPhase.SUSPECT)
    }

    private fun frame(shiftX: Int = 0, shiftY: Int = 0, timestamp: Long = 1): GrayFrame {
        val width = 160
        val height = 120
        val pixels = ByteArray(width * height)
        for (y in 0 until height) for (x in 0 until width) {
            val sourceX = x - shiftX
            val sourceY = y - shiftY
            val value = if (sourceX in 0 until width && sourceY in 0 until height) sourcePixel(sourceX, sourceY) else 127
            pixels[y * width + x] = value.toByte()
        }
        return GrayFrame(width, height, pixels, 0, timestamp)
    }

    private fun blankFrame(timestamp: Long) = GrayFrame(160, 120, ByteArray(160 * 120) { 127.toByte() }, 0, timestamp)

    private fun sourcePixel(x: Int, y: Int): Int {
        var value = 35 + ((x * 3 + y * 2) % 55)
        val centers = points.values.map { (it.x * 159).toInt() to (it.y * 119).toInt() }
        centers.forEachIndexed { index, center ->
            val dx = x - center.first
            val dy = y - center.second
            when (index) {
                0 -> if (dx * dx + dy * dy < 12 * 12) value += 105 - (kotlin.math.sqrt((dx * dx + dy * dy).toDouble()) * 5).toInt()
                1 -> if (kotlin.math.abs(dy - dx / 2) < 3 && kotlin.math.abs(dx) < 15) value += 125
                2 -> if ((kotlin.math.abs(dx) < 3 || kotlin.math.abs(dy) < 3) && kotlin.math.abs(dx) < 14 && kotlin.math.abs(dy) < 14) value += 115
            }
        }
        return value.coerceIn(0, 255)
    }
}
