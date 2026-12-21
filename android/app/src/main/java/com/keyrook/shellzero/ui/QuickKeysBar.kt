package com.keyrook.shellzero.ui

import android.content.Context
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import com.keyrook.shellzero.R
import kotlin.math.hypot

/**
 * Ergonomic 1-hand mobile quick-keys strip docked seamlessly above the Android
 * keyboard: IME/RAW toggle, Keyrook compose button, Esc, Tab, sticky Ctrl/Alt,
 * arrows, and CLI punctuation — styled strictly with Keyrook tokens and 48dp touch rhythm.
 */
class QuickKeysBar(
    context: Context,
    private val onSendSequence: (ByteArray) -> Unit,
    private val onToggleRawMode: () -> Unit,
    private val onToggleComposeBar: () -> Unit = {},
    private val isAppCursorMode: () -> Boolean = { false },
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
    private var accentColor: Int = theme.accent

    private val row = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(dp(8), dp(4), dp(8), dp(4))
    }

    private lateinit var ctrlBtn: TextView
    private lateinit var altBtn: TextView
    private lateinit var modeBtn: TextView
    private lateinit var composeBtn: ImageView
    private val textKeyViews = mutableListOf<TextView>()
    private val repeatHandler = Handler(Looper.getMainLooper())
    private var activeRepeatRunnable: Runnable? = null

    init {
        isHorizontalScrollBarEnabled = false
        isFillViewport = false
        addView(row, LayoutParams(LayoutParams.WRAP_CONTENT, dp(48)))
        buildKeys()
        applyTheme(theme, "")
    }

    override fun onDetachedFromWindow() {
        cancelRepeat()
        super.onDetachedFromWindow()
    }

    private fun cancelRepeat() {
        activeRepeatRunnable?.let { repeatHandler.removeCallbacks(it) }
        activeRepeatRunnable = null
    }

    private fun buildKeys() {
        row.removeAllViews()
        textKeyViews.clear()

        modeBtn = makeKey(context.getString(R.string.ime_mode), bold = true) {
            rawMode = !rawMode
            modeBtn.text = context.getString(if (rawMode) R.string.raw_mode else R.string.ime_mode)
            refreshButtonStates()
            onToggleRawMode()
        }
        row.addView(modeBtn)

        composeBtn = ImageView(context).apply {
            setImageResource(R.drawable.ic_kr_edit)
            scaleType = ImageView.ScaleType.CENTER
            contentDescription = context.getString(R.string.compose_bar_cd)
            layoutParams = LinearLayout.LayoutParams(dp(44), dp(40)).apply {
                marginEnd = dp(6)
            }
            setOnClickListener {
                performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                onToggleComposeBar()
            }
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

        data class ArrowSpec(val label: String, val letter: Char, val cdRes: Int)
        val arrows = listOf(
            ArrowSpec("←", 'D', R.string.key_left_cd),
            ArrowSpec("↓", 'B', R.string.key_down_cd),
            ArrowSpec("↑", 'A', R.string.key_up_cd),
            ArrowSpec("→", 'C', R.string.key_right_cd),
        )
        for (spec in arrows) {
            row.addView(makeKey(spec.label, contentDescRes = spec.cdRes, repeatable = true) {
                val ctrl = consumeCtrl()
                val alt = consumeAlt()
                onSendSequence(
                    TerminalView.encodeCsiLetter(
                        letter = spec.letter,
                        appCursor = isAppCursorMode(),
                        ctrl = ctrl,
                        alt = alt,
                        shift = false,
                    )
                )
            })
        }

        data class KeySpec(val label: String, val bytes: ByteArray, val cdRes: Int? = null)
        val keys = listOf(
            KeySpec("|", "|".toByteArray()),
            KeySpec("/", "/".toByteArray()),
            KeySpec("~", "~".toByteArray()),
            KeySpec("-", "-".toByteArray()),
            KeySpec("_", "_".toByteArray()),
            KeySpec(":", ":".toByteArray()),
            KeySpec("@", "@".toByteArray()),
            KeySpec("$", "$".toByteArray()),
            KeySpec(">", ">".toByteArray()),
            KeySpec("&", "&".toByteArray()),
            KeySpec("Home", "\u001b[H".toByteArray()),
            KeySpec("End", "\u001b[F".toByteArray()),
            KeySpec("PgUp", "\u001b[5~".toByteArray()),
            KeySpec("PgDn", "\u001b[6~".toByteArray()),
        )
        for (spec in keys) {
            row.addView(makeKey(spec.label, contentDescRes = spec.cdRes) { onSendSequence(spec.bytes) })
        }
    }

    private fun makeKey(
        label: String,
        bold: Boolean = false,
        contentDescRes: Int? = null,
        repeatable: Boolean = false,
        onClick: () -> Unit,
    ): TextView {
        val tv = TextView(context).apply {
            text = label
            textSize = 12f
            includeFontPadding = false
            typeface = if (bold) Typeface.create(Typeface.MONOSPACE, Typeface.BOLD) else Typeface.MONOSPACE
            gravity = Gravity.CENTER
            minWidth = dp(44)
            setPadding(dp(11), 0, dp(11), 0)
            if (contentDescRes != null) {
                contentDescription = context.getString(contentDescRes)
            }
            val lp = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                dp(40)
            )
            lp.marginEnd = dp(6)
            layoutParams = lp
            if (repeatable) {
                val touchSlop = ViewConfiguration.get(context).scaledTouchSlop.toFloat()
                var downX = 0f
                var downY = 0f
                var didRepeat = false
                var cancelledByDrag = false
                // Click listener handles both single-tap performClick() and TalkBack double-tap activation.
                setOnClickListener {
                    performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                    onClick()
                }
                setOnTouchListener { v, ev ->
                    when (ev.actionMasked) {
                        MotionEvent.ACTION_DOWN -> {
                            downX = ev.x
                            downY = ev.y
                            didRepeat = false
                            cancelledByDrag = false
                            cancelRepeat()
                            val r = object : Runnable {
                                override fun run() {
                                    didRepeat = true
                                    v.parent?.requestDisallowInterceptTouchEvent(true)
                                    v.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                    onClick()
                                    repeatHandler.postDelayed(this, REPEAT_INTERVAL_MS)
                                }
                            }
                            activeRepeatRunnable = r
                            repeatHandler.postDelayed(r, REPEAT_INITIAL_DELAY_MS)
                            true
                        }
                        MotionEvent.ACTION_MOVE -> {
                            if (!didRepeat && hypot(ev.x - downX, ev.y - downY) > touchSlop) {
                                cancelledByDrag = true
                                cancelRepeat()
                                return@setOnTouchListener false
                            }
                            didRepeat
                        }
                        MotionEvent.ACTION_UP -> {
                            cancelRepeat()
                            v.parent?.requestDisallowInterceptTouchEvent(false)
                            if (!didRepeat && !cancelledByDrag) {
                                v.performClick()
                            }
                            true
                        }
                        MotionEvent.ACTION_CANCEL -> {
                            cancelRepeat()
                            v.parent?.requestDisallowInterceptTouchEvent(false)
                            false
                        }
                        else -> false
                    }
                }
            } else {
                setOnClickListener {
                    performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                    onClick()
                }
            }
        }
        textKeyViews.add(tv)
        return tv
    }

    fun setRawModeState(raw: Boolean) {
        rawMode = raw
        modeBtn.text = context.getString(if (raw) R.string.raw_mode else R.string.ime_mode)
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
        accentColor = Themes.resolveAccent(t, accentHex)
        setBackgroundColor(t.bar)
        refreshButtonStates()
    }

    private fun refreshButtonStates() {
        val activeFg = KeyrookTokens.contrastTextOn(accentColor)
        val radiusPx = dp(KeyrookTokens.RADIUS_CONTROL_DP).toFloat()

        fun styleKeyBackground(v: View, active: Boolean) {
            v.background = GradientDrawable().apply {
                cornerRadius = radiusPx
                if (active) {
                    setColor(accentColor)
                    setStroke(dp(1), accentColor)
                } else {
                    setColor(theme.surface)
                    setStroke(dp(1), theme.border)
                }
            }
        }

        for (tv in textKeyViews) {
            val active = (tv === ctrlBtn && ctrlArmed) ||
                (tv === altBtn && altArmed) ||
                (tv === modeBtn && rawMode)
            styleKeyBackground(tv, active)
            tv.setTextColor(if (active) activeFg else theme.fg)
        }
        styleKeyBackground(composeBtn, composeOpen)
        composeBtn.setColorFilter(if (composeOpen) activeFg else theme.fg)
    }

    private fun dp(v: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

    companion object {
        private const val REPEAT_INITIAL_DELAY_MS = 360L
        private const val REPEAT_INTERVAL_MS = 55L
    }
}
