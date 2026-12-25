package app.subtwin

import android.accessibilityservice.AccessibilityService
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Picture
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.TypedValue
import android.view.Display
import android.view.Gravity
import android.media.AudioManager
import android.view.KeyEvent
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
import com.google.mlkit.vision.text.TextRecognizer
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions
import com.google.mlkit.vision.text.devanagari.DevanagariTextRecognizerOptions
import com.google.mlkit.vision.text.japanese.JapaneseTextRecognizerOptions
import com.google.mlkit.vision.text.korean.KoreanTextRecognizerOptions
import java.text.BreakIterator
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import kotlin.math.abs

/**
 * Subtwin for Android. Reads the subtitle the video app is showing (YouTube gives
 * it as text; the other apps draw it, so it is read from the picture),
 * then shows the learning-language line with pinyin and your-language line in a
 * panel over the video, speaks it if Spoken Captions is on, and opens a word card
 * when you tap a word.
 *
 * Privacy: only the apps in [Apps] are watched (the social ones only once you turn them
 * on), text you type (edit and password fields) is never read, and screenshots stay on
 * the phone unless you pick the AI reader in Settings.
 */
class SubtwinService : AccessibilityService() {

    companion object {
        private val JA_KANJI_END = Regex("[\\u3005\\u3400-\\u9fff\\uf900-\\ufaff]$")
        private val JA_HIRA = Regex("[\\u3041-\\u309f]+")
        private val JA_PARTICLE = setOf(
            "は", "が", "を", "に", "で", "と", "も", "の", "へ", "や", "か", "ね", "よ", "な",
            "から", "まで", "より", "だけ", "しか", "ほど", "など", "って", "でも", "には", "では", "とは", "です", "だ",
        )
        private const val YT = Apps.YT
        private const val NF = Apps.NF
        private const val CR = Apps.CR

        @Volatile
        var instance: SubtwinService? = null

        private const val NOTE_GAP = 5 * 60_000L
        /** The note about lines translated twice: once per app and language in an evening. */
        private const val TWICE_GAP = 6 * 3_600_000L
        private val TIME = Regex("^[\\d:./ -]+$")
        // Netflix: "Speed (1.5x)" / "Ταχύτητα (1x)" on the speed button.
        private val NF_SPEED = Regex("\\((\\d+(?:[.,]\\d+)?)\\s?[x×]\\)")
        // A checked item in a speed menu: "1.5x", "0,75x".
        private val MENU_SPEED = Regex("^(\\d+(?:[.,]\\d+)?)\\s?[x×]$")
        private val NETFLIX_CONTROLS = setOf(
            "pauseButtonTestTag", "playButtonTestTag", "backwardSeekButtonTestTag", "forwardSeekButtonTestTag",
            "playerTopBarTitleTestTag", "durationTextButtonTestTag",
        )
        private val CR_CONTROLS = setOf("playback_button", "seek_bar", "video_controls_container")
        /** How long a playing video may go without a subtitle before the "turn subtitles on" hint. */
        private const val NO_SUBS_MS = 15_000L
        /** The same once subtitles have been read: a quiet scene can last. */
        private const val QUIET_MS = 150_000L
        /** A live YouTube video without captions: said sooner, there is nothing to wait for. */
        private const val LIVE_MS = 5_000L
        private val PLAYER_IDS = setOf(
            "playerTappableContainerTestTag", "exo_subtitles", "subtitles_renderer", "exo_content_frame",
            "playback_button", "seek_bar", "video_controls_container",
        ) + NETFLIX_CONTROLS

        private val log = ArrayDeque<String>()
        private val clock = SimpleDateFormat("HH:mm:ss", Locale.US)

        /** What Subtwin saw recently, for Settings > Share diagnostics. No typed text is ever in it. */
        fun diagnostics(): String = synchronized(log) { log.joinToString("\n") }

        fun dlog(s: String) = synchronized(log) {
            log.addLast("${clock.format(Date())} $s")
            while (log.size > 400) log.removeFirst()
        }
    }

    private lateinit var prefs: Prefs
    private lateinit var translator: Translator
    private lateinit var speaker: Speaker
    private val main = Handler(Looper.getMainLooper())
    private val work = Executors.newFixedThreadPool(2)
    private val net = Executors.newFixedThreadPool(4)
    private val ocrExec = Executors.newSingleThreadExecutor()
    private val recognizers = HashMap<String, TextRecognizer>()
    private val langId by lazy { LanguageIdentification.getClient() }

    // what the foreground video app is showing
    @Volatile private var fg: String? = null
    private val lastClass = HashMap<String, String>()
    private val playerSeenAt = HashMap<String, Long>()
    // "No subtitles found" hint: since when the player has been in front with no subtitle,
    // the last subtitle read, and whether the hint is on the panel now.
    private var playerSince = 0L
    /** Screenshots refused by the app in front (FLAG_SECURE): no new try before this. */
    private var secureUntil = 0L
    private val secureNoted = HashSet<String>()
    private var lastCaptionAt = 0L
    private var noSubsShown = false
    private val videoSpeed = HashMap<String, Float>()

    // current subtitle
    private var current = ""
    private var empties = 0
    @Volatile private var generation = 0
    private var lastLine: Rendered? = null

    /**
     * One subtitle as shown. [third] is the subtitle's language when it is neither of
     * the pair's (only English while you learn Chinese), else "". [mineLang] is the
     * language of the lower line: your own, or the subtitle's when it is kept as it is.
     */
    private data class Rendered(
        val source: String, val learn: String, val mine: String, val learnLang: String,
        val third: String = "", val mineLang: String = "",
        val at: Long = SystemClock.uptimeMillis(),
    )

    /** Recent lines (newest first), for the Lines chip: a word that just went by can still be tapped. */
    private val history = ArrayDeque<Rendered>()
    private var historyView: View? = null
    private var areaView: View? = null
    private var historyPkg: String? = null
    /** The line whose hidden translation you tapped open (active recall). */
    private var revealed: Rendered? = null
    // pairAuto: a saved pair is picked after two lines in its learning language in a row.
    private var autoLang = ""
    private var autoCount = 0

    /** One read of the player's accessibility tree. */
    private class Scan(
        val pkg: String,
        val subRect: Rect?,
        val playerRect: Rect?,
        val controls: Boolean,
        val texts: Set<String>,
        val labelRects: List<Rect>,
        val ytLines: List<kotlin.Pair<Rect, String>>,
        /** Instagram's Reels viewer fills the screen. */
        val reel: Boolean,
        /** A text field has the cursor, or comments or messages are open. */
        val personal: Boolean,
    )

    // views
    private var overlay: OverlayView? = null
    private var overlayLp: WindowManager.LayoutParams? = null
    private var card: View? = null
    private var cardGen = 0
    private val wm by lazy { getSystemService(WINDOW_SERVICE) as WindowManager }
    private fun dp(v: Int) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()
    private val landscape get() = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE

    // diagnostics line
    private var diagApp = ""
    private var diagPlayer = ""
    private var diagShot = ""
    private var diagOcr = ""

    /**
     * One bad frame or tree must not take the service down: Android switches a crashed
     * accessibility service off, and it has to be turned on by hand again.
     */
    private inline fun safely(what: String, f: () -> Unit) {
        try {
            f()
        } catch (e: Exception) {
            dlog("$what failed: ${e.javaClass.simpleName} ${e.message}")
        }
    }

    private var scanWaiting = false
    private val scanRunnable = Runnable {
        scanWaiting = false
        safely("scan") { onScan() }
    }
    @Volatile private var ocrBusy = false
    @Volatile private var ocrStarted = 0L
    // Android 11-13 allow one accessibility screenshot per second; 14+ allow about three.
    // A tick is skipped while the last OCR still runs, so this is the gap between reads.
    private val ocrPeriod = if (Build.VERSION.SDK_INT >= 34) 400L else 1050L
    private val ocrRunnable = object : Runnable {
        override fun run() {
            if (fg != null && fg != YT) {
                safely("ocr tick") { ocrTick() }
                main.removeCallbacks(this)
                // Browsing the app's menus: nothing to read, so look less often.
                if (fg != null && fg != YT) main.postDelayed(this, if (idle) maxOf(ocrPeriod, 1000L) else ocrPeriod)
            }
        }
    }
    // Events come only from the video apps, so a slow watch notices when the user leaves them.
    private val watchRunnable = object : Runnable {
        override fun run() {
            if (fg == null) return
            safely("watch") { checkForeground() }
            // YouTube sends no events while a video without captions just plays.
            if (fg == YT && prefs.enabled) checkNoSubs(landscape)
            main.removeCallbacks(this)
            if (fg != null) main.postDelayed(this, if (lostAt != 0L) 500L else 1500L)
        }
    }
    /** No player on the screen of an app read by OCR. */
    private var idle = false
    /** When the video app stopped being in front; 0 while it is. */
    private var lostAt = 0L

    // Where the subtitles were last read (screen coordinates), to read a thin strip
    // instead of half the screen and to keep the panel off them.
    private var band: Rect? = null
    private var bandKey = ""
    private var narrowMiss = 0
    /** Frames read from the thin strip in a row: every 8th reads the whole area again. */
    private var thinRuns = 0
    /** When the line on screen came, and whether a fuller read of it already replaced it. */
    private var lineAt = 0L
    private var lineGrown = false
    private var ytPending = ""
    /** When the caption now waiting first changed; 0 when nothing waits. */
    private var ytPendingSince = 0L
    private val ytRunnable = Runnable { ytPendingSince = 0L; safely("caption") { onCaption(ytPending, fromOcr = false) } }

    // The subtitle on the panel has gone from the video, and stays a little (Settings >
    // Keep a line). 0 while it is still there.
    private var goneAt = 0L
    /** The line whose translation is on the panel, to give a late one its time too. */
    private var shownGen = -1
    private val clearRunnable = object : Runnable {
        override fun run() {
            if (goneAt == 0L) return
            // Its translation is still on the way: a short line must not go unread.
            if (shownGen != generation && SystemClock.uptimeMillis() - goneAt < 6000) main.postDelayed(this, 250) else clearLine()
        }
    }
    /** What the subtitles of this video are in, from its longer lines. */
    private var trackLang = ""
    private var trackNext = ""
    /** You switched the pair by hand while the subtitles were in this language: it stays. */
    @Volatile private var heldLang = ""
    @Volatile private var lastDetected = ""
    private val noteRunnable = Runnable { endNote() }
    private val notedAt = HashMap<String, Long>()
    // How far the panel's window starts from the top of the screen.
    private var panelShift = 0
    private var panelMovedAt = 0L
    private var cardLp: WindowManager.LayoutParams? = null

    override fun onServiceConnected() {
        super.onServiceConnected()
        Crash.install(this)
        instance = this
        prefs = Prefs(this)
        translator = Translator(prefs)
        speaker = Speaker(this, prefs)
        speaker.onError = { msg -> main.post { showNote(msg) } }
        speaker.fallbackNote = getString(R.string.voice_fallback)
        translator.readLang = { Logic.sure(it, guesses(it)) }
        translator.onStandIn = { name, why -> main.post { noteOnce("engine", getString(R.string.engine_fallback, name, why)) } }
        Words.init(this)
        work.execute { Hsk.init(this) }
        work.execute { ZhDict.load(this); ZhChars.load(this) }
        createOverlay()
        safely("apps") { listenToApps() }
        SubtwinTile.sync(this)
        dlog("service on, Android ${Build.VERSION.SDK_INT}")
    }

    override fun onDestroy() {
        instance = null
        SubtwinTile.sync(this)
        main.removeCallbacksAndMessages(null)
        removeCard()
        closeHistory()
        closeArea()
        overlay?.let { try { wm.removeView(it) } catch (_: Exception) {} }
        overlay = null
        if (::speaker.isInitialized) speaker.shutdown()
        work.shutdownNow()
        net.shutdownNow()
        ocrExec.shutdownNow()
        synchronized(recognizers) {
            recognizers.values.forEach { it.close() }
            recognizers.clear()
        }
        try { langId.close() } catch (_: Exception) {}
        OnDevice.close()
        super.onDestroy()
    }

