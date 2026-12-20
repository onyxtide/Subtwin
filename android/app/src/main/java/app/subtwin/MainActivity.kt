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
    private val wordsListener: () -> Unit = { runOnUiThread { if (tab == 4) show(4, keepScroll = true) } }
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
        /** Languages whose letters ML Kit on the phone cannot read: Greek, Cyrillic, Arabic, Hebrew, Thai and more. */
        private val NO_LOCAL_OCR = setOf(
            "el", "ru", "uk", "bg", "sr", "mk", "be", "kk", "ky", "mn", "tg", "ar", "he", "iw", "fa", "ur", "ps",
            "th", "lo", "km", "my", "hy", "ka", "am", "bn", "ta", "te", "kn", "ml", "gu", "pa", "si", "or",
        )
    }

    private fun dp(v: Int) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)
        skin = Skins.get(prefs.uiSkin)
        Words.init(this)
        tab = savedInstanceState?.getInt("tab") ?: 0
        @Suppress("DEPRECATION")
        window.statusBarColor = bg
        @Suppress("DEPRECATION")
        window.navigationBarColor = bg
        // The app is dark whatever the phone's theme: in light mode Android drew a dark
        // clock and battery on the dark header, where they could not be seen.
        if (Build.VERSION.SDK_INT >= 30) {
            window.insetsController?.setSystemBarsAppearance(0,
                android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS)
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = window.decorView.systemUiVisibility and
                (View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or (if (Build.VERSION.SDK_INT >= 26) View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR else 0)).inv()
        }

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
        })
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
        show(tab)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putInt("tab", tab)
    }

    override fun onResume() {
        super.onResume()
        Words.listen(wordsListener)
        // Pair or voice may have changed from the panel while the app was in the background.
        if (tab != 2) show(tab, keepScroll = true)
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
            io.execute {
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
                runOnUiThread {
                    toast(if (added < 0) getString(R.string.backup_bad) else getString(R.string.backup_done, added))
                    // A restored skin needs the screens drawn again.
                    if (prefs.uiSkin != skin.id) recreate() else show(4)
                }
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
        io.execute {
            val ok = try {
                contentResolver.openOutputStream(uri, "wt")?.use { it.write(text.toByteArray()) } != null
            } catch (_: Exception) {
                false
            }
            runOnUiThread { toast(getString(if (ok) R.string.words_exported else R.string.words_export_failed)) }
        }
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
        }
    }

    private fun buildTabs() {
        tabs.removeAllViews()
        val names = listOf(R.string.tab_start, R.string.tab_langs, R.string.tab_translate, R.string.tab_voice, R.string.tab_words, R.string.tab_about)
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
            })
            col.addView(View(this).apply { setBackgroundColor(if (active) coral else Color.TRANSPARENT) },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(3)))
            tabs.addView(col)
        }
        // The open tab in view, when the six do not fit across the screen.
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
        when (i) {
            0 -> startTab()
            1 -> langsTab()
            2 -> translateTab()
            3 -> voiceTab()
            4 -> wordsTab()
            5 -> aboutTab()
        }
        scroller.post { scroller.scrollTo(0, y) }
        SubtwinService.instance?.refresh()
    }

    // ---------------------------------------------------------------- helpers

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
        setOnCheckedChangeListener { _, b -> onChange(b); SubtwinService.instance?.refresh() }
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
            var first = true
            override fun onItemSelected(p: AdapterView<*>?, v: View?, pos: Int, id: Long) {
                if (first) { first = false; return }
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
        para(getString(if (on) R.string.status_on else R.string.status_off), if (on) teal else coral, 17f)
        if (!on) {
            addButton(getString(R.string.open_accessibility), true) { open(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
            // "Restricted settings" for apps not from a store came with Android 13.
            if (Build.VERSION.SDK_INT >= 33) {
                para(getString(R.string.restricted_hint))
                addButton(getString(R.string.open_app_info)) {
                    open(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
                }
            }
        }
        if (Build.VERSION.SDK_INT < 30) para(getString(R.string.old_android), coral)
        para(getString(R.string.how_to), ink)
        divider()
        switch(getString(R.string.sw_enabled), prefs.enabled) { prefs.enabled = it }
        switch(getString(R.string.sw_learn), prefs.showLearn) { prefs.showLearn = it }
        switch(getString(R.string.sw_mine), prefs.showMine) { prefs.showMine = it }
        switch(getString(R.string.sw_reading), prefs.showReading) { prefs.showReading = it }
        switch(getString(R.string.sw_reading_unknown), prefs.readingUnknownOnly) { prefs.readingUnknownOnly = it }
        switch(getString(R.string.sw_recall), prefs.blurNative) { prefs.blurNative = it; SubtwinService.instance?.refresh() }
        switch(getString(R.string.sw_card_pause), prefs.cardPause) { prefs.cardPause = it }
        switch(getString(R.string.sw_shadow_pause), prefs.shadowPause) { prefs.shadowPause = it }
        para(getString(R.string.pause_hint), dim, 12f)
        heading(getString(R.string.apps_title))
        para(getString(R.string.apps_hint))
        // One switch per app (bilibili has three packages, one switch).
        SubtwinService.NAMES.entries.groupBy({ it.value }, { it.key }).forEach { (name, pkgs) ->
            switch(name, pkgs.none { it in prefs.appOff }) { on ->
                prefs.appOff = if (on) prefs.appOff - pkgs.toSet() else prefs.appOff + pkgs
            }
        }
        ocrOptions()
        lineStyle()
        heading(getString(R.string.tone_colors))
        val tones = listOf("off", "pinyin", "both")
        spinner(
            listOf(getString(R.string.tone_off), getString(R.string.tone_pinyin), getString(R.string.tone_both)),
            tones.indexOf(prefs.toneColors).coerceAtLeast(0)
        ) {
            prefs.toneColors = tones[it]
            SubtwinService.instance?.refresh()
        }
        heading(getString(R.string.text_size))
        val sizeLabel = para(getString(R.string.text_size_value, prefs.textSize), ink)
        body.addView(styled(SeekBar(this)).apply {
            // 12 to 40, the same range as pinching the subtitles.
            max = 28
            progress = (prefs.textSize - 12).coerceIn(0, 28)
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(s: SeekBar?, p: Int, user: Boolean) {
                    prefs.textSize = p + 12
                    sizeLabel.text = getString(R.string.text_size_value, p + 12)
                    SubtwinService.instance?.refresh()
                }
                override fun onStartTrackingTouch(s: SeekBar?) {}
                override fun onStopTrackingTouch(s: SeekBar?) {}
            })
        })
        heading(getString(R.string.panel_width))
        val widthLabel = para(getString(R.string.percent_value, prefs.panelWidth), ink)
        body.addView(styled(SeekBar(this)).apply {
            max = 12
            progress = (prefs.panelWidth - 40) / 5
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(s: SeekBar?, p: Int, user: Boolean) {
                    if (!user) return
                    prefs.panelWidth = 40 + p * 5
                    widthLabel.text = getString(R.string.percent_value, prefs.panelWidth)
                    SubtwinService.instance?.refresh()
                }
                override fun onStartTrackingTouch(s: SeekBar?) {}
                override fun onStopTrackingTouch(s: SeekBar?) {}
            })
        })
        heading(getString(R.string.bg_opacity))
        val opLabel = para(getString(R.string.percent_value, prefs.bgOpacity), ink)
        body.addView(styled(SeekBar(this)).apply {
            max = 20
            progress = prefs.bgOpacity / 5
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(s: SeekBar?, p: Int, user: Boolean) {
                    prefs.bgOpacity = p * 5
                    opLabel.text = getString(R.string.percent_value, p * 5)
                    SubtwinService.instance?.refresh()
                }
                override fun onStartTrackingTouch(s: SeekBar?) {}
                override fun onStopTrackingTouch(s: SeekBar?) {}
            })
        })
        addButton(getString(R.string.reset_position)) {
            prefs.resetOverlayY()
            SubtwinService.instance?.refresh()
            toast(getString(R.string.reset_position_done))
        }
        heading(getString(R.string.diag_title))
        switch(getString(R.string.sw_diag), prefs.diag) { prefs.diag = it }
        para(getString(R.string.diag_hint))
        addButton(getString(R.string.share_diag)) {
            val text = SubtwinService.diagnostics().ifBlank { getString(R.string.diag_empty) }
            open(Intent.createChooser(Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_SUBJECT, "Subtwin diagnostics")
                putExtra(Intent.EXTRA_TEXT, "Subtwin ${packageManager.getPackageInfo(packageName, 0).versionName}, " +
                    "Android ${Build.VERSION.SDK_INT}, ${Build.MANUFACTURER} ${Build.MODEL}\n\n$text")
            }, getString(R.string.share_diag)))
        }
    }

    /** The extension's Line style: presets, colours, outline, order and font. */
    private fun lineStyle() {
        heading(getString(R.string.style_title))
        val presets = listOf("default", "cinema", "contrast", "warm")
        val presetNames = listOf(R.string.style_default, R.string.style_cinema, R.string.style_contrast, R.string.style_warm).map { getString(it) }
        val cur = presets.indexOf(prefs.stylePreset)
        spinner(presetNames + if (cur < 0) listOf(getString(R.string.style_custom)) else emptyList(), if (cur < 0) presets.size else cur) { i ->
            if (i < presets.size && presets[i] != prefs.stylePreset) {
                prefs.applyPreset(presets[i])
                show(0, keepScroll = true)
            }
        }
        // A short palette: the extension's preset colours and a few more that read well on video.
        val colours = listOf(
            0xFFFFFFFF.toInt(), 0xFFFFD166.toInt(), 0xFFFFE98A.toInt(), 0xFFFFFF00.toInt(), 0xFFFFC857.toInt(),
            0xFF5CC8C8.toInt(), 0xFF8FE388.toInt(), 0xFFF2766B.toInt(), 0xFFB9B3D6.toInt(), 0xFFF3ECE4.toInt(),
        )
        val names = listOf(
            R.string.col_white, R.string.col_gold, R.string.col_pale_yellow, R.string.col_yellow, R.string.col_amber,
            R.string.col_teal, R.string.col_green, R.string.col_coral, R.string.col_lilac, R.string.col_cream,
        ).map { getString(it) }
        fun colourPicker(label: Int, value: Int, set: (Int) -> Unit) {
            para(getString(label))
            val i = colours.indexOf(value)
            spinner(names + if (i < 0) listOf(getString(R.string.style_custom)) else emptyList(), if (i < 0) colours.size else i) { k ->
                if (k < colours.size && colours[k] != value) {
                    set(colours[k])
                    prefs.stylePreset = "custom"
                    SubtwinService.instance?.refresh()
                }
            }
        }
        colourPicker(R.string.style_learn_colour, prefs.learnColor) { prefs.learnColor = it }
        colourPicker(R.string.style_mine_colour, prefs.mineColor) { prefs.mineColor = it }
        switch(getString(R.string.sw_outline), prefs.outline) { prefs.outline = it; prefs.stylePreset = "custom" }
        switch(getString(R.string.sw_mine_top), prefs.mineOnTop) { prefs.mineOnTop = it }
        para(getString(R.string.font_label))
        val fonts = listOf("", "sans-serif", "sans-serif-condensed", "serif", "monospace", "casual", "cursive")
        val fontNames = listOf(R.string.font_default, R.string.font_sans, R.string.font_condensed, R.string.font_serif,
            R.string.font_mono, R.string.font_casual, R.string.font_cursive).map { getString(it) }
        spinner(fontNames, fonts.indexOf(prefs.font).coerceAtLeast(0)) { i ->
            prefs.font = fonts[i]
            SubtwinService.instance?.refresh()
        }
        para(getString(R.string.copy_hint), dim, 12f)
        para(getString(R.string.phrase_hint), dim, 12f)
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
        heading(getString(R.string.support_title))
        para(getString(R.string.support_body), ink)
        link("PayPal", "https://www.paypal.com/biz/profile/marioathanasiou")
        link("Ko-fi", "https://ko-fi.com/mariokade")
        heading(getString(R.string.about_credits_title))
        para(getString(R.string.about_credits), dim, 12f)
        para(getString(R.string.about_credits2), dim, 12f)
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
                row.addView(button(getString(R.string.pair_use)) { prefs.activePair = i; show(1) },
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
                    show(1)
                }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)).apply { marginStart = dp(6) })
            }
            body.addView(row)
            divider()
        }
        heading(getString(R.string.pair_add))
        val labels = Langs.ALL.map { Langs.label(it.code) }
        val device = Locale.getDefault().language
        var mine = Langs.ALL.indexOfFirst { Langs.same(it.code, device) }.let { if (it >= 0) it else Langs.ALL.indexOfFirst { l -> l.code == "en" } }
        var learn = Langs.ALL.indexOfFirst { it.code == if (Langs.same(device, "en")) "es" else "en" }.coerceAtLeast(0)
        para(getString(R.string.pair_learn))
        spinner(labels, learn) { learn = it }
        para(getString(R.string.pair_mine))
        spinner(labels, mine) { mine = it }
        addButton(getString(R.string.pair_add), true) {
            val np = Prefs.Pair(Langs.ALL[learn].code, Langs.ALL[mine].code)
            when {
                Langs.same(np.learn, np.mine) -> toast(getString(R.string.pair_same))
                prefs.pairs.any { it == np } -> toast(getString(R.string.pair_exists))
                else -> {
                    prefs.pairs = prefs.pairs + np
                    show(1)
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
    ) {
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
        if (needsKey || editableBase) field(getString(R.string.api_key), prefs.key(id), if (needsKey) "" else getString(R.string.optional), secret = true) { prefs.setKey(id, it) }
        if (kind != "deepl" && hasModel) {
            val modelHint = if (defaultModel.isNotBlank()) getString(R.string.default_value, defaultModel) else ""
            val modelField = field(getString(R.string.model), prefs.model(id), modelHint) { prefs.setModel(id, it) }
            if (modelNote.isNotBlank()) para(modelNote, dim, 12f)
            if (models.size > 1) para(models.joinToString("  ·  "), dim, 12f)
            if (tr != null && kind == "llm") {
                val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
                addButton(getString(R.string.load_models)) {
                    list.removeAllViews()
                    para("…", dim, 13f, list)
                    io.execute {
                        val r = try {
                            Result.success(Translator(prefs).listModels(tr))
                        } catch (e: Exception) {
                            Result.failure(e)
                        }
                        runOnUiThread {
                            list.removeAllViews()
                            r.onSuccess { ids ->
                                if (ids.isEmpty()) para(getString(R.string.no_models), coral, 13f, list)
                                para(getString(R.string.tap_model), dim, 12f, list)
                                for (m in ids.take(150)) {
                                    list.addView(TextView(this).apply {
                                        text = m
                                        textSize = 14f
                                        setTextColor(if (m == prefs.model(id)) gold else ink)
                                        setPadding(0, dp(8), 0, dp(8))
                                        setOnClickListener {
                                            prefs.setModel(id, m)
                                            modelField.setText(m)
                                        }
                                    })
                                }
                            }.onFailure { para("⚠ ${it.message}", coral, 13f, list) }
                        }
                    }
                }
                body.addView(list)
            }
        }
        if (voice != null) {
            val vf = field(getString(R.string.voice), prefs.voice(id), if (voice.isNotBlank()) getString(R.string.default_value, voice) else "") { prefs.setVoice(id, it) }
            if (voices.isNotEmpty()) {
                // Suggested voices: tap one to pick it, then Test to hear it.
                para(getString(R.string.tap_voice), dim, 12f)
                val flow = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
                var row: LinearLayout? = null
                voices.forEachIndexed { i, v ->
                    if (i % 2 == 0) row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }.also { flow.addView(it) }
                    row!!.addView(TextView(this).apply {
                        text = v.removeSuffix("MultilingualNeural")
                        textSize = 13f
                        setTextColor(if (v == prefs.voice(id).ifBlank { voice }) gold else ink)
                        setPadding(0, dp(8), dp(8), dp(8))
                        setOnClickListener {
                            prefs.setVoice(id, v)
                            vf.setText(v)
                        }
                    }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                }
                body.addView(flow)
            }
        }
        if (keyUrl.isNotBlank()) addButton(getString(R.string.get_key)) { open(Intent(Intent.ACTION_VIEW, Uri.parse(keyUrl))) }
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
            show(2)
        }
        val p = Providers.tr(prefs.trProvider)
        when (p.kind) {
            "google" -> para(getString(R.string.google_note))
            "device" -> para(getString(R.string.device_note))
            else -> trBlock(p)
        }
        val result = TextView(this)
        addButton(getString(R.string.test), true) {
            result.setTextColor(gold)
            result.text = "…"
            val mine = prefs.pair.mine
            // A sample that is not already in your language.
            val (sample, from) = if (Langs.isZh(mine)) "Nice to meet you. How are you today?" to "en" else "你好，很高兴认识你。" to "zh-CN"
            io.execute {
                val msg = try {
                    Translator(prefs).translate(sample, mine, from)
                } catch (e: Exception) {
                    runOnUiThread { result.setTextColor(coral) }
                    "⚠ ${e.message}"
                }
                runOnUiThread { result.text = getString(R.string.test_result, sample, msg) }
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
            show(2)
        }
        val aiP = prefs.aiProvider
        if (aiP.isNotBlank() && aiP != prefs.trProvider) trBlock(Providers.tr(aiP))
        else if (aiP.isBlank() && p.kind != "llm") para(getString(R.string.ai_needs_llm), dim, 13f)
        switch(getString(R.string.sw_word_ai), prefs.wordAi) { prefs.wordAi = it }
        para(getString(R.string.word_ai_hint), dim, 13f)
    }

    /** Netflix, Crunchyroll and the other apps are read from the picture: which reader, which letters, which area. */
    private fun ocrOptions() {
        heading(getString(R.string.ocr_title))
        val engines = listOf("local", "ai")
        spinner(listOf(getString(R.string.ocr_local), getString(R.string.ocr_ai)), engines.indexOf(prefs.ocrEngine).coerceAtLeast(0)) {
            prefs.ocrEngine = engines[it]
        }
        para(getString(R.string.ocr_ai_hint), dim, 12f)
        // The phone's reader knows Latin, Chinese, Japanese, Korean and Devanagari only.
        val learnBase = prefs.pair.learn.substringBefore('-').lowercase()
        if (prefs.ocrEngine != "ai" && learnBase in NO_LOCAL_OCR) {
            para(getString(R.string.ocr_script_missing, Langs.label(prefs.pair.learn)), coral, 12f)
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
            show(3)
        }
        val p = Providers.tts(prefs.ttsProvider)
        val out = TextView(this).apply { setTextColor(dim); textSize = 13f; setTextIsSelectable(true) }
        if (p.kind != "phone") {
            providerBlock(
                p.id, p.kind, p.needsKey, p.editableBase, p.baseUrl, p.defaultModel, p.keyUrl, p.models, voice = p.defaultVoice,
                sites = p.sites, voices = p.voices, regionField = p.needsRegion, hasModel = p.hasModel,
            )
            if (p.kind == "elevenlabs") {
                addButton(getString(R.string.load_voices)) {
                    out.setTextColor(dim)
                    out.text = "…"
                    io.execute {
                        val r = try {
                            val v = speaker().elevenVoices(prefs.key(p.id))
                            if (prefs.voice(p.id).isBlank() && v.isNotEmpty()) prefs.setVoice(p.id, v[0].first)
                            v.joinToString("\n") { "${it.second}: ${it.first}" }
                        } catch (e: Exception) {
                            "⚠ ${e.message}"
                        }
                        runOnUiThread { out.text = r }
                    }
                }
            }
        }
        addButton(getString(R.string.test), true) {
            val pair = prefs.pair
            out.setTextColor(dim)
            out.text = "…"
            val sp = speaker()
            // The test shows the voice's own error instead of standing in with the phone's.
            sp.fallback = false
            sp.onError = { msg -> runOnUiThread { out.setTextColor(coral); out.text = "⚠ $msg" } }
            io.execute {
                // Say hello in the language you learn.
                val sample = if (Langs.same(pair.learn, "en")) "Hello, nice to meet you." else try {
                    Translator(prefs).translate("Hello, nice to meet you.", pair.learn, "en")
                } catch (_: Exception) {
                    "Hello, nice to meet you."
                }
                runOnUiThread {
                    out.text = sample
                    sp.speak(sample, pair.learn, if (prefs.fixedSpeed > 0) prefs.fixedSpeed else 1f)
                }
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
            show(3)
        }
        val wp = prefs.wordTts
        if (wp.isNotBlank()) {
            val w = Providers.tts(wp)
            if (wp != prefs.ttsProvider && w.kind != "phone") providerBlock(
                w.id, w.kind, w.needsKey, w.editableBase, w.baseUrl, w.defaultModel, w.keyUrl, w.models, voice = w.defaultVoice,
                sites = w.sites, voices = w.voices, regionField = w.needsRegion, hasModel = w.hasModel,
            )
            if (w.kind != "phone") field(getString(R.string.word_voice_field), prefs.wordVoice, plain = true) { prefs.wordVoice = it }
            addButton(getString(R.string.test)) {
                val sp = speaker()
                sp.fallback = false
                sp.onError = { msg -> runOnUiThread { out.setTextColor(coral); out.text = "⚠ $msg" } }
                val learn = prefs.pair.learn
                io.execute {
                    // A word in the language you learn, as the cards will say it.
                    val word = when {
                        Langs.isZh(learn) -> "你好"
                        Langs.same(learn, "en") -> "hello"
                        else -> runCatching { Translator(prefs).translate("hello", learn, "en") }.getOrDefault("hello")
                    }
                    runOnUiThread { sp.speakWord(word, if (word == "hello") "en" else learn) }
                }
            }
        }
        para(getString(R.string.word_voice_hint), dim, 12f)
    }

    private fun wordsTab() {
        val all = Words.all()
        // Backup and restore: the same file as the extension, so words move between
        // Chrome and the phone (and survive a new phone).
        val files = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        val day = java.text.SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).format(java.util.Date())
        // Also with no words: the backup keeps the settings too.
        run {
            files.addView(button(getString(R.string.backup_save)) { saveAs("application/json", "subtwin-backup-$day.json", REQ_BACKUP) },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)).apply { marginEnd = dp(6) })
        }
        files.addView(button(getString(R.string.backup_load)) {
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
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)))
        body.addView(HorizontalScrollView(this).apply { isHorizontalScrollBarEnabled = false; addView(files) })
        para(getString(R.string.backup_hint), dim, 12f)
        para(getString(R.string.backup_settings_hint), dim, 12f)
        // Add a word by hand: saved to study (or as known in the Known list), its
        // meaning and reading filled in the background.
        heading(getString(R.string.word_add_title))
        var typed = ""
        val addField = field(getString(R.string.word_add_hint, Langs.label(prefs.pair.learn)), "", plain = true) { typed = it }
        addButton(getString(R.string.word_add_btn), true) {
            val w = typed.trim()
            if (w.isEmpty()) return@addButton
            val pair = prefs.pair
            val known = wordFilter == 2
            Words.save(w, pair.learn, "", "", known)
            addField.setText("")
            io.execute {
                val tr = try { Translator(prefs).translate(w, pair.mine, pair.learn) } catch (_: Exception) { "" }
                // The dictionary is loaded by the service; Settings may be open without it.
                if (Langs.isZh(pair.learn)) ZhDict.load(this)
                val rd = if (Langs.isZh(pair.learn)) ZhDict.segment(w).mapNotNull { it.reading }.joinToString(" ")
                else if (Translit.needsReading(w)) Translit.romanize(w, pair.learn) else ""
                if (tr.isNotBlank() || rd.isNotBlank()) Words.save(w, pair.learn, rd, tr, known)
            }
        }
        if (System.currentTimeMillis() < undoUntil && undoWords.isNotEmpty()) {
            val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL; setPadding(0, dp(10), 0, 0) }
            row.addView(TextView(this).apply {
                text = getString(R.string.words_removed, undoWords.size)
                setTextColor(gold)
                textSize = 14f
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            row.addView(button(getString(R.string.undo), primary = true) {
                Words.putBack(undoWords)
                undoWords = emptyList()
                undoUntil = 0L
                show(4, keepScroll = true)
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)))
            body.addView(row)
        }
        if (all.isEmpty()) {
            para(getString(R.string.words_empty), dim, 15f)
            return
        }
        val exports = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; setPadding(0, dp(6), 0, 0) }
        exports.addView(button(getString(R.string.words_export), primary = true) { saveAs("text/csv", "subtwin-words.csv", REQ_CSV) },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)).apply { marginEnd = dp(6) })
        exports.addView(button(getString(R.string.words_anki)) { saveAs("text/plain", "subtwin-anki.txt", REQ_ANKI) },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)))
        body.addView(HorizontalScrollView(this).apply { isHorizontalScrollBarEnabled = false; addView(exports) })
        // filter and search
        val filters = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; setPadding(0, dp(8), 0, 0) }
        listOf(R.string.words_all, R.string.words_study, R.string.words_known).forEachIndexed { i, res ->
            filters.addView(button(getString(res), primary = i == wordFilter) { wordFilter = i; show(4) },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)).apply { marginEnd = dp(6) })
        }
        body.addView(HorizontalScrollView(this).apply { isHorizontalScrollBarEnabled = false; addView(filters) })
        // Select several, then mark or remove them; or clear the whole list shown.
        val tools = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; setPadding(0, dp(6), 0, 0) }
        tools.addView(button(getString(if (selecting) R.string.words_select_done else R.string.words_select), primary = selecting) {
            selecting = !selecting
            selected.clear()
            show(4, keepScroll = true)
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)).apply { marginEnd = dp(6) })
        if (selecting) {
            tools.addView(button(getString(R.string.words_select_all)) {
                selected.addAll(shownWords(all))
                show(4, keepScroll = true)
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)).apply { marginEnd = dp(6) })
            tools.addView(button(getString(R.string.words_known)) {
                // Cleared first: setKnown redraws the list, which must not show the ticks again.
                val pick = selected.toList(); selected.clear(); Words.setKnown(pick, true)
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)).apply { marginEnd = dp(6) })
            tools.addView(button(getString(R.string.words_study)) {
                val pick = selected.toList(); selected.clear(); Words.setKnown(pick, false)
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)).apply { marginEnd = dp(6) })
            tools.addView(button(getString(R.string.remove)) { removeWithUndo(selected.toList()) },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)).apply { marginEnd = dp(6) })
        } else {
            tools.addView(button(getString(R.string.words_clear)) {
                val shown = shownWords(all)
                if (shown.isEmpty()) return@button
                AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
                    .setMessage(getString(R.string.words_clear_q, shown.size))
                    .setPositiveButton(R.string.words_clear) { _, _ -> removeWithUndo(shown) }
                    .setNegativeButton(R.string.cancel, null)
                    .show()
            }.apply { setTextColor(coral) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)))
        }
        body.addView(HorizontalScrollView(this).apply { isHorizontalScrollBarEnabled = false; addView(tools) })
        val listBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        // Redrawn once typing pauses, not on every letter.
        val refill = Runnable { fillWords(listBox, all) }
        field(getString(R.string.words_search), wordQuery, plain = true) { q ->
            wordQuery = q
            listBox.removeCallbacks(refill)
            listBox.postDelayed(refill, 200)
        }
        body.addView(listBox)
        fillWords(listBox, all)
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
        scroller.postDelayed({ if (tab == 4 && System.currentTimeMillis() >= undoUntil) show(4, keepScroll = true) }, 5100)
    }

    private fun fillWords(box: LinearLayout, all: List<Words.Word>) {
        box.removeAllViews()
        val shown = shownWords(all)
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
            val col = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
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
            row.addView(button("▶") { speaker().speakWord(w.word, w.lang) }.apply {
                contentDescription = getString(R.string.card_listen)
            }, LinearLayout.LayoutParams(dp(48), dp(44)).apply { marginEnd = dp(4) })
            row.addView(button("✕") {
                AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
                    .setMessage(getString(R.string.words_remove_q, w.word))
                    .setPositiveButton(R.string.remove) { _, _ -> Words.remove(w) }
                    .setNegativeButton(R.string.cancel, null)
                    .show()
            }.apply { contentDescription = getString(R.string.remove) }, LinearLayout.LayoutParams(dp(48), dp(44)))
            box.addView(row)
            box.addView(View(this).apply { setBackgroundColor(line) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)))
        }
        if (sorted.size > wordsShown) box.addView(button(getString(R.string.words_more, sorted.size - wordsShown)) {
            wordsShown += 300
            fillWords(box, all)
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(48)))
    }
}
