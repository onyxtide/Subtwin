package app.subtwin.probe

import android.accessibilityservice.AccessibilityService
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Display
import android.view.Gravity
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions

/**
 * Feasibility probe: can an accessibility service see the subtitle text that
 * Netflix / Crunchyroll / YouTube draw over their video? It logs every piece of
 * on-screen text that appears inside those three apps, marks the ones that look
 * like subtitles, shows the latest one in a small bar at the top of the screen,
 * and can test whether a screenshot of the player comes back black (FLAG_SECURE).
 */
class ProbeService : AccessibilityService() {

    companion object {
        val TARGETS = mapOf(
            "com.netflix.mediaclient" to "Netflix",
            "com.crunchyroll.crunchyroid" to "Crunchyroll",
            "com.google.android.youtube" to "YouTube",
        )
        private val SUB_HINT = Regex("subtitle|caption|cue|timedtext|subs|closedcaption", RegexOption.IGNORE_CASE)

        @Volatile
        var instance: ProbeService? = null

        @Volatile
        var lastShot: Bitmap? = null

        @Volatile
        var lastShotInfo: String = ""
    }

    private val handler = Handler(Looper.getMainLooper())
    private val prevTexts = HashMap<String, Set<String>>()
    private var lastEventText = ""
    private var overlay: LinearLayout? = null
    private var liveText: TextView? = null
    var overlayOn = true
        private set

    private val scanRunnable = Runnable { scan() }

    // ---- OCR test (v0.2): for players that draw subtitles without exposing text ----
    /** Where each app's player draws subtitles, found by view id during scans. */
    private val subRegion = HashMap<String, Rect>()
    private var fgPkg: String? = null
    var ocrOn = true
        private set
    private var ocrBusy = false
    private var lastOcrText = ""
    private var ocrButton: Button? = null
    // The Chinese model also reads Latin script (English, Spanish, pinyin).
    private val recognizer by lazy { TextRecognition.getClient(ChineseTextRecognizerOptions.Builder().build()) }
    private val ocrRunnable = object : Runnable {
        override fun run() {
            ocrTick()
            handler.postDelayed(this, 800)
        }
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        ProbeLog.init(this)
        ProbeLog.add("start", deviceInfo())
        showOverlay()
        ProbeLog.add("start", "probe v0.2: OCR test on, typed text is never logged")
        handler.postDelayed(ocrRunnable, 1500)
    }

    override fun onDestroy() {
        handler.removeCallbacks(ocrRunnable)
        hideOverlay()
        instance = null
        super.onDestroy()
    }

    override fun onInterrupt() {}

    private fun deviceInfo(): String {
        val sb = StringBuilder()
        sb.append("device=${Build.MANUFACTURER} ${Build.MODEL}, android=${Build.VERSION.RELEASE} (sdk ${Build.VERSION.SDK_INT})")
        for ((pkg, name) in TARGETS) {
            val v = try {
                packageManager.getPackageInfo(pkg, 0).versionName
            } catch (_: Exception) {
                "not installed"
            }
            sb.append(", $name=$v")
        }
        return sb.toString()
    }

    override fun onAccessibilityEvent(e: AccessibilityEvent) {
        val pkg = e.packageName?.toString() ?: return
        val app = TARGETS[pkg] ?: return

        if (e.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            fgPkg = pkg
            ProbeLog.add("screen", "$app ${e.className}")
        }

        // Some players announce cues to screen readers instead of exposing nodes.
        // Typed text (TYPE_VIEW_TEXT_CHANGED) is deliberately ignored: logins, PINs.
        if (e.eventType == AccessibilityEvent.TYPE_ANNOUNCEMENT) {
            val t = (e.text?.joinToString(" ") ?: "").ifBlank { e.contentDescription?.toString() ?: "" }.trim()
            if (t.isNotEmpty() && t != lastEventText) {
                lastEventText = t
                ProbeLog.add("event", "$app type=${AccessibilityEvent.eventTypeToString(e.eventType)} \"$t\"")
                setLive("$app (event): $t")
            }
        }

        // Coalesce bursts of content-changed events into one tree scan.
        handler.removeCallbacks(scanRunnable)
        handler.postDelayed(scanRunnable, 120)
    }

    private data class Found(val text: String, val cls: String, val id: String, val bounds: Rect, val hint: Boolean)

