package com.neckrescue.app.tracking

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HeadTurnGuardTest {
    @Test
    fun requiresMeaningfulOrientationChange() {
        assertFalse(HeadTurnGuard.isTurned(0.10f, 0.20f, "LEFT", "LEFT", 0.32f))
        assertTrue(HeadTurnGuard.isTurned(0.10f, 0.45f, "LEFT", "LEFT", 0.32f))
        assertFalse(HeadTurnGuard.isTurned(0.10f, 0.10f, "LEFT", "RIGHT", 0.32f))
        assertFalse(HeadTurnGuard.isTurned(0.10f, null, "LEFT", "LEFT", 0.32f))
        assertTrue(HeadTurnGuard.isTurned(0.10f, 0.36f, "LEFT", "RIGHT", 0.32f))
    }
}
