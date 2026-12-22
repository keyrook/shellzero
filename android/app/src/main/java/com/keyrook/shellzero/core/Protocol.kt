package com.keyrook.shellzero.core

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject

/**
 * Compact cell emitted by libghostty-vt 1.1.0 inside shellzero-mobile.
 */
data class CompactCell(
    val grapheme: String,
    val wide: Int, // 0=narrow, 1=double, 2=spacerTail, 3=spacerHead
    val flags: Int, // bits 0..7 style + bits 8..10 underline style
    val fg: Int, // 0 = theme default, else 0x01RRGGBB
    val bg: Int, // 0 = theme default, else 0x01RRGGBB
    val ul: Int, // 0 = inherit fg, else 0x01RRGGBB
) {
    val bold: Boolean get() = (flags and (1 shl 0)) != 0
    val italic: Boolean get() = (flags and (1 shl 1)) != 0
    val faint: Boolean get() = (flags and (1 shl 2)) != 0
    val inverse: Boolean get() = (flags and (1 shl 4)) != 0
    val invisible: Boolean get() = (flags and (1 shl 5)) != 0
    val strikethrough: Boolean get() = (flags and (1 shl 6)) != 0
    val overline: Boolean get() = (flags and (1 shl 7)) != 0
    val underline: Int get() = (flags ushr 8) and 0x7

    companion object {
        const val WIDE_NARROW = 0
        const val WIDE_DOUBLE = 1
        const val WIDE_SPACER_TAIL = 2
        const val WIDE_SPACER_HEAD = 3

        fun toArgb(packed: Int): Int = (0xFF shl 24) or (packed and 0x00FFFFFF)
    }
}

data class FrameCursor(
    val x: Int,
    val y: Int,
    val visible: Boolean,
    val blinking: Boolean,
    val wideTail: Boolean,
)

data class FrameScrollbar(
    val total: Long,
    val offset: Long,
    val len: Long,
    val atBottom: Boolean,
)

data class FrameModes(
    val altScreen: Boolean,
    val appCursor: Boolean,
    val bracketedPaste: Boolean,
    val mouseTracking: Boolean,
    val mouseSgr: Boolean,
)

data class TerminalFrame(
    val sessionId: String,
    val cols: Int,
    val rows: Int,
    val title: String,
    val cursor: FrameCursor,
    val scrollbar: FrameScrollbar,
    val modes: FrameModes,
    val grid: Array<Array<CompactCell>>,
)

data class HostKeyPrompt(
    val sessionId: String,
    val host: String,
    val fingerprint: String,
    val keyType: String,
    val status: String = "unknown", // "unknown" (TOFU) | "changed" (MITM warning)
    val expectedKey: String = "",
)

data class GeneratedKeyResult(
    val requestId: String,
    val privatePem: String,
    val publicKey: String,
    val fingerprint: String,
    val keyType: String,
)

data class KeyInspectionResult(
    val requestId: String,
    val keyType: String,
    val fingerprint: String,
    val publicKey: String,
    val encrypted: Boolean,
)

data class AuthQuestion(
    val prompt: String,
    val echo: Boolean,
)

data class AuthPromptData(
    val sessionId: String,
    val challengeId: String,
    val host: String = "",
    val name: String,
    val instruction: String,
    val questions: List<AuthQuestion>,
)

data class TunnelSpecData(
    val id: String = "",
    val kind: String, // "local" | "remote" | "dynamic"
    val bindAddr: String = "127.0.0.1",
    val bindPort: Int,
    val targetHost: String = "",
    val targetPort: Int = 0,
)

data class TunnelStatusData(
    val id: String,
    val kind: String,
    val bindAddr: String,
    val bindPort: Int,
    val targetHost: String = "",
    val targetPort: Int = 0,
    val active: Boolean = true,
    val activeConns: Long = 0L,
    val bytesTx: Long = 0L,
    val bytesRx: Long = 0L,
    val error: String = "",
)

