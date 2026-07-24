package com.neckrescue.app.tracking

import org.junit.Assert.assertEquals
import org.junit.Test

class CoordinateMapperTest {
    @Test
    fun sensorDisplayRoundTripSupportsFrontCameraRotations() {
        val source = SensorPoint(0.23f, 0.71f)
        for (rotation in listOf(0, 90, 180, 270)) {
            val displayed = CoordinateMapper.sensorToDisplay(source, rotation, mirrored = true)
            val restored = CoordinateMapper.displayToSensor(displayed, rotation, mirrored = true)
            assertEquals("x at $rotation", source.x, restored.x, 0.0001f)
            assertEquals("y at $rotation", source.y, restored.y, 0.0001f)
        }
    }

    @Test
    fun coverMappingKeepsCenterAtCenter() {
        val viewport = CoordinateMapper.Viewport(1280f, 720f)
        val view = CoordinateMapper.displayToView(SensorPoint(0.5f, 0.5f), viewport, 640, 480, 0)
        assertEquals(640f, view.first, 0.001f)
        assertEquals(360f, view.second, 0.001f)
    }
}

