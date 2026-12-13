package app.subtwin

import android.accessibilityservice.AccessibilityService
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Display
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.nl.languageid.LanguageIdentification
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions
import java.text.BreakIterator
import java.util.Locale
import java.util.concurrent.Executors

/**
 * Subtwin for Android. Reads the subtitle the video app is showing (YouTube gives
 * it as text; Netflix and Crunchyroll draw it, so it is read with on-device OCR),
 * then shows the learning-language line with pinyin and your-language line in a
 * panel over the video, speaks it if Spoken Captions is on, and opens a word card
 * when you tap a word.
 *
 * Privacy: only these three apps are watched (see subtwin_service.xml), text you
 * type (edit and password fields) is never read, and screenshots never leave the
 * phone: OCR runs on the device.
 */
class SubtwinService : AccessibilityService() {

    companion object {
        const val YT = "com.google.android.youtube"
        const val NF = "com.netflix.mediaclient"
        const val CR = "com.crunchyroll.crunchyroid"
        val APPS = setOf(YT, NF, CR)

        @Volatile
        var instance: SubtwinService? = null

        private val SPEED = Regex("(\\d+(?:[.,]\\d+)?)\\s?[x×]\\)?$")
        private val TIME = Regex("^[\\d:./ ]+$")
        private val NETFLIX_CONTROLS = setOf("pauseButtonTestTag", "playButtonTestTag", "backwardSeekButtonTestTag")
    }

    private lateinit var prefs: Prefs
    private lateinit var translator: Translator
    private lateinit var speaker: Speaker
    private val main = Handler(Looper.getMainLooper())
    private val work = Executors.newFixedThreadPool(2)
    private val recognizer by lazy { TextRecognition.getClient(ChineseTextRecognizerOptions.Builder().build()) }
    private val langId by lazy { LanguageIdentification.getClient() }

    // what the foreground video app is showing
    private var fg: String? = null
    private val lastClass = HashMap<String, String>()
    private val subRegion = HashMap<String, Rect>()
    private var controlsVisible = false
    private var a11yTexts: Set<String> = emptySet()
    private val videoSpeed = HashMap<String, Float>()

    // current subtitle
    private var current = ""
    private var empties = 0
    private var generation = 0
    private var lastLine: Rendered? = null

    private data class Rendered(val source: String, val learn: String, val mine: String, val learnLang: String)

    // views
    private var overlay: OverlayView? = null
    private var overlayLp: WindowManager.LayoutParams? = null
    private var card: View? = null
    private val wm by lazy { getSystemService(WINDOW_SERVICE) as WindowManager }
    private fun dp(v: Int) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()
    private val landscape get() = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE

