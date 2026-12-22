package com.keyrook.shellzero.ui

import android.app.Dialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.text.Editable
import android.text.InputType
import android.text.TextUtils
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.ArrayAdapter
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import com.keyrook.shellzero.R
import com.keyrook.shellzero.core.AppSettings
import com.keyrook.shellzero.core.AuthPromptData
import com.keyrook.shellzero.core.CommandSnippet
import com.keyrook.shellzero.core.HostKeyPrompt
import com.keyrook.shellzero.core.SshHostProfile
import com.keyrook.shellzero.core.VaultStore
import java.util.Collections
import java.util.Locale
import java.util.WeakHashMap
import kotlin.math.roundToInt

/**
 * Keyrook-branded bottom-anchored card sheets and confirmation dialogs:
 * - Warm archival ink/paper tokens & 12dp/8dp radii from `KeyrookTokens`
 * - WCAG 4.5:1 dynamic contrast on every button and status role
 * - Fixed non-scrolling headers & footers that stay visible above the soft keyboard
 * - >= 48dp sheet touch targets, explicit TalkBack labels, and strict LTR on technical data
 * - Delete confirmations for destructive SSH Hosts, Keys, and Snippets actions
 */
object Dialogs {

    private val activeDialogs = WeakHashMap<Context, MutableSet<Dialog>>()

    fun dismissAllFor(ctx: Context) {
        val list = activeDialogs.remove(ctx)?.toList().orEmpty()
        for (d in list) {
            runCatching { if (d.isShowing) d.dismiss() }
        }
    }

    internal fun maxShowingWidthForTest(ctx: Context): Int =
        activeDialogs[ctx]
            ?.filter { it.isShowing }
            ?.maxOfOrNull { it.window?.decorView?.width ?: 0 }
            ?: 0

    data class ActionSheetItem(
        val id: String,
        val title: String,
        val subtitle: String? = null,
        val iconRes: Int? = null,
        val destructive: Boolean = false,
    )