    private fun targetRoots(): List<Pair<String, AccessibilityNodeInfo>> {
        val out = mutableListOf<Pair<String, AccessibilityNodeInfo>>()
        val ws: List<AccessibilityWindowInfo> = try {
            windows
        } catch (_: Exception) {
            emptyList()
        }
        for (w in ws) {
            val root = w.root ?: continue
            val pkg = root.packageName?.toString() ?: continue
            if (pkg in TARGETS) out.add(pkg to root)
        }
        if (out.isEmpty()) {
            val r = rootInActiveWindow
            val p = r?.packageName?.toString()
            if (r != null && p != null && p in TARGETS) out.add(p to r)
        }
        return out
    }

    private fun collect(pkg: String, n: AccessibilityNodeInfo?, out: MutableList<Found>, budget: IntArray, parentHint: Boolean) {
        if (n == null || budget[0]-- <= 0) return
        val cls = n.className?.toString() ?: ""
        val id = n.viewIdResourceName ?: ""
        val shortId = id.substringAfter(":id/")
        if (shortId == "exo_subtitles" || shortId == "subtitles_renderer") {
            val r = Rect()
            n.getBoundsInScreen(r)
            if (r.width() > 0 && r.height() > 0) subRegion[pkg] = r
        }
        val hint = parentHint || SUB_HINT.containsMatchIn(cls) || SUB_HINT.containsMatchIn(id)
        // Never read what the user types: email, password, PIN fields.
        val isPrivate = n.isEditable || n.isPassword
        val t = if (isPrivate) "" else (n.text?.toString() ?: n.contentDescription?.toString() ?: "").trim()
        if (t.isNotEmpty() && t.length <= 400) {
            val r = Rect()
            n.getBoundsInScreen(r)
            out.add(Found(t, cls.substringAfterLast('.'), id.substringAfter(":id/"), r, hint))
        }
        for (i in 0 until n.childCount) collect(pkg, n.getChild(i), out, budget, hint)
    }

    private fun scan() {
        val screenH = resources.displayMetrics.heightPixels
        val bottomLine = screenH * 0.55
        for ((pkg, root) in targetRoots()) {
            val app = TARGETS[pkg] ?: continue
            val found = mutableListOf<Found>()
            fgPkg = pkg
            collect(pkg, root, found, intArrayOf(2500), false)
            val now = found.map { it.text }.toSet()
            val before = prevTexts[pkg] ?: emptySet()
            prevTexts[pkg] = now
            for (f in found) {
                if (f.text in before) continue
                val low = f.bounds.top > bottomLine
                val tag = if (f.hint) "SUB?" else if (low) "low" else "text"
                ProbeLog.add(tag, "$app \"${f.text}\" cls=${f.cls} id=${f.id} at=${f.bounds.toShortString()}")
                if (f.hint || low) setLive("$app: ${f.text}")
            }
        }
    }

    // ---------- overlay ----------

    private fun dp(v: Int) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

    private fun showOverlay() {
        if (overlay != null) return
        val wm = getSystemService(WINDOW_SERVICE) as WindowManager
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setBackgroundColor(Color.argb(200, 18, 14, 38))
            setPadding(dp(8), dp(4), dp(4), dp(4))
            gravity = Gravity.CENTER_VERTICAL
        }
        val tv = TextView(this).apply {
            setTextColor(Color.rgb(255, 209, 102))
            textSize = 13f
            maxLines = 3
            text = "Subtwin probe: waiting for Netflix / Crunchyroll / YouTube"
        }
        bar.addView(tv, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        fun btn(label: String, onClick: () -> Unit) = Button(this).apply {
            text = label
            textSize = 11f
            minWidth = 0
            minimumWidth = 0
            setPadding(dp(6), 0, dp(6), 0)
            setOnClickListener { onClick() }
        }
        val ob = btn("OCR on") { toggleOcr() }
        ocrButton = ob
        bar.addView(ob)
        bar.addView(btn("SHOT") { screenshotTest() })
        bar.addView(btn("TREE") { dumpTree() })
        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply { gravity = Gravity.TOP }
        try {
            wm.addView(bar, lp)
            overlay = bar
            liveText = tv
            overlayOn = true
        } catch (e: Exception) {
            ProbeLog.add("error", "overlay: ${e.message}")
        }
    }