    override fun onInterrupt() {}

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        // The read area box and the line list were sized for the other orientation.
        closeArea()
        closeHistory()
        band = null
        // The card stays open, as wide as the new orientation lets it be.
        cardLp?.let { lp ->
            lp.width = cardWidth()
            card?.let { try { wm.updateViewLayout(it, lp) } catch (_: Exception) {} }
        }
        // Another app language (Android 13+ has it per app): the panel's own words too.
        labels()
        placeOverlay()
        overlay?.requestLayout()
    }

    /** Settings changed in the app: redo the current line with the new options. */
    fun refresh() {
        main.post {
            if (!::prefs.isInitialized) return@post
            SubtwinTile.sync(this)
            safely("apps") { listenToApps() }
            placeOverlay()
            val o = overlay ?: return@post
            o.pairLabel = pairLabel()
            o.voiceOn = prefs.ttsOn
            o.invalidate()
            if (!prefs.enabled) {
                // Off: nothing is read or timed until it is on again.
                setForeground(null)
                hideOverlay()
                return@post
            }
            if (fg == null) {
                // Changed from the Subtwin screen: nothing to show over it. Turned on from
                // the quick settings over a paused video, no event would start the reading.
                hideOverlay()
                if (!scanWaiting) {
                    scanWaiting = true
                    main.postDelayed(scanRunnable, 300)
                }
                return@post
            }
            o.requestLayout()
            if (current.isNotEmpty()) redo() else updateDiag()
        }
    }

    /** The line on the panel once more, with other settings or another pair. */
    private fun redo() {
        val src = current
        if (src.isEmpty()) return
        val gone = goneAt != 0L
        current = ""
        goneAt = 0L
        onCaption(src, fromOcr = false)
        // Its subtitle had already gone: it is not to stay for good.
        if (gone) lineGone()
    }

    // ------------------------------------------------------------------ reading

    override fun onAccessibilityEvent(e: AccessibilityEvent) {
        val pkg = e.packageName?.toString()
        if (pkg != null && watched(pkg) && e.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            // Only screens count: menus and dialogs over the player send their own class names.
            val cls = e.className?.toString() ?: ""
            if (cls.endsWith("Activity") && lastClass[pkg] != cls) {
                lastClass[pkg] = cls
                dlog("screen ${short(pkg)} ${cls.substringAfterLast('.')}")
            }
        }
        // At most one scan in 100 ms, and never put off: a player that sends an event
        // every few milliseconds (a progress bar) kept pushing the scan away.
        if (!scanWaiting) {
            scanWaiting = true
            main.postDelayed(scanRunnable, 100)
        }
    }

    private fun short(pkg: String?) = Apps.NAMES[pkg] ?: "-"

    private fun watched(pkg: String) = Apps.watched(pkg, prefs.socialOn)

    /** Asks Android for the events of the watched apps only: the social ones once they are on. */
    private fun listenToApps() {
        val want = Apps.VIDEO.keys + Apps.SOCIAL.keys.filter { it in prefs.socialOn }
        val info = serviceInfo ?: return
        if (info.packageNames?.toSet() == want) return
        info.packageNames = want.toTypedArray()
        serviceInfo = info
    }

    /**
     * The app in front: the top app window that covers most of the screen. System
     * windows (notification shade, the screenshot toolbar, volume) and small popups
     * do not count, so taking a screenshot does not hide the panel; going home or to
     * another app does.
     */
    private fun foregroundRoot(): kotlin.Pair<String, AccessibilityNodeInfo>? {
        otherAppInFront = false
        val ws: List<AccessibilityWindowInfo> = try { windows } catch (_: Exception) { emptyList() }
        val dm = resources.displayMetrics
        val big = dm.widthPixels.toLong() * dm.heightPixels * 2 / 5
        var top: AccessibilityWindowInfo? = null
        val r = Rect()
        for (w in ws) {
            if (w.type != AccessibilityWindowInfo.TYPE_APPLICATION) continue
            w.getBoundsInScreen(r)
            if (r.width().toLong() * r.height() < big) continue
            if (top == null || w.layer > top.layer) top = w
        }
        val root = top?.root ?: return null
        val pkg = root.packageName?.toString()
        if (pkg == null) {
            @Suppress("DEPRECATION")
            root.recycle()
            return null
        }
        if (watched(pkg)) return pkg to root
        @Suppress("DEPRECATION")
        root.recycle()
        otherAppInFront = true
        return null
    }

    /** The last look found another app (or the home screen) in front, not merely nothing. */
    private var otherAppInFront = false

    /** No video app in front: hide after a short grace, so a passing system window does not blink the panel. */
    private fun lost() {
        if (fg == null) return
        // Our card or list is open. It goes only when another app is surely in front:
        // it used to stay over the home screen until it was closed by hand.
        if (ownWindowOpen() && !otherAppInFront) {
            lostAt = 0L
            return
        }
        val now = SystemClock.uptimeMillis()
        if (lostAt == 0L) lostAt = now
        if (now - lostAt >= 1000) setForeground(null)
    }

    private fun setForeground(pkg: String?) {
        if (pkg != null) lostAt = 0L
        if (fg == pkg) return
        val was = fg
        fg = pkg
        current = ""
        // Answers still on the way belong to the app that was left.
        generation++
        goneAt = 0L
        main.removeCallbacks(clearRunnable)
        // Coming back to a paused video, its caption is the same one: it must count as
        // new, or the panel stayed empty until the next line.
        ytPending = ""
        ytPendingSince = 0L
        main.removeCallbacks(ytRunnable)
        lastCaptionAt = 0L
        trackLang = ""
        trackNext = ""
        idle = false
        if (was != null) hideOverlay()
        // Straight from one video app to another: the card and the list belong to the first.
        if (was != null && pkg != null) {
            removeCard(resume = false)
            closeHistory()
            closeArea()
        }
        // Recent lines belong to one app: a different video app starts a new list.
        if (pkg != null && pkg != historyPkg) {
            history.clear()
            historyPkg = pkg
        }
        dlog("app ${short(was)} -> ${short(pkg)}")
        // The status line starts over too: it kept the name of the app before.
        diagApp = short(pkg)
        diagPlayer = ""
        diagShot = ""
        diagOcr = ""
        lostAt = 0L
        playerSince = 0L
        ytLive = false
        liveNoted = false
        hintsSeen.clear()
        soundAt = 0L
        socialPlaying = false
        garbled = 0
        if (noSubsShown) {
            noSubsShown = false
            overlay?.note = ""
        }
        // A new app (or none): the AI reader and the blocked-screenshot pause start over.
        aiMask = null
        aiText = ""
        aiAt = 0L
        secureUntil = 0L
        if (pkg == null) {
            main.removeCallbacks(ytRunnable)
            main.removeCallbacks(ocrRunnable)
            main.removeCallbacks(watchRunnable)
            // Not played again by itself: the video was left behind.
            removeCard(resume = false)
            closeHistory()
            closeArea()
            if (::speaker.isInitialized) speaker.stop()
            return
        }
        main.removeCallbacks(watchRunnable)
        main.postDelayed(watchRunnable, 1500)
        main.removeCallbacks(ocrRunnable)
        if (pkg != YT) {
            if (Build.VERSION.SDK_INT < 30) {
                diagShot = "needs Android 11+"
                showNote(getString(R.string.note_old_android))
            } else {
                main.postDelayed(ocrRunnable, 600)
            }
        }
        updateDiag()
    }

    /** The word card or the recent-lines list is open: our window has focus, not the video app. */
    private fun ownWindowOpen() = card != null || historyView != null || areaView != null

    private fun checkForeground() {
        if (fg == null) return
        val found = foregroundRoot()
        if (found == null) lost() else {
            val pkg = found.first
            @Suppress("DEPRECATION")
            found.second.recycle()
            setForeground(pkg)
        }
    }

    /** Reads the foreground app's tree (main thread). Null when no video app is in front. */
    private fun scanNow(): Scan? {
        if (!prefs.enabled) return null
        val found = foregroundRoot()
        if (found == null) {
            lost()
            return null
        }
        val (pkg, root) = found
        // Turned off for this app in Settings: as if no video app were in front.
        if (pkg in prefs.appOff) {
            @Suppress("DEPRECATION")
            if (Build.VERSION.SDK_INT < 33) root.recycle()
            setForeground(null)
            return null
        }
        setForeground(pkg)
        val texts = HashSet<String>()
        val labels = ArrayList<Rect>()
        val ytLines = ArrayList<kotlin.Pair<Rect, String>>()
        var sub: Rect? = null
        var player: Rect? = null
        var controls = false
        var seen = false
        var reel = false
        var personal = false
        var live = false
        var length = false
        val hints = LinkedHashSet<String>()
        val social = pkg in Apps.SOCIAL
        // A feed, a chat or a comment is not looked at: the texts of a social app count only
        // over a playing video, where they are what the picture's text is compared with.
        val readText = !social || socialPlaying
        val sideways = landscape
        val screenArea = screenBounds().let { it.width().toLong() * it.height() }
        // A feed or a menu (no player seen lately) is walked less deep: the walk runs on
        // the main thread, one binder call per node.
        var budget = if (SystemClock.uptimeMillis() - (playerSeenAt[pkg] ?: 0L) < 10_000 || pkg == YT) 3000 else 1200
        fun walk(n: AccessibilityNodeInfo?) {
            if (n == null || budget-- <= 0) return
            val id = n.viewIdResourceName?.substringAfter(":id/") ?: ""
            val visible = n.isVisibleToUser
            if (id in PLAYER_IDS) seen = true
            if (visible) {
                when (id) {
                    "exo_subtitles", "subtitles_renderer" -> if (sub == null) sub = Rect().also { n.getBoundsInScreen(it) }
                    "playerTappableContainerTestTag" -> player = Rect().also { n.getBoundsInScreen(it) }
                }
                if ((pkg == NF && id in NETFLIX_CONTROLS) || (pkg == CR && id in CR_CONTROLS)) controls = true
                if (pkg == YT) {
                    if (Apps.isLiveLabel(id, sideways)) live = true else if (Apps.isLengthLabel(id)) length = true
                } else if (pkg != NF && pkg != CR) {
                    if (social) {
                        if (id in Apps.IG_VIEWER && !reel) {
                            val r = Rect().also { n.getBoundsInScreen(it) }
                            // In the feed the same view is smaller than the screen.
                            reel = r.width().toLong() * r.height() > screenArea * 7 / 10
                        }
                        if ((n.isEditable && n.isFocused) || Apps.PRIVATE_LIST.containsMatchIn(id)) personal = true
                    }
                    if (hints.size < 12 && id.isNotEmpty() && Apps.HINT_ID.containsMatchIn(id)) hints.add(id)
                }
            }
            if (readText && !n.isEditable && !n.isPassword) {
                val t = (n.text ?: n.contentDescription)?.toString()?.trim().orEmpty()
                if (t.isNotEmpty() && visible) {
                    val r = Rect()
                    n.getBoundsInScreen(r)
                    if (id == "subtitle_window_identifier") {
                        ytLines.add(r to t)
                    } else {
                        texts.add(norm(t))
                        if (r.width().toLong() * r.height() < screenArea / 5) labels.add(r)
                        readSpeed(pkg, n, t)
                    }
                }
            }
            for (i in 0 until n.childCount) {
                val c = n.getChild(i)
                walk(c)
                // Before Android 13 a node is a native-backed object that must be given back.
                @Suppress("DEPRECATION")
                if (Build.VERSION.SDK_INT < 33) c?.recycle()
            }
        }
        try {
            walk(root)
        } finally {
            @Suppress("DEPRECATION")
            if (Build.VERSION.SDK_INT < 33) root.recycle()
        }
        if (seen) playerSeenAt[pkg] = SystemClock.uptimeMillis()
        if (live) ytLive = true else if (length) ytLive = false
        // Names of views only, never their text: they show how a new app's player can be recognised.
        val fresh = hints.filter { hintsSeen.size < 60 && hintsSeen.add(it) }
        if (fresh.isNotEmpty()) dlog("views ${short(pkg)}: ${fresh.joinToString(" ")}")
        return Scan(pkg, sub?.takeIf { it.width() > 0 && it.height() > 0 }, player?.takeIf { it.width() > 0 }, controls, texts, labels, ytLines, reel, personal)
    }

    /** The YouTube video in front is a live one (its time bar said so). */
    private var ytLive = false
    private var liveNoted = false
    private val hintsSeen = HashSet<String>()
    /** A video fills the screen of the social app in front, as of the last look. */
    private var socialPlaying = false
    /** When something last played sound, for [Apps.playing]. */
    private var soundAt = 0L

    /** The video's speed, for Spoken Captions: Netflix's speed button, or a checked item in a speed menu. */
    private fun readSpeed(pkg: String, n: AccessibilityNodeInfo, t: String) {
        if (t.length > 40) return
        val v = when {
            pkg == NF -> NF_SPEED.find(t)?.groupValues?.get(1)
            n.isChecked || n.isSelected -> MENU_SPEED.find(t)?.groupValues?.get(1)
                ?: if (t.equals("Normal", true) || t.equals("Κανονική", true)) "1" else null
            else -> null
        } ?: return
        v.replace(',', '.').toFloatOrNull()?.takeIf { it in 0.25f..4f }?.let {
            if (videoSpeed[pkg] != it) dlog("video speed ${short(pkg)} ${it}x")
            videoSpeed[pkg] = it
        }
    }

    private fun onScan() {
        if (!::prefs.isInitialized) return
        val sc = scanNow() ?: return
        if (sc.pkg == YT) {
            // Fullscreen (sideways) is the one sure sign of a playing video in YouTube:
            // the feed and the mini player stay upright, and need no hint.
            checkNoSubs(landscape)
            // YouTube rolls captions word by word: wait until the line settles.
            val sorted = sc.ytLines.sortedWith(compareBy({ it.first.top }, { it.first.left })).map { it.second }
            val caption = joinLines(sorted)
            if (caption != ytPending) {
                ytPending = caption
                main.removeCallbacks(ytRunnable)
                // A fast talker's captions change every 150-300 ms, so a plain 400 ms
                // wait kept restarting until the speaker paused, and lines arrived late
                // and stacked. Wait for a pause, but never longer than 1.2 s in all.
                val now = SystemClock.uptimeMillis()
                if (ytPendingSince == 0L) ytPendingSince = now
                val left = 1200L - (now - ytPendingSince)
                val wait = if (caption.isEmpty()) 600L else minOf(400L, left.coerceAtLeast(0L))
                main.postDelayed(ytRunnable, wait)
            }
        }
    }

    private fun norm(s: String) = s.lowercase().filter { it.isLetterOrDigit() }

    private fun excludedRects(): List<Rect> = listOfNotNull(overlay, card).filter { it.isShown }.map { v ->
        val loc = IntArray(2)
        v.getLocationOnScreen(loc)
        Rect(loc[0], loc[1], loc[0] + v.width, loc[1] + v.height)
    }

    private fun recognizer(): TextRecognizer {
        val learn = prefs.pair.learn.substringBefore('-').lowercase()
        val script = prefs.ocrScript.takeIf { it in listOf("zh", "ja", "ko", "deva") } ?: when (learn) {
            "ja" -> "ja"
            "ko" -> "ko"
            "hi", "mr", "ne", "sa" -> "deva"
            else -> "zh" // Chinese model: also reads Latin script
        }
        return synchronized(recognizers) {
            recognizers.getOrPut(script) {
                when (script) {
                    "ja" -> TextRecognition.getClient(JapaneseTextRecognizerOptions.Builder().build())
                    "ko" -> TextRecognition.getClient(KoreanTextRecognizerOptions.Builder().build())
                    "deva" -> TextRecognition.getClient(DevanagariTextRecognizerOptions.Builder().build())
                    else -> TextRecognition.getClient(ChineseTextRecognizerOptions.Builder().build())
                }
            }
        }
    }

    /**
     * The whole physical screen, in the coordinates of screenshots and of node bounds.
     * resources.displayMetrics leaves out the system bars and cutouts, so in landscape
     * it cut the right edge of the subtitle area and stored read areas wrongly.
     */
    private fun screenBounds(): Rect {
        if (Build.VERSION.SDK_INT >= 30) return Rect(wm.maximumWindowMetrics.bounds)
        val m = android.util.DisplayMetrics()
        @Suppress("DEPRECATION")
        wm.defaultDisplay.getRealMetrics(m)
        return Rect(0, 0, m.widthPixels, m.heightPixels)
    }

    private fun statusBar(): Int {
        val id = resources.getIdentifier("status_bar_height", "dimen", "android")
        return if (id > 0) resources.getDimensionPixelSize(id) else dp(24)
    }

    /**
     * Where subtitles are drawn: the player's subtitle view (Crunchyroll and other
     * ExoPlayer apps), else the lower part of the player or screen. Never the status bar.
     */
    private fun ocrRegion(sc: Scan): Rect {
        val sb = screenBounds()
        val w = sb.width()
        val h = sb.height()
        // A read area set by hand for this app wins.
        areaOf(sc.pkg)?.let { return it }
        val r = if (sc.subRect != null) Rect(sc.subRect) else {
            val base = sc.playerRect ?: Rect(0, 0, w, h)
            val (from, to) = Apps.strip(sc.pkg, landscape)
            Rect(base.left, base.top + (base.height() * from).toInt(), base.right, base.top + (base.height() * to).toInt())
        }
        if (!landscape && r.top < statusBar()) r.top = statusBar()
        return r
    }

    private fun areaKey(pkg: String) = pkg + if (landscape) "L" else "P"

    /** The read area set by hand for [pkg] in this orientation, in screen pixels, or null. */
    private fun areaOf(pkg: String): Rect? {
        val v = prefs.ocrArea(areaKey(pkg)).split(',').mapNotNull { it.toFloatOrNull() }
        if (v.size != 4) return null
        val sb = screenBounds()
        val w = sb.width()
        val h = sb.height()
        val r = Rect((v[0] * w).toInt(), (v[1] * h).toInt(), (v[2] * w).toInt(), (v[3] * h).toInt())
        return if (r.width() > dp(40) && r.height() > dp(16)) r else null
    }

    private fun closeArea() {
        areaView?.let { try { wm.removeView(it) } catch (_: Exception) {} }
        areaView = null
    }

    /** Read area by hand: a box to drag over the subtitles of the app in front. */
    private fun openArea() {
        val sc = scanNow() ?: return
        if (sc.pkg == YT) return
        closeHistory()
        removeCard()
        closeArea()
        val pkg = sc.pkg
        val key = areaKey(pkg)
        val v = AreaView(
            this, ocrRegion(sc), getString(R.string.area_hint), getString(R.string.area_save),
            getString(R.string.area_auto), getString(R.string.area_cancel),
            onDone = { r ->
                if (r == null) prefs.setOcrArea(key, "") else {
                    val sb = screenBounds()
                    val w = sb.width().toFloat()
                    val h = sb.height().toFloat()
                    prefs.setOcrArea(key, listOf(r.left / w, r.top / h, r.right / w, r.bottom / h).joinToString(",") { "%.4f".format(Locale.ROOT, it) })
                }
                band = null
                closeArea()
            },
            onCancel = { closeArea() },
            skin = skin(), top = (if (landscape) 0 else statusBar()) + dp(8),
        )
        // Focusable, so Back closes the box instead of the video app.
        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        )
        if (Build.VERSION.SDK_INT >= 28) lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        try {
            wm.addView(v, lp)
            areaView = v
        } catch (e: Exception) {
            dlog("area failed: ${e.message}")
        }
    }

    /** A thin strip around the last subtitle, while it keeps finding text. */
    private fun narrowed(full: Rect, key: String): Rect? {
        val b = band ?: return null
        if (bandKey != key || narrowMiss >= 2) return null
        // Now and then the whole area again: a two-line subtitle after a one-line one
        // starts above the strip, and the strip alone would read only its lower line.
        if (++thinRuns % 8 == 0) return null
        val up = maxOf(b.height() * 2, dp(72))
        val r = Rect(full.left, b.top - up, full.right, b.bottom + dp(20))
        return if (r.intersect(full) && r.height() >= dp(24)) r else null
    }

    /** Netflix and Crunchyroll: screenshot, crop, OCR on the phone. */
    private fun ocrTick() {
        if (!prefs.enabled || Build.VERSION.SDK_INT < 30) return
        // Not while the word card or the line list covers the screen: it takes focus
        // from the video app, and its own text must not be read as a subtitle.
        if (ownWindowOpen()) return
        if (ocrBusy) {
            // Android never answered the last screenshot: reading must not stop for good.
            val waitMs = if (prefs.ocrEngine == "ai") 35_000L else 15_000L
            if (SystemClock.uptimeMillis() - ocrStarted < waitMs) return
            dlog("screenshot lost, trying again")
            ocrBusy = false
        }
        // The app blocked the last screenshot: wait before trying again.
        if (SystemClock.uptimeMillis() < secureUntil) return
        if (!(getSystemService(POWER_SERVICE) as PowerManager).isInteractive) return
        val sc = scanNow() ?: return
        if (sc.pkg == YT) return
        val now = SystemClock.uptimeMillis()
        // Our own voice is not the video.
        if (audioMgr.isMusicActive && !speaker.speaking) soundAt = now
        val inPlayer = Apps.playing(
            Apps.Look(
                sc.pkg, lastClass[sc.pkg].orEmpty(), player = now - (playerSeenAt[sc.pkg] ?: 0L) < 5000, sideways = landscape,
                tablet = resources.configuration.smallestScreenWidthDp >= 600, sound = soundAt != 0L && now - soundAt < 8000,
                reel = sc.reel, personal = sc.personal,
            )
        )
        idle = !inPlayer
        // The first look at a video in a social app was without its texts (see scanNow): the next one has them.
        val firstLook = inPlayer && sc.pkg in Apps.SOCIAL && !socialPlaying
        socialPlaying = inPlayer
        diagApp = short(sc.pkg)
        diagPlayer = when {
            inPlayer -> "player yes" + (if (sc.controls) ", controls shown" else "")
            sc.personal -> "not reading: comments, messages or a text field"
            else -> "player not found"
        }
        if (firstLook) {
            updateDiag()
            return
        }
        if (!inPlayer) {
            // Back in the app's menus, or comments opened: the last line stayed over them for good.
            if (current.isNotEmpty()) {
                main.removeCallbacks(clearRunnable)
                clearLine()
            }
            checkNoSubs(false)
            updateDiag()
            return
        }
        // Player controls up (a tap, a pause, the audio and subtitles menu): their
        // titles, menus and the clock are what OCR would read. The line on screen stays.
        if (sc.controls && (sc.pkg == NF || sc.pkg == CR)) {
            updateDiag()
            return
        }
        // Most clips in a social app have no subtitles at all: no hint to turn them on.
        checkNoSubs(sc.pkg !in Apps.SOCIAL)
        val full = ocrRegion(sc)
        val key = sc.pkg + if (landscape) "L" else "P"
        val thin = narrowed(full, key)
        val region = thin ?: full
        // Our own panel and card, and the status bar (clock, battery), are blacked out
        // of the picture before OCR, so they cannot be read as a subtitle.
        val exclude = excludedRects() + Rect(0, 0, screenBounds().width(), statusBar())
        // Text the app itself shows (buttons, menus, titles, episode lists) is in its
        // accessibility tree; subtitles are not. OCR'd text sitting on such a label is dropped.
        val labels = sc.labelRects
        // Subtitles sit in the middle. Off-centre text is bilibili's flying comments, or
        // on Netflix the age rating ("16+") at the top left. A read area set by hand is
        // trusted as it is (two speakers, left-aligned lines).
        val centreTol = when {
            areaOf(sc.pkg) != null -> 0f
            sc.pkg in Apps.BILI -> 0.32f
            // Upright clips: names and descriptions hug the left side, buttons the right.
            sc.pkg in Apps.SOCIAL && !landscape -> 0.24f
            else -> 0.42f
        }
        val known = sc.texts
        // The AI reader needs no ML Kit model.
        val rec = if (prefs.ocrEngine == "ai") null else recognizer()
        val started = SystemClock.uptimeMillis()
        val shotPkg = sc.pkg
        ocrBusy = true
        ocrStarted = started
        try {
            takeScreenshot(Display.DEFAULT_DISPLAY, ocrExec, object : TakeScreenshotCallback {
                override fun onSuccess(s: ScreenshotResult) =
                    onShot(s, shotPkg, region, exclude, labels, known, rec, started, key, thin != null, centreTol)

                override fun onFailure(code: Int) {
                    ocrBusy = false
                    val isSecure = Build.VERSION.SDK_INT >= 33 && code == ERROR_TAKE_SCREENSHOT_SECURE_WINDOW
                    val why = when {
                        code == ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT -> return // just too soon; next tick
                        code == ERROR_TAKE_SCREENSHOT_NO_ACCESSIBILITY_ACCESS -> "no screenshot permission: turn Subtwin off and on in Accessibility"
                        isSecure -> {
                            // DRM or a secure window: say so once, instead of the
                            // "turn subtitles on" hint later, and stop asking every 400 ms.
                            main.post {
                                if (fg != shotPkg) return@post
                                secureUntil = SystemClock.uptimeMillis() + 30_000
                                if (!secureNoted.contains(shotPkg)) {
                                    secureNoted.add(shotPkg)
                                    noSubsShown = true
                                    showNote(getString(R.string.note_secure))
                                }
                            }
                            "the app blocks screenshots"
                        }
                        else -> "screenshot error $code"
                    }
                    dlog("shot failed: $why")
                    main.post { diagShot = "shot: $why"; updateDiag() }
                }
            })
        } catch (e: Exception) {
            ocrBusy = false
            dlog("shot crashed: ${e.message}")
        }
    }

    /** Runs on [ocrExec]: crop and recognise off the main thread. */
    @androidx.annotation.RequiresApi(30)
    private fun onShot(
        s: AccessibilityService.ScreenshotResult, shotPkg: String, region0: Rect, exclude: List<Rect>, labels: List<Rect>,
        known: Set<String>, rec: TextRecognizer?, started: Long, key: String, wasThin: Boolean, centreTol: Float,
    ) {
        var full: Bitmap? = null
        var crop: Bitmap? = null
        try {
            val hb = s.hardwareBuffer
            val region = Rect(region0)
            crop = try {
                val hw = Bitmap.wrapHardwareBuffer(hb, s.colorSpace) ?: throw IllegalStateException("empty screenshot")
                try {
                    if (!region.intersect(0, 0, hw.width, hw.height) || region.height() < 20) throw IllegalStateException("no subtitle area")
                    // Only the subtitle area leaves the graphics memory: a full-screen copy
                    // was some 30 MB a frame. The old way stays in case a phone refuses.
                    runCatching { cropOnGpu(hw, region, exclude) }.getOrNull() ?: run {
                        val f = hw.copy(Bitmap.Config.ARGB_8888, true) ?: throw IllegalStateException("empty screenshot")
                        full = f
                        blackOut(Canvas(f), exclude, 0, 0)
                        Bitmap.createBitmap(f, region.left, region.top, region.width(), region.height())
                    }
                } finally {
                    hw.recycle()
                }
            } finally {
                hb.close()
            }
            val c = crop ?: throw IllegalStateException("empty screenshot")
            val shotMs = SystemClock.uptimeMillis() - started
            if (rec == null) {
                aiOcr(c, shotPkg, started, shotMs)
                return
            }
            val task = rec.process(InputImage.fromBitmap(c, 0))
            val res = try {
                Tasks.await(task, 12, TimeUnit.SECONDS)
            } catch (e: TimeoutException) {
                // A slow phone, or the reader still loading: it goes on with this picture,
                // which must not be freed under it. Whoever finishes last cleans up.
                val a = crop
                val b = full
                crop = null
                full = null
                task.addOnCompleteListener {
                    if (a !== b) a?.recycle()
                    b?.recycle()
                }
                throw e
            }
            val picked = mutableListOf<Pair<String, Rect?>>()
            val found = Rect()
            for (b in res.textBlocks) {
                for (l in b.lines) {
                    val bb = l.boundingBox
                    if (bb != null) {
                        bb.offset(region.left, region.top)
                        val cx = bb.centerX()
                        val cy = bb.centerY()
                        // Our own panel and card, and the app's own buttons, menus and titles.
                        if (exclude.any { it.contains(cx, cy) } || labels.any { it.contains(cx, cy) }) continue
                        // Subtitles sit in the middle, flying comments do not.
                        if (centreTol > 0f && abs(cx - region.centerX()) > region.width() * centreTol) continue
                    }
                    val t = l.text.trim()
                    if (t.isEmpty() || TIME.matches(t)) continue
                    if (!plausible(t)) continue
                    if (norm(t) in known) continue
                    picked.add(t to bb)
                    if (bb != null) found.union(bb)
                }
            }
            val lines = readingOrder(picked)
            val total = SystemClock.uptimeMillis() - started
            val text = joinLines(lines)
            val h = screenBounds().height()
            main.post {
                if (fg != shotPkg || !prefs.enabled) return@post
                if (lines.isNotEmpty() && !found.isEmpty && lines.size <= 4 && found.height() < h * 0.35) {
                    band = Rect(found)
                    bandKey = key
                    narrowMiss = 0
                } else if (lines.isEmpty() && wasThin) {
                    narrowMiss++
                }
                if (!wasThin) thinRuns = 0
                diagShot = "shot ok ${shotMs} ms"
                diagOcr = "OCR ${lines.size} line(s), ${total} ms" + if (wasThin) " (strip)" else ""
                onCaption(text, fromOcr = true)
                updateDiag()
                keepOffSubtitles(save = false)
            }
        } catch (e: Throwable) {
            dlog("ocr failed: ${e.message}")
            main.post { diagOcr = "OCR error: ${e.message}"; updateDiag() }
        } finally {
            if (crop !== full) crop?.recycle()
            full?.recycle()
            ocrBusy = false
        }
    }

    private fun blackOut(cv: Canvas, exclude: List<Rect>, dx: Int, dy: Int) {
        val pad = dp(6)
        val black = Paint().apply { color = Color.BLACK; style = Paint.Style.FILL }
        for (r in exclude) {
            cv.drawRect((r.left - pad - dx).toFloat(), (r.top - pad - dy).toFloat(),
                (r.right + pad - dx).toFloat(), (r.bottom + pad - dy).toFloat(), black)
        }
    }

    /**
     * The subtitle area of a screenshot as a small software bitmap, with our own windows
     * blacked out. Drawn on the GPU, so the full screen is never copied to the CPU.
     */
    @androidx.annotation.RequiresApi(28)
    private fun cropOnGpu(hw: Bitmap, region: Rect, exclude: List<Rect>): Bitmap {
        val w = region.width()
        val h = region.height()
        val pic = Picture()
        val cv = pic.beginRecording(w, h)
        cv.drawBitmap(hw, region, Rect(0, 0, w, h), null)
        blackOut(cv, exclude, region.left, region.top)
        pic.endRecording()
        val out = Bitmap.createBitmap(pic, w, h, Bitmap.Config.ARGB_8888)
        // Should the GPU path hand back a hardware bitmap, ML Kit and the mask need a soft one.
        if (out.config == Bitmap.Config.HARDWARE) {
            val soft = out.copy(Bitmap.Config.ARGB_8888, false)
            out.recycle()
            return soft ?: throw IllegalStateException("crop failed")
        }
        return out
    }

    /**
     * Lines top to bottom, and on one row left to right (right to left for Arabic,
     * Hebrew, Persian and Urdu): ML Kit's blocks can list a two-line subtitle upside down.
     */
    private fun readingOrder(picked: List<Pair<String, Rect?>>): List<String> {
        if (picked.size < 2 || picked.any { it.second == null }) return picked.map { it.first }
        val rtl = prefs.pair.learn.substringBefore('-').lowercase() in setOf("ar", "he", "iw", "fa", "ur")
        val byTop = picked.sortedBy { it.second!!.centerY() }
        val rows = mutableListOf<MutableList<Pair<String, Rect?>>>()
        for (p in byTop) {
            val r = p.second!!
            val last = rows.lastOrNull()?.last()?.second
            if (last != null && abs(r.centerY() - last.centerY()) < minOf(r.height(), last.height()) / 2) rows.last().add(p)
            else rows.add(mutableListOf(p))
        }
        return rows.flatMap { row -> (if (rtl) row.sortedByDescending { it.second!!.left } else row.sortedBy { it.second!!.left }).map { it.first } }
    }

    // The AI reader asks the model only when the bright text in the strip changed,
    // and at most once in 1.5 s: video moving behind a line costs nothing.
    @Volatile private var aiMask: BooleanArray? = null
    @Volatile private var aiText = ""
    @Volatile private var aiAt = 0L

    private fun textMask(b: Bitmap): BooleanArray {
        val mw = 192
        val mh = 48
        val s = Bitmap.createScaledBitmap(b, mw, mh, false)
        val px = IntArray(mw * mh)
        s.getPixels(px, 0, mw, 0, 0, mw, mh)
        if (s !== b) s.recycle()
        val lum = IntArray(px.size) {
            val c = px[it]
            (Color.red(c) * 299 + Color.green(c) * 587 + Color.blue(c) * 114) / 1000
        }
        // Subtitle letters are bright with a dark edge (outline, shadow or box). A bright
        // sky or snow has none, and is not counted as text.
        return BooleanArray(px.size) { i ->
            if (lum[i] < 205) return@BooleanArray false
            val x = i % mw
            val y = i / mw
            (x > 0 && lum[i - 1] < 110) || (x < mw - 1 && lum[i + 1] < 110) ||
                (y > 0 && lum[i - mw] < 110) || (y < mh - 1 && lum[i + mw] < 110) ||
                (x > 1 && lum[i - 2] < 110) || (x < mw - 2 && lum[i + 2] < 110)
        }
    }

    /** Share of the strip that is bright: above 45 % it is a bright scene, not a subtitle. */
    private fun brightShare(b: Bitmap): Float {
        val s = Bitmap.createScaledBitmap(b, 96, 24, false)
        val px = IntArray(96 * 24)
        s.getPixels(px, 0, 96, 0, 0, 96, 24)
        if (s !== b) s.recycle()
        return px.count { (Color.red(it) * 299 + Color.green(it) * 587 + Color.blue(it) * 114) / 1000 >= 205 } / px.size.toFloat()
    }

    /** Runs on [ocrExec]: the strip goes to the AI model when its text changed. */
    private fun aiOcr(c: Bitmap, shotPkg: String, started: Long, shotMs: Long) {
        val mask = textMask(c)
        val n = mask.count { it }
        val prev = aiMask
        fun post(text: String, note: String) = main.post {
            if (fg != shotPkg || !prefs.enabled) return@post
            diagShot = "shot ok ${shotMs} ms"
            diagOcr = note
            onCaption(text, fromOcr = true)
            updateDiag()
        }
        if (n < 12) {
            // No bright text: no subtitle, and nothing to ask.
            aiMask = mask
            aiText = ""
            post("", "AI reader: no text")
            return
        }
        if (brightShare(c) > 0.45f) {
            // A bright scene: asking would cost a paid call for nothing. Keep the last line.
            post(aiText, "AI reader: bright scene")
            return
        }
        if (prev != null) {
            var diff = 0
            for (i in mask.indices) if (mask[i] != prev[i]) diff++
            if (diff <= maxOf(n, prev.count { it }) / 4) {
                post(aiText, "AI reader: same line")
                return
            }
        }
        val now = SystemClock.uptimeMillis()
        if (now < aiAt) return
        aiAt = now + 1500
        // At most 1024 px wide: enough to read, and a fraction of the upload.
        val small = if (c.width > 1024) Bitmap.createScaledBitmap(c, 1024, maxOf(1, c.height * 1024 / c.width), true) else c
        val jpeg = java.io.ByteArrayOutputStream().also { small.compress(Bitmap.CompressFormat.JPEG, 80, it) }.toByteArray()
        if (small !== c) small.recycle()
        val lines = try {
            translator.readImage(jpeg).filter { plausible(it) }
        } catch (e: Exception) {
            // A model that cannot see, or no key: wait before asking again.
            aiAt = SystemClock.uptimeMillis() + 10_000
            main.post {
                diagOcr = "AI reader: ${e.message}"
                updateDiag()
                if (fg != null) noteOnce("reader", "${getString(R.string.ocr_ai)}: ${e.message}")
            }
            return
        }
        aiMask = mask
        aiText = joinLines(lines)
        post(aiText, "AI reader ${lines.size} line(s), ${SystemClock.uptimeMillis() - started} ms")
    }

    private fun isHan(c: Char) = Character.UnicodeScript.of(c.code) == Character.UnicodeScript.HAN
    private fun isCjk(c: Char) = Character.UnicodeScript.of(c.code).let {
        it == Character.UnicodeScript.HAN || it == Character.UnicodeScript.HIRAGANA ||
            it == Character.UnicodeScript.KATAKANA || it == Character.UnicodeScript.THAI
    }

    /** Joins subtitle lines; no space between Chinese, Japanese or Thai characters. */
    private fun joinLines(lines: List<String>): String {
        val sb = StringBuilder()
        for (l in lines) {
            if (l.isEmpty()) continue
            if (sb.isNotEmpty() && !(isCjk(sb.last()) && isCjk(l.first()))) sb.append(' ')
            sb.append(l)
        }
        return sb.toString()
    }

    /**
     * Same subtitle as before? OCR misreads a letter now and then, so one changed
     * character in a longer Latin line still counts as the same line. Chinese OCR
     * also flips a character between its simplified and traditional form from one
     * frame to the next (满/滿): the phone test asked the AI four times in three
     * seconds for one line. So one changed character in a Chinese line of four or
     * more, two in one of ten or more, is the same line. Shorter ones stay exact,
     * where one character can be a different word (他/她).
     */
    private fun similar(a: String, b: String): Boolean {
        if (a == b) return true
        if (a.isEmpty() || b.isEmpty()) return false
        val x = norm(a)
        val y = norm(b)
        if (x == y) return true
        if (x.isEmpty() || y.isEmpty()) return false
        if (x.any { isCjk(it) } || y.any { isCjk(it) }) {
            val n = minOf(x.length, y.length)
            if (n < 4 || abs(x.length - y.length) > 1) return false
            return editDistance(x, y) <= if (n >= 10) 2 else 1
        }
        if (minOf(x.length, y.length) < 12) return false
        return editDistance(x, y) <= 1
    }

    /**
     * Looks like words, not a clock, a battery level or OCR noise: more letters than
     * digits, and mostly letters among what is not a space.
     */
    private fun plausible(t: String): Boolean {
        val letters = t.count { it.isLetter() }
        if (letters < 1) return false
        val digits = t.count { it.isDigit() }
        // Quotes, brackets and dots do not count against a line: 「え？」 and "Ah..." are words.
        val nonSpace = t.count { !it.isWhitespace() && !isPunct(it) }
        if (digits > letters) return false
        return letters * 2 >= nonSpace
    }

    private fun isPunct(c: Char) = when (Character.getType(c).toByte()) {
        Character.OTHER_PUNCTUATION, Character.START_PUNCTUATION, Character.END_PUNCTUATION,
        Character.INITIAL_QUOTE_PUNCTUATION, Character.FINAL_QUOTE_PUNCTUATION,
        Character.DASH_PUNCTUATION, Character.CONNECTOR_PUNCTUATION -> true
        else -> false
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
                if (current.isNotEmpty() && goneAt == 0L) {
                    shadowStop()
                    lineGone()
                }
            }
            return
        }
        empties = 0
        lastCaptionAt = SystemClock.uptimeMillis()
        if (noSubsShown) {
            noSubsShown = false
            overlay?.note = ""
        }
        val wasGone = goneAt != 0L
        goneAt = 0L
        main.removeCallbacks(clearRunnable)
        if (similar(t, current)) {
            // A line fading in can be read half-formed on its first frame. A fuller read
            // of the same line soon after replaces it once, so the clean text is translated.
            if (fromOcr && !lineGrown && t.length > current.length && SystemClock.uptimeMillis() - lineAt < 1500) {
                lineGrown = true
                current = t
                dlog("line, fuller: ${t.take(80)}")
                val g = ++generation
                val pr = prefs.pair
                val hist = history.toList()
                work.execute { process(t, pr, g, hist) }
            }
            return
        }
        // A YouTube caption still being written is not a line that ended.
        if (current.isNotEmpty() && !wasGone && !Logic.grows(current, t)) shadowStop()
        current = t
        lineAt = SystemClock.uptimeMillis()
        lineGrown = false
        // A new caption hides the translation again, even when its text was revealed before.
        revealed = null
        dlog("line: ${t.take(80)}")
        val gen = ++generation
        val pair = prefs.pair
        val hist = history.toList()
        work.execute { process(t, pair, gen, hist) }
    }

    /** The subtitle went away. The line stays as long as Settings say, a voice reading it finishes. */
    private fun lineGone() {
        val hold = prefs.holdMs
        goneAt = SystemClock.uptimeMillis()
        main.removeCallbacks(clearRunnable)
        if (hold == 0) clearLine() else if (hold > 0) main.postDelayed(clearRunnable, hold.toLong())
    }

    private fun clearLine() {
        goneAt = 0L
        current = ""
        generation++
        if (prefs.diag && fg != null) showDiagOnly() else if (overlay?.note.isNullOrEmpty()) hideOverlay() else showDiagOnly()
    }

    // ------------------------------------------------------------------ pausing the video

    private val audioMgr by lazy { getSystemService(AudioManager::class.java) }

    /** Play / pause the video app through a media key, as headphones do. */
    private fun mediaKey(code: Int) {
        try {
            val now = SystemClock.uptimeMillis()
            audioMgr.dispatchMediaKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_DOWN, code, 0))
            audioMgr.dispatchMediaKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_UP, code, 0))
        } catch (e: Exception) {
            dlog("media key failed: ${e.message}")
        }
    }

    /** The card paused the video, so closing it plays again (never a video paused by hand). */
    private var cardPaused = false

    /**
     * Shadowing: a line just ended (it went away, or the next one replaced it), so the
     * video pauses to let you repeat it. Play in the video app goes on to the next.
     */
    private fun shadowStop() {
        if (!prefs.shadowPause || fg == null || ownWindowOpen()) return
        if (!audioMgr.isMusicActive) return
        // The voice is not the video: Spoken Captions reads the line to its end meanwhile.
        main.postDelayed({ if (fg != null) mediaKey(KeyEvent.KEYCODE_MEDIA_PAUSE) }, 150L)
    }

    /**
     * A video plays but no subtitle has come for a while: most often subtitles are off
     * in the video app (CC in YouTube, Audio & Subtitles in Netflix). Say so on the
     * panel, or it looks as if the translation were broken. Gone with the first subtitle.
     */
    private fun checkNoSubs(inPlayer: Boolean) {
        if (!inPlayer) {
            playerSince = 0L
            return
        }
        val now = SystemClock.uptimeMillis()
        // A paused video, or a caption that is simply still there, is not missing subtitles.
        if (!audioMgr.isMusicActive || (current.isNotEmpty() && goneAt == 0L)) {
            playerSince = 0L
            return
        }
        if (playerSince == 0L) playerSince = now
        if (ownWindowOpen()) return
        val live = fg == YT && ytLive
        // Said already, unless the time bar has shown since then that the video is live.
        if (noSubsShown && !(live && !liveNoted)) return
        val wait = if (lastCaptionAt != 0L) QUIET_MS else if (live) LIVE_MS else NO_SUBS_MS
        // Subtitles were read a while ago: they are on, and the film is having a quiet scene.
        if (now - maxOf(playerSince, lastCaptionAt) < wait) return
        noSubsShown = true
        liveNoted = live
        dlog(if (live) "live video: said so" else "no subtitles: hint shown")
        showNote(
            when {
                live -> getString(R.string.note_live_yt)
                fg == YT -> getString(R.string.note_no_subs_yt) + " " + getString(R.string.note_live_maybe)
                else -> getString(R.string.note_no_subs)
            }, 15_000
        )
    }

    private fun guesses(text: String): List<kotlin.Pair<String, Float>> = try {
        Tasks.await(langId.identifyPossibleLanguages(text), 3, TimeUnit.SECONDS).map { it.languageTag to it.confidence }
    } catch (_: Exception) {
        emptyList()
    }

    /** Language of a line: kana means Japanese, hangul Korean, Han alone Chinese, else ML Kit. */
    private fun detect(text: String): String {
        var han = false
        for (c in text) {
            when (Character.UnicodeScript.of(c.code)) {
                Character.UnicodeScript.HIRAGANA, Character.UnicodeScript.KATAKANA -> return "ja"
                Character.UnicodeScript.HANGUL -> return "ko"
                Character.UnicodeScript.HAN -> han = true
                else -> {}
            }
        }
        if (!han) Logic.byLetters(text)?.let {
            garbled = 0
            track(it)
            return it
        }
        val cands = guesses(text)
        if (!han) watchLetters(text, cands)
        // Kanji-only Japanese lines are rare; trust ML Kit only when it says Japanese.
        if (han) return if (cands.maxByOrNull { it.second }?.takeIf { it.second >= 0.5f }?.first == "ja") "ja" else "zh"
        val p = prefs.pair
        // The other saved pairs count as well: short Spanish lines on a Chinese pair were
        // taken for Portuguese, and the panel did not change to the Spanish pair.
        val likely = listOf(p.learn, p.mine) + prefs.pairs.map { it.learn }
        return Logic.pickLang(text, cands, track(Logic.sure(text, cands)), likely)
    }

    /** Lines in a row that are in no language the reader can name, see [watchLetters]. */
    @Volatile private var garbled = 0

    /**
     * Greek or Russian subtitles through the phone's own reader come out as Latin nonsense
     * ("A0étnoes tov mio onuavtikó ópko"), and the panel then showed a translation of that.
     * Several such lines in a row, while one of your languages has letters that reader does
     * not know: say what helps.
     */
    private fun watchLetters(text: String, cands: List<kotlin.Pair<String, Float>>) {
        if (fg == YT || prefs.ocrEngine == "ai") return
        val pair = prefs.pair
        val lang = listOf(pair.mine, pair.learn).firstOrNull { Langs.noLocalOcr(it) } ?: return
        when (Logic.nonsense(text, cands)) {
            true -> garbled++
            false -> garbled = 0
            null -> return
        }
        if (garbled < 4) return
        garbled = 0
        main.post {
            if (fg != null) noteOnce("letters", getString(R.string.note_letters, Langs.get(lang)?.native ?: lang))
        }
    }

    /** Follows the video's language: two clear lines in a row in another one change it. */
    @Synchronized
    private fun track(sure: String?): String {
        if (sure != null) {
            if (trackLang.isEmpty() || (!Langs.same(sure, trackLang) && Langs.same(sure, trackNext))) trackLang = sure
            trackNext = sure
        }
        return trackLang
    }

    private fun process(src0: String, pairIn: Prefs.Pair, gen: Int, hist: List<Rendered>) =
        safely("line") { translateLine(src0, pairIn, gen, hist) }

    private fun translateLine(src0: String, pairIn: Prefs.Pair, gen: Int, hist: List<Rendered>) {
        // YouTube's automatic captions write a thinking sound as "mm", which every
        // translator reads as millimetres (毫米). Written "hmm" it is a hesitation.
        val src = if (fg == YT) Translator.cleanAsr(src0) else src0
        if (fg == YT && Translator.isFiller(src)) {
            // Only a hesitation: nothing to translate or to read aloud.
            val r = Rendered(src, src, "\u2026", pairIn.learn)
            main.post { if (gen == generation && fg != null) { lastLine = r; shownGen = gen; render(r) } }
            return
        }
        val lang = detect(src)
        if (gen != generation) return
        lastDetected = lang
        val pair = autoPair(lang) ?: pairIn
        val from = lang.takeIf { it != "und" }
        // The learning or native line is still needed for the voice when it reads that line while the panel hides it.
        val speakLearn = prefs.ttsOn && prefs.ttsRead == "learn"
        val speakMine = prefs.ttsOn && prefs.ttsRead == "mine"
        val needLearn = (prefs.showLearn || speakLearn) && !Langs.same(lang, pair.learn)
        // Subtitles in a third language: your line is a second translation of them,
        // or (box off on the panel or in Settings) the subtitle text itself.
        val third = if (from != null && !Langs.same(lang, pair.learn) && !Langs.same(lang, pair.mine) &&
            !Langs.same(pair.learn, pair.mine)) lang else ""
        val keepOriginal = third.isNotEmpty() && !prefs.thirdNative
        val needMine = (prefs.showMine || speakMine) && !Langs.same(lang, pair.mine) && !keepOriginal
        var note = ""
        val calls = ArrayList<Net.Call>()
        fun start(to: String): Future<String> {
            val call = Net.Call()
            // A subtitle cannot wait for the 15 s a word card may take.
            call.timeoutMs = 10_000
            calls.add(call)
            return net.submit<String> {
                Net.current.set(call)
                try { translator.translate(src, to, from, ctx = contextFor(hist, to)) } finally { Net.current.remove() }
            }
        }
        // Waits in short steps, so a newer subtitle releases this thread (and closes
        // this line's connections) at once instead of after a 25 s timeout. With two
        // workers, two stale lines used to keep the current one waiting in the queue.
        fun get(f: Future<String>?): String {
            if (f == null) return ""
            val until = SystemClock.uptimeMillis() + 25_000L
            while (true) {
                if (gen != generation) {
                    calls.forEach { it.cancel() }
                    f.cancel(true)
                    return ""
                }
                try {
                    return f.get(150, TimeUnit.MILLISECONDS)
                } catch (_: java.util.concurrent.TimeoutException) {
                    if (SystemClock.uptimeMillis() > until) {
                        calls.forEach { it.cancel() }
                        f.cancel(true)
                        if (note.isEmpty()) note = "translation timed out"
                        return ""
                    }
                } catch (e: Exception) {
                    val cause = e.cause ?: e
                    if (note.isEmpty()) note = cause.message ?: "translation failed"
                    return ""
                }
            }
        }
        // Both lines at once, not one after the other.
        val learnF = if (needLearn) start(pair.learn) else null
        val mineF = if (needMine) start(pair.mine) else null
        if (!needLearn && needMine && Langs.same(lang, pair.learn)) {
            // The subtitle is already in the learning language: show it (with pinyin) at
            // once, and your language when the translation arrives.
            val early = Rendered(src, src, if (prefs.showMine) "\u2026" else "", pair.learn)
            main.post {
                if (gen != generation || fg == null) return@post
                // The line on the panel is this one now: a tap, a copy or Known acts on it.
                lastLine = early
                render(early)
            }
        } else if (needLearn && prefs.showLearn && prefs.showMine && Langs.same(lang, pair.mine)) {
            // The other way round: the subtitle is in your own language. It is there at
            // once, with room above it for the language you learn.
            val early = Rendered(src, "\u2026", src, pair.learn)
            main.post {
                if (gen != generation || fg == null) return@post
                lastLine = early
                render(early)
            }
        }
        val twice = twiceNote(if (needLearn && needMine) third else "", pair)
        val learnTr = get(learnF)
        val mineTr = get(mineF)
        if (gen != generation) return
        var learn = when {
            Langs.same(lang, pair.learn) -> src
            else -> learnTr
        }
        val mineResolved = when {
            Langs.same(lang, pair.mine) -> src
            keepOriginal -> src
            else -> mineTr
        }
        val mine = if (prefs.showMine) mineResolved else ""
        var learnLang = pair.learn
        if (learn.isBlank() && mine.isBlank()) {
            // Nothing translated: show the line as it came.
            learn = src
            learnLang = from ?: pair.learn
        }
        if (note.isEmpty() && ((needLearn && Translator.fellBack(src, pair.learn)) || (needMine && Translator.fellBack(src, pair.mine)))) {
            main.post { if (gen == generation && fg != null) noteOnce("google", getString(R.string.note_phone_fallback)) }
        }
        val r = Rendered(src, learn, mine, learnLang, third, if (keepOriginal) lang else pair.mine)
        main.post {
            if (gen != generation || fg == null) return@post
            // Tapped open while the translation was on its way: it stays open.
            if (revealed != null && revealed?.source == r.source) revealed = r
            lastLine = r
            shownGen = gen
            // A line read again more fully (faded in, or a caption still being written)
            // takes the place of its first half instead of standing next to it.
            val top = history.firstOrNull()
            if (top != null && (top.source == r.source || similar(top.source, r.source) ||
                    (Logic.grows(top.source, r.source) && r.at - top.at < 10_000))) history.removeFirst()
            history.addFirst(r)
            while (history.size > 40) history.removeLast()
            render(r, note)
            if (twice != null && note.isEmpty()) {
                if (noteOnce("twice|$fg|$third|$pair", twice, TWICE_GAP)) twiceShown = twice
            } else if (third.isEmpty() && twiceShown.isNotEmpty()) {
                // Subtitles in a language of the pair were picked: the note has done its work.
                if (overlay?.note == twiceShown) endNote()
                twiceShown = ""
            }
            // The subtitle has already gone: the translation still gets its time to be read.
            if (goneAt != 0L && prefs.holdMs > 0) {
                main.removeCallbacks(clearRunnable)
                main.postDelayed(clearRunnable, prefs.holdMs.toLong())
            }
            if (prefs.ttsOn) {
                val (line, sayLang) = if (prefs.ttsRead == "mine" && mineResolved.isNotBlank()) mineResolved to r.mineLang.ifEmpty { pair.mine } else r.learn to r.learnLang
                val say = Logic.speakable(line)
                if (say.isNotEmpty()) speaker.speak(say, sayLang, currentSpeed())
            }
        }
    }

    /**
     * The lines just before this one with the translation each got into [to], for the
     * own-key engines (the extension's rolling context). Only lines translated into that
     * same language (after a switch of pair the old ones would mislead), and none from
     * before a pause of 20 s or more (a new scene, another video).
     */
    private fun contextFor(hist: List<Rendered>, to: String): List<Ctx> {
        val out = ArrayList<Ctx>()
        var after = SystemClock.uptimeMillis()
        for (r in hist) { // newest first
            if (after - r.at > 20_000L || out.size >= 3) break
            after = r.at
            val t = when {
                Langs.same(to, r.mineLang.ifEmpty { "" }) && r.mine.isNotBlank() && r.mine != "\u2026" -> r.mine
                Langs.same(to, r.learnLang) && r.learn.isNotBlank() -> r.learn
                else -> null
            } ?: continue
            if (t == r.source) continue // the line was in that language already: nothing learned
            out.add(Ctx(r.source, t))
        }
        return out.reversed()
    }

    private var twiceShown = ""
    private var twiceLang = ""
    private var twiceCount = 0

    /**
     * Subtitles in neither language of the pair ([third], "" when they are not) need two
     * translations a line, and an AI provider charges for both. After two such lines in a
     * row this is what the panel says, else null.
     */
    @Synchronized
    private fun twiceNote(third: String, pair: Prefs.Pair): String? {
        twiceCount = if (third.isNotEmpty() && third == twiceLang) twiceCount + 1 else if (third.isEmpty()) 0 else 1
        twiceLang = third
        if (twiceCount < 2) return null
        val ui = resources.configuration.locales[0]
        fun name(code: String) = Locale.forLanguageTag(code).getDisplayLanguage(ui).ifEmpty { Langs.get(code)?.native ?: code }
        val p = Providers.tr(prefs.trProvider)
        val paid = p.kind == "deepl" || (p.kind == "llm" && p.id !in Translator.LOCAL_AI)
        return getString(R.string.note_third, name(pair.learn), name(pair.mine)) +
            if (paid) " " + getString(R.string.note_third_paid) else ""
    }

    /**
     * pairAuto: subtitles in the learning language of another saved pair switch to
     * that pair, after two such lines in a row (one odd line or a song does not).
     */
    // Lines are processed on two threads: the streak is counted under a lock.
    @Synchronized
    private fun autoPair(lang: String): Prefs.Pair? {
        if (!prefs.pairAuto || (heldLang.isNotEmpty() && Langs.same(heldLang, lang))) return null
        val pairs = prefs.pairs
        val cur = prefs.pair
        val idx = if (lang == "und" || Langs.same(lang, cur.learn) || Langs.same(lang, cur.mine)) -1
        else pairs.indexOfFirst { Langs.same(it.learn, lang) }
        if (idx < 0) {
            // Any line that does not count breaks the streak: two in a row means two in a row.
            autoLang = ""
            autoCount = 0
            return null
        }
        if (autoLang == lang) autoCount++ else {
            autoLang = lang
            autoCount = 1
        }
        if (autoCount < 2) return null
        autoCount = 0
        prefs.activePair = idx
        dlog("pair auto: ${pairs[idx]}")
        main.post {
            overlay?.let {
                it.pairLabel = pairLabel()
                it.requestLayout()
                it.invalidate()
            }
        }
        return pairs[idx]
    }

    private fun currentSpeed(): Float = prefs.fixedSpeed.takeIf { it > 0f } ?: (fg?.let { videoSpeed[it] } ?: 1f)

    private fun tokens(text: String, lang: String): List<Token> {
        if (Langs.isZh(lang)) return ZhDict.segment(text)
        val it = BreakIterator.getWordInstance(Locale.forLanguageTag(lang))
        it.setText(text)
        val out = mutableListOf<Token>()
        // Offline reading over each word (Korean, kana, Cyrillic, Greek, Hindi...),
        // like pinyin; not for your own language, which you can read.
        val read = prefs.showReading && !Langs.same(lang, prefs.pair.mine)
        val segs = mutableListOf<String>()
        var start = it.first()
        var end = it.next()
        while (end != BreakIterator.DONE) {
            segs.add(text.substring(start, end))
            start = end
            end = it.next()
        }
        for (w in if (Langs.same(lang, "ja")) jaMerge(segs) else segs) {
            val r = if (read && Translit.needsReading(w)) Translit.romanize(w, lang).ifBlank { null } else null
            out.add(Token(w, r, null))
        }
        return out
    }

    /**
     * Japanese, as the extension's jaMerge: the word breaker cuts a verb or adjective
     * between its kanji and the kana after it (食|べ, 読|んで), and 食 alone reads
     * "shoku". A word ending in a kanji takes the hiragana run after it, unless that
     * run is a particle on its own (は, を, に...).
     */
    private fun jaMerge(segs: List<String>): List<String> {
        val out = mutableListOf<String>()
        for (seg in segs) {
            val prev = out.lastOrNull()
            if (prev != null && JA_KANJI_END.containsMatchIn(prev) && JA_HIRA.matches(seg) && seg !in JA_PARTICLE) {
                out[out.size - 1] = prev + seg
                continue
            }
            out.add(seg)
        }
        return out
    }

    private fun hasNonLatinLetters(s: String) = s.any {
        it.isLetter() && Character.UnicodeScript.of(it.code) != Character.UnicodeScript.LATIN
    }

    private fun render(r: Rendered, note: String = "") {
        val o = overlay ?: return
        if (fg == null) return
        val learnLang = r.learnLang
        o.learnTokens = if (prefs.showLearn || r.mine.isBlank()) tokens(r.learn, learnLang) else emptyList()
        // Saved words still to study: dotted underline. Looked up once per line, not per frame.
        val study = o.learnTokens.filter { t -> t.isWord && Words.find(t.text.trim(), learnLang)?.known == false }.map { it.text }.toSet()
        o.isStudy = { t -> t.text in study }
        // Active recall: your language stays hidden until tapped, again on every new line.
        o.mineHidden = prefs.blurNative && r.mine.isNotBlank() && r.mine != r.learn && revealed != r
        // Known words looked up once per line, not on every layout and pinch.
        val showR = prefs.showReading
        val unknownOnly = prefs.readingUnknownOnly
        val known = if (showR && unknownOnly) o.learnTokens.filter { it.isWord && Words.isKnown(it.text, learnLang) }.map { it.text }.toSet() else emptySet()
        o.showReadingFor = { t -> showR && (!unknownOnly || t.text !in known) }
        o.lineReading = ""
        o.mineText = if (r.mine == r.learn) "" else r.mine
        // The panel's own box for third-language subtitles: only shown when it applies.
        o.thirdLabel = if (r.third.isNotEmpty() && prefs.showMine) getString(R.string.third_check, Langs.get(prefs.pair.mine)?.native ?: prefs.pair.mine) else ""
        o.thirdOn = prefs.thirdNative
        if (note.isNotEmpty()) setNote(note)
        o.pairLabel = pairLabel()
        o.voiceOn = prefs.ttsOn
        o.diag = if (prefs.diag) diagText() else ""
        // For TalkBack: the panel is drawn, so it has to say what is on it.
        o.contentDescription = listOf(r.learn, if (o.mineHidden) "" else o.mineText).filter { it.isNotBlank() }.joinToString("\n")
        showOverlay(newLine = true)
        // Romanization line for the learning language when it is not Latin and not Chinese
        // (Chinese has pinyin per word). Not for your own language: you can read that.
        val pair = prefs.pair
        // Only words the offline reader cannot read (kanji, Thai, unvowelled Arabic...)
        // still need Google's reading for the whole line.
        val unread = o.learnTokens.any { it.isWord && it.reading == null && Translit.needsReading(it.text) }
        if (prefs.showReading && Langs.same(learnLang, pair.learn) && !Langs.same(learnLang, pair.mine) &&
            !Langs.isZh(learnLang) && hasNonLatinLetters(r.learn) && unread
        ) {
            val text = r.learn
            val gen = generation
            net.execute {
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

    /** The panel's red line, for as long as it takes to read. */
    private fun setNote(msg: String, ms: Long = 0) {
        val o = overlay ?: return
        o.note = msg
        main.removeCallbacks(noteRunnable)
        main.postDelayed(noteRunnable, maxOf(ms, 6000L, msg.length * 70L))
    }

    private fun endNote() {
        val o = overlay ?: return
        if (o.note.isEmpty()) return
        o.note = ""
        // Nothing else on the panel: it was there only for the note.
        if (current.isEmpty()) showDiagOnly() else {
            o.requestLayout()
            o.invalidate()
        }
    }

    /** The same news at most every five minutes (or [gap]), not on every line. */
    private fun noteOnce(key: String, msg: String, gap: Long = NOTE_GAP): Boolean {
        if (overlay == null) return false
        val now = SystemClock.uptimeMillis()
        if (now - (notedAt[key] ?: -gap) < gap) return false
        notedAt[key] = now
        showNote(msg)
        return true
    }

    private fun showNote(msg: String, ms: Long = 0) {
        val o = overlay ?: return
        setNote(msg, ms)
        if (o.visibility != View.VISIBLE && fg != null) showDiagOnly()
        o.requestLayout()
        o.invalidate()
    }

    /** Long press on the panel: both lines to the clipboard. */
    private fun copyLine() {
        val r = lastLine ?: return
        val text = listOf(r.learn, r.mine).filter { it.isNotBlank() && it != "\u2026" }.distinct().joinToString("\n")
        if (text.isEmpty()) return
        val cm = getSystemService(android.content.ClipboardManager::class.java)
        cm.setPrimaryClip(android.content.ClipData.newPlainText("Subtwin", text))
        // Android 13+ shows its own "copied" notice; older phones get ours.
        if (Build.VERSION.SDK_INT < 33) android.widget.Toast.makeText(this, getString(R.string.copied), android.widget.Toast.LENGTH_SHORT).show()
    }

    private fun pairLabel(): String {
        val p = prefs.pair
        return "${p.learn.substringBefore('-').uppercase()} > ${p.mine.substringBefore('-').uppercase()}"
    }

    // ------------------------------------------------------------------ diagnostics

    private fun diagText(): String {
        val parts = mutableListOf(diagApp.ifEmpty { short(fg) })
        if (fg != null && fg != YT) {
            parts.add(diagPlayer.ifEmpty { "waiting" })
            if (diagShot.isNotEmpty()) parts.add(diagShot)
            if (diagOcr.isNotEmpty()) parts.add(diagOcr)
        } else if (fg == YT) {
            parts.add("captions as text")
        }
        parts.add("translation: " + Providers.tr(prefs.trProvider).name.substringBefore(" ("))
        return parts.joinToString(" · ")
    }

    private fun updateDiag() {
        val o = overlay ?: return
        if (!prefs.diag) {
            if (o.diag.isNotEmpty()) {
                o.diag = ""
                o.requestLayout()
                o.invalidate()
            }
            return
        }
        o.diag = diagText()
        if (o.visibility != View.VISIBLE && fg != null && prefs.enabled) showDiagOnly()
        o.requestLayout()
        o.invalidate()
    }

    /** Diagnostics on and no subtitle yet: the panel shows only its chips and the status line. */
    private fun showDiagOnly() {
        val o = overlay ?: return
        o.learnTokens = emptyList()
        o.lineReading = ""
        o.mineText = ""
        o.thirdLabel = ""
        o.pairLabel = pairLabel()
        o.voiceOn = prefs.ttsOn
        o.diag = if (prefs.diag) diagText() else ""
        if (o.diag.isEmpty() && o.note.isEmpty()) {
            hideOverlay()
            return
        }
        showOverlay()
    }

    // ------------------------------------------------------------------ overlay

    private fun createOverlay() {
        val o = OverlayView(this, prefs)
        o.onLinesTap = { openHistory() }
        o.onReveal = { revealed = lastLine }
        o.onLongPress = { copyLine() }
        o.onThirdTap = {
            prefs.thirdNative = !prefs.thirdNative
            o.thirdOn = prefs.thirdNative
            o.invalidate()
            refresh()
        }
        o.visibility = View.GONE
        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            // Sideways, the panel may sit beside the camera cutout like the video does.
            if (Build.VERSION.SDK_INT >= 28) layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        o.onPairTap = {
            val n = prefs.pairs.size
            if (n > 1) {
                prefs.activePair = (prefs.activePair + 1) % n
                // Picked by hand: "Pick the pair by the video's language" changed it back
                // two lines later. It waits now until the subtitles change language.
                heldLang = lastDetected
                o.pairLabel = pairLabel()
                redo()
                o.requestLayout()
                o.invalidate()
            } else {
                showNote(getString(R.string.pairs_hint))
            }
        }
        o.onVoiceTap = {
            prefs.ttsOn = !prefs.ttsOn
            if (!prefs.ttsOn) speaker.stop()
            o.voiceOn = prefs.ttsOn
            o.requestLayout()
            o.invalidate()
        }
        o.windowY = { lp.y }
        o.onDragTo = { y ->
            lp.y = y.coerceIn(0, (screenBounds().height() - o.height).coerceAtLeast(0))
            try { wm.updateViewLayout(o, lp) } catch (_: Exception) {}
        }
        o.onDragEnd = {
            prefs.setOverlayY(landscape, lp.y)
            panelMovedAt = SystemClock.uptimeMillis()
            // Let go over the subtitles: it slides back above them, or OCR could not read them.
            if (keepOffSubtitles(save = true)) showNote(getString(R.string.note_kept_off))
        }
        o.onResized = { o.post { keepOffSubtitles(save = false) } }
        o.onWordTap = { token, line -> openCard(token, line) }
        overlay = o
        overlayLp = lp
        labels()
        placeOverlay()
        try {
            wm.addView(o, lp)
        } catch (e: Exception) {
            dlog("overlay failed: ${e.message}")
            overlay = null
        }
    }

    private fun labels() {
        val o = overlay ?: return
        o.voiceOnLabel = getString(R.string.chip_voice_on)
        o.voiceOffLabel = getString(R.string.chip_voice_off)
        o.tapToShowLabel = getString(R.string.tap_to_show)
        o.linesLabel = getString(R.string.chip_lines)
        speaker.fallbackNote = getString(R.string.voice_fallback)
    }

    /**
     * Where you put the panel. Default: top of the screen in fullscreen (below the strip
     * that pulls down the notifications, so the panel is easy to drag), under the video
     * when upright.
     */
    private fun homeY(): Int {
        val h = resources.displayMetrics.heightPixels
        val saved = prefs.overlayY(landscape)
        return if (saved >= 0) saved.coerceAtMost(h - dp(60)) else if (landscape) dp(28) else (h * 0.34).toInt()
    }

    private fun placeOverlay() {
        val lp = overlayLp ?: return
        lp.y = homeY()
        panelMovedAt = SystemClock.uptimeMillis()
        overlay?.let { try { wm.updateViewLayout(it, lp) } catch (_: Exception) {} }
    }

    private fun showOverlay(newLine: Boolean = false) {
        val o = overlay ?: return
        if (fg == null) return
        o.visibility = View.VISIBLE
        o.requestLayout()
        o.invalidate()
        o.post { keepOffSubtitles(save = false, fromHome = newLine) }
    }

    /**
     * The panel must not cover the subtitles: OCR reads the screen, so a subtitle under
     * the panel cannot be read and the panel would stop updating. When it overlaps where
     * subtitles were last read (or, sideways, the bottom quarter where they usually are),
     * it moves just above them. [fromHome]: starts again from where you put it, so a tall
     * line that pushed the panel up does not leave it up there for the short ones.
     */
    private fun keepOffSubtitles(save: Boolean, fromHome: Boolean = false): Boolean {
        val o = overlay ?: return false
        val lp = overlayLp ?: return false
        val app = fg ?: return false
        if (app == YT || !o.isShown || o.height == 0 || o.touching) return false
        val now = SystemClock.uptimeMillis()
        val loc = IntArray(2)
        o.getLocationOnScreen(loc)
        // Just after a move the window still reports its old place.
        if (now - panelMovedAt > 300) panelShift = loc[1] - lp.y
        val start = if (fromHome) homeY() else lp.y
        val dm = resources.displayMetrics
        val key = app + if (landscape) "L" else "P"
        val subs = band?.takeIf { bandKey == key }
            ?: if (landscape) Rect(0, (dm.heightPixels * 0.74).toInt(), dm.widthPixels, dm.heightPixels) else Rect()
        val top = start + panelShift
        val panel = Rect(loc[0], top, loc[0] + o.width, top + o.height)
        val zone = Rect(subs).apply { if (!isEmpty) inset(0, -dp(4)) }
        var y = start
        if (!zone.isEmpty && Rect.intersects(panel, zone)) {
            y = zone.top - o.height - dp(6) - panelShift
            if (y < 0) {
                val below = zone.bottom + dp(6) - panelShift
                y = if (below + o.height <= dm.heightPixels) below else start
            }
        }
        if (y == lp.y) return false
        lp.y = y
        panelMovedAt = now
        try { wm.updateViewLayout(o, lp) } catch (_: Exception) {}
        if (save) prefs.setOverlayY(landscape, y)
        return true
    }

    private fun hideOverlay() {
        overlay?.let {
            it.visibility = View.GONE
            it.note = ""
        }
    }

    // ------------------------------------------------------------------ word card

    /** The app's skin, also for the word card, the line list and the read area. */
    private fun skin() = Skins.get(prefs.uiSkin)

    private val playRunnable = Runnable {
        cardPaused = false
        mediaKey(KeyEvent.KEYCODE_MEDIA_PLAY)
    }

    private fun removeCard(resume: Boolean = true) {
        card?.let { try { wm.removeView(it) } catch (_: Exception) {} }
        card = null
        cardLp = null
        if (cardPaused) {
            // A moment later: tapping the next word closes this card first, and the video
            // started again under the new card.
            main.removeCallbacks(playRunnable)
            if (resume) main.postDelayed(playRunnable, 500) else cardPaused = false
        }
        cardGen++
    }

    private fun cardWidth() = minOf((resources.displayMetrics.widthPixels * 0.9).toInt(), dp(440))

    /**
     * The characters of a Chinese word on its card, as in the extension: each one with
     * its pinyin and meaning, then the parts it is built from. In a sound-meaning
     * character the parts are marked as giving the meaning or the sound; otherwise the
     * Make Me a Hanzi hint says how it came to be.
     */
    private fun addCharRows(box: LinearLayout, word: String, reading: String, meaningShown: Boolean) {
        val rows = try { ZhChars.rows(word, reading.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }) } catch (_: Exception) { emptyList() }
        if (rows.isEmpty()) return
        val dim = Color.rgb(160, 154, 196)
        for (r in rows) {
            val head = SpannableStringBuilder()
            head.append(r.c, StyleSpan(Typeface.BOLD), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            head.append(" ")
            if (r.py.isNotBlank()) {
                head.append(r.py, ForegroundColorSpan(Color.rgb(92, 200, 200)), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                head.append(" ")
            }
            head.append(r.def)
            // One character is the whole word: its meaning already stands above.
            if (rows.size > 1 || !meaningShown) box.addView(TextView(this).apply {
                text = head
                textSize = 15f
                setTextColor(Color.rgb(230, 228, 240))
                setPadding(0, dp(6), 0, 0)
            })
            val info = r.info
            val sound = info?.type == "pictophonetic"
            if (r.parts.isNotEmpty()) {
                val parts = r.parts.joinToString("  +  ") { p ->
                    val role = when {
                        sound && info?.semantic?.contains(p.c) == true -> " (" + getString(R.string.card_meaning) + ")"
                        sound && info?.phonetic?.contains(p.c) == true ->
                            " (" + getString(R.string.card_sound) + (if (p.py.isNotBlank()) " " + p.py else "") + ")"
                        else -> ""
                    }
                    p.c + (if (p.def.isNotBlank()) " " + p.def else "") + role
                }
                box.addView(TextView(this).apply {
                    text = parts
                    textSize = 13f
                    setTextColor(dim)
                    setPadding(dp(14), 0, 0, 0)
                })
            }
            val hint = info?.hint.orEmpty()
            if (!sound && hint.isNotBlank()) box.addView(TextView(this).apply {
                text = noDash(hint)
                textSize = 13f
                setTextColor(dim)
                setTypeface(typeface, Typeface.ITALIC)
                setPadding(dp(14), 0, 0, 0)
            })
        }
    }

    private fun openCard(token: Token, line: String, from: Rendered? = null) {
        removeCard()
        main.removeCallbacks(playRunnable)
        val gen = cardGen
        val pair = prefs.pair
        // The line the word was tapped in, also when the next one came in the meantime.
        val src = from ?: lastLine?.takeIf { it.learn == line } ?: history.firstOrNull { it.learn == line } ?: lastLine
        val lang = src?.learnLang ?: pair.learn
        val word = token.text.trim()
        // Asked before the word is spoken: our own voice must not count as the video playing,
        // unless it is reading a line of it.
        if (prefs.cardPause && !cardPaused && audioMgr.isMusicActive && (!speaker.speaking || speaker.speakingLine)) {
            cardPaused = true
            mediaKey(KeyEvent.KEYCODE_MEDIA_PAUSE)
        }
        if (prefs.tapSpeak) speaker.speakWord(word, lang)
        var translation = ""
        var reading = token.reading ?: ""
        // The sentence goes into your word list with the word, so you keep its context.
        val ctxTr = src?.takeIf { it.learn == line }?.mine?.takeIf { it != "\u2026" }.orEmpty()

        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(14), dp(18), dp(14))
            background = GradientDrawable().apply {
                setColor(skin().surface)
                cornerRadius = dp(16).toFloat()
                setStroke(dp(1), skin().second)
            }
        }
        fun tv(size: Float, color: Int, bold: Boolean = false) = TextView(this).apply {
            textSize = size
            setTextColor(color)
            if (bold) typeface = Typeface.DEFAULT_BOLD
            setPadding(0, dp(2), 0, dp(2))
        }
        val wordV = tv(30f, Color.WHITE, true).apply { text = word }
        val readV = tv(16f, Color.rgb(92, 200, 200)).apply { text = reading; visibility = if (reading.isBlank()) View.GONE else View.VISIBLE }
        val glossV = tv(13f, Color.rgb(190, 184, 220)).apply { text = token.gloss ?: "" }
        val trV = tv(18f, Color.rgb(255, 209, 102)).apply { text = "..." }
        val aiV = tv(14f, Color.rgb(230, 228, 240))
        box.addView(wordV)
        val hsk = if (Langs.isZh(lang)) Hsk.badge(word) else ""
        if (hsk.isNotEmpty()) box.addView(TextView(this).apply {
            text = hsk
            textSize = 12f
            setTextColor(Color.rgb(18, 14, 38))
            typeface = Typeface.DEFAULT_BOLD
            background = GradientDrawable().apply { setColor(Color.rgb(255, 209, 102)); cornerRadius = dp(10).toFloat() }
            setPadding(dp(8), dp(2), dp(8), dp(2))
        }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        box.addView(readV)
        if (!token.gloss.isNullOrBlank()) box.addView(glossV)
        if (Langs.isZh(lang)) addCharRows(box, word, reading, !token.gloss.isNullOrBlank())
        box.addView(trV)
        val sensesV = tv(13f, Color.rgb(190, 184, 220)).apply { visibility = View.GONE }
        box.addView(sensesV)
        val exV = tv(14f, Color.rgb(200, 198, 220)).apply { setTypeface(typeface, Typeface.ITALIC); visibility = View.GONE }
        box.addView(exV)
        val rootsV = tv(13f, Color.rgb(160, 154, 196)).apply { visibility = View.GONE }
        box.addView(rootsV)
        box.addView(aiV)

        fun btn(label: String, action: (Button) -> Unit) = Button(this).apply {
            text = label
            textSize = 14f
            isAllCaps = false
            setTextColor(Color.WHITE)
            background = GradientDrawable().apply { setColor(skin().line); cornerRadius = dp(22).toFloat() }
            setPadding(dp(14), 0, dp(14), 0)
            minHeight = dp(44)
            minimumHeight = dp(44)
            minWidth = 0
            minimumWidth = 0
            setOnClickListener { action(this) }
        }
        fun row() = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; setPadding(0, dp(8), 0, 0) }
        val lp = LinearLayout.LayoutParams(0, dp(44), 1f).apply { marginEnd = dp(6) }
        fun knownLabel() = getString(if (Words.isKnown(word, lang)) R.string.card_known_yes else R.string.card_known)
        fun savedLabel() = getString(if (Words.find(word, lang) != null) R.string.card_saved else R.string.card_save)

        // Two rows so the buttons fit a narrow phone in any language.
        val row1 = row()
        row1.addView(btn(getString(R.string.card_listen)) { speaker.speakWord(word, lang) }, lp)
        lateinit var saveB: Button
        lateinit var knownB: Button
        knownB = btn(knownLabel()) { b ->
            Words.save(word, lang, reading, translation, !Words.isKnown(word, lang), line, ctxTr)
            b.text = knownLabel()
            saveB.text = savedLabel()
            rerenderLine()
        }
        row1.addView(knownB, lp)
        saveB = btn(savedLabel()) { b ->
            val existing = Words.find(word, lang)
            if (existing != null) Words.remove(existing) else Words.save(word, lang, reading, translation, false, line, ctxTr)
            b.text = savedLabel()
            knownB.text = knownLabel()
            rerenderLine()
        }
        row1.addView(saveB, LinearLayout.LayoutParams(0, dp(44), 1f))
        val row2 = row()
        row2.addView(btn(getString(R.string.card_ask_ai)) {
            aiV.text = getString(R.string.card_thinking)
            net.execute {
                val ans = try {
                    translator.explain(word, line, lang, pair.mine)
                } catch (e: Exception) {
                    e.message ?: "AI error"
                }
                main.post { if (gen == cardGen) aiV.text = ans }
            }
        }, lp)
        row2.addView(btn(getString(R.string.card_close)) { removeCard() }, LinearLayout.LayoutParams(0, dp(44), 1f))
        // The buttons stay below the scrolling part, so a long card on a phone held
        // sideways never pushes them off the screen.
        val bg = box.background
        val pl = box.paddingLeft
        val pt = box.paddingTop
        box.background = null
        box.setPadding(0, 0, 0, 0)
        val inner = ScrollView(this).apply { addView(box) }
        val scroll = object : LinearLayout(this) {
            override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
                val maxH = ((screenBounds().height() - statusBar()) * 0.86f).toInt()
                super.onMeasure(widthMeasureSpec, MeasureSpec.makeMeasureSpec(maxH, MeasureSpec.AT_MOST))
            }

            override fun dispatchKeyEvent(e: KeyEvent): Boolean {
                if (e.keyCode == KeyEvent.KEYCODE_BACK) {
                    if (e.action == KeyEvent.ACTION_UP) removeCard()
                    return true
                }
                return super.dispatchKeyEvent(e)
            }
        }.apply {
            orientation = LinearLayout.VERTICAL
            background = bg
            setPadding(pl, pt, pl, pt)
            addView(inner, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
            addView(row1)
            addView(row2)
            isFocusableInTouchMode = true
        }
        scroll.setOnTouchListener { v, e ->
            if (e.actionMasked == MotionEvent.ACTION_OUTSIDE) {
                removeCard()
                v.performClick()
            }
            false
        }
        val w = cardWidth()
        val clp = WindowManager.LayoutParams(
            w, WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT
        ).apply { gravity = Gravity.CENTER }
        try {
            wm.addView(scroll, clp)
            card = scroll
            cardLp = clp
            scroll.requestFocus()
        } catch (e: Exception) {
            dlog("card failed: ${e.message}")
        }

        // Fill in the translation (and romanization outside Chinese) in the background.
        // With "Use my AI model for word cards" on, the model gives the reading, meaning,
        // senses, example and roots; any failure falls back to the free sources.
        if (!net.isShutdown) try {
            net.execute {
                val ai = if (prefs.wordAi && translator.aiModel() != null) {
                    try { translator.wordInfo(word, lang, pair.mine) } catch (_: Exception) { null }
                } else null
                var err = ""
                val tr = ai?.tr?.takeIf { it.isNotBlank() } ?: try {
                    translator.translate(word, pair.mine, lang)
                } catch (e: Exception) {
                    err = e.message ?: "translation failed"
                    ""
                }
                val rm = if (token.reading == null && hasNonLatinLetters(word) && !Langs.same(lang, pair.mine)) {
                    ai?.roman?.takeIf { it.isNotBlank() }
                        ?: Translit.romanize(word, lang).ifBlank { translator.romanize(word, lang) }
                } else ""
                val aiEx = ai?.example.orEmpty()
                if (aiEx.isBlank() && !net.isShutdown) {
                    // Tatoeba can be slow: its sentence arrives on its own, never holding the translation.
                    try {
                        net.execute {
                            val ex = try { translator.example(word, lang, pair.mine) } catch (_: Exception) { "" }
                            if (ex.isNotBlank()) main.post {
                                if (gen != cardGen) return@post
                                exV.text = getString(R.string.card_example, ex)
                                exV.visibility = View.VISIBLE
                            }
                        }
                    } catch (_: java.util.concurrent.RejectedExecutionException) {
                    }
                }
                main.post {
                    if (gen != cardGen) return@post
                    if (aiEx.isNotBlank()) {
                        exV.text = getString(R.string.card_example, aiEx)
                        exV.visibility = View.VISIBLE
                    }
                    if (ai != null) {
                        val senses = ai.senses.joinToString("\n") { (pos, terms) ->
                            (if (pos.isNotBlank()) "$pos: " else "") + terms.joinToString(", ")
                        }
                        if (senses.isNotBlank()) {
                            sensesV.text = senses
                            sensesV.visibility = View.VISIBLE
                        }
                        if (ai.roots.isNotBlank()) {
                            rootsV.text = ai.roots
                            rootsV.visibility = View.VISIBLE
                        }
                    }
                    if (tr.isNotBlank()) {
                        translation = tr
                        trV.text = tr
                    } else {
                        // An error is shown, never saved as the meaning.
                        trV.setTextColor(Color.rgb(242, 118, 107))
                        trV.textSize = 13f
                        trV.text = err
                    }
                    if (rm.isNotBlank()) {
                        reading = rm
                        readV.text = rm
                        readV.visibility = View.VISIBLE
                    }
                    Words.find(word, lang)?.let {
                        if (it.translation.isBlank() && translation.isNotBlank()) Words.save(word, lang, reading, translation, it.known)
                    }
                }
            }
        } catch (_: java.util.concurrent.RejectedExecutionException) {
        }
    }

    // ------------------------------------------------------------------ recent lines

    private fun closeHistory() {
        historyView?.let { try { wm.removeView(it) } catch (_: Exception) {} }
        historyView = null
    }

    private fun openApp() {
        try {
            startActivity(android.content.Intent(this, MainActivity::class.java).addFlags(
                android.content.Intent.FLAG_ACTIVITY_NEW_TASK or
                    android.content.Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    android.content.Intent.FLAG_ACTIVITY_CLEAR_TOP
            ))
        } catch (e: Exception) {
            dlog("settings failed: ${e.message}")
        }
    }

    /**
     * The last lines, newest first. Tap any word for its card, play a line again, your
     * language under each. The way to Subtwin's settings and its off switch are here too.
     */
    private fun openHistory() {
        if (historyView != null) {
            closeHistory()
            return
        }
        val skin = skin()
        fun pill(label: String, action: () -> Unit) = Button(this).apply {
            text = label
            isAllCaps = false
            textSize = 14f
            setTextColor(Color.WHITE)
            background = GradientDrawable().apply { setColor(skin.line); cornerRadius = dp(22).toFloat() }
            minHeight = dp(44)
            minimumHeight = dp(44)
            minWidth = 0
            minimumWidth = 0
            setPadding(dp(14), 0, dp(14), 0)
            setOnClickListener { action() }
        }
        fun wrap() = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(44)).apply { marginEnd = dp(6) }

        val head = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        head.addView(TextView(this).apply {
            text = getString(R.string.lines_title)
            textSize = 16f
            setTextColor(Color.WHITE)
            typeface = Typeface.DEFAULT_BOLD
        }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        head.addView(pill(getString(R.string.card_close)) { closeHistory() }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(44)))
        val tools = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        // Apps read from the picture: set the read area by hand from here.
        if (fg != null && fg != YT) tools.addView(pill(getString(R.string.area_btn)) { openArea() }, wrap())
        tools.addView(pill(getString(R.string.panel_settings)) {
            closeHistory()
            openApp()
        }, wrap())
        tools.addView(pill(getString(R.string.panel_off)) {
            closeHistory()
            speaker.stop()
            prefs.enabled = false
            refresh()
            android.widget.Toast.makeText(this, getString(R.string.panel_off_done), android.widget.Toast.LENGTH_LONG).show()
        }, wrap())

        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        if (history.isEmpty()) {
            box.addView(TextView(this).apply {
                text = getString(R.string.lines_empty)
                setTextColor(Color.rgb(170, 164, 200))
                textSize = 14f
                setPadding(0, dp(8), 0, dp(8))
            })
        }
        for (r in history.toList()) {
            val toks = tokens(r.learn, r.learnLang)
            val sb = SpannableStringBuilder()
            for (t in toks) {
                val start = sb.length
                sb.append(t.text)
                if (t.isWord) {
                    sb.setSpan(object : android.text.style.ClickableSpan() {
                        override fun onClick(widget: View) = openCard(t, r.learn, r)
                        override fun updateDrawState(ds: android.text.TextPaint) {
                            ds.color = Color.WHITE
                            ds.isUnderlineText = false
                        }
                    }, start, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                }
            }
            val col = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
            col.addView(TextView(this).apply {
                text = sb
                textSize = 20f
                setTextColor(Color.WHITE)
                movementMethod = android.text.method.LinkMovementMethod.getInstance()
                highlightColor = Color.argb(80, 92, 200, 200)
            })
            if (r.mine.isNotBlank() && r.mine != r.learn) col.addView(TextView(this).apply {
                text = r.mine
                textSize = 15f
                setTextColor(Color.rgb(255, 209, 102))
                setPadding(0, dp(2), 0, 0)
            })
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(0, dp(8), 0, dp(8))
            }
            row.addView(col, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(8) })
            val say = Logic.speakable(r.learn)
            if (say.isNotEmpty()) row.addView(pill("\u25b6\ufe0e") { speaker.speak(say, r.learnLang, currentSpeed()) }.apply {
                contentDescription = getString(R.string.card_listen)
                setPadding(0, 0, 0, 0)
            }, LinearLayout.LayoutParams(dp(44), dp(44)))
            box.addView(row)
        }
        // The title and the buttons stay in place; only the lines scroll.
        val root = object : LinearLayout(this) {
            override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
                val maxH = ((screenBounds().height() - statusBar()) * 0.78f).toInt()
                super.onMeasure(widthMeasureSpec, MeasureSpec.makeMeasureSpec(maxH, MeasureSpec.AT_MOST))
            }

            override fun dispatchKeyEvent(e: KeyEvent): Boolean {
                if (e.keyCode == KeyEvent.KEYCODE_BACK) {
                    if (e.action == KeyEvent.ACTION_UP) closeHistory()
                    return true
                }
                return super.dispatchKeyEvent(e)
            }
        }.apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(12), dp(16), dp(12))
            background = GradientDrawable().apply {
                setColor(skin.surface)
                cornerRadius = dp(16).toFloat()
                setStroke(dp(1), skin.second)
            }
            addView(head)
            addView(android.widget.HorizontalScrollView(this@SubtwinService).apply { isHorizontalScrollBarEnabled = false; addView(tools) },
                LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8); bottomMargin = dp(4) })
            addView(ScrollView(this@SubtwinService).apply { addView(box) },
                LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
            isFocusableInTouchMode = true
        }
        root.setOnTouchListener { v, e ->
            // A tap outside closes the list, except on the word card opened from it.
            if (e.actionMasked == MotionEvent.ACTION_OUTSIDE && card == null) {
                closeHistory()
                v.performClick()
            }
            false
        }
        val dm = resources.displayMetrics
        val lp = WindowManager.LayoutParams(
            minOf((dm.widthPixels * 0.92).toInt(), dp(520)), WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT
        ).apply { gravity = Gravity.CENTER }
        try {
            wm.addView(root, lp)
            historyView = root
            root.requestFocus()
        } catch (e: Exception) {
            dlog("lines failed: ${e.message}")
        }
    }

    /** Known words lose their pinyin: redraw the current line after the card changes one. */
    private fun rerenderLine() {
        val r = lastLine ?: return
        if (current.isEmpty()) return
        render(r)
    }
}
