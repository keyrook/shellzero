package com.keyrook.shellzero.ui

import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.ArrayAdapter
import android.widget.TextView
import android.widget.Toast
import com.keyrook.shellzero.core.AppSettings
import com.keyrook.shellzero.core.CommandSnippet
import com.keyrook.shellzero.core.HostKeyPrompt
import com.keyrook.shellzero.core.SshHostProfile
import com.keyrook.shellzero.core.StoredSshKey
import com.keyrook.shellzero.core.VaultStore
import kotlin.math.roundToInt

/**
 * Clean, zero-bloat native dialogs matching the active ShellZero theme.
 */
object Dialogs {

    fun showSshHostsDialog(
        ctx: Context,
        theme: TerminalTheme,
        accentHex: String,
        vault: VaultStore,
        onConnectProfile: (profile: SshHostProfile, password: String) -> Unit,
        onManageKeys: () -> Unit,
    ) {
        val hosts = vault.loadHosts().toMutableList()
        val keys = vault.loadKeys()
        val accent = parseColor(accentHex, theme.cursor)

        val root = container(ctx, theme)
        val header = row(ctx).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(titleText(ctx, theme, "SSH Hosts & Quick Connect"), weight1())
            addView(pillButton(ctx, theme, accent, "Keys (${keys.size})", filled = false) {
                onManageKeys()
            })
        }
        root.addView(header)

