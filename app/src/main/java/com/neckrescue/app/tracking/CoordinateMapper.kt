package com.neckrescue.app.tracking

import kotlin.math.max

object CoordinateMapper {
    data class Viewport(val width: Float, val height: Float)

    fun sensorToDisplay(point: SensorPoint, rotationDegrees: Int, mirrored: Boolean): SensorPoint {
        val rotated = when (normalizedRotation(rotationDegrees)) {
            90 -> SensorPoint(1f - point.y, point.x)
            180 -> SensorPoint(1f - point.x, 1f - point.y)
            270 -> SensorPoint(point.y, 1f - point.x)
            else -> point
        }
        return if (mirrored) SensorPoint(1f - rotated.x, rotated.y) else rotated
    }

    fun displayToSensor(point: SensorPoint, rotationDegrees: Int, mirrored: Boolean): SensorPoint {
        val unmirrored = if (mirrored) SensorPoint(1f - point.x, point.y) else point
        return when (normalizedRotation(rotationDegrees)) {
            90 -> SensorPoint(unmirrored.y, 1f - unmirrored.x)
            180 -> SensorPoint(1f - unmirrored.x, 1f - unmirrored.y)
            270 -> SensorPoint(1f - unmirrored.y, unmirrored.x)
            else -> unmirrored
        }.clamped()
    }

    fun viewToDisplay(
        x: Float,
        y: Float,
        view: Viewport,
        frameWidth: Int,
        frameHeight: Int,
        rotationDegrees: Int,
    ): SensorPoint {
        val rotated = normalizedRotation(rotationDegrees) in setOf(90, 270)
        val imageWidth = if (rotated) frameHeight.toFloat() else frameWidth.toFloat()
        val imageHeight = if (rotated) frameWidth.toFloat() else frameHeight.toFloat()
        val scale = max(view.width / imageWidth, view.height / imageHeight)
        val shownWidth = imageWidth * scale
        val shownHeight = imageHeight * scale
        val left = (view.width - shownWidth) / 2f
        val top = (view.height - shownHeight) / 2f
        return SensorPoint((x - left) / shownWidth, (y - top) / shownHeight).clamped()
    }

    fun displayToView(
        point: SensorPoint,
        view: Viewport,
        frameWidth: Int,
        frameHeight: Int,
        rotationDegrees: Int,
    ): Pair<Float, Float> {
        val rotated = normalizedRotation(rotationDegrees) in setOf(90, 270)
        val imageWidth = if (rotated) frameHeight.toFloat() else frameWidth.toFloat()
        val imageHeight = if (rotated) frameWidth.toFloat() else frameHeight.toFloat()
        val scale = max(view.width / imageWidth, view.height / imageHeight)
        val shownWidth = imageWidth * scale
        val shownHeight = imageHeight * scale
        val left = (view.width - shownWidth) / 2f
        val top = (view.height - shownHeight) / 2f
        return left + point.x * shownWidth to top + point.y * shownHeight
    }

    private fun normalizedRotation(value: Int) = ((value % 360) + 360) % 360
}

