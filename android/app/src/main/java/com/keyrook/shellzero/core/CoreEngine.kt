package com.keyrook.shellzero.core

import android.content.Context
import android.content.pm.ApplicationInfo
import android.net.LocalServerSocket
import android.net.LocalSocket
import android.os.Handler
import android.os.Looper
import android.os.Process as AndroidProcess
import android.util.Base64
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.File
import java.net.InetAddress
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.Semaphore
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
    private val ipcExecutor = Executors.newFixedThreadPool(4) { r ->
        Thread(r, "shellzero-ipc").apply { isDaemon = true }
    }
    private val ipcConcurrency = Semaphore(8)
    private val ipcDnsQueryCount = AtomicInteger(0)
    private val listeners = CopyOnWriteArrayList<Listener>()

    @Volatile
    private var activeHandle: CoreHandle? = null

    @Volatile
    private var ipcServerSocket: LocalServerSocket? = null

    @Volatile
    private var ipcSocketName: String = ""

    @Volatile
    private var ipcTokenBytes: ByteArray = ByteArray(0)

    @Volatile
    private var ipcTokenHex: String = ""

    @Volatile
    private var stopped = false

    val homeDir: File = File(context.filesDir, "home").apply { mkdirs() }
    val sshDir: File = File(homeDir, ".ssh").apply { mkdirs() }
    val knownHostsFile: File = File(sshDir, "known_hosts")
    val savedHostsIndexFile: File = File(sshDir, "shellzero_hosts.json")
    val exportsDir: File = File(context.cacheDir, "exports").apply { mkdirs() }
    val sftpStageDir: File = File(context.cacheDir, "sftp_stage").apply { mkdirs() }

    internal fun ipcDnsQueriesForTest(): Int = ipcDnsQueryCount.get()

    /**
     * Writes a non-secret saved host directory summary asynchronously (aliases,
     * hostnames, ports, ProxyJump, key labels — never passwords or private keys)
     * so CLI commands like `hosts` and `ssh --list` show live saved hosts in terminal.
     */
    fun syncSavedHostIndex(hosts: List<SshHostProfile>, keys: List<StoredSshKey>) {
        val snapshotHosts = hosts.toList()
        val keyNames = keys.associate { it.id to it.name }
        ipcExecutor.execute {
            val arr = JSONArray()
            for (h in snapshotHosts) {
                arr.put(
                    JSONObject()
                        .put("label", h.label)
                        .put("user", h.user)
                        .put("host", h.host)
                        .put("port", h.port)
                        .put("proxy_jump", h.proxyJump)
                        .put("key_name", keyNames[h.keyId].orEmpty())
                )
            }
            try {
                sshDir.mkdirs()
                val tmp = File(sshDir, "shellzero_hosts.json.tmp")
                tmp.writeText(arr.toString(), Charsets.UTF_8)
                tmp.setReadable(false, false)
                tmp.setReadable(true, true)
                tmp.setWritable(false, false)
                tmp.setWritable(true, true)
                if (!tmp.renameTo(savedHostsIndexFile)) {
                    savedHostsIndexFile.writeText(arr.toString(), Charsets.UTF_8)
                    tmp.delete()
                }
            } catch (t: Throwable) {
                if (isDebuggable) Log.w(TAG, "Failed writing saved host index: ${t.message}")
            }
        }
    }

    @Synchronized
    private fun ensureIpcBridgeStarted(): Pair<String, String> {
        if (ipcServerSocket != null && ipcSocketName.isNotEmpty() && ipcTokenHex.isNotEmpty()) {
            return ipcSocketName to ipcTokenHex
        }
        val rng = SecureRandom()
        val nameRnd = ByteArray(16).also { rng.nextBytes(it) }
        val tokRnd = ByteArray(16).also { rng.nextBytes(it) }
        val name = "shellzero-ipc-" + nameRnd.joinToString("") { "%02x".format(it) }
        val tokHex = tokRnd.joinToString("") { "%02x".format(it) }
        return try {
            val server = LocalServerSocket(name)
            ipcServerSocket = server
            ipcSocketName = name
            ipcTokenHex = tokHex
            ipcTokenBytes = tokHex.toByteArray(Charsets.UTF_8)
            val myUid = AndroidProcess.myUid()
            Thread({
                while (!stopped && ipcServerSocket === server) {
                    val client: LocalSocket = try {
                        server.accept()
                    } catch (_: Throwable) {
                        break
                    }
                    // Strict kernel SO_PEERCRED UID check BEFORE dispatching any worker thread.
                    val peerOk = try {
                        client.peerCredentials.uid == myUid
                    } catch (_: Throwable) {
                        false
                    }
                    if (!peerOk || !ipcConcurrency.tryAcquire()) {
                        try {
                            client.close()
                        } catch (_: Throwable) {
                        }
                        continue
                    }
                    ipcExecutor.execute {
                        try {
                            handleIpcClient(client)
                        } finally {
                            ipcConcurrency.release()
                        }
                    }
                }
            }, "shellzero-ipc-bridge").apply {
                isDaemon = true
                start()
            }
            name to tokHex
        } catch (t: Throwable) {
            if (isDebuggable) Log.w(TAG, "Failed starting local IPC bridge: ${t.message}")
            "" to ""
        }
    }

    private fun handleIpcClient(client: LocalSocket) {
        try {
            client.soTimeout = 3000
            val inp = client.inputStream
            val baos = ByteArrayOutputStream()
            val chunk = ByteArray(4096)
            var foundNewline = false
            while (baos.size() < MAX_IPC_LINE_BYTES) {
                val n = inp.read(chunk)
                if (n <= 0) break
                val nlIdx = (0 until n).firstOrNull { chunk[it] == '\n'.code.toByte() }
                if (nlIdx != null) {
                    baos.write(chunk, 0, nlIdx)
                    foundNewline = true
                    break
                }
                baos.write(chunk, 0, n)
            }
            val out = client.outputStream
            if (!foundNewline && baos.size() >= MAX_IPC_LINE_BYTES) {
                out.write("ERR request too large\n".toByteArray(Charsets.UTF_8))
                out.flush()
                return
            }
            val line = baos.toString("UTF-8").trim()
            val parts = line.split(' ', limit = 4)
            if (parts.size < 4) {
                out.write("ERR malformed request\n".toByteArray(Charsets.UTF_8))
                out.flush()
                return
            }
            val expectedToken = ipcTokenBytes
            val suppliedToken = parts[0].toByteArray(Charsets.UTF_8)
            if (expectedToken.isEmpty() || !MessageDigest.isEqual(expectedToken, suppliedToken)) {
                out.write("ERR unauthorized\n".toByteArray(Charsets.UTF_8))
                out.flush()
                return
            }
            val sessionId = if (parts[1] == "-") "" else parts[1]
            val action = parts[2]
            val payload = parts[3]

            when (action) {
                "DNS" -> {
                    val host = payload.trim().removePrefix("[").removeSuffix("]")
                    if (host.isEmpty() || host.length > 255) {
                        out.write("ERR invalid hostname\n".toByteArray(Charsets.UTF_8))
                    } else {
                        try {
                            val addrs = InetAddress.getAllByName(host)
                            ipcDnsQueryCount.incrementAndGet()
                            val sb = StringBuilder("OK\n")
                            for (a in addrs) {
                                val ip = a.hostAddress
                                if (!ip.isNullOrEmpty()) sb.append(ip).append('\n')
                            }
                            out.write(sb.toString().toByteArray(Charsets.UTF_8))
                        } catch (t: Throwable) {
                            val msg = (t.message ?: "lookup failed").replace('\n', ' ').replace('\r', ' ')
                            out.write("ERR $msg\n".toByteArray(Charsets.UTF_8))
                        }
                    }
                }
                "SSH" -> {
                    if (payload.length > 16 * 1024) {
                        out.write("ERR payload too large\n".toByteArray(Charsets.UTF_8))
                    } else {
                        val raw = Base64.decode(payload, Base64.URL_SAFE or Base64.NO_PADDING)
                        val obj = JSONObject(String(raw, Charsets.UTF_8))
                        dispatch(
                            CoreEvent.SshRequest(
                                SshRequestData(
                                    sessionId = sessionId,
                                    target = obj.optString("target", ""),
                                    user = obj.optString("user", ""),
                                    host = obj.optString("host", ""),
                                    port = obj.optInt("port", 0),
                                    proxyJump = obj.optString("proxy_jump", ""),
                                    keyName = obj.optString("key_name", ""),
                                    forwards = Protocol.parseTunnelSpecs(obj.optJSONArray("forwards")),
                                    openUi = obj.optBoolean("open_ui", false),
                                )
                            )
                        )
                        out.write("OK\n".toByteArray(Charsets.UTF_8))
                    }
                }
                "PBCOPY" -> {
                    val raw = Base64.decode(payload, Base64.URL_SAFE or Base64.NO_PADDING)
                    if (raw.size > MAX_PBCOPY_BYTES) {
                        out.write("ERR clipboard limit exceeded\n".toByteArray(Charsets.UTF_8))
                    } else {
                        dispatch(CoreEvent.LocalClipboardCopy(sessionId, String(raw, Charsets.UTF_8)))
                        out.write("OK\n".toByteArray(Charsets.UTF_8))
                    }
                }
                "OPEN" -> {
                    val raw = Base64.decode(payload, Base64.URL_SAFE or Base64.NO_PADDING)
                    val urlStr = String(raw, Charsets.UTF_8).trim()
                    val lower = urlStr.lowercase(java.util.Locale.ROOT)
                    if (urlStr.length > 4096 || (!lower.startsWith("https://") && !lower.startsWith("http://"))) {
                        out.write("ERR unsupported URL scheme\n".toByteArray(Charsets.UTF_8))
                    } else {
                        dispatch(CoreEvent.OpenUrl(sessionId, urlStr))
                        out.write("OK\n".toByteArray(Charsets.UTF_8))
                    }
                }
                else -> out.write("ERR unknown action\n".toByteArray(Charsets.UTF_8))
            }
            out.flush()
        } catch (_: Throwable) {
        } finally {
            try {
                client.close()
            } catch (_: Throwable) {
            }
        }
    }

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
            val (ipcSock, ipcTok) = ensureIpcBridgeStarted()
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
                if (ipcSock.isNotEmpty() && ipcTok.isNotEmpty()) {
                    put("SHELLZERO_IPC_SOCK", ipcSock)
                    put("SHELLZERO_IPC_TOKEN", ipcTok)
                }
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

    // --- SFTP over active SSH2 session ---

    fun createSftpStageFile(prefix: String = "sftp", extensionHint: String = ""): File {
        sftpStageDir.mkdirs()
        val safeExt = extensionHint.filter { it.isLetterOrDigit() || it == '.' }.take(12)
        val suffix = if (safeExt.startsWith(".")) safeExt else if (safeExt.isNotEmpty()) ".$safeExt" else ".tmp"
        return File(sftpStageDir, "${prefix}-${java.util.UUID.randomUUID()}$suffix")
    }

    fun cleanupStaleSftpStaging(maxAgeMs: Long = 3_600_000L) {
        val cutoff = System.currentTimeMillis() - maxAgeMs
        sftpStageDir.listFiles()?.forEach { f ->
            if (f.isFile && f.lastModified() < cutoff) {
                runCatching { f.delete() }
            }
        }
    }

    fun sftpList(sessionId: String, reqId: String, path: String = "") {
        send(
            JSONObject()
                .put("type", "sftp_list")
                .put("id", sessionId)
                .put("req_id", reqId)
                .put("path", path)
        )
    }

    fun sftpPreview(sessionId: String, reqId: String, path: String, maxBytes: Int = 128 * 1024) {
        send(
            JSONObject()
                .put("type", "sftp_preview")
                .put("id", sessionId)
                .put("req_id", reqId)
                .put("path", path)
                .put("max_bytes", maxBytes)
        )
    }

    fun sftpDownload(sessionId: String, reqId: String, remotePath: String, localStageFile: File) {
        sftpStageDir.mkdirs()
        send(
            JSONObject()
                .put("type", "sftp_download")
                .put("id", sessionId)
                .put("req_id", reqId)
                .put("path", remotePath)
                .put("local_path", localStageFile.absolutePath)
        )
    }

    fun sftpUpload(sessionId: String, reqId: String, remotePath: String, localStageFile: File) {
        send(
            JSONObject()
                .put("type", "sftp_upload")
                .put("id", sessionId)
                .put("req_id", reqId)
                .put("path", remotePath)
                .put("local_path", localStageFile.absolutePath)
        )
    }

    fun sftpMkdir(sessionId: String, reqId: String, remotePath: String) {
        send(
            JSONObject()
                .put("type", "sftp_mkdir")
                .put("id", sessionId)
                .put("req_id", reqId)
                .put("path", remotePath)
        )
    }

    fun sftpRename(sessionId: String, reqId: String, oldPath: String, newPath: String) {
        send(
            JSONObject()
                .put("type", "sftp_rename")
                .put("id", sessionId)
                .put("req_id", reqId)
                .put("path", oldPath)
                .put("new_path", newPath)
        )
    }

    fun sftpDelete(sessionId: String, reqId: String, remotePath: String, isDir: Boolean) {
        send(
            JSONObject()
                .put("type", "sftp_delete")
                .put("id", sessionId)
                .put("req_id", reqId)
                .put("path", remotePath)
                .put("is_dir", isDir)
        )
    }

    fun sftpCancel(reqId: String) {
        send(
            JSONObject()
                .put("type", "sftp_cancel")
                .put("req_id", reqId)
        )
    }

    // --- SSH Port Forwarding (-L / -R / -D) ---

    fun tunnelStart(sessionId: String, reqId: String, spec: TunnelSpecData) {
        val tObj = JSONObject()
            .put("id", spec.id)
            .put("kind", spec.kind)
            .put("bind_addr", spec.bindAddr)
            .put("bind_port", spec.bindPort)
            .put("target_host", spec.targetHost)
            .put("target_port", spec.targetPort)
        send(
            JSONObject()
                .put("type", "tunnel_start")
                .put("id", sessionId)
                .put("req_id", reqId)
                .put("tunnel", tObj)
        )
    }

    fun tunnelStop(sessionId: String, reqId: String, tunnelId: String) {
        send(
            JSONObject()
                .put("type", "tunnel_stop")
                .put("id", sessionId)
                .put("req_id", reqId)
                .put("tunnel_id", tunnelId)
        )
    }

    fun tunnelList(sessionId: String, reqId: String) {
        send(
            JSONObject()
                .put("type", "tunnel_list")
                .put("id", sessionId)
                .put("req_id", reqId)
        )
    }

    // --- Known Hosts management ---

    fun listKnownHosts(reqId: String) {
        send(
            JSONObject()
                .put("type", "known_hosts_list")
                .put("req_id", reqId)
                .put("known_hosts_path", knownHostsFile.absolutePath)
        )
    }

    fun removeKnownHost(reqId: String, line: Int, hosts: String, marker: String, fingerprint: String) {
        send(
            JSONObject()
                .put("type", "known_hosts_remove")
                .put("req_id", reqId)
                .put("known_hosts_path", knownHostsFile.absolutePath)
                .put("line", line)
                .put("host", hosts)
                .put("marker", marker)
                .put("trust_fingerprint", fingerprint)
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
        val ipcSockToClose: LocalServerSocket?
        synchronized(this) {
            stopped = true
            toClose = activeHandle
            activeHandle = null
            ipcSockToClose = ipcServerSocket
            ipcServerSocket = null
            ipcSocketName = ""
            ipcTokenHex = ""
            ipcTokenBytes = ByteArray(0)
        }
        latestFrames.clear()
        failAllPendingAcks("core stopped")
        try {
            ipcSockToClose?.close()
        } catch (_: Throwable) {
        }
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
        private const val MAX_PBCOPY_BYTES = 128 * 1024
        private const val MAX_IPC_LINE_BYTES = 200 * 1024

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