        // Saved pinned hosts
        val listBox = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, dp(ctx, 8), 0, dp(ctx, 8))
        }
        lateinit var dlg: AlertDialog

        fun rebuildHostList() {
            listBox.removeAllViews()
            if (hosts.isEmpty()) {
                listBox.addView(mutedText(ctx, theme, "No saved servers yet. Tap + Add Host or use Quick Connect below."))
            } else {
                for (h in hosts) {
                    val card = LinearLayout(ctx).apply {
                        orientation = LinearLayout.HORIZONTAL
                        gravity = Gravity.CENTER_VERTICAL
                        setPadding(dp(ctx, 12), dp(ctx, 10), dp(ctx, 10), dp(ctx, 10))
                        background = cardBg(ctx, theme, parseColor(h.colorHex, accent))
                        val lp = LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.MATCH_PARENT,
                            LinearLayout.LayoutParams.WRAP_CONTENT
                        )
                        lp.bottomMargin = dp(ctx, 8)
                        layoutParams = lp
                    }
                    val dot = View(ctx).apply {
                        background = GradientDrawable().apply {
                            shape = GradientDrawable.OVAL
                            setColor(parseColor(h.colorHex, accent))
                        }
                        layoutParams = LinearLayout.LayoutParams(dp(ctx, 10), dp(ctx, 10)).apply {
                            marginEnd = dp(ctx, 10)
                        }
                    }
                    val info = LinearLayout(ctx).apply {
                        orientation = LinearLayout.VERTICAL
                        layoutParams = weight1()
                        addView(TextView(ctx).apply {
                            text = h.label.ifBlank { "${h.user}@${h.host}" }
                            setTextColor(theme.fg)
                            textSize = 14.5f
                            setTypeface(null, Typeface.BOLD)
                        })
                        val keyTag = keys.firstOrNull { it.id == h.keyId }?.name?.let { " · key:$it" } ?: ""
                        addView(TextView(ctx).apply {
                            text = "${h.user}@${h.host}:${h.port}$keyTag"
                            setTextColor(theme.muted)
                            textSize = 12f
                            typeface = Typeface.MONOSPACE
                        })
                    }
                    val delBtn = pillButton(ctx, theme, Color.parseColor("#DD4839"), "×", filled = false) {
                        hosts.removeAll { it.id == h.id }
                        vault.saveHosts(hosts)
                        rebuildHostList()
                    }
                    card.addView(dot)
                    card.addView(info)
                    card.addView(delBtn)
                    card.setOnClickListener {
                        dlg.dismiss()
                        if (h.keyId.isNotEmpty()) {
                            onConnectProfile(h, "")
                        } else {
                            showPasswordPrompt(ctx, theme, accent, "${h.user}@${h.host}") { pw ->
                                onConnectProfile(h, pw)
                            }
                        }
                    }
                    listBox.addView(card)
                }
            }
        }
        rebuildHostList()
        root.addView(listBox)

        // Quick / Save new host form
        root.addView(sectionLabel(ctx, theme, "Quick Connect / Add Server"))
        val labelEt = input(ctx, theme, "Label (optional, e.g. prod-eu)")
        val targetEt = input(ctx, theme, "user@hostname (e.g. ubuntu@100.92.112.41)")
        val portRow = row(ctx).apply {
            val portEt = input(ctx, theme, "Port (22)").apply {
                inputType = InputType.TYPE_CLASS_NUMBER
                setText("22")
                tag = "port"
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 0.35f).apply {
                    marginEnd = dp(ctx, 8)
                }
            }
            val jumpEt = input(ctx, theme, "ProxyJump (optional)").apply {
                tag = "jump"
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 0.65f)
            }
            addView(portEt)
            addView(jumpEt)
        }
        val pwEt = input(ctx, theme, "Password (optional — never saved)").apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        }

        val keyLabels = listOf("Password / Interactive Auth") + keys.map { "Key: ${it.name} (${it.keyType})" }
        val keySpinner = Spinner(ctx).apply {
            adapter = ArrayAdapter(ctx, android.R.layout.simple_spinner_dropdown_item, keyLabels)
            setPadding(dp(ctx, 4), dp(ctx, 6), dp(ctx, 4), dp(ctx, 6))
        }
        val saveCheck = CheckBox(ctx).apply {
            text = "Pin server to SSH Hosts (password is never saved)"
            setTextColor(theme.fg)
            isChecked = true
        }

        root.addView(labelEt)
        root.addView(targetEt)
        root.addView(portRow)
        root.addView(keySpinner)
        root.addView(pwEt)
        root.addView(saveCheck)

        val btnRow = row(ctx).apply {
            gravity = Gravity.END
            setPadding(0, dp(ctx, 12), 0, 0)
            addView(pillButton(ctx, theme, accent, "Cancel", filled = false) { dlg.dismiss() }.apply {
                (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8)
            })
            addView(pillButton(ctx, theme, accent, "Connect SSH", filled = true) {
                val rawTarget = targetEt.text.toString().trim()
                val at = rawTarget.indexOf('@')
                if (at <= 0 || at == rawTarget.lastIndex) {
                    Toast.makeText(ctx, "Enter user@hostname", Toast.LENGTH_SHORT).show()
                    return@pillButton
                }
                val user = rawTarget.substring(0, at).trim()
                val host = rawTarget.substring(at + 1).trim()
                val port = (portRow.findViewWithTag<EditText>("port").text.toString().toIntOrNull() ?: 22)
                    .coerceIn(1, 65535)
                val jump = portRow.findViewWithTag<EditText>("jump").text.toString().trim()
                val selectedKeyId = if (keySpinner.selectedItemPosition > 0) {
                    keys[keySpinner.selectedItemPosition - 1].id
                } else {
                    ""
                }
                val profile = SshHostProfile(
                    label = labelEt.text.toString().trim().ifEmpty { "$user@$host" },
                    host = host,
                    port = port,
                    user = user,
                    keyId = selectedKeyId,
                    proxyJump = jump,
                    colorHex = accentHex,
                )
                if (saveCheck.isChecked) {
                    hosts.add(0, profile)
                    vault.saveHosts(hosts)
                }
                dlg.dismiss()
                onConnectProfile(profile, pwEt.text.toString())
            })
        }
        root.addView(btnRow)

        dlg = buildDialog(ctx, theme, root)
        dlg.show()
    }

    private fun showPasswordPrompt(
        ctx: Context,
        theme: TerminalTheme,
        accent: Int,
        target: String,
        onSubmit: (String) -> Unit,
    ) {
        val root = container(ctx, theme)
        root.addView(titleText(ctx, theme, "SSH Password"))
        root.addView(mutedText(ctx, theme, "Enter password for $target (kept in memory only, never saved):"))
        val pw = input(ctx, theme, "Password").apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        }
        root.addView(pw)
        lateinit var dlg: AlertDialog
        val btns = row(ctx).apply {
            gravity = Gravity.END
            setPadding(0, dp(ctx, 10), 0, 0)
            addView(pillButton(ctx, theme, accent, "Cancel", filled = false) { dlg.dismiss() }.apply {
                (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8)
            })
            addView(pillButton(ctx, theme, accent, "Connect", filled = true) {
                dlg.dismiss()
                onSubmit(pw.text.toString())
            })
        }
        root.addView(btns)
        dlg = buildDialog(ctx, theme, root)
        dlg.show()
    }

    fun showSshKeysDialog(
        ctx: Context,
        theme: TerminalTheme,
        accentHex: String,
        vault: VaultStore,
        onGenerateEd25519: (name: String) -> Unit,
        onImportPem: (name: String, pem: String) -> Unit,
    ) {
        val accent = parseColor(accentHex, theme.cursor)
        val keys = vault.loadKeys().toMutableList()
        val root = container(ctx, theme)
        lateinit var dlg: AlertDialog

        root.addView(titleText(ctx, theme, "SSH Keys (Android Keystore AES-256)"))
        root.addView(mutedText(ctx, theme, "Private keys are encrypted at rest with hardware-backed Android Keystore."))

        val listBox = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, dp(ctx, 8), 0, dp(ctx, 8))
        }

        fun rebuild() {
            listBox.removeAllViews()
            if (keys.isEmpty()) {
                listBox.addView(mutedText(ctx, theme, "No SSH keys yet. Generate an Ed25519 key in 1 tap or import a PEM private key."))
            } else {
                for (k in keys) {
                    val card = LinearLayout(ctx).apply {
                        orientation = LinearLayout.VERTICAL
                        setPadding(dp(ctx, 12), dp(ctx, 10), dp(ctx, 12), dp(ctx, 10))
                        background = cardBg(ctx, theme, accent)
                        layoutParams = LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.MATCH_PARENT,
                            LinearLayout.LayoutParams.WRAP_CONTENT
                        ).apply { bottomMargin = dp(ctx, 8) }
                    }
                    card.addView(TextView(ctx).apply {
                        text = "${k.name} (${k.keyType})"
                        setTextColor(theme.fg)
                        textSize = 14f
                        setTypeface(null, Typeface.BOLD)
                    })
                    card.addView(TextView(ctx).apply {
                        text = k.fingerprint
                        setTextColor(theme.muted)
                        textSize = 11f
                        typeface = Typeface.MONOSPACE
                    })
                    val actions = row(ctx).apply {
                        setPadding(0, dp(ctx, 8), 0, 0)
                        if (k.publicKey.isNotBlank()) {
                            addView(pillButton(ctx, theme, accent, "Copy Public Key", filled = true) {
                                val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                cm.setPrimaryClip(ClipData.newPlainText("SSH Public Key", k.publicKey))
                                Toast.makeText(ctx, "Copied public key! Paste into ~/.ssh/authorized_keys", Toast.LENGTH_LONG).show()
                            }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8) })
                        }
                        addView(pillButton(ctx, theme, Color.parseColor("#DD4839"), "Delete", filled = false) {
                            keys.removeAll { it.id == k.id }
                            vault.saveKeys(keys)
                            rebuild()
                        })
                    }
                    card.addView(actions)
                    listBox.addView(card)
                }
            }
        }
        rebuild()
        root.addView(listBox)

        val nameEt = input(ctx, theme, "New key name (e.g. phone-ed25519)")
        root.addView(nameEt)

        val btnRow = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, dp(ctx, 8), 0, 0)
            addView(pillButton(ctx, theme, accent, "+ Generate Ed25519 Key", filled = true) {
                val n = nameEt.text.toString().trim().ifEmpty { "shellzero-ed25519" }
                dlg.dismiss()
                onGenerateEd25519(n)
            }.apply {
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply { bottomMargin = dp(ctx, 8) }
            })
            addView(pillButton(ctx, theme, accent, "Import Private Key (PEM)", filled = false) {
                dlg.dismiss()
                showImportPemDialog(ctx, theme, accent, onImportPem)
            }.apply {
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                )
            })
        }
        root.addView(btnRow)

        dlg = buildDialog(ctx, theme, root)
        dlg.show()
    }

    private fun showImportPemDialog(
        ctx: Context,
        theme: TerminalTheme,
        accent: Int,
        onImportPem: (name: String, pem: String) -> Unit,
    ) {
        val root = container(ctx, theme)
        root.addView(titleText(ctx, theme, "Import OpenSSH Private Key"))
        val nameEt = input(ctx, theme, "Key name (e.g. prod-key)")
        val pemEt = input(ctx, theme, "Paste -----BEGIN OPENSSH PRIVATE KEY-----").apply {
            minLines = 5
            maxLines = 8
            gravity = Gravity.TOP or Gravity.START
            typeface = Typeface.MONOSPACE
            textSize = 11.5f
        }
        root.addView(nameEt)
        root.addView(pemEt)
        lateinit var dlg: AlertDialog
        val btns = row(ctx).apply {
            gravity = Gravity.END
            setPadding(0, dp(ctx, 10), 0, 0)
            addView(pillButton(ctx, theme, accent, "Cancel", filled = false) { dlg.dismiss() }.apply {
                (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8)
            })
            addView(pillButton(ctx, theme, accent, "Encrypt & Save", filled = true) {
                val pem = pemEt.text.toString().trim()
                if (!pem.contains("PRIVATE KEY")) {
                    Toast.makeText(ctx, "Paste a valid PEM private key", Toast.LENGTH_SHORT).show()
                    return@pillButton
                }
                val name = nameEt.text.toString().trim().ifEmpty { "imported-key" }
                pemEt.setText("")
                dlg.dismiss()
                onImportPem(name, pem)
            })
        }
        root.addView(btns)
        dlg = buildDialog(ctx, theme, root)
        dlg.show()
    }

    fun showHostKeyVerificationDialog(
        ctx: Context,
        theme: TerminalTheme,
        accentHex: String,
        prompt: HostKeyPrompt,
        onTrust: (replaceExisting: Boolean) -> Unit,
        onCancel: () -> Unit = {},
    ) {
        val isChanged = prompt.status == "changed"
        val dangerRed = Color.parseColor("#DD4839")
        val accent = if (isChanged) dangerRed else parseColor(accentHex, theme.cursor)
        val root = container(ctx, theme)

        if (isChanged) {
            root.addView(titleText(ctx, theme, "WARNING: SSH Host Key Changed").apply {
                setTextColor(dangerRed)
            })
            root.addView(
                mutedText(
                    ctx,
                    theme,
                    "The server ${prompt.host} presented a DIFFERENT host key than previously saved. " +
                        "This could indicate a man-in-the-middle attack or an intentional server reinstall. " +
                        "Only replace the saved key if you verified the new fingerprint out-of-band."
                )
            )
        } else {
            root.addView(titleText(ctx, theme, "Verify SSH Host Key (TOFU)"))
            root.addView(mutedText(ctx, theme, "First connection to ${prompt.host}. Confirm the server's fingerprint before trusting:"))
        }

        val details = buildString {
            append("Host: ${prompt.host}\n")
            if (isChanged && prompt.expectedKey.isNotBlank()) {
                append("Saved key: ${prompt.expectedKey}\n")
            }
            append("Server key (${prompt.keyType}):\n${prompt.fingerprint}")
        }
        root.addView(TextView(ctx).apply {
            text = details
            setTextColor(theme.fg)
            textSize = 12f
            typeface = Typeface.MONOSPACE
            setPadding(dp(ctx, 10), dp(ctx, 10), dp(ctx, 10), dp(ctx, 10))
            background = cardBg(ctx, theme, accent)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(ctx, 8)
                bottomMargin = dp(ctx, 12)
            }
        })
        lateinit var dlg: AlertDialog
        var resolved = false
        val btns = row(ctx).apply {
            gravity = Gravity.END
            addView(pillButton(ctx, theme, accent, "Cancel", filled = false) {
                resolved = true
                dlg.dismiss()
                onCancel()
            }.apply {
                (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8)
            })
            val confirmLabel = if (isChanged) "Replace Saved Key" else "Trust & Save"
            val confirmColor = if (isChanged) dangerRed else Color.parseColor("#2E9D57")
            addView(pillButton(ctx, theme, confirmColor, confirmLabel, filled = true) {
                resolved = true
                dlg.dismiss()
                onTrust(isChanged)
            })
        }
        root.addView(btns)
        dlg = buildDialog(ctx, theme, root)
        dlg.setOnCancelListener {
            if (!resolved) {
                resolved = true
                onCancel()
            }
        }
        dlg.show()
    }

    fun showSnippetsDialog(
        ctx: Context,
        theme: TerminalTheme,
        accentHex: String,
        vault: VaultStore,
        onExecute: (command: String, runImmediately: Boolean) -> Unit,
    ) {
        val accent = parseColor(accentHex, theme.cursor)
        val snippets = vault.loadSnippets().toMutableList()
        val root = container(ctx, theme)
        lateinit var dlg: AlertDialog

        root.addView(titleText(ctx, theme, "Snippets & Macros"))
        val searchEt = input(ctx, theme, "Filter snippets…")
        root.addView(searchEt)

        val listBox = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, dp(ctx, 6), 0, dp(ctx, 6))
        }

        fun rebuild(filter: String = "") {
            listBox.removeAllViews()
            val q = filter.trim().lowercase()
            val visible = snippets.filter {
                q.isEmpty() || it.name.lowercase().contains(q) || it.command.lowercase().contains(q)
            }
            for (s in visible) {
                val card = LinearLayout(ctx).apply {
                    orientation = LinearLayout.VERTICAL
                    setPadding(dp(ctx, 10), dp(ctx, 8), dp(ctx, 10), dp(ctx, 8))
                    background = cardBg(ctx, theme, theme.border)
                    layoutParams = LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT,
                        LinearLayout.LayoutParams.WRAP_CONTENT
                    ).apply { bottomMargin = dp(ctx, 7) }
                }
                card.addView(TextView(ctx).apply {
                    text = s.name
                    setTextColor(theme.fg)
                    textSize = 13.5f
                    setTypeface(null, Typeface.BOLD)
                })
                card.addView(TextView(ctx).apply {
                    text = s.command
                    setTextColor(theme.muted)
                    textSize = 12f
                    typeface = Typeface.MONOSPACE
                })
                val actRow = row(ctx).apply {
                    setPadding(0, dp(ctx, 6), 0, 0)
                    addView(pillButton(ctx, theme, accent, "Run ↵", filled = true) {
                        dlg.dismiss()
                        onExecute(s.command, true)
                    }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 6) })
                    addView(pillButton(ctx, theme, accent, "Paste", filled = false) {
                        dlg.dismiss()
                        onExecute(s.command, false)
                    }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 6) })
                    addView(pillButton(ctx, theme, Color.parseColor("#DD4839"), "×", filled = false) {
                        snippets.removeAll { it.id == s.id }
                        vault.saveSnippets(snippets)
                        rebuild(searchEt.text.toString())
                    })
                }
                card.addView(actRow)
                listBox.addView(card)
            }
        }
        rebuild()
        searchEt.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                rebuild(s?.toString().orEmpty())
            }
            override fun afterTextChanged(s: Editable?) {}
        })
        root.addView(listBox)

        root.addView(sectionLabel(ctx, theme, "Add Snippet"))
        val nEt = input(ctx, theme, "Name (e.g. Tail logs)")
        val cEt = input(ctx, theme, "Command (e.g. journalctl -f)").apply { typeface = Typeface.MONOSPACE }
        root.addView(nEt)
        root.addView(cEt)
        root.addView(row(ctx).apply {
            gravity = Gravity.END
            setPadding(0, dp(ctx, 8), 0, 0)
            addView(pillButton(ctx, theme, accent, "+ Save Snippet", filled = true) {
                val cmd = cEt.text.toString().trim()
                if (cmd.isEmpty()) return@pillButton
                snippets.add(0, CommandSnippet(name = nEt.text.toString().trim().ifEmpty { cmd.take(24) }, command = cmd))
                vault.saveSnippets(snippets)
                nEt.setText("")
                cEt.setText("")
                rebuild(searchEt.text.toString())
            })
        })

        dlg = buildDialog(ctx, theme, root)
        dlg.show()
    }

    fun showSettingsDialog(
        ctx: Context,
        current: AppSettings,
        onSettingsChanged: (AppSettings) -> Unit,
        onToggleBiometricLock: (enable: Boolean, onResult: (Boolean) -> Unit) -> Unit,
        onExportLog: () -> Unit,
    ) {
        var s = current
        val theme = Themes.byId(s.themeId)
        val accent = parseColor(s.accentHex, theme.cursor)
        val root = container(ctx, theme)
        lateinit var dlg: AlertDialog

        root.addView(titleText(ctx, theme, "Customize ShellZero"))

        // 1. Themes (10 curated palettes)
        root.addView(sectionLabel(ctx, theme, "Color Theme"))
        val themeGrid = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        Themes.ALL.chunked(2).forEach { pair ->
            val r = row(ctx).apply {
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply { bottomMargin = dp(ctx, 6) }
            }
            for (t in pair) {
                val selected = t.id == s.themeId
                val chip = TextView(ctx).apply {
                    text = (if (selected) "✓ " else "") + t.name
                    setTextColor(t.fg)
                    textSize = 12.5f
                    gravity = Gravity.CENTER_VERTICAL
                    setPadding(dp(ctx, 10), dp(ctx, 9), dp(ctx, 10), dp(ctx, 9))
                    background = GradientDrawable().apply {
                        cornerRadius = dp(ctx, 8).toFloat()
                        setColor(t.bg)
                        setStroke(dp(ctx, if (selected) 2 else 1), if (selected) accent else t.border)
                    }
                    layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1f).apply {
                        marginEnd = dp(ctx, 6)
                    }
                    setOnClickListener {
                        s = s.copy(themeId = t.id)
                        onSettingsChanged(s)
                        dlg.dismiss()
                        showSettingsDialog(ctx, s, onSettingsChanged, onToggleBiometricLock, onExportLog)
                    }
                }
                r.addView(chip)
            }
            themeGrid.addView(r)
        }
        root.addView(themeGrid)

        // 2. Accent Swatches
        root.addView(sectionLabel(ctx, theme, "Accent Color"))
        val accentRow = row(ctx).apply { setPadding(0, dp(ctx, 4), 0, dp(ctx, 8)) }
        for ((_, hex) in Themes.ACCENTS) {
            val c = Color.parseColor(hex)
            val sel = s.accentHex.equals(hex, ignoreCase = true)
            val swatch = View(ctx).apply {
                background = GradientDrawable().apply {
                    shape = GradientDrawable.OVAL
                    setColor(c)
                    setStroke(dp(ctx, if (sel) 3 else 1), if (sel) theme.fg else theme.border)
                }
                layoutParams = LinearLayout.LayoutParams(dp(ctx, 30), dp(ctx, 30)).apply {
                    marginEnd = dp(ctx, 10)
                }
                setOnClickListener {
                    s = s.copy(accentHex = hex)
                    onSettingsChanged(s)
                    dlg.dismiss()
                    showSettingsDialog(ctx, s, onSettingsChanged, onToggleBiometricLock, onExportLog)
                }
            }
            accentRow.addView(swatch)
        }
        root.addView(accentRow)

        // 3. Font Size
        root.addView(sectionLabel(ctx, theme, "Font Size (or pinch-to-zoom)"))
        val sizeTv = TextView(ctx).apply {
            text = "${s.fontSizeSp.roundToInt()} sp"
            setTextColor(theme.fg)
            textSize = 14f
            typeface = Typeface.MONOSPACE
            setPadding(dp(ctx, 14), 0, dp(ctx, 14), 0)
        }
        val fontRow = row(ctx).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(pillButton(ctx, theme, accent, " − ", filled = false) {
                s = s.copy(fontSizeSp = (s.fontSizeSp - 1f).coerceIn(8f, 24f))
                sizeTv.text = "${s.fontSizeSp.roundToInt()} sp"
                onSettingsChanged(s)
            })
            addView(sizeTv)
            addView(pillButton(ctx, theme, accent, " + ", filled = false) {
                s = s.copy(fontSizeSp = (s.fontSizeSp + 1f).coerceIn(8f, 24f))
                sizeTv.text = "${s.fontSizeSp.roundToInt()} sp"
                onSettingsChanged(s)
            })
        }
        root.addView(fontRow)

        // 4. Cursor Style
        root.addView(sectionLabel(ctx, theme, "Cursor Style"))
        val curRow = row(ctx).apply { setPadding(0, dp(ctx, 4), 0, dp(ctx, 8)) }
        for (style in listOf("block", "bar", "underline")) {
            curRow.addView(
                pillButton(ctx, theme, accent, style.replaceFirstChar { it.uppercase() }, filled = s.cursorStyle == style) {
                    s = s.copy(cursorStyle = style)
                    onSettingsChanged(s)
                    dlg.dismiss()
                    showSettingsDialog(ctx, s, onSettingsChanged, onToggleBiometricLock, onExportLog)
                }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8) }
            )
        }
        root.addView(curRow)

        // 5. Security & Input toggles
        val rawCb = CheckBox(ctx).apply {
            text = "Start tabs in RAW mode (for vim / tmux / btop)"
            setTextColor(theme.fg)
            isChecked = s.defaultRawMode
            setOnCheckedChangeListener { _, checked ->
                s = s.copy(defaultRawMode = checked)
                onSettingsChanged(s)
            }
        }
        val bioCb = CheckBox(ctx).apply {
            text = "Require strong Biometric unlock for saved SSH keys (Keystore enforced)"
            setTextColor(theme.fg)
            isChecked = s.biometricKeyLock
            setOnCheckedChangeListener { buttonView, checked ->
                onToggleBiometricLock(checked) { accepted ->
                    if (accepted) {
                        s = s.copy(biometricKeyLock = checked)
                        onSettingsChanged(s)
                    } else {
                        buttonView.setOnCheckedChangeListener(null)
                        buttonView.isChecked = !checked
                        buttonView.setOnCheckedChangeListener { _, next ->
                            onToggleBiometricLock(next) { ok ->
                                if (ok) {
                                    s = s.copy(biometricKeyLock = next)
                                    onSettingsChanged(s)
                                }
                            }
                        }
                    }
                }
            }
        }
        val osc52Cb = CheckBox(ctx).apply {
            text = "Allow active remote terminal to write clipboard (OSC 52)"
            setTextColor(theme.fg)
            isChecked = s.allowOsc52Clipboard
            setOnCheckedChangeListener { _, checked ->
                s = s.copy(allowOsc52Clipboard = checked)
                onSettingsChanged(s)
            }
        }
        root.addView(rawCb)
        root.addView(bioCb)
        root.addView(osc52Cb)

        // 6. Export Log & About
        val foot = row(ctx).apply {
            setPadding(0, dp(ctx, 12), 0, 0)
            addView(pillButton(ctx, theme, accent, "Export Log (.txt)", filled = false) {
                dlg.dismiss()
                onExportLog()
            }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8) })
            addView(pillButton(ctx, theme, accent, "Done", filled = true) { dlg.dismiss() })
        }
        root.addView(foot)
        root.addView(mutedText(ctx, theme, "\nShellZero v0.1.0 · libghostty-vt 1.1.0 · MIT Open Source by Keyrook (zero account, zero telemetry)."))

        dlg = buildDialog(ctx, theme, root)
        dlg.show()
    }

    private fun buildDialog(ctx: Context, theme: TerminalTheme, content: View): AlertDialog {
        val scroll = ScrollView(ctx).apply {
            setBackgroundColor(theme.surface)
            addView(content)
        }
        return AlertDialog.Builder(ctx)
            .setView(scroll)
            .create()
    }

    private fun container(ctx: Context, theme: TerminalTheme): LinearLayout =
        LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(theme.surface)
            setPadding(dp(ctx, 16), dp(ctx, 16), dp(ctx, 16), dp(ctx, 16))
        }

    private fun row(ctx: Context): LinearLayout =
        LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL }

    private fun weight1(): LinearLayout.LayoutParams =
        LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)

    private fun titleText(ctx: Context, theme: TerminalTheme, t: String): TextView =
        TextView(ctx).apply {
            text = t
            setTextColor(theme.fg)
            textSize = 17f
            setTypeface(null, Typeface.BOLD)
            setPadding(0, 0, 0, dp(ctx, 6))
        }

    private fun sectionLabel(ctx: Context, theme: TerminalTheme, t: String): TextView =
        TextView(ctx).apply {
            text = t.uppercase()
            setTextColor(theme.muted)
            textSize = 11f
            setTypeface(null, Typeface.BOLD)
            setPadding(0, dp(ctx, 10), 0, dp(ctx, 4))
        }

    private fun mutedText(ctx: Context, theme: TerminalTheme, t: String): TextView =
        TextView(ctx).apply {
            text = t
            setTextColor(theme.muted)
            textSize = 12.5f
        }

    private fun input(ctx: Context, theme: TerminalTheme, hintText: String): EditText =
        EditText(ctx).apply {
            hint = hintText
            setHintTextColor(theme.muted)
            setTextColor(theme.fg)
            textSize = 14f
            setPadding(dp(ctx, 10), dp(ctx, 9), dp(ctx, 10), dp(ctx, 9))
            background = GradientDrawable().apply {
                cornerRadius = dp(ctx, 8).toFloat()
                setColor(theme.bg)
                setStroke(dp(ctx, 1), theme.border)
            }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(ctx, 8) }
        }

    private fun cardBg(ctx: Context, theme: TerminalTheme, strokeColor: Int): GradientDrawable =
        GradientDrawable().apply {
            cornerRadius = dp(ctx, 10).toFloat()
            setColor(theme.bg)
            setStroke(dp(ctx, 1), strokeColor)
        }

    private fun pillButton(
        ctx: Context,
        theme: TerminalTheme,
        accent: Int,
        label: String,
        filled: Boolean,
        onClick: () -> Unit,
    ): TextView = TextView(ctx).apply {
        text = label
        textSize = 12.5f
        setTypeface(null, Typeface.BOLD)
        gravity = Gravity.CENTER
        setPadding(dp(ctx, 12), dp(ctx, 8), dp(ctx, 12), dp(ctx, 8))
        setTextColor(if (filled) Color.WHITE else theme.fg)
        background = GradientDrawable().apply {
            cornerRadius = dp(ctx, 8).toFloat()
            if (filled) {
                setColor(accent)
            } else {
                setColor(theme.bg)
                setStroke(dp(ctx, 1), theme.border)
            }
        }
        layoutParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        )
        setOnClickListener { onClick() }
    }

    private fun parseColor(hex: String, fallback: Int): Int = try {
        Color.parseColor(hex)
    } catch (_: Throwable) {
        fallback
    }

    private fun dp(ctx: Context, v: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), ctx.resources.displayMetrics).toInt()
}
