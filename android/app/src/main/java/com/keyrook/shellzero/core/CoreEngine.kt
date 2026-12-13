package com.keyrook.shellzero.core

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.EOFException
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors

/**
 * Manages ShellZero's bundled Go + libghostty-vt native core binary
 * (nativeLibraryDir/libshellzero_core.so) over private stdin/stdout 4-byte LE
 * length-prefixed JSON pipes — zero open ports, zero WebView, W^X compliant.
 */
class CoreEngine(private val context: Context) {

    interface Listener {
        fun onCoreEvent(event: CoreEvent)
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val writeExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "shellzero-core-writer").apply { isDaemon = true }
    }
    private val listeners = CopyOnWriteArrayList<Listener>()

    @Volatile
    private var process: Process? = null
    @Volatile
    private var outStream: BufferedOutputStream? = null
    @Volatile
    private var stopped = false

    val homeDir: File = File(context.filesDir, "home").apply { mkdirs() }
    val sshDir: File = File(homeDir, ".ssh").apply { mkdirs() }
    val knownHostsFile: File = File(sshDir, "known_hosts")

    fun addListener(listener: Listener) {
        listeners.addIfAbsent(listener)
    }

    fun removeListener(listener: Listener) {
        listeners.remove(listener)
    }

    @Synchronized
    fun ensureStarted(): Boolean {
        val current = process
        if (current != null && current.isAlive) return true
        stopped = false

        val bin = File(context.applicationInfo.nativeLibraryDir, "libshellzero_core.so")
        if (!bin.exists()) {
            dispatch(CoreEvent.Error("", "Missing core binary: ${bin.absolutePath}"))
            return false
        }
        try {
            val pb = ProcessBuilder(bin.absolutePath)
            pb.directory(homeDir)
            pb.environment().apply {
                put("HOME", homeDir.absolutePath)
                put("TMPDIR", context.cacheDir.absolutePath)
                put("TERM", "xterm-256color")
                put("COLORTERM", "truecolor")
                put("LANG", "en_US.UTF-8")
                // W^X safe on Android 10–16 SELinux untrusted_app (no mmap PROT_EXEC).
                put("SHELLZERO_WASM_INTERPRETER", "1")
            }
            val p = pb.start()
            process = p
            outStream = BufferedOutputStream(p.outputStream, 16 * 1024)

            Thread({ readLoop(p) }, "shellzero-core-reader").apply {
                isDaemon = true
                start()
            }
            Thread({ stderrLoop(p) }, "shellzero-core-stderr").apply {
                isDaemon = true
                start()
            }
            send(JSONObject().put("type", "hello"))
            return true
        } catch (t: Throwable) {
            Log.e(TAG, "Failed to start shellzero core", t)
            dispatch(CoreEvent.Error("", "Core start failed: ${t.message}"))
            return false
        }
    }

    private fun readLoop(p: Process) {
        val input = BufferedInputStream(p.inputStream, 32 * 1024)
        val hdr = ByteArray(4)
        try {
            while (!stopped) {
                readFully(input, hdr, 4)
                val len = ByteBuffer.wrap(hdr).order(ByteOrder.LITTLE_ENDIAN).int
                if (len <= 0 || len > 4 * 1024 * 1024) {
                    throw IllegalStateException("Invalid frame length $len")
                }
                val payload = ByteArray(len)
                readFully(input, payload, len)
                val text = String(payload, Charsets.UTF_8)
                val event = Protocol.parseEvent(text)
                if (event != null) {
                    dispatch(event)
                }
            }
        } catch (_: EOFException) {
            // Core exited cleanly
        } catch (t: Throwable) {
            if (!stopped) {
                Log.w(TAG, "Core readLoop ended: ${t.message}")
            }
        }
    }

    private fun stderrLoop(p: Process) {
        try {
            p.errorStream.bufferedReader().forEachLine { line ->
                Log.d(TAG, "core stderr: $line")
            }
        } catch (_: Throwable) {
        }
    }

    private fun readFully(input: BufferedInputStream, dst: ByteArray, length: Int) {
        var off = 0
        while (off < length) {
            val n = input.read(dst, off, length - off)
            if (n < 0) throw EOFException()
            off += n
        }
    }

    private fun dispatch(event: CoreEvent) {
        mainHandler.post {
            for (l in listeners) {
                l.onCoreEvent(event)
            }
        }
    }

    fun send(payload: JSONObject) {
        if (!ensureStarted()) return
        val bytes = payload.toString().toByteArray(Charsets.UTF_8)
        writeExecutor.execute {
            val os = outStream ?: return@execute
            try {
                val hdr = ByteBuffer.allocate(4).order(ByteOrder.LITTLE_ENDIAN).putInt(bytes.size).array()
                os.write(hdr)
                os.write(bytes)
                os.flush()
            } catch (t: Throwable) {
                Log.e(TAG, "Write frame failed: ${t.message}")
            }
        }
    }

    fun openLocal(sessionId: String, cols: Int, rows: Int) {
        send(
            JSONObject()
                .put("type", "open_local")
                .put("id", sessionId)
                .put("cols", cols)
                .put("rows", rows)
                .put("home", homeDir.absolutePath)
                .put("tmpdir", context.cacheDir.absolutePath)
        )
    }

    fun openPlayground(sessionId: String, cols: Int, rows: Int) {
        send(
            JSONObject()
                .put("type", "open_playground")
                .put("id", sessionId)
                .put("cols", cols)
                .put("rows", rows)
        )
    }

    fun openSsh(
        sessionId: String,
        host: String,
        port: Int,
        user: String,
        password: String = "",
        privateKeyPem: String = "",
        keyPassphrase: String = "",
        proxyJump: String = "",
        trustFingerprint: String = "",
        saveHostKey: Boolean = true,
        cols: Int,
        rows: Int,
    ) {
        send(
            JSONObject()
                .put("type", "open_ssh")
                .put("id", sessionId)
                .put("host", host)
                .put("port", port)
                .put("user", user)
                .put("password", password)
                .put("private_key_pem", privateKeyPem)
                .put("key_passphrase", keyPassphrase)
                .put("proxy_jump", proxyJump)
                .put("trust_fingerprint", trustFingerprint)
                .put("save_host_key", saveHostKey)
                .put("known_hosts_path", knownHostsFile.absolutePath)
                .put("cols", cols)
                .put("rows", rows)
        )
    }

    fun sendInputBytes(sessionId: String, bytes: ByteArray) {
        if (bytes.isEmpty()) return
        send(
            JSONObject()
                .put("type", "input")
                .put("id", sessionId)
                .put("data", Protocol.encodeBase64(bytes))
        )
    }

    fun sendInputText(sessionId: String, text: String) {
        if (text.isEmpty()) return
        send(
            JSONObject()
                .put("type", "input")
                .put("id", sessionId)
                .put("text", text)
        )
    }

    fun resize(sessionId: String, cols: Int, rows: Int, cellW: Int, cellH: Int) {
        send(
            JSONObject()
                .put("type", "resize")
                .put("id", sessionId)
                .put("cols", cols)
                .put("rows", rows)
                .put("cell_w", cellW)
                .put("cell_h", cellH)
        )
    }

    fun scroll(sessionId: String, tag: String, delta: Int = 0) {
        send(
            JSONObject()
                .put("type", "scroll")
                .put("id", sessionId)
                .put("scroll_tag", tag)
                .put("delta", delta)
        )
    }

    fun search(sessionId: String, action: String, query: String = "") {
        send(
            JSONObject()
                .put("type", "search")
                .put("id", sessionId)
                .put("action", action)
                .put("query", query)
        )
    }

    fun exportLog(sessionId: String) {
        send(JSONObject().put("type", "export_log").put("id", sessionId))
    }

    fun generateEd25519Key(requestId: String, comment: String = "shellzero@android") {
        send(
            JSONObject()
                .put("type", "keygen_ed25519")
                .put("id", requestId)
                .put("comment", comment)
        )
    }

    fun closeSession(sessionId: String) {
        send(JSONObject().put("type", "close").put("id", sessionId))
    }

    @Synchronized
    fun shutdown() {
        stopped = true
        try {
            outStream?.close()
        } catch (_: Throwable) {
        }
        outStream = null
        process?.destroy()
        process = null
    }

    companion object {
        private const val TAG = "ShellZeroCore"
    }
}
