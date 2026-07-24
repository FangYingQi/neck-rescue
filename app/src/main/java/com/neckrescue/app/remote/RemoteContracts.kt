package com.neckrescue.app.remote

interface RemoteController {
    fun statusJson(): String
    fun latestJpeg(): ByteArray?
    fun execute(action: String, x: Float? = null, y: Float? = null, value: Int? = null): CommandResult
}

data class CommandResult(val accepted: Boolean, val message: String)

data class RemoteEndpoint(
    val address: String,
    val pairingCode: String,
    val port: Int,
)
