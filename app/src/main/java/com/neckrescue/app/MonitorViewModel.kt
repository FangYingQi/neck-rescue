package com.neckrescue.app

import androidx.lifecycle.ViewModel
import com.neckrescue.app.remote.CommandResult
import com.neckrescue.app.remote.LocalMonitorServer
import com.neckrescue.app.remote.RemoteController
import com.neckrescue.app.remote.RemoteEndpoint
import com.neckrescue.app.tracking.AnchorKind
import com.neckrescue.app.tracking.AnchorObservation
import com.neckrescue.app.tracking.AiLandmark
import com.neckrescue.app.tracking.AiPoseResult
import com.neckrescue.app.tracking.CoordinateMapper
import com.neckrescue.app.tracking.GrayFrame
import com.neckrescue.app.tracking.HeadTurnGuard
import com.neckrescue.app.tracking.PatchTrackingEngine
import com.neckrescue.app.tracking.PostureMetric
import com.neckrescue.app.tracking.SensorPoint
import com.neckrescue.app.tracking.TrackingPhase
import com.neckrescue.app.tracking.TrackingSnapshot
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import java.util.Locale

data class MonitorUiState(
    val cameraReady: Boolean = false,
    val permissionDenied: Boolean = false,
    val paused: Boolean = false,
    val soundEnabled: Boolean = true,
    val selectionIndex: Int = 3,
    val selected: Map<AnchorKind, SensorPoint> = emptyMap(),
    val snapshot: TrackingSnapshot = TrackingSnapshot(phase = TrackingPhase.LOST),
    val endpoint: RemoteEndpoint? = null,
    val fps: Float = 0f,
    val trackerReady: Boolean = false,
    val baselineReady: Boolean = false,
    val streamQuality: Int = 65,
    val trackingModel: TrackingModel = TrackingModel.ML_POSE,
)

enum class TrackingModel { PATCH, ML_POSE }

class MonitorViewModel : ViewModel(), RemoteController {
    private val tracker = PatchTrackingEngine()
    private val server = LocalMonitorServer(this)
    private val mutableState = MutableStateFlow(MonitorUiState())
    val state: StateFlow<MonitorUiState> = mutableState.asStateFlow()

    @Volatile private var jpeg: ByteArray? = null
    private var baseline: Float? = null
    @Volatile private var baselineHeadPoint: SensorPoint? = null
    @Volatile private var baselineShoulderPoint: SensorPoint? = null
    private var warningSince = 0L
    private var frameCount = 0
    private var fpsStartedAt = System.nanoTime()
    @Volatile private var alarmOverThreshold = false
    @Volatile private var alarmHoldSeconds = 0f
    @Volatile private var testAlarmUntilNanos = 0L
    @Volatile private var latestLandmarks: List<AiLandmark> = emptyList()
    @Volatile private var currentFaceOrientation: Float? = null
    @Volatile private var currentVisibleSide: String? = null
    @Volatile private var headTurned = false
    @Volatile private var faceOrientationDelta = 0f
    private var headTurnCandidateSinceNanos = 0L
    private var headForwardFacingSinceNanos = 0L
    private var baselineFaceOrientation: Float? = null
    private var baselineVisibleSide: String? = null

    fun startRemoteServer() {
        server.start { endpoint -> mutableState.update { it.copy(endpoint = endpoint) } }
    }

    fun setPermissionDenied(denied: Boolean) = mutableState.update { it.copy(permissionDenied = denied) }

    fun setCameraReady(ready: Boolean) = mutableState.update { it.copy(cameraReady = ready) }

    fun streamJpegQuality(): Int = mutableState.value.streamQuality

    fun useMlPoseModel(): Boolean = true

    fun onFrame(frame: GrayFrame, encodedJpeg: ByteArray?) {
        if (useMlPoseModel()) return
        if (encodedJpeg != null) jpeg = encodedJpeg
        updateFps()
        val current = mutableState.value

        if (current.paused || current.selected.size < 3) {
            mutableState.update {
                it.copy(
                    snapshot = it.snapshot.copy(
                        timestampNanos = frame.timestampNanos,
                        frameWidth = frame.width,
                        frameHeight = frame.height,
                        rotationDegrees = frame.rotationDegrees,
                        mirrored = true,
                        phase = if (current.paused) TrackingPhase.PAUSED else TrackingPhase.SELECTING,
                    ),
                )
            }
            return
        }

        if (!current.trackerReady) {
            if (!tracker.initialize(frame, current.selected)) {
                resetSelection()
                return
            }
            mutableState.update { it.copy(trackerReady = true) }
        }

        val tracked = tracker.update(frame)
        val points = tracked.anchors.associate { it.kind to it.point }
        val baselineValue = baseline
        val offset = if (baselineValue == null) 0f else PostureMetric.headForwardRatio(points, frame.rotationDegrees) - baselineValue
        val poor = tracked.quality < 42 || tracked.phase == TrackingPhase.LOST
        val overThreshold = baselineValue != null && offset > 0.18f && !poor
        val now = System.nanoTime()
        if (overThreshold && warningSince == 0L) warningSince = now
        if (!overThreshold) warningSince = 0L
        val warning = warningSince != 0L && now - warningSince >= 3_000_000_000L
        mutableState.update {
            it.copy(snapshot = tracked.copy(forwardOffset = offset, warning = warning))
        }
    }