    private fun hideOverlay() {
        val o = overlay ?: return
        try {
            (getSystemService(WINDOW_SERVICE) as WindowManager).removeView(o)
        } catch (_: Exception) {
        }
        overlay = null
        liveText = null
        overlayOn = false
    }

    fun toggleOverlay() {
        if (overlay == null) showOverlay() else hideOverlay()
    }

    private fun setLive(s: String) {
        handler.post { liveText?.text = s }
    }

    // ---------- tests ----------

    fun dumpTree() {
        val roots = targetRoots()
        if (roots.isEmpty()) {
            ProbeLog.add("tree", "no Netflix/Crunchyroll/YouTube window visible")
            setLive("TREE: open the player first")
            return
        }
        var count = 0
        for ((pkg, root) in roots) {
            ProbeLog.add("tree", "---- ${TARGETS[pkg]} ----")
            fun walk(n: AccessibilityNodeInfo?, depth: Int) {
                if (n == null || count > 1500) return
                count++
                val r = Rect()
                n.getBoundsInScreen(r)
                val t = if (n.isEditable || n.isPassword) "<typed text hidden>" else (n.text?.toString() ?: "").take(80)
                val d = (n.contentDescription?.toString() ?: "").take(80)
                ProbeLog.add(
                    "tree",
                    "${" ".repeat(depth)}${n.className?.toString()?.substringAfterLast('.')}" +
                        " id=${n.viewIdResourceName?.substringAfter(":id/") ?: "-"}" +
                        (if (t.isNotEmpty()) " text=\"$t\"" else "") +
                        (if (d.isNotEmpty()) " desc=\"$d\"" else "") +
                        " at=${r.toShortString()} vis=${n.isVisibleToUser}"
                )
                for (i in 0 until n.childCount) walk(n.getChild(i), depth + 1)
            }
            walk(root, 0)
        }
        ProbeLog.add("tree", "dumped $count nodes")
        setLive("TREE: dumped $count nodes")
    }

    fun screenshotTest() {
        if (Build.VERSION.SDK_INT < 30) {
            ProbeLog.add("shot", "needs Android 11+")
            setLive("SHOT: needs Android 11+")
            return
        }
        takeScreenshot(Display.DEFAULT_DISPLAY, mainExecutor, object : TakeScreenshotCallback {
            override fun onSuccess(s: ScreenshotResult) {
                val hb = s.hardwareBuffer
                val bmp = Bitmap.wrapHardwareBuffer(hb, s.colorSpace)?.copy(Bitmap.Config.ARGB_8888, false)
                hb.close()
                if (bmp == null) {
                    ProbeLog.add("shot", "display: got buffer but no bitmap")
                    return
                }
                val all = litPercent(bmp, 0.0, 1.0)
                val bottom = litPercent(bmp, 0.6, 1.0)
                val info = "display ${bmp.width}x${bmp.height}: lit pixels whole=$all% bottom40%=$bottom%"
                ProbeLog.add("shot", info)
                setLive("SHOT: $info")
                val w = 540
                lastShot = Bitmap.createScaledBitmap(bmp, w, (bmp.height * w / bmp.width.toFloat()).toInt(), true)
                lastShotInfo = info
            }

            override fun onFailure(code: Int) {
                ProbeLog.add("shot", "display screenshot failed, code=$code")
                setLive("SHOT failed, code=$code")
            }
        })
        // Screenshots are rate-limited (about one per second), so the per-window
        // test that tells FLAG_SECURE apart runs a moment later.
        if (Build.VERSION.SDK_INT >= 34) handler.postDelayed({ windowShots() }, 1500)
    }

    private fun windowShots() {
        if (Build.VERSION.SDK_INT < 34) return
        val ws = try {
            windows
        } catch (_: Exception) {
            emptyList()
        }
        run {
            for (w in ws) {
                val pkg = w.root?.packageName?.toString() ?: continue
                val app = TARGETS[pkg] ?: continue
                takeScreenshotOfWindow(w.id, mainExecutor, object : TakeScreenshotCallback {
                    override fun onSuccess(s: ScreenshotResult) {
                        s.hardwareBuffer.close()
                        ProbeLog.add("shot", "$app window: screenshot allowed")
                    }

                    override fun onFailure(code: Int) {
                        val why = if (code == ERROR_TAKE_SCREENSHOT_SECURE_WINDOW) "SECURE window (FLAG_SECURE)" else "code=$code"
                        ProbeLog.add("shot", "$app window: blocked, $why")
                    }
                })
            }
        }
    }

