package com.neckrescue.app

import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import com.neckrescue.app.ui.MonitorScreen
import com.neckrescue.app.ui.NeckRescueTheme

class MainActivity : ComponentActivity() {
    private val viewModel by viewModels<MonitorViewModel>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        enableEdgeToEdge()
        setContent {
            NeckRescueTheme {
                MonitorScreen(viewModel)
            }
        }
    }
}