    fun onMlPoseFrame(frame: GrayFrame, encodedJpeg: ByteArray?, pose: AiPoseResult) {
        if (!useMlPoseModel()) return
        if (encodedJpeg != null) jpeg = encodedJpeg
        latestLandmarks = pose.landmarks
        currentFaceOrientation = pose.faceOrientation
        currentVisibleSide = pose.visibleSide
        updateFps()
        val current = mutableState.value
        val anchors = pose.anchors
        val required = anchors.filter { it.kind == AnchorKind.HEAD || it.kind == AnchorKind.SHOULDER }
        val complete = required.size == 2 && required.all { it.tracked && it.confidence >= 0.35f }
        val quality = if (complete) {
            (required.map { it.confidence }.average() * 100).toInt().coerceIn(0, 100)
        } else 0
        val phase = when {
            current.paused -> TrackingPhase.PAUSED
            !complete -> TrackingPhase.LOST
            quality < 45 -> TrackingPhase.SUSPECT
            else -> TrackingPhase.TRACKING
        }
        val points = anchors.associate { it.kind to it.point }
        val baselineValue = baseline
        val offset = if (baselineValue == null || !complete) 0f else PostureMetric.headForwardRatio(points, frame.rotationDegrees) - baselineValue
        val poor = !complete || quality < 42
        val orientationDelta = HeadTurnGuard.orientationDelta(baselineFaceOrientation, pose.faceOrientation)
        val now = System.nanoTime()
        val turnCandidate = current.baselineReady && HeadTurnGuard.isTurned(
            baselineFaceOrientation,
            pose.faceOrientation,
            baselineVisibleSide,
            pose.visibleSide,
            HEAD_TURN_THRESHOLD,
        )
        updateHeadTurnState(turnCandidate, current.baselineReady, now)
        faceOrientationDelta = orientationDelta
        val overThreshold = baselineValue != null && offset > ALARM_THRESHOLD && !poor && !current.paused && !headTurned
        if (overThreshold && warningSince == 0L) warningSince = now
        if (!overThreshold) warningSince = 0L
        alarmOverThreshold = overThreshold
        alarmHoldSeconds = if (overThreshold && warningSince != 0L) (now - warningSince) / 1_000_000_000f else 0f
        val warning = now < testAlarmUntilNanos || (warningSince != 0L && now - warningSince >= ALARM_DELAY_NANOS)
        mutableState.update {
            it.copy(
                selectionIndex = 3,
                trackerReady = complete,
                snapshot = TrackingSnapshot(
                    sequence = it.snapshot.sequence + 1,
                    timestampNanos = frame.timestampNanos,
                    frameWidth = frame.width,
                    frameHeight = frame.height,
                    rotationDegrees = frame.rotationDegrees,
                    mirrored = true,
                    phase = phase,
                    anchors = anchors,
                    quality = quality,
                    forwardOffset = offset,
                    warning = warning,
                ),
            )
        }
    }

    fun selectAt(point: SensorPoint) {
        val current = mutableState.value
        if (current.selectionIndex >= AnchorKind.entries.size) return
        val kind = AnchorKind.entries[current.selectionIndex]
        mutableState.update {
            it.copy(
                selected = current.selected + (kind to point.clamped()),
                selectionIndex = current.selectionIndex + 1,
            )
        }
    }

    fun resetSelection() {
        tracker.clear()
        baseline = null
        baselineHeadPoint = null
        baselineShoulderPoint = null
        resetHeadTurnState()
        warningSince = 0L
        mutableState.update {
            it.copy(
                selectionIndex = 0,
                selected = emptyMap(),
                trackerReady = false,
                baselineReady = false,
                snapshot = it.snapshot.copy(
                    phase = TrackingPhase.SELECTING,
                    anchors = emptyList(),
                    quality = 0,
                    forwardOffset = 0f,
                    warning = false,
                ),
            )
        }
    }