data class SftpEntry(
    val name: String,
    val path: String,
    val size: Long,
    val isDir: Boolean,
    val isSymlink: Boolean,
    val mode: String,
    val modTime: Long,
)

data class KnownHostEntry(
    val line: Int,
    val hosts: String,
    val hashed: Boolean,
    val marker: String,
    val keyType: String,
    val fingerprint: String,
)

data class SshRequestData(
    val sessionId: String,
    val target: String = "",
    val user: String = "",
    val host: String = "",
    val port: Int = 0,
    val proxyJump: String = "",
    val keyName: String = "",
    val forwards: List<TunnelSpecData> = emptyList(),
    val openUi: Boolean = false,
)

sealed class CoreEvent {
    data class HelloOk(val version: String, val vtVersion: String, val defaultShell: String) : CoreEvent()
    data class Opened(val sessionId: String, val kind: String, val label: String) : CoreEvent()
    data class Frame(val frame: TerminalFrame) : CoreEvent()
    data class Closed(val sessionId: String, val reason: String) : CoreEvent()
    data class Error(val sessionId: String, val message: String, val reqId: String = "") : CoreEvent()
    data class InputAck(val sessionId: String, val seq: Long, val ok: Boolean, val message: String = "") : CoreEvent()
    data class HostKeyRequired(val prompt: HostKeyPrompt) : CoreEvent()
    data class AuthPrompt(val prompt: AuthPromptData) : CoreEvent()
    data class SshRequest(val request: SshRequestData) : CoreEvent()
    data class LocalClipboardCopy(val sessionId: String, val text: String) : CoreEvent()
    data class OpenUrl(val sessionId: String, val url: String) : CoreEvent()
    data class KeyGenerated(val key: GeneratedKeyResult) : CoreEvent()
    data class KeyInspected(val key: KeyInspectionResult) : CoreEvent()
    data class Osc52Copy(val sessionId: String, val text: String) : CoreEvent()
    data class SearchResult(val sessionId: String, val total: Int, val selectedIndex: Int) : CoreEvent()
    data class LogExported(val sessionId: String, val text: String, val exportPath: String = "", val exportBytes: Int = 0) : CoreEvent()
    data class SftpList(
        val sessionId: String,
        val reqId: String,
        val path: String,
        val entries: List<SftpEntry>,
        val truncated: Boolean = false,
    ) : CoreEvent()
    data class SftpPreview(
        val sessionId: String,
        val reqId: String,
        val path: String,
        val text: String,
        val size: Long,
        val truncated: Boolean,
        val binary: Boolean,
    ) : CoreEvent()
    data class SftpProgress(
        val sessionId: String,
        val reqId: String,
        val op: String,
        val path: String,
        val bytesDone: Long,
        val bytesTotal: Long,
    ) : CoreEvent()
    data class SftpTransferOk(
        val sessionId: String,
        val reqId: String,
        val op: String,
        val path: String,
        val localPath: String,
        val bytesTotal: Long,
    ) : CoreEvent()
    data class SftpOpOk(
        val sessionId: String,
        val reqId: String,
        val op: String,
        val path: String,
    ) : CoreEvent()
    data class SftpError(
        val sessionId: String,
        val reqId: String,
        val message: String,
    ) : CoreEvent()
    data class TunnelList(
        val sessionId: String,
        val reqId: String,
        val tunnels: List<TunnelStatusData>,
    ) : CoreEvent()
    data class TunnelError(
        val sessionId: String,
        val reqId: String,
        val message: String,
    ) : CoreEvent()
    data class KnownHostsData(
        val reqId: String,
        val entries: List<KnownHostEntry>,
    ) : CoreEvent()
    data class CoreDied(val reason: String) : CoreEvent()
}

object Protocol {
    fun encodeBase64(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.NO_WRAP)

