package com.neckrescue.app.tracking

import kotlin.math.abs
import kotlin.math.max

object PostureMetric {
    fun headForwardRatio(points: Map<AnchorKind, SensorPoint>, rotationDegrees: Int): Float {
        val head = points[AnchorKind.HEAD] ?: return 0f
        val shoulder = points[AnchorKind.SHOULDER] ?: return 0f
        val h = CoordinateMapper.sensorToDisplay(head, rotationDegrees, true)
        val s = CoordinateMapper.sensorToDisplay(shoulder, rotationDegrees, true)
        val scale = max(0.08f, abs(h.y - s.y))
        return abs(h.x - s.x) / scale
    }
}
