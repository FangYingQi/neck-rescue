package com.neckrescue.app.tracking

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PostureMetricTest {
    @Test
    fun forwardOffsetIsPositiveFromEitherCameraSide() {
        val torso = SensorPoint(0.50f, 0.70f)
        val shoulder = SensorPoint(0.50f, 0.50f)
        val leftBaseline = anchors(SensorPoint(0.45f, 0.35f), shoulder, torso)
        val leftForward = anchors(SensorPoint(0.35f, 0.35f), shoulder, torso)
        val rightBaseline = anchors(SensorPoint(0.55f, 0.35f), shoulder, torso)
        val rightForward = anchors(SensorPoint(0.65f, 0.35f), shoulder, torso)

        val leftOffset = PostureMetric.headForwardRatio(leftForward, 0) - PostureMetric.headForwardRatio(leftBaseline, 0)
        val rightOffset = PostureMetric.headForwardRatio(rightForward, 0) - PostureMetric.headForwardRatio(rightBaseline, 0)

        assertTrue(leftOffset > 0.10f)
        assertTrue(rightOffset > 0.10f)
        assertEquals(leftOffset, rightOffset, 0.0001f)
    }

    private fun anchors(head: SensorPoint, shoulder: SensorPoint, torso: SensorPoint) = mapOf(
        AnchorKind.HEAD to head,
        AnchorKind.SHOULDER to shoulder,
        AnchorKind.TORSO to torso,
    )
}