    fun parseEvent(jsonStr: String): CoreEvent? {
        val obj = JSONObject(jsonStr)
        return when (obj.optString("type")) {
            "hello_ok" -> CoreEvent.HelloOk(
                version = obj.optString("version", "0.2.0"),
                vtVersion = obj.optString("vt_version", "1.1.0"),
                defaultShell = obj.optString("default_shell", "/system/bin/sh"),
            )
            "opened" -> CoreEvent.Opened(
                sessionId = obj.optString("id"),
                kind = obj.optString("kind"),
                label = obj.optString("label"),
            )
            "frame" -> CoreEvent.Frame(parseFrame(obj))
            "closed" -> CoreEvent.Closed(
                sessionId = obj.optString("id"),
                reason = obj.optString("reason", "closed"),
            )
            "error" -> CoreEvent.Error(
                sessionId = obj.optString("id"),
                message = obj.optString("message", "Unknown error"),
                reqId = obj.optString("req_id", ""),
            )
            "input_ack" -> CoreEvent.InputAck(
                sessionId = obj.optString("id"),
                seq = obj.optLong("seq", 0L),
                ok = obj.optBoolean("ok", false),
                message = obj.optString("message", ""),
            )
            "hostkey_prompt" -> CoreEvent.HostKeyRequired(
                HostKeyPrompt(
                    sessionId = obj.optString("id"),
                    host = obj.optString("host"),
                    fingerprint = obj.optString("fingerprint"),
                    keyType = obj.optString("key_type"),
                    status = obj.optString("hostkey_status", "unknown"),
                    expectedKey = obj.optString("expected_key", ""),
                )
            )
            "auth_prompt" -> {
                val qArr = obj.optJSONArray("questions") ?: JSONArray()
                val qs = List(qArr.length()) { i ->
                    val q = qArr.optJSONObject(i) ?: JSONObject()
                    AuthQuestion(
                        prompt = q.optString("prompt", ""),
                        echo = q.optBoolean("echo", false),
                    )
                }
                CoreEvent.AuthPrompt(
                    AuthPromptData(
                        sessionId = obj.optString("id"),
                        challengeId = obj.optString("challenge_id"),
                        host = obj.optString("host", ""),
                        name = obj.optString("name", ""),
                        instruction = obj.optString("instruction", ""),
                        questions = qs,
                    )
                )
            }
            "keygen_ok" -> CoreEvent.KeyGenerated(
                GeneratedKeyResult(
                    requestId = obj.optString("id"),
                    privatePem = obj.optString("private_pem"),
                    publicKey = obj.optString("public_key"),
                    fingerprint = obj.optString("fingerprint"),
                    keyType = obj.optString("key_type"),
                )
            )
            "key_inspected" -> CoreEvent.KeyInspected(
                KeyInspectionResult(
                    requestId = obj.optString("id"),
                    keyType = obj.optString("key_type"),
                    fingerprint = obj.optString("fingerprint"),
                    publicKey = obj.optString("public_key"),
                    encrypted = obj.optBoolean("encrypted", false),
                )
            )
            "osc52" -> CoreEvent.Osc52Copy(
                sessionId = obj.optString("id"),
                text = obj.optString("text"),
            )
            "ssh_request" -> {
                val req = obj.optJSONObject("ssh_request") ?: JSONObject()
                CoreEvent.SshRequest(
                    SshRequestData(
                        sessionId = obj.optString("id"),
                        target = req.optString("target", ""),
                        user = req.optString("user", ""),
                        host = req.optString("host", ""),
                        port = req.optInt("port", 0),
                        proxyJump = req.optString("proxy_jump", ""),
                        keyName = req.optString("key_name", ""),
                        forwards = parseTunnelSpecs(req.optJSONArray("forwards")),
                        openUi = req.optBoolean("open_ui", false),
                    )
                )
            }
            "local_clipboard" -> CoreEvent.LocalClipboardCopy(
                sessionId = obj.optString("id"),
                text = obj.optString("text", ""),
            )
            "open_url" -> CoreEvent.OpenUrl(
                sessionId = obj.optString("id"),
                url = obj.optString("text", ""),
            )
            "search_result" -> CoreEvent.SearchResult(
                sessionId = obj.optString("id"),
                total = obj.optInt("search_total", 0),
                selectedIndex = obj.optInt("search_index", -1),
            )
            "log_exported" -> CoreEvent.LogExported(
                sessionId = obj.optString("id"),
                text = obj.optString("text"),
                exportPath = obj.optString("export_path"),
                exportBytes = obj.optInt("export_bytes", 0),
            )
            "sftp_list_ok" -> {
                val arr = obj.optJSONArray("entries") ?: JSONArray()
                val entries = List(arr.length()) { i ->
                    val e = arr.optJSONObject(i) ?: JSONObject()
                    SftpEntry(
                        name = e.optString("name", ""),
                        path = e.optString("path", ""),
                        size = e.optLong("size", 0L),
                        isDir = e.optBoolean("is_dir", false),
                        isSymlink = e.optBoolean("is_symlink", false),
                        mode = e.optString("mode", ""),
                        modTime = e.optLong("mod_time", 0L),
                    )
                }
                CoreEvent.SftpList(
                    sessionId = obj.optString("id"),
                    reqId = obj.optString("req_id", ""),
                    path = obj.optString("path", "/"),
                    entries = entries,
                    truncated = obj.optBoolean("truncated", false),
                )
            }
            "sftp_preview_ok" -> CoreEvent.SftpPreview(
                sessionId = obj.optString("id"),
                reqId = obj.optString("req_id", ""),
                path = obj.optString("path", ""),
                text = obj.optString("text", ""),
                size = obj.optLong("size", 0L),
                truncated = obj.optBoolean("truncated", false),
                binary = obj.optBoolean("binary", false),
            )
            "sftp_progress" -> CoreEvent.SftpProgress(
                sessionId = obj.optString("id"),
                reqId = obj.optString("req_id", ""),
                op = obj.optString("op", ""),
                path = obj.optString("path", ""),
                bytesDone = obj.optLong("bytes_done", 0L),
                bytesTotal = obj.optLong("bytes_total", 0L),
            )
            "sftp_transfer_ok" -> CoreEvent.SftpTransferOk(
                sessionId = obj.optString("id"),
                reqId = obj.optString("req_id", ""),
                op = obj.optString("op", ""),
                path = obj.optString("path", ""),
                localPath = obj.optString("local_path", ""),
                bytesTotal = obj.optLong("bytes_total", 0L),
            )
            "sftp_op_ok" -> CoreEvent.SftpOpOk(
                sessionId = obj.optString("id"),
                reqId = obj.optString("req_id", ""),
                op = obj.optString("op", ""),
                path = obj.optString("path", ""),
            )
            "sftp_err" -> CoreEvent.SftpError(
                sessionId = obj.optString("id"),
                reqId = obj.optString("req_id", ""),
                message = obj.optString("message", "SFTP error"),
            )
            "tunnel_list" -> {
                val arr = obj.optJSONArray("tunnels") ?: JSONArray()
                val list = List(arr.length()) { i ->
                    val t = arr.optJSONObject(i) ?: JSONObject()
                    TunnelStatusData(
                        id = t.optString("id", ""),
                        kind = t.optString("kind", "local"),
                        bindAddr = t.optString("bind_addr", "127.0.0.1"),
                        bindPort = t.optInt("bind_port", 0),
                        targetHost = t.optString("target_host", ""),
                        targetPort = t.optInt("target_port", 0),
                        active = t.optBoolean("active", false),
                        activeConns = t.optLong("active_conns", 0L),
                        bytesTx = t.optLong("bytes_tx", 0L),
                        bytesRx = t.optLong("bytes_rx", 0L),
                        error = t.optString("error", ""),
                    )
                }
                CoreEvent.TunnelList(
                    sessionId = obj.optString("id"),
                    reqId = obj.optString("req_id", ""),
                    tunnels = list,
                )
            }
            "tunnel_err" -> CoreEvent.TunnelError(
                sessionId = obj.optString("id"),
                reqId = obj.optString("req_id", ""),
                message = obj.optString("message", "Port forwarding error"),
            )
            "known_hosts_data" -> {
                val arr = obj.optJSONArray("known_hosts") ?: JSONArray()
                val list = List(arr.length()) { i ->
                    val k = arr.optJSONObject(i) ?: JSONObject()
                    KnownHostEntry(
                        line = k.optInt("line", 0),
                        hosts = k.optString("hosts", ""),
                        hashed = k.optBoolean("hashed", false),
                        marker = k.optString("marker", ""),
                        keyType = k.optString("key_type", ""),
                        fingerprint = k.optString("fingerprint", ""),
                    )
                }
                CoreEvent.KnownHostsData(
                    reqId = obj.optString("req_id", ""),
                    entries = list,
                )
            }
            else -> null
        }
    }

