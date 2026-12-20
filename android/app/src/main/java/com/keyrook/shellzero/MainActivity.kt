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
import android.text.InputType
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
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
import com.keyrook.shellzero.core.StoredSshKey
import com.keyrook.shellzero.core.TerminalFrame
import com.keyrook.shellzero.core.VaultStore
import com.keyrook.shellzero.ui.Dialogs
import com.keyrook.shellzero.ui.QuickKeysBar
import com.keyrook.shellzero.ui.TerminalTheme
import com.keyrook.shellzero.ui.TerminalView
import com.keyrook.shellzero.ui.Themes
import java.io.File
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
    private lateinit var composeBar: LinearLayout
    private lateinit var composeInput: EditText
    private lateinit var terminalView: TerminalView
    private lateinit var quickKeysBar: QuickKeysBar
    private lateinit var topDivider: View
    private lateinit var bottomDivider: View

    private var service: ShellZeroService? = null
    private var serviceBound = false
    private val tabs = mutableListOf<TerminalTab>()
    private var activeTabId: String? = null
    private var pendingRestoreTabId: String? = null

    private data class PendingAuthAttempt(
        val profile: SshHostProfile,
        val password: String,
        val createdAtMs: Long = System.currentTimeMillis(),
    )

    private val pendingKeygenNames = mutableMapOf<String, String>()
    // Short-lived attempt state ONLY while connecting / confirming a host key.
    // Always cleared on Opened, Error, CoreDied, host-key cancel, or tab close.
    private val pendingAuthAttempts = mutableMapOf<String, PendingAuthAttempt>()

    private val serviceConn = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
            val svc = (binder as ShellZeroService.LocalBinder).getService()
            service = svc
            svc.onDisconnectAllListener = {
                runOnUiThread {
                    pendingAuthAttempts.clear()
                    for (t in tabs) {
                        t.connected = false
                    }
                    rebuildTabsUi()
                }
            }
            svc.engine.addListener(this@MainActivity)
            svc.engine.ensureStarted()
            if (tabs.isEmpty()) {
                val existingLive = svc.liveSessionList()
                if (existingLive.isNotEmpty()) {
                    for (info in existingLive) {
                        tabs.add(
                            TerminalTab(
                                id = info.id,
                                label = info.label,
                                kind = info.kind,
                                connected = true,
                                rawMode = settings.defaultRawMode,
                            )
                        )
                    }
                    val restoredId = pendingRestoreTabId?.takeIf { id -> tabs.any { it.id == id } }
                    val hadMissingRestoreTab = pendingRestoreTabId != null && restoredId == null
                    pendingRestoreTabId = null
                    selectTab(restoredId ?: tabs.first().id)
                    if (hadMissingRestoreTab && composeInput.text?.isNotEmpty() == true) {
                        Toast.makeText(
                            this@MainActivity,
                            "Previous session ended — check active tab before sending draft",
                            Toast.LENGTH_LONG
                        ).show()
                    }
                    // Request fresh frames from the surviving service sessions.
                    val cols = terminalView.currentCols()
                    val rows = terminalView.currentRows()
                    for (t in tabs) {
                        svc.engine.resize(t.id, cols, rows, 0, 0)
                    }
                } else {
                    openLocalTab()
                }
            } else {
                activeTab()?.lastFrame?.let { terminalView.updateFrame(it) }
            }
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            service?.onDisconnectAllListener = null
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
            val draft = savedInstanceState.getString(STATE_COMPOSE_DRAFT).orEmpty()
            if (draft.isNotEmpty()) {
                composeInput.setText(draft)
                val s = savedInstanceState.getInt(STATE_COMPOSE_SEL_START, draft.length).coerceIn(0, draft.length)
                val e = savedInstanceState.getInt(STATE_COMPOSE_SEL_END, s).coerceIn(0, draft.length)
                composeInput.setSelection(s, e)
            }
            if (savedInstanceState.getBoolean(STATE_COMPOSE_OPEN, false)) {
                composeBar.visibility = View.VISIBLE
                quickKeysBar.setComposeOpenState(true)
                composeInput.requestFocus()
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
    }

    override fun onResume() {
        super.onResume()
        if (searchBar.visibility != View.VISIBLE && composeBar.visibility != View.VISIBLE) {
            terminalView.post { terminalView.requestFocus() }
        }
    }

    override fun onDestroy() {
        pendingAuthAttempts.clear()
        service?.onDisconnectAllListener = null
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

        // 3b. Native Global Multilingual Compose Bar (hidden until toggled via ✍).
        // Unlocks 100% native OS IME editing, CJK/Hangul/Indic/Arabic/European candidate pickers,
        // voice dictation, and mid-sentence cursor editing for long CLI / AI prompts.
        composeBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            visibility = View.GONE
            setPadding(dp(8), dp(6), dp(8), dp(6))
        }
        composeInput = EditText(this).apply {
            hint = "Compose in any language or voice…"
            textSize = 13.5f
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
            maxLines = 3
            setPadding(dp(10), dp(6), dp(10), dp(6))
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        composeBar.addView(composeInput)
        composeBar.addView(makeActionPill("Paste") { sendComposedText(execute = false) })
        composeBar.addView(makeActionPill("Send ↵", accentHighlight = true) { sendComposedText(execute = true) })
        composeBar.addView(makeActionPill("×") { closeComposeBar() })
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
                    if (t.rawMode) "RAW mode (vim / tmux / btop)" else "IME Compose mode (Global CJK / Hangul / RTL / Accents)",
                    Toast.LENGTH_SHORT
                ).show()
            },
            onToggleComposeBar = {
                toggleComposeBar()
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
        terminalView.requestFocus()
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
    }

    private fun openPlaygroundTab() {
        val tab = TerminalTab(label = "playground", kind = "playground", rawMode = settings.defaultRawMode)
        tabs.add(tab)
        selectTab(tab.id)
        service?.engine?.openPlayground(tab.id, terminalView.currentCols(), terminalView.currentRows())
    }

    private fun openSshTab(
        profile: SshHostProfile,
        password: String,
        trustHost: String = "",
        trustFingerprint: String = "",
        replaceHostKey: Boolean = false,
        reuseSessionId: String? = null,
    ) {
        val launchWithPem: (String) -> Unit = launch@{ privatePem ->
            val existing = reuseSessionId?.let { rid -> tabs.firstOrNull { it.id == rid } }
                ?: tabs.firstOrNull { it.sshProfile?.id == profile.id && !it.connected }
            val tab = existing ?: TerminalTab(
                label = profile.label.ifBlank { "${profile.user}@${profile.host}" },
                kind = "ssh",
                rawMode = settings.defaultRawMode,
                sshProfile = profile,
            ).also { tabs.add(it) }

            tab.connected = true
            pendingAuthAttempts[tab.id] = PendingAuthAttempt(profile = profile, password = password)
            selectTab(tab.id)
            service?.engine?.openSsh(
                sessionId = tab.id,
                host = profile.host,
                port = profile.port,
                user = profile.user,
                password = password,
                privateKeyPem = privatePem,
                proxyJump = profile.proxyJump,
                trustHost = trustHost,
                trustFingerprint = trustFingerprint,
                replaceHostKey = replaceHostKey,
                saveHostKey = true,
                cols = terminalView.currentCols(),
                rows = terminalView.currentRows(),
            )
        }

        if (profile.keyId.isEmpty()) {
            launchWithPem("")
            return
        }

        val key = vault.loadKeys().firstOrNull { it.id == profile.keyId }
        if (key == null) {
            Toast.makeText(this, "Selected SSH key was not found in vault", Toast.LENGTH_LONG).show()
            return
        }

        val requireBio = key.bioProtected || settings.biometricKeyLock
        if (requireBio) {
            decryptKeyWithBiometric(key, "Unlock SSH key for ${profile.label}") { pem ->
                launchWithPem(pem)
            }
        } else {
            val pem = try {
                vault.decryptSecret(key.encryptedPrivatePem)
            } catch (t: Throwable) {
                Toast.makeText(this, "Key decryption failed: ${t.message}", Toast.LENGTH_LONG).show()
                return
            }
            launchWithPem(pem)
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
            Toast.makeText(
                this,
                "Biometric lock is enabled, but strong biometric authentication is unavailable on this device.",
                Toast.LENGTH_LONG
            ).show()
            return
        }

        val cipher = try {
            vault.createDecryptCipher(key.encryptedPrivatePem, requireBiometric = key.bioProtected)
        } catch (t: Throwable) {
            Toast.makeText(this, "Keystore key unavailable (biometrics may have changed): ${t.message}", Toast.LENGTH_LONG).show()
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
                        Toast.makeText(this@MainActivity, "Key decryption failed: ${t.message}", Toast.LENGTH_LONG).show()
                    }
                }
                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    Toast.makeText(this@MainActivity, errString, Toast.LENGTH_SHORT).show()
                }
            }
        )
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle("ShellZero SSH Vault")
            .setSubtitle(subtitle)
            .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
            .setNegativeButtonText("Cancel")
            .build()
        prompt.authenticate(info, BiometricPrompt.CryptoObject(cipher))
    }

    private fun encryptAndSaveKey(
        name: String,
        keyType: String,
        fingerprint: String,
        publicKey: String,
        privatePem: String,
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
                )
            )
            vault.saveKeys(list)
            onSaved()
        }

        if (!settings.biometricKeyLock) {
            try {
                storeWith(vault.encryptSecret(privatePem), false)
            } catch (t: Throwable) {
                Toast.makeText(this, "Failed to encrypt key: ${t.message}", Toast.LENGTH_LONG).show()
            }
            return
        }

        if (!canUseStrongBiometric()) {
            Toast.makeText(this, "Strong biometric authentication is required to save keys while Biometric Lock is enabled.", Toast.LENGTH_LONG).show()
            return
        }
        val cipher = try {
            vault.createEncryptCipher(requireBiometric = true)
        } catch (t: Throwable) {
            Toast.makeText(this, "Keystore biometric key initialization failed: ${t.message}", Toast.LENGTH_LONG).show()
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
                        Toast.makeText(this@MainActivity, "Failed to seal key: ${t.message}", Toast.LENGTH_LONG).show()
                    }
                }
                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    Toast.makeText(this@MainActivity, errString, Toast.LENGTH_SHORT).show()
                }
            }
        )
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle("Protect SSH Key")
            .setSubtitle("Authenticate to seal '$name' in Android Keystore")
            .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
            .setNegativeButtonText("Cancel")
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
                    "Sealed ${toMigrateIndices.size} existing SSH key(s) under Keystore Biometric Lock.",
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
                Toast.makeText(this, "Could not migrate key '${key.name}': ${t.message}", Toast.LENGTH_LONG).show()
                onResult(false)
                return
            }
            val cipher = try {
                vault.createEncryptCipher(requireBiometric = true)
            } catch (t: Throwable) {
                Toast.makeText(this, "Biometric Keystore unavailable: ${t.message}", Toast.LENGTH_LONG).show()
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
                            Toast.makeText(this@MainActivity, "Failed to re-seal '${key.name}': ${t.message}", Toast.LENGTH_LONG).show()
                            onResult(false)
                        }
                    }

                    override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                        Toast.makeText(this@MainActivity, "Biometric migration cancelled: $errString", Toast.LENGTH_SHORT).show()
                        onResult(false)
                    }
                }
            )
            val info = BiometricPrompt.PromptInfo.Builder()
                .setTitle("Enable Biometric Key Lock")
                .setSubtitle("Re-seal '${key.name}' (${pos + 1}/${toMigrateIndices.size}) in Android Keystore")
                .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                .setNegativeButtonText("Cancel")
                .build()
            prompt.authenticate(info, BiometricPrompt.CryptoObject(cipher))
        }

        migrateNext(0)
    }

    private fun reconnectTab(tab: TerminalTab) {
        when (tab.kind) {
            "ssh" -> {
                val prof = tab.sshProfile
                if (prof != null && prof.keyId.isNotEmpty()) {
                    openSshTab(prof, "")
                } else {
                    // Never retain plaintext passwords in RAM across sessions; prompt cleanly.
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
            },
            onImportPem = { name, pem ->
                encryptAndSaveKey(
                    name = name,
                    keyType = "PEM",
                    fingerprint = "Imported private key",
                    publicKey = "",
                    privatePem = pem,
                ) {
                    Toast.makeText(this, "Encrypted and saved to Android Keystore", Toast.LENGTH_SHORT).show()
                    openKeysDialog()
                }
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
            onToggleBiometricLock = { enable, onResult ->
                if (!enable) {
                    onResult(true)
                } else if (!canUseStrongBiometric()) {
                    Toast.makeText(
                        this,
                        "Enroll a strong biometric (fingerprint or face) in Android Settings first.",
                        Toast.LENGTH_LONG
                    ).show()
                    onResult(false)
                } else {
                    migrateUnprotectedKeysToBiometric(onResult)
                }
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
        val raw = composeInput.text?.toString().orEmpty()
        if (raw.isEmpty()) return
        val tab = activeTab()
        val engine = service?.engine
        if (tab == null || !tab.connected || engine == null) {
            Toast.makeText(this, "Session disconnected — draft preserved", Toast.LENGTH_SHORT).show()
            return
        }
        val normalized = java.text.Normalizer.normalize(raw, java.text.Normalizer.Form.NFC)
            .replace("\r\n", "\n")
            .replace("\r", "\n")
        val bp = tab.lastFrame?.modes?.bracketedPaste == true
        val dispatchDraft: (String) -> Unit = { payload ->
            val currentEngine = service?.engine
            if (!tab.connected || currentEngine == null) {
                Toast.makeText(this, "Session disconnected — draft preserved", Toast.LENGTH_SHORT).show()
            } else {
                currentEngine.sendInputText(tab.id, payload) { ok ->
                    if (ok) {
                        if (composeInput.text?.toString() == raw) {
                            composeInput.setText("")
                        }
                    } else {
                        Toast.makeText(this, "Send failed — draft preserved", Toast.LENGTH_SHORT).show()
                    }
                }
            }
        }
        if (bp) {
            // Always wrap with bracketed paste when supported so tabs & newlines are
            // delivered literally without Readline completion or premature execution.
            // Strip any nested end-of-paste markers iteratively so nothing can break out.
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
            AlertDialog.Builder(this)
                .setTitle("Paste multiline text?")
                .setMessage("This shell does not have bracketed paste enabled. Newlines may execute commands immediately.")
                .setPositiveButton("Paste lines") { _, _ ->
                    dispatchDraft(normalized.replace("\n", "\r"))
                }
                .setNeutralButton("Join as 1 line") { _, _ ->
                    dispatchDraft(normalized.replace('\n', ' '))
                }
                .setNegativeButton("Cancel", null)
                .show()
            return
        }
        val body = normalized.replace("\n", "\r")
        val payload = if (execute) "$body\r" else body
        dispatchDraft(payload)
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
        composeBar.setBackgroundColor(theme.surface)
        topDivider.setBackgroundColor(theme.border)
        bottomDivider.setBackgroundColor(theme.border)

        for (et in listOf(searchInput, composeInput)) {
            et.setTextColor(theme.fg)
            et.setHintTextColor(theme.muted)
            et.background = GradientDrawable().apply {
                cornerRadius = dp(8).toFloat()
                setColor(theme.bg)
                setStroke(dp(1), theme.border)
            }
        }
        searchCountTv.setTextColor(theme.muted)

        // Style action pills in topBar, searchBar & composeBar
        for (bar in listOf(topBar, searchBar, composeBar)) {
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
                // Auth succeeded — immediately drop any short-lived plaintext password.
                pendingAuthAttempts.remove(event.sessionId)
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
                pendingAuthAttempts.remove(event.sessionId)
                val t = tabs.firstOrNull { it.id == event.sessionId } ?: return
                t.connected = false
                rebuildTabsUi()
                Toast.makeText(this, "Session ended (${event.reason}). Press Enter to reconnect.", Toast.LENGTH_SHORT).show()
            }
            is CoreEvent.CoreDied -> {
                pendingAuthAttempts.clear()
                for (t in tabs) {
                    t.connected = false
                }
                rebuildTabsUi()
                Toast.makeText(this, "Terminal engine restarted: ${event.reason}. Press Enter to reconnect.", Toast.LENGTH_LONG).show()
            }
            is CoreEvent.Error -> {
                if (event.sessionId.isNotEmpty()) {
                    pendingAuthAttempts.remove(event.sessionId)
                    val t = tabs.firstOrNull { it.id == event.sessionId }
                    if (t != null) {
                        t.connected = false
                        rebuildTabsUi()
                    }
                }
                Toast.makeText(this, event.message, Toast.LENGTH_LONG).show()
            }
            is CoreEvent.HostKeyRequired -> {
                val prompt = event.prompt
                val attempt = pendingAuthAttempts[prompt.sessionId] ?: return
                if (System.currentTimeMillis() - attempt.createdAtMs > 60_000L) {
                    pendingAuthAttempts.remove(prompt.sessionId)
                    Toast.makeText(this, "Connection attempt expired; please reconnect.", Toast.LENGTH_SHORT).show()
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
                        if (System.currentTimeMillis() - fresh.createdAtMs > 60_000L) {
                            Toast.makeText(this, "Connection attempt expired; please reconnect.", Toast.LENGTH_SHORT).show()
                            return@showHostKeyVerificationDialog
                        }
                        openSshTab(
                            profile = fresh.profile,
                            password = fresh.password,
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
                            rebuildTabsUi()
                        }
                    }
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
                ) {
                    val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    cm.setPrimaryClip(ClipData.newPlainText("SSH Public Key", k.publicKey))
                    Toast.makeText(this, "Generated Ed25519 key & copied public key!", Toast.LENGTH_LONG).show()
                    openKeysDialog()
                }
            }
            is CoreEvent.Osc52Copy -> {
                // Only honor OSC 52 when explicitly opted-in, from the active foreground tab.
                if (settings.allowOsc52Clipboard && event.sessionId == activeTabId && hasWindowFocus()) {
                    val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    cm.setPrimaryClip(ClipData.newPlainText("ShellZero OSC 52", event.text))
                    Toast.makeText(this, "Copied from remote terminal (OSC 52)", Toast.LENGTH_SHORT).show()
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
                if (event.exportPath.isNotEmpty()) {
                    val file = File(event.exportPath)
                    if (!file.exists()) {
                        Toast.makeText(this, "Export file not found", Toast.LENGTH_SHORT).show()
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

    companion object {
        private const val STATE_ACTIVE_TAB_ID = "active_tab_id"
        private const val STATE_COMPOSE_OPEN = "compose_open"
        private const val STATE_COMPOSE_DRAFT = "compose_draft"
        private const val STATE_COMPOSE_SEL_START = "compose_sel_start"
        private const val STATE_COMPOSE_SEL_END = "compose_sel_end"
    }
}
