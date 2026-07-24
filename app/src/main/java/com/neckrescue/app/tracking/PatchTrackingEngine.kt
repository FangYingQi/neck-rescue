package com.neckrescue.app.tracking

import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.roundToInt

/**
 * A deliberately small native-first milestone tracker. Each logical anchor owns three immutable
 * grayscale reference patches. Optical continuity only narrows the search window; it never rewrites
 * the reference patches, so drift cannot silently become a new posture baseline.
 */
class PatchTrackingEngine {
    private data class Template(val size: Int, val pixels: IntArray, val sampleMean: Int)
    private data class AnchorTrack(
        val kind: AnchorKind,
        val origin: SensorPoint,
        var current: SensorPoint,
        val templates: List<Template>,
        var confidence: Float = 1f,
        var misses: Int = 0,
    )
    private data class Candidate(val x: Int, val y: Int, val score: Float)

    private val tracks = linkedMapOf<AnchorKind, AnchorTrack>()
    private var sequence = 0L

    @Synchronized
    fun clear() {
        tracks.clear()
        sequence = 0
    }

    @Synchronized
    fun initialize(frame: GrayFrame, points: Map<AnchorKind, SensorPoint>): Boolean {
        clear()
        for (kind in AnchorKind.entries) {
            val point = points[kind] ?: return false
            val sizes = when (kind) {
                AnchorKind.HEAD -> listOf(21, 33, 45)
                AnchorKind.SHOULDER -> listOf(29, 43, 57)
                AnchorKind.TORSO -> listOf(31, 47, 63)
            }
            val templates = sizes.mapNotNull { extractTemplate(frame, point, it) }
            if (templates.size < 2) {
                clear()
                return false
            }
            tracks[kind] = AnchorTrack(kind, point, point, templates)
        }
        return true
    }

    @Synchronized
    fun reanchorFromOrigins() {
        tracks.values.forEach {
            it.current = it.origin
            it.misses = 4
            it.confidence = 0f
        }
    }

    @Synchronized
    fun update(frame: GrayFrame): TrackingSnapshot {
        if (tracks.size != AnchorKind.entries.size) {
            return TrackingSnapshot(
                timestampNanos = frame.timestampNanos,
                frameWidth = frame.width,
                frameHeight = frame.height,
                rotationDegrees = frame.rotationDegrees,
                mirrored = true,
                phase = TrackingPhase.SELECTING,
            )
        }

        val previous = tracks.mapValues { it.value.current }
        tracks.values.forEach { track -> updateTrack(frame, track) }
        enforceGeometry(previous)
        sequence += 1
        val observations = tracks.values.map {
            AnchorObservation(it.kind, it.current, it.confidence, it.misses < 8)
        }
        val quality = (observations.map { it.confidence }.average() * 100).roundToInt().coerceIn(0, 100)
        val maximumMisses = tracks.values.maxOf { it.misses }
        val phase = when {
            maximumMisses >= 18 -> TrackingPhase.LOST
            maximumMisses >= 5 || quality < 45 -> TrackingPhase.SUSPECT
            else -> TrackingPhase.TRACKING
        }
        return TrackingSnapshot(
            sequence = sequence,
            timestampNanos = frame.timestampNanos,
            frameWidth = frame.width,
            frameHeight = frame.height,
            rotationDegrees = frame.rotationDegrees,
            mirrored = true,
            phase = phase,
            anchors = observations,
            quality = quality,
        )
    }

    private fun updateTrack(frame: GrayFrame, track: AnchorTrack) {
        val currentX = (track.current.x * (frame.width - 1)).roundToInt()
        val currentY = (track.current.y * (frame.height - 1)).roundToInt()
        val originX = (track.origin.x * (frame.width - 1)).roundToInt()
        val originY = (track.origin.y * (frame.height - 1)).roundToInt()
        val searchRadius = when {
            track.misses >= 12 -> 84
            track.misses >= 5 -> 36
            else -> 14
        }
        val centerX = if (track.misses >= 12) originX else currentX
        val centerY = if (track.misses >= 12) originY else currentY
        val minimumScore = if (track.misses >= 5) 0.42f else 0.50f
        val candidates = track.templates.mapNotNull {
            findBest(frame, it, centerX, centerY, searchRadius)
        }.filter { it.score >= minimumScore }

        val cluster = candidates.filter { candidate ->
            candidates.count { other -> hypot((candidate.x - other.x).toDouble(), (candidate.y - other.y).toDouble()) <= 10.0 } >= 2
        }
        if (cluster.size >= 2) {
            val x = cluster.map { it.x }.sorted()[cluster.size / 2]
            val y = cluster.map { it.y }.sorted()[cluster.size / 2]
            val score = cluster.map { it.score }.average().toFloat()
            val candidate = SensorPoint(x.toFloat() / (frame.width - 1), y.toFloat() / (frame.height - 1)).clamped()
            val alpha = if (track.misses >= 5) 0.72f else 0.42f
            track.current = SensorPoint(
                track.current.x + (candidate.x - track.current.x) * alpha,
                track.current.y + (candidate.y - track.current.y) * alpha,
            ).clamped()
            track.confidence = score
            track.misses = if (score >= 0.56f) 0 else (track.misses - 1).coerceAtLeast(0)
        } else {
            track.misses += 1
            track.confidence = (track.confidence * 0.72f).coerceAtLeast(0f)
        }
    }

