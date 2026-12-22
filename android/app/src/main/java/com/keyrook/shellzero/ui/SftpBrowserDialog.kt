package com.keyrook.shellzero.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.text.Editable
import android.text.TextUtils
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import com.keyrook.shellzero.R
import com.keyrook.shellzero.core.CoreEngine
import com.keyrook.shellzero.core.CoreEvent
import com.keyrook.shellzero.core.SftpEntry
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID

/**
 * Native Keyrook-styled SFTP File Browser bottom sheet multiplexed directly over
 * the active SSH2 session (including through ProxyJump). Zero Storage permissions:
 * uploads and downloads stream via app cache staging and Android SAF / FileProvider.
 */
object SftpBrowserDialog {

    private data class PendingDownload(
        val fileName: String,
        val stageFile: File,
        val shareMode: Boolean,
    )

    private data class PendingUpload(
        val fileName: String,
        val stageFile: File,
    )

    fun show(
        ctx: Context,
        theme: TerminalTheme,
        accentHex: String,
        engine: CoreEngine,
        sessionId: String,
        sessionLabel: String,
        onPickUploadFile: (onReady: (fileName: String, stageFile: File) -> Unit) -> Unit,
        onSaveDownloadedFile: (fileName: String, stageFile: File) -> Unit,
        onShareDownloadedFile: (fileName: String, stageFile: File) -> Unit,
    ) {
        val accent = Themes.resolveAccent(theme, accentHex)
        var currentPath = ""
        var entries: List<SftpEntry> = emptyList()
        var truncatedList = false
        var showHidden = false
        var filterQuery = ""
        var loading = true
        var activeListReqId = ""
        var activePreviewReqId = ""
        var activeTransferReqId = ""
        var pendingDownload: PendingDownload? = null
        var pendingUpload: PendingUpload? = null
        var pendingOpReqId = ""
        var pendingOpLabel = ""

        lateinit var listener: CoreEngine.Listener
        val dlg = Dialogs.createKeyrookDialog(ctx) {
            engine.removeListener(listener)
            if (activeTransferReqId.isNotEmpty()) {
                engine.sftpCancel(activeTransferReqId)
                activeTransferReqId = ""
            }
            pendingDownload?.let { runCatching { it.stageFile.delete() } }
            pendingDownload = null
            pendingUpload?.let { runCatching { it.stageFile.delete() } }
            pendingUpload = null
        }

        val body = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(Dialogs.dp(ctx, 16), Dialogs.dp(ctx, 8), Dialogs.dp(ctx, 16), Dialogs.dp(ctx, 12))
        }