    fun togglePause() = mutableState.update { it.copy(paused = !it.paused) }

    fun toggleSound() = mutableState.update { it.copy(soundEnabled = !it.soundEnabled) }

    fun forceRedetect() {
        tracker.reanchorFromOrigins()
        resetHeadTurnState()
        warningSince = 0L
    }

    fun recalibrate() {
        val current = mutableState.value
        val required = current.snapshot.anchors.filter { it.kind == AnchorKind.HEAD || it.kind == AnchorKind.SHOULDER }
        val reliable = required.size == 2 && required.all { it.tracked && it.confidence >= 0.35f }
        val points = current.snapshot.anchors.associate { it.kind to it.point }
        if (current.trackerReady && reliable) {
            baseline = PostureMetric.headForwardRatio(points, current.snapshot.rotationDegrees)
            baselineHeadPoint = points[AnchorKind.HEAD]
            baselineShoulderPoint = points[AnchorKind.SHOULDER]
            baselineFaceOrientation = currentFaceOrientation
            baselineVisibleSide = currentVisibleSide
            resetHeadTurnState()
            faceOrientationDelta = 0f
            warningSince = 0L
            mutableState.update {
                it.copy(
                    baselineReady = true,
                    snapshot = it.snapshot.copy(forwardOffset = 0f, warning = false),
                )
            }
        }
    }

    private fun setTrackingModel(model: TrackingModel) {
        tracker.clear()
        baseline = null
        baselineHeadPoint = null
        baselineShoulderPoint = null
        resetHeadTurnState()
        warningSince = 0L
        mutableState.update {
            it.copy(
                trackingModel = model,
                selectionIndex = if (model == TrackingModel.ML_POSE) 3 else 0,
                selected = emptyMap(),
                trackerReady = false,
                baselineReady = false,
                snapshot = it.snapshot.copy(
                    phase = if (model == TrackingModel.ML_POSE) TrackingPhase.LOST else TrackingPhase.SELECTING,
                    anchors = emptyList(),
                    quality = 0,
                    forwardOffset = 0f,
                    warning = false,
                ),
            )
        }
    }

    private fun updateFps() {
        frameCount += 1
        val now = System.nanoTime()
        val elapsed = now - fpsStartedAt
        if (elapsed >= 1_000_000_000L) {
            val value = frameCount * 1_000_000_000f / elapsed
            frameCount = 0
            fpsStartedAt = now
            mutableState.update { it.copy(fps = value) }
        }
    }

    private fun updateHeadTurnState(candidate: Boolean, baselineReady: Boolean, now: Long) {
        if (!baselineReady) {
            resetHeadTurnState()
            return
        }
        if (candidate) {
            headForwardFacingSinceNanos = 0L
            if (headTurnCandidateSinceNanos == 0L) headTurnCandidateSinceNanos = now
            if (!headTurned && now - headTurnCandidateSinceNanos >= HEAD_TURN_ENTER_DELAY_NANOS) {
                headTurned = true
            }
        } else {
            headTurnCandidateSinceNanos = 0L
            if (!headTurned) {
                headForwardFacingSinceNanos = 0L
            } else {
                if (headForwardFacingSinceNanos == 0L) headForwardFacingSinceNanos = now
                if (now - headForwardFacingSinceNanos >= HEAD_TURN_EXIT_DELAY_NANOS) {
                    headTurned = false
                    headForwardFacingSinceNanos = 0L
                }
            }
        }
    }

    private fun resetHeadTurnState() {
        headTurned = false
        headTurnCandidateSinceNanos = 0L
        headForwardFacingSinceNanos = 0L
    }

