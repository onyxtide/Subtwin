package app.subtwin

import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.content.res.ColorStateList
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.accessibility.AccessibilityManager
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.Spinner
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import java.util.Locale
import java.util.concurrent.Executors

/** Settings: five tabs, drawn in code with the Subtwin palette. */
class MainActivity : Activity() {

    private lateinit var prefs: Prefs
    private lateinit var body: LinearLayout
    private lateinit var tabs: LinearLayout
    private lateinit var tabScroll: HorizontalScrollView
    private lateinit var scroller: ScrollView
    private var tab = 0
    /** onCreate has just drawn the page: onResume right after it need not. */
    private var built = false
    // The skin's colours (Settings > About > Look), read once per screen build.
    private var skin = Skins.ALL[0]
    private val bg get() = skin.bg
    private val card get() = skin.surface
    private val ink get() = skin.txt
    private val dim get() = skin.muted
    private val coral get() = skin.accent
    private val teal get() = skin.second
    private val gold = Color.rgb(255, 209, 102)
    private val line get() = skin.line
    private val io = Executors.newSingleThreadExecutor()
    private var testSpeaker: Speaker? = null
    private val wordsListener: () -> Unit = { runOnUiThread { if (tab == TAB_WORDS) refreshWords?.invoke() } }
    /** Draws the list again without touching the fields: a word being typed used to be lost. */
    private var refreshWords: (() -> Unit)? = null
    private var wordFilter = 0 // 0 all, 1 to study, 2 known
    private var wordsShown = 300
    /** Words tab: Select mode (tick several words), and the last removal that can be undone. */
    private var selecting = false
    private val selected: MutableSet<Words.Word> = java.util.Collections.newSetFromMap(java.util.IdentityHashMap())
    private var undoWords: List<Words.Word> = emptyList()
    private var undoUntil = 0L
    private var wordQuery = ""

    companion object {
        private const val REQ_CSV = 41
        private const val REQ_ANKI = 42
        private const val REQ_BACKUP = 43
        private const val REQ_RESTORE = 44
        private const val TAB_START = 0
        private const val TAB_LANGS = 1
        private const val TAB_TRANSLATE = 2
        private const val TAB_VOICE = 3
        private const val TAB_WORDS = 4
        private const val TAB_SUPPORT = 5
        private const val TAB_ABOUT = 6
        /** How many models or voices of a long list are shown before Show more. */
        private const val LIST_SHORT = 12
        private const val PLAY_PAGE = "https://play.google.com/store/apps/details?id=app.subtwin"
    }

    /**
     * Work away from the screen, with [done] back on it. Nothing happens once the screen is
     * closed: a tap in its last moment, or the answer of a slow server after it, could
     * close the app.
     */
    private fun <T> away(work: () -> T, done: (Result<T>) -> Unit) {
        try {
            io.execute {
                val r = runCatching(work)
                runOnUiThread { if (!isFinishing && !isDestroyed) done(r) }
            }
        } catch (_: java.util.concurrent.RejectedExecutionException) {
        }
    }

