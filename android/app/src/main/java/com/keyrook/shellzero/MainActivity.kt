package com.keyrook.shellzero

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.provider.OpenableColumns
import android.text.Editable
import android.text.InputType
import android.text.TextUtils
import android.text.TextWatcher
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.keyrook.shellzero.core.AppSettings
import com.keyrook.shellzero.core.CoreEngine
import com.keyrook.shellzero.core.CoreEvent
import com.keyrook.shellzero.core.ShellZeroService
import com.keyrook.shellzero.core.SshHostProfile
import com.keyrook.shellzero.core.SshRequestData
import com.keyrook.shellzero.core.StoredSshKey
import com.keyrook.shellzero.core.TerminalFrame
import com.keyrook.shellzero.core.TunnelSpecData
import com.keyrook.shellzero.core.VaultStore
import com.keyrook.shellzero.ui.Dialogs
import com.keyrook.shellzero.ui.KeyrookTokens
import com.keyrook.shellzero.ui.QuickKeysBar
import com.keyrook.shellzero.ui.SftpBrowserDialog
import com.keyrook.shellzero.ui.TerminalTheme
import com.keyrook.shellzero.ui.TerminalView
import com.keyrook.shellzero.ui.Themes
import com.keyrook.shellzero.ui.TunnelsAndHostsDialogs
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.Locale
import java.util.UUID

data class TerminalTab(
    val id: String = UUID.randomUUID().toString(),
    var label: String,
    var kind: String, // local | ssh | playground
    var connected: Boolean = true,
    var rawMode: Boolean = false,
    var lastFrame: TerminalFrame? = null,
    var sshProfile: SshHostProfile? = null,
    var lastDisconnectReason: String = "",
    var activeTunnelCount: Int = 0,
    var pendingForwards: List<TunnelSpecData> = emptyList(),
    var composeDraft: String = "",
    var composeSelStart: Int = 0,
    var composeSelEnd: Int = 0,
)

class MainActivity : AppCompatActivity(), CoreEngine.Listener {

    private lateinit var vault: VaultStore
    private lateinit var settings: AppSettings
    private lateinit var theme: TerminalTheme

    private lateinit var rootLayout: LinearLayout
    private lateinit var topBar: LinearLayout
    private lateinit var tabsRow: LinearLayout
    private lateinit var sshBar: LinearLayout
    private lateinit var sshBarInfoTv: TextView
    private lateinit var sshFilesBtn: LinearLayout
    private lateinit var sshFilesIcon: ImageView
    private lateinit var sshFilesLabel: TextView
    private lateinit var sshTunnelsBtn: LinearLayout
    private lateinit var sshTunnelsIcon: ImageView
    private lateinit var sshTunnelsLabel: TextView
    private lateinit var reconnectBanner: LinearLayout
    private lateinit var reconnectTextTv: TextView
    private lateinit var reconnectBtn: TextView
    private lateinit var searchBar: LinearLayout
    private lateinit var searchInput: EditText
    private lateinit var searchCountTv: TextView
    private lateinit var composeBar: LinearLayout
    private lateinit var composeInput: EditText
    private lateinit var terminalView: TerminalView
    private lateinit var scrollBottomPill: LinearLayout
    private lateinit var scrollBottomIcon: ImageView
    private lateinit var scrollBottomText: TextView
    private lateinit var quickKeysBar: QuickKeysBar
    private lateinit var topDivider: View
    private lateinit var bottomDivider: View

    private var service: ShellZeroService? = null
    private var serviceBound = false
    private val tabs = mutableListOf<TerminalTab>()
    private var activeTabId: String? = null
    private var pendingRestoreTabId: String? = null
    private var pendingRestoreDraft: String = ""
    private var pendingRestoreSelStart: Int = 0
    private var pendingRestoreSelEnd: Int = 0
    private var composeSending: Boolean = false
    private var askedNotifPermissionThisSession: Boolean = false

    private data class PendingAuthAttempt(
        val profile: SshHostProfile,
        val password: String,
        val keyPassphrase: String = "",
        val jumpPassword: String = "",
        val jumpKeyPassphrase: String = "",
        val createdAtMs: Long = System.currentTimeMillis(),
    )

    private data class PendingKeyImport(
        val name: String,
        val pem: String,
    )

    private val pendingKeygenNames = mutableMapOf<String, String>()
    private val pendingKeyInspects = mutableMapOf<String, PendingKeyImport>()
    // Short-lived attempt state ONLY while connecting / confirming a host key.
    // Always cleared on Opened, Error, CoreDied, host-key cancel, or tab close.
    private val pendingAuthAttempts = mutableMapOf<String, PendingAuthAttempt>()
    private var pendingPemFileCallback: ((fileName: String, content: String) -> Unit)? = null
    private var pendingSftpUploadCallback: ((fileName: String, stageFile: File) -> Unit)? = null
    private var pendingSftpSaveFile: File? = null
    private var pendingSftpSaveName: String = ""
    private var pendingConfigFileCallback: ((content: String) -> Unit)? = null

    private val notifPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { _ ->
            // Non-blocking: SSH connects regardless; permission simply enables the ongoing FGS notification.
        }