    fun toggleOcr() {
        ocrOn = !ocrOn
        ocrButton?.text = if (ocrOn) "OCR on" else "OCR off"
        ProbeLog.add("ocr", if (ocrOn) "turned on" else "turned off")
    }

    private fun overlayRect(): Rect? {
        val o = overlay ?: return null
        val loc = IntArray(2)
        o.getLocationOnScreen(loc)
        return Rect(loc[0], loc[1], loc[0] + o.width, loc[1] + o.height)
    }

    /**
     * One OCR round: screenshot, crop to the player's subtitle area (or the lower
     * part of the screen), recognise text on the phone, log it when it changes.
     */
    private fun ocrTick() {
        if (!ocrOn || ocrBusy || Build.VERSION.SDK_INT < 30) return
        val pkg = fgPkg ?: return
        val app = TARGETS[pkg] ?: return
        if (targetRoots().none { it.first == pkg }) return
        ocrBusy = true
        val t0 = System.currentTimeMillis()
        takeScreenshot(Display.DEFAULT_DISPLAY, mainExecutor, object : TakeScreenshotCallback {
            override fun onSuccess(s: ScreenshotResult) {
                val hb = s.hardwareBuffer
                val full = Bitmap.wrapHardwareBuffer(hb, s.colorSpace)?.copy(Bitmap.Config.ARGB_8888, false)
                hb.close()
                if (full == null) {
                    ocrBusy = false
                    return
                }
                val region = Rect(subRegion[pkg] ?: Rect(0, (full.height * 0.45).toInt(), full.width, full.height))
                if (!region.intersect(0, 0, full.width, full.height) || region.height() < 10) {
                    ocrBusy = false
                    return
                }
                val crop = Bitmap.createBitmap(full, region.left, region.top, region.width(), region.height())
                val ov = overlayRect()
                val t1 = System.currentTimeMillis()
                recognizer.process(InputImage.fromBitmap(crop, 0))
                    .addOnSuccessListener { res ->
                        val lines = res.textBlocks.filter { b ->
                            val bb = b.boundingBox ?: return@filter true
                            bb.offset(region.left, region.top)
                            ov == null || !Rect.intersects(bb, ov)
                        }.flatMap { b -> b.lines.map { it.text.trim() } }.filter { it.isNotEmpty() }
                        val text = lines.joinToString(" / ")
                        val ms = System.currentTimeMillis() - t0
                        val ocrMs = System.currentTimeMillis() - t1
                        if (text != lastOcrText) {
                            lastOcrText = text
                            val where = if (subRegion[pkg] != null) "subtitle view" else "lower screen"
                            ProbeLog.add("ocr", "$app \"$text\" (${ms}ms total, ${ocrMs}ms ocr, $where ${region.toShortString()})")
                            if (text.isNotEmpty()) setLive("$app OCR: $text")
                        }
                        ocrBusy = false
                    }
                    .addOnFailureListener { e ->
                        ProbeLog.add("ocr", "$app failed: ${e.message}")
                        ocrBusy = false
                    }
            }

            override fun onFailure(code: Int) {
                // Rate limit (3) is expected now and then; log the rest once per change.
                if (code != ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT && lastOcrText != "fail$code") {
                    lastOcrText = "fail$code"
                    ProbeLog.add("ocr", "$app screenshot failed, code=$code")
                }
                ocrBusy = false
            }
        })
    }

    /** Share of sampled pixels in a horizontal band that are not near-black. */
    private fun litPercent(b: Bitmap, from: Double, to: Double): Int {
        val y0 = (b.height * from).toInt()
        val y1 = (b.height * to).toInt().coerceAtMost(b.height)
        var lit = 0
        var total = 0
        val stepX = maxOf(1, b.width / 80)
        val stepY = maxOf(1, (y1 - y0) / 60)
        var y = y0
        while (y < y1) {
            var x = 0
            while (x < b.width) {
                val c = b.getPixel(x, y)
                if (Color.red(c) + Color.green(c) + Color.blue(c) > 60) lit++
                total++
                x += stepX
            }
            y += stepY
        }
        return if (total == 0) 0 else lit * 100 / total
    }
}