        // 1. Breadcrumb & navigation bar
        val navRow = Dialogs.row(ctx).apply {
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = Dialogs.dp(ctx, 8) }
        }
        val breadcrumbScroll = HorizontalScrollView(ctx).apply {
            isHorizontalScrollBarEnabled = false
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        val breadcrumbRow = Dialogs.row(ctx).apply {
            gravity = Gravity.CENTER_VERTICAL
        }
        breadcrumbScroll.addView(breadcrumbRow)

        lateinit var requestDir: (String) -> Unit
        val upBtn = Dialogs.pillButton(ctx, theme, accent, "..", filled = false, compact = true) {
            val parent = parentRemotePath(currentPath)
            if (parent != currentPath) requestDir(parent)
        }.apply {
            contentDescription = ctx.getString(R.string.sftp_parent_cd)
            (layoutParams as LinearLayout.LayoutParams).marginEnd = Dialogs.dp(ctx, 6)
        }
        val hiddenBtn = Dialogs.pillButton(ctx, theme, accent, ".*", filled = false, compact = true) {
            // Re-wired below once rebuildList is declared
        }.apply {
            contentDescription = ctx.getString(R.string.sftp_toggle_hidden_cd)
            (layoutParams as LinearLayout.LayoutParams).marginStart = Dialogs.dp(ctx, 6)
        }
        val refreshBtn = Dialogs.iconButton(
            ctx = ctx,
            iconRes = R.drawable.ic_kr_refresh,
            tint = theme.fg,
            contentDesc = ctx.getString(R.string.sftp_refresh_cd),
        ) {
            requestDir(currentPath)
        }

        navRow.addView(upBtn)
        navRow.addView(breadcrumbScroll)
        navRow.addView(hiddenBtn)
        navRow.addView(refreshBtn)
        body.addView(navRow)

        // 2. Filter input
        val filterEt = Dialogs.input(ctx, theme, ctx.getString(R.string.sftp_filter_hint)).apply {
            isSingleLine = true
        }
        body.addView(filterEt)

        // 3. Transfer progress banner (hidden when idle)
        val transferBox = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            setPadding(Dialogs.dp(ctx, 12), Dialogs.dp(ctx, 10), Dialogs.dp(ctx, 12), Dialogs.dp(ctx, 10))
            background = Dialogs.cardBg(ctx, theme, accent, KeyrookTokens.RADIUS_CONTROL_DP)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = Dialogs.dp(ctx, 8) }
        }
        val transferTopRow = Dialogs.row(ctx).apply { gravity = Gravity.CENTER_VERTICAL }
        val transferLabel = TextView(ctx).apply {
            setTextColor(theme.fg)
            textSize = 13f
            layoutParams = Dialogs.weight1()
        }
        val cancelTransferBtn = Dialogs.pillButton(ctx, theme, accent, ctx.getString(R.string.cancel), filled = false, compact = true) {
            if (activeTransferReqId.isNotEmpty()) {
                engine.sftpCancel(activeTransferReqId)
                activeTransferReqId = ""
            }
            pendingDownload?.let { runCatching { it.stageFile.delete() } }
            pendingDownload = null
            pendingUpload?.let { runCatching { it.stageFile.delete() } }
            pendingUpload = null
            transferBox.visibility = View.GONE
        }
        transferTopRow.addView(transferLabel)
        transferTopRow.addView(cancelTransferBtn)
        val transferProgress = ProgressBar(ctx, null, android.R.attr.progressBarStyleHorizontal).apply {
            isIndeterminate = true
            max = 100
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                Dialogs.dp(ctx, 6)
            ).apply { topMargin = Dialogs.dp(ctx, 6) }
        }
        transferBox.addView(transferTopRow)
        transferBox.addView(transferProgress)
        body.addView(transferBox)

        // 4. Entries container
        val listBox = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
        }
        body.addView(listBox)

        fun styleHiddenBtn() {
            val activeFg = KeyrookTokens.contrastTextOn(accent)
            hiddenBtn.setTextColor(if (showHidden) activeFg else theme.fg)
            hiddenBtn.background = GradientDrawable().apply {
                cornerRadius = Dialogs.dp(ctx, KeyrookTokens.RADIUS_CONTROL_DP).toFloat()
                if (showHidden) {
                    setColor(accent)
                } else {
                    setColor(theme.bg)
                    setStroke(Dialogs.dp(ctx, 1), theme.border)
                }
            }
        }
        styleHiddenBtn()

        fun rebuildBreadcrumbs() {
            breadcrumbRow.removeAllViews()
            val clean = currentPath.ifEmpty { "/" }
            val segments = clean.split('/').filter { it.isNotEmpty() }
            var acc = ""
            fun addCrumb(label: String, target: String, isLast: Boolean) {
                breadcrumbRow.addView(TextView(ctx).apply {
                    text = label
                    textSize = 13f
                    typeface = Typeface.MONOSPACE
                    textDirection = View.TEXT_DIRECTION_LTR
                    setTextColor(if (isLast) theme.fg else KeyrookTokens.actionText(theme.isLight))
                    if (isLast) setTypeface(Typeface.MONOSPACE, Typeface.BOLD)
                    setPadding(Dialogs.dp(ctx, 6), Dialogs.dp(ctx, 6), Dialogs.dp(ctx, 6), Dialogs.dp(ctx, 6))
                    setOnClickListener { if (!isLast) requestDir(target) }
                })
            }
            addCrumb("/", "/", segments.isEmpty())
            for ((idx, seg) in segments.withIndex()) {
                acc = "$acc/$seg"
                val target = acc
                if (idx > 0) {
                    breadcrumbRow.addView(TextView(ctx).apply {
                        text = "/"
                        textSize = 12f
                        setTextColor(theme.muted)
                    })
                }
                addCrumb(seg, target, idx == segments.lastIndex)
            }
            breadcrumbScroll.post { breadcrumbScroll.fullScroll(View.FOCUS_RIGHT) }
        }

        fun showRenameDialog(entry: SftpEntry) {
            val rDlg = Dialogs.createKeyrookDialog(ctx)
            val rBody = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(Dialogs.dp(ctx, 16), Dialogs.dp(ctx, 8), Dialogs.dp(ctx, 16), Dialogs.dp(ctx, 12))
            }
            val nameEt = Dialogs.input(ctx, theme, ctx.getString(R.string.sftp_rename_hint), ltr = true).apply {
                isSingleLine = true
                setText(entry.name)
                setSelection(entry.name.length)
            }
            rBody.addView(nameEt)
            val rFooter = Dialogs.footerRow(ctx, theme).apply {
                addView(Dialogs.pillButton(ctx, theme, accent, ctx.getString(R.string.cancel), filled = false) {
                    rDlg.dismiss()
                }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = Dialogs.dp(ctx, 8) })
                addView(Dialogs.pillButton(ctx, theme, accent, ctx.getString(R.string.save), filled = true) {
                    val newName = nameEt.text.toString().trim()
                    if (newName.isEmpty() || newName.contains('/') || newName == "." || newName == "..") {
                        Toast.makeText(ctx, ctx.getString(R.string.sftp_invalid_name), Toast.LENGTH_SHORT).show()
                        return@pillButton
                    }
                    rDlg.dismiss()
                    if (newName == entry.name) return@pillButton
                    val newPath = joinRemotePath(parentRemotePath(entry.path), newName)
                    pendingOpReqId = UUID.randomUUID().toString()
                    pendingOpLabel = newName
                    engine.sftpRename(sessionId, pendingOpReqId, entry.path, newPath)
                })
            }
            val rSheet = Dialogs.buildSheetFrame(
                ctx = ctx,
                theme = theme,
                title = ctx.getString(R.string.sftp_rename_title),
                onClose = { rDlg.dismiss() },
                body = rBody,
                footer = rFooter,
            )
            Dialogs.presentKeyrookSheet(rDlg, rSheet)
        }

        fun confirmDelete(entry: SftpEntry) {
            val msg = buildString {
                append(ctx.getString(R.string.sftp_delete_msg, entry.name))
                if (entry.isDir) {
                    append("\n\n")
                    append(ctx.getString(R.string.sftp_delete_dir_note))
                }
            }
            Dialogs.showConfirmDialog(
                ctx = ctx,
                theme = theme,
                accentHex = accentHex,
                title = ctx.getString(R.string.sftp_delete_title),
                message = msg,
                confirmLabel = ctx.getString(R.string.delete),
                destructive = true,
            ) {
                pendingOpReqId = UUID.randomUUID().toString()
                pendingOpLabel = entry.name
                engine.sftpDelete(sessionId, pendingOpReqId, entry.path, entry.isDir)
            }
        }

        fun startDownload(entry: SftpEntry, shareMode: Boolean) {
            if (activeTransferReqId.isNotEmpty()) {
                engine.sftpCancel(activeTransferReqId)
            }
            pendingDownload?.let { runCatching { it.stageFile.delete() } }
            pendingUpload?.let { runCatching { it.stageFile.delete() } }
            pendingUpload = null
            val ext = entry.name.substringAfterLast('.', "").takeIf { entry.name.contains('.') }.orEmpty()
            val stageFile = engine.createSftpStageFile("dl", ext)
            val reqId = UUID.randomUUID().toString()
            activeTransferReqId = reqId
            pendingDownload = PendingDownload(entry.name, stageFile, shareMode)
            transferLabel.text = ctx.getString(R.string.sftp_transfer_preparing, entry.name)
            transferProgress.isIndeterminate = true
            transferBox.visibility = View.VISIBLE
            engine.sftpDownload(sessionId, reqId, entry.path, stageFile)
        }

        fun showEntryActions(entry: SftpEntry) {
            val items = mutableListOf<Dialogs.ActionSheetItem>()
            if (entry.isDir) {
                items.add(Dialogs.ActionSheetItem("open", ctx.getString(R.string.sftp_action_open_dir), entry.path, R.drawable.ic_kr_folder))
            } else {
                items.add(Dialogs.ActionSheetItem("preview", ctx.getString(R.string.sftp_action_preview), formatBytes(entry.size), R.drawable.ic_kr_file))
                items.add(Dialogs.ActionSheetItem("download", ctx.getString(R.string.sftp_action_download), null, R.drawable.ic_kr_download))
                items.add(Dialogs.ActionSheetItem("share", ctx.getString(R.string.sftp_action_share), null, R.drawable.ic_kr_upload))
            }
            items.add(Dialogs.ActionSheetItem("rename", ctx.getString(R.string.sftp_action_rename), null, R.drawable.ic_kr_edit))
            items.add(Dialogs.ActionSheetItem("delete", ctx.getString(R.string.delete), null, R.drawable.ic_kr_trash, destructive = true))

            Dialogs.showActionSheet(
                ctx = ctx,
                theme = theme,
                title = entry.name,
                items = items,
            ) { action ->
                when (action) {
                    "open" -> requestDir(entry.path)
                    "preview" -> {
                        activePreviewReqId = UUID.randomUUID().toString()
                        engine.sftpPreview(sessionId, activePreviewReqId, entry.path)
                    }
                    "download" -> startDownload(entry, shareMode = false)
                    "share" -> startDownload(entry, shareMode = true)
                    "rename" -> showRenameDialog(entry)
                    "delete" -> confirmDelete(entry)
                }
            }
        }

        val dateFmt = SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.US)

        fun rebuildList() {
            listBox.removeAllViews()
            if (loading) {
                listBox.addView(Dialogs.mutedText(ctx, theme, ctx.getString(R.string.sftp_loading)).apply {
                    setPadding(0, Dialogs.dp(ctx, 12), 0, Dialogs.dp(ctx, 12))
                })
                return
            }
            val q = filterQuery.trim().lowercase(Locale.ROOT)
            val visible = entries.filter { e ->
                (showHidden || !e.name.startsWith(".")) &&
                    (q.isEmpty() || e.name.lowercase(Locale.ROOT).contains(q))
            }
            if (visible.isEmpty()) {
                val emptyRes = if (entries.isEmpty()) R.string.sftp_empty_dir else R.string.sftp_no_match
                listBox.addView(Dialogs.mutedText(ctx, theme, ctx.getString(emptyRes)).apply {
                    setPadding(0, Dialogs.dp(ctx, 12), 0, Dialogs.dp(ctx, 12))
                })
                return
            }
            if (truncatedList) {
                listBox.addView(Dialogs.mutedText(ctx, theme, ctx.getString(R.string.sftp_truncated_note, entries.size)).apply {
                    textSize = 12f
                    setPadding(0, 0, 0, Dialogs.dp(ctx, 6))
                })
            }
            for (entry in visible) {
                val card = LinearLayout(ctx).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    minimumHeight = Dialogs.dp(ctx, 54)
                    setPadding(Dialogs.dp(ctx, 12), Dialogs.dp(ctx, 8), Dialogs.dp(ctx, 4), Dialogs.dp(ctx, 8))
                    background = Dialogs.cardBg(ctx, theme, theme.border, KeyrookTokens.RADIUS_CONTROL_DP)
                    layoutParams = LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT,
                        LinearLayout.LayoutParams.WRAP_CONTENT
                    ).apply { bottomMargin = Dialogs.dp(ctx, 6) }
                    setOnClickListener {
                        if (entry.isDir) {
                            requestDir(entry.path)
                        } else {
                            showEntryActions(entry)
                        }
                    }
                    setOnLongClickListener {
                        showEntryActions(entry)
                        true
                    }
                }

                card.addView(ImageView(ctx).apply {
                    setImageResource(if (entry.isDir) R.drawable.ic_kr_folder else R.drawable.ic_kr_file)
                    setColorFilter(if (entry.isDir) accent else theme.muted)
                    layoutParams = LinearLayout.LayoutParams(Dialogs.dp(ctx, 20), Dialogs.dp(ctx, 20)).apply {
                        marginEnd = Dialogs.dp(ctx, 12)
                    }
                })

                val infoCol = LinearLayout(ctx).apply {
                    orientation = LinearLayout.VERTICAL
                    layoutParams = Dialogs.weight1()
                }
                val displayName = if (entry.isSymlink) "${entry.name} →" else entry.name
                infoCol.addView(TextView(ctx).apply {
                    text = displayName
                    setTextColor(theme.fg)
                    textSize = 14f
                    setTypeface(null, if (entry.isDir) Typeface.BOLD else Typeface.NORMAL)
                    textDirection = View.TEXT_DIRECTION_LTR
                    maxLines = 1
                    ellipsize = TextUtils.TruncateAt.END
                })
                val metaParts = mutableListOf<String>()
                if (!entry.isDir) metaParts.add(formatBytes(entry.size))
                if (entry.mode.isNotEmpty()) metaParts.add(entry.mode)
                if (entry.modTime > 0L) metaParts.add(dateFmt.format(Date(entry.modTime * 1000L)))
                infoCol.addView(TextView(ctx).apply {
                    text = metaParts.joinToString(" · ")
                    setTextColor(theme.muted)
                    textSize = 11.5f
                    typeface = Typeface.MONOSPACE
                    textDirection = View.TEXT_DIRECTION_LTR
                    maxLines = 1
                    ellipsize = TextUtils.TruncateAt.END
                })
                card.addView(infoCol)

                if (entry.isDir) {
                    card.addView(Dialogs.iconButton(
                        ctx = ctx,
                        iconRes = R.drawable.ic_kr_edit,
                        tint = theme.muted,
                        contentDesc = ctx.getString(R.string.edit),
                    ) {
                        showEntryActions(entry)
                    })
                }
                listBox.addView(card)
            }
        }

        hiddenBtn.setOnClickListener {
            showHidden = !showHidden
            styleHiddenBtn()
            rebuildList()
        }

        filterEt.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                filterQuery = s?.toString().orEmpty()
                rebuildList()
            }
            override fun afterTextChanged(s: Editable?) {}
        })

        requestDir = { path ->
            loading = true
            activeListReqId = UUID.randomUUID().toString()
            rebuildList()
            engine.sftpList(sessionId, activeListReqId, path)
        }

        fun showPreviewDialog(ev: CoreEvent.SftpPreview) {
            val fileName = ev.path.substringAfterLast('/').ifEmpty { ev.path }
            val pDlg = Dialogs.createKeyrookDialog(ctx)
            val pBody = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(Dialogs.dp(ctx, 16), Dialogs.dp(ctx, 8), Dialogs.dp(ctx, 16), Dialogs.dp(ctx, 12))
            }
            if (ev.binary) {
                pBody.addView(Dialogs.bodyText(ctx, theme, ctx.getString(R.string.sftp_preview_binary, formatBytes(ev.size))))
            } else {
                if (ev.truncated) {
                    pBody.addView(Dialogs.mutedText(
                        ctx,
                        theme,
                        ctx.getString(R.string.sftp_preview_truncated, formatBytes(ev.text.toByteArray().size.toLong()), formatBytes(ev.size))
                    ).apply {
                        textSize = 12f
                        setPadding(0, 0, 0, Dialogs.dp(ctx, 8))
                    })
                }
                val hScroll = HorizontalScrollView(ctx).apply {
                    background = Dialogs.cardBg(ctx, theme, theme.border, KeyrookTokens.RADIUS_CONTROL_DP)
                    setPadding(Dialogs.dp(ctx, 10), Dialogs.dp(ctx, 10), Dialogs.dp(ctx, 10), Dialogs.dp(ctx, 10))
                }
                hScroll.addView(TextView(ctx).apply {
                    text = ev.text
                    setTextColor(theme.fg)
                    textSize = 12f
                    typeface = Typeface.MONOSPACE
                    textDirection = View.TEXT_DIRECTION_LTR
                    setTextIsSelectable(true)
                })
                pBody.addView(hScroll)
            }
            val pFooter = Dialogs.footerRow(ctx, theme).apply {
                if (!ev.binary && ev.text.isNotEmpty()) {
                    addView(Dialogs.pillButton(ctx, theme, accent, ctx.getString(R.string.copy_all), filled = false) {
                        val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        cm.setPrimaryClip(ClipData.newPlainText(fileName, ev.text))
                        Toast.makeText(ctx, ctx.getString(R.string.copied_text), Toast.LENGTH_SHORT).show()
                    }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = Dialogs.dp(ctx, 8) })
                }
                addView(Dialogs.pillButton(ctx, theme, accent, ctx.getString(R.string.done), filled = true) {
                    pDlg.dismiss()
                })
            }
            val pSheet = Dialogs.buildSheetFrame(
                ctx = ctx,
                theme = theme,
                title = fileName,
                onClose = { pDlg.dismiss() },
                body = pBody,
                footer = pFooter,
            )
            Dialogs.presentKeyrookSheet(pDlg, pSheet)
        }

        fun showMkdirDialog() {
            val mDlg = Dialogs.createKeyrookDialog(ctx)
            val mBody = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(Dialogs.dp(ctx, 16), Dialogs.dp(ctx, 8), Dialogs.dp(ctx, 16), Dialogs.dp(ctx, 12))
            }
            val dirEt = Dialogs.input(ctx, theme, ctx.getString(R.string.sftp_mkdir_hint), ltr = true).apply {
                isSingleLine = true
            }
            mBody.addView(dirEt)
            val mFooter = Dialogs.footerRow(ctx, theme).apply {
                addView(Dialogs.pillButton(ctx, theme, accent, ctx.getString(R.string.cancel), filled = false) {
                    mDlg.dismiss()
                }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = Dialogs.dp(ctx, 8) })
                addView(Dialogs.pillButton(ctx, theme, accent, ctx.getString(R.string.save), filled = true) {
                    val name = dirEt.text.toString().trim()
                    if (name.isEmpty() || name.contains('/') || name == "." || name == "..") {
                        Toast.makeText(ctx, ctx.getString(R.string.sftp_invalid_name), Toast.LENGTH_SHORT).show()
                        return@pillButton
                    }
                    mDlg.dismiss()
                    val remote = joinRemotePath(currentPath.ifEmpty { "/" }, name)
                    pendingOpReqId = UUID.randomUUID().toString()
                    pendingOpLabel = name
                    engine.sftpMkdir(sessionId, pendingOpReqId, remote)
                })
            }
            val mSheet = Dialogs.buildSheetFrame(
                ctx = ctx,
                theme = theme,
                title = ctx.getString(R.string.sftp_mkdir_title),
                onClose = { mDlg.dismiss() },
                body = mBody,
                footer = mFooter,
            )
            Dialogs.presentKeyrookSheet(mDlg, mSheet)
        }

        listener = object : CoreEngine.Listener {
            override fun onCoreEvent(event: CoreEvent) {
                if (!dlg.isShowing) return
                when (event) {
                    is CoreEvent.SftpList -> {
                        if (event.sessionId != sessionId || event.reqId != activeListReqId) return
                        loading = false
                        currentPath = event.path
                        entries = event.entries
                        truncatedList = event.truncated
                        rebuildBreadcrumbs()
                        rebuildList()
                    }
                    is CoreEvent.SftpPreview -> {
                        if (event.sessionId != sessionId || event.reqId != activePreviewReqId) return
                        activePreviewReqId = ""
                        showPreviewDialog(event)
                    }
                    is CoreEvent.SftpProgress -> {
                        if (event.sessionId != sessionId || event.reqId != activeTransferReqId) return
                        val name = event.path.substringAfterLast('/').ifEmpty { event.path }
                        val res = if (event.op == "upload") R.string.sftp_transfer_uploading else R.string.sftp_transfer_downloading
                        val totalLabel = if (event.bytesTotal > 0L) formatBytes(event.bytesTotal) else "?"
                        transferLabel.text = ctx.getString(res, name, formatBytes(event.bytesDone), totalLabel)
                        if (event.bytesTotal > 0L) {
                            transferProgress.isIndeterminate = false
                            transferProgress.progress = ((event.bytesDone * 100L) / event.bytesTotal).toInt().coerceIn(0, 100)
                        } else {
                            transferProgress.isIndeterminate = true
                        }
                        transferBox.visibility = View.VISIBLE
                    }
                    is CoreEvent.SftpTransferOk -> {
                        if (event.sessionId != sessionId || event.reqId != activeTransferReqId) return
                        activeTransferReqId = ""
                        transferBox.visibility = View.GONE
                        if (event.op == "download") {
                            val dl = pendingDownload
                            pendingDownload = null
                            if (dl != null) {
                                if (dl.shareMode) {
                                    onShareDownloadedFile(dl.fileName, dl.stageFile)
                                } else {
                                    onSaveDownloadedFile(dl.fileName, dl.stageFile)
                                }
                            }
                        } else if (event.op == "upload") {
                            val up = pendingUpload
                            pendingUpload = null
                            up?.let { runCatching { it.stageFile.delete() } }
                            val name = up?.fileName ?: event.path.substringAfterLast('/')
                            Toast.makeText(ctx, ctx.getString(R.string.sftp_upload_done, name, formatBytes(event.bytesTotal)), Toast.LENGTH_SHORT).show()
                            requestDir(currentPath)
                        }
                    }
                    is CoreEvent.SftpOpOk -> {
                        if (event.sessionId != sessionId || event.reqId != pendingOpReqId) return
                        val label = pendingOpLabel
                        pendingOpReqId = ""
                        pendingOpLabel = ""
                        val toastRes = when (event.op) {
                            "mkdir" -> R.string.sftp_mkdir_done
                            "rename" -> R.string.sftp_rename_done
                            "delete" -> R.string.sftp_delete_done
                            else -> 0
                        }
                        if (toastRes != 0) {
                            Toast.makeText(ctx, ctx.getString(toastRes, label), Toast.LENGTH_SHORT).show()
                        }
                        requestDir(currentPath)
                    }
                    is CoreEvent.SftpError -> {
                        if (event.sessionId != sessionId) return
                        val matchesActive = event.reqId.isEmpty() ||
                            event.reqId == activeListReqId ||
                            event.reqId == activePreviewReqId ||
                            event.reqId == activeTransferReqId ||
                            event.reqId == pendingOpReqId
                        if (!matchesActive) return
                        if (event.reqId == activeListReqId) {
                            activeListReqId = ""
                            loading = false
                            rebuildList()
                        }
                        if (event.reqId == activePreviewReqId) {
                            activePreviewReqId = ""
                        }
                        if (event.reqId == pendingOpReqId) {
                            pendingOpReqId = ""
                            pendingOpLabel = ""
                        }
                        if (event.reqId == activeTransferReqId) {
                            activeTransferReqId = ""
                            transferBox.visibility = View.GONE
                            pendingDownload?.let { runCatching { it.stageFile.delete() } }
                            pendingDownload = null
                            pendingUpload?.let { runCatching { it.stageFile.delete() } }
                            pendingUpload = null
                        }
                        Toast.makeText(ctx, event.message, Toast.LENGTH_LONG).show()
                    }
                    is CoreEvent.Closed -> {
                        if (event.sessionId == sessionId) {
                            Toast.makeText(ctx, ctx.getString(R.string.sftp_session_ended), Toast.LENGTH_SHORT).show()
                            dlg.dismiss()
                        }
                    }
                    is CoreEvent.CoreDied -> {
                        Toast.makeText(ctx, ctx.getString(R.string.sftp_session_ended), Toast.LENGTH_SHORT).show()
                        dlg.dismiss()
                    }
                    else -> Unit
                }
            }
        }
        engine.addListener(listener)

        val footer = Dialogs.footerRow(ctx, theme).apply {
            addView(Dialogs.pillButton(ctx, theme, accent, ctx.getString(R.string.sftp_new_folder), filled = false) {
                showMkdirDialog()
            }.apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = Dialogs.dp(ctx, 8) })

            addView(Dialogs.pillButton(ctx, theme, accent, ctx.getString(R.string.sftp_upload), filled = true) {
                onPickUploadFile { fileName, stageFile ->
                    if (!dlg.isShowing) {
                        runCatching { stageFile.delete() }
                        return@onPickUploadFile
                    }
                    val safeName = fileName.replace('/', '_').ifBlank { "upload.bin" }
                    val remotePath = joinRemotePath(currentPath.ifEmpty { "/" }, safeName)
                    if (activeTransferReqId.isNotEmpty()) {
                        engine.sftpCancel(activeTransferReqId)
                    }
                    pendingUpload?.let { runCatching { it.stageFile.delete() } }
                    val reqId = UUID.randomUUID().toString()
                    activeTransferReqId = reqId
                    pendingUpload = PendingUpload(safeName, stageFile)
                    transferLabel.text = ctx.getString(R.string.sftp_transfer_preparing, safeName)
                    transferProgress.isIndeterminate = true
                    transferBox.visibility = View.VISIBLE
                    engine.sftpUpload(sessionId, reqId, remotePath, stageFile)
                }
            })
        }

        val sheet = Dialogs.buildSheetFrame(
            ctx = ctx,
            theme = theme,
            title = ctx.getString(R.string.sftp_title, sessionLabel),
            onClose = { dlg.dismiss() },
            body = body,
            footer = footer,
        )
        Dialogs.presentKeyrookSheet(dlg, sheet)
        requestDir("")
    }

    internal fun parentRemotePath(path: String): String {
        val clean = path.trimEnd('/')
        if (clean.isEmpty() || clean == "/") return "/"
        val idx = clean.lastIndexOf('/')
        return if (idx <= 0) "/" else clean.substring(0, idx)
    }

    internal fun joinRemotePath(dir: String, name: String): String {
        val cleanDir = dir.trimEnd('/')
        val cleanName = name.trimStart('/')
        return if (cleanDir.isEmpty()) "/$cleanName" else "$cleanDir/$cleanName"
    }

    internal fun formatBytes(bytes: Long): String {
        if (bytes < 1024L) return "$bytes B"
        val kb = bytes / 1024.0
        if (kb < 1024.0) return String.format(Locale.US, "%.1f KB", kb)
        val mb = kb / 1024.0
        if (mb < 1024.0) return String.format(Locale.US, "%.1f MB", mb)
        val gb = mb / 1024.0
        return String.format(Locale.US, "%.2f GB", gb)
    }
}