    private fun dp(v: Int) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Crash.install(this)
        prefs = Prefs(this)
        skin = Skins.get(prefs.uiSkin)
        Words.init(this)
        tab = savedInstanceState?.getInt("tab") ?: 0
        savedInstanceState?.getStringArrayList("open")?.let { openSections.clear(); openSections.addAll(it) }
        @Suppress("DEPRECATION")
        window.statusBarColor = bg
        @Suppress("DEPRECATION")
        window.navigationBarColor = bg
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(bg)
        }
        // Android 15 draws apps edge to edge: keep the header and the list clear of the bars.
        root.setOnApplyWindowInsetsListener { v, insets ->
            if (Build.VERSION.SDK_INT >= 30) {
                // The camera cutout too, so nothing sits under it when the phone is sideways.
                val b = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.ime() or WindowInsets.Type.displayCutout())
                v.setPadding(b.left, b.top, b.right, b.bottom)
            } else {
                @Suppress("DEPRECATION")
                v.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
            }
            insets
        }
        val head = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(20), dp(18), dp(20), dp(6))
        }
        head.addView(TextView(this).apply {
            text = getString(R.string.brand_sub)
            textSize = 26f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(coral)
        })
        head.addView(TextView(this).apply {
            text = getString(R.string.brand_twin)
            textSize = 26f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(teal)
        })
        head.addView(TextView(this).apply {
            text = "  " + getString(R.string.version_label, packageManager.getPackageInfo(packageName, 0).versionName)
            textSize = 12f
            setTextColor(dim)
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        // The Support tab is off the edge on most phones: its heart is always in sight.
        head.addView(android.widget.ImageView(this).apply {
            setImageDrawable(PixelHeart(coral, dp(22)))
            scaleType = android.widget.ImageView.ScaleType.CENTER
            contentDescription = getString(R.string.support_title)
            background = RippleDrawable(ColorStateList.valueOf(line), null, null)
            setOnClickListener { show(TAB_SUPPORT) }
        }, LinearLayout.LayoutParams(dp(44), dp(44)))
        root.addView(head)

        tabs = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(dp(12), 0, dp(12), 0)
        }
        tabScroll = HorizontalScrollView(this)
        root.addView(tabScroll.apply {
            isHorizontalScrollBarEnabled = false
            // A tab that runs past the edge fades out instead of looking cut off.
            isHorizontalFadingEdgeEnabled = true
            setFadingEdgeLength(dp(24))
            addView(tabs)
        })
        root.addView(View(this).apply { setBackgroundColor(line) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)))

        body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(8), dp(20), dp(40))
        }
        scroller = ScrollView(this).apply { addView(body) }
        root.addView(scroller, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(root)
        // The app is dark whatever the phone's theme: in light mode Android drew a dark
        // clock and battery on the dark header, where they could not be seen.
        // Only once the window has its content: before that, asking for the insets
        // controller crashes on Android 11 and newer (0.9.2 could not be opened).
        if (Build.VERSION.SDK_INT >= 30) {
            window.insetsController?.setSystemBarsAppearance(0,
                android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS)
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = window.decorView.systemUiVisibility and
                (View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or (if (Build.VERSION.SDK_INT >= 26) View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR else 0)).inv()
        }
        show(tab)
        built = true
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putInt("tab", tab)
        outState.putStringArrayList("open", ArrayList(openSections))
    }

    override fun onResume() {
        super.onResume()
        Words.listen(wordsListener)
        // Pair or voice may have changed from the panel while the app was in the background.
        // Not while a field is being filled in: a key is often copied from another app.
        if (built) built = false
        else if (tab == TAB_WORDS) refreshWords?.invoke()
        else if (tab != TAB_TRANSLATE && currentFocus !is EditText) show(tab, keepScroll = true)
    }

    override fun onPause() {
        Words.unlisten(wordsListener)
        SubtwinService.instance?.refresh()
        super.onPause()
    }

    override fun onDestroy() {
        testSpeaker?.shutdown()
        testSpeaker = null
        io.shutdownNow()
        super.onDestroy()
    }

    @Deprecated("Activity result for the CSV file picker")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        val uri = data?.data
        if (resultCode != RESULT_OK || uri == null) return
        if (requestCode == REQ_RESTORE) {
            away({
                val text = try {
                    contentResolver.openInputStream(uri)?.use { it.readBytes().toString(Charsets.UTF_8) }
                } catch (_: Exception) {
                    null
                }
                val added = if (text == null) -1 else Words.restore(text, prefs.pair.learn)
                // Settings too (the phone's own, or the ones the extension shares); never keys.
                if (added >= 0) try {
                    val o = org.json.JSONObject(text!!)
                    prefs.restoreSettings(o.optJSONObject("sync"), o.optJSONObject("android"))
                } catch (_: Exception) {
                }
                added
            }) { r ->
                val added = r.getOrDefault(-1)
                toast(if (added < 0) getString(R.string.backup_bad) else getString(R.string.backup_done, added))
                // A restored skin needs the screens drawn again.
                if (prefs.uiSkin != skin.id) recreate() else show(TAB_WORDS)
            }
            return
        }
        val version = try {
            packageManager.getPackageInfo(packageName, 0).versionName ?: ""
        } catch (_: Exception) {
            ""
        }
        val text = when (requestCode) {
            REQ_CSV -> Words.csv()
            REQ_ANKI -> Words.anki()
            REQ_BACKUP -> Words.backupJson(version, prefs.pair.mine, prefs.extensionSettings(), prefs.phoneSettings())
            else -> return
        }
        away({ contentResolver.openOutputStream(uri, "wt")?.use { it.write(text.toByteArray()) } != null }) {
            toast(getString(if (it.getOrDefault(false)) R.string.words_exported else R.string.words_export_failed))
        }
    }

    /** Shows a dialog in the skin's colours; Android's own is grey. */
    private fun dress(d: AlertDialog) {
        d.show()
        d.window?.setBackgroundDrawable(android.graphics.drawable.InsetDrawable(
            GradientDrawable().apply { setColor(card); cornerRadius = dp(20).toFloat(); setStroke(dp(1), line) }, dp(16)))
        for (w in listOf(AlertDialog.BUTTON_POSITIVE, AlertDialog.BUTTON_NEGATIVE)) d.getButton(w)?.apply { setTextColor(coral); isAllCaps = false }
    }

    /** Asks where to save a file of [type] named [name], then [onActivityResult] writes it. */
    private fun saveAs(type: String, name: String, req: Int) {
        @Suppress("DEPRECATION")
        try {
            startActivityForResult(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                this.type = type
                putExtra(Intent.EXTRA_TITLE, name)
            }, req)
        } catch (_: ActivityNotFoundException) {
            toast(getString(R.string.no_app))
        }
    }

    private fun toast(s: String) = Toast.makeText(this, s, Toast.LENGTH_SHORT).show()

    private fun open(i: Intent) {
        try {
            startActivity(i)
        } catch (_: ActivityNotFoundException) {
            toast(getString(R.string.no_app))
        } catch (_: SecurityException) {
            toast(getString(R.string.no_app))
        }
    }

    private fun buildTabs() {
        tabs.removeAllViews()
        val names = listOf(R.string.tab_start, R.string.tab_langs, R.string.tab_translate, R.string.tab_voice, R.string.tab_words, R.string.tab_support, R.string.tab_about)
        names.forEachIndexed { i, res ->
            val active = i == tab
            val col = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(8), dp(10), dp(8), 0)
                setOnClickListener { show(i) }
                background = RippleDrawable(ColorStateList.valueOf(line), null, null)
            }
            col.addView(TextView(this).apply {
                text = getString(res)
                textSize = 15f
                setTextColor(if (active) ink else dim)
                if (active) typeface = Typeface.DEFAULT_BOLD
                setPadding(dp(4), 0, dp(4), dp(8))
                if (i == TAB_SUPPORT) {
                    setCompoundDrawablesRelativeWithIntrinsicBounds(PixelHeart(coral, dp(15)), null, null, null)
                    compoundDrawablePadding = dp(6)
                }
            })
            col.addView(View(this).apply { setBackgroundColor(if (active) coral else Color.TRANSPARENT) },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(3)))
            tabs.addView(col)
        }
        // The open tab in view, when the seven do not fit across the screen.
        tabScroll.post {
            val v = tabs.getChildAt(tab) ?: return@post
            if (v.left < tabScroll.scrollX || v.right > tabScroll.scrollX + tabScroll.width) {
                tabScroll.smoothScrollTo(maxOf(0, v.left - dp(24)), 0)
            }
        }
    }

    private fun show(i: Int, keepScroll: Boolean = false) {
        val y = if (keepScroll && i == tab) scroller.scrollY else 0
        tab = i
        buildTabs()
        body.removeAllViews()
        previews.clear()
        refreshWords = null
        when (i) {
            TAB_START -> startTab()
            TAB_LANGS -> langsTab()
            TAB_TRANSLATE -> translateTab()
            TAB_VOICE -> voiceTab()
            TAB_WORDS -> wordsTab()
            TAB_SUPPORT -> supportTab()
            TAB_ABOUT -> aboutTab()
        }
        scroller.post { scroller.scrollTo(0, y) }
        SubtwinService.instance?.refresh()
    }

    // ---------------------------------------------------------------- helpers

    /** Everything [build] adds goes into [box] instead of the page itself. */
    private fun inside(box: LinearLayout, build: () -> Unit) {
        val page = body
        body = box
        try {
            build()
        } finally {
            body = page
        }
    }

    /** Sections that are open. The first one is, so the page does not look empty. */
    private val openSections = hashSetOf("show")

    /** A title that opens and closes what is under it: the settings page was one endless list. */
    private fun section(id: String, title: String, build: () -> Unit) {
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(0, 0, 0, dp(10)) }
        val arrow = TextView(this).apply { textSize = 18f; setTextColor(teal); importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO }
        val head = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(54)
            background = RippleDrawable(ColorStateList.valueOf(line), null, android.graphics.drawable.ColorDrawable(Color.WHITE))
            addView(TextView(this@MainActivity).apply { text = title; textSize = 17f; setTextColor(ink) }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            addView(arrow)
        }
        fun paint() {
            val open = id in openSections
            arrow.text = if (open) "\u2212" else "+"
            box.visibility = if (open) View.VISIBLE else View.GONE
            // Built when it is first opened.
            if (open && box.childCount == 0) inside(box, build)
            head.contentDescription = "$title, ${arrow.text}"
        }
        head.setOnClickListener {
            if (!openSections.remove(id)) openSections.add(id)
            paint()
        }
        divider()
        body.addView(head)
        body.addView(box)
        paint()
    }

    /** A slider with its name and value, from [min] to [max] in steps of [step]. */
    private fun slider(name: String, min: Int, max: Int, step: Int, value: Int, label: (Int) -> String, set: (Int) -> Unit) {
        val head = para("$name: ${label(value)}", ink, 15f)
        val bar = styled(SeekBar(this))
        fun use(p: Int) {
            val v = min + p * step
            set(v)
            head.text = "$name: ${label(v)}"
            changed()
        }
        // One step at a time: hard to hit with a finger on the slider itself.
        fun stepButton(sign: String, by: Int) = TextView(this).apply {
            text = sign
            textSize = 22f
            gravity = Gravity.CENTER
            setTextColor(teal)
            contentDescription = "$name $sign"
            background = RippleDrawable(ColorStateList.valueOf(line), null, android.graphics.drawable.ColorDrawable(Color.WHITE))
            setOnClickListener {
                val p = (bar.progress + by).coerceIn(0, bar.max)
                if (p != bar.progress) {
                    val at = IntArray(2)
                    getLocationOnScreen(at)
                    val y = at[1]
                    bar.progress = p
                    use(p)
                    // The preview above grows with the text and pushed the button away from under
                    // the finger, so the page moves along with it.
                    viewTreeObserver.addOnPreDrawListener(object : android.view.ViewTreeObserver.OnPreDrawListener {
                        override fun onPreDraw(): Boolean {
                            viewTreeObserver.removeOnPreDrawListener(this)
                            getLocationOnScreen(at)
                            if (at[1] != y) scroller.scrollBy(0, at[1] - y)
                            return true
                        }
                    })
                }
            }
        }
        bar.apply {
            this.max = (max - min) / step
            progress = (value - min) / step
            contentDescription = name
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(s: SeekBar?, p: Int, user: Boolean) {
                    if (user) use(p)
                }
                override fun onStartTrackingTouch(s: SeekBar?) {}
                override fun onStopTrackingTouch(s: SeekBar?) {}
            })
        }
        body.addView(LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(stepButton("\u2212", -1), LinearLayout.LayoutParams(dp(48), dp(48)))
            addView(bar, LinearLayout.LayoutParams(0, dp(48), 1f))
            addView(stepButton("+", 1), LinearLayout.LayoutParams(dp(48), dp(48)))
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48)))
    }

    /** A field that opens a searchable list of all languages: 85 are too many for a plain menu. */
    private fun langButton(code: String, onPick: (String) -> Unit) {
        lateinit var b: Button
        b = addButton(Langs.label(code) + "  \u25be") {
            val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(20), dp(12), dp(20), 0) }
            val list = android.widget.ListView(this)
            val shown = ArrayList(Langs.ALL)
            val ad = object : ArrayAdapter<Langs.Lang>(this, android.R.layout.simple_list_item_1, shown) {
                override fun getView(position: Int, convertView: View?, parent: ViewGroup): View =
                    (super.getView(position, convertView, parent) as TextView).apply { text = Langs.label(shown[position].code); setTextColor(ink); textSize = 16f }
            }
            list.adapter = ad
            inside(box) {
                field(getString(R.string.words_search), "", plain = true) { q ->
                    val k = q.trim().lowercase()
                    shown.clear()
                    shown.addAll(Langs.ALL.filter { k.isEmpty() || it.native.lowercase().contains(k) || it.en.lowercase().contains(k) || it.code.lowercase() == k })
                    ad.notifyDataSetChanged()
                }
            }
            box.addView(list, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(360), 1f))
            val dlg = AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert).setView(box).setNegativeButton(R.string.cancel, null).create()
            list.setOnItemClickListener { _, _, i, _ ->
                shown.getOrNull(i)?.let { l ->
                    onPick(l.code)
                    b.text = Langs.label(l.code) + "  \u25be"
                }
                dlg.dismiss()
            }
            dress(dlg)
        }
    }

    private fun heading(s: String) = body.addView(TextView(this).apply {
        text = s
        textSize = 13f
        isAllCaps = true
        letterSpacing = 0.08f
        setTextColor(teal)
        setPadding(0, dp(22), 0, dp(6))
    })

    private fun para(s: String, color: Int = dim, size: Float = 14f, parent: LinearLayout = body) = TextView(this).apply {
        text = s
        textSize = size
        setTextColor(color)
        setLineSpacing(0f, 1.15f)
        setPadding(0, dp(4), 0, dp(4))
    }.also { parent.addView(it) }

    private fun divider() = body.addView(View(this).apply { setBackgroundColor(line) },
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)).apply { topMargin = dp(10) })

    private fun button(s: String, primary: Boolean = false, onClick: () -> Unit) = Button(this).apply {
        text = s
        isAllCaps = false
        textSize = 14f
        setTextColor(if (primary) bg else ink)
        val shape = GradientDrawable().apply {
            cornerRadius = dp(22).toFloat()
            if (primary) setColor(coral) else { setColor(Color.TRANSPARENT); setStroke(dp(1), line) }
        }
        background = RippleDrawable(ColorStateList.valueOf(if (primary) Color.WHITE else line), shape, null)
        setPadding(dp(18), 0, dp(18), 0)
        minimumHeight = dp(44)
        minHeight = dp(44)
        setOnClickListener { onClick() }
    }

    private fun addButton(s: String, primary: Boolean = false, onClick: () -> Unit) =
        button(s, primary, onClick).also {
            body.addView(it, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)).apply { topMargin = dp(8) })
        }

    private fun switch(label: String, value: Boolean, onChange: (Boolean) -> Unit) = body.addView(Switch(this).apply {
        text = label
        textSize = 15f
        setTextColor(ink)
        isChecked = value
        setPadding(0, dp(10), 0, dp(10))
        // Explicit colours: on Samsung One UI the device theme drew a switch that is ON
        // almost black, invisible on this dark background, while OFF looked lit.
        val states = arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf())
        thumbTintList = ColorStateList(states, intArrayOf(coral, skin.muted))
        trackTintList = ColorStateList(states, intArrayOf(Color.argb(136, Color.red(coral), Color.green(coral), Color.blue(coral)), skin.lineHi))
        setOnCheckedChangeListener { _, b -> onChange(b); changed() }
    })

    /** The app's own colours on a slider, not the phone theme's blue. */
    private fun styled(sb: SeekBar): SeekBar = sb.apply {
        progressTintList = ColorStateList.valueOf(teal)
        thumbTintList = ColorStateList.valueOf(coral)
        progressBackgroundTintList = ColorStateList.valueOf(skin.lineHi)
    }

    /** A provider's name in the app's language, for the ones whose name is a description. */
    private fun provLabel(id: String, name: String): String = when (id) {
        "google" -> getString(R.string.prov_google)
        "device" -> getString(R.string.prov_device)
        "custom", "custom-speech" -> getString(R.string.prov_custom)
        "phone" -> getString(R.string.tts_phone)
        else -> name
    }



    /** A text field. [plain]: words and names (the language's own keyboard), not an address or a key. */
    private fun field(label: String, value: String, hint: String = "", secret: Boolean = false, plain: Boolean = false, onChange: (String) -> Unit): EditText {
        body.addView(TextView(this).apply {
            text = label
            textSize = 13f
            setTextColor(dim)
            setPadding(0, dp(10), 0, 0)
        })
        val e = EditText(this).apply {
            setText(value)
            this.hint = hint
            setHintTextColor(skin.muted2)
            setTextColor(ink)
            textSize = 15f
            isSingleLine = true
            inputType = when {
                secret -> InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
                plain -> InputType.TYPE_CLASS_TEXT
                else -> InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            }
            imeOptions = android.view.inputmethod.EditorInfo.IME_ACTION_DONE
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
                override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
                override fun afterTextChanged(s: Editable?) = onChange(s?.toString() ?: "")
            })
        }
        body.addView(e)
        return e
    }

    private fun spinner(labels: List<String>, selected: Int, onPick: (Int) -> Unit): Spinner {
        val sp = Spinner(this)
        val ad = object : ArrayAdapter<String>(this, android.R.layout.simple_spinner_item, labels) {
            override fun getView(position: Int, convertView: View?, parent: ViewGroup): View =
                (super.getView(position, convertView, parent) as TextView).apply { setTextColor(ink); textSize = 15f }

            override fun getDropDownView(position: Int, convertView: View?, parent: ViewGroup): View =
                (super.getDropDownView(position, convertView, parent) as TextView).apply {
                    setTextColor(ink)
                    setBackgroundColor(card)
                    textSize = 15f
                }
        }
        ad.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        sp.adapter = ad
        sp.setPopupBackgroundDrawable(GradientDrawable().apply { setColor(card) })
        sp.setSelection(selected.coerceIn(0, labels.size - 1), false)
        sp.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            // Only a real change counts: Android also reports the first position, but not always.
            var last = sp.selectedItemPosition
            override fun onItemSelected(p: AdapterView<*>?, v: View?, pos: Int, id: Long) {
                if (pos == last) return
                last = pos
                onPick(pos)
            }
            override fun onNothingSelected(p: AdapterView<*>?) {}
        }
        body.addView(sp)
        return sp
    }

    private fun groupName(t: Providers.Tier) = getString(
        when (t) {
            Providers.Tier.FREE -> R.string.group_free
            Providers.Tier.GLOBAL -> R.string.group_global
            Providers.Tier.CHINA -> R.string.group_china
        }
    )

    private fun serviceOn(): Boolean {
        val am = getSystemService(ACCESSIBILITY_SERVICE) as AccessibilityManager
        return SubtwinService.instance != null ||
            am.getEnabledAccessibilityServiceList(-1).any { it.resolveInfo.serviceInfo.packageName == packageName }
    }

    private fun speaker(): Speaker = testSpeaker ?: Speaker(this, prefs).also { testSpeaker = it }

    // ---------------------------------------------------------------- tabs

    private fun startTab() {
        val on = serviceOn()
        // What Subtwin is doing right now, in one card with its switch.
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(12), dp(16), dp(12))
            background = GradientDrawable().apply { setColor(card); cornerRadius = dp(16).toFloat(); setStroke(dp(1), line) }
        }
        body.addView(box, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(14); bottomMargin = dp(8) })
        inside(box) {
            val status = para("", ink, 17f)
            fun paint() {
                val live = on && prefs.enabled
                status.text = getString(if (!on) R.string.status_off else if (live) R.string.status_on else R.string.status_paused)
                status.setTextColor(if (live) teal else coral)
            }
            paint()
            if (!on) {
                addButton(getString(R.string.open_accessibility), true) { showAccessibilityDisclosure() }
                // "Restricted settings" for apps not from a store came with Android 13.
                if (Build.VERSION.SDK_INT >= 33 && !installedFromPlay()) {
                    para(getString(R.string.restricted_hint))
                    addButton(getString(R.string.open_app_info)) {
                        open(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
                    }
                }
            } else {
                switch(getString(R.string.sw_enabled), prefs.enabled) {
                    prefs.enabled = it
                    paint()
                    SubtwinTile.sync(this)
                }
            }
        }
        if (Build.VERSION.SDK_INT < 30) para(getString(R.string.old_android), coral)
        para(getString(R.string.how_to))
        if (Build.VERSION.SDK_INT >= 33) addButton(getString(R.string.tile_add)) { addTile() }
        section("show", getString(R.string.sec_show)) {
            preview()
            switch(getString(R.string.sw_learn), prefs.showLearn) { prefs.showLearn = it }
            switch(getString(R.string.sw_mine), prefs.showMine) { prefs.showMine = it }
            switch(getString(R.string.sw_reading), prefs.showReading) { prefs.showReading = it }
            switch(getString(R.string.sw_reading_unknown), prefs.readingUnknownOnly) { prefs.readingUnknownOnly = it }
            switch(getString(R.string.sw_recall), prefs.blurNative) { prefs.blurNative = it }
            switch(getString(R.string.sw_chips_auto), prefs.chipsAuto) { prefs.chipsAuto = it }
            para(getString(R.string.hold_title), ink, 15f)
            val holds = listOf(0, 2000, 5000, -1)
            spinner(holds.map { if (it == 0) getString(R.string.tone_off) else if (it < 0) getString(R.string.hold_next) else getString(R.string.secs_value, it / 1000) },
                holds.indexOf(prefs.holdMs).takeIf { it >= 0 } ?: 1) { prefs.holdMs = holds[it] }
            switch(getString(R.string.sw_card_pause), prefs.cardPause) { prefs.cardPause = it }
            switch(getString(R.string.sw_shadow_pause), prefs.shadowPause) { prefs.shadowPause = it }
            para(getString(R.string.pause_hint), dim, 12f)
            para(getString(R.string.copy_hint), dim, 12f)
            para(getString(R.string.phrase_hint), dim, 12f)
        }
        section("style", getString(R.string.style_title)) { lineStyle() }
        section("place", getString(R.string.sec_place)) {
            preview()
            slider(getString(R.string.text_size), 12, 40, 1, prefs.textSize, { getString(R.string.text_size_value, it) }) { prefs.textSize = it }
            slider(getString(R.string.panel_width), 40, 100, 5, prefs.panelWidth, { getString(R.string.percent_value, it) }) { prefs.panelWidth = it }
            slider(getString(R.string.bg_opacity), 0, 100, 5, prefs.bgOpacity, { getString(R.string.percent_value, it) }) { prefs.bgOpacity = it }
            addButton(getString(R.string.reset_position)) {
                prefs.resetOverlayY()
                changed()
                toast(getString(R.string.reset_position_done))
            }
        }
        section("apps", getString(R.string.apps_title)) {
            para(getString(R.string.apps_hint))
            // One switch per app (bilibili has three packages, one switch).
            Apps.VIDEO.entries.groupBy({ it.value }, { it.key }).forEach { (name, pkgs) ->
                switch(name, pkgs.none { it in prefs.appOff }) { on ->
                    prefs.appOff = if (on) prefs.appOff - pkgs.toSet() else prefs.appOff + pkgs
                }
            }
            heading(getString(R.string.social_title))
            para(getString(R.string.social_hint))
            for ((pkg, name) in Apps.SOCIAL) switch(name, pkg in prefs.socialOn) { on ->
                prefs.socialOn = if (on) prefs.socialOn + pkg else prefs.socialOn - pkg
            }
        }
        section("ocr", getString(R.string.ocr_title)) { ocrOptions() }
        section("diag", getString(R.string.diag_title)) {
            switch(getString(R.string.sw_diag), prefs.diag) { prefs.diag = it }
            para(getString(R.string.diag_hint))
            addButton(getString(R.string.share_diag)) {
                val crash = Crash.last(this)
                val text = SubtwinService.diagnostics().ifBlank { getString(R.string.diag_empty) } +
                    if (crash.isNotBlank()) "\n\nLast crash: $crash" else ""
                open(Intent.createChooser(Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    putExtra(Intent.EXTRA_SUBJECT, "Subtwin diagnostics")
                    putExtra(Intent.EXTRA_TEXT, "Subtwin ${packageManager.getPackageInfo(packageName, 0).versionName}, " +
                        "Android ${Build.VERSION.SDK_INT}, ${Build.MANUFACTURER} ${Build.MODEL}\n\n$text")
                }, getString(R.string.share_diag)))
            }
        }
    }

    /** Android 13+: asks to put the Subtwin button into the quick settings. */
    @androidx.annotation.RequiresApi(33)
    private fun addTile() {
        try {
            getSystemService(android.app.StatusBarManager::class.java).requestAddTileService(
                android.content.ComponentName(this, SubtwinTile::class.java), getString(R.string.app_name),
                android.graphics.drawable.Icon.createWithResource(this, R.drawable.ic_tile), mainExecutor) {}
        } catch (_: Exception) {
            toast(getString(R.string.no_app))
        }
    }

    // A panel with a sample line, drawn by the same code as the one over the video.
    private val previews = ArrayList<OverlayView>()

    private fun preview() {
        val o = OverlayView(this, prefs, preview = true)
        val frame = android.widget.FrameLayout(this).apply {
            // Something like a video behind it, so colours, outline and background can be judged.
            background = GradientDrawable(GradientDrawable.Orientation.TL_BR,
                intArrayOf(Color.rgb(62, 92, 118), Color.rgb(176, 140, 104), Color.rgb(48, 62, 54))).apply { cornerRadius = dp(12).toFloat() }
            setPadding(dp(8), dp(14), dp(8), dp(14))
            clipToOutline = true
        }
        frame.addView(o, android.widget.FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
        body.addView(frame, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(6); bottomMargin = dp(6) })
        o.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        o.voiceOnLabel = getString(R.string.chip_voice_on)
        o.voiceOffLabel = getString(R.string.chip_voice_off)
        o.linesLabel = getString(R.string.chip_lines)
        o.tapToShowLabel = getString(R.string.tap_to_show)
        previews.add(o)
        syncPreview(o)
    }

    private fun syncPreview(o: OverlayView) {
        val pair = prefs.pair
        o.pairLabel = "${pair.learn.substringBefore('-').uppercase()} > ${pair.mine.substringBefore('-').uppercase()}"
        o.voiceOn = prefs.ttsOn
        o.mineHidden = prefs.blurNative
        o.mineText = if (prefs.showMine) Sample.line(pair.mine) else ""
        o.showReadingFor = { t -> prefs.showReading && (!prefs.readingUnknownOnly || !Words.isKnown(t.text, pair.learn)) }
        if (!prefs.showLearn && prefs.showMine) o.learnTokens = emptyList()
        else if (o.learnTokens.isEmpty()) away({ Sample.tokens(this, pair.learn) }) { r ->
            if (prefs.showLearn || !prefs.showMine) r.onSuccess {
                o.learnTokens = it
                o.requestLayout()
                o.invalidate()
            }
        }
        o.requestLayout()
        o.invalidate()
    }

    /** A setting changed: the previews here and the panel over the video. */
    private fun changed() {
        previews.forEach { syncPreview(it) }
        SubtwinService.instance?.refresh()
    }

    /** The extension's Line style: presets, colours, outline, order and font. */
    private fun lineStyle() {
        preview()
        val presets = listOf("default", "cinema", "contrast", "warm")
        val presetNames = listOf(R.string.style_default, R.string.style_cinema, R.string.style_contrast, R.string.style_warm).map { getString(it) }
        val cur = presets.indexOf(prefs.stylePreset)
        spinner(presetNames + if (cur < 0) listOf(getString(R.string.style_custom)) else emptyList(), if (cur < 0) presets.size else cur) { i ->
            if (i < presets.size && presets[i] != prefs.stylePreset) {
                prefs.applyPreset(presets[i])
                show(TAB_START, keepScroll = true)
            }
        }
        // A short palette: the extension's preset colours and a few more that read well on video.
        val colours = listOf(
            0xFFFFFFFF.toInt() to R.string.col_white, 0xFFFFD166.toInt() to R.string.col_gold, 0xFFFFE98A.toInt() to R.string.col_pale_yellow,
            0xFFFFFF00.toInt() to R.string.col_yellow, 0xFFFFC857.toInt() to R.string.col_amber, 0xFF5CC8C8.toInt() to R.string.col_teal,
            0xFF8FE388.toInt() to R.string.col_green, 0xFFF2766B.toInt() to R.string.col_coral, 0xFFB9B3D6.toInt() to R.string.col_lilac,
            0xFFF3ECE4.toInt() to R.string.col_cream,
        )
        fun colourPicker(label: Int, value: Int, set: (Int) -> Unit) {
            para(getString(label))
            val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            for ((col, name) in colours) row.addView(android.widget.FrameLayout(this).apply {
                contentDescription = getString(name)
                isSelected = col == value
                val dot = View(this@MainActivity).apply {
                    background = GradientDrawable().apply {
                        shape = GradientDrawable.OVAL
                        setColor(col)
                    }
                }
                addView(dot, android.widget.FrameLayout.LayoutParams(dp(28), dp(28), Gravity.CENTER))
                // The one in use has a ring.
                if (col == value) background = android.graphics.drawable.InsetDrawable(GradientDrawable().apply {
                    shape = GradientDrawable.OVAL
                    setStroke(dp(2), coral)
                }, dp(4))
                setOnClickListener {
                    set(col)
                    prefs.stylePreset = "custom"
                    show(TAB_START, keepScroll = true)
                }
            }, LinearLayout.LayoutParams(dp(46), dp(46)))
            body.addView(HorizontalScrollView(this).apply { isHorizontalScrollBarEnabled = false; addView(row) })
        }
        colourPicker(R.string.style_learn_colour, prefs.learnColor) { prefs.learnColor = it }
        colourPicker(R.string.style_mine_colour, prefs.mineColor) { prefs.mineColor = it }
        switch(getString(R.string.sw_outline), prefs.outline) {
            prefs.outline = it
            if (prefs.stylePreset != "custom") {
                prefs.stylePreset = "custom"
                show(TAB_START, keepScroll = true)
            }
        }
        switch(getString(R.string.sw_mine_top), prefs.mineOnTop) { prefs.mineOnTop = it }
        para(getString(R.string.font_label))
        val fonts = listOf("", "sans-serif", "sans-serif-condensed", "serif", "monospace", "casual", "cursive")
        val fontNames = listOf(R.string.font_default, R.string.font_sans, R.string.font_condensed, R.string.font_serif,
            R.string.font_mono, R.string.font_casual, R.string.font_cursive).map { getString(it) }
        spinner(fontNames, fonts.indexOf(prefs.font).coerceAtLeast(0)) { i ->
            prefs.font = fonts[i]
            changed()
        }
        para(getString(R.string.tone_colors))
        val tones = listOf("off", "pinyin", "both")
        spinner(
            listOf(getString(R.string.tone_off), getString(R.string.tone_pinyin), getString(R.string.tone_both)),
            tones.indexOf(prefs.toneColors).coerceAtLeast(0)
        ) {
            prefs.toneColors = tones[it]
            changed()
        }
    }

    private fun link(label: String, url: String) = addButton(label) { open(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }

    private fun aboutTab() {
        val version = try { packageManager.getPackageInfo(packageName, 0).versionName ?: "" } catch (_: Exception) { "" }
        para(getString(R.string.version_label, version), ink, 16f)
        heading(getString(R.string.skin_title))
        spinner(Skins.ALL.map { it.name.ifBlank { getString(R.string.skin_default) } }, Skins.ALL.indexOf(skin).coerceAtLeast(0)) {
            val id = Skins.ALL[it].id
            if (id != prefs.uiSkin) {
                prefs.uiSkin = id
                recreate()
            }
        }
        para(getString(R.string.about_privacy))
        link(getString(R.string.about_site), "https://subtwin.stream")
        link(getString(R.string.about_privacy_link), "https://subtwin.stream/privacy")
        link(getString(R.string.about_extension), "https://chromewebstore.google.com/detail/subtwin-dual-subtitles-fo/pbgldknkmfeajmkpiciobbjaokcieamd")
        link(getString(R.string.about_source), "https://github.com/onyxtide/Subtwin")
        heading(getString(R.string.about_feedback_title))
        para(getString(R.string.about_feedback))
        addButton(getString(R.string.about_feedback_btn)) {
            open(Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:bugs@subtwin.stream")).apply {
                putExtra(Intent.EXTRA_SUBJECT, "Subtwin Android $version")
                putExtra(Intent.EXTRA_TEXT, "\n\n---\nSubtwin $version, Android ${Build.VERSION.SDK_INT}, ${Build.MANUFACTURER} ${Build.MODEL}")
            })
        }
        heading(getString(R.string.about_credits_title))
        para(getString(R.string.about_credits), dim, 12f)
        para(getString(R.string.about_credits2), dim, 12f)
    }

    /**
     * The Support tab. Google Play allows no payment links of an app's own, so the build for
     * it asks for a rating or a share; the build from the website has Ko-fi and PayPal.
     */
    private fun supportTab() {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(20), dp(24), dp(20), dp(20))
            background = GradientDrawable().apply { setColor(card); cornerRadius = dp(16).toFloat(); setStroke(dp(1), line) }
        }
        body.addView(box, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(14) })
        box.addView(android.widget.ImageView(this).apply {
            setImageDrawable(PixelHeart(coral, dp(72)))
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        })
        para(getString(R.string.support_title), ink, 22f, box).apply {
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            setPadding(0, dp(14), 0, dp(4))
        }
        para(getString(if (BuildConfig.SHOW_SUPPORT_LINKS) R.string.support_body else R.string.support_body_play), ink, 15f, box).gravity = Gravity.CENTER
        fun wide(label: String, primary: Boolean, onClick: () -> Unit) = box.addView(button(label, primary, onClick),
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48)).apply { topMargin = dp(12) })
        if (BuildConfig.SHOW_SUPPORT_LINKS) {
            wide("Ko-fi", true) { open(Intent(Intent.ACTION_VIEW, Uri.parse("https://ko-fi.com/mariokade"))) }
            wide("PayPal", true) { open(Intent(Intent.ACTION_VIEW, Uri.parse("https://www.paypal.com/donate/?hosted_button_id=WET87U6YLULZG"))) }
        } else {
            wide(getString(R.string.support_rate), true) {
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=app.subtwin")).setPackage("com.android.vending"))
                } catch (_: ActivityNotFoundException) {
                    open(Intent(Intent.ACTION_VIEW, Uri.parse(PLAY_PAGE)))
                }
            }
        }
        wide(getString(R.string.support_share), false) {
            open(Intent.createChooser(Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, getString(R.string.support_share_text, if (BuildConfig.SHOW_SUPPORT_LINKS) "https://subtwin.stream" else PLAY_PAGE))
            }, getString(R.string.support_share)))
        }
    }

    /** True when installed through Google Play, where Android 13 restricted-settings prompts do not apply. */
    private fun installedFromPlay(): Boolean = if (Build.VERSION.SDK_INT >= 30) {
        runCatching { packageManager.getInstallSourceInfo(packageName).installingPackageName }.getOrNull() == "com.android.vending"
    } else {
        false
    }

    /** Prominent in-app disclosure before sending the user to Accessibility settings (Play policy). */
    private fun showAccessibilityDisclosure() {
        val d = AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
            .setTitle(R.string.disclosure_title)
            .setMessage(R.string.disclosure_body)
            .setPositiveButton(R.string.disclosure_agree) { _, _ -> open(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
            .setNegativeButton(R.string.disclosure_decline, null)
            .create()
        dress(d)
    }

    private fun langsTab() {
        heading(getString(R.string.pairs_title))
        para(getString(R.string.pairs_hint))
        switch(getString(R.string.sw_pair_auto), prefs.pairAuto) { prefs.pairAuto = it }
        switch(getString(R.string.sw_third), prefs.thirdNative) { prefs.thirdNative = it }
        para(getString(R.string.third_hint), dim, 12f)
        val pairs = prefs.pairs
        pairs.forEachIndexed { i, p ->
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(0, dp(8), 0, dp(8))
            }
            row.addView(TextView(this).apply {
                text = getString(R.string.pair_row, Langs.label(p.learn), Langs.label(p.mine))
                textSize = 15f
                setTextColor(if (i == prefs.activePair) gold else ink)
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            if (i == prefs.activePair) {
                row.addView(TextView(this).apply { text = getString(R.string.pair_active); setTextColor(gold); textSize = 13f })
            } else {
                row.addView(button(getString(R.string.pair_use)) { prefs.activePair = i; show(TAB_LANGS) },
                    LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)))
            }
            if (pairs.size > 1) {
                row.addView(button(getString(R.string.remove)) {
                    val active = prefs.activePair
                    val l = prefs.pairs.toMutableList()
                    l.removeAt(i)
                    prefs.pairs = l
                    // Keep the pair in use selected.
                    prefs.activePair = when {
                        i < active -> active - 1
                        i == active -> 0
                        else -> active
                    }
                    show(TAB_LANGS)
                }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)).apply { marginStart = dp(6) })
            }
            body.addView(row)
            divider()
        }
        heading(getString(R.string.pair_add))
        val device = Locale.getDefault().language
        var mine = Langs.get(device)?.code ?: "en"
        var learn = if (Langs.same(device, "en")) "es" else "en"
        para(getString(R.string.pair_learn))
        langButton(learn) { learn = it }
        para(getString(R.string.pair_mine))
        langButton(mine) { mine = it }
        addButton(getString(R.string.pair_add), true) {
            val np = Prefs.Pair(learn, mine)
            when {
                Langs.same(np.learn, np.mine) -> toast(getString(R.string.pair_same))
                prefs.pairs.any { it == np } -> toast(getString(R.string.pair_exists))
                else -> {
                    prefs.pairs = prefs.pairs + np
                    show(TAB_LANGS)
                }
            }
        }
    }

    /** Key, server, model (with Load models) and voice for one provider. */
    private fun providerBlock(
        id: String, kind: String, needsKey: Boolean, editableBase: Boolean, defaultBase: String, defaultModel: String,
        keyUrl: String, models: List<String> = emptyList(), voice: String? = null,
        sites: List<Providers.Site> = emptyList(), modelNote: String = "", tr: Providers.Tr? = null,
        voices: List<String> = emptyList(), regionField: Boolean = false, hasModel: Boolean = true,
    ): EditText? {
        var voiceField: EditText? = null
        val llm = kind == "llm" || kind == "openai-speech"
        var serverField: EditText? = null
        if (sites.isNotEmpty()) {
            para(getString(R.string.site_pick))
            val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            for (s in sites) {
                row.addView(button(s.label) {
                    prefs.setBaseUrl(id, s.baseUrl)
                    serverField?.setText(s.baseUrl)
                }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)).apply { marginEnd = dp(8) })
            }
            body.addView(row)
        }
        if (editableBase || llm) {
            serverField = field(
                if (editableBase) getString(R.string.server) else getString(R.string.server_optional),
                prefs.baseUrl(id), defaultBase.ifBlank { "http://" }
            ) { prefs.setBaseUrl(id, it) }
        }
        if (regionField) field(getString(R.string.azure_region), prefs.baseUrl(id), "westeurope") { prefs.setBaseUrl(id, it) }
        if (needsKey || editableBase) {
            // One key for the two services of a company: said in the empty field.
            val twin = prefs.keyFrom(id)?.let { t -> Providers.name(t) }
            field(getString(R.string.api_key), prefs.key(id),
                if (twin != null) getString(R.string.key_shared, twin) else if (needsKey) "" else getString(R.string.optional), secret = true) { prefs.setKey(id, it) }
        }
        if (kind != "deepl" && hasModel) {
            val modelHint = if (defaultModel.isNotBlank()) getString(R.string.default_value, defaultModel) else ""
            val modelField = field(getString(R.string.model), prefs.model(id), modelHint) { prefs.setModel(id, it) }
            if (modelNote.isNotBlank()) para(modelNote, dim, 12f)
            if (models.size > 1) para(models.joinToString("  ·  "), dim, 12f)
            if (tr != null && kind == "llm") {
                loadedList("models", id, R.string.load_models, R.string.tap_model, { prefs.model(id) },
                    { Translator(prefs).listModels(tr).map { it to it } }) {
                    prefs.setModel(id, it)
                    modelField.setText(it)
                }
            }
        }
        if (voice != null) {
            val vf = field(getString(R.string.voice), prefs.voice(id), if (voice.isNotBlank()) getString(R.string.default_value, voice) else "") { prefs.setVoice(id, it) }
            voiceField = vf
            if (voices.isNotEmpty()) {
                // Suggested voices: tap one to pick it, then Test to hear it.
                para(getString(R.string.tap_voice), dim, 12f)
                val flow = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
                var row: LinearLayout? = null
                val cells = ArrayList<TextView>()
                voices.forEachIndexed { i, v ->
                    if (i % 2 == 0) row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }.also { flow.addView(it) }
                    row!!.addView(TextView(this).apply {
                        cells.add(this)
                        text = v.removeSuffix("MultilingualNeural")
                        textSize = 13f
                        setTextColor(if (v == prefs.voice(id).ifBlank { voice }) gold else ink)
                        setPadding(0, dp(8), dp(8), dp(8))
                        setOnClickListener {
                            prefs.setVoice(id, v)
                            vf.setText(v)
                            cells.forEach { it.setTextColor(if (it === this) gold else ink) }
                        }
                    }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                }
                body.addView(flow)
            }
        }
        if (keyUrl.isNotBlank()) addButton(getString(R.string.get_key)) { open(Intent(Intent.ACTION_VIEW, Uri.parse(keyUrl))) }
        return voiceField
    }

    /**
     * A button that asks a service what it offers (its models, your own voices) and the list
     * it answered with. The list is kept with the settings: it is still there after another
     * tab, another language pair or a week, until the key or the server changes. A refresh
     * that fails leaves the old one in place.
     */
    private fun loadedList(
        kind: String, id: String, loadLabel: Int, hint: Int, current: () -> String,
        load: () -> List<Pair<String, String>>, onPick: (String) -> Unit,
    ) {
        val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        var all = false
        lateinit var btn: Button
        fun draw(problem: String = "") {
            list.removeAllViews()
            val found = prefs.loaded(kind, id)
            btn.text = getString(if (found.isEmpty()) loadLabel else R.string.reload_list)
            if (problem.isNotBlank()) para(problem, coral, 13f, list)
            if (found.isEmpty()) return
            para(getString(hint), dim, 12f, list)
            // The one in use first, so it is in sight in a list of a hundred.
            val now = current()
            val sorted = found.sortedByDescending { it.first == now }
            val rows = ArrayList<TextView>()
            for ((value, name) in if (all) sorted else sorted.take(LIST_SHORT)) list.addView(TextView(this).apply {
                rows.add(this)
                text = name
                textSize = 14f
                setTextColor(if (value == now) gold else ink)
                setPadding(0, dp(10), 0, dp(10))
                setOnClickListener {
                    onPick(value)
                    rows.forEach { it.setTextColor(if (it === this) gold else ink) }
                }
            })
            if (!all && sorted.size > LIST_SHORT) list.addView(button(getString(R.string.words_more, sorted.size - LIST_SHORT)) {
                all = true
                draw()
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)).apply { topMargin = dp(4) })
        }
        btn = addButton(getString(loadLabel)) {
            // Asked with this key: if it is changed before the answer, the list is not kept for the new one.
            val account = prefs.account(id)
            btn.text = "…"
            away(load) { r ->
                r.onSuccess {
                    if (it.isNotEmpty()) prefs.setLoaded(kind, id, account, it)
                    draw(if (it.isEmpty()) getString(R.string.no_models) else "")
                }.onFailure { draw("⚠ ${it.message}") }
            }
        }
        body.addView(list)
        draw()
    }

    private fun trBlock(p: Providers.Tr) = providerBlock(
        p.id, p.kind, p.needsKey, p.editableBase, p.baseUrl, p.defaultModel, p.keyUrl, p.models,
        sites = p.sites, modelNote = p.modelNote, tr = p,
    )

    private fun translateTab() {
        heading(getString(R.string.tr_provider))
        val list = Providers.TRANSLATE
        spinner(list.map { "${groupName(it.tier)} · ${provLabel(it.id, it.name)}" }, list.indexOfFirst { it.id == prefs.trProvider }) {
            prefs.trProvider = list[it].id
            show(TAB_TRANSLATE)
        }
        val p = Providers.tr(prefs.trProvider)
        when (p.kind) {
            "google" -> para(getString(R.string.google_note))
            "device" -> para(getString(R.string.device_note))
            else -> {
                trBlock(p)
                // A model on your own computer keeps the lines there: Google never steps in for it.
                if (p.id !in Translator.LOCAL_AI) {
                    switch(getString(R.string.sw_stand_in), prefs.standIn) { prefs.standIn = it }
                    para(getString(R.string.stand_in_hint), dim, 12f)
                }
            }
        }
        val result = TextView(this)
        addButton(getString(R.string.test), true) {
            result.setTextColor(gold)
            result.text = "…"
            val mine = prefs.pair.mine
            // A sample that is not already in your language.
            val (sample, from) = if (Langs.isZh(mine)) "Nice to meet you. How are you today?" to "en" else "你好，很高兴认识你。" to "zh-CN"
            away({ Translator(prefs).translate(sample, mine, from) }) { r ->
                r.onFailure { result.setTextColor(coral) }
                result.text = getString(R.string.test_result, sample, r.getOrElse { "⚠ ${it.message}" })
            }
        }
        body.addView(result.apply { setTextColor(gold); textSize = 15f; setPadding(0, dp(8), 0, 0) })
        para(getString(R.string.keys_note))

        divider()
        heading(getString(R.string.ai_provider))
        val ai = Providers.AI
        val labels = listOf(getString(R.string.ai_same)) + ai.map { "${groupName(it.tier)} · ${provLabel(it.id, it.name)}" }
        spinner(labels, ai.indexOfFirst { it.id == prefs.aiProvider } + 1) {
            prefs.aiProvider = if (it == 0) "" else ai[it - 1].id
            show(TAB_TRANSLATE)
        }
        val aiP = prefs.aiProvider
        if (aiP.isNotBlank() && aiP != prefs.trProvider) trBlock(Providers.tr(aiP))
        else if (aiP.isBlank() && p.kind != "llm") para(getString(R.string.ai_needs_llm), dim, 13f)
        switch(getString(R.string.sw_word_ai), prefs.wordAi) { prefs.wordAi = it }
        para(getString(R.string.word_ai_hint), dim, 13f)
    }

    /** Netflix, Crunchyroll and the other apps are read from the picture: which reader, which letters, which area. */
    private fun ocrOptions() {
        val engines = listOf("local", "ai")
        spinner(listOf(getString(R.string.ocr_local), getString(R.string.ocr_ai)), engines.indexOf(prefs.ocrEngine).coerceAtLeast(0)) {
            prefs.ocrEngine = engines[it]
            show(TAB_START, keepScroll = true)
        }
        if (prefs.ocrEngine == "ai" && Translator(prefs).aiModel() == null) para(getString(R.string.ocr_ai_no_model), coral, 13f)
        para(getString(R.string.ocr_ai_hint), dim, 12f)
        // The phone's reader knows Latin, Chinese, Japanese, Korean and Devanagari only.
        val pair = prefs.pair
        if (prefs.ocrEngine != "ai") {
            if (Langs.noLocalOcr(pair.learn)) para(getString(R.string.ocr_script_missing, Langs.label(pair.learn)), coral, 12f)
            else if (Langs.noLocalOcr(pair.mine)) para(getString(R.string.ocr_script_mine, Langs.label(pair.mine)), dim, 12f)
        }
        val scripts = listOf("auto", "zh", "ja", "ko", "deva")
        spinner(
            listOf(getString(R.string.ocr_auto), getString(R.string.ocr_zh), getString(R.string.ocr_ja), getString(R.string.ocr_ko), getString(R.string.ocr_deva)),
            scripts.indexOf(prefs.ocrScript).coerceAtLeast(0)
        ) { prefs.ocrScript = scripts[it] }
        para(getString(R.string.ocr_area_hint), dim, 12f)
    }

    private fun voiceTab() {
        switch(getString(R.string.sw_tts), prefs.ttsOn) { prefs.ttsOn = it }
        switch(getString(R.string.sw_tap_speak), prefs.tapSpeak) { prefs.tapSpeak = it }
        switch(getString(R.string.sw_duck), prefs.duck) { prefs.duck = it }
        para(getString(R.string.duck_hint), dim, 13f)
        heading(getString(R.string.tts_read))
        val reads = listOf("learn", "mine")
        spinner(listOf(getString(R.string.tts_read_learn), getString(R.string.tts_read_mine)), reads.indexOf(prefs.ttsRead)) {
            prefs.ttsRead = reads[it]
        }
        heading(getString(R.string.speed))
        val speeds = listOf(0f, 0.5f, 0.75f, 1f, 1.25f, 1.5f, 2f)
        spinner(speeds.map { if (it == 0f) getString(R.string.speed_follow) else "${it}x" }, speeds.indexOf(prefs.fixedSpeed).coerceAtLeast(0)) {
            prefs.fixedSpeed = speeds[it]
        }
        para(getString(R.string.speed_note), dim, 12f)
        heading(getString(R.string.tts_provider))
        val list = Providers.SPEECH
        spinner(list.map { "${groupName(it.tier)} · ${provLabel(it.id, it.name)}" }, list.indexOfFirst { it.id == prefs.ttsProvider }) {
            prefs.ttsProvider = list[it].id
            show(TAB_VOICE)
        }
        val p = Providers.tts(prefs.ttsProvider)
        val out = TextView(this).apply { setTextColor(dim); textSize = 13f; setTextIsSelectable(true) }
        if (p.kind == "phone") {
            addButton(getString(R.string.phone_voice_settings)) { open(Intent("com.android.settings.TTS_SETTINGS")) }
        } else {
            val vf = providerBlock(
                p.id, p.kind, p.needsKey, p.editableBase, p.baseUrl, p.defaultModel, p.keyUrl, p.models, voice = p.defaultVoice,
                sites = p.sites, voices = p.voices, regionField = p.needsRegion, hasModel = p.hasModel,
            )
            if (p.kind == "elevenlabs") loadedList("voices", p.id, R.string.load_voices, R.string.tap_voice, { prefs.voice(p.id) }, {
                speaker().elevenVoices(prefs.keyFor(p.id)).also { found ->
                    if (prefs.voice(p.id).isBlank() && found.isNotEmpty()) runOnUiThread { vf?.setText(found[0].first) }
                }
            }) { vf?.setText(it) }
        }
        addButton(getString(R.string.test), true) {
            val pair = prefs.pair
            out.setTextColor(dim)
            out.text = "…"
            val sp = speaker()
            // The test shows the voice's own error instead of standing in with the phone's.
            sp.fallback = false
            sp.onError = { msg -> runOnUiThread { out.setTextColor(coral); out.text = "⚠ $msg" } }
            // Say hello in the language you learn.
            val hello = "Hello, nice to meet you."
            away({ if (Langs.same(pair.learn, "en")) hello else Translator(prefs).translate(hello, pair.learn, "en") }) { r ->
                val sample = r.getOrDefault(hello)
                out.text = sample
                sp.speak(sample, pair.learn, if (prefs.fixedSpeed > 0) prefs.fixedSpeed else 1f)
            }
        }
        body.addView(out)
        para(getString(R.string.keys_note))

        // A voice of its own for single words, as the extension's word voice.
        divider()
        heading(getString(R.string.word_voice))
        val wl = Providers.SPEECH
        spinner(listOf(getString(R.string.word_voice_same)) + wl.map { "${groupName(it.tier)} · ${provLabel(it.id, it.name)}" },
            wl.indexOfFirst { it.id == prefs.wordTts } + 1) {
            prefs.wordTts = if (it == 0) "" else wl[it - 1].id
            show(TAB_VOICE)
        }
        val wp = prefs.wordTts
        if (wp.isNotBlank()) {
            val w = Providers.tts(wp)
            if (wp != prefs.ttsProvider && w.kind != "phone") providerBlock(
                w.id, w.kind, w.needsKey, w.editableBase, w.baseUrl, w.defaultModel, w.keyUrl, w.models, voice = w.defaultVoice,
                sites = w.sites, voices = w.voices, regionField = w.needsRegion, hasModel = w.hasModel,
            )
            if (w.kind != "phone") {
                val wf = field(getString(R.string.word_voice_field), prefs.wordVoice, plain = true) { prefs.wordVoice = it }
                if (w.kind == "elevenlabs") loadedList("voices", w.id, R.string.load_voices, R.string.tap_voice,
                    { prefs.wordVoice.ifBlank { prefs.voice(w.id) } }, { speaker().elevenVoices(prefs.keyFor(w.id)) }) { wf.setText(it) }
            }
            addButton(getString(R.string.test)) {
                val sp = speaker()
                sp.fallback = false
                sp.onError = { msg -> runOnUiThread { out.setTextColor(coral); out.text = "⚠ $msg" } }
                val learn = prefs.pair.learn
                // A word in the language you learn, as the cards will say it.
                away({
                    when {
                        Langs.isZh(learn) -> "你好"
                        Langs.same(learn, "en") -> "hello"
                        else -> Translator(prefs).translate("hello", learn, "en")
                    }
                }) { r ->
                    val word = r.getOrDefault("hello")
                    sp.speakWord(word, if (word == "hello") "en" else learn)
                }
            }
        }
        para(getString(R.string.word_voice_hint), dim, 12f)
    }

    private fun wordsTab() {
        fun wrap() = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)).apply { marginEnd = dp(6) }
        fun strip(row: LinearLayout) = HorizontalScrollView(this).apply { isHorizontalScrollBarEnabled = false; addView(row) }
        fun row() = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; setPadding(0, dp(6), 0, 0) }
        // Add a word by hand: saved to study (or as known in the Known list), its
        // meaning and reading filled in the background.
        heading(getString(R.string.word_add_title))
        var typed = ""
        val addField = field(getString(R.string.word_add_hint, Langs.label(prefs.pair.learn)), "", plain = true) { typed = it }
        fun add() {
            val w = typed.trim()
            if (w.isEmpty()) return
            val pair = prefs.pair
            val known = wordFilter == 2
            Words.save(w, pair.learn, "", "", known)
            addField.setText("")
            away({
                val tr = try { Translator(prefs).translate(w, pair.mine, pair.learn) } catch (_: Exception) { "" }
                // The dictionary is loaded by the service; Settings may be open without it.
                if (Langs.isZh(pair.learn)) ZhDict.load(this)
                val rd = if (Langs.isZh(pair.learn)) ZhDict.segment(w).mapNotNull { it.reading }.joinToString(" ")
                else if (Translit.needsReading(w)) Translit.romanize(w, pair.learn) else ""
                // Marked or removed while the translation was on its way: that stays as it is.
                Words.find(w, pair.learn)?.let { now -> if (tr.isNotBlank() || rd.isNotBlank()) Words.save(w, pair.learn, rd, tr, now.known) }
            }) {}
        }
        addField.setOnEditorActionListener { _, _, _ -> add(); true }
        addButton(getString(R.string.word_add_btn), true) { add() }

        val undoBox = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL; setPadding(0, dp(10), 0, 0) }
        body.addView(undoBox)
        val empty = para(getString(R.string.words_empty), dim, 15f)
        // Everything about the list. Hidden while there are no words.
        val lower = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(0, dp(8), 0, 0) }
        body.addView(lower)
        val filters = row()
        lower.addView(strip(filters))
        val tools = row()
        lower.addView(strip(tools))
        val listBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        // Redrawn once typing pauses, not on every letter.
        val refill = Runnable { fillWords(listBox) }
        inside(lower) {
            field(getString(R.string.words_search), wordQuery, plain = true) { q ->
                wordQuery = q
                listBox.removeCallbacks(refill)
                listBox.postDelayed(refill, 200)
            }
        }
        lower.addView(listBox)

        fun draw() {
            val all = Words.all()
            undoBox.removeAllViews()
            if (System.currentTimeMillis() < undoUntil && undoWords.isNotEmpty()) {
                undoBox.addView(TextView(this).apply {
                    text = getString(R.string.words_removed, undoWords.size)
                    setTextColor(gold)
                    textSize = 14f
                }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                undoBox.addView(button(getString(R.string.undo), primary = true) {
                    val back = undoWords
                    undoWords = emptyList()
                    undoUntil = 0L
                    Words.putBack(back)
                    refreshWords?.invoke()
                }, wrap())
            }
            empty.visibility = if (all.isEmpty()) View.VISIBLE else View.GONE
            lower.visibility = if (all.isEmpty()) View.GONE else View.VISIBLE
            filters.removeAllViews()
            listOf(R.string.words_all, R.string.words_study, R.string.words_known).forEachIndexed { i, res ->
                filters.addView(button(getString(res), primary = i == wordFilter) { wordFilter = i; wordsShown = 300; refreshWords?.invoke() }, wrap())
            }
            // Select several, then mark or remove them; or clear the whole list shown.
            tools.removeAllViews()
            tools.addView(button(getString(if (selecting) R.string.words_select_done else R.string.words_select), primary = selecting) {
                selecting = !selecting
                selected.clear()
                refreshWords?.invoke()
            }, wrap())
            if (selecting) {
                tools.addView(button(getString(R.string.words_select_all)) {
                    selected.addAll(shownWords(Words.all()))
                    refreshWords?.invoke()
                }, wrap())
                fun mark(known: Boolean) {
                    // Cleared first: setKnown redraws the list, which must not show the ticks again.
                    val pick = selected.toList()
                    selected.clear()
                    Words.setKnown(pick, known)
                }
                tools.addView(button(getString(R.string.words_known)) { mark(true) }, wrap())
                tools.addView(button(getString(R.string.words_study)) { mark(false) }, wrap())
                tools.addView(button(getString(R.string.remove)) { removeWithUndo(selected.toList()) }, wrap())
            } else {
                tools.addView(button(getString(R.string.words_clear)) {
                    val shown = shownWords(Words.all())
                    if (shown.isEmpty()) return@button
                    AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
                        .setMessage(getString(R.string.words_clear_q, shown.size))
                        .setPositiveButton(R.string.words_clear) { _, _ -> removeWithUndo(shown) }
                        .setNegativeButton(R.string.cancel, null)
                        .create().let { dress(it) }
                }.apply { setTextColor(coral) }, wrap())
            }
            fillWords(listBox)
        }
        refreshWords = { draw() }
        draw()

        // Backup and restore: the same file as the extension, so words move between
        // Chrome and the phone (and survive a new phone). Also with no words: the
        // backup keeps the settings too.
        val filesAt = body.indexOfChild(undoBox)
        val files = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        body.addView(files, filesAt)
        inside(files) {
            section("backup", getString(R.string.backup_save)) {
                val day = java.text.SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).format(java.util.Date())
                val save = row()
                save.addView(button(getString(R.string.backup_save), primary = true) { saveAs("application/json", "subtwin-backup-$day.json", REQ_BACKUP) }, wrap())
                save.addView(button(getString(R.string.backup_load)) {
                    @Suppress("DEPRECATION")
                    try {
                        startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE)
                            type = "*/*"
                            putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("application/json", "text/plain", "application/octet-stream"))
                        }, REQ_RESTORE)
                    } catch (_: ActivityNotFoundException) {
                        toast(getString(R.string.no_app))
                    }
                }, wrap())
                body.addView(strip(save))
                para(getString(R.string.backup_hint), dim, 12f)
                para(getString(R.string.backup_settings_hint), dim, 12f)
                val exports = row()
                exports.addView(button(getString(R.string.words_export)) { saveAs("text/csv", "subtwin-words.csv", REQ_CSV) }, wrap())
                exports.addView(button(getString(R.string.words_anki)) { saveAs("text/plain", "subtwin-anki.txt", REQ_ANKI) }, wrap())
                body.addView(strip(exports))
            }
            divider()
        }
    }

    /** A saved word: its reading and meaning can be corrected, and it can be marked known. */
    private fun editWord(w: Words.Word) {
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(24), dp(16), dp(24), 0) }
        var reading = w.reading
        var meaning = w.translation
        var known = w.known
        inside(box) {
            para(w.word, ink, 24f).typeface = Typeface.DEFAULT_BOLD
            field(getString(R.string.word_reading), reading, plain = true) { reading = it }
            field(getString(R.string.card_meaning).replaceFirstChar { it.uppercase() }, meaning, plain = true) { meaning = it }
            switch(getString(R.string.card_known), known) { known = it }
            if (w.ctx.isNotBlank()) para(if (w.ctxTr.isNotBlank()) "${w.ctx}\n${w.ctxTr}" else w.ctx, dim, 13f)
        }
        AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
            .setView(ScrollView(this).apply { addView(box) })
            .setPositiveButton(R.string.card_save) { _, _ -> Words.edit(w, reading, meaning, known) }
            .setNegativeButton(R.string.cancel, null)
            .create().let { dress(it) }
    }

    /** The words the filter and the search show right now. */
    private fun shownWords(all: List<Words.Word>): List<Words.Word> {
        val q = wordQuery.trim().lowercase()
        return all.filter {
            (wordFilter == 0 || (wordFilter == 1 && !it.known) || (wordFilter == 2 && it.known)) &&
                (q.isEmpty() || it.word.lowercase().contains(q) || it.reading.lowercase().contains(q) || it.translation.lowercase().contains(q))
        }
    }

    /** Removes [words] at once; an Undo button brings them back for the next 5 seconds. */
    private fun removeWithUndo(words: List<Words.Word>) {
        if (words.isEmpty()) return
        undoWords = words
        undoUntil = System.currentTimeMillis() + 5000
        selected.clear()
        Words.removeAll(words)
        // The Undo row goes away by itself after 5 seconds.
        scroller.postDelayed({ if (tab == TAB_WORDS && System.currentTimeMillis() >= undoUntil) refreshWords?.invoke() }, 5100)
    }

    private fun fillWords(box: LinearLayout) {
        box.removeAllViews()
        val shown = shownWords(Words.all())
        para(getString(R.string.words_count, shown.size), dim, 12f, box)
        var lastLang = ""
        // A long list is drawn in pages: thousands of rows at once froze the screen.
        val sorted = shown.sortedWith(compareBy({ it.lang }, { -it.time }))
        for (w in sorted.take(wordsShown)) {
            if (w.lang != lastLang) {
                box.addView(TextView(this).apply {
                    text = Langs.label(w.lang)
                    textSize = 13f
                    isAllCaps = true
                    setTextColor(teal)
                    setPadding(0, dp(18), 0, dp(4))
                })
                lastLang = w.lang
            }
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(0, dp(6), 0, dp(6))
            }
            if (selecting) row.addView(android.widget.CheckBox(this).apply {
                isChecked = w in selected
                buttonTintList = ColorStateList.valueOf(coral)
                setOnCheckedChangeListener { _, b -> if (b) selected.add(w) else selected.remove(w) }
            })
            val col = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                background = RippleDrawable(ColorStateList.valueOf(line), null, android.graphics.drawable.ColorDrawable(Color.WHITE))
                setOnClickListener { editWord(w) }
            }
            col.addView(TextView(this).apply {
                text = w.word
                textSize = 22f
                setTextColor(ink)
                typeface = Typeface.DEFAULT_BOLD
            })
            if (w.reading.isNotBlank()) col.addView(TextView(this).apply { text = w.reading; textSize = 14f; setTextColor(teal) })
            if (w.translation.isNotBlank()) col.addView(TextView(this).apply { text = w.translation; textSize = 15f; setTextColor(gold) })
            if (w.ctx.isNotBlank()) col.addView(TextView(this).apply {
                text = if (w.ctxTr.isNotBlank()) "${w.ctx}\n${w.ctxTr}" else w.ctx
                textSize = 13f
                setTextColor(dim)
                setPadding(0, dp(2), 0, 0)
            })
            row.addView(col, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            if (w.known) row.addView(TextView(this).apply { text = getString(R.string.known_badge); textSize = 12f; setTextColor(dim); setPadding(dp(6), 0, dp(6), 0) })
            row.addView(button("▶\ufe0e") {
                speaker().apply {
                    fallback = true
                    onError = { msg -> runOnUiThread { toast(msg) } }
                    speakWord(w.word, w.lang)
                }
            }.apply {
                contentDescription = getString(R.string.card_listen)
            }, LinearLayout.LayoutParams(dp(56), dp(44)).apply { marginEnd = dp(4) })
            row.addView(button("✕") {
                AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
                    .setMessage(getString(R.string.words_remove_q, w.word))
                    .setPositiveButton(R.string.remove) { _, _ -> removeWithUndo(listOf(w)) }
                    .setNegativeButton(R.string.cancel, null)
                    .create().let { dress(it) }
            }.apply { contentDescription = getString(R.string.remove) }, LinearLayout.LayoutParams(dp(56), dp(44)))
            box.addView(row)
            box.addView(View(this).apply { setBackgroundColor(line) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)))
        }
        if (sorted.size > wordsShown) box.addView(button(getString(R.string.words_more, sorted.size - wordsShown)) {
            wordsShown += 300
            fillWords(box)
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(48)))
    }
}
