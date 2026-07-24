package com.neckrescue.app.tracking

enum class AnchorKind { HEAD, SHOULDER, TORSO }

enum class TrackingPhase { IDLE, SELECTING, TRACKING, SUSPECT, LOST, PAUSED }

data class SensorPoint(val x: Float, val y: Float) {
    fun clamped() = SensorPoint(x.coerceIn(0f, 1f), y.coerceIn(0f, 1f))
}

data class AnchorObservation(
    val kind: AnchorKind,
    val point: SensorPoint,
    val confidence: Float,
    val tracked: Boolean,
)

data class AiLandmark(
    val name: String,
    val label: String,
    val point: SensorPoint,
    val confidence: Float,
    val face: Boolean,
)

data class AiPoseResult(
    val anchors: List<AnchorObservation> = emptyList(),
    val landmarks: List<AiLandmark> = emptyList(),
    val faceOrientation: Float? = null,
    val visibleSide: String? = null,
)

data class TrackingSnapshot(
    val sequence: Long = 0,
    val timestampNanos: Long = 0,
    val frameWidth: Int = 640,
    val frameHeight: Int = 480,
    val rotationDegrees: Int = 0,
    val mirrored: Boolean = true,
    val phase: TrackingPhase = TrackingPhase.IDLE,
    val anchors: List<AnchorObservation> = emptyList(),
    val quality: Int = 0,
    val forwardOffset: Float = 0f,
    val warning: Boolean = false,
)

data class GrayFrame(
    val width: Int,
    val height: Int,
    val data: ByteArray,
    val rotationDegrees: Int,
    val timestampNanos: Long,
)
