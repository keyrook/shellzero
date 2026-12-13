package com.keyrook.shellzero

import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.text.Editable
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.keyrook.shellzero.core.AppSettings
import com.keyrook.shellzero.core.CoreEngine
import com.keyrook.shellzero.core.CoreEvent
import com.keyrook.shellzero.core.ShellZeroService
import com.keyrook.shellzero.core.SshHostProfile
import com.keyrook.shellzero.core.StoredSshKey
import com.keyrook.shellzero.core.TerminalFrame
import com.keyrook.shellzero.core.VaultStore
import com.keyrook.shellzero.ui.Dialogs
import com.keyrook.shellzero.ui.QuickKeysBar
import com.keyrook.shellzero.ui.TerminalTheme
import com.keyrook.shellzero.ui.TerminalView
import com.keyrook.shellzero.ui.Themes
import java.util.UUID

data class TerminalTab(
    val id: String = UUID.randomUUID().toString(),
    var label: String,
    var kind: String, // local | ssh | playground
    var connected: Boolean = true,
    var rawMode: Boolean = false,
    var lastFrame: TerminalFrame? = null,
    var sshProfile: SshHostProfile? = null,
)

class MainActivity : AppCompatActivity(), CoreEngine.Listener {

    private lateinit var vault: VaultStore
    private lateinit var settings: AppSettings
    private lateinit var theme: TerminalTheme

    private lateinit var rootLayout: LinearLayout
    private lateinit var topBar: LinearLayout
    private lateinit var tabsRow: LinearLayout
    private lateinit var searchBar: LinearLayout
    private lateinit var searchInput: EditText
    private lateinit var searchCountTv: TextView
    private lateinit var terminalView: TerminalView
    private lateinit var quickKeysBar: QuickKeysBar
    private lateinit var topDivider: View
    private lateinit var bottomDivider: View

    private var service: ShellZeroService? = null
    private var serviceBound = false
    private val tabs = mutableListOf<TerminalTab>()
    private var activeTabId: String? = null

    private val pendingKeygenNames = mutableMapOf<String, String>()
    private val pendingSshReconnect = mutableMapOf<String, Pair<SshHostProfile, String>>()

