package com.neckrescue.app.remote

import android.util.Log
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.security.SecureRandom
import java.util.Collections
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class LocalMonitorServer(private val controller: RemoteController) {
    private val running = AtomicBoolean(false)
    private val streamClaimed = AtomicBoolean(false)
    private val acceptExecutor = Executors.newSingleThreadExecutor()
    private val clientExecutor = Executors.newCachedThreadPool()
    private val pairingCode = randomCode()
    private var serverSocket: ServerSocket? = null

    @Volatile
    var endpoint: RemoteEndpoint? = null
        private set

    fun start(onReady: (RemoteEndpoint) -> Unit) {
        if (!running.compareAndSet(false, true)) return
        acceptExecutor.execute {
            try {
                val socket = runCatching { ServerSocket(8765) }.getOrElse { ServerSocket(0) }
                serverSocket = socket
                val host = findLanAddress() ?: "127.0.0.1"
                endpoint = RemoteEndpoint("http://$host:${socket.localPort}", pairingCode, socket.localPort).also(onReady)
                while (running.get()) {
                    val client = socket.accept()
                    clientExecutor.execute { handleClient(client) }
                }
            } catch (error: Exception) {
                if (running.get()) Log.e("LocalMonitorServer", "Local server stopped", error)
            }
        }
    }

    fun stop() {
        running.set(false)
        runCatching { serverSocket?.close() }
        acceptExecutor.shutdownNow()
        clientExecutor.shutdownNow()
    }

    private fun handleClient(socket: Socket) {
        socket.use { client ->
            client.soTimeout = 12_000
            val input = BufferedInputStream(client.getInputStream())
            val output = BufferedOutputStream(client.getOutputStream())
            val requestLine = readLine(input) ?: return
            val parts = requestLine.split(' ')
            if (parts.size < 2) return
            val method = parts[0]
            val target = parts[1]
            val headers = linkedMapOf<String, String>()
            while (true) {
                val line = readLine(input) ?: return
                if (line.isEmpty()) break
                val separator = line.indexOf(':')
                if (separator > 0) headers[line.substring(0, separator).lowercase()] = line.substring(separator + 1).trim()
            }
            val bodyLength = headers["content-length"]?.toIntOrNull()?.coerceIn(0, 4096) ?: 0
            val body = if (bodyLength > 0) readBytes(input, bodyLength).toString(StandardCharsets.UTF_8) else ""
            val path = target.substringBefore('?')
            val query = parseQuery(target.substringAfter('?', ""))

            if (path == "/" && query["token"] != pairingCode) {
                respond(output, 200, "text/html; charset=utf-8", pairingPage().toByteArray())
                return
            }
            if (query["token"] != pairingCode) {
                respond(output, 401, "application/json; charset=utf-8", "{\"error\":\"unauthorized\"}".toByteArray())
                return
            }
            when {
                method == "GET" && path == "/" -> respond(output, 200, "text/html; charset=utf-8", dashboard(pairingCode).toByteArray())
                method == "GET" && path == "/api/status" -> respond(output, 200, "application/json; charset=utf-8", controller.statusJson().toByteArray())
                method == "POST" && path == "/api/command" -> {
                    val action = Regex("\\\"action\\\"\\s*:\\s*\\\"([A-Z_]+)\\\"").find(body)?.groupValues?.get(1).orEmpty()
                    val x = Regex("\\\"x\\\"\\s*:\\s*(-?[0-9]+(?:\\.[0-9]+)?)").find(body)?.groupValues?.get(1)?.toFloatOrNull()
                    val y = Regex("\\\"y\\\"\\s*:\\s*(-?[0-9]+(?:\\.[0-9]+)?)").find(body)?.groupValues?.get(1)?.toFloatOrNull()
                    val value = Regex("\\\"value\\\"\\s*:\\s*(-?[0-9]+)").find(body)?.groupValues?.get(1)?.toIntOrNull()
                    val result = controller.execute(action, x, y, value)
                    val json = "{\"accepted\":${result.accepted},\"message\":\"${escape(result.message)}\"}"
                    respond(output, if (result.accepted) 200 else 400, "application/json; charset=utf-8", json.toByteArray())
                }
                method == "GET" && path == "/stream.mjpg" -> streamMjpeg(output)
                else -> respond(output, 404, "text/plain", "Not found".toByteArray())
            }
        }
    }

    private fun streamMjpeg(output: BufferedOutputStream) {
        if (!streamClaimed.compareAndSet(false, true)) {
            respond(output, 409, "text/plain", "Another viewer is already streaming".toByteArray())
            return
        }
        try {
            output.write("HTTP/1.1 200 OK\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Type: multipart/x-mixed-replace; boundary=neckframe\r\n\r\n".toByteArray())
            var previous: ByteArray? = null
            while (running.get()) {
                val frame = controller.latestJpeg()
                if (frame != null && frame !== previous) {
                    output.write("--neckframe\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.size}\r\n\r\n".toByteArray())
                    output.write(frame)
                    output.write("\r\n".toByteArray())
                    output.flush()
                    previous = frame
                }
                Thread.sleep(80)
            }
        } catch (_: Exception) {
            // A browser closing the page is the normal end of an MJPEG stream.
        } finally {
            streamClaimed.set(false)
        }
    }

    private fun respond(output: BufferedOutputStream, status: Int, contentType: String, body: ByteArray) {
        val reason = when (status) { 200 -> "OK"; 400 -> "Bad Request"; 401 -> "Unauthorized"; 404 -> "Not Found"; 409 -> "Conflict"; else -> "Error" }
        output.write("HTTP/1.1 $status $reason\r\nContent-Type: $contentType\r\nContent-Length: ${body.size}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n".toByteArray())
        output.write(body)
        output.flush()
    }

    private fun readLine(input: BufferedInputStream): String? {
        val bytes = ArrayList<Byte>(128)
        while (bytes.size < 8192) {
            val value = input.read()
            if (value < 0) return if (bytes.isEmpty()) null else bytes.toByteArray().toString(StandardCharsets.UTF_8)
            if (value == '\n'.code) break
            if (value != '\r'.code) bytes.add(value.toByte())
        }
        return bytes.toByteArray().toString(StandardCharsets.UTF_8)
    }

    private fun readBytes(input: BufferedInputStream, length: Int): ByteArray {
        val output = ByteArray(length)
        var offset = 0
        while (offset < length) {
            val count = input.read(output, offset, length - offset)
            if (count < 0) break
            offset += count
        }
        return if (offset == length) output else output.copyOf(offset)
    }

    private fun parseQuery(raw: String): Map<String, String> = raw.split('&').mapNotNull { pair ->
        if (pair.isBlank()) return@mapNotNull null
        val parts = pair.split('=', limit = 2)
        URLDecoder.decode(parts[0], "UTF-8") to URLDecoder.decode(parts.getOrElse(1) { "" }, "UTF-8")
    }.toMap()

    private fun findLanAddress(): String? = Collections.list(NetworkInterface.getNetworkInterfaces())
        .asSequence()
        .filter { it.isUp && !it.isLoopback && (it.name.startsWith("wlan") || it.name.startsWith("ap")) }
        .flatMap { Collections.list(it.inetAddresses).asSequence() }
        .filterIsInstance<Inet4Address>()
        .firstOrNull { it.isSiteLocalAddress }
        ?.hostAddress

    private fun randomCode(): String {
        val alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
        val random = SecureRandom()
        return buildString { repeat(8) { append(alphabet[random.nextInt(alphabet.length)]) } }
    }

    private fun escape(value: String) = value.replace("\\", "\\\\").replace("\"", "\\\"")
}
