package app.subtwin

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.os.Build
import android.text.TextPaint
import android.util.TypedValue
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import android.view.ViewConfiguration
import kotlin.math.abs
import kotlin.math.max

/**
 * The subtitle panel drawn over the video: the learning-language line with pinyin
 * (or romanization) above each word, your-language line below, and two chips
 * (language pair, voice on/off). Tap a word for its card, drag the panel to move it,
 * pinch it to make it bigger or smaller.
 */
@SuppressLint("ViewConstructor")
class OverlayView(ctx: Context, private val prefs: Prefs, private val preview: Boolean = false) : View(ctx) {

    /** A finger is on the panel: it must not be moved from under it. */
    var touching = false
        private set
    // Settings > Buttons after a tap: they show until this time.
    private var chipsUntil = 0L
    private val hideChips = Runnable {
        requestLayout()
        invalidate()
    }
    private fun chipsShown() = !prefs.chipsAuto || (learnTokens.isEmpty() && mineText.isBlank()) ||
        android.os.SystemClock.uptimeMillis() < chipsUntil

    private fun revealChips() {
        chipsUntil = android.os.SystemClock.uptimeMillis() + 5000
        removeCallbacks(hideChips)
        postDelayed(hideChips, 5050)
        requestLayout()
        invalidate()
    }

    var learnTokens: List<Token> = emptyList()
        set(v) {
            field = v
            // A new line while a phrase is being marked: its word indexes belong to the old line.
            if (phrasing || phraseFrom >= 0) {
                phrasing = false
                phraseFrom = -1
                phraseTo = -1
            }
        }
    var showReadingFor: (Token) -> Boolean = { true }
    var lineReading: String = ""
    var mineText: String = ""
    var pairLabel: String = ""
    var voiceOn: Boolean = false
    var voiceOnLabel: String = "Voice on"
    var voiceOffLabel: String = "Voice off"
    var note: String = ""
    /** Saved words still to study get a dotted gold underline, as in the extension. */
    var isStudy: (Token) -> Boolean = { false }
    /** Active recall: the your-language line shows as a "tap to show" pill until tapped. */
    var mineHidden: Boolean = false
    var tapToShowLabel: String = "Tap to show"
    var linesLabel: String = "Lines"
    /** One grey status line when diagnostics are on in Settings. */
    var diag: String = ""
    /**
     * Subtitles in neither of your languages: a box "Translate into <your language>"
     * under the lines ("" = no box). Ticked, your line is a second translation;
     * unticked, the subtitle text itself.
     */
    var thirdLabel: String = ""
    var thirdOn: Boolean = true
    var onThirdTap: (() -> Unit)? = null

    var onWordTap: ((Token, String) -> Unit)? = null
    var onPairTap: (() -> Unit)? = null
    var onVoiceTap: (() -> Unit)? = null
    var onLinesTap: (() -> Unit)? = null
    var onReveal: (() -> Unit)? = null
    /** Long press anywhere on the panel: copy the line. */
    var onLongPress: (() -> Unit)? = null
    private var longPressed = false
    private val longPress = Runnable {
        if (!dragging && !pinched) {
            longPressed = true
            performHapticFeedback(android.view.HapticFeedbackConstants.LONG_PRESS)
            onLongPress?.invoke()
        }
    }
    var windowY: () -> Int = { 0 }
    var onDragTo: ((Int) -> Unit)? = null
    var onDragEnd: (() -> Unit)? = null
    /** Pinch finished: text size and width are saved in [prefs]. */
    var onResized: (() -> Unit)? = null