    override fun statusJson(): String {
        val ui = mutableState.value
        val snapshot = ui.snapshot
        val remoteAnchors = if (snapshot.anchors.isNotEmpty()) snapshot.anchors else ui.selected.map { (kind, point) ->
            AnchorObservation(kind, point, 1f, true)
        }
        val anchors = remoteAnchors.joinToString(",") { anchorJson(it) }
        val landmarks = latestLandmarks.joinToString(",") { landmarkJson(it) }
        val baselineHead = baselineHeadPoint?.let(::pointJson) ?: "null"
        val baselineShoulder = baselineShoulderPoint?.let(::pointJson) ?: "null"
        return """{"phase":"${snapshot.phase}","quality":${snapshot.quality},"forwardOffset":${format(snapshot.forwardOffset)},"warning":${snapshot.warning},"headTurned":$headTurned,"faceOrientationDelta":${format(faceOrientationDelta)},"alarmOverThreshold":$alarmOverThreshold,"alarmHoldSeconds":${format(alarmHoldSeconds)},"alarmThreshold":$ALARM_THRESHOLD,"alarmDelaySeconds":${ALARM_DELAY_NANOS / 1_000_000_000f},"paused":${ui.paused},"soundEnabled":${ui.soundEnabled},"fps":${format(ui.fps)},"streamQuality":${ui.streamQuality},"trackingModel":"ML_POSE","rotationDegrees":${snapshot.rotationDegrees},"mirrored":true,"frameWidth":${snapshot.frameWidth},"frameHeight":${snapshot.frameHeight},"selectionIndex":3,"trackerReady":${ui.trackerReady},"baselineReady":${ui.baselineReady},"baselinePose":{"head":$baselineHead,"shoulder":$baselineShoulder},"anchors":[$anchors],"landmarks":[$landmarks]}"""
    }

    override fun latestJpeg(): ByteArray? = jpeg

    override fun execute(action: String, x: Float?, y: Float?, value: Int?): CommandResult = when (action) {
        "SELECT_POINT" -> when {
            x == null || y == null || x !in 0f..1f || y !in 0f..1f -> CommandResult(false, "选点坐标无效")
            mutableState.value.selectionIndex >= 3 -> CommandResult(false, "三个参考点已经选完")
            else -> {
                selectAt(SensorPoint(x, y))
                CommandResult(true, "参考点已记录")
            }
        }
        "RESET_SELECTION" -> {
            resetSelection()
            CommandResult(true, "请重新选择三个参考点")
        }
        "TOGGLE_PAUSE" -> {
            togglePause()
            CommandResult(true, if (mutableState.value.paused) "监督已暂停" else "监督已继续")
        }
        "FORCE_REDETECT" -> {
            forceRedetect()
            CommandResult(true, "正在使用初始参考区域重新检测")
        }
        "TOGGLE_SOUND" -> {
            toggleSound()
            CommandResult(true, if (mutableState.value.soundEnabled) "声音已开启" else "声音已关闭")
        }
        "TEST_ALARM" -> {
            testAlarmUntilNanos = System.nanoTime() + 5_000_000_000L
            mutableState.update { it.copy(snapshot = it.snapshot.copy(warning = true)) }
            CommandResult(true, "正在测试手机与网页报警（5 秒）")
        }
        "SET_STREAM_QUALITY" -> {
            if (value == null || value !in 35..90) {
                CommandResult(false, "画质参数应在 35–90 之间")
            } else {
                mutableState.update { it.copy(streamQuality = value) }
                CommandResult(true, "视频画质已调整为 $value")
            }
        }
        "SET_MODEL_ML_POSE" -> {
            setTrackingModel(TrackingModel.ML_POSE)
            CommandResult(true, "已切换为姿态 AI，正在识别眼耳、肩部和髋部")
        }
        "RECALIBRATE" -> {
            if (mutableState.value.trackerReady) {
                recalibrate()
                CommandResult(true, "已用当前坐姿建立标准姿态")
            } else {
                CommandResult(false, "三个参考点尚未完成跟踪初始化")
            }
        }
        else -> CommandResult(false, "不支持的操作")
    }

    private fun anchorJson(anchor: AnchorObservation): String =
        """{"kind":"${anchor.kind}","point":{"x":${format(anchor.point.x)},"y":${format(anchor.point.y)}},"confidence":${format(anchor.confidence)},"tracked":${anchor.tracked}}"""

    private fun landmarkJson(landmark: AiLandmark): String =
        """{"name":"${landmark.name}","label":"${landmark.label}","point":{"x":${format(landmark.point.x)},"y":${format(landmark.point.y)}},"confidence":${format(landmark.confidence)},"face":${landmark.face}}"""

    private fun pointJson(point: SensorPoint): String =
        """{"x":${format(point.x)},"y":${format(point.y)}}"""

    private fun format(value: Float) = String.format(Locale.US, "%.4f", value)

    override fun onCleared() {
        server.stop()
        super.onCleared()
    }

    companion object {
        private const val ALARM_THRESHOLD = 0.10f
        private const val ALARM_DELAY_NANOS = 2_000_000_000L
        private const val HEAD_TURN_THRESHOLD = 0.32f
        private const val HEAD_TURN_ENTER_DELAY_NANOS = 900_000_000L
        private const val HEAD_TURN_EXIT_DELAY_NANOS = 500_000_000L
    }
}