    private fun extractTemplate(frame: GrayFrame, point: SensorPoint, size: Int): Template? {
        val cx = (point.x * (frame.width - 1)).roundToInt()
        val cy = (point.y * (frame.height - 1)).roundToInt()
        val half = size / 2
        if (cx - half < 0 || cy - half < 0 || cx + half >= frame.width || cy + half >= frame.height) return null
        val pixels = IntArray(size * size)
        var output = 0
        var sampleSum = 0
        var sampleCount = 0
        for (dy in -half..half) {
            val row = (cy + dy) * frame.width
            for (dx in -half..half) {
                val value = frame.data[row + cx + dx].toInt() and 0xff
                pixels[output++] = value
                if ((dx + half) % 2 == 0 && (dy + half) % 2 == 0) {
                    sampleSum += value
                    sampleCount += 1
                }
            }
        }
        return Template(size, pixels, sampleSum / sampleCount)
    }

    private fun findBest(frame: GrayFrame, template: Template, centerX: Int, centerY: Int, radius: Int): Candidate? {
        var best: Candidate? = null
        val coarseStep = if (radius > 28) 3 else 1
        val half = template.size / 2
        val minX = (centerX - radius).coerceAtLeast(half)
        val maxX = (centerX + radius).coerceAtMost(frame.width - half - 1)
        val minY = (centerY - radius).coerceAtLeast(half)
        val maxY = (centerY + radius).coerceAtMost(frame.height - half - 1)
        if (minX > maxX || minY > maxY) return null

        for (y in minY..maxY step coarseStep) {
            for (x in minX..maxX step coarseStep) {
                val score = similarity(frame, template, x, y)
                if (best == null || score > best.score) best = Candidate(x, y, score)
            }
        }
        val coarse = best ?: return null
        val refine = 2
        for (y in (coarse.y - refine).coerceAtLeast(minY)..(coarse.y + refine).coerceAtMost(maxY)) {
            for (x in (coarse.x - refine).coerceAtLeast(minX)..(coarse.x + refine).coerceAtMost(maxX)) {
                val score = similarity(frame, template, x, y)
                if (score > best!!.score) best = Candidate(x, y, score)
            }
        }
        return best
    }

    private fun similarity(frame: GrayFrame, template: Template, cx: Int, cy: Int): Float {
        val half = template.size / 2
        var sampleSum = 0
        var sampleCount = 0
        for (dy in -half..half step 2) {
            val row = (cy + dy) * frame.width
            for (dx in -half..half step 2) {
                sampleSum += frame.data[row + cx + dx].toInt() and 0xff
                sampleCount += 1
            }
        }
        val actualMean = sampleSum / sampleCount
        var difference = 0
        var count = 0
        var index = 0
        for (dy in -half..half) {
            val row = (cy + dy) * frame.width
            for (dx in -half..half) {
                if ((dx + half) % 2 == 0 && (dy + half) % 2 == 0) {
                    val actual = (frame.data[row + cx + dx].toInt() and 0xff) - actualMean
                    val expected = template.pixels[index] - template.sampleMean
                    difference += abs(actual - expected)
                    count += 1
                }
                index += 1
            }
        }
        val meanDifference = difference.toFloat() / count
        return (1f - meanDifference / 72f).coerceIn(0f, 1f)
    }

    private fun enforceGeometry(previous: Map<AnchorKind, SensorPoint>) {
        val pairs = listOf(
            AnchorKind.HEAD to AnchorKind.SHOULDER,
            AnchorKind.SHOULDER to AnchorKind.TORSO,
            AnchorKind.HEAD to AnchorKind.TORSO,
        )
        for ((firstKind, secondKind) in pairs) {
            val first = tracks.getValue(firstKind)
            val second = tracks.getValue(secondKind)
            val originalDistance = hypot(
                (first.origin.x - second.origin.x).toDouble(),
                (first.origin.y - second.origin.y).toDouble(),
            ).coerceAtLeast(0.04)
            val currentDistance = hypot(
                (first.current.x - second.current.x).toDouble(),
                (first.current.y - second.current.y).toDouble(),
            )
            val ratio = currentDistance / originalDistance
            if (ratio !in 0.55..1.65) {
                val rejected = if (first.confidence <= second.confidence) first else second
                rejected.current = previous.getValue(rejected.kind)
                rejected.confidence *= 0.55f
                rejected.misses += 3
            }
        }
    }
}