    private val serviceConn = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
            val svc = (binder as ShellZeroService.LocalBinder).getService()
            service = svc
            svc.engine.addListener(this@MainActivity)
            svc.engine.ensureStarted()
            if (tabs.isEmpty()) {
                openLocalTab()
            } else {
                activeTab()?.lastFrame?.let { terminalView.updateFrame(it) }
            }
        }

        override fun onServiceDisconnected(name: ComponentName?) {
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

        val svcIntent = Intent(this, ShellZeroService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(svcIntent)
        } else {
            startService(svcIntent)
        }
        bindService(svcIntent, serviceConn, Context.BIND_AUTO_CREATE)
        serviceBound = true
    }

    override fun onDestroy() {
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

        // 1. Top Workspace Bar (Multi-tabs + SSH / Snippets / Search / Settings)
        topBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(8), dp(6), dp(6), dp(6))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(46)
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

        topBar.addView(makeActionPill("SSH", accentHighlight = true) { openSshDialog() })
        topBar.addView(makeActionPill("⌘") { openSnippetsDialog() })
        topBar.addView(makeActionPill("Find") { toggleSearchBar() })
        topBar.addView(makeActionPill("⋯") { openSettingsDialog() })

        rootLayout.addView(topBar)

        topDivider = View(this).apply {
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(1))
        }
        rootLayout.addView(topDivider)

        // 2. Inline Scrollback Search Bar (hidden by default)
        searchBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            visibility = View.GONE
            setPadding(dp(8), dp(6), dp(8), dp(6))
        }
        searchInput = EditText(this).apply {
            hint = getString(R.string.search_hint)
            textSize = 13.5f
            isSingleLine = true
            setPadding(dp(10), dp(6), dp(10), dp(6))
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
        searchBar.addView(makeActionPill("↑") { activeTabId?.let { service?.engine?.search(it, "prev") } })
        searchBar.addView(makeActionPill("↓") { activeTabId?.let { service?.engine?.search(it, "next") } })
        searchBar.addView(makeActionPill("×") { closeSearchBar() })
        rootLayout.addView(searchBar)

        // 3. Hardware-Accelerated Skia + HarfBuzz TerminalView
        terminalView = TerminalView(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                0,
                1f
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
            }
        }
        rootLayout.addView(terminalView)

        bottomDivider = View(this).apply {
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(1))
        }
        rootLayout.addView(bottomDivider)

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
                    if (t.rawMode) "RAW mode (vim / tmux / btop)" else "IME Compose mode (Telex / CJK / Emoji)",
                    Toast.LENGTH_SHORT
                ).show()
            }
        )
        rootLayout.addView(
            quickKeysBar,
            LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
        )

        setContentView(rootLayout)
    }

    private fun makeActionPill(label: String, accentHighlight: Boolean = false, onClick: () -> Unit): TextView {
        return TextView(this).apply {
            text = label
            textSize = 12f
            includeFontPadding = false
            setTypeface(null, Typeface.BOLD)
            gravity = Gravity.CENTER
            setPadding(dp(9), 0, dp(9), 0)
            tag = if (accentHighlight) "action_accent" else "action_pill"
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                dp(32)
            ).apply { marginStart = dp(4) }
            setOnClickListener { onClick() }
        }
    }

    private fun rebuildTabsUi() {
        tabsRow.removeAllViews()
        val accent = parseColor(settings.accentHex, theme.cursor)

        for (t in tabs) {
            val active = t.id == activeTabId
            val pill = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(10), dp(4), dp(6), dp(4))
                background = GradientDrawable().apply {
                    cornerRadius = dp(8).toFloat()
                    setColor(if (active) theme.bg else Color.TRANSPARENT)
                    setStroke(dp(1), if (active) accent else theme.border)
                }
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    dp(32)
                ).apply { marginEnd = dp(5) }
                setOnClickListener { selectTab(t.id) }
            }

            val dot = View(this).apply {
                val dotColor = when {
                    !t.connected -> Color.parseColor("#DD4839")
                    t.kind == "ssh" -> Color.parseColor("#2E9D57")
                    else -> accent
                }
                background = GradientDrawable().apply {
                    shape = GradientDrawable.OVAL
                    setColor(dotColor)
                }
                layoutParams = LinearLayout.LayoutParams(dp(7), dp(7)).apply { marginEnd = dp(6) }
            }
            val title = TextView(this).apply {
                text = t.label.take(18)
                textSize = 12.5f
                typeface = Typeface.MONOSPACE
                setTextColor(if (active) theme.fg else theme.muted)
            }
            val close = TextView(this).apply {
                text = " ×"
                textSize = 14f
                setTextColor(theme.muted)
                setPadding(dp(4), 0, dp(2), 0)
                setOnClickListener { closeTab(t.id) }
            }
            pill.addView(dot)
            pill.addView(title)
            if (tabs.size > 1) pill.addView(close)
            tabsRow.addView(pill)
        }

        // "+" new tab button
        val plus = TextView(this).apply {
            text = "+"
            textSize = 16f
            setTypeface(null, Typeface.BOLD)
            gravity = Gravity.CENTER
            setTextColor(theme.fg)
            setPadding(dp(10), dp(2), dp(10), dp(2))
            background = GradientDrawable().apply {
                cornerRadius = dp(8).toFloat()
                setColor(theme.bg)
                setStroke(dp(1), theme.border)
            }
            layoutParams = LinearLayout.LayoutParams(dp(32), dp(32)).apply { marginEnd = dp(4) }
            setOnClickListener { showNewTabMenu() }
        }
        tabsRow.addView(plus)
    }

    private fun showNewTabMenu() {
        val items = arrayOf("Local Shell (/system/bin/sh)", "SSH Server…", "Offline Multilingual Playground")
        AlertDialog.Builder(this)
            .setTitle("New Terminal Tab")
            .setItems(items) { _, which ->
                when (which) {
                    0 -> openLocalTab()
                    1 -> openSshDialog()
                    2 -> openPlaygroundTab()
                }
            }
            .show()
    }

    private fun openLocalTab() {
        val tab = TerminalTab(label = "sh", kind = "local", rawMode = settings.defaultRawMode)
        tabs.add(tab)
        selectTab(tab.id)
        service?.engine?.openLocal(tab.id, terminalView.currentCols(), terminalView.currentRows())
        service?.updateSessionCount(tabs.size)
    }

    private fun openPlaygroundTab() {
        val tab = TerminalTab(label = "playground", kind = "playground", rawMode = settings.defaultRawMode)
        tabs.add(tab)
        selectTab(tab.id)
        service?.engine?.openPlayground(tab.id, terminalView.currentCols(), terminalView.currentRows())
        service?.updateSessionCount(tabs.size)
    }

    private fun openSshTab(profile: SshHostProfile, password: String, trustFingerprint: String = "") {
        val launch: () -> Unit = launch@{
            var privatePem = ""
            if (profile.keyId.isNotEmpty()) {
                val key = vault.loadKeys().firstOrNull { it.id == profile.keyId }
                if (key != null) {
                    privatePem = try {
                        vault.decryptSecret(key.encryptedPrivatePem)
                    } catch (t: Throwable) {
                        Toast.makeText(this, "Key decryption failed: ${t.message}", Toast.LENGTH_LONG).show()
                        return@launch
                    }
                }
            }

            val existing = tabs.firstOrNull { it.sshProfile?.id == profile.id && !it.connected }
            val tab = existing ?: TerminalTab(
                label = profile.label.ifBlank { "${profile.user}@${profile.host}" },
                kind = "ssh",
                rawMode = settings.defaultRawMode,
                sshProfile = profile,
            ).also { tabs.add(it) }

            tab.connected = true
            pendingSshReconnect[tab.id] = profile to password
            selectTab(tab.id)
            service?.engine?.openSsh(
                sessionId = tab.id,
                host = profile.host,
                port = profile.port,
                user = profile.user,
                password = password,
                privateKeyPem = privatePem,
                proxyJump = profile.proxyJump,
                trustFingerprint = trustFingerprint,
                saveHostKey = true,
                cols = terminalView.currentCols(),
                rows = terminalView.currentRows(),
            )
            service?.updateSessionCount(tabs.size)
        }

        if (settings.biometricKeyLock && profile.keyId.isNotEmpty() && trustFingerprint.isEmpty()) {
            authenticateBiometric("Unlock SSH key for ${profile.label}", launch)
        } else {
            launch()
        }
    }

    private fun authenticateBiometric(subtitle: String, onSuccess: () -> Unit) {
        val bm = BiometricManager.from(this)
        val can = bm.canAuthenticate(
            BiometricManager.Authenticators.BIOMETRIC_STRONG or
                BiometricManager.Authenticators.DEVICE_CREDENTIAL
        )
        if (can != BiometricManager.BIOMETRIC_SUCCESS) {
            onSuccess()
            return
        }
        val prompt = BiometricPrompt(
            this,
            ContextCompat.getMainExecutor(this),
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    onSuccess()
                }
                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    Toast.makeText(this@MainActivity, errString, Toast.LENGTH_SHORT).show()
                }
            }
        )
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle("ShellZero SSH Vault")
            .setSubtitle(subtitle)
            .setAllowedAuthenticators(
                BiometricManager.Authenticators.BIOMETRIC_STRONG or
                    BiometricManager.Authenticators.DEVICE_CREDENTIAL
            )
            .build()
        prompt.authenticate(info)
    }

    private fun reconnectTab(tab: TerminalTab) {
        when (tab.kind) {
            "ssh" -> {
                val saved = pendingSshReconnect[tab.id]
                if (saved != null) {
                    openSshTab(saved.first, saved.second)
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

    private fun selectTab(id: String) {
        activeTabId = id
        val t = activeTab()
        if (t != null) {
            quickKeysBar.setRawModeState(t.rawMode)
            terminalView.restartInputForModeChange()
            t.lastFrame?.let { terminalView.updateFrame(it) }
        }
        rebuildTabsUi()
    }

    private fun closeTab(id: String) {
        service?.engine?.closeSession(id)
        pendingSshReconnect.remove(id)
        val idx = tabs.indexOfFirst { it.id == id }
        if (idx >= 0) tabs.removeAt(idx)
        if (tabs.isEmpty()) {
            openLocalTab()
        } else {
            val next = tabs[idx.coerceAtMost(tabs.lastIndex)]
            selectTab(next.id)
        }
        service?.updateSessionCount(tabs.size)
    }

    private fun activeTab(): TerminalTab? = tabs.firstOrNull { it.id == activeTabId }

    private fun openSshDialog() {
        Dialogs.showSshHostsDialog(
            ctx = this,
            theme = theme,
            accentHex = settings.accentHex,
            vault = vault,
            onConnectProfile = { profile, pw -> openSshTab(profile, pw) },
            onManageKeys = { openKeysDialog() }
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
            }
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
            onExportLog = {
                activeTabId?.let { service?.engine?.exportLog(it) }
            }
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
        terminalView.requestFocus()
    }

    private fun showTerminalContextMenu(rowText: String, detectedUrl: String?) {
        val options = mutableListOf("Paste Clipboard", "Copy Current Line", "Export Session Log (.txt)")
        if (detectedUrl != null) {
            options.add(0, "Open URL: ${detectedUrl.take(42)}")
        }
        AlertDialog.Builder(this)
            .setItems(options.toTypedArray()) { _, idx ->
                val chosen = options[idx]
                when {
                    chosen.startsWith("Open URL:") && detectedUrl != null -> {
                        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(detectedUrl)))
                    }
                    chosen == "Paste Clipboard" -> pasteFromClipboard()
                    chosen == "Copy Current Line" -> {
                        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        cm.setPrimaryClip(ClipData.newPlainText("ShellZero", rowText))
                        Toast.makeText(this, "Copied line", Toast.LENGTH_SHORT).show()
                    }
                    chosen.startsWith("Export Session") -> {
                        activeTabId?.let { service?.engine?.exportLog(it) }
                    }
                }
            }
            .show()
    }

    private fun pasteFromClipboard() {
        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val txt = cm.primaryClip?.getItemAt(0)?.coerceToText(this)?.toString().orEmpty()
        if (txt.isEmpty()) return
        val tab = activeTab() ?: return
        val bp = tab.lastFrame?.modes?.bracketedPaste == true
        val payload = if (bp) "\u001b[200~$txt\u001b[201~" else txt
        service?.engine?.sendInputText(tab.id, payload)
    }

    private fun applyThemeEverywhere() {
        val accent = parseColor(settings.accentHex, theme.cursor)
        rootLayout.setBackgroundColor(theme.bg)
        topBar.setBackgroundColor(theme.surface)
        searchBar.setBackgroundColor(theme.surface)
        topDivider.setBackgroundColor(theme.border)
        bottomDivider.setBackgroundColor(theme.border)

        searchInput.setTextColor(theme.fg)
        searchInput.setHintTextColor(theme.muted)
        searchInput.background = GradientDrawable().apply {
            cornerRadius = dp(8).toFloat()
            setColor(theme.bg)
            setStroke(dp(1), theme.border)
        }
        searchCountTv.setTextColor(theme.muted)

        // Style action pills in topBar & searchBar
        for (bar in listOf(topBar, searchBar)) {
            for (i in 0 until bar.childCount) {
                val v = bar.getChildAt(i) as? TextView ?: continue
                if (v.tag == "action_accent" || v.tag == "action_pill") {
                    val isAcc = v.tag == "action_accent"
                    v.setTextColor(if (isAcc) Color.WHITE else theme.fg)
                    v.background = GradientDrawable().apply {
                        cornerRadius = dp(8).toFloat()
                        if (isAcc) {
                            setColor(accent)
                        } else {
                            setColor(theme.bg)
                            setStroke(dp(1), theme.border)
                        }
                    }
                }
            }
        }

        terminalView.applyStyle(theme, settings.accentHex, settings.fontSizeSp, settings.cursorStyle)
        quickKeysBar.applyTheme(theme, settings.accentHex)
        rebuildTabsUi()

        @Suppress("DEPRECATION")
        window.statusBarColor = theme.surface
        @Suppress("DEPRECATION")
        window.navigationBarColor = theme.surface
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
                val t = tabs.firstOrNull { it.id == event.sessionId }
                if (t != null) {
                    t.kind = event.kind
                    if (event.label.isNotBlank()) t.label = event.label
                    t.connected = true
                    rebuildTabsUi()
                }
            }
            is CoreEvent.Frame -> {
                val f = event.frame
                val t = tabs.firstOrNull { it.id == f.sessionId } ?: return
                t.lastFrame = f
                if (f.title.isNotBlank() && t.label != f.title) {
                    t.label = f.title
                    rebuildTabsUi()
                }
                if (t.id == activeTabId) {
                    terminalView.updateFrame(f)
                }
            }
            is CoreEvent.Closed -> {
                val t = tabs.firstOrNull { it.id == event.sessionId } ?: return
                t.connected = false
                rebuildTabsUi()
                Toast.makeText(this, "Session ended (${event.reason}). Press Enter to reconnect.", Toast.LENGTH_SHORT).show()
            }
            is CoreEvent.Error -> {
                Toast.makeText(this, event.message, Toast.LENGTH_LONG).show()
            }
            is CoreEvent.HostKeyRequired -> {
                val prompt = event.prompt
                val saved = pendingSshReconnect[prompt.sessionId] ?: return
                Dialogs.showHostKeyVerificationDialog(
                    ctx = this,
                    theme = theme,
                    accentHex = settings.accentHex,
                    prompt = prompt,
                    onTrust = {
                        openSshTab(saved.first, saved.second, trustFingerprint = prompt.fingerprint)
                    }
                )
            }
            is CoreEvent.KeyGenerated -> {
                val k = event.key
                val name = pendingKeygenNames.remove(k.requestId) ?: "shellzero-ed25519"
                val list = vault.loadKeys().toMutableList()
                list.add(
                    0,
                    StoredSshKey(
                        name = name,
                        keyType = k.keyType,
                        fingerprint = k.fingerprint,
                        publicKey = k.publicKey,
                        encryptedPrivatePem = vault.encryptSecret(k.privatePem),
                    )
                )
                vault.saveKeys(list)
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("SSH Public Key", k.publicKey))
                Toast.makeText(this, "Generated Ed25519 key & copied public key!", Toast.LENGTH_LONG).show()
                openKeysDialog()
            }
            is CoreEvent.Osc52Copy -> {
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("ShellZero OSC 52", event.text))
                Toast.makeText(this, "Copied from remote terminal (OSC 52)", Toast.LENGTH_SHORT).show()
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
                val share = Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    putExtra(Intent.EXTRA_SUBJECT, "ShellZero Session Log")
                    putExtra(Intent.EXTRA_TEXT, event.text)
                }
                startActivity(Intent.createChooser(share, getString(R.string.export_log)))
            }
        }
    }

    private fun parseColor(hex: String, fallback: Int): Int = try {
        Color.parseColor(hex)
    } catch (_: Throwable) {
        fallback
    }

    private fun dp(v: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()
}
