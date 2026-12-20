package com.keyrook.shellzero.ui

import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Ergonomic 1-hand mobile quick-keys strip docked seamlessly above the Android
 * keyboard: Esc, Tab, sticky Ctrl, sticky Alt, arrows, CLI punctuation, and IME/RAW mode toggle.
 */
class QuickKeysBar(
    context: Context,
    private val onSendSequence: (ByteArray) -> Unit,
    private val onToggleRawMode: () -> Unit,
    private val onToggleComposeBar: () -> Unit = {},
) : HorizontalScrollView(context) {

    var ctrlArmed: Boolean = false
        private set
    var altArmed: Boolean = false
        private set
    var rawMode: Boolean = false
        private set
    var composeOpen: Boolean = false
        private set

    private var theme: TerminalTheme = Themes.ALL.first()
    private var accentColor: Int = Color.parseColor("#296FF2")

    private val row = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(dp(6), dp(5), dp(6), dp(5))
    }

    private lateinit var ctrlBtn: TextView
    private lateinit var altBtn: TextView
    private lateinit var modeBtn: TextView
    private lateinit var composeBtn: TextView
    private val keyViews = mutableListOf<TextView>()

    init {
        isHorizontalScrollBarEnabled = false
        isFillViewport = false
        addView(row, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
        buildKeys()
        applyTheme(theme, "#296FF2")
    }

    private fun buildKeys() {
        row.removeAllViews()
        keyViews.clear()

        modeBtn = makeKey("IME", bold = true) {
            rawMode = !rawMode
            modeBtn.text = if (rawMode) "RAW" else "IME"
            refreshButtonStates()
            onToggleRawMode()
        }
        row.addView(modeBtn)

        composeBtn = makeKey("✍", bold = true) {
            onToggleComposeBar()
        }
        row.addView(composeBtn)

        row.addView(makeKey("Esc") { onSendSequence(byteArrayOf(0x1B)) })
        row.addView(makeKey("Tab") { onSendSequence(byteArrayOf('\t'.code.toByte())) })

        ctrlBtn = makeKey("Ctrl", bold = true) {
            ctrlArmed = !ctrlArmed
            refreshButtonStates()
        }
        row.addView(ctrlBtn)

        altBtn = makeKey("Alt", bold = true) {
            altArmed = !altArmed
            refreshButtonStates()
        }
        row.addView(altBtn)

        val keys: List<Pair<String, ByteArray>> = listOf(
            "←" to "\u001b[D".toByteArray(),
            "↓" to "\u001b[B".toByteArray(),
            "↑" to "\u001b[A".toByteArray(),
            "→" to "\u001b[C".toByteArray(),
            "|" to "|".toByteArray(),
            "/" to "/".toByteArray(),
            "~" to "~".toByteArray(),
            "-" to "-".toByteArray(),
            "_" to "_".toByteArray(),
            "Home" to "\u001b[H".toByteArray(),
            "End" to "\u001b[F".toByteArray(),
            "PgUp" to "\u001b[5~".toByteArray(),
            "PgDn" to "\u001b[6~".toByteArray(),
        )
        for ((label, bytes) in keys) {
            row.addView(makeKey(label) { onSendSequence(bytes) })
        }
    }

    private fun makeKey(label: String, bold: Boolean = false, onClick: () -> Unit): TextView {
        val tv = TextView(context).apply {
            text = label
            textSize = 12f
            includeFontPadding = false
            typeface = if (bold) Typeface.create(Typeface.MONOSPACE, Typeface.BOLD) else Typeface.MONOSPACE
            gravity = Gravity.CENTER
            minWidth = dp(40)
            setPadding(dp(11), 0, dp(11), 0)
            val lp = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                dp(36)
            )
            lp.marginEnd = dp(5)
            layoutParams = lp
            setOnClickListener {
                performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                onClick()
            }
        }
        keyViews.add(tv)
        return tv
    }

    fun setRawModeState(raw: Boolean) {
        rawMode = raw
        modeBtn.text = if (raw) "RAW" else "IME"
        refreshButtonStates()
    }

    fun setComposeOpenState(open: Boolean) {
        composeOpen = open
        refreshButtonStates()
    }

    fun consumeCtrl(): Boolean {
        if (!ctrlArmed) return false
        ctrlArmed = false
        refreshButtonStates()
        return true
    }

    fun consumeAlt(): Boolean {
        if (!altArmed) return false
        altArmed = false
        refreshButtonStates()
        return true
    }

    fun applyTheme(t: TerminalTheme, accentHex: String) {
        theme = t
        accentColor = try {
            Color.parseColor(accentHex)
        } catch (_: Throwable) {
            t.cursor
        }
        setBackgroundColor(t.surface)
        refreshButtonStates()
    }

    private fun refreshButtonStates() {
        for (tv in keyViews) {
            val active = (tv === ctrlBtn && ctrlArmed) ||
                (tv === altBtn && altArmed) ||
                (tv === modeBtn && rawMode) ||
                (tv === composeBtn && composeOpen)
            val bg = GradientDrawable().apply {
                cornerRadius = dp(7).toFloat()
                if (active) {
                    setColor(accentColor)
                    setStroke(dp(1), accentColor)
                } else {
                    setColor(theme.bg)
                    setStroke(dp(1), theme.border)
                }
            }
            tv.background = bg
            tv.setTextColor(if (active) Color.WHITE else theme.fg)
        }
    }

    private fun dp(v: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()
}