    private val d = resources.displayMetrics.density
    private fun sp(v: Float) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, v, resources.displayMetrics)

    private val teal = Color.rgb(92, 200, 200)
    private val bg = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.argb(215, 18, 14, 38) }
    private val chipOn = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = teal }
    private val chipOff = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.argb(255, 44, 36, 84) }
    private val learnP = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE; typeface = Typeface.DEFAULT_BOLD }
    private val readP = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = teal }
    private val mineP = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(255, 209, 102) }
    private val chipP = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { typeface = Typeface.DEFAULT_BOLD }
    private val noteP = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(242, 118, 107) }
    private val diagP = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(170, 164, 200) }
    private val panel = RectF()
    private val studyP = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.argb(230, 255, 209, 102)
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
    }
    private val pillP = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.argb(255, 44, 36, 84) }
    private val pillTextP = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(255, 209, 102) }
    private val mineRect = RectF()
    private val thirdRect = RectF()
    private val thirdP = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(190, 184, 220) }
    private val boxP = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val tickP = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
    private val boxFillP = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = teal }

    // Tone colours, as the extension's .ytds-t1 to .ytds-t5.
    private val toneColor = intArrayOf(
        Color.rgb(255, 123, 114), Color.rgb(255, 200, 87), Color.rgb(79, 209, 197), Color.rgb(122, 167, 255), Color.rgb(185, 179, 214),
    )
    private val toneMarks = arrayOf("āēīōūǖĀĒĪŌŪǕ", "áéíóúǘÁÉÍÓÚǗ", "ǎěǐǒǔǚǍĚǏǑǓǙ", "àèìòùǜÀÈÌÒÙǛ")

    private fun toneOf(syl: String): Int {
        for (t in 0 until 4) if (syl.any { toneMarks[t].indexOf(it) >= 0 }) return t + 1
        return syl.lastOrNull()?.takeIf { it in '1'..'5' }?.let { it - '0' } ?: 5
    }

    /** Pinyin syllables of a Chinese word when there is one per character, else null. */
    private fun syllables(t: Token): List<String>? {
        if (prefs.toneColors == "off") return null
        val r = t.reading ?: return null
        if (t.text.none { Character.UnicodeScript.of(it.code) == Character.UnicodeScript.HAN }) return null
        val syl = r.trim().split(' ').filter { it.isNotEmpty() }
        return if (syl.size == t.text.codePointCount(0, t.text.length)) syl else null
    }

    private data class Box(val token: Token, val rect: RectF, val showReading: Boolean)

    private val boxes = mutableListOf<Box>()
    private var mineLines = listOf<String>()
    private var readingLines = listOf<String>()
    private var noteLines = listOf<String>()
    private var diagLines = listOf<String>()
    private val pairChip = RectF()
    private val voiceChip = RectF()
    private val linesChip = RectF()
    private val pad get() = 10 * d
    // 34 dp: easier to hit than 30 over a moving video, still small on the panel.
    private val chipH get() = 34 * d
    private var usedW = 0f
    private var mineTopY = 0f
    private var readingTopY = 0f
    private var noteTopY = 0f
    private val outlineP = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeJoin = Paint.Join.ROUND
        color = Color.BLACK
    }

    /** Text with the Line style's dark outline under it when that is on. */
    private fun txt(c: Canvas, s: String, x: Float, y: Float, p: TextPaint) {
        if (prefs.outline) {
            outlineP.textSize = p.textSize
            outlineP.typeface = p.typeface
            outlineP.strokeWidth = maxOf(2 * d, p.textSize * 0.14f)
            c.drawText(s, x, y, outlineP)
        }
        c.drawText(s, x, y, p)
    }
    private var readH = 0f

    private fun h(p: Paint) = p.fontMetrics.let { it.descent - it.ascent }
    private fun base(p: Paint) = -p.fontMetrics.ascent

    private fun sizes() {
        val s = sp(if (pinchSize > 0f) pinchSize else prefs.textSize.toFloat())
        learnP.color = prefs.learnColor
        mineP.color = prefs.mineColor
        val fam = prefs.font.ifEmpty { null }
        learnP.typeface = Typeface.create(fam, Typeface.BOLD)
        mineP.typeface = Typeface.create(fam, Typeface.NORMAL)
        learnP.textSize = s
        // Half the character size, as in the extension: a wider reading pushed the
        // characters of a Chinese line far apart.
        readP.textSize = s * 0.5f
        mineP.textSize = s * 0.9f
        chipP.textSize = sp(12f)
        noteP.textSize = sp(12f)
        pillTextP.textSize = sp(13f)
        studyP.strokeWidth = 2 * d
        studyP.pathEffect = android.graphics.DashPathEffect(floatArrayOf(1f, 4 * d), 0f)
        diagP.textSize = sp(11f)
        thirdP.textSize = sp(12f)
        boxP.strokeWidth = 1.5f * d
        tickP.strokeWidth = 2f * d
    }

    private val thirdBox get() = 16 * d
    private val thirdRowH get() = 30 * d
    private fun thirdW() = if (thirdLabel.isBlank()) 0f else thirdBox + 8 * d + thirdP.measureText(thirdLabel)

    private val voiceLabel get() = if (voiceOn) voiceOnLabel else voiceOffLabel
    private fun chipsW() = chipP.measureText(pairLabel) + chipP.measureText(voiceLabel) + chipP.measureText(linesLabel) + 3 * 24 * d + 20 * d

    /** Arabic, Hebrew, Persian, Urdu...: words run right to left. */
    private fun rtl(): Boolean = learnTokens.firstNotNullOfOrNull { rtlOf(it.text) } ?: false

    /** Right to left? By the first letter that has a direction, null when none has. */
    private fun rtlOf(s: String): Boolean? {
        for (c in s) {
            when (Character.getDirectionality(c)) {
                Character.DIRECTIONALITY_RIGHT_TO_LEFT, Character.DIRECTIONALITY_RIGHT_TO_LEFT_ARABIC -> return true
                Character.DIRECTIONALITY_LEFT_TO_RIGHT -> return false
            }
        }
        return null
    }

    private var chips = true

    /** Lays everything out for [maxW] and returns the needed height. */
    private fun layout(maxW: Float): Float {
        sizes()
        boxes.clear()
        val inner = maxW - 2 * pad
        chips = chipsShown()
        var y = if (chips) pad + chipH + 6 * d else pad * 0.8f
        mineLines = if (mineText.isNotBlank()) wrap(mineText, mineP, inner) else emptyList()
        // Your language above the learning line (Line style), or below it.
        fun placeMine() {
            mineTopY = y
            y += if (mineHidden && mineLines.isNotEmpty()) h(pillTextP) + 12 * d else mineLines.size * h(mineP)
            mineRect.set(pad, mineTopY, pad + inner, y)
        }
        if (prefs.mineOnTop) {
            placeMine()
            if (mineLines.isNotEmpty()) y += 4 * d
        }
        val anyReading = learnTokens.any { it.reading != null && showReadingFor(it) }
        readH = if (anyReading) h(readP) else 0f
        val lineH = readH + h(learnP)
        // A little air between words only when pinyin sits above them.
        val gap = if (anyReading) 4 * d else 0f
        var x = 0f
        var any = false
        usedW = 0f
        val right = rtl()
        for (t in learnTokens) {
            val show = t.reading != null && showReadingFor(t)
            val tw = learnP.measureText(t.text)
            val rw = if (show) readP.measureText(t.reading) else 0f
            // Air after a word with its reading, none after punctuation (，。！？),
            // and the full gap after other words, which carry no space of their own.
            val air = when {
                gap == 0f -> 0f
                t.text.none { it.isLetterOrDigit() } -> 0f
                show -> 3 * d
                else -> gap
            }
            val w = max(tw, rw) + air
            if (x > 0 && x + w > inner) {
                x = 0f
                y += lineH
            }
            if (x == 0f && t.text.isBlank()) continue
            val left = if (right) pad + inner - x - w else pad + x
            boxes.add(Box(t, RectF(left, y, left + w, y + lineH), show))
            x += w
            usedW = max(usedW, x)
            any = true
        }
        if (any) y += lineH
        readingLines = if (lineReading.isNotBlank()) wrap(lineReading, readP, inner) else emptyList()
        readingTopY = y
        y += readingLines.size * h(readP)
        if (!prefs.mineOnTop) {
            if (mineLines.isNotEmpty()) y += 4 * d
            placeMine()
        }
        if (thirdLabel.isNotBlank()) {
            // A full-height row, so the box is easy to hit with a thumb.
            thirdRect.set(pad, y, pad + minOf(inner, thirdW()), y + thirdRowH)
            y += thirdRowH
        } else {
            thirdRect.setEmpty()
        }
        noteLines = if (note.isNotBlank()) wrap(note, noteP, inner) else emptyList()
        noteTopY = y
        y += noteLines.size * h(noteP)
        diagLines = if (diag.isNotBlank()) wrap(diag, diagP, inner) else emptyList()
        y += diagLines.size * h(diagP)
        return y + pad
    }

    private fun wrap(s: String, p: TextPaint, w: Float): List<String> = s.lines().flatMap { wrapOne(it, p, w) }

    private fun wrapOne(s: String, p: TextPaint, w: Float): List<String> {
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
        // The preview in Settings has less room than the screen.
        val room = MeasureSpec.getSize(widthMeasureSpec).takeIf { preview && MeasureSpec.getMode(widthMeasureSpec) != MeasureSpec.UNSPECIFIED }
            ?: resources.displayMetrics.widthPixels
        val maxW = room * (if (pinchSize > 0f) pinchWidth else prefs.panelWidth.toFloat()) / 100f
        // Shrink to the content when the line is short, but never narrower than the chips.
        layout(maxW)
        val wantW = maxOf(
            maxOf(usedW, if (mineHidden) pillTextP.measureText(tapToShowLabel) + 28 * d else mineP.measureText(mineText), readP.measureText(lineReading)),
            maxOf(noteP.measureText(note), diagP.measureText(diag), if (chips) chipsW() else 0f, thirdW()),
            140 * d,
        ) + 2 * pad + 2 * d
        // Never narrower than the three chips (a narrow panel pushed "Lines" off its left edge).
        val w = maxOf(minOf(maxW, wantW), if (chips) minOf(chipsW() + 2 * pad, room.toFloat()) else 0f)
        val hh = layout(w)
        setMeasuredDimension(w.toInt(), hh.toInt())
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        super.onLayout(changed, left, top, right, bottom)
        // A sideways slide over the words marks a phrase; near the screen's side Android
        // took it as the back gesture and closed the video. The words are kept from it.
        if (Build.VERSION.SDK_INT >= 29 && !preview) {
            val u = RectF()
            for (b in boxes) if (b.token.isWord) u.union(b.rect)
            systemGestureExclusionRects = if (u.isEmpty) emptyList() else listOf(Rect(u.left.toInt(), u.top.toInt(), u.right.toInt(), u.bottom.toInt()))
        }
    }

    /** The three chips, top right; voice ON is filled teal, OFF is dark. */
    private fun drawChips(c: Canvas, w: Float) {
        val top = pad * 0.6f
        val vw = chipP.measureText(voiceLabel) + 24 * d
        voiceChip.set(w - pad - vw, top, w - pad, top + chipH)
        val pw = chipP.measureText(pairLabel) + 24 * d
        pairChip.set(voiceChip.left - 10 * d - pw, top, voiceChip.left - 10 * d, top + chipH)
        val lw = chipP.measureText(linesLabel) + 24 * d
        linesChip.set(pairChip.left - 10 * d - lw, top, pairChip.left - 10 * d, top + chipH)
        val textOff = base(chipP) - h(chipP) / 2
        c.drawRoundRect(pairChip, chipH / 2, chipH / 2, chipOff)
        chipP.color = Color.rgb(242, 118, 107)
        c.drawText(pairLabel, pairChip.left + 12 * d, pairChip.centerY() + textOff, chipP)
        c.drawRoundRect(linesChip, chipH / 2, chipH / 2, chipOff)
        chipP.color = Color.rgb(170, 164, 200)
        c.drawText(linesLabel, linesChip.left + 12 * d, linesChip.centerY() + textOff, chipP)
        c.drawRoundRect(voiceChip, chipH / 2, chipH / 2, if (voiceOn) chipOn else chipOff)
        chipP.color = if (voiceOn) Color.rgb(18, 14, 38) else Color.rgb(170, 164, 200)
        c.drawText(voiceLabel, voiceChip.left + 12 * d, voiceChip.centerY() + textOff, chipP)
    }

    override fun onDraw(c: Canvas) {
        val w = width.toFloat()
        panel.set(0f, 0f, w, height.toFloat())
        // Background opacity from Settings; below 60% the text gets a shadow so it stays readable.
        val op = prefs.bgOpacity.coerceIn(0, 100)
        bg.alpha = op * 255 / 100
        if (bg.alpha > 0) c.drawRoundRect(panel, 14 * d, 14 * d, bg)
        val shadow = if (op < 60) 3 * d else 0f
        for (p in arrayOf(learnP, readP, mineP, noteP, diagP, thirdP)) {
            if (shadow > 0f) p.setShadowLayer(shadow, 0f, d, Color.BLACK) else p.clearShadowLayer()
        }
        if (chips) drawChips(c, w)

        // The word under the finger, so a tap is seen to land.
        downToken?.takeIf { touching && !phrasing && !dragging }?.let { t ->
            boxes.firstOrNull { it.token === t }?.let { c.drawRoundRect(it.rect, 6 * d, 6 * d, phraseP) }
        }
        if (phrasing && phraseFrom >= 0 && phraseTo >= 0) {
            val a = minOf(phraseFrom, phraseTo)
            val z = maxOf(phraseFrom, phraseTo)
            for (b in boxes) {
                val i = learnTokens.indexOfFirst { it === b.token }
                if (i in a..z) c.drawRoundRect(b.rect, 6 * d, 6 * d, phraseP)
            }
        }
        for (b in boxes) {
            val tw = learnP.measureText(b.token.text)
            val tx = b.rect.centerX() - tw / 2
            val ty = b.rect.top + readH + base(learnP)
            val syl = syllables(b.token)
            if (syl != null && prefs.toneColors == "both") {
                // Each character in its tone's colour.
                var x = tx
                var k = 0
                for ((i, sy) in syl.withIndex()) {
                    val n = Character.charCount(b.token.text.codePointAt(k))
                    val ch = b.token.text.substring(k, k + n)
                    learnP.color = toneColor[toneOf(sy) - 1]
                    txt(c, ch, x, ty, learnP)
                    x += learnP.measureText(ch)
                    k += n
                    if (i == syl.size - 1) break
                }
                learnP.color = prefs.learnColor
            } else {
                txt(c, b.token.text, tx, ty, learnP)
            }
            if (isStudy(b.token)) {
                val uy = ty + learnP.fontMetrics.descent * 0.6f
                c.drawLine(tx, uy, tx + tw, uy, studyP)
            }
            if (b.showReading) {
                val rw = readP.measureText(b.token.reading)
                val rx = b.rect.centerX() - rw / 2
                val ry = b.rect.top + base(readP)
                if (syl != null) {
                    // Each pinyin syllable in its tone's colour, spaces kept.
                    var x = rx
                    val parts = b.token.reading!!.split(' ')
                    for ((i, part) in parts.withIndex()) {
                        if (part.isNotEmpty()) {
                            readP.color = toneColor[toneOf(part) - 1]
                            txt(c, part, x, ry, readP)
                            x += readP.measureText(part)
                        }
                        if (i < parts.size - 1) x += readP.measureText(" ")
                    }
                    readP.color = teal
                } else {
                    txt(c, b.token.reading!!, rx, ry, readP)
                }
            }
        }
        var y = readingTopY
        for (l in readingLines) {
            txt(c, l, pad, y + base(readP), readP)
            y += h(readP)
        }
        y = mineTopY
        val mineRtl = rtlOf(mineText) == true
        if (mineHidden && mineLines.isNotEmpty()) {
            // Active recall: a pill instead of the translation, until tapped.
            val pw = pillTextP.measureText(tapToShowLabel) + 28 * d
            val ph = h(pillTextP) + 10 * d
            c.drawRoundRect(pad, y + d, pad + pw, y + d + ph, ph / 2, ph / 2, pillP)
            c.drawText(tapToShowLabel, pad + 14 * d, y + d + 5 * d + base(pillTextP), pillTextP)
        } else {
            for (l in mineLines) {
                txt(c, l, if (mineRtl) w - pad - mineP.measureText(l) else pad, y + base(mineP), mineP)
                y += h(mineP)
            }
        }
        if (!thirdRect.isEmpty) {
            val bx = thirdRect.left
            val by = thirdRect.centerY() - thirdBox / 2
            val box = RectF(bx, by, bx + thirdBox, by + thirdBox)
            if (thirdOn) {
                c.drawRoundRect(box, 3 * d, 3 * d, boxFillP)
                tickP.color = Color.rgb(18, 14, 38)
                val path = android.graphics.Path().apply {
                    moveTo(box.left + thirdBox * 0.22f, box.top + thirdBox * 0.52f)
                    lineTo(box.left + thirdBox * 0.42f, box.top + thirdBox * 0.72f)
                    lineTo(box.left + thirdBox * 0.78f, box.top + thirdBox * 0.30f)
                }
                c.drawPath(path, tickP)
            } else {
                boxP.color = Color.rgb(170, 164, 200)
                c.drawRoundRect(box, 3 * d, 3 * d, boxP)
            }
            val tx = box.right + 8 * d
            val label = android.text.TextUtils.ellipsize(thirdLabel, thirdP, thirdRect.right - tx, android.text.TextUtils.TruncateAt.END).toString()
            c.drawText(label, tx, thirdRect.centerY() + base(thirdP) - h(thirdP) / 2, thirdP)
        }
        y = noteTopY
        for (l in noteLines) {
            c.drawText(l, pad, y + base(noteP), noteP)
            y += h(noteP)
        }
        for (l in diagLines) {
            c.drawText(l, pad, y + base(diagP), diagP)
            y += h(diagP)
        }
    }

    // ---- touch: tap = word / chip, drag = move the panel ----
    private var downRawY = 0f
    private var downX = 0f
    private var downY = 0f
    private var startWinY = 0
    private var dragging = false
    // Phrase lookup: press a word and slide sideways to the last word of the phrase.
    private var phraseFrom = -1
    private var phraseTo = -1
    private var phrasing = false
    private val phraseP = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.argb(90, 92, 200, 200) }
    private fun tokenIndexAt(x: Float, y: Float): Int {
        val b = boxes.firstOrNull { it.rect.contains(x, y) && it.token.isWord }
            // Between two words or past the end of a row: the nearest word on that row.
            ?: boxes.filter { it.token.isWord && y >= it.rect.top && y <= it.rect.bottom }
                .minByOrNull { minOf(abs(it.rect.left - x), abs(it.rect.right - x)) }
            ?: return -1
        return learnTokens.indexOfFirst { it === b.token }
    }
    private fun phraseToken(): Token? {
        if (phraseFrom < 0 || phraseTo < 0) return null
        val a = minOf(phraseFrom, phraseTo)
        val z = maxOf(phraseFrom, phraseTo)
        if (z >= learnTokens.size) return null
        val part = learnTokens.subList(a, z + 1)
        val text = part.joinToString("") { it.text }.trim()
        if (text.isEmpty()) return null
        if (a == z) return part[0]
        val words = part.filter { it.isWord }
        val reading = if (words.all { !it.reading.isNullOrBlank() }) words.joinToString(" ") { it.reading!! } else null
        return Token(text, reading, null)
    }
    // The word a finger went down on, with its line. A subtitle can change between touch
    // and release, and the word then under the finger is not the one that was tapped.
    private var downToken: Token? = null
    private var downLine = ""
    private val slop = ViewConfiguration.get(ctx).scaledTouchSlop

    private fun hit(r: RectF, x: Float, y: Float): Boolean {
        // Wider above and below than sideways, so two chips never share a touch.
        val sx = 4 * d
        val sy = 8 * d
        return x >= r.left - sx && x <= r.right + sx && y >= r.top - sy && y <= r.bottom + sy
    }

    // Pinch: the whole panel grows or shrinks (text size and width together).
    private var pinchSize = 0f
    private var pinchWidth = 0f
    private var pinched = false
    private val scaler = ScaleGestureDetector(ctx, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
        override fun onScaleBegin(g: ScaleGestureDetector): Boolean {
            pinched = true
            dragging = false
            pinchSize = prefs.textSize.toFloat()
            pinchWidth = prefs.panelWidth.toFloat()
            return true
        }

        override fun onScale(g: ScaleGestureDetector): Boolean {
            val f = g.scaleFactor
            pinchSize = (pinchSize * f).coerceIn(12f, 40f)
            pinchWidth = (pinchWidth * f).coerceIn(40f, 100f)
            requestLayout()
            invalidate()
            return true
        }

        override fun onScaleEnd(g: ScaleGestureDetector) {
            prefs.textSize = Math.round(pinchSize)
            prefs.panelWidth = Math.round(pinchWidth)
            pinchSize = 0f
            requestLayout()
            invalidate()
            onResized?.invoke()
        }
    })

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(e: MotionEvent): Boolean {
        if (preview) return false
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> touching = true
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                touching = false
                invalidate()
            }
        }
        scaler.onTouchEvent(e)
        if (e.actionMasked == MotionEvent.ACTION_DOWN) pinched = false
        if (pinched || scaler.isInProgress) {
            removeCallbacks(longPress)
            // A pinch is never a tap or a drag, also for the finger that lifts last.
            if (e.actionMasked == MotionEvent.ACTION_UP || e.actionMasked == MotionEvent.ACTION_CANCEL) pinched = false
            return true
        }
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downRawY = e.rawY
                downX = e.x
                downY = e.y
                startWinY = windowY()
                dragging = false
                longPressed = false
                phrasing = false
                phraseFrom = if (boxes.any { it.rect.contains(e.x, e.y) && it.token.isWord }) tokenIndexAt(e.x, e.y) else -1
                phraseTo = phraseFrom
                downToken = boxes.firstOrNull { it.rect.contains(e.x, e.y) && it.token.isWord }?.token
                downLine = learnTokens.joinToString("") { it.text }
                invalidate()
                postDelayed(longPress, ViewConfiguration.getLongPressTimeout().toLong())
            }
            MotionEvent.ACTION_MOVE -> {
                // A sideways slide that starts on a word marks a phrase; it never moves the panel.
                if (!dragging && !phrasing && !longPressed && phraseFrom >= 0 &&
                    abs(e.x - downX) > slop && abs(e.x - downX) >= abs(e.y - downY)
                ) {
                    phrasing = true
                    removeCallbacks(longPress)
                }
                if (phrasing) {
                    val i = tokenIndexAt(e.x, e.y)
                    if (i >= 0 && i != phraseTo) {
                        phraseTo = i
                        invalidate()
                    }
                    return true
                }
                if (!dragging && abs(e.rawY - downRawY) > slop) {
                    dragging = true
                    removeCallbacks(longPress)
                }
                // Moves by the finger's travel from where the panel was: no jump by the status bar.
                if (dragging) onDragTo?.invoke(startWinY + (e.rawY - downRawY).toInt())
            }
            MotionEvent.ACTION_UP -> {
                removeCallbacks(longPress)
                if (phrasing) {
                    phrasing = false
                    phraseToken()?.let { onWordTap?.invoke(it, learnTokens.joinToString("") { t -> t.text }) }
                    invalidate()
                    return true
                }
                if (longPressed) {
                    longPressed = false
                    dragging = false
                    return true
                }
                if (dragging) {
                    onDragEnd?.invoke()
                } else {
                    when {
                        chips && hit(pairChip, downX, downY) -> onPairTap?.invoke()
                        chips && hit(voiceChip, downX, downY) -> onVoiceTap?.invoke()
                        chips && hit(linesChip, downX, downY) -> onLinesTap?.invoke()
                        !thirdRect.isEmpty && thirdRect.contains(downX, downY) -> onThirdTap?.invoke()
                        mineHidden && mineLines.isNotEmpty() && mineRect.contains(downX, downY) -> {
                            mineHidden = false
                            onReveal?.invoke()
                            requestLayout()
                            invalidate()
                        }
                        downToken != null -> onWordTap?.invoke(downToken!!, downLine)
                        prefs.chipsAuto -> revealChips()
                    }
                }
                dragging = false
            }
            MotionEvent.ACTION_CANCEL -> {
                removeCallbacks(longPress)
                if (phrasing) {
                    phrasing = false
                    invalidate()
                }
                if (dragging) onDragEnd?.invoke()
                dragging = false
            }
        }
        return true
    }
}
