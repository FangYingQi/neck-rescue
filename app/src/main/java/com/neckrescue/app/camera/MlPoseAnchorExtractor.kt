package com.neckrescue.app.camera

import com.google.mlkit.vision.pose.Pose
import com.google.mlkit.vision.pose.PoseLandmark
import com.neckrescue.app.tracking.AiLandmark
import com.neckrescue.app.tracking.AiPoseResult
import com.neckrescue.app.tracking.AnchorKind
import com.neckrescue.app.tracking.AnchorObservation
import com.neckrescue.app.tracking.CoordinateMapper
import com.neckrescue.app.tracking.GrayFrame
import com.neckrescue.app.tracking.SensorPoint
import kotlin.math.hypot

object MlPoseAnchorExtractor {
    private data class LandmarkSpec(val type: Int, val name: String, val label: String, val face: Boolean = false)

    private val specs = listOf(
        LandmarkSpec(PoseLandmark.NOSE, "NOSE", "鼻", true),
        LandmarkSpec(PoseLandmark.LEFT_EYE_INNER, "LEFT_EYE_INNER", "左眼内", true),
        LandmarkSpec(PoseLandmark.LEFT_EYE, "LEFT_EYE", "左眼", true),
        LandmarkSpec(PoseLandmark.LEFT_EYE_OUTER, "LEFT_EYE_OUTER", "左眼外", true),
        LandmarkSpec(PoseLandmark.RIGHT_EYE_INNER, "RIGHT_EYE_INNER", "右眼内", true),
        LandmarkSpec(PoseLandmark.RIGHT_EYE, "RIGHT_EYE", "右眼", true),
        LandmarkSpec(PoseLandmark.RIGHT_EYE_OUTER, "RIGHT_EYE_OUTER", "右眼外", true),
        LandmarkSpec(PoseLandmark.LEFT_EAR, "LEFT_EAR", "左耳", true),
        LandmarkSpec(PoseLandmark.RIGHT_EAR, "RIGHT_EAR", "右耳", true),
        LandmarkSpec(PoseLandmark.LEFT_MOUTH, "LEFT_MOUTH", "左嘴角", true),
        LandmarkSpec(PoseLandmark.RIGHT_MOUTH, "RIGHT_MOUTH", "右嘴角", true),
        LandmarkSpec(PoseLandmark.LEFT_SHOULDER, "LEFT_SHOULDER", "左肩"),
        LandmarkSpec(PoseLandmark.RIGHT_SHOULDER, "RIGHT_SHOULDER", "右肩"),
        LandmarkSpec(PoseLandmark.LEFT_ELBOW, "LEFT_ELBOW", "左肘"),
        LandmarkSpec(PoseLandmark.RIGHT_ELBOW, "RIGHT_ELBOW", "右肘"),
        LandmarkSpec(PoseLandmark.LEFT_WRIST, "LEFT_WRIST", "左腕"),
        LandmarkSpec(PoseLandmark.RIGHT_WRIST, "RIGHT_WRIST", "右腕"),
        LandmarkSpec(PoseLandmark.LEFT_PINKY, "LEFT_PINKY", "左小指"),
        LandmarkSpec(PoseLandmark.RIGHT_PINKY, "RIGHT_PINKY", "右小指"),
        LandmarkSpec(PoseLandmark.LEFT_INDEX, "LEFT_INDEX", "左食指"),
        LandmarkSpec(PoseLandmark.RIGHT_INDEX, "RIGHT_INDEX", "右食指"),
        LandmarkSpec(PoseLandmark.LEFT_THUMB, "LEFT_THUMB", "左拇指"),
        LandmarkSpec(PoseLandmark.RIGHT_THUMB, "RIGHT_THUMB", "右拇指"),
        LandmarkSpec(PoseLandmark.LEFT_HIP, "LEFT_HIP", "左髋"),
        LandmarkSpec(PoseLandmark.RIGHT_HIP, "RIGHT_HIP", "右髋"),
        LandmarkSpec(PoseLandmark.LEFT_KNEE, "LEFT_KNEE", "左膝"),
        LandmarkSpec(PoseLandmark.RIGHT_KNEE, "RIGHT_KNEE", "右膝"),
        LandmarkSpec(PoseLandmark.LEFT_ANKLE, "LEFT_ANKLE", "左踝"),
        LandmarkSpec(PoseLandmark.RIGHT_ANKLE, "RIGHT_ANKLE", "右踝"),
        LandmarkSpec(PoseLandmark.LEFT_HEEL, "LEFT_HEEL", "左脚跟"),
        LandmarkSpec(PoseLandmark.RIGHT_HEEL, "RIGHT_HEEL", "右脚跟"),
        LandmarkSpec(PoseLandmark.LEFT_FOOT_INDEX, "LEFT_FOOT_INDEX", "左脚尖"),
        LandmarkSpec(PoseLandmark.RIGHT_FOOT_INDEX, "RIGHT_FOOT_INDEX", "右脚尖"),
    )

