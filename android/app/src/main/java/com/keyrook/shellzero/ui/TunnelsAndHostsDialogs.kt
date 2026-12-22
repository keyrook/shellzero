package com.keyrook.shellzero.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.InputType
import android.text.TextUtils
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.widget.CheckBox
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import com.keyrook.shellzero.R
import com.keyrook.shellzero.core.CoreEngine
import com.keyrook.shellzero.core.CoreEvent
import com.keyrook.shellzero.core.KnownHostEntry
import com.keyrook.shellzero.core.SavedTunnelRule
import com.keyrook.shellzero.core.SshConfigParser
import com.keyrook.shellzero.core.SshHostProfile
import com.keyrook.shellzero.core.TunnelSpecData
import com.keyrook.shellzero.core.TunnelStatusData
import com.keyrook.shellzero.core.VaultStore
import java.util.Locale
import java.util.UUID

/**
 * Keyrook bottom sheets for:
 * 1. SSH Port Forwarding Manager (-L Local / -R Remote / -D Dynamic SOCKS5)
 * 2. Trusted SSH Hosts (~/.ssh/known_hosts) Manager
 * 3. OpenSSH ~/.ssh/config Batch Importer
 */
object TunnelsAndHostsDialogs {

    fun showTunnelsDialog(
        ctx: Context,
        theme: TerminalTheme,
        accentHex: String,
        engine: CoreEngine,
        vault: VaultStore,
        sessionId: String,
        sessionLabel: String,
        hostProfile: SshHostProfile?,
        onTunnelsCountChanged: (Int) -> Unit,
        onOpenUrl: (String) -> Unit,
        onProfileUpdated: (SshHostProfile) -> Unit,
    ) {
        val accent = Themes.resolveAccent(theme, accentHex)
        var activeTunnels: List<TunnelStatusData> = emptyList()
        var currentProfile: SshHostProfile? = hostProfile?.let { p ->
            vault.loadHosts().firstOrNull { it.id == p.id } ?: p
        }
        val canSaveToProfile = currentProfile != null && vault.loadHosts().any { it.id == currentProfile?.id }
        var selectedKind = "local" // local | remote | dynamic

        val refreshHandler = Handler(Looper.getMainLooper())
        lateinit var refreshTask: Runnable
        lateinit var listener: CoreEngine.Listener

        val dlg = Dialogs.createKeyrookDialog(ctx) {
            refreshHandler.removeCallbacks(refreshTask)
            engine.removeListener(listener)
        }

        val body = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(Dialogs.dp(ctx, 16), Dialogs.dp(ctx, 8), Dialogs.dp(ctx, 16), Dialogs.dp(ctx, 12))
        }
        body.addView(Dialogs.mutedText(ctx, theme, ctx.getString(R.string.tunnels_desc)).apply {
            textSize = 13f
            setPadding(0, 0, 0, Dialogs.dp(ctx, 8))
        })

        // 1. Live active tunnels list
        body.addView(Dialogs.sectionLabel(ctx, theme, ctx.getString(R.string.tunnels_active_section)))
        val activeBox = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        body.addView(activeBox)

        // 2. Saved tunnels on host profile (if any)
        val savedHeader = Dialogs.sectionLabel(ctx, theme, ctx.getString(R.string.tunnels_saved_section))
        val savedBox = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        body.addView(savedHeader)
        body.addView(savedBox)

