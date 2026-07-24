package com.neckrescue.app.tracking

import kotlin.math.abs

object HeadTurnGuard {
    fun isTurned(
        baselineOrientation: Float?,
        currentOrientation: Float?,
        baselineSide: String?,
        currentSide: String?,
        threshold: Float,
    ): Boolean {
        if (baselineOrientation == null || currentOrientation == null) return false
        val delta = abs(currentOrientation - baselineOrientation)
        val visibleSideChanged = baselineSide != null &&
            currentSide != null &&
            baselineSide != currentSide
        return delta > threshold || (visibleSideChanged && delta > threshold * 0.75f)
    }

    fun orientationDelta(baselineOrientation: Float?, currentOrientation: Float?): Float =
        if (baselineOrientation != null && currentOrientation != null) {
            abs(currentOrientation - baselineOrientation)
        } else 0f
}