    fun extract(pose: Pose, frame: GrayFrame): AiPoseResult {
        if (pose.allPoseLandmarks.isEmpty()) return AiPoseResult()
        val leftScore = sideScore(pose, true)
        val rightScore = sideScore(pose, false)
        val useLeft = leftScore >= rightScore
        val headCandidates = if (useLeft) {
            intArrayOf(PoseLandmark.LEFT_EAR, PoseLandmark.LEFT_EYE, PoseLandmark.LEFT_MOUTH)
        } else {
            intArrayOf(PoseLandmark.RIGHT_EAR, PoseLandmark.RIGHT_EYE, PoseLandmark.RIGHT_MOUTH)
        }
        val shoulderType = if (useLeft) PoseLandmark.LEFT_SHOULDER else PoseLandmark.RIGHT_SHOULDER
        val hipType = if (useLeft) PoseLandmark.LEFT_HIP else PoseLandmark.RIGHT_HIP
        val anchors = listOfNotNull(
            weightedHead(pose, headCandidates, frame),
            shoulderMidpoint(pose, shoulderType, frame),
            observation(pose.getPoseLandmark(hipType), AnchorKind.TORSO, frame),
        )
        val landmarks = specs.mapNotNull { spec ->
            pose.getPoseLandmark(spec.type)?.let { landmark ->
                AiLandmark(
                    name = spec.name,
                    label = spec.label,
                    point = toSensor(landmark.position.x, landmark.position.y, frame),
                    confidence = landmark.inFrameLikelihood,
                    face = spec.face,
                )
            }
        }
        return AiPoseResult(
            anchors = anchors,
            landmarks = landmarks,
            faceOrientation = faceOrientation(pose),
            visibleSide = if (useLeft) "LEFT" else "RIGHT",
        )
    }

    private fun faceOrientation(pose: Pose): Float? {
        val nose = pose.getPoseLandmark(PoseLandmark.NOSE) ?: return null
        val leftEar = pose.getPoseLandmark(PoseLandmark.LEFT_EAR) ?: return null
        val rightEar = pose.getPoseLandmark(PoseLandmark.RIGHT_EAR) ?: return null
        if (nose.inFrameLikelihood < 0.35f || leftEar.inFrameLikelihood < 0.20f || rightEar.inFrameLikelihood < 0.20f) return null
        val leftDistance = hypot(
            (nose.position.x - leftEar.position.x).toDouble(),
            (nose.position.y - leftEar.position.y).toDouble(),
        ).toFloat()
        val rightDistance = hypot(
            (nose.position.x - rightEar.position.x).toDouble(),
            (nose.position.y - rightEar.position.y).toDouble(),
        ).toFloat()
        return (leftDistance - rightDistance) / (leftDistance + rightDistance).coerceAtLeast(1f)
    }

    private fun sideScore(pose: Pose, left: Boolean): Float {
        val types = if (left) {
            intArrayOf(PoseLandmark.LEFT_EAR, PoseLandmark.LEFT_EYE, PoseLandmark.LEFT_SHOULDER)
        } else {
            intArrayOf(PoseLandmark.RIGHT_EAR, PoseLandmark.RIGHT_EYE, PoseLandmark.RIGHT_SHOULDER)
        }
        return types.sumOf { (pose.getPoseLandmark(it)?.inFrameLikelihood ?: 0f).toDouble() }.toFloat()
    }

    private fun weightedHead(pose: Pose, types: IntArray, frame: GrayFrame): AnchorObservation? {
        val landmarks = types.map { pose.getPoseLandmark(it) }.filterNotNull().filter { it.inFrameLikelihood >= 0.35f }
        if (landmarks.isEmpty()) return null
        val weight = landmarks.sumOf { it.inFrameLikelihood.toDouble() }.toFloat().coerceAtLeast(0.001f)
        val x = landmarks.sumOf { (it.position.x * it.inFrameLikelihood).toDouble() }.toFloat() / weight
        val y = landmarks.sumOf { (it.position.y * it.inFrameLikelihood).toDouble() }.toFloat() / weight
        val confidence = landmarks.map { it.inFrameLikelihood }.average().toFloat()
        return AnchorObservation(AnchorKind.HEAD, toSensor(x, y, frame), confidence, confidence >= 0.45f)
    }

    private fun shoulderMidpoint(pose: Pose, fallbackType: Int, frame: GrayFrame): AnchorObservation? {
        val left = pose.getPoseLandmark(PoseLandmark.LEFT_SHOULDER)
            ?.takeIf { it.inFrameLikelihood >= 0.35f }
        val right = pose.getPoseLandmark(PoseLandmark.RIGHT_SHOULDER)
            ?.takeIf { it.inFrameLikelihood >= 0.35f }
        if (left != null && right != null) {
            val confidence = (left.inFrameLikelihood + right.inFrameLikelihood) / 2f
            return AnchorObservation(
                AnchorKind.SHOULDER,
                toSensor(
                    (left.position.x + right.position.x) / 2f,
                    (left.position.y + right.position.y) / 2f,
                    frame,
                ),
                confidence,
                confidence >= 0.45f,
            )
        }
        return observation(left ?: right ?: pose.getPoseLandmark(fallbackType), AnchorKind.SHOULDER, frame)
    }

    private fun observation(landmark: PoseLandmark?, kind: AnchorKind, frame: GrayFrame): AnchorObservation? {
        landmark ?: return null
        return AnchorObservation(
            kind,
            toSensor(landmark.position.x, landmark.position.y, frame),
            landmark.inFrameLikelihood,
            landmark.inFrameLikelihood >= 0.45f,
        )
    }

    private fun toSensor(x: Float, y: Float, frame: GrayFrame): SensorPoint {
        val displayWidth = if (frame.rotationDegrees % 180 == 0) frame.width.toFloat() else frame.height.toFloat()
        val displayHeight = if (frame.rotationDegrees % 180 == 0) frame.height.toFloat() else frame.width.toFloat()
        return CoordinateMapper.displayToSensor(
            SensorPoint(x / displayWidth, y / displayHeight),
            frame.rotationDegrees,
            false,
        )
    }
}
