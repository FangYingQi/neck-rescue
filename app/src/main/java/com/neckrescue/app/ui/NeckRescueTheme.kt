package com.neckrescue.app.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val Colors = darkColorScheme(
    primary = Color(0xFFB5F46A),
    onPrimary = Color(0xFF152016),
    background = Color(0xFF0E1511),
    onBackground = Color(0xFFF0F6F1),
    surface = Color(0xFF18221C),
    onSurface = Color(0xFFF0F6F1),
    error = Color(0xFFFF7468),
)

@Composable
fun NeckRescueTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = Colors, content = content)
}

