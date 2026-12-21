package com.keyrook.shellzero.ui

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.InputType
import android.util.AttributeSet
import android.util.TypedValue
import android.view.GestureDetector
import android.view.HapticFeedbackConstants
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.CompletionInfo
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import android.view.inputmethod.SurroundingText
import androidx.annotation.RequiresApi
import com.keyrook.shellzero.core.CompactCell
import com.keyrook.shellzero.core.TerminalFrame
import java.text.Bidi
import java.text.Normalizer
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Pure native Android Hardware-Accelerated Skia + HarfBuzz Canvas terminal view.
 *
 * - Zero WebView.
 * - Renders libghostty-vt 1.1.0 snapshots at 60/120 FPS with exact cell widths
 *   (Mode 2027 grapheme clusters: Vietnamese NFC/NFD, CJK wide, Emoji ZWJ, Thai,
 *   Devanagari, Arabic/Hebrew BiDi).
 * - Draws Unicode Box Drawing (U+2500..U+257F) & Block Elements (U+2580..U+259F)
 *   geometrically so tmux/btop/lazygit/neovim borders never break.
 * - First-class Android IME (Gboard, Laban Key, CJK, Korean) with floating
 *   pre-edit pill + instant RAW mode toggle.
 */
class TerminalView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : View(context, attrs) {

    interface HostCallbacks {
        fun onTerminalResize(cols: Int, rows: Int, cellW: Int, cellH: Int)
        fun onSendBytes(bytes: ByteArray)
        fun onSendText(text: String)
        fun onScrollDelta(deltaLines: Int)
        fun onScrollBottom()
        fun onFontSizeChanged(newSp: Float)
        fun onLongPressMenu(rowText: String, detectedUrl: String?)
        fun consumeStickyCtrl(): Boolean
        fun consumeStickyAlt(): Boolean
        fun isRawMode(): Boolean
        fun onScrollbackLinesChanged(linesUp: Int) {}
        fun onShortcutPaste() {}
        fun onShortcutCopyScreen() {}
        fun onShortcutSearch() {}
        fun onShortcutNewTab() {}
        fun onShortcutCloseTab() {}
        fun onShortcutNextTab(reverse: Boolean) {}
        fun onShortcutZoom(deltaSp: Float, reset: Boolean) {}
    }

    var callbacks: HostCallbacks? = null

    private var theme: TerminalTheme = Themes.ALL.first()
    private var accentColor: Int = theme.cursor
    private var cursorStyle: String = "block" // block | bar | underline
    private var fontSizeSp: Float = 12.5f

    private var frame: TerminalFrame? = null
    private var composingText: String = ""
    private var composingCursor: Int = 0
    private var composingStart: Int = -1
    private var composingEnd: Int = -1
    private var batchEditDepth: Int = 0
    private var pendingDeadAccent: Int = 0
    private var cursorBlinkOn: Boolean = true
    private var zoomHudText: String = ""
    private var zoomHudUntilMs: Long = 0L

    private var cellW: Float = 20f
    private var cellH: Float = 40f
    private var baselineOffset: Float = 30f
    private var gridCols: Int = 0
    private var gridRows: Int = 0

    private val padX: Float = dp(6f)
    private val padY: Float = dp(4f)