    private val pemFilePicker =
        registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            val cb = pendingPemFileCallback
            pendingPemFileCallback = null
            if (uri == null || cb == null) return@registerForActivityResult
            try {
                var displayName = ""
                contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        if (idx >= 0) displayName = cursor.getString(idx).orEmpty()
                    }
                }
                val bytes = contentResolver.openInputStream(uri)?.use { stream ->
                    val out = ByteArrayOutputStream()
                    val chunk = ByteArray(4096)
                    var total = 0
                    while (true) {
                        val n = stream.read(chunk)
                        if (n < 0) break
                        total += n
                        if (total > MAX_KEY_FILE_BYTES) {
                            chunk.fill(0)
                            Toast.makeText(this, getString(R.string.key_file_too_large), Toast.LENGTH_LONG).show()
                            return@registerForActivityResult
                        }
                        out.write(chunk, 0, n)
                    }
                    chunk.fill(0)
                    out.toByteArray()
                }
                if (bytes == null) {
                    Toast.makeText(this, getString(R.string.key_file_read_failed), Toast.LENGTH_LONG).show()
                    return@registerForActivityResult
                }
                val text = String(bytes, Charsets.UTF_8)
                bytes.fill(0)
                cb(displayName, text)
            } catch (t: Throwable) {
                Log.w("ShellZero", "Failed reading key file", t)
                Toast.makeText(this, getString(R.string.key_file_read_failed), Toast.LENGTH_LONG).show()
            }
        }

    private val sftpUploadPicker =
        registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            val cb = pendingSftpUploadCallback
            pendingSftpUploadCallback = null
            if (uri == null || cb == null) return@registerForActivityResult
            val engine = service?.engine ?: return@registerForActivityResult
            Thread({
                var stageFile: File? = null
                try {
                    var displayName = "upload.bin"
                    var declaredSize = -1L
                    contentResolver.query(
                        uri,
                        arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                        null,
                        null,
                        null
                    )?.use { cursor ->
                        if (cursor.moveToFirst()) {
                            val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                            if (nameIdx >= 0) {
                                val candidate = cursor.getString(nameIdx).orEmpty().trim()
                                if (candidate.isNotEmpty()) displayName = candidate
                            }
                            val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                            if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                                declaredSize = cursor.getLong(sizeIdx)
                            }
                        }
                    }
                    val usableBytes = cacheDir.usableSpace
                    if (declaredSize > MAX_SFTP_UPLOAD_BYTES ||
                        (declaredSize > 0L && declaredSize + MIN_CACHE_HEADROOM_BYTES > usableBytes) ||
                        usableBytes < MIN_CACHE_HEADROOM_BYTES
                    ) {
                        throw IllegalStateException("Upload file exceeds 256 MB limit or available cache space")
                    }
                    val ext = displayName.substringAfterLast('.', "").takeIf { displayName.contains('.') }.orEmpty()
                    val outFile = engine.createSftpStageFile("up", ext)
                    stageFile = outFile
                    contentResolver.openInputStream(uri)?.use { input ->
                        outFile.outputStream().use { output ->
                            val buf = ByteArray(32 * 1024)
                            var copied = 0L
                            while (true) {
                                val n = input.read(buf)
                                if (n < 0) break
                                copied += n
                                if (copied > MAX_SFTP_UPLOAD_BYTES) {
                                    throw IllegalStateException("Upload file exceeds 256 MB limit")
                                }
                                output.write(buf, 0, n)
                            }
                            output.flush()
                        }
                    } ?: throw IllegalStateException("openInputStream returned null")
                    runOnUiThread {
                        if (!isFinishing && !isDestroyed) {
                            cb(displayName, outFile)
                        } else {
                            runCatching { outFile.delete() }
                        }
                    }
                } catch (t: Throwable) {
                    stageFile?.let { runCatching { it.delete() } }
                    Log.w("ShellZero", "Failed reading upload file", t)
                    runOnUiThread {
                        Toast.makeText(this, getString(R.string.sftp_file_read_failed), Toast.LENGTH_LONG).show()
                    }
                }
            }, "shellzero-sftp-upload-stage").apply {
                isDaemon = true
                start()
            }
        }

    private val sftpSaveDocumentPicker =
        registerForActivityResult(ActivityResultContracts.CreateDocument("*/*")) { uri ->
            val src = pendingSftpSaveFile
            val fileName = pendingSftpSaveName
            pendingSftpSaveFile = null
            pendingSftpSaveName = ""
            if (src == null) return@registerForActivityResult
            if (uri == null) {
                runCatching { src.delete() }
                return@registerForActivityResult
            }
            Thread({
                try {
                    contentResolver.openOutputStream(uri)?.use { output ->
                        src.inputStream().use { input ->
                            val buf = ByteArray(32 * 1024)
                            while (true) {
                                val n = input.read(buf)
                                if (n < 0) break
                                output.write(buf, 0, n)
                            }
                            output.flush()
                        }
                    } ?: throw IllegalStateException("openOutputStream returned null")
                    runOnUiThread {
                        Toast.makeText(this, getString(R.string.sftp_download_saved, fileName), Toast.LENGTH_SHORT).show()
                    }
                } catch (t: Throwable) {
                    Log.w("ShellZero", "Failed saving downloaded SFTP file", t)
                    runOnUiThread {
                        Toast.makeText(this, getString(R.string.sftp_file_save_failed), Toast.LENGTH_LONG).show()
                    }
                } finally {
                    runCatching { src.delete() }
                }
            }, "shellzero-sftp-download-save").apply {
                isDaemon = true
                start()
            }
        }

    private val sshConfigFilePicker =
        registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            val cb = pendingConfigFileCallback
            pendingConfigFileCallback = null
            if (uri == null || cb == null) return@registerForActivityResult
            Thread({
                try {
                    var tooLarge = false
                    val bytes = contentResolver.openInputStream(uri)?.use { stream ->
                        val out = ByteArrayOutputStream()
                        val chunk = ByteArray(4096)
                        var total = 0
                        while (true) {
                            val n = stream.read(chunk)
                            if (n < 0) break
                            total += n
                            if (total > MAX_SSH_CONFIG_BYTES) {
                                tooLarge = true
                                break
                            }
                            out.write(chunk, 0, n)
                        }
                        if (tooLarge) null else out.toByteArray()
                    }
                    runOnUiThread {
                        if (isFinishing || isDestroyed) return@runOnUiThread
                        when {
                            tooLarge -> Toast.makeText(this, getString(R.string.ssh_import_file_too_large), Toast.LENGTH_LONG).show()
                            bytes == null -> Toast.makeText(this, getString(R.string.key_file_read_failed), Toast.LENGTH_LONG).show()
                            else -> cb(String(bytes, Charsets.UTF_8))
                        }
                    }
                } catch (t: Throwable) {
                    Log.w("ShellZero", "Failed reading ssh config file", t)
                    runOnUiThread {
                        if (!isFinishing && !isDestroyed) {
                            Toast.makeText(this, getString(R.string.key_file_read_failed), Toast.LENGTH_LONG).show()
                        }
                    }
                }
            }, "shellzero-ssh-config-read").apply {
                isDaemon = true
                start()
            }
        }

    private val serviceConn = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
            val svc = (binder as ShellZeroService.LocalBinder).getService()
            service = svc
            svc.onDisconnectAllListener = {
                runOnUiThread {
                    pendingAuthAttempts.clear()
                    for (t in tabs) {
                        t.connected = false
                        t.activeTunnelCount = 0
                        t.lastDisconnectReason = ""
                    }
                    rebuildTabsUi()
                }
            }
            svc.onForegroundBlockedListener = {
                runOnUiThread {
                    Toast.makeText(this@MainActivity, getString(R.string.fgs_blocked_toast), Toast.LENGTH_LONG).show()
                }
            }
            svc.engine.addListener(this@MainActivity)
            svc.engine.syncSavedHostIndex(vault.loadHosts(), vault.loadKeys())
            svc.engine.cleanupStaleSftpStaging()
            svc.engine.ensureStarted()
            if (tabs.isEmpty()) {
                val existingLive = svc.liveSessionList()
                val draftToRestore = pendingRestoreDraft
                val selStart = pendingRestoreSelStart
                val selEnd = pendingRestoreSelEnd
                pendingRestoreDraft = ""
                if (existingLive.isNotEmpty()) {
                    for (info in existingLive) {
                        tabs.add(
                            TerminalTab(
                                id = info.id,
                                label = info.label,
                                kind = info.kind,
                                connected = true,
                                rawMode = settings.defaultRawMode,
                                sshProfile = info.sshProfile,
                            )
                        )
                    }
                    val restoredId = pendingRestoreTabId?.takeIf { id -> tabs.any { it.id == id } }
                    val hadMissingRestoreTab = pendingRestoreTabId != null && restoredId == null
                    pendingRestoreTabId = null
                    val targetTabId = restoredId ?: tabs.first().id
                    if (draftToRestore.isNotEmpty()) {
                        tabs.firstOrNull { it.id == targetTabId }?.let { t ->
                            t.composeDraft = draftToRestore
                            t.composeSelStart = selStart.coerceIn(0, draftToRestore.length)
                            t.composeSelEnd = selEnd.coerceIn(0, draftToRestore.length)
                        }
                    }
                    selectTab(targetTabId)
                    if (hadMissingRestoreTab && draftToRestore.isNotEmpty()) {
                        Toast.makeText(
                            this@MainActivity,
                            getString(R.string.restore_tab_ended_draft),
                            Toast.LENGTH_LONG
                        ).show()
                    }
                    // Request fresh frames and active tunnel counts from surviving service sessions.
                    val cols = terminalView.currentCols()
                    val rows = terminalView.currentRows()
                    for (t in tabs) {
                        svc.engine.resize(t.id, cols, rows, 0, 0)
                        if (t.kind == "ssh") {
                            svc.engine.tunnelList(t.id, UUID.randomUUID().toString())
                        }
                    }
                } else {
                    val hadMissingRestoreTab = pendingRestoreTabId != null
                    pendingRestoreTabId = null
                    openLocalTab()
                    if (draftToRestore.isNotEmpty()) {
                        activeTab()?.let { t ->
                            t.composeDraft = draftToRestore
                            t.composeSelStart = selStart.coerceIn(0, draftToRestore.length)
                            t.composeSelEnd = selEnd.coerceIn(0, draftToRestore.length)
                            restoreDraftIntoInput(t)
                        }
                        if (hadMissingRestoreTab) {
                            Toast.makeText(
                                this@MainActivity,
                                getString(R.string.restore_tab_ended_draft),
                                Toast.LENGTH_LONG
                            ).show()
                        }
                    }
                }
            } else {
                activeTab()?.lastFrame?.let { terminalView.updateFrame(it) }
            }
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            service?.onDisconnectAllListener = null
            service?.onForegroundBlockedListener = null
            service?.engine?.removeListener(this@MainActivity)
            service = null
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)

        vault = VaultStore(applicationContext)
        settings = vault.loadSettings()
        theme = Themes.byId(settings.themeId)

        buildLayout()
        applyThemeEverywhere()

        if (savedInstanceState != null) {
            pendingRestoreTabId = savedInstanceState.getString(STATE_ACTIVE_TAB_ID)
            pendingRestoreDraft = savedInstanceState.getString(STATE_COMPOSE_DRAFT).orEmpty()
            pendingRestoreSelStart = savedInstanceState.getInt(STATE_COMPOSE_SEL_START, pendingRestoreDraft.length)
            pendingRestoreSelEnd = savedInstanceState.getInt(STATE_COMPOSE_SEL_END, pendingRestoreSelStart)
            if (savedInstanceState.getBoolean(STATE_COMPOSE_OPEN, false)) {
                composeBar.visibility = View.VISIBLE
                quickKeysBar.setComposeOpenState(true)
                composeInput.requestFocus()
            }
            savedInstanceState.getString(STATE_PENDING_SFTP_SAVE_PATH)?.takeIf { it.isNotEmpty() }?.let { p ->
                val f = File(p)
                if (f.isFile) {
                    pendingSftpSaveFile = f
                    pendingSftpSaveName = savedInstanceState.getString(STATE_PENDING_SFTP_SAVE_NAME).orEmpty()
                }
            }
        }

        // Start & bind normally; ShellZeroService promotes itself to foreground ONLY
        // when at least one live shell/SSH transport is actually open.
        val svcIntent = Intent(this, ShellZeroService::class.java)
        startService(svcIntent)
        bindService(svcIntent, serviceConn, Context.BIND_AUTO_CREATE)
        serviceBound = true
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        activeTabId?.let { outState.putString(STATE_ACTIVE_TAB_ID, it) }
        if (::composeBar.isInitialized && ::composeInput.isInitialized) {
            outState.putBoolean(STATE_COMPOSE_OPEN, composeBar.visibility == View.VISIBLE)
            outState.putString(STATE_COMPOSE_DRAFT, composeInput.text?.toString().orEmpty())
            outState.putInt(STATE_COMPOSE_SEL_START, composeInput.selectionStart.coerceAtLeast(0))
            outState.putInt(STATE_COMPOSE_SEL_END, composeInput.selectionEnd.coerceAtLeast(0))
        }
        pendingSftpSaveFile?.let { f ->
            outState.putString(STATE_PENDING_SFTP_SAVE_PATH, f.absolutePath)
            outState.putString(STATE_PENDING_SFTP_SAVE_NAME, pendingSftpSaveName)
        }
    }

    override fun onResume() {
        super.onResume()
        if (searchBar.visibility != View.VISIBLE && composeBar.visibility != View.VISIBLE) {
            terminalView.post { terminalView.requestFocus() }
        }
    }

    override fun onDestroy() {
        Dialogs.dismissAllFor(this)
        pendingAuthAttempts.clear()
        pendingKeyInspects.clear()
        pendingPemFileCallback = null
        pendingSftpUploadCallback = null
        pendingConfigFileCallback = null
        if (isFinishing) {
            pendingSftpSaveFile?.let { runCatching { it.delete() } }
            pendingSftpSaveFile = null
        }
        service?.onDisconnectAllListener = null
        service?.onForegroundBlockedListener = null
        service?.engine?.removeListener(this)
        if (serviceBound) {
            unbindService(serviceConn)
            serviceBound = false
        }
        super.onDestroy()
    }

    private fun buildLayout() {
        rootLayout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.MATCH_PARENT
            )
        }

        // Edge-to-edge WindowInsets: top avoids status bar / camera cutout;
        // bottom hugs the Android soft keyboard & gesture bar seamlessly.
        ViewCompat.setOnApplyWindowInsetsListener(rootLayout) { v, insets ->
            val sys = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            v.setPadding(sys.left, sys.top, sys.right, maxOf(sys.bottom, ime.bottom))
            insets
        }

        // 1. Top Workspace Bar (Multi-tabs + pinned New Tab + SSH / Snippets / Search / Settings)
        topBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(8), dp(4), dp(6), dp(4))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(52)
            )
        }

        val tabsScroll = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1f)
        }
        tabsRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        tabsScroll.addView(tabsRow)
        topBar.addView(tabsScroll)

        // Pinned "+" button stays always visible even when many tabs are open.
        topBar.addView(makeIconPill(R.drawable.ic_kr_plus, R.string.new_tab_cd) { showNewTabMenu() })
        topBar.addView(makeActionPill(getString(R.string.ssh_short), accentHighlight = true) { openSshDialog() })
        topBar.addView(makeIconPill(R.drawable.ic_kr_code, R.string.snippets) { openSnippetsDialog() })
        topBar.addView(makeIconPill(R.drawable.ic_kr_search, R.string.search) { toggleSearchBar() })
        topBar.addView(makeIconPill(R.drawable.ic_kr_settings, R.string.settings) { openSettingsDialog() })

        rootLayout.addView(topBar)

        topDivider = View(this).apply {
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(1))
        }
        rootLayout.addView(topDivider)

        // 1b. Contextual SSH Session Bar (visible ONLY when active tab is a live SSH2 connection)
        sshBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            visibility = View.GONE
            setPadding(dp(10), dp(4), dp(8), dp(4))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(42)
            )
        }
        val sshDot = View(this).apply {
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(KeyrookTokens.GREEN_500)
            }
            layoutParams = LinearLayout.LayoutParams(dp(8), dp(8)).apply { marginEnd = dp(8) }
        }
        sshBarInfoTv = TextView(this).apply {
            textSize = 12.5f
            typeface = Typeface.MONOSPACE
            textDirection = View.TEXT_DIRECTION_LTR
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        sshFilesIcon = ImageView(this).apply {
            setImageResource(R.drawable.ic_kr_folder)
            layoutParams = LinearLayout.LayoutParams(dp(15), dp(15)).apply { marginEnd = dp(5) }
        }
        sshFilesLabel = TextView(this).apply {
            text = getString(R.string.sftp_short)
            textSize = 12.5f
            setTypeface(null, Typeface.BOLD)
            includeFontPadding = false
        }
        sshFilesBtn = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(10), 0, dp(10), 0)
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(34)).apply {
                marginStart = dp(6)
            }
            addView(sshFilesIcon)
            addView(sshFilesLabel)
            setOnClickListener { openSftpBrowserForActiveTab() }
        }
        sshTunnelsIcon = ImageView(this).apply {
            setImageResource(R.drawable.ic_kr_tunnel)
            layoutParams = LinearLayout.LayoutParams(dp(15), dp(15)).apply { marginEnd = dp(5) }
        }
        sshTunnelsLabel = TextView(this).apply {
            text = getString(R.string.tunnels_short)
            textSize = 12.5f
            setTypeface(null, Typeface.BOLD)
            includeFontPadding = false
        }
        sshTunnelsBtn = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(10), 0, dp(10), 0)
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(34)).apply {
                marginStart = dp(6)
            }
            addView(sshTunnelsIcon)
            addView(sshTunnelsLabel)
            setOnClickListener { openTunnelsForActiveTab() }
        }
        sshBar.addView(sshDot)
        sshBar.addView(sshBarInfoTv)
        sshBar.addView(sshFilesBtn)
        sshBar.addView(sshTunnelsBtn)
        rootLayout.addView(sshBar)

        // 1c. Contextual Reconnect Banner (visible ONLY when active tab is disconnected)
        reconnectBanner = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            visibility = View.GONE
            setPadding(dp(12), dp(6), dp(8), dp(6))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
        }
        val reconDot = View(this).apply {
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(KeyrookTokens.RED_500)
            }
            layoutParams = LinearLayout.LayoutParams(dp(8), dp(8)).apply { marginEnd = dp(8) }
        }
        reconnectTextTv = TextView(this).apply {
            textSize = 13f
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginEnd = dp(8)
            }
        }
        reconnectBtn = makeActionPill(getString(R.string.reconnect), accentHighlight = true) {
            activeTab()?.let { reconnectTab(it) }
        }
        reconnectBanner.addView(reconDot)
        reconnectBanner.addView(reconnectTextTv)
        reconnectBanner.addView(reconnectBtn)
        rootLayout.addView(reconnectBanner)

        // 2. Inline Scrollback Search Bar (hidden by default)
        searchBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            visibility = View.GONE
            setPadding(dp(8), dp(6), dp(8), dp(6))
        }
        searchInput = EditText(this).apply {
            hint = getString(R.string.search_hint)
            textSize = 14f
            isSingleLine = true
            minimumHeight = dp(44)
            setPadding(dp(12), dp(8), dp(12), dp(8))
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                    val sid = activeTabId ?: return
                    val q = s?.toString().orEmpty()
                    if (q.isEmpty()) {
                        service?.engine?.search(sid, "clear")
                        searchCountTv.text = ""
                    } else {
                        service?.engine?.search(sid, "start", q)
                    }
                }
                override fun afterTextChanged(s: Editable?) {}
            })
        }
        searchCountTv = TextView(this).apply {
            textSize = 12f
            typeface = Typeface.MONOSPACE
            setPadding(dp(8), 0, dp(6), 0)
        }
        searchBar.addView(searchInput)
        searchBar.addView(searchCountTv)
        searchBar.addView(makeIconPill(R.drawable.ic_kr_chevron_up, R.string.prev_match_cd) {
            activeTabId?.let { service?.engine?.search(it, "prev") }
        })
        searchBar.addView(makeIconPill(R.drawable.ic_kr_chevron_down, R.string.next_match_cd) {
            activeTabId?.let { service?.engine?.search(it, "next") }
        })
        searchBar.addView(makeIconPill(R.drawable.ic_kr_close, R.string.close_cd) { closeSearchBar() })
        rootLayout.addView(searchBar)

        // 3. Hardware-Accelerated Skia + HarfBuzz TerminalView + accessible 48dp Jump-to-Bottom overlay
        val terminalHost = FrameLayout(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
        }
        terminalView = TerminalView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
            callbacks = object : TerminalView.HostCallbacks {
                override fun onTerminalResize(cols: Int, rows: Int, cellW: Int, cellH: Int) {
                    for (t in tabs) {
                        service?.engine?.resize(t.id, cols, rows, cellW, cellH)
                    }
                }

                override fun onSendBytes(bytes: ByteArray) {
                    val t = activeTab() ?: return
                    if (!t.connected && bytes.size == 1 && (bytes[0] == '\r'.code.toByte() || bytes[0] == '\n'.code.toByte())) {
                        reconnectTab(t)
                        return
                    }
                    service?.engine?.sendInputBytes(t.id, bytes)
                }

                override fun onSendText(text: String) {
                    val t = activeTab() ?: return
                    if (!t.connected && (text == "\r" || text == "\n")) {
                        reconnectTab(t)
                        return
                    }
                    service?.engine?.sendInputText(t.id, text)
                }

                override fun onScrollDelta(deltaLines: Int) {
                    val sid = activeTabId ?: return
                    service?.engine?.scroll(sid, "delta", deltaLines)
                }

                override fun onScrollBottom() {
                    val sid = activeTabId ?: return
                    service?.engine?.scroll(sid, "bottom", 0)
                }

                override fun onFontSizeChanged(newSp: Float) {
                    settings = settings.copy(fontSizeSp = newSp)
                    vault.saveSettings(settings)
                }

                override fun onLongPressMenu(rowText: String, detectedUrl: String?) {
                    showTerminalContextMenu(rowText, detectedUrl)
                }

                override fun consumeStickyCtrl(): Boolean = quickKeysBar.consumeCtrl()
                override fun consumeStickyAlt(): Boolean = quickKeysBar.consumeAlt()
                override fun isRawMode(): Boolean = activeTab()?.rawMode == true
                override fun onScrollbackLinesChanged(linesUp: Int) {
                    if (linesUp > 0) {
                        scrollBottomText.text = resources.getQuantityString(R.plurals.scroll_lines_below, linesUp, linesUp)
                        scrollBottomPill.visibility = View.VISIBLE
                    } else {
                        scrollBottomPill.visibility = View.GONE
                    }
                }

                override fun onShortcutPaste() {
                    pasteFromClipboard()
                }

                override fun onShortcutCopyScreen() {
                    val screenText = terminalView.visibleScreenText()
                    if (screenText.isNotEmpty()) {
                        Dialogs.showCopyTextDialog(this@MainActivity, theme, settings.accentHex, screenText)
                    }
                }

                override fun onShortcutSearch() {
                    toggleSearchBar()
                }

                override fun onShortcutNewTab() {
                    openLocalTab()
                }

                override fun onShortcutCloseTab() {
                    activeTabId?.let { closeTab(it) }
                }

                override fun onShortcutNextTab(reverse: Boolean) {
                    if (tabs.size < 2) return
                    val curIdx = tabs.indexOfFirst { it.id == activeTabId }.coerceAtLeast(0)
                    val nextIdx = if (reverse) {
                        (curIdx - 1 + tabs.size) % tabs.size
                    } else {
                        (curIdx + 1) % tabs.size
                    }
                    selectTab(tabs[nextIdx].id)
                }

                override fun onShortcutZoom(deltaSp: Float, reset: Boolean) {
                    val next = if (reset) 12.5f else (settings.fontSizeSp + deltaSp).coerceIn(8f, 24f)
                    settings = settings.copy(fontSizeSp = next)
                    vault.saveSettings(settings)
                    terminalView.setFontSizeSp(next, showHud = true)
                }
            }
        }
        scrollBottomIcon = ImageView(this).apply {
            setImageResource(R.drawable.ic_kr_chevron_down)
            layoutParams = LinearLayout.LayoutParams(dp(18), dp(18)).apply { marginEnd = dp(6) }
        }
        scrollBottomText = TextView(this).apply {
            textSize = 13f
            typeface = Typeface.MONOSPACE
        }
        scrollBottomPill = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            visibility = View.GONE
            minimumHeight = dp(48)
            contentDescription = getString(R.string.jump_bottom_cd)
            setPadding(dp(12), dp(8), dp(14), dp(8))
            addView(scrollBottomIcon)
            addView(scrollBottomText)
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM or Gravity.END
            ).apply {
                marginEnd = dp(12)
                bottomMargin = dp(12)
            }
            setOnClickListener {
                activeTabId?.let { service?.engine?.scroll(it, "bottom", 0) }
            }
        }
        terminalHost.addView(terminalView)
        terminalHost.addView(scrollBottomPill)
        rootLayout.addView(terminalHost)

        bottomDivider = View(this).apply {
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(1))
        }
        rootLayout.addView(bottomDivider)

        // 3b. Native Global Multilingual Compose Bar (hidden until toggled via QuickKeys edit icon).
        composeBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            visibility = View.GONE
            setPadding(dp(8), dp(6), dp(8), dp(6))
        }
        composeInput = EditText(this).apply {
            hint = getString(R.string.compose_hint)
            textSize = 14f
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
            maxLines = 3
            minimumHeight = dp(44)
            setPadding(dp(12), dp(8), dp(12), dp(8))
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        composeBar.addView(composeInput)
        composeBar.addView(makeActionPill(getString(R.string.paste_cmd)) { sendComposedText(execute = false) })
        composeBar.addView(makeActionPill(getString(R.string.send_cmd), accentHighlight = true) { sendComposedText(execute = true) })
        composeBar.addView(makeIconPill(R.drawable.ic_kr_close, R.string.close_cd) { closeComposeBar() })
        rootLayout.addView(composeBar)

        // 4. 1-Hand Quick Keys Bar
        quickKeysBar = QuickKeysBar(
            context = this,
            onSendSequence = { bytes ->
                val t = activeTab() ?: return@QuickKeysBar
                val ctrl = quickKeysBar.consumeCtrl()
                val alt = quickKeysBar.consumeAlt()
                val payload = if (ctrl || alt) {
                    terminalView.applyModifiers(String(bytes, Charsets.UTF_8), ctrl, alt)
                } else {
                    bytes
                }
                service?.engine?.sendInputBytes(t.id, payload)
            },
            onToggleRawMode = {
                val t = activeTab() ?: return@QuickKeysBar
                t.rawMode = quickKeysBar.rawMode
                terminalView.restartInputForModeChange()
                Toast.makeText(
                    this,
                    getString(if (t.rawMode) R.string.raw_mode_toast else R.string.ime_mode_toast),
                    Toast.LENGTH_SHORT
                ).show()
            },
            onToggleComposeBar = {
                toggleComposeBar()
            },
            isAppCursorMode = {
                terminalView.isAppCursorMode()
            },
        )
        rootLayout.addView(
            quickKeysBar,
            LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
        )

        setContentView(rootLayout)
        terminalView.requestFocus()
    }

    private fun makeActionPill(label: String, accentHighlight: Boolean = false, onClick: () -> Unit): TextView {
        return TextView(this).apply {
            text = label
            textSize = 13f
            includeFontPadding = false
            setTypeface(null, Typeface.BOLD)
            gravity = Gravity.CENTER
            minWidth = dp(44)
            setPadding(dp(12), 0, dp(12), 0)
            tag = if (accentHighlight) "action_accent" else "action_pill"
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                dp(40)
            ).apply { marginStart = dp(4) }
            setOnClickListener { onClick() }
        }
    }

    private fun makeIconPill(iconRes: Int, contentDescRes: Int, onClick: () -> Unit): ImageView {
        return ImageView(this).apply {
            setImageResource(iconRes)
            scaleType = ImageView.ScaleType.CENTER
            contentDescription = getString(contentDescRes)
            tag = "action_icon"
            layoutParams = LinearLayout.LayoutParams(dp(40), dp(40)).apply { marginStart = dp(4) }
            setOnClickListener { onClick() }
        }
    }

    private fun rebuildTabsUi() {
        tabsRow.removeAllViews()
        val accent = Themes.resolveAccent(theme, settings.accentHex)
        val radiusPx = dp(KeyrookTokens.RADIUS_CONTROL_DP).toFloat()

        for (t in tabs) {
            val active = t.id == activeTabId
            val pill = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(10), 0, if (tabs.size > 1) dp(2) else dp(10), 0)
                background = GradientDrawable().apply {
                    cornerRadius = radiusPx
                    setColor(if (active) theme.bg else Color.TRANSPARENT)
                    setStroke(dp(1), if (active) accent else theme.border)
                }
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    dp(40)
                ).apply { marginEnd = dp(6) }
                setOnClickListener { selectTab(t.id) }
            }

            val dot = View(this).apply {
                val dotColor = when {
                    !t.connected -> KeyrookTokens.RED_500
                    t.kind == "ssh" -> KeyrookTokens.GREEN_500
                    else -> accent
                }
                background = GradientDrawable().apply {
                    shape = GradientDrawable.OVAL
                    setColor(dotColor)
                }
                layoutParams = LinearLayout.LayoutParams(dp(8), dp(8)).apply { marginEnd = dp(7) }
            }
            val title = TextView(this).apply {
                text = t.label
                textSize = 14f
                setTypeface(null, if (active) Typeface.BOLD else Typeface.NORMAL)
                maxLines = 1
                ellipsize = TextUtils.TruncateAt.END
                maxWidth = dp(136)
                if (t.kind == "ssh") textDirection = View.TEXT_DIRECTION_LTR
                setTextColor(if (active) theme.fg else theme.muted)
            }
            pill.addView(dot)
            pill.addView(title)
            if (tabs.size > 1) {
                val close = ImageView(this).apply {
                    setImageResource(R.drawable.ic_kr_close)
                    setColorFilter(theme.muted)
                    scaleType = ImageView.ScaleType.CENTER_INSIDE
                    contentDescription = getString(R.string.close_tab_cd, t.label)
                    setPadding(dp(8), dp(10), dp(8), dp(10))
                    layoutParams = LinearLayout.LayoutParams(dp(34), dp(40))
                    setOnClickListener { closeTab(t.id) }
                }
                pill.addView(close)
            }
            tabsRow.addView(pill)
        }
        updateContextBars()
    }

    private fun updateContextBars() {
        if (!::sshBar.isInitialized || !::reconnectBanner.isInitialized) return
        val tab = activeTab()
        if (tab == null) {
            sshBar.visibility = View.GONE
            reconnectBanner.visibility = View.GONE
            return
        }
        if (!tab.connected) {
            sshBar.visibility = View.GONE
            val reason = tab.lastDisconnectReason.trim()
            reconnectTextTv.text = if (reason.isNotEmpty() && reason != "eof" && reason != "closed") {
                getString(R.string.disconnected_reason_fmt, tab.label, reason.take(48))
            } else {
                getString(R.string.disconnected_banner, tab.label)
            }
            reconnectBanner.visibility = View.VISIBLE
            return
        }
        reconnectBanner.visibility = View.GONE
        if (tab.kind == "ssh") {
            val prof = tab.sshProfile
            val jumpSuffix = if (prof != null && prof.proxyJump.isNotBlank()) " · ↷ ${prof.proxyJump}" else ""
            sshBarInfoTv.text = if (prof != null) "${prof.user}@${prof.host}:${prof.port}$jumpSuffix" else tab.label
            sshTunnelsLabel.text = if (tab.activeTunnelCount > 0) {
                getString(R.string.tunnels_count_short, tab.activeTunnelCount)
            } else {
                getString(R.string.tunnels_short)
            }
            val accent = Themes.resolveAccent(theme, settings.accentHex)
            val radiusPx = dp(KeyrookTokens.RADIUS_CONTROL_DP).toFloat()
            val hasTunnels = tab.activeTunnelCount > 0
            sshTunnelsBtn.background = GradientDrawable().apply {
                cornerRadius = radiusPx
                if (hasTunnels) {
                    setColor(accent)
                } else {
                    setColor(theme.surface)
                    setStroke(dp(1), theme.border)
                }
            }
            val tunFg = if (hasTunnels) KeyrookTokens.contrastTextOn(accent) else theme.fg
            sshTunnelsIcon.setColorFilter(tunFg)
            sshTunnelsLabel.setTextColor(tunFg)
            sshBar.visibility = View.VISIBLE
        } else {
            sshBar.visibility = View.GONE
        }
    }

    private fun showNewTabMenu() {
        Dialogs.showActionSheet(
            ctx = this,
            theme = theme,
            title = getString(R.string.new_tab),
            showProductMark = true,
            items = listOf(
                Dialogs.ActionSheetItem("local", getString(R.string.local_shell), getString(R.string.local_shell_sub)),
                Dialogs.ActionSheetItem("ssh", getString(R.string.quick_ssh), getString(R.string.quick_ssh_sub), R.drawable.ic_kr_key),
                Dialogs.ActionSheetItem("playground", getString(R.string.playground), getString(R.string.playground_sub), R.drawable.ic_kr_code),
            ),
        ) { id ->
            when (id) {
                "local" -> openLocalTab()
                "ssh" -> openSshDialog()
                "playground" -> openPlaygroundTab()
            }
        }
    }

    private fun openLocalTab() {
        val tab = TerminalTab(label = "sh", kind = "local", rawMode = settings.defaultRawMode)
        tabs.add(tab)
        selectTab(tab.id)
        service?.engine?.openLocal(tab.id, terminalView.currentCols(), terminalView.currentRows())
    }

    private fun openPlaygroundTab() {
        val tab = TerminalTab(label = "playground", kind = "playground", rawMode = settings.defaultRawMode)
        tabs.add(tab)
        selectTab(tab.id)
        service?.engine?.openPlayground(tab.id, terminalView.currentCols(), terminalView.currentRows())
    }

    private fun maybeRequestNotificationPermission() {
        if (askedNotifPermissionThisSession || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        askedNotifPermissionThisSession = true
        notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
    }

    private fun openSshTab(
        profile: SshHostProfile,
        password: String,
        keyPassphrase: String = "",
        jumpPassword: String = "",
        jumpKeyPassphrase: String = "",
        trustHost: String = "",
        trustFingerprint: String = "",
        replaceHostKey: Boolean = false,
        reuseSessionId: String? = null,
        initialForwards: List<TunnelSpecData> = emptyList(),
    ) {
        maybeRequestNotificationPermission()

        val launchWithKeys: (String, String, String, String) -> Unit =
            launch@{ targetPem, targetPass, jumpPem, jumpPass ->
                val existing = reuseSessionId?.let { rid -> tabs.firstOrNull { it.id == rid } }
                    ?: tabs.firstOrNull { it.sshProfile?.id == profile.id && !it.connected }
                val tab = existing ?: TerminalTab(
                    label = profile.label.ifBlank { "${profile.user}@${profile.host}" },
                    kind = "ssh",
                    rawMode = settings.defaultRawMode,
                    sshProfile = profile,
                ).also { tabs.add(it) }

                tab.sshProfile = profile
                tab.label = profile.label.ifBlank { "${profile.user}@${profile.host}" }
                tab.connected = true
                tab.lastDisconnectReason = ""
                tab.activeTunnelCount = 0
                if (initialForwards.isNotEmpty()) {
                    tab.pendingForwards = initialForwards
                }
                service?.registerSshProfile(tab.id, profile)
                pendingAuthAttempts[tab.id] = PendingAuthAttempt(
                    profile = profile,
                    password = password,
                    keyPassphrase = targetPass,
                    jumpPassword = jumpPassword,
                    jumpKeyPassphrase = jumpPass,
                )
                selectTab(tab.id)
                service?.engine?.openSsh(
                    sessionId = tab.id,
                    host = profile.host,
                    port = profile.port,
                    user = profile.user,
                    password = password,
                    privateKeyPem = targetPem,
                    keyPassphrase = targetPass,
                    proxyJump = profile.proxyJump,
                    jumpPassword = jumpPassword,
                    jumpPrivateKeyPem = jumpPem,
                    jumpKeyPassphrase = jumpPass,
                    trustHost = trustHost,
                    trustFingerprint = trustFingerprint,
                    replaceHostKey = replaceHostKey,
                    saveHostKey = true,
                    cols = terminalView.currentCols(),
                    rows = terminalView.currentRows(),
                )
            }

        fun resolveStoredKey(
            keyId: String,
            existingPassphrase: String,
            unlockLabel: String,
            onReady: (pem: String, passphrase: String) -> Unit,
        ) {
            if (keyId.isEmpty()) {
                onReady("", "")
                return
            }
            val key = vault.loadKeys().firstOrNull { it.id == keyId }
            if (key == null) {
                Toast.makeText(this, getString(R.string.key_missing_toast), Toast.LENGTH_LONG).show()
                return
            }
            val afterDecrypt: (String) -> Unit = { pem ->
                if (key.encrypted && existingPassphrase.isEmpty()) {
                    Dialogs.showPassphrasePrompt(
                        ctx = this,
                        theme = theme,
                        accentHex = settings.accentHex,
                        keyName = key.name,
                        onSubmit = { pass -> onReady(pem, pass) },
                    )
                } else {
                    onReady(pem, existingPassphrase)
                }
            }
            val requireBio = key.bioProtected || settings.biometricKeyLock
            if (requireBio) {
                decryptKeyWithBiometric(key, getString(R.string.biometric_unlock_subtitle, unlockLabel)) { pem ->
                    afterDecrypt(pem)
                }
            } else {
                val pem = try {
                    vault.decryptSecret(key.encryptedPrivatePem)
                } catch (t: Throwable) {
                    Log.w("ShellZero", "Key decryption failed", t)
                    val msgRes = if (vault.isKeyPermanentlyInvalidated(t)) {
                        R.string.biometric_key_invalidated
                    } else {
                        R.string.key_decrypt_failed
                    }
                    Toast.makeText(this, getString(msgRes), Toast.LENGTH_LONG).show()
                    return
                }
                afterDecrypt(pem)
            }
        }

        resolveStoredKey(profile.keyId, keyPassphrase, profile.label) { targetPem, targetPass ->
            if (profile.proxyJump.isNotBlank() &&
                profile.jumpKeyId.isNotEmpty() &&
                profile.jumpKeyId != profile.keyId
            ) {
                resolveStoredKey(profile.jumpKeyId, jumpKeyPassphrase, profile.proxyJump) { jumpPem, jumpPass ->
                    launchWithKeys(targetPem, targetPass, jumpPem, jumpPass)
                }
            } else {
                launchWithKeys(targetPem, targetPass, "", "")
            }
        }
    }

    private fun canUseStrongBiometric(): Boolean {
        val bm = BiometricManager.from(this)
        return bm.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) ==
            BiometricManager.BIOMETRIC_SUCCESS
    }

    private fun decryptKeyWithBiometric(
        key: StoredSshKey,
        subtitle: String,
        onDecrypted: (String) -> Unit,
    ) {
        // Fail closed: never bypass biometric authentication if unavailable.
        if (!canUseStrongBiometric()) {
            Toast.makeText(this, getString(R.string.biometric_enroll_required), Toast.LENGTH_LONG).show()
            return
        }

        val cipher = try {
            vault.createDecryptCipher(key.encryptedPrivatePem, requireBiometric = key.bioProtected)
        } catch (t: Throwable) {
            Log.w("ShellZero", "Biometric cipher unavailable", t)
            val msgRes = if (vault.isKeyPermanentlyInvalidated(t)) {
                R.string.biometric_key_invalidated
            } else {
                R.string.key_decrypt_failed
            }
            Toast.makeText(this, getString(msgRes), Toast.LENGTH_LONG).show()
            return
        }

        val prompt = BiometricPrompt(
            this,
            ContextCompat.getMainExecutor(this),
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    val authCipher = result.cryptoObject?.cipher ?: cipher
                    try {
                        val pem = vault.decryptSecretWithCipher(key.encryptedPrivatePem, authCipher)
                        onDecrypted(pem)
                    } catch (t: Throwable) {
                        Log.w("ShellZero", "Biometric decrypt failed", t)
                        Toast.makeText(this@MainActivity, getString(R.string.key_decrypt_failed), Toast.LENGTH_LONG).show()
                    }
                }
                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    Toast.makeText(this@MainActivity, errString, Toast.LENGTH_SHORT).show()
                }
            }
        )
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(getString(R.string.biometric_unlock_title))
            .setSubtitle(subtitle)
            .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
            .setNegativeButtonText(getString(R.string.cancel))
            .build()
        prompt.authenticate(info, BiometricPrompt.CryptoObject(cipher))
    }

    private fun encryptAndSaveKey(
        name: String,
        keyType: String,
        fingerprint: String,
        publicKey: String,
        privatePem: String,
        encrypted: Boolean = false,
        onSaved: () -> Unit,
    ) {
        val storeWith: (String, Boolean) -> Unit = { encryptedBlob, bioProtected ->
            val list = vault.loadKeys().toMutableList()
            list.add(
                0,
                StoredSshKey(
                    name = name,
                    keyType = keyType,
                    fingerprint = fingerprint,
                    publicKey = publicKey,
                    encryptedPrivatePem = encryptedBlob,
                    bioProtected = bioProtected,
                    encrypted = encrypted,
                )
            )
            vault.saveKeys(list)
            syncHostIndex()
            onSaved()
        }

        if (!settings.biometricKeyLock) {
            try {
                storeWith(vault.encryptSecret(privatePem), false)
            } catch (t: Throwable) {
                Log.w("ShellZero", "Encrypt key failed", t)
                Toast.makeText(this, getString(R.string.key_encrypt_failed), Toast.LENGTH_LONG).show()
            }
            return
        }

        if (!canUseStrongBiometric()) {
            Toast.makeText(this, getString(R.string.biometric_enroll_required), Toast.LENGTH_LONG).show()
            return
        }
        val cipher = try {
            vault.createEncryptCipher(requireBiometric = true)
        } catch (t: Throwable) {
            Log.w("ShellZero", "Biometric keystore init failed", t)
            Toast.makeText(this, getString(R.string.key_encrypt_failed), Toast.LENGTH_LONG).show()
            return
        }
        val prompt = BiometricPrompt(
            this,
            ContextCompat.getMainExecutor(this),
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    val authCipher = result.cryptoObject?.cipher ?: cipher
                    try {
                        val blob = vault.encryptSecretWithCipher(privatePem, authCipher)
                        storeWith(blob, true)
                    } catch (t: Throwable) {
                        Log.w("ShellZero", "Seal key failed", t)
                        Toast.makeText(this@MainActivity, getString(R.string.key_encrypt_failed), Toast.LENGTH_LONG).show()
                    }
                }
                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    Toast.makeText(this@MainActivity, errString, Toast.LENGTH_SHORT).show()
                }
            }
        )
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(getString(R.string.biometric_protect_title))
            .setSubtitle(getString(R.string.biometric_protect_subtitle, name))
            .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
            .setNegativeButtonText(getString(R.string.cancel))
            .build()
        prompt.authenticate(info, BiometricPrompt.CryptoObject(cipher))
    }

    private fun migrateUnprotectedKeysToBiometric(onResult: (Boolean) -> Unit) {
        val allKeys = vault.loadKeys().toMutableList()
        val toMigrateIndices = allKeys.indices.filter { !allKeys[it].bioProtected }
        if (toMigrateIndices.isEmpty()) {
            onResult(true)
            return
        }

        fun migrateNext(pos: Int) {
            if (pos >= toMigrateIndices.size) {
                vault.saveKeys(allKeys)
                Toast.makeText(
                    this,
                    getString(R.string.key_migrate_done, toMigrateIndices.size),
                    Toast.LENGTH_SHORT
                ).show()
                onResult(true)
                return
            }
            val idx = toMigrateIndices[pos]
            val key = allKeys[idx]
            val plainPem = try {
                vault.decryptSecret(key.encryptedPrivatePem)
            } catch (t: Throwable) {
                Log.w("ShellZero", "Migrate key decrypt failed", t)
                Toast.makeText(this, getString(R.string.key_migrate_failed), Toast.LENGTH_LONG).show()
                onResult(false)
                return
            }
            val cipher = try {
                vault.createEncryptCipher(requireBiometric = true)
            } catch (t: Throwable) {
                Log.w("ShellZero", "Migrate key cipher init failed", t)
                Toast.makeText(this, getString(R.string.key_migrate_failed), Toast.LENGTH_LONG).show()
                onResult(false)
                return
            }
            val prompt = BiometricPrompt(
                this,
                ContextCompat.getMainExecutor(this),
                object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                        val authCipher = result.cryptoObject?.cipher ?: cipher
                        try {
                            val newBlob = vault.encryptSecretWithCipher(plainPem, authCipher)
                            allKeys[idx] = key.copy(encryptedPrivatePem = newBlob, bioProtected = true)
                            migrateNext(pos + 1)
                        } catch (t: Throwable) {
                            Log.w("ShellZero", "Migrate key re-seal failed", t)
                            Toast.makeText(this@MainActivity, getString(R.string.key_migrate_failed), Toast.LENGTH_LONG).show()
                            onResult(false)
                        }
                    }

                    override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                        Toast.makeText(this@MainActivity, errString, Toast.LENGTH_SHORT).show()
                        onResult(false)
                    }
                }
            )
            val info = BiometricPrompt.PromptInfo.Builder()
                .setTitle(getString(R.string.biometric_migrate_title))
                .setSubtitle(getString(R.string.biometric_migrate_subtitle, "${key.name} (${pos + 1}/${toMigrateIndices.size})"))
                .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                .setNegativeButtonText(getString(R.string.cancel))
                .build()
            prompt.authenticate(info, BiometricPrompt.CryptoObject(cipher))
        }

        migrateNext(0)
    }

    private fun reconnectTab(tab: TerminalTab) {
        when (tab.kind) {
            "ssh" -> {
                val cached = tab.sshProfile
                val prof = if (cached != null) {
                    vault.loadHosts().firstOrNull { it.id == cached.id } ?: cached
                } else {
                    null
                }
                if (prof != null) {
                    tab.sshProfile = prof
                    val needsTargetPw = prof.keyId.isEmpty()
                    val needsJumpPw = prof.proxyJump.isNotBlank() &&
                        (prof.jumpAuthPassword || (prof.jumpKeyId.isEmpty() && prof.keyId.isEmpty()))
                    if (!needsTargetPw && !needsJumpPw) {
                        openSshTab(prof, "", reuseSessionId = tab.id)
                    } else {
                        // Never retain plaintext passwords in RAM across sessions; prompt directly for this server.
                        Dialogs.showPasswordPrompt(
                            ctx = this,
                            theme = theme,
                            accentHex = settings.accentHex,
                            target = "${prof.user}@${prof.host}",
                            showTargetPassword = needsTargetPw,
                            showJumpPassword = needsJumpPw,
                        ) { pw, jumpPw ->
                            openSshTab(prof, pw, jumpPassword = jumpPw, reuseSessionId = tab.id)
                        }
                    }
                } else {
                    openSshDialog()
                }
            }
            "playground" -> {
                tab.connected = true
                service?.engine?.openPlayground(tab.id, terminalView.currentCols(), terminalView.currentRows())
                rebuildTabsUi()
            }
            else -> {
                tab.connected = true
                service?.engine?.openLocal(tab.id, terminalView.currentCols(), terminalView.currentRows())
                rebuildTabsUi()
            }
        }
    }

    private fun saveDraftFromInput(tab: TerminalTab?) {
        if (tab == null || !::composeInput.isInitialized) return
        val text = composeInput.text?.toString().orEmpty()
        tab.composeDraft = text
        tab.composeSelStart = composeInput.selectionStart.coerceIn(0, text.length)
        tab.composeSelEnd = composeInput.selectionEnd.coerceIn(0, text.length)
    }

    private fun restoreDraftIntoInput(tab: TerminalTab) {
        if (!::composeInput.isInitialized) return
        if (composeInput.text?.toString() != tab.composeDraft) {
            composeInput.setText(tab.composeDraft)
        }
        val s = tab.composeSelStart.coerceIn(0, tab.composeDraft.length)
        val e = tab.composeSelEnd.coerceIn(0, tab.composeDraft.length)
        composeInput.setSelection(s, e)
    }

    private fun selectTab(id: String) {
        if (activeTabId != id) {
            saveDraftFromInput(activeTab())
        }
        activeTabId = id
        val t = activeTab()
        if (t != null) {
            quickKeysBar.setRawModeState(t.rawMode)
            terminalView.restartInputForModeChange()
            restoreDraftIntoInput(t)
            val frame = t.lastFrame
            if (frame != null) {
                terminalView.updateFrame(frame)
            } else {
                terminalView.clearFrame()
            }
        }
        rebuildTabsUi()
    }

    private fun closeTab(id: String) {
        service?.engine?.closeSession(id)
        service?.notifySessionClosedByUi(id)
        pendingAuthAttempts.remove(id)
        val idx = tabs.indexOfFirst { it.id == id }
        if (idx >= 0) tabs.removeAt(idx)
        if (tabs.isEmpty()) {
            openLocalTab()
        } else {
            val next = tabs[idx.coerceAtMost(tabs.lastIndex)]
            selectTab(next.id)
        }
    }

    private fun activeTab(): TerminalTab? = tabs.firstOrNull { it.id == activeTabId }

    private fun syncHostIndex() {
        service?.engine?.syncSavedHostIndex(vault.loadHosts(), vault.loadKeys())
    }

    private fun openSshDialog(
        prefill: Dialogs.SshPrefill? = null,
        initialForwards: List<TunnelSpecData> = emptyList(),
    ) {
        Dialogs.showSshHostsDialog(
            ctx = this,
            theme = theme,
            accentHex = settings.accentHex,
            vault = vault,
            prefill = prefill,
            onHostsChanged = { syncHostIndex() },
            onConnectProfile = { profile, pw, jumpPw ->
                openSshTab(profile, pw, jumpPassword = jumpPw, initialForwards = initialForwards)
            },
            onManageKeys = { openKeysDialog() },
            onImportConfig = { openSshConfigImportDialog() },
            onManageKnownHosts = { openKnownHostsDialog() },
        )
    }

    private fun openSshConfigImportDialog() {
        TunnelsAndHostsDialogs.showSshConfigImportDialog(
            ctx = this,
            theme = theme,
            accentHex = settings.accentHex,
            vault = vault,
            onPickConfigFile = { onLoaded ->
                pendingConfigFileCallback = onLoaded
                sshConfigFilePicker.launch(arrayOf("*/*"))
            },
            onImported = {
                syncHostIndex()
                openSshDialog()
            },
        )
    }

    private fun openKnownHostsDialog() {
        val engine = service?.engine ?: return
        TunnelsAndHostsDialogs.showKnownHostsDialog(
            ctx = this,
            theme = theme,
            accentHex = settings.accentHex,
            engine = engine,
        )
    }

    private fun openSftpBrowserForActiveTab() {
        val tab = activeTab() ?: return
        val engine = service?.engine ?: return
        if (tab.kind != "ssh" || !tab.connected) return
        SftpBrowserDialog.show(
            ctx = this,
            theme = theme,
            accentHex = settings.accentHex,
            engine = engine,
            sessionId = tab.id,
            sessionLabel = tab.label,
            onPickUploadFile = { onReady ->
                pendingSftpUploadCallback = onReady
                sftpUploadPicker.launch(arrayOf("*/*"))
            },
            onSaveDownloadedFile = { fileName, stageFile ->
                pendingSftpSaveFile?.let { runCatching { it.delete() } }
                pendingSftpSaveFile = stageFile
                pendingSftpSaveName = fileName
                sftpSaveDocumentPicker.launch(fileName)
            },
            onShareDownloadedFile = { fileName, stageFile ->
                shareDownloadedSftpFile(fileName, stageFile)
            },
        )
    }

    private fun shareDownloadedSftpFile(fileName: String, stageFile: File) {
        try {
            val uri = FileProvider.getUriForFile(this, "${packageName}.fileprovider", stageFile)
            val share = Intent(Intent.ACTION_SEND).apply {
                type = "*/*"
                putExtra(Intent.EXTRA_SUBJECT, fileName)
                putExtra(Intent.EXTRA_STREAM, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            startActivity(Intent.createChooser(share, fileName))
        } catch (_: ActivityNotFoundException) {
            runCatching { stageFile.delete() }
            Toast.makeText(this, getString(R.string.no_share_app_toast), Toast.LENGTH_SHORT).show()
        }
    }

    private fun openTunnelsForActiveTab() {
        val tab = activeTab() ?: return
        val engine = service?.engine ?: return
        if (tab.kind != "ssh" || !tab.connected) return
        TunnelsAndHostsDialogs.showTunnelsDialog(
            ctx = this,
            theme = theme,
            accentHex = settings.accentHex,
            engine = engine,
            vault = vault,
            sessionId = tab.id,
            sessionLabel = tab.label,
            hostProfile = tab.sshProfile,
            onTunnelsCountChanged = { count ->
                tab.activeTunnelCount = count
                updateContextBars()
            },
            onOpenUrl = { url -> openUrlSafely(url) },
            onProfileUpdated = { updated ->
                tab.sshProfile = updated
                service?.registerSshProfile(tab.id, updated)
                syncHostIndex()
            },
        )
    }

    private fun handleCliSshRequest(req: SshRequestData) {
        if (req.openUi) {
            openSshDialog()
            return
        }
        val savedHosts = vault.loadHosts()
        val matchedHost = resolveSavedHostMatch(req, savedHosts)
        if (matchedHost != null) {
            val needsTargetPw = matchedHost.keyId.isEmpty()
            val needsJumpPw = matchedHost.proxyJump.isNotBlank() &&
                (matchedHost.jumpAuthPassword || (matchedHost.jumpKeyId.isEmpty() && matchedHost.keyId.isEmpty()))
            if (!needsTargetPw && !needsJumpPw) {
                openSshTab(matchedHost, "", "", initialForwards = req.forwards)
            } else {
                Dialogs.showPasswordPrompt(
                    ctx = this,
                    theme = theme,
                    accentHex = settings.accentHex,
                    target = "${matchedHost.user}@${matchedHost.host}",
                    showTargetPassword = needsTargetPw,
                    showJumpPassword = needsJumpPw,
                ) { pw, jumpPw ->
                    openSshTab(matchedHost, pw, jumpPassword = jumpPw, initialForwards = req.forwards)
                }
            }
            return
        }

        // If the user explicitly supplied `-i <saved_key_name>` with user@host, connect directly.
        if (req.user.isNotBlank() && req.host.isNotBlank() && req.keyName.isNotBlank()) {
            val keyBase = req.keyName.substringAfterLast('/').removeSuffix(".pub")
            val matchedKey = vault.loadKeys().firstOrNull {
                it.name.equals(req.keyName, ignoreCase = true) || it.name.equals(keyBase, ignoreCase = true)
            }
            if (matchedKey != null) {
                val port = if (req.port in 1..65535) req.port else 22
                val profile = SshHostProfile(
                    label = "${req.user}@${req.host}",
                    host = req.host,
                    port = port,
                    user = req.user,
                    keyId = matchedKey.id,
                    proxyJump = req.proxyJump,
                    colorHex = settings.accentHex.ifBlank { "#3465CE" },
                )
                openSshTab(profile, "", "", initialForwards = req.forwards)
                return
            }
        }

        val targetStr = when {
            req.user.isNotBlank() && req.host.isNotBlank() -> "${req.user}@${req.host}"
            req.host.isNotBlank() -> req.host
            else -> req.target
        }
        openSshDialog(
            prefill = Dialogs.SshPrefill(
                target = targetStr,
                port = if (req.port in 1..65535) req.port else 22,
                proxyJump = req.proxyJump,
                keyName = req.keyName,
            ),
            initialForwards = req.forwards,
        )
    }

    private fun openKeysDialog() {
        Dialogs.showSshKeysDialog(
            ctx = this,
            theme = theme,
            accentHex = settings.accentHex,
            vault = vault,
            onGenerateEd25519 = { name ->
                val reqId = UUID.randomUUID().toString()
                pendingKeygenNames[reqId] = name
                service?.engine?.generateEd25519Key(reqId, "$name@shellzero")
            },
            onImportPem = { name, pem, passphrase ->
                val reqId = UUID.randomUUID().toString()
                pendingKeyInspects[reqId] = PendingKeyImport(name = name, pem = pem)
                service?.engine?.inspectPrivateKey(reqId, pem, passphrase)
            },
            onPickPemFile = { onLoaded ->
                pendingPemFileCallback = onLoaded
                pemFilePicker.launch(arrayOf("*/*"))
            },
            onKeyDeleted = { deletedKeyId ->
                for (t in tabs) {
                    val p = t.sshProfile ?: continue
                    if (p.keyId == deletedKeyId || p.jumpKeyId == deletedKeyId) {
                        val cleaned = p.copy(
                            keyId = if (p.keyId == deletedKeyId) "" else p.keyId,
                            jumpKeyId = if (p.jumpKeyId == deletedKeyId) "" else p.jumpKeyId,
                        )
                        t.sshProfile = cleaned
                        service?.registerSshProfile(t.id, cleaned)
                    }
                }
                syncHostIndex()
            },
        )
    }

    private fun openSnippetsDialog() {
        Dialogs.showSnippetsDialog(
            ctx = this,
            theme = theme,
            accentHex = settings.accentHex,
            vault = vault,
            onExecute = { cmd, run ->
                val sid = activeTabId ?: return@showSnippetsDialog
                val payload = if (run) "$cmd\r" else cmd
                service?.engine?.sendInputText(sid, payload)
            }
        )
    }

    private fun openSettingsDialog() {
        Dialogs.showSettingsDialog(
            ctx = this,
            current = settings,
            onSettingsChanged = { updated ->
                settings = updated
                theme = Themes.byId(updated.themeId)
                vault.saveSettings(updated)
                applyThemeEverywhere()
            },
            onToggleBiometricLock = { enable, onResult ->
                if (!enable) {
                    onResult(true)
                } else if (!canUseStrongBiometric()) {
                    Toast.makeText(this, getString(R.string.biometric_enroll_required), Toast.LENGTH_LONG).show()
                    onResult(false)
                } else {
                    Dialogs.showConfirmDialog(
                        ctx = this,
                        theme = theme,
                        accentHex = settings.accentHex,
                        title = getString(R.string.biometric_warn_title),
                        message = getString(R.string.biometric_warn_msg),
                        confirmLabel = getString(R.string.enable),
                        onCancel = { onResult(false) },
                    ) {
                        migrateUnprotectedKeysToBiometric(onResult)
                    }
                }
            },
            onExportLog = {
                activeTabId?.let { service?.engine?.exportLog(it) }
            },
            onOpenPrivacyPolicy = {
                openUrlSafely(PRIVACY_POLICY_URL)
            },
            onManageKnownHosts = {
                openKnownHostsDialog()
            },
        )
    }

    private fun toggleSearchBar() {
        if (searchBar.visibility == View.VISIBLE) {
            closeSearchBar()
        } else {
            searchBar.visibility = View.VISIBLE
            searchInput.requestFocus()
        }
    }

    private fun closeSearchBar() {
        searchBar.visibility = View.GONE
        searchInput.setText("")
        searchCountTv.text = ""
        activeTabId?.let { service?.engine?.search(it, "clear") }
        if (composeBar.visibility == View.VISIBLE) {
            composeInput.requestFocus()
        } else {
            terminalView.requestFocus()
        }
    }

    private fun toggleComposeBar() {
        if (composeBar.visibility == View.VISIBLE) {
            closeComposeBar()
        } else {
            composeBar.visibility = View.VISIBLE
            quickKeysBar.setComposeOpenState(true)
            composeInput.requestFocus()
            val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
            imm?.showSoftInput(composeInput, InputMethodManager.SHOW_IMPLICIT)
        }
    }

    private fun closeComposeBar() {
        composeBar.visibility = View.GONE
        quickKeysBar.setComposeOpenState(false)
        if (searchBar.visibility == View.VISIBLE) {
            searchInput.requestFocus()
        } else {
            terminalView.requestFocus()
        }
    }

    private fun sendComposedText(execute: Boolean) {
        if (composeSending) return
        val raw = composeInput.text?.toString().orEmpty()
        if (raw.isEmpty()) return
        val tab = activeTab()
        val engine = service?.engine
        if (tab == null || !tab.connected || engine == null) {
            Toast.makeText(this, getString(R.string.session_disconnected_draft), Toast.LENGTH_SHORT).show()
            return
        }
        val normalized = java.text.Normalizer.normalize(raw, java.text.Normalizer.Form.NFC)
            .replace("\r\n", "\n")
            .replace("\r", "\n")
        val bp = tab.lastFrame?.modes?.bracketedPaste == true
        val targetTabId = tab.id
        val dispatchDraft: (String) -> Unit = { payload ->
            val currentEngine = service?.engine
            if (!tab.connected || currentEngine == null) {
                Toast.makeText(this, getString(R.string.session_disconnected_draft), Toast.LENGTH_SHORT).show()
            } else {
                composeSending = true
                currentEngine.sendInputTextAcked(targetTabId, payload) { ok, _ ->
                    composeSending = false
                    if (ok) {
                        if (tab.composeDraft == raw) {
                            tab.composeDraft = ""
                            tab.composeSelStart = 0
                            tab.composeSelEnd = 0
                        }
                        if (activeTabId == targetTabId && composeInput.text?.toString() == raw) {
                            composeInput.setText("")
                            tab.composeDraft = ""
                            tab.composeSelStart = 0
                            tab.composeSelEnd = 0
                        }
                    } else {
                        Toast.makeText(this, getString(R.string.send_failed_draft), Toast.LENGTH_SHORT).show()
                    }
                }
            }
        }
        if (bp) {
            var safe = normalized
            while (safe.contains("\u001b[201~")) {
                safe = safe.replace("\u001b[201~", "")
            }
            val wrapped = "\u001b[200~$safe\u001b[201~"
            val payload = if (execute) "$wrapped\r" else wrapped
            dispatchDraft(payload)
            return
        }
        if (!execute && normalized.contains('\n')) {
            Dialogs.showConfirmDialog(
                ctx = this,
                theme = theme,
                accentHex = settings.accentHex,
                title = getString(R.string.paste_multiline_title),
                message = getString(R.string.paste_multiline_msg),
                confirmLabel = getString(R.string.paste_lines),
                neutralLabel = getString(R.string.paste_join_single),
                onNeutral = { dispatchDraft(normalized.replace('\n', ' ')) },
                onConfirm = { dispatchDraft(normalized.replace("\n", "\r")) },
            )
            return
        }
        val body = normalized.replace("\n", "\r")
        val payload = if (execute) "$body\r" else body
        dispatchDraft(payload)
    }

    private fun openUrlSafely(url: String) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, getString(R.string.no_browser_toast), Toast.LENGTH_SHORT).show()
        }
    }

    private fun showTerminalContextMenu(rowText: String, detectedUrl: String?) {
        val tab = activeTab()
        val items = mutableListOf(
            Dialogs.ActionSheetItem("paste", getString(R.string.context_paste_clipboard)),
            Dialogs.ActionSheetItem("select_copy", getString(R.string.context_select_copy)),
            Dialogs.ActionSheetItem("copy_line", getString(R.string.context_copy_line), rowText.trim().take(64).ifEmpty { null }),
            Dialogs.ActionSheetItem("export_log", getString(R.string.export_log)),
        )
        if (tab != null && tab.kind == "ssh" && tab.connected) {
            items.add(0, Dialogs.ActionSheetItem("tunnels", getString(R.string.context_tunnels), null, R.drawable.ic_kr_tunnel))
            items.add(0, Dialogs.ActionSheetItem("sftp", getString(R.string.context_sftp_browser), null, R.drawable.ic_kr_folder))
        }
        if (detectedUrl != null) {
            items.add(0, Dialogs.ActionSheetItem("open_url", getString(R.string.context_open_url, detectedUrl.take(42)), detectedUrl))
        }
        Dialogs.showActionSheet(
            ctx = this,
            theme = theme,
            title = getString(R.string.app_name),
            items = items,
        ) { id ->
            when (id) {
                "open_url" -> if (detectedUrl != null) openUrlSafely(detectedUrl)
                "sftp" -> openSftpBrowserForActiveTab()
                "tunnels" -> openTunnelsForActiveTab()
                "paste" -> pasteFromClipboard()
                "select_copy" -> {
                    val screenText = terminalView.visibleScreenText()
                    if (screenText.isNotEmpty()) {
                        Dialogs.showCopyTextDialog(this, theme, settings.accentHex, screenText)
                    }
                }
                "copy_line" -> {
                    val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    cm.setPrimaryClip(ClipData.newPlainText("ShellZero", rowText))
                    Toast.makeText(this, getString(R.string.copied_line), Toast.LENGTH_SHORT).show()
                }
                "export_log" -> activeTabId?.let { service?.engine?.exportLog(it) }
            }
        }
    }

    private fun pasteFromClipboard() {
        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val txt = cm.primaryClip?.getItemAt(0)?.coerceToText(this)?.toString().orEmpty()
        if (txt.isEmpty()) return
        val tab = activeTab() ?: return
        val normalized = txt.replace("\r\n", "\n").replace("\r", "\n")
        val bp = tab.lastFrame?.modes?.bracketedPaste == true
        if (bp) {
            var safe = normalized
            while (safe.contains("\u001b[201~")) {
                safe = safe.replace("\u001b[201~", "")
            }
            service?.engine?.sendInputText(tab.id, "\u001b[200~$safe\u001b[201~")
            return
        }
        if (normalized.contains('\n')) {
            Dialogs.showConfirmDialog(
                ctx = this,
                theme = theme,
                accentHex = settings.accentHex,
                title = getString(R.string.paste_multiline_title),
                message = getString(R.string.paste_multiline_msg),
                confirmLabel = getString(R.string.paste_lines),
                neutralLabel = getString(R.string.paste_join_single),
                onNeutral = { service?.engine?.sendInputText(tab.id, normalized.replace('\n', ' ')) },
                onConfirm = { service?.engine?.sendInputText(tab.id, normalized.replace("\n", "\r")) },
            )
            return
        }
        service?.engine?.sendInputText(tab.id, normalized)
    }

    private fun applyThemeEverywhere() {
        val accent = Themes.resolveAccent(theme, settings.accentHex)
        val accentFg = KeyrookTokens.contrastTextOn(accent)
        val controlRadius = dp(KeyrookTokens.RADIUS_CONTROL_DP).toFloat()

        window.setBackgroundDrawable(ColorDrawable(theme.bg))
        rootLayout.setBackgroundColor(theme.bg)
        topBar.setBackgroundColor(theme.bar)
        sshBar.setBackgroundColor(theme.bar)
        reconnectBanner.setBackgroundColor(theme.surface)
        searchBar.setBackgroundColor(theme.bar)
        composeBar.setBackgroundColor(theme.bar)
        topDivider.setBackgroundColor(theme.border)
        bottomDivider.setBackgroundColor(theme.border)
        sshBarInfoTv.setTextColor(theme.muted)
        sshFilesIcon.setColorFilter(theme.fg)
        sshFilesLabel.setTextColor(theme.fg)
        sshFilesBtn.background = GradientDrawable().apply {
            cornerRadius = controlRadius
            setColor(theme.surface)
            setStroke(dp(1), theme.border)
        }
        reconnectTextTv.setTextColor(theme.fg)
        reconnectBtn.setTextColor(accentFg)
        reconnectBtn.background = GradientDrawable().apply {
            cornerRadius = controlRadius
            setColor(accent)
        }

        for (et in listOf(searchInput, composeInput)) {
            et.setTextColor(theme.fg)
            et.setHintTextColor(theme.muted)
            et.background = GradientDrawable().apply {
                cornerRadius = controlRadius
                setColor(theme.bg)
                setStroke(dp(1), theme.border)
            }
        }
        searchCountTv.setTextColor(theme.muted)

        // Style action pills & Keyrook vector icon pills across topBar, searchBar & composeBar
        for (bar in listOf(topBar, searchBar, composeBar)) {
            for (i in 0 until bar.childCount) {
                val child = bar.getChildAt(i)
                when (child.tag) {
                    "action_accent", "action_pill" -> {
                        val tv = child as? TextView ?: continue
                        val isAcc = child.tag == "action_accent"
                        tv.setTextColor(if (isAcc) accentFg else theme.fg)
                        tv.background = GradientDrawable().apply {
                            cornerRadius = controlRadius
                            if (isAcc) {
                                setColor(accent)
                            } else {
                                setColor(theme.surface)
                                setStroke(dp(1), theme.border)
                            }
                        }
                    }
                    "action_icon" -> {
                        val iv = child as? ImageView ?: continue
                        iv.setColorFilter(theme.fg)
                        iv.background = GradientDrawable().apply {
                            cornerRadius = controlRadius
                            setColor(theme.surface)
                            setStroke(dp(1), theme.border)
                        }
                    }
                }
            }
        }

        // Style accessible 48dp Jump-to-Bottom overlay pill with >= 3:1 WCAG non-text contrast
        val scrollRoleColor = KeyrookTokens.actionText(theme.isLight)
        scrollBottomPill.background = GradientDrawable().apply {
            cornerRadius = controlRadius
            setColor(theme.surface)
            setStroke(dp(1), scrollRoleColor)
        }
        scrollBottomIcon.setColorFilter(scrollRoleColor)
        scrollBottomText.setTextColor(theme.fg)

        terminalView.applyStyle(theme, settings.accentHex, settings.fontSizeSp, settings.cursorStyle)
        quickKeysBar.applyTheme(theme, settings.accentHex)
        rebuildTabsUi()

        if (settings.privacyScreen) {
            window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
        }
        if (settings.keepScreenOn) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }

        @Suppress("DEPRECATION")
        window.statusBarColor = theme.bar
        @Suppress("DEPRECATION")
        window.navigationBarColor = theme.bar
        val ic = WindowCompat.getInsetsController(window, window.decorView)
        ic.isAppearanceLightStatusBars = theme.isLight
        ic.isAppearanceLightNavigationBars = theme.isLight
    }

    // --- CoreEngine.Listener ---
    override fun onCoreEvent(event: CoreEvent) {
        when (event) {
            is CoreEvent.HelloOk -> {
                // Core booted with official libghostty-vt
            }
            is CoreEvent.Opened -> {
                // Auth succeeded — immediately drop any short-lived plaintext password.
                pendingAuthAttempts.remove(event.sessionId)
                val t = tabs.firstOrNull { it.id == event.sessionId }
                if (t != null) {
                    t.kind = event.kind
                    if (event.label.isNotBlank()) t.label = event.label
                    t.connected = true
                    t.lastDisconnectReason = ""
                    if (event.kind == "ssh") {
                        startConfiguredTunnelsForTab(t)
                    }
                    rebuildTabsUi()
                }
            }
            is CoreEvent.Frame -> {
                val f = event.frame
                val t = tabs.firstOrNull { it.id == f.sessionId } ?: return
                t.lastFrame = f
                // Never allow untrusted remote OSC window titles to spoof verified SSH host labels.
                if (t.kind != "ssh" && f.title.isNotBlank() && t.label != f.title) {
                    t.label = f.title
                    rebuildTabsUi()
                }
                if (t.id == activeTabId) {
                    terminalView.updateFrame(f)
                }
            }
            is CoreEvent.InputAck -> Unit
            is CoreEvent.Closed -> {
                pendingAuthAttempts.remove(event.sessionId)
                val t = tabs.firstOrNull { it.id == event.sessionId } ?: return
                t.connected = false
                t.activeTunnelCount = 0
                t.lastDisconnectReason = formatCoreError(event.reason)
                rebuildTabsUi()
                Toast.makeText(this, getString(R.string.ssh_reconnect_prompt, event.reason), Toast.LENGTH_SHORT).show()
            }
            is CoreEvent.CoreDied -> {
                pendingAuthAttempts.clear()
                pendingKeyInspects.clear()
                for (t in tabs) {
                    t.connected = false
                    t.activeTunnelCount = 0
                    t.lastDisconnectReason = event.reason
                }
                rebuildTabsUi()
                Toast.makeText(this, getString(R.string.core_restarted_toast), Toast.LENGTH_LONG).show()
            }
            is CoreEvent.Error -> {
                if (event.sessionId.isNotEmpty() && pendingKeyInspects.remove(event.sessionId) != null) {
                    Toast.makeText(this, getString(R.string.key_invalid_pem_detail), Toast.LENGTH_LONG).show()
                    return
                }
                val failedAttempt = if (event.sessionId.isNotEmpty()) {
                    pendingAuthAttempts.remove(event.sessionId)
                } else {
                    null
                }
                if (failedAttempt != null) {
                    val lower = event.message.lowercase(Locale.ROOT)
                    if (lower.contains("passphrase") || lower.contains("encrypted")) {
                        val isJumpErr = lower.contains("proxy jump")
                        val failedKeyId = if (isJumpErr) {
                            failedAttempt.profile.jumpKeyId.ifEmpty { failedAttempt.profile.keyId }
                        } else {
                            failedAttempt.profile.keyId
                        }
                        val hadPass = if (isJumpErr) {
                            failedAttempt.jumpKeyPassphrase.isNotEmpty()
                        } else {
                            failedAttempt.keyPassphrase.isNotEmpty()
                        }
                        if (!hadPass && failedKeyId.isNotEmpty()) {
                            val keys = vault.loadKeys()
                            val idx = keys.indexOfFirst { it.id == failedKeyId }
                            if (idx >= 0 && !keys[idx].encrypted) {
                                val updated = keys.toMutableList()
                                updated[idx] = keys[idx].copy(encrypted = true)
                                vault.saveKeys(updated)
                            }
                        }
                    }
                }
                if (event.sessionId.isNotEmpty()) {
                    val t = tabs.firstOrNull { it.id == event.sessionId }
                    if (t != null) {
                        t.connected = false
                        t.activeTunnelCount = 0
                        t.lastDisconnectReason = formatCoreError(event.message)
                        rebuildTabsUi()
                    }
                }
                Toast.makeText(this, formatCoreError(event.message), Toast.LENGTH_LONG).show()
            }
            is CoreEvent.HostKeyRequired -> {
                val prompt = event.prompt
                val attempt = pendingAuthAttempts[prompt.sessionId] ?: return
                if (System.currentTimeMillis() - attempt.createdAtMs > AUTH_ATTEMPT_TTL_MS) {
                    pendingAuthAttempts.remove(prompt.sessionId)
                    Toast.makeText(this, getString(R.string.ssh_attempt_expired), Toast.LENGTH_SHORT).show()
                    return
                }
                val existingTab = tabs.firstOrNull { it.id == prompt.sessionId }
                if (existingTab != null) {
                    existingTab.connected = false
                    rebuildTabsUi()
                }
                Dialogs.showHostKeyVerificationDialog(
                    ctx = this,
                    theme = theme,
                    accentHex = settings.accentHex,
                    prompt = prompt,
                    onTrust = { replaceExisting ->
                        val fresh = pendingAuthAttempts.remove(prompt.sessionId) ?: return@showHostKeyVerificationDialog
                        if (System.currentTimeMillis() - fresh.createdAtMs > AUTH_ATTEMPT_TTL_MS) {
                            Toast.makeText(this, getString(R.string.ssh_attempt_expired), Toast.LENGTH_SHORT).show()
                            return@showHostKeyVerificationDialog
                        }
                        openSshTab(
                            profile = fresh.profile,
                            password = fresh.password,
                            keyPassphrase = fresh.keyPassphrase,
                            jumpPassword = fresh.jumpPassword,
                            jumpKeyPassphrase = fresh.jumpKeyPassphrase,
                            trustHost = prompt.host,
                            trustFingerprint = prompt.fingerprint,
                            replaceHostKey = replaceExisting,
                            reuseSessionId = prompt.sessionId,
                        )
                    },
                    onCancel = {
                        pendingAuthAttempts.remove(prompt.sessionId)
                        val t = tabs.firstOrNull { it.id == prompt.sessionId }
                        if (t != null) {
                            t.connected = false
                            t.pendingForwards = emptyList()
                            rebuildTabsUi()
                        }
                    }
                )
            }
            is CoreEvent.AuthPrompt -> {
                val prompt = event.prompt
                Dialogs.showSshChallengeDialog(
                    ctx = this,
                    theme = theme,
                    accentHex = settings.accentHex,
                    prompt = prompt,
                    onSubmit = { answers ->
                        service?.engine?.sendAuthResponse(
                            sessionId = prompt.sessionId,
                            challengeId = prompt.challengeId,
                            answers = answers,
                            cancelled = false,
                        )
                    },
                    onCancel = {
                        service?.engine?.sendAuthResponse(
                            sessionId = prompt.sessionId,
                            challengeId = prompt.challengeId,
                            answers = emptyList(),
                            cancelled = true,
                        )
                    },
                )
            }
            is CoreEvent.KeyGenerated -> {
                val k = event.key
                val name = pendingKeygenNames.remove(k.requestId) ?: "shellzero-ed25519"
                encryptAndSaveKey(
                    name = name,
                    keyType = k.keyType,
                    fingerprint = k.fingerprint,
                    publicKey = k.publicKey,
                    privatePem = k.privatePem,
                    encrypted = false,
                ) {
                    val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    cm.setPrimaryClip(ClipData.newPlainText("SSH Public Key", k.publicKey))
                    Toast.makeText(this, getString(R.string.key_generated_toast, name, k.keyType), Toast.LENGTH_LONG).show()
                    openKeysDialog()
                }
            }
            is CoreEvent.KeyInspected -> {
                val k = event.key
                val pending = pendingKeyInspects.remove(k.requestId) ?: return
                encryptAndSaveKey(
                    name = pending.name,
                    keyType = k.keyType.ifBlank { "PEM" },
                    fingerprint = k.fingerprint.ifBlank { getString(R.string.key_encrypted_badge) },
                    publicKey = k.publicKey,
                    privatePem = pending.pem,
                    encrypted = k.encrypted,
                ) {
                    Toast.makeText(this, getString(R.string.key_saved_toast, pending.name), Toast.LENGTH_SHORT).show()
                    openKeysDialog()
                }
            }
            is CoreEvent.Osc52Copy -> {
                // Only honor OSC 52 when explicitly opted-in, from the active foreground tab.
                if (settings.allowOsc52Clipboard && event.sessionId == activeTabId && hasWindowFocus()) {
                    try {
                        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        cm.setPrimaryClip(ClipData.newPlainText("ShellZero OSC 52", event.text))
                        Toast.makeText(this, getString(R.string.osc52_copied), Toast.LENGTH_SHORT).show()
                    } catch (t: Throwable) {
                        Log.w("ShellZero", "Clipboard copy failed", t)
                    }
                }
            }
            is CoreEvent.SshRequest -> {
                if (event.request.sessionId.isEmpty() || event.request.sessionId == activeTabId) {
                    handleCliSshRequest(event.request)
                }
            }
            is CoreEvent.LocalClipboardCopy -> {
                if ((event.sessionId.isEmpty() || event.sessionId == activeTabId) && hasWindowFocus()) {
                    try {
                        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        cm.setPrimaryClip(ClipData.newPlainText("ShellZero pbcopy", event.text))
                        Toast.makeText(this, getString(R.string.osc52_copied), Toast.LENGTH_SHORT).show()
                    } catch (t: Throwable) {
                        Log.w("ShellZero", "Local clipboard copy failed", t)
                    }
                }
            }
            is CoreEvent.OpenUrl -> {
                if ((event.sessionId.isEmpty() || event.sessionId == activeTabId) && hasWindowFocus()) {
                    val lower = event.url.lowercase(Locale.ROOT)
                    if (lower.startsWith("https://") || lower.startsWith("http://")) {
                        openUrlSafely(event.url)
                    }
                }
            }
            is CoreEvent.SearchResult -> {
                if (event.sessionId == activeTabId) {
                    searchCountTv.text = if (event.total > 0) {
                        "${event.selectedIndex + 1}/${event.total}"
                    } else {
                        "0/0"
                    }
                }
            }
            is CoreEvent.LogExported -> {
                try {
                    if (event.exportPath.isNotEmpty()) {
                        val file = File(event.exportPath)
                        if (!file.exists()) {
                            Toast.makeText(this, getString(R.string.export_missing), Toast.LENGTH_SHORT).show()
                            return
                        }
                        val uri = FileProvider.getUriForFile(this, "${packageName}.fileprovider", file)
                        val share = Intent(Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(Intent.EXTRA_SUBJECT, "ShellZero Session Log")
                            putExtra(Intent.EXTRA_STREAM, uri)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        startActivity(Intent.createChooser(share, getString(R.string.export_log)))
                    } else {
                        val share = Intent(Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(Intent.EXTRA_SUBJECT, "ShellZero Session Log")
                            putExtra(Intent.EXTRA_TEXT, event.text)
                        }
                        startActivity(Intent.createChooser(share, getString(R.string.export_log)))
                    }
                } catch (_: ActivityNotFoundException) {
                    Toast.makeText(this, getString(R.string.no_share_app_toast), Toast.LENGTH_SHORT).show()
                }
            }
            is CoreEvent.TunnelList -> {
                val t = tabs.firstOrNull { it.id == event.sessionId }
                if (t != null) {
                    t.activeTunnelCount = event.tunnels.count { it.active }
                    if (t.id == activeTabId) {
                        updateContextBars()
                    }
                }
            }
            is CoreEvent.TunnelError -> {
                if (event.sessionId == activeTabId) {
                    Toast.makeText(this, event.message, Toast.LENGTH_LONG).show()
                }
            }
            is CoreEvent.SftpList,
            is CoreEvent.SftpPreview,
            is CoreEvent.SftpProgress,
            is CoreEvent.SftpTransferOk,
            is CoreEvent.SftpOpOk,
            is CoreEvent.SftpError,
            is CoreEvent.KnownHostsData -> Unit
        }
    }

    private fun startConfiguredTunnelsForTab(tab: TerminalTab) {
        val engine = service?.engine ?: return
        val autoRules = tab.sshProfile?.tunnels?.filter { it.autoStart }.orEmpty()
        for (rule in autoRules) {
            engine.tunnelStart(
                sessionId = tab.id,
                reqId = UUID.randomUUID().toString(),
                spec = TunnelSpecData(
                    id = rule.id,
                    kind = rule.kind,
                    bindAddr = rule.bindAddr,
                    bindPort = rule.bindPort,
                    targetHost = rule.targetHost,
                    targetPort = rule.targetPort,
                ),
            )
        }
        if (tab.pendingForwards.isNotEmpty()) {
            val pending = tab.pendingForwards
            tab.pendingForwards = emptyList()
            for (fwd in pending) {
                engine.tunnelStart(
                    sessionId = tab.id,
                    reqId = UUID.randomUUID().toString(),
                    spec = fwd.copy(id = fwd.id.ifBlank { UUID.randomUUID().toString() }),
                )
            }
        }
    }

    private fun formatCoreError(raw: String): String {
        val lower = raw.lowercase(Locale.ROOT)
        return when {
            lower.contains("revoked") -> getString(R.string.err_ssh_revoked)
            lower.contains("authentication cancelled") -> getString(R.string.err_ssh_cancelled)
            lower.contains("passphrase") || lower.contains("encrypted") -> getString(R.string.err_ssh_passphrase)
            lower.contains("unable to authenticate") || lower.contains("handshake failed: ssh:") ->
                getString(R.string.err_ssh_auth_failed)
            lower.contains("proxyjump requires") -> getString(R.string.err_ssh_proxyjump_creds)
            lower.contains("connection refused") -> getString(R.string.err_ssh_refused)
            lower.contains("dns lookup failed") || lower.contains("no such host") -> getString(R.string.err_ssh_dns)
            lower.contains("i/o timeout") || lower.contains("deadline exceeded") || lower.contains("timed out") ->
                getString(R.string.err_ssh_timeout)
            else -> raw
        }
    }

    private fun parseColor(hex: String, fallback: Int): Int = try {
        Color.parseColor(hex)
    } catch (_: Throwable) {
        fallback
    }

    private fun dp(v: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

    companion object {
        private const val STATE_ACTIVE_TAB_ID = "active_tab_id"
        private const val STATE_COMPOSE_OPEN = "compose_open"
        private const val STATE_COMPOSE_DRAFT = "compose_draft"
        private const val STATE_COMPOSE_SEL_START = "compose_sel_start"
        private const val STATE_COMPOSE_SEL_END = "compose_sel_end"
        private const val STATE_PENDING_SFTP_SAVE_PATH = "pending_sftp_save_path"
        private const val STATE_PENDING_SFTP_SAVE_NAME = "pending_sftp_save_name"
        private const val AUTH_ATTEMPT_TTL_MS = 300_000L
        private const val MAX_KEY_FILE_BYTES = 64 * 1024
        private const val MAX_SSH_CONFIG_BYTES = 512 * 1024
        private const val MAX_SFTP_UPLOAD_BYTES = 256L * 1024 * 1024
        private const val MIN_CACHE_HEADROOM_BYTES = 32L * 1024 * 1024
        private const val PRIVACY_POLICY_URL = "https://keyrook.com/shellzero/privacy/"

        internal fun resolveSavedHostMatch(req: SshRequestData, hosts: List<SshHostProfile>): SshHostProfile? {
            if (req.openUi || req.host.isBlank() || hosts.isEmpty()) return null
            val hasOverrideFlags = req.proxyJump.isNotBlank() || req.keyName.isNotBlank()
            if (hasOverrideFlags) return null

            // 1. Exact alias / label match when invoked as `ssh prod`
            if (req.user.isBlank() && req.port == 0) {
                hosts.firstOrNull { it.label.equals(req.host, ignoreCase = true) }?.let { return it }
            }
            // 2. Exact user@host:port match
            val desiredPort = if (req.port in 1..65535) req.port else 22
            if (req.user.isNotBlank()) {
                hosts.firstOrNull {
                    it.user == req.user && it.host.equals(req.host, ignoreCase = true) && it.port == desiredPort
                }?.let { return it }
            }
            // 3. Unique hostname match when invoked as `ssh example.com`
            if (req.user.isBlank() && req.port == 0) {
                val byHost = hosts.filter { it.host.equals(req.host, ignoreCase = true) }
                if (byHost.size == 1) return byHost.first()
            }
            return null
        }
    }
}