    internal fun parseTunnelSpecs(arr: JSONArray?): List<TunnelSpecData> {
        if (arr == null) return emptyList()
        return List(arr.length()) { i ->
            val o = arr.optJSONObject(i) ?: JSONObject()
            TunnelSpecData(
                id = o.optString("id", ""),
                kind = o.optString("kind", "local"),
                bindAddr = o.optString("bind_addr", "127.0.0.1").ifBlank { "127.0.0.1" },
                bindPort = o.optInt("bind_port", 0),
                targetHost = o.optString("target_host", ""),
                targetPort = o.optInt("target_port", 0),
            )
        }
    }

    private fun parseFrame(obj: JSONObject): TerminalFrame {
        val curObj = obj.optJSONObject("cursor")
        val cursor = FrameCursor(
            x = curObj?.optInt("x", 0) ?: 0,
            y = curObj?.optInt("y", 0) ?: 0,
            visible = curObj?.optBoolean("visible", true) ?: true,
            blinking = curObj?.optBoolean("blinking", false) ?: false,
            wideTail = curObj?.optBoolean("wide_tail", false) ?: false,
        )
        val sbObj = obj.optJSONObject("scrollbar")
        val scrollbar = FrameScrollbar(
            total = sbObj?.optLong("total", 0L) ?: 0L,
            offset = sbObj?.optLong("offset", 0L) ?: 0L,
            len = sbObj?.optLong("len", 0L) ?: 0L,
            atBottom = sbObj?.optBoolean("at_bottom", true) ?: true,
        )
        val mObj = obj.optJSONObject("modes")
        val modes = FrameModes(
            altScreen = mObj?.optBoolean("alt_screen", false) ?: false,
            appCursor = mObj?.optBoolean("app_cursor", false) ?: false,
            bracketedPaste = mObj?.optBoolean("bracketed_paste", false) ?: false,
            mouseTracking = mObj?.optBoolean("mouse_tracking", false) ?: false,
            mouseSgr = mObj?.optBoolean("mouse_sgr", false) ?: false,
        )
        val gridArr: JSONArray = obj.optJSONArray("grid") ?: JSONArray()
        val grid = Array(gridArr.length()) { r ->
            val rowArr = gridArr.optJSONArray(r) ?: JSONArray()
            Array(rowArr.length()) { c ->
                val cell = rowArr.getJSONObject(c)
                CompactCell(
                    grapheme = cell.optString("g", ""),
                    wide = cell.optInt("w", 0),
                    flags = cell.optInt("f", 0),
                    fg = cell.optInt("fg", 0),
                    bg = cell.optInt("bg", 0),
                    ul = cell.optInt("ul", 0),
                )
            }
        }
        return TerminalFrame(
            sessionId = obj.optString("id"),
            cols = obj.optInt("cols", 48),
            rows = obj.optInt("rows", 24),
            title = obj.optString("title", ""),
            cursor = cursor,
            scrollbar = scrollbar,
            modes = modes,
            grid = grid,
        )
    }
}