    private val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val textPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
        typeface = Typeface.MONOSPACE
    }
    private val linePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.SQUARE
    }
    private val pillPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val pillBorderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = dp(1.25f)
    }
    private val hudTextPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        typeface = Typeface.MONOSPACE
        textSize = sp(11.5f)
    }
    private val curlyPath = Path()
    private val rectTmp = RectF()
    private var lastScrollbackLinesUp: Int = 0

    private val boldTypeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
    private val italicTypeface = Typeface.create(Typeface.MONOSPACE, Typeface.ITALIC)
    private val boldItalicTypeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD_ITALIC)

    private val blinkHandler = Handler(Looper.getMainLooper())
    private val blinkTask = object : Runnable {
        override fun run() {
            cursorBlinkOn = !cursorBlinkOn
            invalidate()
            blinkHandler.postDelayed(this, 560L)
        }
    }

    private var scrollAccumulatorPx = 0f

    private val scaleDetector = ScaleGestureDetector(
        context,
        object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
            override fun onScale(detector: ScaleGestureDetector): Boolean {
                val next = (fontSizeSp * detector.scaleFactor).coerceIn(8f, 24f)
                if (abs(next - fontSizeSp) >= 0.15f) {
                    setFontSizeSp(next, showHud = true)
                    callbacks?.onFontSizeChanged(next)
                }
                return true
            }
        }
    )

    private val gestureDetector = GestureDetector(
        context,
        object : GestureDetector.SimpleOnGestureListener() {
            override fun onDown(e: MotionEvent): Boolean = true

            override fun onSingleTapUp(e: MotionEvent): Boolean {
                requestFocus()
                showSoftKeyboard()
                return true
            }

            override fun onLongPress(e: MotionEvent) {
                performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                val rowIdx = ((e.y - padY) / cellH).toInt().coerceAtLeast(0)
                val rowText = extractRowText(rowIdx)
                val url = URL_REGEX.find(rowText)?.value
                callbacks?.onLongPressMenu(rowText, url)
            }

            override fun onScroll(
                e1: MotionEvent?,
                e2: MotionEvent,
                distanceX: Float,
                distanceY: Float,
            ): Boolean {
                if (scaleDetector.isInProgress) return false
                scrollAccumulatorPx += distanceY
                val lines = (scrollAccumulatorPx / cellH).toInt()
                if (lines != 0) {
                    scrollAccumulatorPx -= lines * cellH
                    val f = frame
                    if (f != null && f.modes.mouseTracking) {
                        val col = ((e2.x - padX) / cellW).toInt().coerceIn(0, max(0, gridCols - 1)) + 1
                        val row = ((e2.y - padY) / cellH).toInt().coerceIn(0, max(0, gridRows - 1)) + 1
                        val btn = if (lines > 0) 65 else 64
                        repeat(min(abs(lines), 5)) {
                            callbacks?.onSendBytes("\u001b[<$btn;$col;${row}M".toByteArray())
                        }
                    } else {
                        callbacks?.onScrollDelta(lines)
                    }
                }
                return true
            }
        }
    )

    init {
        isFocusable = true
        isFocusableInTouchMode = true
        recomputeFontMetrics()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        blinkHandler.removeCallbacks(blinkTask)
        blinkHandler.postDelayed(blinkTask, 560L)
    }

    override fun onDetachedFromWindow() {
        blinkHandler.removeCallbacks(blinkTask)
        super.onDetachedFromWindow()
    }

    fun applyStyle(
        theme: TerminalTheme,
        accentHex: String,
        fontSizeSp: Float,
        cursorStyle: String,
    ) {
        this.theme = theme
        this.accentColor = Themes.resolveCursor(theme, accentHex)
        this.cursorStyle = cursorStyle
        if (abs(this.fontSizeSp - fontSizeSp) >= 0.05f) {
            setFontSizeSp(fontSizeSp, showHud = false)
        }
        invalidate()
    }

    fun setFontSizeSp(spVal: Float, showHud: Boolean = false) {
        fontSizeSp = spVal.coerceIn(8f, 24f)
        recomputeFontMetrics()
        if (showHud) {
            zoomHudText = "${fontSizeSp.roundToInt()}sp · ${gridCols}×${gridRows}"
            zoomHudUntilMs = System.currentTimeMillis() + 1100L
            postDelayed({ invalidate() }, 1150L)
        }
        recomputeGridAndNotify()
        invalidate()
    }

    fun updateFrame(newFrame: TerminalFrame) {
        this.frame = newFrame
        cursorBlinkOn = true
        val sb = newFrame.scrollbar
        val linesUp = if (!sb.atBottom && sb.total > sb.len) {
            (sb.total - (sb.offset + sb.len)).coerceAtLeast(1L).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
        } else {
            0
        }
        if (linesUp != lastScrollbackLinesUp) {
            lastScrollbackLinesUp = linesUp
            callbacks?.onScrollbackLinesChanged(linesUp)
        }
        invalidate()
    }

    fun clearFrame() {
        this.frame = null
        clearComposing()
        if (lastScrollbackLinesUp != 0) {
            lastScrollbackLinesUp = 0
            callbacks?.onScrollbackLinesChanged(0)
        }
        invalidate()
    }

    fun isAppCursorMode(): Boolean = frame?.modes?.appCursor == true

    fun visibleScreenText(): String {
        val f = frame ?: return ""
        val lines = ArrayList<String>(f.grid.size)
        for (r in f.grid.indices) {
            lines.add(extractRowText(r))
        }
        while (lines.isNotEmpty() && lines.last().isEmpty()) {
            lines.removeAt(lines.lastIndex)
        }
        return lines.joinToString("\n")
    }

    fun clearComposing() {
        val hadState = composingText.isNotEmpty() || composingCursor != 0 || composingStart != -1 || composingEnd != -1
        composingText = ""
        composingCursor = 0
        composingStart = -1
        composingEnd = -1
        batchEditDepth = 0
        if (hadState) {
            invalidate()
            notifyImeSelection()
        }
    }

    private fun notifyImeSelection() {
        if (batchEditDepth > 0) return
        val imm = context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager ?: return
        imm.updateSelection(this, composingCursor, composingCursor, composingStart, composingEnd)
    }

    fun showSoftKeyboard() {
        requestFocus()
        val imm = context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
        imm?.showSoftInput(this, InputMethodManager.SHOW_IMPLICIT)
    }

    fun restartInputForModeChange() {
        clearComposing()
        val imm = context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
        imm?.restartInput(this)
    }

    fun currentCols(): Int = max(20, gridCols)
    fun currentRows(): Int = max(8, gridRows)

    private fun recomputeFontMetrics() {
        // Use density-independent dp for the terminal grid (pinch-to-zoom / Settings
        // controls grid size directly so system 1.5x-2.0x fontScale never shatters TUI grids).
        textPaint.textSize = dp(fontSizeSp)
        textPaint.typeface = Typeface.MONOSPACE
        val fm = textPaint.fontMetrics
        cellW = max(6f, textPaint.measureText("M"))
        cellH = max(12f, ceil((fm.descent - fm.ascent + fm.leading) * 1.12f))
        baselineOffset = -fm.ascent + (cellH - (fm.descent - fm.ascent)) * 0.5f
        linePaint.strokeWidth = max(1.25f, dp(1.2f))
    }

    private fun recomputeGridAndNotify() {
        if (width <= 0 || height <= 0) return
        val usableW = max(cellW * 16f, width - padX * 2f)
        val usableH = max(cellH * 4f, height - padY * 2f)
        val cols = max(16, floor(usableW / cellW).toInt())
        val rows = max(4, floor(usableH / cellH).toInt())
        if (cols != gridCols || rows != gridRows) {
            gridCols = cols
            gridRows = rows
            callbacks?.onTerminalResize(cols, rows, cellW.roundToInt(), cellH.roundToInt())
        }
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        recomputeGridAndNotify()
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        var handled = scaleDetector.onTouchEvent(event)
        if (!scaleDetector.isInProgress) {
            handled = gestureDetector.onTouchEvent(event) || handled
        }
        return handled || super.onTouchEvent(event)
    }

    override fun onCheckIsTextEditor(): Boolean = true

    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection {
        clearComposing()
        pendingDeadAccent = 0
        val raw = callbacks?.isRawMode() == true
        outAttrs.imeOptions = EditorInfo.IME_FLAG_NO_FULLSCREEN or
            EditorInfo.IME_FLAG_NO_EXTRACT_UI or
            EditorInfo.IME_ACTION_NONE
        outAttrs.initialSelStart = 0
        outAttrs.initialSelEnd = 0
        outAttrs.inputType = if (raw) {
            InputType.TYPE_NULL
        } else {
            // Keep full native IME composition and candidate bars unlocked for all global
            // scripts (Chinese Pinyin/Zhuyin, Japanese Kana/Kanji, Korean Hangul, Arabic/RTL,
            // Indic/Thai, Vietnamese Telex/VNI, and European keyboards). Never set
            // TYPE_TEXT_VARIATION_VISIBLE_PASSWORD or TYPE_TEXT_FLAG_NO_SUGGESTIONS here,
            // which disable composition/candidate strips on Gboard, Samsung, and CJK IMEs.
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
        }
        return TerminalInputConnection(this)
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (handleHardwareKey(keyCode, event)) return true
        return super.onKeyDown(keyCode, event)
    }

    private fun handleHardwareKey(keyCode: Int, event: KeyEvent): Boolean {
        val appCur = frame?.modes?.appCursor == true
        val hwCtrl = event.isCtrlPressed
        val hwAlt = event.isAltPressed
        val hwMeta = event.isMetaPressed
        val shift = event.isShiftPressed

        // macOS (Meta/Cmd) & Ubuntu GNOME Terminal (Ctrl+Shift) desktop shortcuts.
        // Plain Ctrl+C (SIGINT), Ctrl+- / Ctrl+_ (readline undo), etc. stay untouched for CLI apps.
        val desktopChord = (hwCtrl && shift && !hwAlt) || (hwMeta && !hwCtrl && !hwAlt)
        if (desktopChord) {
            when (keyCode) {
                KeyEvent.KEYCODE_V -> {
                    if (event.repeatCount == 0) callbacks?.onShortcutPaste()
                    return true
                }
                KeyEvent.KEYCODE_C -> {
                    if (event.repeatCount == 0) callbacks?.onShortcutCopyScreen()
                    return true
                }
                KeyEvent.KEYCODE_F -> {
                    if (event.repeatCount == 0) callbacks?.onShortcutSearch()
                    return true
                }
                KeyEvent.KEYCODE_T -> {
                    if (event.repeatCount == 0) callbacks?.onShortcutNewTab()
                    return true
                }
                KeyEvent.KEYCODE_W -> {
                    if (event.repeatCount == 0) callbacks?.onShortcutCloseTab()
                    return true
                }
                KeyEvent.KEYCODE_EQUALS, KeyEvent.KEYCODE_PLUS, KeyEvent.KEYCODE_NUMPAD_ADD -> {
                    callbacks?.onShortcutZoom(1f, false)
                    return true
                }
                KeyEvent.KEYCODE_MINUS, KeyEvent.KEYCODE_NUMPAD_SUBTRACT -> {
                    callbacks?.onShortcutZoom(-1f, false)
                    return true
                }
                KeyEvent.KEYCODE_0, KeyEvent.KEYCODE_NUMPAD_0 -> {
                    if (event.repeatCount == 0) callbacks?.onShortcutZoom(0f, true)
                    return true
                }
            }
        }
        if ((hwCtrl || hwMeta) && !hwAlt && keyCode == KeyEvent.KEYCODE_TAB) {
            if (event.repeatCount == 0) callbacks?.onShortcutNextTab(reverse = shift)
            return true
        }

        val ctrl = hwCtrl || (callbacks?.consumeStickyCtrl() == true)
        val alt = hwAlt || (callbacks?.consumeStickyAlt() == true)

        val seq: ByteArray? = when (keyCode) {
            KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> byteArrayOf('\r'.code.toByte())
            KeyEvent.KEYCODE_DEL -> if (alt) byteArrayOf(0x1B, 0x7F) else byteArrayOf(0x7F)
            KeyEvent.KEYCODE_FORWARD_DEL -> encodeCsiTilde(3, ctrl, alt, shift)
            KeyEvent.KEYCODE_INSERT -> encodeCsiTilde(2, ctrl, alt, shift)
            KeyEvent.KEYCODE_TAB -> if (shift) "\u001b[Z".toByteArray() else byteArrayOf('\t'.code.toByte())
            KeyEvent.KEYCODE_ESCAPE -> byteArrayOf(0x1B)
            KeyEvent.KEYCODE_DPAD_UP -> encodeCsiLetter('A', appCur, ctrl, alt, shift)
            KeyEvent.KEYCODE_DPAD_DOWN -> encodeCsiLetter('B', appCur, ctrl, alt, shift)
            KeyEvent.KEYCODE_DPAD_RIGHT -> encodeCsiLetter('C', appCur, ctrl, alt, shift)
            KeyEvent.KEYCODE_DPAD_LEFT -> encodeCsiLetter('D', appCur, ctrl, alt, shift)
            KeyEvent.KEYCODE_MOVE_HOME -> encodeCsiLetter('H', false, ctrl, alt, shift)
            KeyEvent.KEYCODE_MOVE_END -> encodeCsiLetter('F', false, ctrl, alt, shift)
            KeyEvent.KEYCODE_PAGE_UP -> encodeCsiTilde(5, ctrl, alt, shift)
            KeyEvent.KEYCODE_PAGE_DOWN -> encodeCsiTilde(6, ctrl, alt, shift)
            KeyEvent.KEYCODE_F1 -> encodeSs3Function('P', ctrl, alt, shift)
            KeyEvent.KEYCODE_F2 -> encodeSs3Function('Q', ctrl, alt, shift)
            KeyEvent.KEYCODE_F3 -> encodeSs3Function('R', ctrl, alt, shift)
            KeyEvent.KEYCODE_F4 -> encodeSs3Function('S', ctrl, alt, shift)
            KeyEvent.KEYCODE_F5 -> encodeCsiTilde(15, ctrl, alt, shift)
            KeyEvent.KEYCODE_F6 -> encodeCsiTilde(17, ctrl, alt, shift)
            KeyEvent.KEYCODE_F7 -> encodeCsiTilde(18, ctrl, alt, shift)
            KeyEvent.KEYCODE_F8 -> encodeCsiTilde(19, ctrl, alt, shift)
            KeyEvent.KEYCODE_F9 -> encodeCsiTilde(20, ctrl, alt, shift)
            KeyEvent.KEYCODE_F10 -> encodeCsiTilde(21, ctrl, alt, shift)
            KeyEvent.KEYCODE_F11 -> encodeCsiTilde(23, ctrl, alt, shift)
            KeyEvent.KEYCODE_F12 -> encodeCsiTilde(24, ctrl, alt, shift)
            else -> {
                var uni = event.unicodeChar
                if (uni == 0 && (ctrl || alt)) {
                    // Physical keyboards often zero out unicodeChar when Ctrl/Alt is held;
                    // read the unmodified character so Ctrl+C / Alt+B work reliably.
                    val baseMeta = event.metaState and (KeyEvent.META_CTRL_MASK or KeyEvent.META_ALT_MASK).inv()
                    uni = event.getUnicodeChar(baseMeta)
                }
                if ((uni and KeyCharacterMap.COMBINING_ACCENT) != 0) {
                    val accent = uni and KeyCharacterMap.COMBINING_ACCENT_MASK
                    pendingDeadAccent = if (pendingDeadAccent != 0) {
                        val combined = KeyCharacterMap.getDeadChar(pendingDeadAccent, accent)
                        if (combined != 0) combined else accent
                    } else {
                        accent
                    }
                    return true
                }
                if (uni != 0) {
                    val cp = if (pendingDeadAccent != 0) {
                        val combined = KeyCharacterMap.getDeadChar(pendingDeadAccent, uni)
                        pendingDeadAccent = 0
                        if (combined != 0) combined else uni
                    } else {
                        uni
                    }
                    if (Character.isValidCodePoint(cp)) {
                        applyModifiers(String(Character.toChars(cp)), ctrl, alt)
                    } else {
                        null
                    }
                } else {
                    null
                }
            }
        }
        if (seq != null) {
            pendingDeadAccent = 0
            clearComposing()
            callbacks?.onSendBytes(seq)
            return true
        }
        return false
    }

    internal fun applyModifiers(text: String, ctrl: Boolean, alt: Boolean): ByteArray {
        val normalized = Normalizer.normalize(text, Normalizer.Form.NFC)
        if (ctrl && normalized.length == 1) {
            val ch = normalized[0]
            val code = when {
                ch in 'a'..'z' -> (ch.code - 'a'.code + 1)
                ch in 'A'..'Z' -> (ch.code - 'A'.code + 1)
                ch == '[' -> 0x1B
                ch == '\\' -> 0x1C
                ch == ']' -> 0x1D
                ch == '^' || ch == '6' -> 0x1E
                ch == '_' || ch == '-' -> 0x1F
                ch == ' ' || ch == '@' || ch == '2' -> 0x00
                else -> -1
            }
            if (code >= 0) {
                return if (alt) byteArrayOf(0x1B, code.toByte()) else byteArrayOf(code.toByte())
            }
        }
        val raw = normalized.toByteArray(Charsets.UTF_8)
        return if (alt) byteArrayOf(0x1B) + raw else raw
    }

    private fun extractRowText(rowIdx: Int): String {
        val f = frame ?: return ""
        if (rowIdx !in f.grid.indices) return ""
        val sb = StringBuilder()
        for (cell in f.grid[rowIdx]) {
            if (cell.wide == CompactCell.WIDE_SPACER_TAIL || cell.wide == CompactCell.WIDE_SPACER_HEAD) continue
            sb.append(cell.grapheme.ifEmpty { " " })
        }
        return sb.toString().trimEnd()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)

        // 1. Background fill
        canvas.drawColor(theme.bg)

        val f = frame ?: return
        val grid = f.grid
        val rows = grid.size

        // 2. Render cells row by row (with UAX #9 BiDi visual mapping on rows containing RTL)
        var cursorVisualX = f.cursor.x
        for (r in 0 until rows) {
            val rowCells = grid[r]
            val yTop = padY + r * cellH
            val yBase = yTop + baselineOffset

            val bidiMap = computeRowBiDiMap(rowCells)
            if (bidiMap != null && r == f.cursor.y && f.cursor.x in bidiMap.logicalToVisual.indices) {
                cursorVisualX = bidiMap.logicalToVisual[f.cursor.x]
            }

            // Pass 2a: Paint cell backgrounds and decorations at exact visual column
            // so styled blanks, CJK wrap spacers (WIDE_SPACER_HEAD), and BiDi RTL runs
            // all preserve their exact background color and line decorations.
            for (cIdx in rowCells.indices) {
                val cell = rowCells[cIdx]
                if (cell.wide == CompactCell.WIDE_SPACER_TAIL) continue
                val visCol = bidiMap?.logicalToVisual?.get(cIdx) ?: cIdx
                val span = if (cell.wide == CompactCell.WIDE_DOUBLE) 2 else 1
                val xLeft = padX + visCol * cellW
                val wPx = cellW * span

                var fgColor = if (cell.fg != 0) CompactCell.toArgb(cell.fg) else theme.fg
                var bgColor = if (cell.bg != 0) CompactCell.toArgb(cell.bg) else Color.TRANSPARENT
                if (cell.inverse) {
                    val tmpFg = fgColor
                    fgColor = if (bgColor != Color.TRANSPARENT) bgColor else theme.bg
                    bgColor = tmpFg
                }
                if (bgColor != Color.TRANSPARENT) {
                    bgPaint.color = bgColor
                    canvas.drawRect(xLeft, yTop, xLeft + wPx + 0.5f, yTop + cellH + 0.5f, bgPaint)
                }
                if (!cell.invisible) {
                    val alpha = if (cell.faint) 150 else 255
                    val resolvedFg = (fgColor and 0x00FFFFFF) or (alpha shl 24)
                    if (cell.underline != 0) {
                        val ulColor = if (cell.ul != 0) CompactCell.toArgb(cell.ul) else resolvedFg
                        drawUnderline(canvas, cell.underline, xLeft, yTop + cellH - dp(2f), wPx, ulColor)
                    }
                    if (cell.strikethrough) {
                        linePaint.color = resolvedFg
                        linePaint.pathEffect = null
                        val mid = yTop + cellH * 0.52f
                        canvas.drawLine(xLeft, mid, xLeft + wPx, mid, linePaint)
                    }
                    if (cell.overline) {
                        linePaint.color = resolvedFg
                        linePaint.pathEffect = null
                        canvas.drawLine(xLeft, yTop + dp(1f), xLeft + wPx, yTop + dp(1f), linePaint)
                    }
                }
            }

            // Pass 2b: Draw glyphs in visual order. Contiguous RTL runs are shaped as a unit
            // via HarfBuzz so Arabic/Persian cursive ligatures stay connected inside their
            // exact BiDi visual span while matching cursor & decoration coordinates.
            val totalCols = rowCells.size
            var v = 0
            while (v < totalCols) {
                val logicalIdx = bidiMap?.visualToLogical?.get(v) ?: v
                val cell = rowCells[logicalIdx]
                if (cell.wide == CompactCell.WIDE_SPACER_TAIL || cell.wide == CompactCell.WIDE_SPACER_HEAD) {
                    v++
                    continue
                }

                if (bidiMap != null && bidiMap.isRtlVisual[v] && !cell.invisible) {
                    // Collect the full contiguous RTL visual span so HarfBuzz keeps full
                    // Arabic/Persian cursive joining context across foreground/background
                    // color boundaries and applies UAX #9 bracket mirroring with isRtl=true.
                    val spanStart = v
                    var spanEnd = v
                    while (spanEnd + 1 < totalCols && bidiMap.isRtlVisual[spanEnd + 1]) {
                        spanEnd++
                    }

                    // Build logical string for [spanStart..spanEnd] and record char offset per visual col.
                    val spanLen = spanEnd - spanStart + 1
                    val colCharStart = IntArray(spanLen)
                    val colCharEnd = IntArray(spanLen)
                    val sb = StringBuilder(spanLen)
                    for (pos in spanEnd downTo spanStart) {
                        val c = rowCells[bidiMap.visualToLogical[pos]]
                        val idx = pos - spanStart
                        val startOff = sb.length
                        if (c.wide != CompactCell.WIDE_SPACER_TAIL && c.wide != CompactCell.WIDE_SPACER_HEAD) {
                            sb.append(if (c.invisible) " " else c.grapheme.ifEmpty { " " })
                        }
                        colCharStart[idx] = startOff
                        colCharEnd[idx] = sb.length
                    }
                    val fullRtlText = sb.toString()

                    // Draw styled visual sub-runs within [spanStart..spanEnd] using drawTextRun
                    // with full span context [0, fullRtlText.length) and explicit isRtl = true.
                    var sv = spanStart
                    while (sv <= spanEnd) {
                        val baseCell = rowCells[bidiMap.visualToLogical[sv]]
                        if (baseCell.wide == CompactCell.WIDE_SPACER_TAIL || baseCell.wide == CompactCell.WIDE_SPACER_HEAD) {
                            sv++
                            continue
                        }
                        var svEnd = sv
                        var k = sv + 1
                        while (k <= spanEnd) {
                            val nextCell = rowCells[bidiMap.visualToLogical[k]]
                            if (nextCell.wide == CompactCell.WIDE_SPACER_TAIL) {
                                svEnd = k
                                k++
                                continue
                            }
                            if (nextCell.wide == CompactCell.WIDE_SPACER_HEAD) break
                            if (nextCell.fg != baseCell.fg || nextCell.bg != baseCell.bg || nextCell.flags != baseCell.flags) break
                            svEnd = k
                            k++
                        }

                        if (!baseCell.invisible && fullRtlText.isNotEmpty()) {
                            // Logical slice for visual [sv..svEnd] runs from colCharStart[svEnd] to colCharEnd[sv].
                            val subCharStart = colCharStart[svEnd - spanStart]
                            val subCharEnd = colCharEnd[sv - spanStart]
                            if (subCharEnd > subCharStart) {
                                val subCols = svEnd - sv + 1
                                val xStart = padX + sv * cellW
                                val runWidthPx = subCols * cellW

                                var fgColor = if (baseCell.fg != 0) CompactCell.toArgb(baseCell.fg) else theme.fg
                                val bgColor = if (baseCell.bg != 0) CompactCell.toArgb(baseCell.bg) else Color.TRANSPARENT
                                if (baseCell.inverse) {
                                    fgColor = if (bgColor != Color.TRANSPARENT) bgColor else theme.bg
                                }
                                val alpha = if (baseCell.faint) 150 else 255
                                textPaint.color = (fgColor and 0x00FFFFFF) or (alpha shl 24)
                                textPaint.typeface = when {
                                    baseCell.bold && baseCell.italic -> boldItalicTypeface
                                    baseCell.bold -> boldTypeface
                                    baseCell.italic -> italicTypeface
                                    else -> Typeface.MONOSPACE
                                }
                                val measured = textPaint.getRunAdvance(
                                    fullRtlText, subCharStart, subCharEnd,
                                    0, fullRtlText.length, true, subCharEnd
                                )
                                if (measured > runWidthPx && measured > 0f) {
                                    val scale = (runWidthPx / measured).coerceAtLeast(0.55f)
                                    canvas.save()
                                    canvas.translate(xStart, yBase)
                                    canvas.scale(scale, 1f)
                                    canvas.drawTextRun(
                                        fullRtlText, subCharStart, subCharEnd,
                                        0, fullRtlText.length, 0f, 0f, true, textPaint
                                    )
                                    canvas.restore()
                                } else {
                                    val drawX = xStart + max(0f, runWidthPx - measured)
                                    canvas.drawTextRun(
                                        fullRtlText, subCharStart, subCharEnd,
                                        0, fullRtlText.length, drawX, yBase, true, textPaint
                                    )
                                }
                            }
                        }
                        sv = svEnd + 1
                    }
                    v = spanEnd + 1
                    continue
                }

                val span = if (cell.wide == CompactCell.WIDE_DOUBLE) 2 else 1
                val xLeft = padX + v * cellW
                val wPx = cellW * span

                var fgColor = if (cell.fg != 0) CompactCell.toArgb(cell.fg) else theme.fg
                val bgColor = if (cell.bg != 0) CompactCell.toArgb(cell.bg) else Color.TRANSPARENT
                if (cell.inverse) {
                    fgColor = if (bgColor != Color.TRANSPARENT) bgColor else theme.bg
                }

                val g = cell.grapheme
                if (g.isNotEmpty() && !cell.invisible) {
                    val alpha = if (cell.faint) 150 else 255
                    val resolvedFg = (fgColor and 0x00FFFFFF) or (alpha shl 24)
                    val cp = g.codePointAt(0)

                    if (g.length == 1 && drawGeometricGlyph(canvas, cp, xLeft, yTop, wPx, cellH, resolvedFg)) {
                        // Rendered pixel-crisp via vector geometry
                    } else {
                        textPaint.color = resolvedFg
                        textPaint.typeface = when {
                            cell.bold && cell.italic -> boldItalicTypeface
                            cell.bold -> boldTypeface
                            cell.italic -> italicTypeface
                            else -> Typeface.MONOSPACE
                        }
                        val measured = textPaint.measureText(g)
                        if (measured > wPx * 1.06f && measured > 0f) {
                            // Keep wide CJK / Emoji ZWJ / complex clusters inside exact column slot!
                            val scale = (wPx / measured).coerceAtLeast(0.55f)
                            canvas.save()
                            canvas.translate(xLeft, yBase)
                            canvas.scale(scale, 1f)
                            canvas.drawText(g, 0f, 0f, textPaint)
                            canvas.restore()
                        } else {
                            canvas.drawText(g, xLeft, yBase, textPaint)
                        }
                    }
                }
                v++
            }
        }

        // 3. Cursor (mapped to visual column on BiDi RTL rows)
        val cur = f.cursor
        if (cur.visible && (!cur.blinking || cursorBlinkOn)) {
            val cx = padX + cursorVisualX * cellW
            val cy = padY + cur.y * cellH
            bgPaint.color = accentColor
            when (cursorStyle) {
                "bar" -> canvas.drawRect(cx, cy + dp(1f), cx + max(dp(2f), cellW * 0.16f), cy + cellH - dp(1f), bgPaint)
                "underline" -> canvas.drawRect(cx, cy + cellH - dp(2.5f), cx + cellW, cy + cellH, bgPaint)
                else -> {
                    bgPaint.alpha = 180
                    canvas.drawRect(cx, cy, cx + cellW, cy + cellH, bgPaint)
                    bgPaint.alpha = 255
                }
            }
        }

        // 4. Floating IME Pre-edit Pill (Pinyin, Kana/Kanji, Hangul, Indic, Arabic, Vietnamese, etc.)
        if (composingText.isNotEmpty()) {
            drawComposingOverlay(canvas, cursorVisualX, cur.y)
        }

        // 5. Pinch-to-Zoom HUD pill (scrollback Jump-to-Bottom is a real 48dp Android overlay button)
        if (zoomHudText.isNotEmpty() && System.currentTimeMillis() < zoomHudUntilMs) {
            val tw = hudTextPaint.measureText(zoomHudText)
            val pw = tw + dp(20f)
            val ph = dp(28f)
            rectTmp.set((width - pw) * 0.5f, dp(12f), (width + pw) * 0.5f, dp(12f) + ph)
            pillPaint.color = theme.surface
            pillBorderPaint.color = accentColor
            canvas.drawRoundRect(rectTmp, dp(KeyrookTokens.RADIUS_CONTROL_DP.toFloat()), dp(KeyrookTokens.RADIUS_CONTROL_DP.toFloat()), pillPaint)
            canvas.drawRoundRect(rectTmp, dp(KeyrookTokens.RADIUS_CONTROL_DP.toFloat()), dp(KeyrookTokens.RADIUS_CONTROL_DP.toFloat()), pillBorderPaint)
            hudTextPaint.color = theme.fg
            val fm = hudTextPaint.fontMetrics
            val ty = rectTmp.centerY() - (fm.ascent + fm.descent) * 0.5f
            canvas.drawText(zoomHudText, rectTmp.left + dp(10f), ty, hudTextPaint)
        }
    }

    private fun drawComposingOverlay(canvas: Canvas, cursorCol: Int, cursorRow: Int) {
        textPaint.typeface = Typeface.MONOSPACE
        textPaint.color = theme.fg
        val pad = dp(6f)
        val tw = textPaint.measureText(composingText)
        val boxW = max(cellW, tw + pad * 2f)
        val boxH = cellH + dp(4f)
        val rawX = padX + cursorCol * cellW
        val x = rawX.coerceIn(dp(4f), max(dp(4f), width - boxW - dp(4f)))
        val y = (padY + cursorRow * cellH - dp(2f)).coerceIn(dp(4f), max(dp(4f), height - boxH - dp(4f)))

        rectTmp.set(x, y, x + boxW, y + boxH)
        pillPaint.color = theme.surface
        pillBorderPaint.color = accentColor
        canvas.drawRoundRect(rectTmp, dp(6f), dp(6f), pillPaint)
        canvas.drawRoundRect(rectTmp, dp(6f), dp(6f), pillBorderPaint)
        canvas.drawText(composingText, x + pad, y + dp(2f) + baselineOffset, textPaint)

        // Underline inside composing box
        linePaint.color = accentColor
        linePaint.pathEffect = null
        canvas.drawLine(x + pad, y + boxH - dp(3f), x + boxW - pad, y + boxH - dp(3f), linePaint)
    }

    private fun drawUnderline(canvas: Canvas, style: Int, x: Float, y: Float, w: Float, color: Int) {
        linePaint.color = color
        linePaint.pathEffect = when (style) {
            4 -> DashPathEffect(floatArrayOf(dp(1.5f), dp(2f)), 0f)
            5 -> DashPathEffect(floatArrayOf(dp(4f), dp(2.5f)), 0f)
            else -> null
        }
        when (style) {
            2 -> {
                canvas.drawLine(x, y - dp(1.5f), x + w, y - dp(1.5f), linePaint)
                canvas.drawLine(x, y + dp(0.8f), x + w, y + dp(0.8f), linePaint)
            }
            3 -> {
                curlyPath.reset()
                val amp = dp(1.3f)
                val step = max(dp(3f), w / 3f)
                curlyPath.moveTo(x, y)
                var cx = x
                var up = true
                while (cx < x + w) {
                    val nx = min(x + w, cx + step)
                    val mx = (cx + nx) * 0.5f
                    curlyPath.quadTo(mx, if (up) y - amp else y + amp, nx, y)
                    cx = nx
                    up = !up
                }
                canvas.drawPath(curlyPath, linePaint)
            }
            else -> canvas.drawLine(x, y, x + w, y, linePaint)
        }
        linePaint.pathEffect = null
    }

    /**
     * Pixel-crisp geometric renderer for common Unicode Box Drawing & Block Elements
     * so TUI tables (tmux, btop, htop, lazygit, neovim) join cleanly at any DPI.
     */
    private fun drawGeometricGlyph(
        canvas: Canvas,
        cp: Int,
        x: Float,
        y: Float,
        w: Float,
        h: Float,
        color: Int,
    ): Boolean {
        val mx = x + w * 0.5f
        val my = y + h * 0.5f
        val x2 = x + w
        val y2 = y + h

        // Full / half / fractional block elements (U+2580..U+258F)
        if (cp in 0x2580..0x258F) {
            bgPaint.color = color
            when (cp) {
                0x2580 -> canvas.drawRect(x, y, x2, my, bgPaint) // ▀
                0x2584 -> canvas.drawRect(x, my, x2, y2, bgPaint) // ▄
                0x2588 -> canvas.drawRect(x, y, x2 + 0.5f, y2 + 0.5f, bgPaint) // █
                0x258C -> canvas.drawRect(x, y, mx, y2, bgPaint) // ▌
                0x2590 -> canvas.drawRect(mx, y, x2, y2, bgPaint) // ▐
                else -> {
                    if (cp in 0x2581..0x2587) {
                        val frac = (cp - 0x2580) / 8f
                        canvas.drawRect(x, y2 - h * frac, x2 + 0.5f, y2 + 0.5f, bgPaint)
                    } else if (cp in 0x2589..0x258F) {
                        val frac = (0x2590 - cp) / 8f
                        canvas.drawRect(x, y, x + w * frac, y2 + 0.5f, bgPaint)
                    } else {
                        return false
                    }
                }
            }
            return true
        }

        // Light / heavy / rounded single box-drawing lines
        val mask = when (cp) {
            0x2500, 0x2501 -> 0b0011 // ─ ━ (L+R)
            0x2502, 0x2503 -> 0b1100 // │ ┃ (U+D)
            0x250C, 0x250F, 0x256D -> 0b0101 // ┌ ┏ ╭ (D+R)
            0x2510, 0x2513, 0x256E -> 0b0110 // ┐ ┓ ╮ (D+L)
            0x2514, 0x2517, 0x2570 -> 0b1001 // └ ┗ ╰ (U+R)
            0x2518, 0x251B, 0x256F -> 0b1010 // ┘ ┛ ╯ (U+L)
            0x251C, 0x2523 -> 0b1101 // ├ ┣ (U+D+R)
            0x2524, 0x252B -> 0b1110 // ┤ ┫ (U+D+L)
            0x252C, 0x2533 -> 0b0111 // ┬ ┳ (D+L+R)
            0x2534, 0x253B -> 0b1011 // ┴ ┻ (U+L+R)
            0x253C, 0x254B -> 0b1111 // ┼ ╋ (U+D+L+R)
            else -> return false
        }
        val heavy = cp == 0x2501 || cp == 0x2503 || cp == 0x250F || cp == 0x2513 ||
            cp == 0x2517 || cp == 0x251B || cp == 0x2523 || cp == 0x252B ||
            cp == 0x2533 || cp == 0x253B || cp == 0x254B
        val savedW = linePaint.strokeWidth
        linePaint.color = color
        linePaint.pathEffect = null
        linePaint.strokeWidth = if (heavy) max(dp(2.2f), savedW * 1.8f) else savedW

        if ((mask and 0b0001) != 0) canvas.drawLine(mx, my, x2, my, linePaint) // R
        if ((mask and 0b0010) != 0) canvas.drawLine(x, my, mx, my, linePaint) // L
        if ((mask and 0b0100) != 0) canvas.drawLine(mx, my, mx, y2, linePaint) // D
        if ((mask and 0b1000) != 0) canvas.drawLine(mx, y, mx, my, linePaint) // U

        linePaint.strokeWidth = savedW
        return true
    }

    private fun dp(v: Float): Float =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, resources.displayMetrics)

    private fun sp(v: Float): Float =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, v, resources.displayMetrics)

    private inner class TerminalInputConnection(target: TerminalView) :
        BaseInputConnection(target, false) {

        override fun getEditable(): Editable? = null

        override fun getTextBeforeCursor(length: Int, flags: Int): CharSequence {
            if (length <= 0 || composingText.isEmpty()) return ""
            val end = composingCursor.coerceIn(0, composingText.length)
            val start = max(0, end - length)
            return composingText.substring(start, end)
        }

        override fun getTextAfterCursor(length: Int, flags: Int): CharSequence {
            if (length <= 0 || composingText.isEmpty()) return ""
            val start = composingCursor.coerceIn(0, composingText.length)
            val safeLen = length.coerceAtMost(composingText.length - start)
            val end = start + safeLen
            return composingText.substring(start, end)
        }

        override fun getSelectedText(flags: Int): CharSequence? = null

        @RequiresApi(Build.VERSION_CODES.S)
        override fun getSurroundingText(beforeLength: Int, afterLength: Int, flags: Int): SurroundingText {
            val cur = composingCursor.coerceIn(0, composingText.length)
            val safeBefore = beforeLength.coerceAtLeast(0).coerceAtMost(cur)
            val safeAfter = afterLength.coerceAtLeast(0).coerceAtMost(composingText.length - cur)
            val start = cur - safeBefore
            val end = cur + safeAfter
            val slice = composingText.substring(start, end)
            val relCur = cur - start
            return SurroundingText(slice, relCur, relCur, start)
        }

        override fun beginBatchEdit(): Boolean {
            batchEditDepth++
            return true
        }

        override fun endBatchEdit(): Boolean {
            if (batchEditDepth > 0) {
                batchEditDepth--
                if (batchEditDepth == 0) {
                    notifyImeSelection()
                }
            }
            return batchEditDepth > 0
        }

        override fun setComposingRegion(start: Int, end: Int): Boolean {
            if (composingText.isEmpty()) return false
            val a = min(start, end).coerceIn(0, composingText.length)
            val b = max(start, end).coerceIn(0, composingText.length)
            if (a == b) {
                // Android InputConnection contract: empty region ends composition and leaves cursor in place.
                composingStart = -1
                composingEnd = -1
            } else {
                composingStart = a
                composingEnd = b
            }
            invalidate()
            // Per Android contract, setComposingRegion must NOT trigger updateSelection().
            return true
        }

        override fun setComposingText(text: CharSequence?, newCursorPosition: Int): Boolean {
            val s = text?.toString().orEmpty()
            // Track pre-edit cleanly across all global IMEs (Pinyin, Kana/Kanji, Hangul,
            // Indic, Arabic, Vietnamese Telex/VNI); never emit here so commitText /
            // finishComposingText never duplicates text.
            val repStart: Int
            val repEnd: Int
            if (composingStart in 0..composingText.length && composingEnd in composingStart..composingText.length) {
                repStart = composingStart
                repEnd = composingEnd
            } else {
                repStart = composingCursor.coerceIn(0, composingText.length)
                repEnd = repStart
            }
            val updated = composingText.substring(0, repStart) + s + composingText.substring(repEnd)
            composingText = updated
            if (s.isEmpty()) {
                composingStart = -1
                composingEnd = -1
            } else {
                composingStart = repStart
                composingEnd = repStart + s.length
            }
            composingCursor = if (newCursorPosition > 0) {
                (repStart + s.length + newCursorPosition - 1).coerceIn(0, updated.length)
            } else {
                (repStart + newCursorPosition).coerceIn(0, updated.length)
            }
            invalidate()
            notifyImeSelection()
            return true
        }

        override fun finishComposingText(): Boolean {
            if (composingText.isNotEmpty()) {
                val toCommit = composingText
                composingText = ""
                composingCursor = 0
                composingStart = -1
                composingEnd = -1
                invalidate()
                notifyImeSelection()
                emitCommitted(toCommit)
            } else if (composingStart != -1 || composingEnd != -1) {
                composingStart = -1
                composingEnd = -1
                notifyImeSelection()
            }
            return true
        }

        override fun commitText(text: CharSequence?, newCursorPosition: Int): Boolean {
            val s = text?.toString().orEmpty()
            val repStart: Int
            val repEnd: Int
            if (composingStart in 0..composingText.length && composingEnd in composingStart..composingText.length) {
                repStart = composingStart
                repEnd = composingEnd
            } else {
                repStart = composingCursor.coerceIn(0, composingText.length)
                repEnd = repStart
            }
            val finalText = composingText.substring(0, repStart) + s + composingText.substring(repEnd)
            composingText = ""
            composingCursor = 0
            composingStart = -1
            composingEnd = -1
            invalidate()
            notifyImeSelection()
            if (finalText.isNotEmpty()) {
                emitCommitted(finalText)
            }
            return true
        }

        override fun commitCompletion(text: CompletionInfo?): Boolean {
            val s = text?.text?.toString().orEmpty()
            if (s.isNotEmpty()) {
                return commitText(s, 1)
            }
            return true
        }

        override fun closeConnection() {
            clearComposing()
            super.closeConnection()
        }

        override fun deleteSurroundingText(beforeLength: Int, afterLength: Int): Boolean {
            if (beforeLength <= 0 && afterLength <= 0) return true
            if (composingText.isNotEmpty()) {
                val cur = composingCursor.coerceIn(0, composingText.length)
                val safeBefore = beforeLength.coerceAtLeast(0).coerceAtMost(cur)
                val safeAfter = afterLength.coerceAtLeast(0).coerceAtMost(composingText.length - cur)
                var delStart = cur - safeBefore
                if (delStart > 0 && delStart < composingText.length &&
                    Character.isLowSurrogate(composingText[delStart]) &&
                    Character.isHighSurrogate(composingText[delStart - 1])
                ) {
                    delStart--
                }
                var delEnd = cur + safeAfter
                if (delEnd > 0 && delEnd < composingText.length &&
                    Character.isLowSurrogate(composingText[delEnd]) &&
                    Character.isHighSurrogate(composingText[delEnd - 1])
                ) {
                    delEnd++
                }
                composingText = composingText.substring(0, delStart) + composingText.substring(delEnd)
                composingCursor = delStart
                adjustComposingSpanAfterDelete(delStart, delEnd)
                invalidate()
                notifyImeSelection()
                return true
            }
            if (beforeLength > 0) {
                callbacks?.onSendBytes(ByteArray(min(beforeLength, 64)) { 0x7F })
            }
            if (afterLength > 0) {
                val fwd = "\u001b[3~".repeat(min(afterLength, 64))
                callbacks?.onSendBytes(fwd.toByteArray(Charsets.UTF_8))
            }
            return true
        }

        override fun deleteSurroundingTextInCodePoints(beforeLength: Int, afterLength: Int): Boolean {
            if (beforeLength <= 0 && afterLength <= 0) return true
            if (composingText.isNotEmpty()) {
                val cur = composingCursor.coerceIn(0, composingText.length)
                val midSurrogate = cur > 0 && cur < composingText.length &&
                    Character.isLowSurrogate(composingText[cur]) &&
                    Character.isHighSurrogate(composingText[cur - 1])
                var delStart = cur
                var delEnd = cur
                var remBefore = max(0, beforeLength)
                var remAfter = max(0, afterLength)
                if (midSurrogate) {
                    // Never split an emoji surrogate pair: consume the whole pair once
                    // and satisfy up to 1 code point from each requested side touching it.
                    delStart = cur - 1
                    delEnd = cur + 1
                    if (remBefore > 0) remBefore--
                    if (remAfter > 0) remAfter--
                }
                while (delStart > 0 && remBefore > 0) {
                    delStart = composingText.offsetByCodePoints(delStart, -1)
                    remBefore--
                }
                while (delEnd < composingText.length && remAfter > 0) {
                    delEnd = composingText.offsetByCodePoints(delEnd, 1)
                    remAfter--
                }
                composingText = composingText.substring(0, delStart) + composingText.substring(delEnd)
                composingCursor = delStart
                adjustComposingSpanAfterDelete(delStart, delEnd)
                invalidate()
                notifyImeSelection()
                return true
            }
            if (beforeLength > 0) {
                callbacks?.onSendBytes(ByteArray(min(beforeLength, 64)) { 0x7F })
            }
            if (afterLength > 0) {
                val fwd = "\u001b[3~".repeat(min(afterLength, 64))
                callbacks?.onSendBytes(fwd.toByteArray(Charsets.UTF_8))
            }
            return true
        }

        private fun adjustComposingSpanAfterDelete(delStart: Int, delEnd: Int) {
            if (composingText.isEmpty()) {
                composingStart = -1
                composingEnd = -1
                return
            }
            if (composingStart >= 0 && composingEnd >= composingStart) {
                val removed = delEnd - delStart
                val ns = when {
                    composingStart >= delEnd -> composingStart - removed
                    composingStart > delStart -> delStart
                    else -> composingStart
                }
                val ne = when {
                    composingEnd >= delEnd -> composingEnd - removed
                    composingEnd > delStart -> delStart
                    else -> composingEnd
                }
                if (ne > ns) {
                    composingStart = ns.coerceIn(0, composingText.length)
                    composingEnd = ne.coerceIn(composingStart, composingText.length)
                } else {
                    composingStart = -1
                    composingEnd = -1
                }
            }
        }

        override fun sendKeyEvent(event: KeyEvent): Boolean {
            if (event.action == KeyEvent.ACTION_DOWN) {
                if (event.keyCode == KeyEvent.KEYCODE_DEL && composingText.isNotEmpty()) {
                    return deleteSurroundingTextInCodePoints(1, 0)
                }
                if (event.keyCode == KeyEvent.KEYCODE_FORWARD_DEL && composingText.isNotEmpty()) {
                    return deleteSurroundingTextInCodePoints(0, 1)
                }
                if (handleHardwareKey(event.keyCode, event)) return true
            }
            return super.sendKeyEvent(event)
        }

        private fun emitCommitted(rawText: String) {
            val ctrl = callbacks?.consumeStickyCtrl() == true
            val alt = callbacks?.consumeStickyAlt() == true
            val normalized = Normalizer.normalize(rawText, Normalizer.Form.NFC)
            // Translate newline from soft keyboard Enter key into CR for PTYs.
            val mapped = normalized.replace("\n", "\r")
            if (ctrl || alt) {
                callbacks?.onSendBytes(applyModifiers(mapped, ctrl, alt))
            } else {
                callbacks?.onSendText(mapped)
            }
        }
    }

    internal data class RowBiDiMap(
        val logicalToVisual: IntArray,
        val visualToLogical: IntArray,
        val isRtlVisual: BooleanArray,
    )

    companion object {
        private val URL_REGEX = Regex("""https?://[^\s<>"')\]}]+""")

        /**
         * Computes UAX #9 BiDi visual-to-logical and logical-to-visual column maps for a
         * terminal row. Returns null (zero-allocation fast path) when the row contains no
         * RTL characters.
         */
        internal fun computeRowBiDiMap(rowCells: Array<CompactCell>): RowBiDiMap? {
            val n = rowCells.size
            if (n == 0) return null
            var hasRtl = false
            for (i in 0 until n) {
                if (isRtlGrapheme(rowCells[i].grapheme)) {
                    hasRtl = true
                    break
                }
            }
            if (!hasRtl) return null

            // Represent each cell by one representative BMP char preserving exact Unicode
            // BiDi directionality class (including neutral emoji and supplementary RTL
            // scripts) without feeding unpaired UTF-16 surrogates into java.text.Bidi.
            val chars = CharArray(n)
            for (i in 0 until n) {
                val cell = rowCells[i]
                chars[i] = when {
                    cell.wide == CompactCell.WIDE_SPACER_TAIL && i > 0 -> chars[i - 1]
                    cell.grapheme.isEmpty() -> ' '
                    Character.isHighSurrogate(cell.grapheme[0]) -> {
                        val cp = cell.grapheme.codePointAt(0)
                        when (Character.getDirectionality(cp)) {
                            Character.DIRECTIONALITY_RIGHT_TO_LEFT -> '\u05D0'
                            Character.DIRECTIONALITY_RIGHT_TO_LEFT_ARABIC -> '\u0627'
                            Character.DIRECTIONALITY_LEFT_TO_RIGHT -> 'A'
                            Character.DIRECTIONALITY_EUROPEAN_NUMBER -> '0'
                            Character.DIRECTIONALITY_ARABIC_NUMBER -> '\u0660'
                            else -> '\uFFFC' // UAX #9 ON (Other Neutral) — keeps emoji neutral in א😀ב
                        }
                    }
                    else -> cell.grapheme[0]
                }
            }
            val bidi = Bidi(chars, 0, null, 0, n, Bidi.DIRECTION_LEFT_TO_RIGHT)
            val levels = ByteArray(n) { i -> bidi.getLevelAt(i).toByte() }
            val indices = Array(n) { i -> i }
            Bidi.reorderVisually(levels, 0, indices, 0, n)

            val visualToLogical = IntArray(n) { v -> indices[v] }
            val logicalToVisual = IntArray(n)
            val isRtlVisual = BooleanArray(n)
            for (v in 0 until n) {
                val l = visualToLogical[v]
                logicalToVisual[l] = v
                isRtlVisual[v] = (levels[l].toInt() and 1) == 1
            }

            // Keep every double-width cell's head to the LEFT of its spacer tail visually
            // so 2-column backgrounds, decorations, glyphs, and cursor align cleanly even
            // when a full-width neutral/emoji lands at an odd BiDi embedding level.
            for (l in 0 until n - 1) {
                if (rowCells[l].wide == CompactCell.WIDE_DOUBLE &&
                    rowCells[l + 1].wide == CompactCell.WIDE_SPACER_TAIL
                ) {
                    val vHead = logicalToVisual[l]
                    val vTail = logicalToVisual[l + 1]
                    if (vHead == vTail + 1) {
                        visualToLogical[vTail] = l
                        visualToLogical[vHead] = l + 1
                        logicalToVisual[l] = vTail
                        logicalToVisual[l + 1] = vHead
                        val tmpRtl = isRtlVisual[vTail]
                        isRtlVisual[vTail] = isRtlVisual[vHead]
                        isRtlVisual[vHead] = tmpRtl
                    }
                }
            }
            return RowBiDiMap(logicalToVisual, visualToLogical, isRtlVisual)
        }

        internal fun dropLastCodePoints(s: String, count: Int): String {
            if (s.isEmpty() || count <= 0) return s
            var end = s.length
            var rem = count
            while (end > 0 && rem > 0) {
                end = s.offsetByCodePoints(end, -1)
                rem--
            }
            return s.substring(0, end)
        }

        internal fun dropLastUtf16Safe(s: String, utf16Units: Int): String {
            if (s.isEmpty() || utf16Units <= 0) return s
            var end = max(0, s.length - utf16Units)
            // Never slice between a high and low surrogate pair.
            if (end > 0 && end < s.length && Character.isLowSurrogate(s[end]) && Character.isHighSurrogate(s[end - 1])) {
                end--
            }
            return s.substring(0, end)
        }

        internal fun encodeCsiLetter(
            letter: Char,
            appCursor: Boolean,
            ctrl: Boolean,
            alt: Boolean,
            shift: Boolean,
        ): ByteArray {
            val mod = 1 + (if (shift) 1 else 0) + (if (alt) 2 else 0) + (if (ctrl) 4 else 0)
            return when {
                mod > 1 -> "\u001b[1;${mod}$letter".toByteArray()
                appCursor -> "\u001bO$letter".toByteArray()
                else -> "\u001b[$letter".toByteArray()
            }
        }

        internal fun encodeCsiTilde(
            code: Int,
            ctrl: Boolean,
            alt: Boolean,
            shift: Boolean,
        ): ByteArray {
            val mod = 1 + (if (shift) 1 else 0) + (if (alt) 2 else 0) + (if (ctrl) 4 else 0)
            return if (mod > 1) {
                "\u001b[$code;${mod}~".toByteArray()
            } else {
                "\u001b[$code~".toByteArray()
            }
        }

        internal fun encodeSs3Function(
            letter: Char,
            ctrl: Boolean,
            alt: Boolean,
            shift: Boolean,
        ): ByteArray {
            val mod = 1 + (if (shift) 1 else 0) + (if (alt) 2 else 0) + (if (ctrl) 4 else 0)
            return if (mod > 1) {
                "\u001b[1;${mod}$letter".toByteArray()
            } else {
                "\u001bO$letter".toByteArray()
            }
        }

        private fun isRtlGrapheme(g: String): Boolean {
            if (g.isEmpty()) return false
            val cp = g.codePointAt(0)
            val dir = Character.getDirectionality(cp)
            return dir == Character.DIRECTIONALITY_RIGHT_TO_LEFT ||
                dir == Character.DIRECTIONALITY_RIGHT_TO_LEFT_ARABIC
        }
    }
}
