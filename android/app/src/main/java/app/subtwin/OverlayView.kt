package app.subtwin

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.text.TextPaint
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import kotlin.math.abs
import kotlin.math.max

/**
 * The subtitle panel drawn over the video: the learning-language line with pinyin
 * (or romanization) above each word, your-language line below, and two small chips
 * (language pair, voice on/off). Tap a word for its card, drag the panel to move it.
 */
@SuppressLint("ViewConstructor")
class OverlayView(ctx: Context, private val prefs: Prefs) : View(ctx) {

    var learnTokens: List<Token> = emptyList()
    var showReadingFor: (Token) -> Boolean = { true }
    var lineReading: String = ""
    var mineText: String = ""
    var pairLabel: String = ""
    var voiceOn: Boolean = false
    var note: String = ""

    var onWordTap: ((Token, String) -> Unit)? = null
    var onPairTap: (() -> Unit)? = null
    var onVoiceTap: (() -> Unit)? = null
    var onDragTo: ((Int) -> Unit)? = null
    var onDragEnd: (() -> Unit)? = null

    private val d = resources.displayMetrics.density
    private val bg = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.argb(215, 18, 14, 38) }
    private val chipBg = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.argb(255, 44, 36, 84) }
    private val learnP = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE; typeface = Typeface.DEFAULT_BOLD }
    private val readP = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(92, 200, 200) }
    private val mineP = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(255, 209, 102) }
    private val chipP = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(242, 118, 107); typeface = Typeface.DEFAULT_BOLD }
    private val noteP = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(242, 118, 107) }

    private data class Box(val token: Token, val rect: RectF, val showReading: Boolean)

    private val boxes = mutableListOf<Box>()
    private var mineLines = listOf<String>()
    private var readingLines = listOf<String>()
    private var noteLines = listOf<String>()
    private val pairChip = RectF()
    private val voiceChip = RectF()
    private val pad get() = 10 * d

    private fun sizes() {
        val s = prefs.textSize * d
        learnP.textSize = s
        readP.textSize = s * 0.62f
        mineP.textSize = s * 0.9f
        chipP.textSize = 11 * d
        noteP.textSize = 12 * d
    }

    /** Lays everything out for [maxW] and returns the needed height. */
    private fun layout(maxW: Float): Float {
        sizes()
        boxes.clear()
        val inner = maxW - 2 * pad
        val chipH = 20 * d
        var y = pad + chipH + 4 * d
        val readH = if (learnTokens.any { it.reading != null && showReadingFor(it) }) readP.textSize * 1.25f else 0f
        val lineH = readH + learnP.textSize * 1.3f
        var x = 0f
        var any = false
        for (t in learnTokens) {
            val show = t.reading != null && showReadingFor(t)
            val tw = learnP.measureText(t.text)
            val rw = if (show) readP.measureText(t.reading) else 0f
            val w = max(tw, rw) + (if (t.isWord && t.reading != null) 4 * d else 0f)
            if (x > 0 && x + w > inner) {
                x = 0f
                y += lineH
            }
            boxes.add(Box(t, RectF(pad + x, y, pad + x + w, y + lineH), show))
            x += w
            any = true
        }
        if (any) y += lineH
        readingLines = if (lineReading.isNotBlank()) wrap(lineReading, readP, inner) else emptyList()
        y += readingLines.size * readP.textSize * 1.3f
        mineLines = if (mineText.isNotBlank()) wrap(mineText, mineP, inner) else emptyList()
        if (mineLines.isNotEmpty()) y += 4 * d
        y += mineLines.size * mineP.textSize * 1.3f
        noteLines = if (note.isNotBlank()) wrap(note, noteP, inner) else emptyList()
        y += noteLines.size * noteP.textSize * 1.3f
        return y + pad
    }

    private fun wrap(s: String, p: TextPaint, w: Float): List<String> {
        val out = mutableListOf<String>()
        var rest = s
        while (rest.isNotEmpty()) {
            var n = p.breakText(rest, true, w, null)
            if (n <= 0) n = 1
            if (n < rest.length) {
                val sp = rest.lastIndexOf(' ', n)
                if (sp > 0) n = sp + 1
            }
            out.add(rest.substring(0, n).trim())
            rest = rest.substring(n)
        }
        return out
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val screenW = resources.displayMetrics.widthPixels
        val maxW = screenW * 0.92f
        // Shrink to the content when the line is short.
        sizes()
        val natural = learnTokens.sumOf { t ->
            max(learnP.measureText(t.text), if (t.reading != null && showReadingFor(t)) readP.measureText(t.reading) else 0f).toDouble() + 4 * d
        }.toFloat()
        val wantW = maxOf(natural, mineP.measureText(mineText), readP.measureText(lineReading), noteP.measureText(note), 140 * d) + 2 * pad
        val w = minOf(maxW, wantW + 2 * d)
        val h = layout(w)
        setMeasuredDimension(w.toInt(), h.toInt())
    }

    override fun onDraw(c: Canvas) {
        val w = width.toFloat()
        c.drawRoundRect(RectF(0f, 0f, w, height.toFloat()), 14 * d, 14 * d, bg)
        // chips, top right
        val chipH = 20 * d
        val vLabel = if (voiceOn) "VOICE ON" else "VOICE OFF"
        val vw = chipP.measureText(vLabel) + 14 * d
        voiceChip.set(w - pad - vw, pad * 0.6f, w - pad, pad * 0.6f + chipH)
        val pw = chipP.measureText(pairLabel) + 14 * d
        pairChip.set(voiceChip.left - 6 * d - pw, voiceChip.top, voiceChip.left - 6 * d, voiceChip.bottom)
        for ((r, label) in listOf(pairChip to pairLabel, voiceChip to vLabel)) {
            c.drawRoundRect(r, chipH / 2, chipH / 2, chipBg)
            c.drawText(label, r.left + 7 * d, r.centerY() + chipP.textSize * 0.35f, chipP)
        }
        for (b in boxes) {
            val textY = b.rect.bottom - learnP.textSize * 0.32f
            val tw = learnP.measureText(b.token.text)
            c.drawText(b.token.text, b.rect.centerX() - tw / 2, textY, learnP)
            if (b.showReading) {
                val rw = readP.measureText(b.token.reading)
                c.drawText(b.token.reading!!, b.rect.centerX() - rw / 2, textY - learnP.textSize * 1.05f, readP)
            }
        }
        var y = (boxes.maxOfOrNull { it.rect.bottom } ?: (pad + chipH + 4 * d))
        for (l in readingLines) {
            y += readP.textSize * 1.3f
            c.drawText(l, pad, y - readP.textSize * 0.3f, readP)
        }
        if (mineLines.isNotEmpty()) y += 4 * d
        for (l in mineLines) {
            y += mineP.textSize * 1.3f
            c.drawText(l, pad, y - mineP.textSize * 0.3f, mineP)
        }
        for (l in noteLines) {
            y += noteP.textSize * 1.3f
            c.drawText(l, pad, y - noteP.textSize * 0.3f, noteP)
        }
    }

    // ---- touch: tap = word / chip, drag = move the panel ----
    private var downRawY = 0f
    private var downX = 0f
    private var downY = 0f
    private var dragging = false
    private val slop = ViewConfiguration.get(ctx).scaledTouchSlop

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(e: MotionEvent): Boolean {
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downRawY = e.rawY
                downX = e.x
                downY = e.y
                dragging = false
            }
            MotionEvent.ACTION_MOVE -> {
                if (!dragging && abs(e.rawY - downRawY) > slop) dragging = true
                if (dragging) onDragTo?.invoke((e.rawY - downY).toInt())
            }
            MotionEvent.ACTION_UP -> {
                if (dragging) {
                    onDragEnd?.invoke()
                } else {
                    when {
                        pairChip.contains(downX, downY) -> onPairTap?.invoke()
                        voiceChip.contains(downX, downY) -> onVoiceTap?.invoke()
                        else -> boxes.firstOrNull { it.rect.contains(downX, downY) && it.token.isWord }?.let { b ->
                            onWordTap?.invoke(b.token, learnTokens.joinToString("") { it.text })
                        }
                    }
                }
                dragging = false
            }
        }
        return true
    }
}