    fun showActionSheet(
        ctx: Context,
        theme: TerminalTheme,
        title: String,
        items: List<ActionSheetItem>,
        showProductMark: Boolean = false,
        onSelect: (id: String) -> Unit,
    ) {
        val dlg = createKeyrookDialog(ctx)
        val body = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(ctx, 16), dp(ctx, 8), dp(ctx, 16), dp(ctx, 16))
        }
        for (item in items) {
            val rowCard = LinearLayout(ctx).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                minimumHeight = dp(ctx, 52)
                setPadding(dp(ctx, 14), dp(ctx, 10), dp(ctx, 14), dp(ctx, 10))
                background = cardBg(ctx, theme, theme.border, KeyrookTokens.RADIUS_CONTROL_DP)
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply { bottomMargin = dp(ctx, 8) }
                setOnClickListener {
                    dlg.dismiss()
                    onSelect(item.id)
                }
            }
            if (item.iconRes != null) {
                rowCard.addView(ImageView(ctx).apply {
                    setImageResource(item.iconRes)
                    setColorFilter(if (item.destructive) KeyrookTokens.dangerText(theme.isLight) else theme.fg)
                    layoutParams = LinearLayout.LayoutParams(dp(ctx, 20), dp(ctx, 20)).apply {
                        marginEnd = dp(ctx, 12)
                    }
                })
            }
            val textCol = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = weight1()
            }
            textCol.addView(TextView(ctx).apply {
                text = item.title
                setTextColor(if (item.destructive) KeyrookTokens.dangerText(theme.isLight) else theme.fg)
                textSize = 15f
                setTypeface(null, Typeface.BOLD)
            })
            if (!item.subtitle.isNullOrBlank()) {
                textCol.addView(TextView(ctx).apply {
                    text = item.subtitle
                    setTextColor(theme.muted)
                    textSize = 12f
                    textDirection = View.TEXT_DIRECTION_LTR
                })
            }
            rowCard.addView(textCol)
            body.addView(rowCard)
        }

        val sheet = buildSheetFrame(
            ctx = ctx,
            theme = theme,
            title = title,
            showProductMark = showProductMark,
            onClose = { dlg.dismiss() },
            body = body,
            footer = null,
        )
        presentKeyrookSheet(dlg, sheet)
    }

    fun showConfirmDialog(
        ctx: Context,
        theme: TerminalTheme,
        accentHex: String,
        title: String,
        message: String,
        confirmLabel: String,
        destructive: Boolean = false,
        neutralLabel: String? = null,
        onNeutral: (() -> Unit)? = null,
        onCancel: (() -> Unit)? = null,
        onConfirm: () -> Unit,
    ) {
        val dlg = createKeyrookDialog(ctx)
        var resolved = false
        val accent = Themes.resolveAccent(theme, accentHex)
        val body = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(ctx, 16), dp(ctx, 8), dp(ctx, 16), dp(ctx, 12))
            addView(bodyText(ctx, theme, message))
        }
        val footer = footerRow(ctx, theme).apply {
            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.cancel), filled = false) {
                if (!resolved) {
                    resolved = true
                    dlg.dismiss()
                    onCancel?.invoke()
                }
            }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8) })

            if (neutralLabel != null && onNeutral != null) {
                addView(pillButton(ctx, theme, accent, neutralLabel, filled = false) {
                    if (!resolved) {
                        resolved = true
                        dlg.dismiss()
                        onNeutral()
                    }
                }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8) })
            }

            val confirmBg = if (destructive) KeyrookTokens.DANGER_FILL else accent
            addView(pillButton(ctx, theme, confirmBg, confirmLabel, filled = true) {
                if (!resolved) {
                    resolved = true
                    dlg.dismiss()
                    onConfirm()
                }
            })
        }
        val sheet = buildSheetFrame(
            ctx = ctx,
            theme = theme,
            title = title,
            titleColor = if (destructive) KeyrookTokens.dangerText(theme.isLight) else theme.fg,
            onClose = {
                if (!resolved) {
                    resolved = true
                    dlg.dismiss()
                    onCancel?.invoke()
                }
            },
            body = body,
            footer = footer,
        )
        dlg.setOnCancelListener {
            if (!resolved) {
                resolved = true
                onCancel?.invoke()
            }
        }
        presentKeyrookSheet(dlg, sheet)
    }

    data class SshPrefill(
        val target: String = "",
        val port: Int = 22,
        val proxyJump: String = "",
        val keyName: String = "",
    )

    fun showSshHostsDialog(
        ctx: Context,
        theme: TerminalTheme,
        accentHex: String,
        vault: VaultStore,
        prefill: SshPrefill? = null,
        onHostsChanged: () -> Unit = {},
        onConnectProfile: (profile: SshHostProfile, password: String, jumpPassword: String) -> Unit,
        onManageKeys: () -> Unit,
        onImportConfig: () -> Unit = {},
        onManageKnownHosts: () -> Unit = {},
    ) {
        val hosts = vault.loadHosts().toMutableList()
        val keys = vault.loadKeys()
        val accent = Themes.resolveAccent(theme, accentHex)
        val dlg = createKeyrookDialog(ctx)

        val body = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(ctx, 16), dp(ctx, 8), dp(ctx, 16), dp(ctx, 12))
        }

        // Action row for Import ~/.ssh/config + Trusted Hosts (known_hosts)
        val utilRow = row(ctx).apply {
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(ctx, 8) }
            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.ssh_import_btn), filled = false, compact = true) {
                dlg.dismiss()
                onImportConfig()
            }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8) })
            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.known_hosts_title), filled = false, compact = true) {
                dlg.dismiss()
                onManageKnownHosts()
            })
        }
        body.addView(utilRow)

        var currentFilter = ""
        val filterEt = input(ctx, theme, ctx.getString(R.string.ssh_hosts_filter_hint)).apply {
            isSingleLine = true
            visibility = if (hosts.size >= 3) View.VISIBLE else View.GONE
        }
        body.addView(filterEt)

        // Saved hosts list
        val listBox = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, dp(ctx, 4), 0, dp(ctx, 8))
        }

        fun rebuildHostList() {
            listBox.removeAllViews()
            filterEt.visibility = if (hosts.size >= 3 || currentFilter.isNotEmpty()) View.VISIBLE else View.GONE
            if (hosts.isEmpty()) {
                listBox.addView(mutedText(ctx, theme, ctx.getString(R.string.ssh_hosts_empty)))
            } else {
                val q = currentFilter.trim().lowercase(Locale.ROOT)
                val filtered = if (q.isEmpty()) {
                    hosts
                } else {
                    hosts.filter { h ->
                        h.label.lowercase(Locale.ROOT).contains(q) ||
                            h.host.lowercase(Locale.ROOT).contains(q) ||
                            h.user.lowercase(Locale.ROOT).contains(q) ||
                            h.proxyJump.lowercase(Locale.ROOT).contains(q) ||
                            h.port.toString().contains(q)
                    }
                }
                if (filtered.isEmpty()) {
                    listBox.addView(mutedText(ctx, theme, ctx.getString(R.string.ssh_hosts_no_match)))
                    return
                }
                for (h in filtered) {
                    val hostColor = parseColor(h.colorHex, accent)
                    val card = LinearLayout(ctx).apply {
                        orientation = LinearLayout.HORIZONTAL
                        gravity = Gravity.CENTER_VERTICAL
                        minimumHeight = dp(ctx, 56)
                        setPadding(dp(ctx, 12), dp(ctx, 10), dp(ctx, 4), dp(ctx, 10))
                        background = cardBg(ctx, theme, theme.border, KeyrookTokens.RADIUS_CARD_DP)
                        layoutParams = LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.MATCH_PARENT,
                            LinearLayout.LayoutParams.WRAP_CONTENT
                        ).apply { bottomMargin = dp(ctx, 8) }
                    }
                    val dot = View(ctx).apply {
                        background = GradientDrawable().apply {
                            shape = GradientDrawable.OVAL
                            setColor(hostColor)
                        }
                        layoutParams = LinearLayout.LayoutParams(dp(ctx, 10), dp(ctx, 10)).apply {
                            marginEnd = dp(ctx, 12)
                        }
                    }
                    val displayName = h.label.ifBlank { "${h.user}@${h.host}" }
                    val info = LinearLayout(ctx).apply {
                        orientation = LinearLayout.VERTICAL
                        layoutParams = weight1()
                        addView(TextView(ctx).apply {
                            text = displayName
                            setTextColor(theme.fg)
                            textSize = 15f
                            setTypeface(null, Typeface.BOLD)
                            maxLines = 1
                            ellipsize = TextUtils.TruncateAt.END
                        })
                        val keyTag = keys.firstOrNull { it.id == h.keyId }?.name?.let { " · $it" } ?: ""
                        val jumpTag = if (h.proxyJump.isNotBlank()) " · ↷ ${h.proxyJump}" else ""
                        val tunTag = if (h.tunnels.isNotEmpty()) " · ⇄ ${h.tunnels.size}" else ""
                        addView(TextView(ctx).apply {
                            text = "${h.user}@${h.host}:${h.port}$keyTag$jumpTag$tunTag"
                            setTextColor(theme.muted)
                            textSize = 12f
                            typeface = Typeface.MONOSPACE
                            textDirection = View.TEXT_DIRECTION_LTR
                            maxLines = 1
                            ellipsize = TextUtils.TruncateAt.END
                        })
                    }
                    val editBtn = iconButton(
                        ctx = ctx,
                        iconRes = R.drawable.ic_kr_edit,
                        tint = theme.fg,
                        contentDesc = ctx.getString(R.string.edit),
                    ) {
                        showEditSshHostDialog(ctx, theme, accentHex, vault, h) { updated ->
                            val idx = hosts.indexOfFirst { it.id == updated.id }
                            if (idx >= 0) {
                                hosts[idx] = updated
                                vault.saveHosts(hosts)
                                onHostsChanged()
                                rebuildHostList()
                            }
                        }
                    }
                    val delBtn = iconButton(
                        ctx = ctx,
                        iconRes = R.drawable.ic_kr_trash,
                        tint = KeyrookTokens.dangerText(theme.isLight),
                        contentDesc = ctx.getString(R.string.delete),
                    ) {
                        showConfirmDialog(
                            ctx = ctx,
                            theme = theme,
                            accentHex = accentHex,
                            title = ctx.getString(R.string.delete_host_title),
                            message = ctx.getString(R.string.delete_host_msg, displayName),
                            confirmLabel = ctx.getString(R.string.delete),
                            destructive = true,
                        ) {
                            hosts.removeAll { it.id == h.id }
                            vault.saveHosts(hosts)
                            onHostsChanged()
                            rebuildHostList()
                        }
                    }
                    card.addView(dot)
                    card.addView(info)
                    card.addView(editBtn)
                    card.addView(delBtn)
                    card.setOnClickListener {
                        dlg.dismiss()
                        val needsTargetPw = h.keyId.isEmpty()
                        val needsJumpPw = h.proxyJump.isNotBlank() &&
                            (h.jumpAuthPassword || (h.jumpKeyId.isEmpty() && h.keyId.isEmpty()))
                        if (!needsTargetPw && !needsJumpPw) {
                            onConnectProfile(h, "", "")
                        } else {
                            showPasswordPrompt(
                                ctx = ctx,
                                theme = theme,
                                accentHex = accentHex,
                                target = "${h.user}@${h.host}",
                                showTargetPassword = needsTargetPw,
                                showJumpPassword = needsJumpPw,
                            ) { pw, jumpPw ->
                                onConnectProfile(h, pw, jumpPw)
                            }
                        }
                    }
                    listBox.addView(card)
                }
            }
        }
        rebuildHostList()
        filterEt.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                currentFilter = s?.toString().orEmpty()
                rebuildHostList()
            }
            override fun afterTextChanged(s: Editable?) {}
        })
        body.addView(listBox)

        // Quick Connect / Add Server form
        body.addView(sectionLabel(ctx, theme, ctx.getString(R.string.ssh_quick_connect_section)))
        val labelEt = input(ctx, theme, ctx.getString(R.string.ssh_label_hint))
        val targetEt = input(ctx, theme, ctx.getString(R.string.ssh_target_hint), ltr = true).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        }
        val portEt = input(ctx, theme, ctx.getString(R.string.ssh_port_hint), ltr = true).apply {
            inputType = InputType.TYPE_CLASS_NUMBER
            setText("22")
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 0.35f).apply {
                marginEnd = dp(ctx, 8)
                bottomMargin = dp(ctx, 8)
            }
        }
        val jumpEt = input(ctx, theme, ctx.getString(R.string.ssh_jump_hint), ltr = true).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 0.65f).apply {
                bottomMargin = dp(ctx, 8)
            }
        }
        val portRow = row(ctx).apply {
            addView(portEt)
            addView(jumpEt)
        }
        val pwEt = input(ctx, theme, ctx.getString(R.string.ssh_password_hint), ltr = true).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            imeOptions = EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        }

        val keyLabels = listOf(ctx.getString(R.string.ssh_auth_password)) +
            keys.map { ctx.getString(R.string.ssh_auth_key_fmt, it.name, it.keyType) }
        val keySpinner = makeThemedSpinner(ctx, theme, keyLabels)

        // Jump Host Auth section (shown automatically when ProxyJump is filled)
        val jumpKeyLabels = listOf(
            ctx.getString(R.string.ssh_jump_key_same),
            ctx.getString(R.string.ssh_jump_key_password),
        ) + keys.map { ctx.getString(R.string.ssh_auth_key_fmt, it.name, it.keyType) }
        val jumpKeySpinner = makeThemedSpinner(ctx, theme, jumpKeyLabels)
        val jumpPwEt = input(ctx, theme, ctx.getString(R.string.ssh_jump_password_hint), ltr = true).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            imeOptions = EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        }
        val jumpAuthBox = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            addView(sectionLabel(ctx, theme, ctx.getString(R.string.ssh_jump_section)))
            addView(jumpKeySpinner)
            addView(jumpPwEt)
        }
        jumpEt.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                jumpAuthBox.visibility = if (s?.toString()?.trim().orEmpty().isNotEmpty()) View.VISIBLE else View.GONE
            }
            override fun afterTextChanged(s: Editable?) {}
        })

        if (prefill != null) {
            if (prefill.target.isNotBlank()) targetEt.setText(prefill.target)
            if (prefill.port in 1..65535) portEt.setText(prefill.port.toString())
            if (prefill.proxyJump.isNotBlank()) {
                jumpEt.setText(prefill.proxyJump)
                jumpAuthBox.visibility = View.VISIBLE
            }
            if (prefill.keyName.isNotBlank()) {
                val matchedIdx = keys.indexOfFirst { it.name.equals(prefill.keyName, ignoreCase = true) }
                if (matchedIdx >= 0) {
                    keySpinner.setSelection(matchedIdx + 1)
                }
            }
            if (prefill.target.isNotBlank() && keySpinner.selectedItemPosition == 0) {
                pwEt.requestFocus()
            } else if (prefill.target.isBlank()) {
                targetEt.requestFocus()
            }
        }

        val saveCheck = CheckBox(ctx).apply {
            text = ctx.getString(R.string.ssh_pin_server)
            setTextColor(theme.fg)
            textSize = 14f
            minimumHeight = dp(ctx, 48)
            isChecked = true
        }

        body.addView(labelEt)
        body.addView(targetEt)
        body.addView(portRow)
        body.addView(keySpinner)
        body.addView(pwEt)
        body.addView(jumpAuthBox)
        body.addView(saveCheck)

        // Fixed footer with primary actions
        val footer = footerRow(ctx, theme).apply {
            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.cancel), filled = false) {
                dlg.dismiss()
            }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8) })

            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.connect_ssh), filled = true) {
                val parsed = parseSshTarget(targetEt.text.toString())
                if (parsed == null) {
                    Toast.makeText(ctx, ctx.getString(R.string.ssh_enter_target), Toast.LENGTH_SHORT).show()
                    return@pillButton
                }
                val (user, host) = parsed
                val port = (portEt.text.toString().toIntOrNull() ?: 22).coerceIn(1, 65535)
                val jump = jumpEt.text.toString().trim()
                val selectedKeyId = if (keySpinner.selectedItemPosition > 0) {
                    keys[keySpinner.selectedItemPosition - 1].id
                } else {
                    ""
                }
                val selectedJumpKeyId = if (jump.isNotEmpty() && jumpKeySpinner.selectedItemPosition >= 2) {
                    keys[jumpKeySpinner.selectedItemPosition - 2].id
                } else {
                    ""
                }
                val jumpPwVal = if (jump.isNotEmpty()) jumpPwEt.text.toString() else ""
                val jumpUsePw = jump.isNotEmpty() &&
                    (jumpKeySpinner.selectedItemPosition == 1 || (selectedJumpKeyId.isEmpty() && jumpPwVal.isNotEmpty()))
                val profile = SshHostProfile(
                    label = labelEt.text.toString().trim().ifEmpty { "$user@$host" },
                    host = host,
                    port = port,
                    user = user,
                    keyId = selectedKeyId,
                    proxyJump = jump,
                    jumpKeyId = selectedJumpKeyId,
                    jumpAuthPassword = jumpUsePw,
                    colorHex = accentHex.ifBlank { "#3465CE" },
                )
                if (saveCheck.isChecked) {
                    hosts.add(0, profile)
                    vault.saveHosts(hosts)
                    onHostsChanged()
                }
                dlg.dismiss()
                onConnectProfile(profile, pwEt.text.toString(), jumpPwVal)
            })
        }

        val keysBtn = pillButton(
            ctx = ctx,
            theme = theme,
            accent = accent,
            label = ctx.getString(R.string.ssh_keys_count, keys.size),
            filled = false,
            compact = true,
        ) {
            dlg.dismiss()
            onManageKeys()
        }

        val sheet = buildSheetFrame(
            ctx = ctx,
            theme = theme,
            title = ctx.getString(R.string.ssh_hosts),
            headerTrailing = keysBtn,
            onClose = { dlg.dismiss() },
            body = body,
            footer = footer,
        )
        presentKeyrookSheet(dlg, sheet)
    }

    private fun showEditSshHostDialog(
        ctx: Context,
        theme: TerminalTheme,
        accentHex: String,
        vault: VaultStore,
        existing: SshHostProfile,
        onSaved: (SshHostProfile) -> Unit,
    ) {
        val keys = vault.loadKeys()
        val accent = Themes.resolveAccent(theme, accentHex)
        val dlg = createKeyrookDialog(ctx)

        val body = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(ctx, 16), dp(ctx, 8), dp(ctx, 16), dp(ctx, 12))
        }
        val labelEt = input(ctx, theme, ctx.getString(R.string.ssh_label_hint)).apply {
            setText(existing.label)
        }
        val hostDisplay = if (existing.host.contains(':')) "[${existing.host}]" else existing.host
        val targetEt = input(ctx, theme, ctx.getString(R.string.ssh_target_hint), ltr = true).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            setText("${existing.user}@$hostDisplay")
        }
        val portEt = input(ctx, theme, ctx.getString(R.string.ssh_port_hint), ltr = true).apply {
            inputType = InputType.TYPE_CLASS_NUMBER
            setText(existing.port.toString())
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 0.35f).apply {
                marginEnd = dp(ctx, 8)
                bottomMargin = dp(ctx, 8)
            }
        }
        val jumpEt = input(ctx, theme, ctx.getString(R.string.ssh_jump_hint), ltr = true).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            setText(existing.proxyJump)
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 0.65f).apply {
                bottomMargin = dp(ctx, 8)
            }
        }
        val portRow = row(ctx).apply {
            addView(portEt)
            addView(jumpEt)
        }
        val keyLabels = listOf(ctx.getString(R.string.ssh_auth_password)) +
            keys.map { ctx.getString(R.string.ssh_auth_key_fmt, it.name, it.keyType) }
        val keySpinner = makeThemedSpinner(ctx, theme, keyLabels).apply {
            val idx = keys.indexOfFirst { it.id == existing.keyId }
            if (idx >= 0) setSelection(idx + 1)
        }

        val jumpKeyLabels = listOf(
            ctx.getString(R.string.ssh_jump_key_same),
            ctx.getString(R.string.ssh_jump_key_password),
        ) + keys.map { ctx.getString(R.string.ssh_auth_key_fmt, it.name, it.keyType) }
        val jumpKeySpinner = makeThemedSpinner(ctx, theme, jumpKeyLabels).apply {
            val idx = keys.indexOfFirst { it.id == existing.jumpKeyId }
            when {
                idx >= 0 -> setSelection(idx + 2)
                existing.jumpAuthPassword -> setSelection(1)
                else -> setSelection(0)
            }
        }
        val jumpKeyBox = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            visibility = if (existing.proxyJump.isNotBlank()) View.VISIBLE else View.GONE
            addView(sectionLabel(ctx, theme, ctx.getString(R.string.ssh_jump_section)))
            addView(jumpKeySpinner)
        }
        jumpEt.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                jumpKeyBox.visibility = if (s?.toString()?.trim().orEmpty().isNotEmpty()) View.VISIBLE else View.GONE
            }
            override fun afterTextChanged(s: Editable?) {}
        })

        body.addView(labelEt)
        body.addView(targetEt)
        body.addView(portRow)
        body.addView(keySpinner)
        body.addView(jumpKeyBox)

        val footer = footerRow(ctx, theme).apply {
            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.cancel), filled = false) {
                dlg.dismiss()
            }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8) })
            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.save), filled = true) {
                val parsed = parseSshTarget(targetEt.text.toString())
                if (parsed == null) {
                    Toast.makeText(ctx, ctx.getString(R.string.ssh_enter_target), Toast.LENGTH_SHORT).show()
                    return@pillButton
                }
                val (user, host) = parsed
                val port = (portEt.text.toString().toIntOrNull() ?: 22).coerceIn(1, 65535)
                val jump = jumpEt.text.toString().trim()
                val selectedKeyId = if (keySpinner.selectedItemPosition > 0) {
                    keys[keySpinner.selectedItemPosition - 1].id
                } else {
                    ""
                }
                val selectedJumpKeyId = if (jump.isNotEmpty() && jumpKeySpinner.selectedItemPosition >= 2) {
                    keys[jumpKeySpinner.selectedItemPosition - 2].id
                } else {
                    ""
                }
                val jumpUsePw = jump.isNotEmpty() && jumpKeySpinner.selectedItemPosition == 1
                dlg.dismiss()
                onSaved(
                    existing.copy(
                        label = labelEt.text.toString().trim().ifEmpty { "$user@$host" },
                        host = host,
                        port = port,
                        user = user,
                        keyId = selectedKeyId,
                        proxyJump = jump,
                        jumpKeyId = selectedJumpKeyId,
                        jumpAuthPassword = jumpUsePw,
                    )
                )
            })
        }

        val sheet = buildSheetFrame(
            ctx = ctx,
            theme = theme,
            title = ctx.getString(R.string.edit_host_title),
            onClose = { dlg.dismiss() },
            body = body,
            footer = footer,
        )
        presentKeyrookSheet(dlg, sheet)
    }

    fun showPasswordPrompt(
        ctx: Context,
        theme: TerminalTheme,
        accentHex: String,
        target: String,
        showTargetPassword: Boolean = true,
        showJumpPassword: Boolean = false,
        onSubmit: (password: String, jumpPassword: String) -> Unit,
    ) {
        val accent = Themes.resolveAccent(theme, accentHex)
        val dlg = createKeyrookDialog(ctx)
        val body = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(ctx, 16), dp(ctx, 8), dp(ctx, 16), dp(ctx, 12))
            addView(mutedText(ctx, theme, ctx.getString(R.string.ssh_password_for, target)).apply {
                setPadding(0, 0, 0, dp(ctx, 10))
            })
        }
        var pw: EditText? = null
        if (showTargetPassword) {
            pw = input(ctx, theme, ctx.getString(R.string.ssh_password_field_hint), ltr = true).apply {
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
                imeOptions = EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
            }
            body.addView(pw)
        }
        var jumpPw: EditText? = null
        if (showJumpPassword) {
            jumpPw = input(ctx, theme, ctx.getString(R.string.ssh_jump_password_hint), ltr = true).apply {
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
                imeOptions = EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
            }
            body.addView(jumpPw)
        }

        val footer = footerRow(ctx, theme).apply {
            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.cancel), filled = false) {
                dlg.dismiss()
            }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8) })
            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.connect), filled = true) {
                dlg.dismiss()
                onSubmit(pw?.text?.toString().orEmpty(), jumpPw?.text?.toString().orEmpty())
            })
        }
        val sheet = buildSheetFrame(
            ctx = ctx,
            theme = theme,
            title = ctx.getString(R.string.ssh_password_title),
            onClose = { dlg.dismiss() },
            body = body,
            footer = footer,
        )
        presentKeyrookSheet(dlg, sheet)
    }

    fun showPassphrasePrompt(
        ctx: Context,
        theme: TerminalTheme,
        accentHex: String,
        keyName: String,
        onSubmit: (passphrase: String) -> Unit,
        onCancel: () -> Unit = {},
    ) {
        val accent = Themes.resolveAccent(theme, accentHex)
        val dlg = createKeyrookDialog(ctx)
        var resolved = false
        val body = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(ctx, 16), dp(ctx, 8), dp(ctx, 16), dp(ctx, 12))
            addView(mutedText(ctx, theme, ctx.getString(R.string.ssh_passphrase_for, keyName)).apply {
                setPadding(0, 0, 0, dp(ctx, 10))
            })
        }
        val passEt = input(ctx, theme, ctx.getString(R.string.ssh_passphrase_field_hint), ltr = true).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            imeOptions = EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        }
        body.addView(passEt)

        val footer = footerRow(ctx, theme).apply {
            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.cancel), filled = false) {
                resolved = true
                dlg.dismiss()
                onCancel()
            }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8) })
            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.connect), filled = true) {
                resolved = true
                val value = passEt.text.toString()
                passEt.setText("")
                dlg.dismiss()
                onSubmit(value)
            })
        }
        val sheet = buildSheetFrame(
            ctx = ctx,
            theme = theme,
            title = ctx.getString(R.string.ssh_passphrase_title),
            onClose = {
                if (!resolved) {
                    resolved = true
                    dlg.dismiss()
                    onCancel()
                }
            },
            body = body,
            footer = footer,
        )
        dlg.setOnCancelListener {
            if (!resolved) {
                resolved = true
                onCancel()
            }
        }
        presentKeyrookSheet(dlg, sheet)
    }

    fun showSshChallengeDialog(
        ctx: Context,
        theme: TerminalTheme,
        accentHex: String,
        prompt: AuthPromptData,
        onSubmit: (answers: List<String>) -> Unit,
        onCancel: () -> Unit,
    ) {
        val accent = Themes.resolveAccent(theme, accentHex)
        val dlg = createKeyrookDialog(ctx)
        var resolved = false

        val body = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(ctx, 16), dp(ctx, 8), dp(ctx, 16), dp(ctx, 12))
        }
        // Display the client-verified endpoint separately from server-supplied challenge text
        // so a ProxyJump bastion cannot spoof the destination server's identity.
        if (prompt.host.isNotBlank()) {
            body.addView(TextView(ctx).apply {
                text = prompt.host
                setTextColor(theme.fg)
                textSize = 13f
                typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
                textDirection = View.TEXT_DIRECTION_LTR
                setPadding(dp(ctx, 12), dp(ctx, 8), dp(ctx, 12), dp(ctx, 8))
                background = cardBg(ctx, theme, accent, KeyrookTokens.RADIUS_CONTROL_DP)
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply { bottomMargin = dp(ctx, 10) }
            })
        }
        if (prompt.name.isNotBlank()) {
            body.addView(bodyText(ctx, theme, prompt.name).apply {
                setTypeface(null, Typeface.BOLD)
                setPadding(0, 0, 0, dp(ctx, 6))
            })
        }
        if (prompt.instruction.isNotBlank()) {
            body.addView(mutedText(ctx, theme, prompt.instruction).apply {
                setPadding(0, 0, 0, dp(ctx, 10))
            })
        }
        val fields = mutableListOf<EditText>()
        for (q in prompt.questions) {
            if (q.prompt.isNotBlank()) {
                body.addView(sectionLabel(ctx, theme, q.prompt.trim()))
            }
            val et = input(ctx, theme, q.prompt.trim().ifEmpty { ctx.getString(R.string.ssh_password_field_hint) }, ltr = true).apply {
                inputType = if (q.echo) {
                    InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
                } else {
                    InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
                }
                imeOptions = EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
            }
            fields.add(et)
            body.addView(et)
        }

        val footer = footerRow(ctx, theme).apply {
            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.cancel), filled = false) {
                resolved = true
                dlg.dismiss()
                onCancel()
            }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8) })
            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.submit), filled = true) {
                resolved = true
                val answers = fields.map { it.text.toString() }
                for (f in fields) f.setText("")
                dlg.dismiss()
                onSubmit(answers)
            })
        }
        val sheet = buildSheetFrame(
            ctx = ctx,
            theme = theme,
            title = ctx.getString(R.string.ssh_challenge_title),
            onClose = {
                if (!resolved) {
                    resolved = true
                    dlg.dismiss()
                    onCancel()
                }
            },
            body = body,
            footer = footer,
        )
        dlg.setOnCancelListener {
            if (!resolved) {
                resolved = true
                onCancel()
            }
        }
        presentKeyrookSheet(dlg, sheet)
    }

    fun showCopyTextDialog(
        ctx: Context,
        theme: TerminalTheme,
        accentHex: String,
        text: String,
    ) {
        val accent = Themes.resolveAccent(theme, accentHex)
        val dlg = createKeyrookDialog(ctx)
        val body = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(ctx, 16), dp(ctx, 10), dp(ctx, 16), dp(ctx, 12))
        }
        body.addView(TextView(ctx).apply {
            this.text = text
            setTextColor(theme.fg)
            textSize = 12.5f
            typeface = Typeface.MONOSPACE
            textDirection = View.TEXT_DIRECTION_LTR
            setTextIsSelectable(true)
            setPadding(dp(ctx, 12), dp(ctx, 12), dp(ctx, 12), dp(ctx, 12))
            background = cardBg(ctx, theme, theme.border, KeyrookTokens.RADIUS_CARD_DP)
        })
        val footer = footerRow(ctx, theme).apply {
            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.done), filled = false) {
                dlg.dismiss()
            }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8) })
            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.copy_all), filled = true) {
                val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("ShellZero", text))
                Toast.makeText(ctx, ctx.getString(R.string.copied_text), Toast.LENGTH_SHORT).show()
                dlg.dismiss()
            })
        }
        val sheet = buildSheetFrame(
            ctx = ctx,
            theme = theme,
            title = ctx.getString(R.string.copy_text_title),
            onClose = { dlg.dismiss() },
            body = body,
            footer = footer,
        )
        presentKeyrookSheet(dlg, sheet)
    }

    fun showSshKeysDialog(
        ctx: Context,
        theme: TerminalTheme,
        accentHex: String,
        vault: VaultStore,
        onGenerateEd25519: (name: String) -> Unit,
        onImportPem: (name: String, pem: String, passphrase: String) -> Unit,
        onPickPemFile: ((onLoaded: (fileName: String, content: String) -> Unit) -> Unit)? = null,
        onKeyDeleted: ((deletedKeyId: String) -> Unit)? = null,
    ) {
        val accent = Themes.resolveAccent(theme, accentHex)
        val keys = vault.loadKeys().toMutableList()
        val dlg = createKeyrookDialog(ctx)

        val body = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(ctx, 16), dp(ctx, 8), dp(ctx, 16), dp(ctx, 12))
            addView(mutedText(ctx, theme, ctx.getString(R.string.ssh_keys_desc)))
        }

        val listBox = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, dp(ctx, 10), 0, dp(ctx, 8))
        }

        fun rebuild() {
            listBox.removeAllViews()
            if (keys.isEmpty()) {
                listBox.addView(mutedText(ctx, theme, ctx.getString(R.string.ssh_keys_empty)))
            } else {
                for (k in keys) {
                    val card = LinearLayout(ctx).apply {
                        orientation = LinearLayout.VERTICAL
                        setPadding(dp(ctx, 12), dp(ctx, 12), dp(ctx, 12), dp(ctx, 10))
                        background = cardBg(ctx, theme, theme.border, KeyrookTokens.RADIUS_CARD_DP)
                        layoutParams = LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.MATCH_PARENT,
                            LinearLayout.LayoutParams.WRAP_CONTENT
                        ).apply { bottomMargin = dp(ctx, 8) }
                    }
                    val badge = if (k.encrypted) " · ${ctx.getString(R.string.key_encrypted_badge)}" else ""
                    card.addView(TextView(ctx).apply {
                        text = "${k.name} (${k.keyType})$badge"
                        setTextColor(theme.fg)
                        textSize = 15f
                        setTypeface(null, Typeface.BOLD)
                    })
                    card.addView(TextView(ctx).apply {
                        text = k.fingerprint
                        setTextColor(theme.muted)
                        textSize = 12f
                        typeface = Typeface.MONOSPACE
                        textDirection = View.TEXT_DIRECTION_LTR
                        setTextIsSelectable(true)
                        setPadding(0, dp(ctx, 2), 0, 0)
                    })
                    val actions = row(ctx).apply {
                        gravity = Gravity.CENTER_VERTICAL
                        setPadding(0, dp(ctx, 10), 0, 0)
                        if (k.publicKey.isNotBlank()) {
                            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.copy_public_key), filled = true) {
                                val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                cm.setPrimaryClip(ClipData.newPlainText("SSH Public Key", k.publicKey))
                                Toast.makeText(ctx, ctx.getString(R.string.copied_public_key), Toast.LENGTH_LONG).show()
                            }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8) })
                        }
                        addView(pillButton(
                            ctx = ctx,
                            theme = theme,
                            accent = KeyrookTokens.dangerText(theme.isLight),
                            label = ctx.getString(R.string.delete),
                            filled = false,
                            tintedOutline = true,
                        ) {
                            val currentHosts = vault.loadHosts()
                            val refCount = currentHosts.count { it.keyId == k.id || it.jumpKeyId == k.id }
                            val msg = if (refCount > 0) {
                                ctx.getString(R.string.delete_key_in_use_msg, k.name, refCount)
                            } else {
                                ctx.getString(R.string.delete_key_msg, k.name)
                            }
                            showConfirmDialog(
                                ctx = ctx,
                                theme = theme,
                                accentHex = accentHex,
                                title = ctx.getString(R.string.delete_key_title),
                                message = msg,
                                confirmLabel = ctx.getString(R.string.delete),
                                destructive = true,
                            ) {
                                keys.removeAll { it.id == k.id }
                                vault.saveKeys(keys)
                                if (refCount > 0) {
                                    val updatedHosts = currentHosts.map { host ->
                                        host.copy(
                                            keyId = if (host.keyId == k.id) "" else host.keyId,
                                            jumpKeyId = if (host.jumpKeyId == k.id) "" else host.jumpKeyId,
                                        )
                                    }
                                    vault.saveHosts(updatedHosts)
                                }
                                onKeyDeleted?.invoke(k.id)
                                rebuild()
                            }
                        })
                    }
                    card.addView(actions)
                    listBox.addView(card)
                }
            }
        }
        rebuild()
        body.addView(listBox)

        val nameEt = input(ctx, theme, ctx.getString(R.string.key_name_hint))
        body.addView(nameEt)

        val footer = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(theme.bar)
            setPadding(dp(ctx, 16), dp(ctx, 10), dp(ctx, 16), dp(ctx, 14))
            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.generate_ed25519), filled = true) {
                val n = nameEt.text.toString().trim().ifEmpty { "shellzero-ed25519" }
                dlg.dismiss()
                onGenerateEd25519(n)
            }.apply {
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    dp(ctx, 48)
                ).apply { bottomMargin = dp(ctx, 8) }
            })
            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.import_key), filled = false) {
                dlg.dismiss()
                showImportPemDialog(ctx, theme, accentHex, onImportPem, onPickPemFile)
            }.apply {
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    dp(ctx, 48)
                )
            })
        }

        val sheet = buildSheetFrame(
            ctx = ctx,
            theme = theme,
            title = ctx.getString(R.string.ssh_keys),
            onClose = { dlg.dismiss() },
            body = body,
            footer = footer,
        )
        presentKeyrookSheet(dlg, sheet)
    }

    private fun showImportPemDialog(
        ctx: Context,
        theme: TerminalTheme,
        accentHex: String,
        onImportPem: (name: String, pem: String, passphrase: String) -> Unit,
        onPickPemFile: ((onLoaded: (fileName: String, content: String) -> Unit) -> Unit)? = null,
    ) {
        val accent = Themes.resolveAccent(theme, accentHex)
        val dlg = createKeyrookDialog(ctx)
        val body = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(ctx, 16), dp(ctx, 8), dp(ctx, 16), dp(ctx, 12))
        }
        val nameEt = input(ctx, theme, ctx.getString(R.string.import_key_name_hint))
        val pemEt = input(ctx, theme, ctx.getString(R.string.import_key_pem_hint), ltr = true).apply {
            minLines = 5
            maxLines = 8
            gravity = Gravity.TOP or Gravity.START
            typeface = Typeface.MONOSPACE
            textSize = 12f
            inputType = InputType.TYPE_CLASS_TEXT or
                InputType.TYPE_TEXT_FLAG_MULTI_LINE or
                InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            imeOptions = EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        }
        val passEt = input(ctx, theme, ctx.getString(R.string.import_key_passphrase_hint), ltr = true).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            imeOptions = EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        }
        if (onPickPemFile != null) {
            body.addView(pillButton(ctx, theme, accent, ctx.getString(R.string.choose_key_file), filled = false) {
                onPickPemFile { fileName, content ->
                    if (nameEt.text.toString().isBlank() && fileName.isNotBlank()) {
                        nameEt.setText(fileName.substringBeforeLast('.').ifBlank { fileName })
                    }
                    pemEt.setText(content)
                }
            }.apply {
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    dp(ctx, 48)
                ).apply { bottomMargin = dp(ctx, 8) }
            })
        }
        body.addView(nameEt)
        body.addView(pemEt)
        body.addView(passEt)

        val footer = footerRow(ctx, theme).apply {
            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.cancel), filled = false) {
                dlg.dismiss()
            }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8) })
            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.encrypt_and_save), filled = true) {
                val pem = pemEt.text.toString().trim()
                if (!pem.contains("PRIVATE KEY")) {
                    Toast.makeText(ctx, ctx.getString(R.string.invalid_pem_toast), Toast.LENGTH_SHORT).show()
                    return@pillButton
                }
                val name = nameEt.text.toString().trim().ifEmpty { "imported-key" }
                val passphrase = passEt.text.toString()
                pemEt.setText("")
                passEt.setText("")
                dlg.dismiss()
                onImportPem(name, pem, passphrase)
            })
        }
        val sheet = buildSheetFrame(
            ctx = ctx,
            theme = theme,
            title = ctx.getString(R.string.import_key_title),
            onClose = { dlg.dismiss() },
            body = body,
            footer = footer,
        )
        presentKeyrookSheet(dlg, sheet)
    }

    private fun parseSshTarget(raw: String): Pair<String, String>? {
        val trimmed = raw.trim()
        val at = trimmed.lastIndexOf('@')
        if (at <= 0 || at == trimmed.lastIndex) return null
        val user = trimmed.substring(0, at).trim()
        val host = trimmed.substring(at + 1).trim().removePrefix("[").removeSuffix("]")
        if (user.isEmpty() || host.isEmpty()) return null
        return user to host
    }

    private fun makeThemedSpinner(ctx: Context, theme: TerminalTheme, items: List<String>): Spinner =
        Spinner(ctx).apply {
            adapter = themedSpinnerAdapter(ctx, theme, items)
            background = GradientDrawable().apply {
                cornerRadius = dp(ctx, KeyrookTokens.RADIUS_CONTROL_DP).toFloat()
                setColor(theme.bg)
                setStroke(dp(ctx, 1), theme.border)
            }
            minimumHeight = dp(ctx, 48)
            setPadding(dp(ctx, 8), dp(ctx, 4), dp(ctx, 8), dp(ctx, 4))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(ctx, 8) }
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
        val dangerRole = KeyrookTokens.dangerText(theme.isLight)
        val accent = if (isChanged) dangerRole else Themes.resolveAccent(theme, accentHex)
        val dlg = createKeyrookDialog(ctx)
        var resolved = false

        val body = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(ctx, 16), dp(ctx, 8), dp(ctx, 16), dp(ctx, 12))
        }
        val desc = if (isChanged) {
            ctx.getString(R.string.host_key_changed_desc, prompt.host)
        } else {
            ctx.getString(R.string.host_key_first_desc, prompt.host)
        }
        body.addView(bodyText(ctx, theme, desc))

        val details = buildString {
            append(ctx.getString(R.string.host_key_details_host, prompt.host)).append('\n')
            if (isChanged && prompt.expectedKey.isNotBlank()) {
                append(ctx.getString(R.string.host_key_details_saved, prompt.expectedKey)).append('\n')
            }
            append(ctx.getString(R.string.host_key_details_server, prompt.keyType)).append('\n')
            append(prompt.fingerprint)
        }
        body.addView(TextView(ctx).apply {
            text = details
            setTextColor(theme.fg)
            textSize = 12f
            typeface = Typeface.MONOSPACE
            textDirection = View.TEXT_DIRECTION_LTR
            setTextIsSelectable(true)
            setPadding(dp(ctx, 12), dp(ctx, 12), dp(ctx, 12), dp(ctx, 12))
            background = cardBg(ctx, theme, accent, KeyrookTokens.RADIUS_CARD_DP)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(ctx, 12) }
        })

        // For changed keys (possible MITM): Cancel is the prominent filled primary action,
        // and Replace Saved Key is a danger-outlined secondary action so accidental taps are safe.
        val footer = footerRow(ctx, theme).apply {
            if (isChanged) {
                addView(pillButton(
                    ctx = ctx,
                    theme = theme,
                    accent = dangerRole,
                    label = ctx.getString(R.string.replace_saved_key),
                    filled = false,
                    tintedOutline = true,
                ) {
                    resolved = true
                    dlg.dismiss()
                    onTrust(true)
                }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8) })

                addView(pillButton(
                    ctx = ctx,
                    theme = theme,
                    accent = Themes.resolveAccent(theme, accentHex),
                    label = ctx.getString(R.string.cancel),
                    filled = true,
                ) {
                    resolved = true
                    dlg.dismiss()
                    onCancel()
                })
            } else {
                addView(pillButton(
                    ctx = ctx,
                    theme = theme,
                    accent = accent,
                    label = ctx.getString(R.string.cancel),
                    filled = false,
                ) {
                    resolved = true
                    dlg.dismiss()
                    onCancel()
                }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8) })

                addView(pillButton(
                    ctx = ctx,
                    theme = theme,
                    accent = KeyrookTokens.SUCCESS_FILL,
                    label = ctx.getString(R.string.trust_and_save),
                    filled = true,
                ) {
                    resolved = true
                    dlg.dismiss()
                    onTrust(false)
                })
            }
        }

        val sheet = buildSheetFrame(
            ctx = ctx,
            theme = theme,
            title = ctx.getString(if (isChanged) R.string.host_key_changed_title else R.string.trust_host_key),
            titleColor = if (isChanged) dangerRole else theme.fg,
            onClose = {
                if (!resolved) {
                    resolved = true
                    dlg.dismiss()
                    onCancel()
                }
            },
            body = body,
            footer = footer,
        )
        dlg.setOnCancelListener {
            if (!resolved) {
                resolved = true
                onCancel()
            }
        }
        presentKeyrookSheet(dlg, sheet)
    }

    fun showSnippetsDialog(
        ctx: Context,
        theme: TerminalTheme,
        accentHex: String,
        vault: VaultStore,
        onExecute: (command: String, runImmediately: Boolean) -> Unit,
    ) {
        val accent = Themes.resolveAccent(theme, accentHex)
        val snippets = vault.loadSnippets().toMutableList()
        val dlg = createKeyrookDialog(ctx)

        val body = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(ctx, 16), dp(ctx, 8), dp(ctx, 16), dp(ctx, 12))
        }
        val searchEt = input(ctx, theme, ctx.getString(R.string.snippets_filter_hint))
        body.addView(searchEt)

        val listBox = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, dp(ctx, 4), 0, dp(ctx, 8))
        }

        fun rebuild(filter: String = "") {
            listBox.removeAllViews()
            val q = filter.trim().lowercase(Locale.ROOT)
            val visible = snippets.filter {
                q.isEmpty() ||
                    it.name.lowercase(Locale.ROOT).contains(q) ||
                    it.command.lowercase(Locale.ROOT).contains(q)
            }
            if (visible.isEmpty()) {
                val msg = if (snippets.isEmpty()) {
                    ctx.getString(R.string.snippets_empty)
                } else {
                    ctx.getString(R.string.snippets_no_match)
                }
                listBox.addView(mutedText(ctx, theme, msg).apply {
                    setPadding(0, dp(ctx, 6), 0, dp(ctx, 8))
                })
                return
            }
            for (s in visible) {
                val card = LinearLayout(ctx).apply {
                    orientation = LinearLayout.VERTICAL
                    setPadding(dp(ctx, 12), dp(ctx, 10), dp(ctx, 10), dp(ctx, 10))
                    background = cardBg(ctx, theme, theme.border, KeyrookTokens.RADIUS_CARD_DP)
                    layoutParams = LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT,
                        LinearLayout.LayoutParams.WRAP_CONTENT
                    ).apply { bottomMargin = dp(ctx, 8) }
                }
                card.addView(TextView(ctx).apply {
                    text = s.name
                    setTextColor(theme.fg)
                    textSize = 15f
                    setTypeface(null, Typeface.BOLD)
                })
                card.addView(TextView(ctx).apply {
                    text = s.command
                    setTextColor(theme.muted)
                    textSize = 12f
                    typeface = Typeface.MONOSPACE
                    textDirection = View.TEXT_DIRECTION_LTR
                    setPadding(0, dp(ctx, 2), 0, 0)
                })
                val actRow = row(ctx).apply {
                    gravity = Gravity.CENTER_VERTICAL
                    setPadding(0, dp(ctx, 8), 0, 0)
                    addView(pillButton(ctx, theme, accent, ctx.getString(R.string.run_cmd), filled = true) {
                        dlg.dismiss()
                        onExecute(s.command, true)
                    }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8) })
                    addView(pillButton(ctx, theme, accent, ctx.getString(R.string.paste_cmd), filled = false) {
                        dlg.dismiss()
                        onExecute(s.command, false)
                    }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8) })
                    addView(View(ctx).apply { layoutParams = weight1() })
                    addView(iconButton(
                        ctx = ctx,
                        iconRes = R.drawable.ic_kr_trash,
                        tint = KeyrookTokens.dangerText(theme.isLight),
                        contentDesc = ctx.getString(R.string.delete),
                    ) {
                        showConfirmDialog(
                            ctx = ctx,
                            theme = theme,
                            accentHex = accentHex,
                            title = ctx.getString(R.string.delete_snippet_title),
                            message = ctx.getString(R.string.delete_snippet_msg, s.name),
                            confirmLabel = ctx.getString(R.string.delete),
                            destructive = true,
                        ) {
                            snippets.removeAll { it.id == s.id }
                            vault.saveSnippets(snippets)
                            rebuild(searchEt.text.toString())
                        }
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
        body.addView(listBox)

        body.addView(sectionLabel(ctx, theme, ctx.getString(R.string.snippets_add_section)))
        val nEt = input(ctx, theme, ctx.getString(R.string.snippet_name_hint))
        val cEt = input(ctx, theme, ctx.getString(R.string.snippet_cmd_hint), ltr = true).apply {
            typeface = Typeface.MONOSPACE
        }
        body.addView(nEt)
        body.addView(cEt)

        val footer = footerRow(ctx, theme).apply {
            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.done), filled = false) {
                dlg.dismiss()
            }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8) })
            addView(pillButton(ctx, theme, accent, ctx.getString(R.string.save_snippet), filled = true) {
                val cmd = cEt.text.toString().trim()
                if (cmd.isEmpty()) return@pillButton
                snippets.add(
                    0,
                    CommandSnippet(name = nEt.text.toString().trim().ifEmpty { cmd.take(24) }, command = cmd)
                )
                vault.saveSnippets(snippets)
                nEt.setText("")
                cEt.setText("")
                rebuild(searchEt.text.toString())
            })
        }

        val sheet = buildSheetFrame(
            ctx = ctx,
            theme = theme,
            title = ctx.getString(R.string.snippets),
            onClose = { dlg.dismiss() },
            body = body,
            footer = footer,
        )
        presentKeyrookSheet(dlg, sheet)
    }

    fun showSettingsDialog(
        ctx: Context,
        current: AppSettings,
        onSettingsChanged: (AppSettings) -> Unit,
        onToggleBiometricLock: (enable: Boolean, onResult: (Boolean) -> Unit) -> Unit,
        onExportLog: () -> Unit,
        onOpenPrivacyPolicy: () -> Unit = {},
        onManageKnownHosts: () -> Unit = {},
    ) {
        var s = current
        val dlg = createKeyrookDialog(ctx)
        val rootHost = FrameLayout(ctx)
        var savedScrollY = 0
        var activeScrollView: ScrollView? = null

        val appVersion = try {
            @Suppress("DEPRECATION")
            ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName ?: "0.2.0"
        } catch (_: Throwable) {
            "0.2.0"
        }

        // Rebuild sheet content IN PLACE on theme/accent/cursor change so there is ZERO
        // dialog dismiss/reopen flicker and scroll position is preserved cleanly.
        fun renderSettingsInPlace() {
            activeScrollView?.let { savedScrollY = it.scrollY }
            val theme = Themes.byId(s.themeId)
            val accent = Themes.resolveAccent(theme, s.accentHex)

            val body = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(ctx, 16), dp(ctx, 8), dp(ctx, 16), dp(ctx, 12))
            }

            // 1. Themes
            body.addView(sectionLabel(ctx, theme, ctx.getString(R.string.settings_theme_section)))
            val themeGrid = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
            Themes.ALL.chunked(2).forEach { pair ->
                val r = row(ctx).apply {
                    layoutParams = LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT,
                        LinearLayout.LayoutParams.WRAP_CONTENT
                    ).apply { bottomMargin = dp(ctx, 8) }
                }
                for (idx in 0 until 2) {
                    val t = pair.getOrNull(idx)
                    if (t == null) {
                        r.addView(View(ctx).apply { layoutParams = weight1() })
                        continue
                    }
                    val selected = t.id == Themes.canonicalId(s.themeId)
                    val chip = TextView(ctx).apply {
                        text = (if (selected) "✓ " else "") + t.name
                        setTextColor(t.fg)
                        textSize = 14f
                        gravity = Gravity.CENTER_VERTICAL
                        minimumHeight = dp(ctx, 48)
                        setPadding(dp(ctx, 12), dp(ctx, 10), dp(ctx, 12), dp(ctx, 10))
                        background = GradientDrawable().apply {
                            cornerRadius = dp(ctx, KeyrookTokens.RADIUS_CONTROL_DP).toFloat()
                            setColor(t.bg)
                            setStroke(dp(ctx, if (selected) 2 else 1), if (selected) accent else t.border)
                        }
                        layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                            if (idx == 0) marginEnd = dp(ctx, 8)
                        }
                        setOnClickListener {
                            s = s.copy(themeId = t.id)
                            onSettingsChanged(s)
                            renderSettingsInPlace()
                        }
                    }
                    r.addView(chip)
                }
                themeGrid.addView(r)
            }
            body.addView(themeGrid)

            // 2. Accent Swatches (horizontally scrollable 48dp touch wrappers around 32dp circles)
            body.addView(sectionLabel(ctx, theme, ctx.getString(R.string.settings_accent_section)))
            val accentScroll = HorizontalScrollView(ctx).apply {
                isHorizontalScrollBarEnabled = false
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                )
            }
            val accentRow = row(ctx).apply {
                gravity = Gravity.CENTER_VERTICAL
                setPadding(0, dp(ctx, 2), 0, dp(ctx, 6))
            }
            for ((label, hex) in Themes.ACCENTS) {
                val c = if (hex.isEmpty()) theme.accent else Themes.parseHexOr(hex, theme.accent)
                val sel = s.accentHex.equals(hex, ignoreCase = true)
                val wrapper = FrameLayout(ctx).apply {
                    contentDescription = label
                    layoutParams = LinearLayout.LayoutParams(dp(ctx, 48), dp(ctx, 48))
                    setOnClickListener {
                        s = s.copy(accentHex = hex)
                        onSettingsChanged(s)
                        renderSettingsInPlace()
                    }
                }
                val swatch = TextView(ctx).apply {
                    text = if (sel) "✓" else if (hex.isEmpty()) "A" else ""
                    textSize = 12f
                    setTypeface(null, Typeface.BOLD)
                    gravity = Gravity.CENTER
                    setTextColor(KeyrookTokens.contrastTextOn(c))
                    background = GradientDrawable().apply {
                        shape = GradientDrawable.OVAL
                        setColor(c)
                        setStroke(dp(ctx, if (sel) 2 else 1), if (sel) theme.fg else theme.border)
                    }
                    layoutParams = FrameLayout.LayoutParams(dp(ctx, 32), dp(ctx, 32), Gravity.CENTER)
                }
                wrapper.addView(swatch)
                accentRow.addView(wrapper)
            }
            accentScroll.addView(accentRow)
            body.addView(accentScroll)

            // 3. Font Size
            body.addView(sectionLabel(ctx, theme, ctx.getString(R.string.settings_font_section)))
            val sizeTv = TextView(ctx).apply {
                text = "${s.fontSizeSp.roundToInt()} sp"
                setTextColor(theme.fg)
                textSize = 15f
                typeface = Typeface.MONOSPACE
                setPadding(dp(ctx, 16), 0, dp(ctx, 16), 0)
            }
            val fontRow = row(ctx).apply {
                gravity = Gravity.CENTER_VERTICAL
                addView(pillButton(ctx, theme, accent, " − ", filled = false) {
                    s = s.copy(fontSizeSp = (s.fontSizeSp - 1f).coerceIn(8f, 24f))
                    sizeTv.text = "${s.fontSizeSp.roundToInt()} sp"
                    onSettingsChanged(s)
                }.apply { contentDescription = ctx.getString(R.string.font_smaller_cd) })
                addView(sizeTv)
                addView(pillButton(ctx, theme, accent, " + ", filled = false) {
                    s = s.copy(fontSizeSp = (s.fontSizeSp + 1f).coerceIn(8f, 24f))
                    sizeTv.text = "${s.fontSizeSp.roundToInt()} sp"
                    onSettingsChanged(s)
                }.apply { contentDescription = ctx.getString(R.string.font_larger_cd) })
            }
            body.addView(fontRow)

            // 4. Cursor Style
            body.addView(sectionLabel(ctx, theme, ctx.getString(R.string.settings_cursor_section)))
            val curRow = row(ctx).apply { setPadding(0, dp(ctx, 4), 0, dp(ctx, 8)) }
            val cursorOptions = listOf(
                "block" to R.string.cursor_block,
                "bar" to R.string.cursor_bar,
                "underline" to R.string.cursor_underline,
            )
            for ((style, labelRes) in cursorOptions) {
                curRow.addView(
                    pillButton(ctx, theme, accent, ctx.getString(labelRes), filled = s.cursorStyle == style) {
                        s = s.copy(cursorStyle = style)
                        onSettingsChanged(s)
                        renderSettingsInPlace()
                    }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8) }
                )
            }
            body.addView(curRow)

            // 5. Security & Input toggles
            val rawCb = CheckBox(ctx).apply {
                text = ctx.getString(R.string.settings_raw_mode)
                setTextColor(theme.fg)
                textSize = 14f
                minimumHeight = dp(ctx, 48)
                isChecked = s.defaultRawMode
                setOnCheckedChangeListener { _, checked ->
                    s = s.copy(defaultRawMode = checked)
                    onSettingsChanged(s)
                }
            }
            var suppressBioToggle = false
            val bioCb = CheckBox(ctx).apply {
                text = ctx.getString(R.string.settings_biometric_lock)
                setTextColor(theme.fg)
                textSize = 14f
                minimumHeight = dp(ctx, 48)
                isChecked = s.biometricKeyLock
                setOnCheckedChangeListener { buttonView, checked ->
                    if (suppressBioToggle) return@setOnCheckedChangeListener
                    onToggleBiometricLock(checked) { accepted ->
                        if (accepted) {
                            s = s.copy(biometricKeyLock = checked)
                            onSettingsChanged(s)
                        } else {
                            suppressBioToggle = true
                            buttonView.isChecked = !checked
                            suppressBioToggle = false
                        }
                    }
                }
            }
            val osc52Cb = CheckBox(ctx).apply {
                text = ctx.getString(R.string.settings_osc52)
                setTextColor(theme.fg)
                textSize = 14f
                minimumHeight = dp(ctx, 48)
                isChecked = s.allowOsc52Clipboard
                setOnCheckedChangeListener { _, checked ->
                    s = s.copy(allowOsc52Clipboard = checked)
                    onSettingsChanged(s)
                }
            }
            val privacyScreenCb = CheckBox(ctx).apply {
                text = ctx.getString(R.string.settings_privacy_screen)
                setTextColor(theme.fg)
                textSize = 14f
                minimumHeight = dp(ctx, 48)
                isChecked = s.privacyScreen
                setOnCheckedChangeListener { _, checked ->
                    s = s.copy(privacyScreen = checked)
                    onSettingsChanged(s)
                }
            }
            val keepAwakeCb = CheckBox(ctx).apply {
                text = ctx.getString(R.string.settings_keep_screen_on)
                setTextColor(theme.fg)
                textSize = 14f
                minimumHeight = dp(ctx, 48)
                isChecked = s.keepScreenOn
                setOnCheckedChangeListener { _, checked ->
                    s = s.copy(keepScreenOn = checked)
                    onSettingsChanged(s)
                }
            }
            body.addView(rawCb)
            body.addView(bioCb)
            body.addView(osc52Cb)
            body.addView(privacyScreenCb)
            body.addView(keepAwakeCb)

            val knownHostsCard = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                minimumHeight = dp(ctx, 48)
                setPadding(dp(ctx, 12), dp(ctx, 10), dp(ctx, 12), dp(ctx, 10))
                background = cardBg(ctx, theme, theme.border, KeyrookTokens.RADIUS_CONTROL_DP)
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = dp(ctx, 10) }
                addView(TextView(ctx).apply {
                    text = ctx.getString(R.string.known_hosts_title)
                    setTextColor(KeyrookTokens.actionText(theme.isLight))
                    textSize = 14f
                    setTypeface(null, Typeface.BOLD)
                })
                addView(TextView(ctx).apply {
                    text = ctx.getString(R.string.known_hosts_sub)
                    setTextColor(theme.muted)
                    textSize = 12f
                })
                setOnClickListener {
                    dlg.dismiss()
                    onManageKnownHosts()
                }
            }
            body.addView(knownHostsCard)

            val privacyCard = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                minimumHeight = dp(ctx, 48)
                setPadding(dp(ctx, 12), dp(ctx, 10), dp(ctx, 12), dp(ctx, 10))
                background = cardBg(ctx, theme, theme.border, KeyrookTokens.RADIUS_CONTROL_DP)
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = dp(ctx, 10) }
                addView(TextView(ctx).apply {
                    text = ctx.getString(R.string.privacy_policy)
                    setTextColor(KeyrookTokens.actionText(theme.isLight))
                    textSize = 14f
                    setTypeface(null, Typeface.BOLD)
                })
                addView(TextView(ctx).apply {
                    text = ctx.getString(R.string.privacy_policy_sub)
                    setTextColor(theme.muted)
                    textSize = 12f
                    textDirection = View.TEXT_DIRECTION_LTR
                })
                setOnClickListener {
                    dlg.dismiss()
                    onOpenPrivacyPolicy()
                }
            }
            body.addView(privacyCard)
            body.addView(mutedText(ctx, theme, ctx.getString(R.string.settings_about_fmt, appVersion)).apply {
                setPadding(0, dp(ctx, 12), 0, dp(ctx, 4))
            })

            val footer = footerRow(ctx, theme).apply {
                addView(pillButton(ctx, theme, accent, ctx.getString(R.string.export_log), filled = false) {
                    dlg.dismiss()
                    onExportLog()
                }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(ctx, 8) })
                addView(pillButton(ctx, theme, accent, ctx.getString(R.string.done), filled = true) {
                    dlg.dismiss()
                })
            }

            val scrollRef = arrayOfNulls<ScrollView>(1)
            val sheet = buildSheetFrame(
                ctx = ctx,
                theme = theme,
                title = ctx.getString(R.string.settings_title),
                showProductMark = true,
                onClose = { dlg.dismiss() },
                body = body,
                footer = footer,
                outScrollView = scrollRef,
            )
            activeScrollView = scrollRef[0]
            rootHost.removeAllViews()
            rootHost.addView(sheet)
            val restoreY = savedScrollY
            activeScrollView?.post { activeScrollView?.scrollTo(0, restoreY) }
        }

        renderSettingsInPlace()
        presentKeyrookSheet(dlg, rootHost)
    }

    // --- Unified Keyrook Sheet Chrome ---

    internal fun createKeyrookDialog(ctx: Context, onDismiss: (() -> Unit)? = null): Dialog = Dialog(ctx).apply {
        requestWindowFeature(Window.FEATURE_NO_TITLE)
        val set = activeDialogs.getOrPut(ctx) { Collections.newSetFromMap(WeakHashMap()) }
        set.add(this)
        setOnDismissListener {
            activeDialogs[ctx]?.remove(this)
            onDismiss?.invoke()
        }
    }

    internal fun presentKeyrookSheet(dlg: Dialog, content: View) {
        dlg.setContentView(
            content,
            ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        )
        dlg.show()
        dlg.window?.let { w ->
            w.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            w.decorView.setPadding(0, 0, 0, 0)
            w.setGravity(Gravity.BOTTOM)
            w.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            w.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
            w.setDimAmount(0.55f)
            w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        }
    }

    internal fun buildSheetFrame(
        ctx: Context,
        theme: TerminalTheme,
        title: String,
        titleColor: Int = theme.fg,
        showProductMark: Boolean = false,
        headerTrailing: View? = null,
        onClose: () -> Unit,
        body: View,
        footer: View?,
        outScrollView: Array<ScrollView?>? = null,
    ): View {
        val radiusPx = dp(ctx, KeyrookTokens.RADIUS_CARD_DP).toFloat()
        val maxBodyH = (ctx.resources.displayMetrics.heightPixels * 0.68f).roundToInt()

        val card = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            background = GradientDrawable().apply {
                cornerRadii = floatArrayOf(radiusPx, radiusPx, radiusPx, radiusPx, 0f, 0f, 0f, 0f)
                setColor(theme.surface)
                setStroke(dp(ctx, 1), theme.border)
            }
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT
            )
        }

        // Subtle drag handle
        val handle = View(ctx).apply {
            background = GradientDrawable().apply {
                cornerRadius = dp(ctx, 2).toFloat()
                setColor(theme.border)
            }
            layoutParams = LinearLayout.LayoutParams(dp(ctx, 36), dp(ctx, 4)).apply {
                gravity = Gravity.CENTER_HORIZONTAL
                topMargin = dp(ctx, 8)
            }
        }
        card.addView(handle)

        // Fixed header
        val header = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(ctx, 16), dp(ctx, 10), dp(ctx, 8), dp(ctx, 8))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
        }
        if (showProductMark) {
            header.addView(ImageView(ctx).apply {
                setImageResource(R.drawable.ic_shellzero_mark_small)
                layoutParams = LinearLayout.LayoutParams(dp(ctx, 22), dp(ctx, 22)).apply {
                    marginEnd = dp(ctx, 10)
                }
            })
        }
        header.addView(TextView(ctx).apply {
            text = title
            setTextColor(titleColor)
            textSize = 17f
            setTypeface(null, Typeface.BOLD)
            layoutParams = weight1()
        })
        if (headerTrailing != null) {
            header.addView(headerTrailing.apply {
                (layoutParams as? LinearLayout.LayoutParams)?.marginEnd = dp(ctx, 4)
            })
        }
        header.addView(iconButton(
            ctx = ctx,
            iconRes = R.drawable.ic_kr_close,
            tint = theme.muted,
            contentDesc = ctx.getString(R.string.close_cd),
            onClick = onClose,
        ))
        card.addView(header)

        // Hairline header divider
        card.addView(View(ctx).apply {
            setBackgroundColor(theme.border)
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(ctx, 1))
        })

        // Scrollable body respects IME-resized parent constraints AND caps at 68% viewport height
        // so fixed header & footer actions ALWAYS stay visible above the soft keyboard.
        val scroll = object : ScrollView(ctx) {
            override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
                val limit = if (MeasureSpec.getMode(heightMeasureSpec) == MeasureSpec.UNSPECIFIED) {
                    maxBodyH
                } else {
                    minOf(MeasureSpec.getSize(heightMeasureSpec), maxBodyH)
                }
                val capped = MeasureSpec.makeMeasureSpec(limit.coerceAtLeast(0), MeasureSpec.AT_MOST)
                super.onMeasure(widthMeasureSpec, capped)
            }
        }.apply {
            isFillViewport = true
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
                1f
            )
            addView(
                body,
                FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.WRAP_CONTENT
                )
            )
        }
        outScrollView?.set(0, scroll)
        card.addView(scroll)

        // Fixed footer
        if (footer != null) {
            card.addView(View(ctx).apply {
                setBackgroundColor(theme.border)
                layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(ctx, 1))
            })
            card.addView(footer)
        }

        return card
    }

    internal fun footerRow(ctx: Context, theme: TerminalTheme): LinearLayout =
        LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.END or Gravity.CENTER_VERTICAL
            setBackgroundColor(theme.bar)
            setPadding(dp(ctx, 16), dp(ctx, 10), dp(ctx, 16), dp(ctx, 14))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
        }

    internal fun row(ctx: Context): LinearLayout =
        LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL }

    internal fun weight1(): LinearLayout.LayoutParams =
        LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)

    internal fun sectionLabel(ctx: Context, theme: TerminalTheme, t: String): TextView =
        TextView(ctx).apply {
            text = t
            setTextColor(theme.muted)
            textSize = 12f
            setTypeface(null, Typeface.BOLD)
            setPadding(0, dp(ctx, 12), 0, dp(ctx, 6))
        }

    internal fun bodyText(ctx: Context, theme: TerminalTheme, t: String): TextView =
        TextView(ctx).apply {
            text = t
            setTextColor(theme.fg)
            textSize = 14f
        }

    internal fun mutedText(ctx: Context, theme: TerminalTheme, t: String): TextView =
        TextView(ctx).apply {
            text = t
            setTextColor(theme.muted)
            textSize = 14f
        }

    internal fun input(ctx: Context, theme: TerminalTheme, hintText: String, ltr: Boolean = false): EditText =
        EditText(ctx).apply {
            hint = hintText
            setHintTextColor(theme.muted)
            setTextColor(theme.fg)
            textSize = 15f
            minimumHeight = dp(ctx, 48)
            if (ltr) textDirection = View.TEXT_DIRECTION_LTR
            setPadding(dp(ctx, 12), dp(ctx, 10), dp(ctx, 12), dp(ctx, 10))
            background = GradientDrawable().apply {
                cornerRadius = dp(ctx, KeyrookTokens.RADIUS_CONTROL_DP).toFloat()
                setColor(theme.bg)
                setStroke(dp(ctx, 1), theme.border)
            }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(ctx, 8) }
        }

    private fun themedSpinnerAdapter(ctx: Context, theme: TerminalTheme, items: List<String>): ArrayAdapter<String> =
        object : ArrayAdapter<String>(ctx, android.R.layout.simple_spinner_item, items) {
            override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
                val tv = super.getView(position, convertView, parent) as TextView
                tv.setTextColor(theme.fg)
                tv.textSize = 14f
                return tv
            }

            override fun getDropDownView(position: Int, convertView: View?, parent: ViewGroup): View {
                val tv = super.getDropDownView(position, convertView, parent) as TextView
                tv.setTextColor(theme.fg)
                tv.setBackgroundColor(theme.surface)
                tv.textSize = 14f
                tv.setPadding(dp(ctx, 14), dp(ctx, 12), dp(ctx, 14), dp(ctx, 12))
                return tv
            }
        }

    internal fun cardBg(ctx: Context, theme: TerminalTheme, strokeColor: Int, radiusDp: Int): GradientDrawable =
        GradientDrawable().apply {
            cornerRadius = dp(ctx, radiusDp).toFloat()
            setColor(theme.bg)
            setStroke(dp(ctx, 1), strokeColor)
        }

    internal fun iconButton(
        ctx: Context,
        iconRes: Int,
        tint: Int,
        contentDesc: String,
        onClick: () -> Unit,
    ): ImageView = ImageView(ctx).apply {
        setImageResource(iconRes)
        setColorFilter(tint)
        scaleType = ImageView.ScaleType.CENTER
        contentDescription = contentDesc
        layoutParams = LinearLayout.LayoutParams(dp(ctx, 48), dp(ctx, 48))
        setOnClickListener { onClick() }
    }

    internal fun pillButton(
        ctx: Context,
        theme: TerminalTheme,
        accent: Int,
        label: String,
        filled: Boolean,
        tintedOutline: Boolean = false,
        compact: Boolean = false,
        onClick: () -> Unit,
    ): TextView = TextView(ctx).apply {
        text = label
        textSize = 14f
        setTypeface(null, Typeface.BOLD)
        gravity = Gravity.CENTER
        minHeight = dp(ctx, if (compact) 40 else 48)
        setPadding(dp(ctx, if (compact) 12 else 16), dp(ctx, 8), dp(ctx, if (compact) 12 else 16), dp(ctx, 8))
        setTextColor(
            when {
                filled -> KeyrookTokens.contrastTextOn(accent)
                tintedOutline -> accent
                else -> theme.fg
            }
        )
        background = GradientDrawable().apply {
            cornerRadius = dp(ctx, KeyrookTokens.RADIUS_CONTROL_DP).toFloat()
            if (filled) {
                setColor(accent)
            } else {
                setColor(theme.bg)
                setStroke(dp(ctx, 1), if (tintedOutline) accent else theme.border)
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

    internal fun dp(ctx: Context, v: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), ctx.resources.displayMetrics).toInt()
}
