package com.keyrook.shellzero.core

import android.content.Context
import android.content.pm.ApplicationInfo
import android.os.Handler
import android.os.Looper
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.EOFException
import java.io.File
import java.net.InetAddress
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/**
 * Manages ShellZero's bundled Go + libghostty-vt native core binary
 * (nativeLibraryDir/libshellzero_core.so) over private stdin/stdout 4-byte LE
 * length-prefixed JSON pipes — zero open ports, zero WebView, W^X compliant.
 */
class CoreEngine(private val context: Context) {

    interface Listener {
        fun onCoreEvent(event: CoreEvent)
    }

    private data class CoreHandle(
        val gen: Long,
        val process: Process,
        val outStream: BufferedOutputStream,
    )

    private data class PendingAck(
        val sessionId: String,
        val onResult: (Boolean, String) -> Unit,
    )

    private val isDebuggable = (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
    private val mainHandler = Handler(Looper.getMainLooper())
    private val genCounter = AtomicLong(0L)
    private val inputSeqCounter = AtomicLong(0L)
    private val pendingInputCount = AtomicInteger(0)
    private val sessionAttemptGen = ConcurrentHashMap<String, Long>()
    private val latestFrames = ConcurrentHashMap<String, TerminalFrame>()
    private val frameDrainScheduled = AtomicBoolean(false)
    private val pendingInputAcks = ConcurrentHashMap<Long, PendingAck>()
    private val frameDrainRunnable = Runnable {
        frameDrainScheduled.set(false)
        val keys = latestFrames.keys.toList()
        for (k in keys) {
            val f = latestFrames.remove(k) ?: continue
            val ev = CoreEvent.Frame(f)
            for (l in listeners) {
                l.onCoreEvent(ev)
            }
        }
    }
    private val writeExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "shellzero-core-writer").apply { isDaemon = true }
    }
    private val dnsExecutor = Executors.newCachedThreadPool { r ->
        Thread(r, "shellzero-dns").apply { isDaemon = true }
    }
    private val listeners = CopyOnWriteArrayList<Listener>()

    @Volatile
    private var activeHandle: CoreHandle? = null

    @Volatile
    private var stopped = false

    val homeDir: File = File(context.filesDir, "home").apply { mkdirs() }
    val sshDir: File = File(homeDir, ".ssh").apply { mkdirs() }
    val knownHostsFile: File = File(sshDir, "known_hosts")
    val exportsDir: File = File(context.cacheDir, "exports").apply { mkdirs() }

    fun addListener(listener: Listener) {
        listeners.addIfAbsent(listener)
    }

    fun removeListener(listener: Listener) {
        listeners.remove(listener)
    }

    @Synchronized
    fun ensureStarted(): Boolean {
        val current = activeHandle
        if (current != null && current.process.isAlive) return true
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
            val handle = CoreHandle(
                gen = genCounter.incrementAndGet(),
                process = p,
                outStream = BufferedOutputStream(p.outputStream, 16 * 1024),
            )
            activeHandle = handle

            Thread({ readLoop(handle) }, "shellzero-core-reader-${handle.gen}").apply {
                isDaemon = true
                start()
            }
            Thread({ stderrLoop(p) }, "shellzero-core-stderr-${handle.gen}").apply {
                isDaemon = true
                start()
            }
            sendToHandle(handle, JSONObject().put("type", "hello"))
            return true
        } catch (t: Throwable) {
            Log.e(TAG, "Failed to start shellzero core", t)
            dispatch(CoreEvent.Error("", "Core start failed: ${t.message}"))
            return false
        }
    }

    private fun readLoop(handle: CoreHandle) {
        val input = BufferedInputStream(handle.process.inputStream, 32 * 1024)
        val hdr = ByteArray(4)
        var deathReason: String? = null
        try {
            while (!stopped && activeHandle?.gen == handle.gen) {
                readFully(input, hdr, 4)
                val len = ByteBuffer.wrap(hdr).order(ByteOrder.LITTLE_ENDIAN).int
                if (len <= 0 || len > MAX_FRAME_BYTES) {
                    throw IllegalStateException("Invalid frame length $len")
                }
                val payload = ByteArray(len)
                readFully(input, payload, len)
                val text = String(payload, Charsets.UTF_8)
                val event = try {
                    Protocol.parseEvent(text)
                } catch (t: Throwable) {
                    if (isDebuggable) {
                        Log.w(TAG, "Ignoring malformed core event: ${t.message}")
                    }
                    null
                }
                if (event != null) {
                    dispatch(event)
                }
            }
        } catch (_: EOFException) {
            if (!stopped && activeHandle?.gen == handle.gen) {
                deathReason = "Core process exited unexpectedly"
            }
        } catch (t: Throwable) {
            if (!stopped && activeHandle?.gen == handle.gen) {
                Log.w(TAG, "Core readLoop ended: ${t.message}")
                deathReason = t.message ?: "Core stream interrupted"
            }
        } finally {
            if (deathReason != null) {
                invalidateHandle(handle, deathReason)
            }
        }
    }

    private fun invalidateHandle(handle: CoreHandle, reason: String) {
        var matched = false
        synchronized(this) {
            if (activeHandle?.gen == handle.gen) {
                activeHandle = null
                matched = true
            }
        }
        destroyProcessAsync(handle)
        latestFrames.clear()
        failAllPendingAcks(reason)
        if (matched && !stopped) {
            dispatch(CoreEvent.CoreDied(reason))
        }
    }

    private fun stderrLoop(p: Process) {
        try {
            p.errorStream.bufferedReader().forEachLine { line ->
                if (isDebuggable) {
                    Log.d(TAG, "core stderr: $line")
                }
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
        when (event) {
            is CoreEvent.Frame -> {
                // Coalesce high-frequency frames per session so multi-tab output bursts
                // never flood the Android main-thread looper or cause UI jank/ANRs.
                latestFrames[event.frame.sessionId] = event.frame
                if (frameDrainScheduled.compareAndSet(false, true)) {
                    mainHandler.post(frameDrainRunnable)
                }
                return
            }
            is CoreEvent.InputAck -> {
                resolvePendingAck(event.seq, event.ok, event.message)
            }
            is CoreEvent.Closed -> {
                // Keep any final pre-EOF frame queued in latestFrames so the user sees the
                // shell's exit output before Closed renders; fail any pending input acks.
                failPendingAcksForSession(event.sessionId, event.reason)
            }
            else -> Unit
        }
        mainHandler.post {
            for (l in listeners) {
                l.onCoreEvent(event)
            }
        }
    }

    private fun resolvePendingAck(seq: Long, ok: Boolean, message: String) {
        val pending = pendingInputAcks.remove(seq) ?: return
        mainHandler.post { pending.onResult(ok, message) }
    }

    private fun failPendingAcksForSession(sessionId: String, reason: String) {
        val iter = pendingInputAcks.entries.iterator()
        while (iter.hasNext()) {
            val entry = iter.next()
            if (entry.value.sessionId == sessionId) {
                val cb = entry.value.onResult
                if (pendingInputAcks.remove(entry.key, entry.value)) {
                    mainHandler.post { cb(false, reason) }
                }
            }
        }
    }

    private fun failAllPendingAcks(reason: String) {
        val keys = pendingInputAcks.keys.toList()
        for (k in keys) {
            pendingInputAcks.remove(k)?.let { p ->
                mainHandler.post { p.onResult(false, reason) }
            }
        }
    }

    fun send(
        payload: JSONObject,
        isInput: Boolean = false,
        onComplete: ((Boolean) -> Unit)? = null,
    ) {
        if (!ensureStarted()) {
            onComplete?.let { mainHandler.post { it(false) } }
            return
        }
        val handle = activeHandle
        if (handle == null) {
            onComplete?.let { mainHandler.post { it(false) } }
            return
        }
        sendToHandle(handle, payload, isInput = isInput, onComplete = onComplete)
    }

    private fun sendToHandle(
        handle: CoreHandle,
        payload: JSONObject,
        isInput: Boolean = false,
        onComplete: ((Boolean) -> Unit)? = null,
    ) {
        val bytes = payload.toString().toByteArray(Charsets.UTF_8)
        if (bytes.size > MAX_OUTBOUND_FRAME_BYTES) {
            Log.e(TAG, "Refusing oversized outbound frame (${bytes.size} bytes)")
            dispatch(CoreEvent.Error(payload.optString("id"), "Input too large to send in a single frame"))
            bytes.fill(0)
            onComplete?.let { mainHandler.post { it(false) } }
            return
        }
        // Control messages (open_*, close, resize, keygen, export_log) are NEVER dropped.
        // Only cap extreme input floods so a stalled peer cannot exhaust heap.
        if (isInput && pendingInputCount.incrementAndGet() > MAX_PENDING_INPUT_FRAMES) {
            pendingInputCount.decrementAndGet()
            bytes.fill(0)
            onComplete?.let { mainHandler.post { it(false) } }
            return
        }
        writeExecutor.execute {
            var ok = false
            try {
                if (stopped || activeHandle?.gen != handle.gen || !handle.process.isAlive) {
                    return@execute
                }
                val hdr = ByteBuffer.allocate(4).order(ByteOrder.LITTLE_ENDIAN).putInt(bytes.size).array()
                handle.outStream.write(hdr)
                handle.outStream.write(bytes)
                handle.outStream.flush()
                ok = true
            } catch (t: Throwable) {
                Log.e(TAG, "Write frame failed: ${t.message}")
                invalidateHandle(handle, "Core pipe write failed: ${t.message}")
            } finally {
                if (isInput) pendingInputCount.decrementAndGet()
                bytes.fill(0)
                onComplete?.let { cb -> mainHandler.post { cb(ok) } }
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

    /**
     * Resolves the first-hop hostname via Android's system DNS (since pure-Go Linux
     * binaries lack /etc/resolv.conf on stock Android), while preserving the exact
     * logical hostname for known_hosts verification and leaving proxied target DNS
     * resolution to the bastion.
     */
    fun openSsh(
        sessionId: String,
        host: String,
        port: Int,
        user: String,
        password: String = "",
        privateKeyPem: String = "",
        keyPassphrase: String = "",
        proxyJump: String = "",
        jumpPassword: String = "",
        jumpPrivateKeyPem: String = "",
        jumpKeyPassphrase: String = "",
        trustHost: String = "",
        trustFingerprint: String = "",
        replaceHostKey: Boolean = false,
        saveHostKey: Boolean = true,
        cols: Int,
        rows: Int,
    ) {
        val attemptGen = genCounter.incrementAndGet()
        sessionAttemptGen[sessionId] = attemptGen
        dnsExecutor.execute {
            if (sessionAttemptGen[sessionId] != attemptGen) return@execute
            val trimmedHost = host.trim().removePrefix("[").removeSuffix("]")
            val trimmedJump = proxyJump.trim()
            var dialHost = ""
            var jumpDialHost = ""

            try {
                if (trimmedJump.isNotEmpty()) {
                    val jumpHostOnly = extractHostFromJump(trimmedJump)
                    if (jumpHostOnly.isNotEmpty() && !isIpLiteral(jumpHostOnly)) {
                        jumpDialHost = InetAddress.getByName(jumpHostOnly).hostAddress.orEmpty()
                    }
                } else if (trimmedHost.isNotEmpty() && !isIpLiteral(trimmedHost)) {
                    dialHost = InetAddress.getByName(trimmedHost).hostAddress.orEmpty()
                }
            } catch (t: Throwable) {
                if (sessionAttemptGen[sessionId] != attemptGen) return@execute
                val targetName = if (trimmedJump.isNotEmpty()) extractHostFromJump(trimmedJump) else trimmedHost
                dispatch(CoreEvent.Error(sessionId, "DNS lookup failed for $targetName: ${t.message}"))
                return@execute
            }

            if (sessionAttemptGen[sessionId] != attemptGen) return@execute

            val obj = JSONObject()
                .put("type", "open_ssh")
                .put("id", sessionId)
                .put("host", trimmedHost)
                .put("dial_host", dialHost)
                .put("port", port)
                .put("user", user)
                .put("password", password)
                .put("private_key_pem", privateKeyPem)
                .put("key_passphrase", keyPassphrase)
                .put("proxy_jump", trimmedJump)
                .put("jump_dial_host", jumpDialHost)
                .put("jump_password", jumpPassword)
                .put("jump_private_key_pem", jumpPrivateKeyPem)
                .put("jump_key_passphrase", jumpKeyPassphrase)
                .put("trust_host", trustHost)
                .put("trust_fingerprint", trustFingerprint)
                .put("replace_host_key", replaceHostKey)
                .put("save_host_key", saveHostKey)
                .put("known_hosts_path", knownHostsFile.absolutePath)
                .put("cols", cols)
                .put("rows", rows)
            send(obj)
        }
    }

    fun sendInputBytes(sessionId: String, bytes: ByteArray) {
        if (bytes.isEmpty()) return
        var off = 0
        while (off < bytes.size) {
            val end = minOf(off + INPUT_CHUNK_BYTES, bytes.size)
            val slice = if (off == 0 && end == bytes.size) bytes else bytes.copyOfRange(off, end)
            send(
                JSONObject()
                    .put("type", "input")
                    .put("id", sessionId)
                    .put("data", Protocol.encodeBase64(slice)),
                isInput = true,
            )
            off = end
        }
    }

    fun sendInputText(sessionId: String, text: String, onComplete: ((Boolean) -> Unit)? = null) {
        if (text.isEmpty()) {
            onComplete?.invoke(true)
            return
        }
        val allOk = java.util.concurrent.atomic.AtomicBoolean(true)
        // Split large pastes on safe UTF-16 boundaries so frames never approach the 4 MiB limit.
        var off = 0
        val n = text.length
        while (off < n) {
            var end = minOf(off + INPUT_CHUNK_CHARS, n)
            if (end < n && Character.isHighSurrogate(text[end - 1])) {
                end--
            }
            if (end <= off) {
                end = minOf(off + 2, n)
            }
            val chunk = text.substring(off, end)
            val isLast = end >= n
            send(
                JSONObject()
                    .put("type", "input")
                    .put("id", sessionId)
                    .put("text", chunk),
                isInput = true,
                onComplete = if (onComplete != null) {
                    { ok ->
                        if (!ok) allOk.set(false)
                        if (isLast) onComplete(allOk.get())
                    }
                } else {
                    null
                },
            )
            off = end
        }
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
        exportsDir.mkdirs()
        val outFile = File(exportsDir, "shellzero-log-${System.currentTimeMillis()}.txt")
        send(
            JSONObject()
                .put("type", "export_log")
                .put("id", sessionId)
                .put("export_path", outFile.absolutePath)
        )
    }

    /**
     * Sends text sequentially one chunk at a time, waiting for real Go transport-level
     * `input_ack` on each chunk before sending the next. Never fabricates a premature
     * timeout while the transport is still alive (which could cause duplicate command
     * execution on slow mobile networks); instead, any disconnect / keepalive teardown /
     * pipe failure immediately resolves the pending ack with `ok = false`.
     */
    fun sendInputTextAcked(
        sessionId: String,
        text: String,
        onResult: (ok: Boolean, errorMessage: String) -> Unit,
    ) {
        if (text.isEmpty()) {
            mainHandler.post { onResult(true, "") }
            return
        }
        val chunks = mutableListOf<String>()
        var off = 0
        val n = text.length
        while (off < n) {
            var end = minOf(off + INPUT_CHUNK_CHARS, n)
            if (end < n && Character.isHighSurrogate(text[end - 1])) {
                end--
            }
            if (end <= off) {
                end = minOf(off + 2, n)
            }
            chunks.add(text.substring(off, end))
            off = end
        }

        val settled = AtomicBoolean(false)
        fun finish(ok: Boolean, msg: String) {
            if (settled.compareAndSet(false, true)) {
                onResult(ok, msg)
            }
        }

        fun sendChunkAt(index: Int) {
            if (settled.get()) return
            if (index >= chunks.size) {
                finish(true, "")
                return
            }
            val seq = inputSeqCounter.incrementAndGet()
            pendingInputAcks[seq] = PendingAck(sessionId) { ok, msg ->
                if (!ok) {
                    finish(false, msg)
                } else {
                    sendChunkAt(index + 1)
                }
            }
            send(
                JSONObject()
                    .put("type", "input")
                    .put("id", sessionId)
                    .put("text", chunks[index])
                    .put("seq", seq),
                isInput = true,
                onComplete = { pipeOk ->
                    if (!pipeOk) {
                        resolvePendingAck(seq, false, "pipe write failed")
                    }
                },
            )
        }

        sendChunkAt(0)
    }

    fun inspectPrivateKey(requestId: String, privateKeyPem: String, passphrase: String = "") {
        send(
            JSONObject()
                .put("type", "inspect_key")
                .put("id", requestId)
                .put("private_key_pem", privateKeyPem)
                .put("key_passphrase", passphrase)
        )
    }

    fun sendAuthResponse(
        sessionId: String,
        challengeId: String,
        answers: List<String>,
        cancelled: Boolean = false,
    ) {
        val arr = JSONArray()
        for (a in answers) arr.put(a)
        send(
            JSONObject()
                .put("type", "auth_response")
                .put("id", sessionId)
                .put("challenge_id", challengeId)
                .put("answers", arr)
                .put("cancelled", cancelled)
        )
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
        // Invalidate any pending DNS lookup and acks for this session before sending close.
        sessionAttemptGen[sessionId] = genCounter.incrementAndGet()
        latestFrames.remove(sessionId)
        failPendingAcksForSession(sessionId, "session closed")
        send(JSONObject().put("type", "close").put("id", sessionId))
    }

    fun shutdown() {
        val toClose: CoreHandle?
        synchronized(this) {
            stopped = true
            toClose = activeHandle
            activeHandle = null
        }
        latestFrames.clear()
        failAllPendingAcks("core stopped")
        if (toClose != null) {
            destroyProcessAsync(toClose)
        }
    }

    private fun destroyProcessAsync(handle: CoreHandle) {
        Thread({
            try {
                handle.process.destroy()
            } catch (_: Throwable) {
            }
            try {
                handle.outStream.close()
            } catch (_: Throwable) {
            }
            try {
                if (!handle.process.waitFor(400, TimeUnit.MILLISECONDS)) {
                    handle.process.destroyForcibly()
                }
            } catch (_: Throwable) {
                try {
                    handle.process.destroyForcibly()
                } catch (_: Throwable) {
                }
            }
        }, "shellzero-core-teardown-${handle.gen}").apply {
            isDaemon = true
            start()
        }
    }

    companion object {
        private const val TAG = "ShellZeroCore"
        private const val MAX_FRAME_BYTES = 4 * 1024 * 1024
        private const val MAX_OUTBOUND_FRAME_BYTES = 2 * 1024 * 1024
        private const val MAX_PENDING_INPUT_FRAMES = 512
        private const val INPUT_CHUNK_BYTES = 48 * 1024
        private const val INPUT_CHUNK_CHARS = 32 * 1024

        internal fun extractHostFromJump(spec: String): String {
            var s = spec.trim()
            val at = s.lastIndexOf('@')
            if (at >= 0) s = s.substring(at + 1)
            if (s.startsWith("[")) {
                val close = s.indexOf(']')
                if (close > 1) return s.substring(1, close)
            }
            val colon = s.lastIndexOf(':')
            if (colon > 0 && s.indexOf(':') == colon) {
                return s.substring(0, colon)
            }
            return s
        }

        internal fun isIpLiteral(host: String): Boolean {
            if (host.contains(':')) return true // IPv6 literal
            val parts = host.split('.')
            if (parts.size != 4) return false
            return parts.all { p ->
                val v = p.toIntOrNull()
                v != null && v in 0..255
            }
        }
    }
}