        // 3. Add new tunnel form
        body.addView(Dialogs.sectionLabel(ctx, theme, ctx.getString(R.string.tunnels_add_section)))
        val kindRow = Dialogs.row(ctx).apply {
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = Dialogs.dp(ctx, 8) }
        }
        val bindPortEt = Dialogs.input(ctx, theme, ctx.getString(R.string.tunnel_bind_port_hint), ltr = true).apply {
            inputType = InputType.TYPE_CLASS_NUMBER
        }
        val targetHostEt = Dialogs.input(ctx, theme, ctx.getString(R.string.tunnel_target_host_hint), ltr = true).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            setText("127.0.0.1")
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 0.62f).apply {
                marginEnd = Dialogs.dp(ctx, 8)
                bottomMargin = Dialogs.dp(ctx, 8)
            }
        }
        val targetPortEt = Dialogs.input(ctx, theme, ctx.getString(R.string.tunnel_target_port_hint), ltr = true).apply {
            inputType = InputType.TYPE_CLASS_NUMBER
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 0.38f).apply {
                bottomMargin = Dialogs.dp(ctx, 8)
            }
        }
        val targetRow = Dialogs.row(ctx).apply {
            addView(targetHostEt)
            addView(targetPortEt)
        }
        val saveAutoCb = CheckBox(ctx).apply {
            text = ctx.getString(R.string.tunnel_save_auto)
            setTextColor(theme.fg)
            textSize = 14f
            minimumHeight = Dialogs.dp(ctx, 48)
            isChecked = false
            visibility = if (canSaveToProfile) View.VISIBLE else View.GONE
        }

        val kindButtons = mutableMapOf<String, TextView>()
        fun updateKindUi() {
            for ((k, btn) in kindButtons) {
                val sel = k == selectedKind
                btn.setTextColor(if (sel) KeyrookTokens.contrastTextOn(accent) else theme.fg)
                btn.background = GradientDrawable().apply {
                    cornerRadius = Dialogs.dp(ctx, KeyrookTokens.RADIUS_CONTROL_DP).toFloat()
                    if (sel) {
                        setColor(accent)
                    } else {
                        setColor(theme.bg)
                        setStroke(Dialogs.dp(ctx, 1), theme.border)
                    }
                }
            }
            when (selectedKind) {
                "local" -> {
                    bindPortEt.hint = ctx.getString(R.string.tunnel_bind_port_hint)
                    targetRow.visibility = View.VISIBLE
                }
                "remote" -> {
                    bindPortEt.hint = ctx.getString(R.string.tunnel_remote_bind_port_hint)
                    targetRow.visibility = View.VISIBLE
                }
                "dynamic" -> {
                    bindPortEt.hint = ctx.getString(R.string.tunnel_socks_port_hint)
                    targetRow.visibility = View.GONE
                }
            }
        }

        listOf(
            "local" to R.string.tunnel_kind_local,
            "remote" to R.string.tunnel_kind_remote,
            "dynamic" to R.string.tunnel_kind_dynamic,
        ).forEachIndexed { idx, (k, labelRes) ->
            val btn = Dialogs.pillButton(ctx, theme, accent, ctx.getString(labelRes), filled = k == selectedKind, compact = true) {
                selectedKind = k
                updateKindUi()
            }.apply {
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                    if (idx < 2) marginEnd = Dialogs.dp(ctx, 6)
                }
            }
            kindButtons[k] = btn
            kindRow.addView(btn)
        }
        updateKindUi()

        body.addView(kindRow)
        body.addView(bindPortEt)
        body.addView(targetRow)
        body.addView(saveAutoCb)

        fun rebuildLists() {
            activeBox.removeAllViews()
            if (activeTunnels.isEmpty()) {
                activeBox.addView(Dialogs.mutedText(ctx, theme, ctx.getString(R.string.tunnels_empty)).apply {
                    textSize = 13f
                    setPadding(0, Dialogs.dp(ctx, 4), 0, Dialogs.dp(ctx, 8))
                })
            } else {
                for (t in activeTunnels) {
                    val card = LinearLayout(ctx).apply {
                        orientation = LinearLayout.VERTICAL
                        setPadding(Dialogs.dp(ctx, 12), Dialogs.dp(ctx, 10), Dialogs.dp(ctx, 12), Dialogs.dp(ctx, 10))
                        background = Dialogs.cardBg(ctx, theme, theme.border, KeyrookTokens.RADIUS_CARD_DP)
                        layoutParams = LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.MATCH_PARENT,
                            LinearLayout.LayoutParams.WRAP_CONTENT
                        ).apply { bottomMargin = Dialogs.dp(ctx, 8) }
                    }
                    val topLine = Dialogs.row(ctx).apply { gravity = Gravity.CENTER_VERTICAL }
                    topLine.addView(View(ctx).apply {
                        background = GradientDrawable().apply {
                            shape = GradientDrawable.OVAL
                            setColor(if (t.active) KeyrookTokens.GREEN_500 else KeyrookTokens.RED_500)
                        }
                        layoutParams = LinearLayout.LayoutParams(Dialogs.dp(ctx, 8), Dialogs.dp(ctx, 8)).apply {
                            marginEnd = Dialogs.dp(ctx, 8)
                        }
                    })
                    val kindTag = when (t.kind) {
                        "remote" -> "-R"
                        "dynamic" -> "-D SOCKS5"
                        else -> "-L"
                    }
                    val mapping = when (t.kind) {
                        "dynamic" -> "$kindTag  ${t.bindAddr}:${t.bindPort}"
                        "remote" -> "$kindTag  ${t.bindAddr}:${t.bindPort} → ${t.targetHost}:${t.targetPort}"
                        else -> "$kindTag  ${t.bindAddr}:${t.bindPort} → ${t.targetHost}:${t.targetPort}"
                    }
                    topLine.addView(TextView(ctx).apply {
                        text = mapping
                        setTextColor(theme.fg)
                        textSize = 13.5f
                        typeface = Typeface.MONOSPACE
                        setTypeface(Typeface.MONOSPACE, Typeface.BOLD)
                        textDirection = View.TEXT_DIRECTION_LTR
                        layoutParams = Dialogs.weight1()
                    })
                    card.addView(topLine)

                    card.addView(TextView(ctx).apply {
                        text = ctx.getString(
                            R.string.tunnel_stats_fmt,
                            t.activeConns.toInt(),
                            SftpBrowserDialog.formatBytes(t.bytesTx),
                            SftpBrowserDialog.formatBytes(t.bytesRx),
                        )
                        setTextColor(theme.muted)
                        textSize = 12f
                        typeface = Typeface.MONOSPACE
                        textDirection = View.TEXT_DIRECTION_LTR
                        setPadding(0, Dialogs.dp(ctx, 4), 0, Dialogs.dp(ctx, 8))
                    })

                    val actions = Dialogs.row(ctx).apply { gravity = Gravity.END or Gravity.CENTER_VERTICAL }
                    val formattedBind = formatHostPort(t.bindAddr, t.bindPort)
                    if (t.kind == "local") {
                        val httpUrl = "http://$formattedBind"
                        actions.addView(Dialogs.pillButton(ctx, theme, accent, ctx.getString(R.string.tunnel_open_http), filled = false, compact = true) {
                            onOpenUrl(httpUrl)
                        }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = Dialogs.dp(ctx, 6) })
                    }
                    val copyVal = if (t.kind == "dynamic") "socks5://$formattedBind" else formattedBind
                    actions.addView(Dialogs.pillButton(ctx, theme, accent, ctx.getString(R.string.tunnel_copy_addr), filled = false, compact = true) {
                        val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        cm.setPrimaryClip(ClipData.newPlainText("ShellZero Tunnel", copyVal))
                        Toast.makeText(ctx, ctx.getString(R.string.tunnel_copied_addr, copyVal), Toast.LENGTH_SHORT).show()
                    }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = Dialogs.dp(ctx, 6) })

                    actions.addView(Dialogs.pillButton(ctx, theme, KeyrookTokens.DANGER_FILL, ctx.getString(R.string.tunnel_stop), filled = true, compact = true) {
                        engine.tunnelStop(sessionId, UUID.randomUUID().toString(), t.id)
                        Toast.makeText(ctx, ctx.getString(R.string.tunnel_stopped_toast), Toast.LENGTH_SHORT).show()
                    })
                    card.addView(actions)
                    activeBox.addView(card)
                }
            }

            // Saved rules on profile
            savedBox.removeAllViews()
            val prof = currentProfile
            val savedRules = prof?.tunnels.orEmpty()
            if (savedRules.isEmpty()) {
                savedHeader.visibility = View.GONE
                savedBox.visibility = View.GONE
            } else {
                savedHeader.visibility = View.VISIBLE
                savedBox.visibility = View.VISIBLE
                for (rule in savedRules) {
                    val isRunning = activeTunnels.any { it.id == rule.id && it.active }
                    val card = LinearLayout(ctx).apply {
                        orientation = LinearLayout.HORIZONTAL
                        gravity = Gravity.CENTER_VERTICAL
                        setPadding(Dialogs.dp(ctx, 12), Dialogs.dp(ctx, 8), Dialogs.dp(ctx, 4), Dialogs.dp(ctx, 8))
                        background = Dialogs.cardBg(ctx, theme, theme.border, KeyrookTokens.RADIUS_CONTROL_DP)
                        layoutParams = LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.MATCH_PARENT,
                            LinearLayout.LayoutParams.WRAP_CONTENT
                        ).apply { bottomMargin = Dialogs.dp(ctx, 6) }
                    }
                    val desc = if (rule.kind == "dynamic") {
                        "-D ${rule.bindAddr}:${rule.bindPort}"
                    } else {
                        val flag = if (rule.kind == "remote") "-R" else "-L"
                        "$flag ${rule.bindAddr}:${rule.bindPort} → ${rule.targetHost}:${rule.targetPort}"
                    }
                    val col = LinearLayout(ctx).apply {
                        orientation = LinearLayout.VERTICAL
                        layoutParams = Dialogs.weight1()
                        addView(TextView(ctx).apply {
                            text = desc
                            setTextColor(theme.fg)
                            textSize = 13f
                            typeface = Typeface.MONOSPACE
                            textDirection = View.TEXT_DIRECTION_LTR
                        })
                        if (rule.autoStart) {
                            addView(TextView(ctx).apply {
                                text = ctx.getString(R.string.tunnel_autostart_badge)
                                setTextColor(theme.muted)
                                textSize = 11.5f
                            })
                        }
                    }
                    card.addView(col)
                    if (!isRunning) {
                        card.addView(Dialogs.pillButton(ctx, theme, accent, ctx.getString(R.string.connect), filled = false, compact = true) {
                            engine.tunnelStart(
                                sessionId,
                                UUID.randomUUID().toString(),
                                TunnelSpecData(
                                    id = rule.id,
                                    kind = rule.kind,
                                    bindAddr = rule.bindAddr,
                                    bindPort = rule.bindPort,
                                    targetHost = rule.targetHost,
                                    targetPort = rule.targetPort,
                                )
                            )
                        })
                    }
                    card.addView(Dialogs.iconButton(
                        ctx = ctx,
                        iconRes = R.drawable.ic_kr_trash,
                        tint = KeyrookTokens.dangerText(theme.isLight),
                        contentDesc = ctx.getString(R.string.delete),
                    ) {
                        val hosts = vault.loadHosts().toMutableList()
                        val idx = hosts.indexOfFirst { it.id == prof?.id }
                        if (idx >= 0) {
                            val updated = hosts[idx].copy(tunnels = hosts[idx].tunnels.filterNot { it.id == rule.id })
                            hosts[idx] = updated
                            vault.saveHosts(hosts)
                            currentProfile = updated
                            onProfileUpdated(updated)
                            rebuildLists()
                        }
                    })
                    savedBox.addView(card)
                }
            }
        }

        listener = object : CoreEngine.Listener {
            override fun onCoreEvent(event: CoreEvent) {
                if (!dlg.isShowing) return
                when (event) {
                    is CoreEvent.TunnelList -> {
                        if (event.sessionId != sessionId) return
                        activeTunnels = event.tunnels
                        onTunnelsCountChanged(activeTunnels.count { it.active })
                        rebuildLists()
                    }
                    is CoreEvent.TunnelError -> {
                        if (event.sessionId != sessionId) return
                        Toast.makeText(ctx, event.message, Toast.LENGTH_LONG).show()
                    }
                    is CoreEvent.Closed -> {
                        if (event.sessionId == sessionId) {
                            dlg.dismiss()
                        }
                    }
                    is CoreEvent.CoreDied -> {
                        dlg.dismiss()
                    }
                    else -> Unit
                }
            }
        }
        engine.addListener(listener)

        refreshTask = object : Runnable {
            override fun run() {
                if (dlg.isShowing) {
                    engine.tunnelList(sessionId, UUID.randomUUID().toString())
                    refreshHandler.postDelayed(this, 2000L)
                }
            }
        }

        val footer = Dialogs.footerRow(ctx, theme).apply {
            addView(Dialogs.pillButton(ctx, theme, accent, ctx.getString(R.string.done), filled = false) {
                dlg.dismiss()
            }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = Dialogs.dp(ctx, 8) })

            addView(Dialogs.pillButton(ctx, theme, accent, ctx.getString(R.string.tunnel_start), filled = true) {
                val bindPort = bindPortEt.text.toString().trim().toIntOrNull() ?: 0
                val targetHost = targetHostEt.text.toString().trim()
                val targetPort = targetPortEt.text.toString().trim().toIntOrNull() ?: 0
                val valid = if (selectedKind == "dynamic") {
                    bindPort in 1..65535
                } else {
                    bindPort in 1..65535 && targetHost.isNotEmpty() && targetPort in 1..65535
                }
                if (!valid) {
                    Toast.makeText(ctx, ctx.getString(R.string.tunnel_invalid_input), Toast.LENGTH_SHORT).show()
                    return@pillButton
                }
                val ruleId = UUID.randomUUID().toString()
                val spec = TunnelSpecData(
                    id = ruleId,
                    kind = selectedKind,
                    bindAddr = "127.0.0.1",
                    bindPort = bindPort,
                    targetHost = if (selectedKind == "dynamic") "" else targetHost,
                    targetPort = if (selectedKind == "dynamic") 0 else targetPort,
                )
                if (saveAutoCb.isChecked && canSaveToProfile && currentProfile != null) {
                    val hosts = vault.loadHosts().toMutableList()
                    val idx = hosts.indexOfFirst { it.id == currentProfile?.id }
                    if (idx >= 0) {
                        val rule = SavedTunnelRule(
                            id = ruleId,
                            kind = spec.kind,
                            bindAddr = spec.bindAddr,
                            bindPort = spec.bindPort,
                            targetHost = spec.targetHost,
                            targetPort = spec.targetPort,
                            autoStart = true,
                        )
                        val updated = hosts[idx].copy(tunnels = hosts[idx].tunnels + rule)
                        hosts[idx] = updated
                        vault.saveHosts(hosts)
                        currentProfile = updated
                        onProfileUpdated(updated)
                    }
                }
                engine.tunnelStart(sessionId, UUID.randomUUID().toString(), spec)
                bindPortEt.setText("")
                if (selectedKind != "dynamic") targetPortEt.setText("")
                Toast.makeText(ctx, ctx.getString(R.string.tunnel_started_toast, "${spec.bindAddr}:${spec.bindPort}"), Toast.LENGTH_SHORT).show()
            })
        }

        val sheet = Dialogs.buildSheetFrame(
            ctx = ctx,
            theme = theme,
            title = ctx.getString(R.string.tunnels_title, sessionLabel),
            onClose = { dlg.dismiss() },
            body = body,
            footer = footer,
        )
        rebuildLists()
        Dialogs.presentKeyrookSheet(dlg, sheet)
        refreshHandler.post(refreshTask)
    }

    fun showKnownHostsDialog(
        ctx: Context,
        theme: TerminalTheme,
        accentHex: String,
        engine: CoreEngine,
    ) {
        val accent = Themes.resolveAccent(theme, accentHex)
        var entries: List<KnownHostEntry> = emptyList()
        var filterQuery = ""
        var pendingRemoveReqId = ""

        lateinit var listener: CoreEngine.Listener
        val dlg = Dialogs.createKeyrookDialog(ctx) {
            engine.removeListener(listener)
        }

        val body = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(Dialogs.dp(ctx, 16), Dialogs.dp(ctx, 8), Dialogs.dp(ctx, 16), Dialogs.dp(ctx, 12))
        }
        body.addView(Dialogs.mutedText(ctx, theme, ctx.getString(R.string.known_hosts_desc)).apply {
            textSize = 13f
            setPadding(0, 0, 0, Dialogs.dp(ctx, 8))
        })
        val filterEt = Dialogs.input(ctx, theme, ctx.getString(R.string.known_hosts_filter_hint)).apply {
            isSingleLine = true
        }
        body.addView(filterEt)

        val listBox = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        body.addView(listBox)

        fun rebuild() {
            listBox.removeAllViews()
            val q = filterQuery.trim().lowercase(Locale.ROOT)
            val visible = entries.filter { e ->
                q.isEmpty() ||
                    e.hosts.lowercase(Locale.ROOT).contains(q) ||
                    e.fingerprint.lowercase(Locale.ROOT).contains(q) ||
                    e.keyType.lowercase(Locale.ROOT).contains(q)
            }
            if (visible.isEmpty()) {
                listBox.addView(Dialogs.mutedText(ctx, theme, ctx.getString(R.string.known_hosts_empty)).apply {
                    setPadding(0, Dialogs.dp(ctx, 8), 0, Dialogs.dp(ctx, 8))
                })
                return
            }
            for (e in visible) {
                val card = LinearLayout(ctx).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    setPadding(Dialogs.dp(ctx, 12), Dialogs.dp(ctx, 10), Dialogs.dp(ctx, 4), Dialogs.dp(ctx, 10))
                    background = Dialogs.cardBg(ctx, theme, theme.border, KeyrookTokens.RADIUS_CARD_DP)
                    layoutParams = LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT,
                        LinearLayout.LayoutParams.WRAP_CONTENT
                    ).apply { bottomMargin = Dialogs.dp(ctx, 8) }
                }
                val isRevoked = e.marker.equals("revoked", ignoreCase = true)
                card.addView(ImageView(ctx).apply {
                    setImageResource(R.drawable.ic_kr_shield)
                    setColorFilter(if (isRevoked) KeyrookTokens.dangerText(theme.isLight) else KeyrookTokens.successText(theme.isLight))
                    layoutParams = LinearLayout.LayoutParams(Dialogs.dp(ctx, 20), Dialogs.dp(ctx, 20)).apply {
                        marginEnd = Dialogs.dp(ctx, 10)
                    }
                })
                val hostTitle = if (e.hashed) ctx.getString(R.string.known_hosts_hashed_label) else e.hosts
                val col = LinearLayout(ctx).apply {
                    orientation = LinearLayout.VERTICAL
                    layoutParams = Dialogs.weight1()
                    addView(TextView(ctx).apply {
                        val badge = if (isRevoked) " [${ctx.getString(R.string.known_hosts_revoked_badge)}]" else ""
                        text = "$hostTitle$badge"
                        setTextColor(if (isRevoked) KeyrookTokens.dangerText(theme.isLight) else theme.fg)
                        textSize = 14f
                        setTypeface(null, Typeface.BOLD)
                        textDirection = View.TEXT_DIRECTION_LTR
                        maxLines = 1
                        ellipsize = TextUtils.TruncateAt.END
                    })
                    addView(TextView(ctx).apply {
                        text = "${e.keyType} · ${e.fingerprint}"
                        setTextColor(theme.muted)
                        textSize = 11.5f
                        typeface = Typeface.MONOSPACE
                        textDirection = View.TEXT_DIRECTION_LTR
                        maxLines = 2
                        ellipsize = TextUtils.TruncateAt.END
                    })
                    setOnClickListener {
                        val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        cm.setPrimaryClip(ClipData.newPlainText("SSH Fingerprint", e.fingerprint))
                        Toast.makeText(ctx, ctx.getString(R.string.known_hosts_copied_fp), Toast.LENGTH_SHORT).show()
                    }
                }
                card.addView(col)
                card.addView(Dialogs.iconButton(
                    ctx = ctx,
                    iconRes = R.drawable.ic_kr_trash,
                    tint = KeyrookTokens.dangerText(theme.isLight),
                    contentDesc = ctx.getString(R.string.delete),
                ) {
                    Dialogs.showConfirmDialog(
                        ctx = ctx,
                        theme = theme,
                        accentHex = accentHex,
                        title = ctx.getString(R.string.known_hosts_delete_title),
                        message = ctx.getString(R.string.known_hosts_delete_msg, hostTitle),
                        confirmLabel = ctx.getString(R.string.delete),
                        destructive = true,
                    ) {
                        pendingRemoveReqId = UUID.randomUUID().toString()
                        engine.removeKnownHost(pendingRemoveReqId, e.line, e.hosts, e.marker, e.fingerprint)
                    }
                })
                listBox.addView(card)
            }
        }

        filterEt.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                filterQuery = s?.toString().orEmpty()
                rebuild()
            }
            override fun afterTextChanged(s: Editable?) {}
        })

        listener = object : CoreEngine.Listener {
            override fun onCoreEvent(event: CoreEvent) {
                if (!dlg.isShowing) return
                when (event) {
                    is CoreEvent.KnownHostsData -> {
                        entries = event.entries
                        rebuild()
                        if (pendingRemoveReqId.isNotEmpty() && event.reqId == pendingRemoveReqId) {
                            pendingRemoveReqId = ""
                            Toast.makeText(ctx, ctx.getString(R.string.known_hosts_removed_toast), Toast.LENGTH_SHORT).show()
                        }
                    }
                    is CoreEvent.Error -> {
                        if (pendingRemoveReqId.isNotEmpty() && event.reqId == pendingRemoveReqId) {
                            pendingRemoveReqId = ""
                            Toast.makeText(ctx, event.message, Toast.LENGTH_LONG).show()
                        }
                    }
                    is CoreEvent.CoreDied -> dlg.dismiss()
                    else -> Unit
                }
            }
        }
        engine.addListener(listener)

        val footer = Dialogs.footerRow(ctx, theme).apply {
            addView(Dialogs.pillButton(ctx, theme, accent, ctx.getString(R.string.done), filled = true) {
                dlg.dismiss()
            })
        }

        val sheet = Dialogs.buildSheetFrame(
            ctx = ctx,
            theme = theme,
            title = ctx.getString(R.string.known_hosts_title),
            onClose = { dlg.dismiss() },
            body = body,
            footer = footer,
        )
        Dialogs.presentKeyrookSheet(dlg, sheet)
        engine.listKnownHosts(UUID.randomUUID().toString())
    }

    fun showSshConfigImportDialog(
        ctx: Context,
        theme: TerminalTheme,
        accentHex: String,
        vault: VaultStore,
        onPickConfigFile: (onLoaded: (content: String) -> Unit) -> Unit,
        onImported: (addedCount: Int) -> Unit,
    ) {
        val accent = Themes.resolveAccent(theme, accentHex)
        val existingHosts = vault.loadHosts()
        val storedKeys = vault.loadKeys()
        val dlg = Dialogs.createKeyrookDialog(ctx)

        val body = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(Dialogs.dp(ctx, 16), Dialogs.dp(ctx, 8), Dialogs.dp(ctx, 16), Dialogs.dp(ctx, 12))
        }
        body.addView(Dialogs.mutedText(ctx, theme, ctx.getString(R.string.ssh_import_desc)).apply {
            textSize = 13f
            setPadding(0, 0, 0, Dialogs.dp(ctx, 10))
        })

        val configEt = Dialogs.input(ctx, theme, ctx.getString(R.string.ssh_import_paste_hint), ltr = true).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            typeface = Typeface.MONOSPACE
            textSize = 12.5f
            minLines = 6
            maxLines = 10
            gravity = Gravity.TOP or Gravity.START
        }

        val chooseFileBtn = Dialogs.pillButton(ctx, theme, accent, ctx.getString(R.string.ssh_import_choose_file), filled = false) {
            onPickConfigFile { content ->
                if (dlg.isShowing) {
                    configEt.setText(content)
                }
            }
        }.apply {
            (layoutParams as LinearLayout.LayoutParams).bottomMargin = Dialogs.dp(ctx, 10)
        }

        val previewTv = TextView(ctx).apply {
            setTextColor(theme.muted)
            textSize = 13f
            setPadding(0, Dialogs.dp(ctx, 4), 0, Dialogs.dp(ctx, 4))
            text = ctx.getString(R.string.ssh_import_none_found)
        }

        var parsedToAdd: List<SshHostProfile> = emptyList()

        fun refreshPreview(raw: String) {
            val allParsed = SshConfigParser.parse(raw, storedKeys, accentHex.ifBlank { "#3465CE" })
            val existingKeys = existingHosts.map { "${it.label.lowercase(Locale.ROOT)}|${it.user}@${it.host.lowercase(Locale.ROOT)}:${it.port}" }.toSet()
            val existingLabels = existingHosts.map { it.label.lowercase(Locale.ROOT) }.toSet()
            val fresh = allParsed.filter { p ->
                val sig = "${p.label.lowercase(Locale.ROOT)}|${p.user}@${p.host.lowercase(Locale.ROOT)}:${p.port}"
                sig !in existingKeys && p.label.lowercase(Locale.ROOT) !in existingLabels
            }
            val dupes = allParsed.size - fresh.size
            parsedToAdd = fresh
            previewTv.text = if (allParsed.isEmpty()) {
                ctx.getString(R.string.ssh_import_none_found)
            } else {
                ctx.getString(R.string.ssh_import_preview_fmt, fresh.size, dupes)
            }
            previewTv.setTextColor(if (fresh.isNotEmpty()) KeyrookTokens.successText(theme.isLight) else theme.muted)
        }

        configEt.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                refreshPreview(s?.toString().orEmpty())
            }
            override fun afterTextChanged(s: Editable?) {}
        })

        body.addView(chooseFileBtn)
        body.addView(configEt)
        body.addView(previewTv)

        val footer = Dialogs.footerRow(ctx, theme).apply {
            addView(Dialogs.pillButton(ctx, theme, accent, ctx.getString(R.string.cancel), filled = false) {
                dlg.dismiss()
            }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = Dialogs.dp(ctx, 8) })
            addView(Dialogs.pillButton(ctx, theme, accent, ctx.getString(R.string.ssh_import_action), filled = true) {
                if (parsedToAdd.isEmpty()) {
                    Toast.makeText(ctx, ctx.getString(R.string.ssh_import_none_found), Toast.LENGTH_SHORT).show()
                    return@pillButton
                }
                val merged = parsedToAdd + existingHosts
                vault.saveHosts(merged)
                val count = parsedToAdd.size
                dlg.dismiss()
                Toast.makeText(ctx, ctx.getString(R.string.ssh_import_done_toast, count), Toast.LENGTH_SHORT).show()
                onImported(count)
            })
        }

        val sheet = Dialogs.buildSheetFrame(
            ctx = ctx,
            theme = theme,
            title = ctx.getString(R.string.ssh_import_title),
            onClose = { dlg.dismiss() },
            body = body,
            footer = footer,
        )
        Dialogs.presentKeyrookSheet(dlg, sheet)
    }

    internal fun formatHostPort(host: String, port: Int): String =
        if (host.contains(':') && !host.startsWith('[')) "[$host]:$port" else "$host:$port"
}