    private val scanRunnable = Runnable { scan() }
    private var ocrBusy = false
    private val ocrRunnable = object : Runnable {
        override fun run() {
            checkForeground()
            ocrTick()
            main.postDelayed(this, 700)
        }
    }
    private var ytPending = ""
    private val ytRunnable = Runnable { onCaption(ytPending, fromOcr = false) }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        prefs = Prefs(this)
        translator = Translator(prefs)
        speaker = Speaker(this, prefs)
        speaker.onError = { msg -> main.post { showNote(msg) } }
        Words.init(this)
        work.execute { ZhDict.load(this) }
        createOverlay()
        main.postDelayed(ocrRunnable, 1000)
    }

    override fun onDestroy() {
        instance = null
        main.removeCallbacksAndMessages(null)
        removeCard()
        overlay?.let { try { wm.removeView(it) } catch (_: Exception) {} }
        overlay = null
        speaker.shutdown()
        work.shutdownNow()
        super.onDestroy()
    }

    override fun onInterrupt() {}

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        placeOverlay()
    }

    /** Settings changed in the app: redraw the current line with the new options. */
    fun refresh() {
        main.post {
            placeOverlay()
            val o = overlay ?: return@post
            o.pairLabel = pairLabel()
            o.voiceOn = prefs.ttsOn
            if (!prefs.enabled) hideOverlay() else rerender()
        }
    }

    // ------------------------------------------------------------------ reading

    override fun onAccessibilityEvent(e: AccessibilityEvent) {
        val pkg = e.packageName?.toString()
        if (pkg != null && pkg in APPS && e.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            // Only screens count: menus and dialogs over the player send their own class names.
            val cls = e.className?.toString() ?: ""
            if (cls.endsWith("Activity")) lastClass[pkg] = cls
        }
        main.removeCallbacks(scanRunnable)
        main.postDelayed(scanRunnable, 100)
    }

    private fun foregroundRoot(): kotlin.Pair<String, AccessibilityNodeInfo>? {
        val ws: List<AccessibilityWindowInfo> = try { windows } catch (_: Exception) { emptyList() }
        for (w in ws) {
            if (w.type != AccessibilityWindowInfo.TYPE_APPLICATION) continue
            val root = w.root ?: continue
            val pkg = root.packageName?.toString() ?: continue
            if (pkg in APPS && (w.isActive || w.isFocused)) return pkg to root
        }
        return null
    }

    /** Events come only from the video apps, so notice here when the user has left them. */
    private fun checkForeground() {
        if (fg == null) return
        if (foregroundRoot() == null) {
            fg = null
            current = ""
            hideOverlay()
            removeCard()
            speaker.stop()
        }
    }

    private fun scan() {
        if (!prefs.enabled) return
        val found = foregroundRoot()
        if (found == null) {
            if (fg != null) {
                fg = null
                hideOverlay()
                speaker.stop()
            }
            return
        }
        val (pkg, root) = found
        if (fg != pkg) {
            fg = pkg
            current = ""
        }
        val texts = HashSet<String>()
        val ytLines = mutableListOf<kotlin.Pair<Rect, String>>()
        var controls = false
        var regionSeen = false
        var budget = 3000
        fun walk(n: AccessibilityNodeInfo?) {
            if (n == null || budget-- <= 0) return
            val id = n.viewIdResourceName?.substringAfter(":id/") ?: ""
            val r = Rect()
            when (id) {
                "exo_subtitles", "playerTappableContainerTestTag" -> {
                    n.getBoundsInScreen(r)
                    if (r.width() > 0 && r.height() > 0) {
                        subRegion[pkg] = Rect(r)
                        regionSeen = true
                    }
                }
                "playback_button", "seek_bar" -> if (n.isVisibleToUser) controls = true
            }
            if (pkg == NF && id in NETFLIX_CONTROLS) controls = true
            if (!n.isEditable && !n.isPassword) {
                val t = (n.text ?: n.contentDescription)?.toString()?.trim().orEmpty()
                if (t.isNotEmpty()) {
                    if (id == "subtitle_window_identifier") {
                        n.getBoundsInScreen(r)
                        ytLines.add(Rect(r) to t)
                    } else {
                        texts.add(norm(t))
                        if (t.length < 30) SPEED.find(t)?.let { m ->
                            m.groupValues[1].replace(',', '.').toFloatOrNull()?.takeIf { it in 0.25f..4f }?.let { videoSpeed[pkg] = it }
                        }
                    }
                }
            }
            for (i in 0 until n.childCount) walk(n.getChild(i))
        }
        walk(root)
        // Left the player (and the whole tree was read): stop reading that area.
        if (!regionSeen && budget > 0) subRegion.remove(pkg)
        a11yTexts = texts
        controlsVisible = controls
        if (pkg == YT) {
            val caption = ytLines.sortedWith(compareBy({ it.first.top }, { it.first.left })).joinToString(" ") { it.second }
            if (caption != ytPending) {
                ytPending = caption
                main.removeCallbacks(ytRunnable)
                // Auto-generated captions roll word by word: wait until the line settles.
                main.postDelayed(ytRunnable, if (caption.isEmpty()) 600L else 350L)
            }
        }
    }

    private fun norm(s: String) = s.lowercase().filter { it.isLetterOrDigit() }

    private fun excludedRects(): List<Rect> = listOfNotNull(overlay, card).filter { it.isShown }.map { v ->
        val loc = IntArray(2)
        v.getLocationOnScreen(loc)
        Rect(loc[0], loc[1], loc[0] + v.width, loc[1] + v.height)
    }

    /** Netflix and Crunchyroll: screenshot, crop, OCR on the phone. */
    private fun ocrTick() {
        if (!prefs.enabled || ocrBusy || Build.VERSION.SDK_INT < 30) return
        val pkg = fg ?: return
        if (pkg == YT) return
        if (controlsVisible || card != null) return
        // Read only while the player is on screen.
        if (subRegion[pkg] == null) return
        if (pkg == NF && lastClass[NF]?.let { !it.contains("PlayerActivity") } == true) return
        ocrBusy = true
        val exclude = excludedRects()
        takeScreenshot(Display.DEFAULT_DISPLAY, mainExecutor, object : TakeScreenshotCallback {
            override fun onSuccess(s: ScreenshotResult) {
                val hb = s.hardwareBuffer
                val full = try {
                    Bitmap.wrapHardwareBuffer(hb, s.colorSpace)?.copy(Bitmap.Config.ARGB_8888, false)
                } finally {
                    hb.close()
                }
                if (full == null) {
                    ocrBusy = false
                    return
                }
                val region = Rect(subRegion[pkg] ?: Rect(0, 0, full.width, full.height))
                if (!region.intersect(0, 0, full.width, full.height) || region.height() < 20) {
                    ocrBusy = false
                    return
                }
                val crop = Bitmap.createBitmap(full, region.left, region.top, region.width(), region.height())
                val known = a11yTexts
                recognizer.process(InputImage.fromBitmap(crop, 0))
                    .addOnSuccessListener { res ->
                        val lines = mutableListOf<String>()
                        for (b in res.textBlocks) {
                            val bb = b.boundingBox
                            if (bb != null) {
                                bb.offset(region.left, region.top)
                                if (exclude.any { Rect.intersects(it, bb) }) continue
                            }
                            for (l in b.lines) {
                                val t = l.text.trim()
                                if (t.isEmpty() || TIME.matches(t)) continue
                                if (t.count { it.isLetter() } < 1) continue
                                if (norm(t) in known) continue
                                lines.add(t)
                            }
                        }
                        ocrBusy = false
                        onCaption(joinLines(lines), fromOcr = true)
                    }
                    .addOnFailureListener { ocrBusy = false }
            }

            override fun onFailure(code: Int) {
                ocrBusy = false
            }
        })
    }

    private fun isHan(c: Char) = Character.UnicodeScript.of(c.code) == Character.UnicodeScript.HAN

    private fun joinLines(lines: List<String>): String {
        val sb = StringBuilder()
        for (l in lines) {
            if (sb.isNotEmpty() && !(isHan(sb.last()) && isHan(l.first()))) sb.append(' ')
            sb.append(l)
        }
        return sb.toString()
    }

    private fun similar(a: String, b: String): Boolean {
        if (a == b) return true
        if (a.isEmpty() || b.isEmpty()) return false
        val x = norm(a)
        val y = norm(b)
        if (x == y) return true
        val n = maxOf(x.length, y.length)
        if (n == 0) return true
        return 1.0 - editDistance(x, y).toDouble() / n >= 0.85
    }

    private fun editDistance(a: String, b: String): Int {
        var prev = IntArray(b.length + 1) { it }
        for (i in 1..a.length) {
            val cur = IntArray(b.length + 1)
            cur[0] = i
            for (j in 1..b.length) {
                cur[j] = minOf(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + if (a[i - 1] == b[j - 1]) 0 else 1)
            }
            prev = cur
        }
        return prev[b.length]
    }

    // ------------------------------------------------------------------ showing

    private fun onCaption(text: String, fromOcr: Boolean) {
        val t = text.trim()
        if (t.isEmpty()) {
            empties++
            // OCR misses a frame now and then; YouTube removes its node for real.
            if (!fromOcr || empties >= 2) {
                if (current.isNotEmpty()) {
                    current = ""
                    hideOverlay()
                }
            }
            return
        }
        empties = 0
        if (similar(t, current)) return
        current = t
        val gen = ++generation
        val pair = prefs.pair
        work.execute { process(t, pair, gen) }
    }

    private fun detect(text: String): String {
        if (text.any { isHan(it) }) return "zh"
        return try {
            Tasks.await(langId.identifyLanguage(text))
        } catch (_: Exception) {
            "und"
        }
    }

    private fun process(src: String, pair: Prefs.Pair, gen: Int) {
        var note = ""
        val lang = detect(src)
        fun tr(to: String): String = try {
            translator.translate(src, to)
        } catch (e: Exception) {
            note = e.message ?: "translation failed"
            ""
        }
        val learn = if (Langs.same(lang, pair.learn)) src else if (prefs.showLearn) tr(pair.learn) else ""
        val mine = if (!prefs.showMine) "" else if (Langs.same(lang, pair.mine)) "" else tr(pair.mine)
        if (gen != generation) return
        val r = Rendered(src, learn.ifBlank { src }, mine, if (learn.isBlank()) lang else pair.learn)
        main.post {
            if (gen != generation) return@post
            lastLine = r
            render(r, note)
            if (prefs.ttsOn) {
                val (say, sayLang) = if (prefs.ttsRead == "mine" && r.mine.isNotBlank()) r.mine to pair.mine else r.learn to r.learnLang
                speaker.speak(say, sayLang, currentSpeed())
            }
        }
    }

    private fun currentSpeed(): Float = prefs.fixedSpeed.takeIf { it > 0f } ?: (fg?.let { videoSpeed[it] } ?: 1f)

    private fun tokens(text: String, lang: String): List<Token> {
        if (Langs.isZh(lang) || text.any { isHan(it) }) return ZhDict.segment(text)
        val it = BreakIterator.getWordInstance(Locale.forLanguageTag(lang))
        it.setText(text)
        val out = mutableListOf<Token>()
        var start = it.first()
        var end = it.next()
        while (end != BreakIterator.DONE) {
            out.add(Token(text.substring(start, end), null, null))
            start = end
            end = it.next()
        }
        return out
    }

    private fun hasNonLatinLetters(s: String) = s.any {
        it.isLetter() && Character.UnicodeScript.of(it.code) != Character.UnicodeScript.LATIN && !isHan(it)
    }

    private fun render(r: Rendered, note: String = "") {
        val o = overlay ?: return
        val learnLang = r.learnLang
        o.learnTokens = if (prefs.showLearn) tokens(r.learn, learnLang) else emptyList()
        o.showReadingFor = { t -> prefs.showReading && (!prefs.readingUnknownOnly || !Words.isKnown(t.text, learnLang)) }
        o.lineReading = ""
        o.mineText = r.mine
        o.note = note
        o.pairLabel = pairLabel()
        o.voiceOn = prefs.ttsOn
        showOverlay()
        if (prefs.showReading && prefs.showLearn && hasNonLatinLetters(r.learn)) {
            val text = r.learn
            val gen = generation
            work.execute {
                val rm = translator.romanize(text, learnLang)
                main.post {
                    if (gen == generation && rm.isNotBlank()) {
                        o.lineReading = rm
                        o.requestLayout()
                        o.invalidate()
                    }
                }
            }
        }
    }

    private fun rerender() {
        val r = lastLine ?: return
        if (current.isEmpty()) return
        render(r)
    }

    private fun showNote(msg: String) {
        val o = overlay ?: return
        o.note = msg
        o.requestLayout()
        o.invalidate()
    }

    private fun pairLabel(): String {
        val p = prefs.pair
        return "${p.learn.substringBefore('-').uppercase()} > ${p.mine.substringBefore('-').uppercase()}"
    }

    // ------------------------------------------------------------------ overlay

    private fun createOverlay() {
        val o = OverlayView(this, prefs)
        o.visibility = View.GONE
        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT
        ).apply { gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL }
        o.onPairTap = {
            prefs.activePair = (prefs.activePair + 1) % prefs.pairs.size
            val src = current
            current = ""
            if (src.isNotEmpty()) onCaption(src, fromOcr = false)
            o.pairLabel = pairLabel()
            o.invalidate()
        }
        o.onVoiceTap = {
            prefs.ttsOn = !prefs.ttsOn
            if (!prefs.ttsOn) speaker.stop()
            o.voiceOn = prefs.ttsOn
            o.invalidate()
        }
        o.onDragTo = { y ->
            lp.y = y.coerceIn(0, resources.displayMetrics.heightPixels - o.height)
            try { wm.updateViewLayout(o, lp) } catch (_: Exception) {}
        }
        o.onDragEnd = { prefs.setOverlayY(landscape, lp.y) }
        o.onWordTap = { token, line -> openCard(token, line) }
        overlay = o
        overlayLp = lp
        placeOverlay()
        try {
            wm.addView(o, lp)
        } catch (_: Exception) {
            overlay = null
        }
    }

    private fun placeOverlay() {
        val lp = overlayLp ?: return
        val h = resources.displayMetrics.heightPixels
        val saved = prefs.overlayY(landscape)
        // Default: top of the screen in fullscreen, under the video when upright.
        lp.y = if (saved >= 0) saved.coerceAtMost(h - dp(60)) else if (landscape) dp(6) else (h * 0.34).toInt()
        overlay?.let { try { wm.updateViewLayout(it, lp) } catch (_: Exception) {} }
    }

    private fun showOverlay() {
        val o = overlay ?: return
        o.visibility = View.VISIBLE
        o.requestLayout()
        o.invalidate()
    }

    private fun hideOverlay() {
        overlay?.visibility = View.GONE
    }

    // ------------------------------------------------------------------ word card

    private fun removeCard() {
        card?.let { try { wm.removeView(it) } catch (_: Exception) {} }
        card = null
    }

    private fun openCard(token: Token, line: String) {
        removeCard()
        val pair = prefs.pair
        val lang = lastLine?.learnLang ?: pair.learn
        val word = token.text.trim()
        if (prefs.tapSpeak) speaker.speak(word, lang, 0.9f)

        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(14), dp(18), dp(14))
            background = GradientDrawable().apply {
                setColor(Color.rgb(28, 22, 56))
                cornerRadius = dp(16).toFloat()
                setStroke(dp(1), Color.rgb(92, 200, 200))
            }
        }
        fun tv(size: Float, color: Int, bold: Boolean = false) = TextView(this).apply {
            textSize = size
            setTextColor(color)
            if (bold) typeface = Typeface.DEFAULT_BOLD
            setPadding(0, dp(2), 0, dp(2))
        }
        val wordV = tv(30f, Color.WHITE, true).apply { text = word }
        val readV = tv(16f, Color.rgb(92, 200, 200)).apply { text = token.reading ?: "" }
        val glossV = tv(13f, Color.rgb(190, 184, 220)).apply { text = token.gloss ?: "" }
        val trV = tv(18f, Color.rgb(255, 209, 102)).apply { text = "..." }
        val aiV = tv(14f, Color.rgb(230, 228, 240))
        box.addView(wordV)
        box.addView(readV)
        if (!token.gloss.isNullOrBlank()) box.addView(glossV)
        box.addView(trV)
        box.addView(aiV)

        val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; setPadding(0, dp(8), 0, 0) }
        fun btn(label: String, action: (Button) -> Unit) = Button(this).apply {
            text = label
            textSize = 12f
            isAllCaps = false
            setTextColor(Color.WHITE)
            background = GradientDrawable().apply { setColor(Color.rgb(44, 36, 84)); cornerRadius = dp(18).toFloat() }
            setPadding(dp(12), 0, dp(12), 0)
            minHeight = dp(36)
            minimumHeight = dp(36)
            minWidth = 0
            minimumWidth = 0
            setOnClickListener { action(this) }
        }
        val lp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
            marginEnd = dp(6)
        }
        fun knownLabel() = if (Words.isKnown(word, lang)) getString(R.string.card_known_yes) else getString(R.string.card_known)
        row.addView(btn(getString(R.string.card_listen)) { speaker.speak(word, lang, 0.9f) }, lp)
        row.addView(btn(knownLabel()) { b ->
            val known = !Words.isKnown(word, lang)
            Words.save(word, lang, readV.text.toString(), trV.text.toString().takeIf { it != "..." } ?: "", known)
            b.text = knownLabel()
            rerender()
        }, lp)
        row.addView(btn(getString(R.string.card_save)) { b ->
            val existing = Words.find(word, lang)
            Words.save(word, lang, readV.text.toString(), trV.text.toString().takeIf { it != "..." } ?: "", existing?.known ?: false)
            b.text = getString(R.string.card_saved)
        }, lp)
        row.addView(btn(getString(R.string.card_ask_ai)) {
            aiV.text = getString(R.string.card_thinking)
            work.execute {
                val ans = try {
                    translator.explain(word, line, lang, pair.mine)
                } catch (e: Exception) {
                    e.message ?: "AI error"
                }
                main.post { aiV.text = ans }
            }
        }, lp)
        row.addView(btn("✕") { removeCard() }, lp)
        box.addView(row)

        val scroll = ScrollView(this).apply { addView(box) }
        scroll.setOnTouchListener { _, e ->
            if (e.actionMasked == MotionEvent.ACTION_OUTSIDE) removeCard()
            false
        }
        val w = minOf((resources.displayMetrics.widthPixels * 0.9).toInt(), dp(440))
        val clp = WindowManager.LayoutParams(
            w, WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT
        ).apply { gravity = Gravity.CENTER }
        try {
            wm.addView(scroll, clp)
            card = scroll
        } catch (_: Exception) {
        }

        // Fill in the translation (and romanization outside Chinese) in the background.
        work.execute {
            val tr = try {
                translator.translate(word, pair.mine)
            } catch (e: Exception) {
                e.message ?: ""
            }
            val rm = if (token.reading == null && hasNonLatinLetters(word)) translator.romanize(word, lang) else ""
            main.post {
                trV.text = tr
                if (rm.isNotBlank()) readV.text = rm
                Words.find(word, lang)?.let { if (it.translation.isBlank() && tr.isNotBlank()) Words.save(word, lang, readV.text.toString(), tr, it.known) }
            }
        }
    }
}
