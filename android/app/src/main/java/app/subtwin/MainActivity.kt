package app.subtwin

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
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
import java.util.concurrent.Executors

/** Settings: five tabs, drawn in code with the Subtwin palette. */
class MainActivity : Activity() {

    private lateinit var prefs: Prefs
    private lateinit var body: LinearLayout
    private lateinit var tabs: LinearLayout
    private var tab = 0
    private val bg = Color.rgb(18, 14, 38)
    private val ink = Color.rgb(236, 233, 248)
    private val dim = Color.rgb(160, 152, 196)
    private val coral = Color.rgb(242, 118, 107)
    private val teal = Color.rgb(92, 200, 200)
    private val gold = Color.rgb(255, 209, 102)
    private val line = Color.rgb(48, 40, 90)
    private val io = Executors.newSingleThreadExecutor()
    private val wordsListener: () -> Unit = { runOnUiThread { if (tab == 4) show(4) } }

    private fun dp(v: Int) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)
        Words.init(this)
        window.statusBarColor = bg
        window.navigationBarColor = bg

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(bg)
        }
        val head = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(20), dp(22), dp(20), dp(6))
        }
        head.addView(TextView(this).apply {
            text = "Sub"
            textSize = 26f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(coral)
        })
        head.addView(TextView(this).apply {
            text = "twin"
            textSize = 26f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(teal)
        })
        root.addView(head)

        tabs = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(dp(12), 0, dp(12), 0)
        }
        root.addView(HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            addView(tabs)
        })
        root.addView(View(this).apply { setBackgroundColor(line) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)))

        body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(8), dp(20), dp(40))
        }
        root.addView(ScrollView(this).apply { addView(body) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(root)
        show(0)
    }

    override fun onResume() {
        super.onResume()
        Words.listen(wordsListener)
        if (tab == 0) show(0)
    }

    override fun onPause() {
        Words.unlisten(wordsListener)
        SubtwinService.instance?.refresh()
        super.onPause()
    }

    private fun buildTabs() {
        tabs.removeAllViews()
        val names = listOf(R.string.tab_start, R.string.tab_langs, R.string.tab_translate, R.string.tab_voice, R.string.tab_words)
        names.forEachIndexed { i, res ->
            val active = i == tab
            val col = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(8), dp(10), dp(8), 0)
                setOnClickListener { show(i) }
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
    }

    private fun show(i: Int) {
        tab = i
        buildTabs()
        body.removeAllViews()
        when (i) {
            0 -> startTab()
            1 -> langsTab()
            2 -> translateTab()
            3 -> voiceTab()
            4 -> wordsTab()
        }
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

    private fun para(s: String, color: Int = dim, size: Float = 14f) = TextView(this).apply {
        text = s
        textSize = size
        setTextColor(color)
        setLineSpacing(0f, 1.15f)
        setPadding(0, dp(4), 0, dp(4))
    }.also { body.addView(it) }

    private fun divider() = body.addView(View(this).apply { setBackgroundColor(line) },
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)).apply { topMargin = dp(10) })

    private fun button(s: String, primary: Boolean = false, onClick: () -> Unit) = Button(this).apply {
        text = s
        isAllCaps = false
        textSize = 14f
        setTextColor(if (primary) bg else ink)
        background = GradientDrawable().apply {
            cornerRadius = dp(22).toFloat()
            if (primary) setColor(coral) else { setColor(Color.TRANSPARENT); setStroke(dp(1), line) }
        }
        setPadding(dp(18), 0, dp(18), 0)
        setOnClickListener { onClick() }
    }

    private fun addButton(s: String, primary: Boolean = false, onClick: () -> Unit) =
        body.addView(button(s, primary, onClick), LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(44)).apply { topMargin = dp(8) })

    private fun switch(label: String, value: Boolean, onChange: (Boolean) -> Unit) = body.addView(Switch(this).apply {
        text = label
        textSize = 15f
        setTextColor(ink)
        isChecked = value
        setPadding(0, dp(10), 0, dp(10))
        setOnCheckedChangeListener { _, b -> onChange(b); SubtwinService.instance?.refresh() }
    })

    private fun field(label: String, value: String, hint: String = "", secret: Boolean = false, onChange: (String) -> Unit) {
        body.addView(TextView(this).apply {
            text = label
            textSize = 13f
            setTextColor(dim)
            setPadding(0, dp(10), 0, 0)
        })
        body.addView(EditText(this).apply {
            setText(value)
            this.hint = hint
            setHintTextColor(Color.rgb(100, 94, 140))
            setTextColor(ink)
            textSize = 15f
            isSingleLine = true
            inputType = if (secret) InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            else InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
                override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
                override fun afterTextChanged(s: Editable?) = onChange(s?.toString() ?: "")
            })
        })
    }

    private fun spinner(labels: List<String>, selected: Int, onPick: (Int) -> Unit): Spinner {
        val sp = Spinner(this)
        val ad = object : ArrayAdapter<String>(this, android.R.layout.simple_spinner_item, labels) {
            override fun getView(position: Int, convertView: View?, parent: ViewGroup): View =
                (super.getView(position, convertView, parent) as TextView).apply { setTextColor(ink); textSize = 15f }
        }
        ad.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        sp.adapter = ad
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

    // ---------------------------------------------------------------- tabs

    private fun startTab() {
        val on = serviceOn()
        para(getString(if (on) R.string.status_on else R.string.status_off), if (on) teal else coral, 17f)
        if (!on) {
            addButton(getString(R.string.open_accessibility), true) { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
            para(getString(R.string.restricted_hint))
            addButton(getString(R.string.open_app_info)) {
                startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
            }
        }
        para(getString(R.string.how_to), ink)
        divider()
        switch(getString(R.string.sw_enabled), prefs.enabled) { prefs.enabled = it }
        switch(getString(R.string.sw_learn), prefs.showLearn) { prefs.showLearn = it }
        switch(getString(R.string.sw_mine), prefs.showMine) { prefs.showMine = it }
        switch(getString(R.string.sw_reading), prefs.showReading) { prefs.showReading = it }
        switch(getString(R.string.sw_reading_unknown), prefs.readingUnknownOnly) { prefs.readingUnknownOnly = it }
        heading(getString(R.string.text_size))
        val sizeLabel = para("${prefs.textSize}", ink)
        body.addView(SeekBar(this).apply {
            max = 20
            progress = prefs.textSize - 12
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(s: SeekBar?, p: Int, user: Boolean) {
                    prefs.textSize = p + 12
                    sizeLabel.text = "${p + 12}"
                    SubtwinService.instance?.refresh()
                }
                override fun onStartTrackingTouch(s: SeekBar?) {}
                override fun onStopTrackingTouch(s: SeekBar?) {}
            })
        })
    }

    private fun langsTab() {
        heading(getString(R.string.pairs_title))
        para(getString(R.string.pairs_hint))
        val pairs = prefs.pairs
        pairs.forEachIndexed { i, p ->
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(0, dp(8), 0, dp(8))
            }
            row.addView(TextView(this).apply {
                text = "${Langs.label(p.learn)}\n→ ${Langs.label(p.mine)}"
                textSize = 15f
                setTextColor(if (i == prefs.activePair) gold else ink)
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            if (i == prefs.activePair) {
                row.addView(TextView(this).apply { text = getString(R.string.pair_active); setTextColor(gold); textSize = 13f })
            } else {
                row.addView(button(getString(R.string.pair_use)) { prefs.activePair = i; show(1) },
                    LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(38)))
            }
            if (pairs.size > 1) {
                row.addView(button(getString(R.string.remove)) {
                    val l = prefs.pairs.toMutableList()
                    l.removeAt(i)
                    prefs.pairs = l
                    prefs.activePair = 0
                    show(1)
                }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(38)).apply { marginStart = dp(6) })
            }
            body.addView(row)
            divider()
        }
        heading(getString(R.string.pair_add))
        val labels = Langs.ALL.map { "${it.native} (${it.en})" }
        var learn = Langs.ALL.indexOfFirst { it.code == "ar" }.coerceAtLeast(0)
        var mine = Langs.ALL.indexOfFirst { it.code == "el" }.coerceAtLeast(0)
        para(getString(R.string.pair_learn))
        spinner(labels, learn) { learn = it }
        para(getString(R.string.pair_mine))
        spinner(labels, mine) { mine = it }
        addButton(getString(R.string.pair_add), true) {
            val np = Prefs.Pair(Langs.ALL[learn].code, Langs.ALL[mine].code)
            if (np.learn != np.mine && prefs.pairs.none { it == np }) prefs.pairs = prefs.pairs + np
            show(1)
        }
    }

    private fun providerBlock(
        id: String, needsKey: Boolean, editableBase: Boolean, defaultModel: String, keyUrl: String,
        models: List<String> = emptyList(), voice: String? = null,
    ) {
        if (editableBase) field(getString(R.string.server), prefs.baseUrl(id), "http://") { prefs.setBaseUrl(id, it) }
        if (needsKey || editableBase) field(getString(R.string.api_key), prefs.key(id), if (needsKey) "" else "(optional)", secret = true) { prefs.setKey(id, it) }
        val modelHint = if (defaultModel.isNotBlank()) getString(R.string.default_value, defaultModel) else ""
        field(getString(R.string.model), prefs.model(id), modelHint) { prefs.setModel(id, it) }
        if (models.size > 1) para(models.joinToString("  ·  "), dim, 12f)
        if (voice != null) field(getString(R.string.voice), prefs.voice(id), if (voice.isNotBlank()) getString(R.string.default_value, voice) else "") { prefs.setVoice(id, it) }
        if (keyUrl.isNotBlank()) addButton(getString(R.string.get_key)) { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(keyUrl))) }
    }

    private fun translateTab() {
        heading(getString(R.string.tr_provider))
        val list = Providers.TRANSLATE
        spinner(list.map { "${groupName(it.tier)} · ${it.name}" }, list.indexOfFirst { it.id == prefs.trProvider }) {
            prefs.trProvider = list[it].id
            show(2)
        }
        val p = Providers.tr(prefs.trProvider)
        if (p.kind != "google") providerBlock(p.id, p.needsKey, p.editableBase, p.defaultModel, p.keyUrl, p.models)
        val result = TextView(this)
        addButton(getString(R.string.test), true) {
            result.text = "…"
            io.execute {
                val msg = try {
                    Translator(prefs).translate("你好，很高兴认识你。", prefs.pair.mine)
                } catch (e: Exception) {
                    "⚠ ${e.message}"
                }
                runOnUiThread { result.text = msg }
            }
        }
        body.addView(result.apply { setTextColor(gold); textSize = 15f; setPadding(0, dp(8), 0, 0) })
        para(getString(R.string.keys_note))

        divider()
        heading(getString(R.string.ai_provider))
        val ai = Providers.AI
        val labels = listOf(getString(R.string.ai_same)) + ai.map { "${groupName(it.tier)} · ${it.name}" }
        spinner(labels, ai.indexOfFirst { it.id == prefs.aiProvider } + 1) {
            prefs.aiProvider = if (it == 0) "" else ai[it - 1].id
            show(2)
        }
        val aiP = prefs.aiProvider
        if (aiP.isNotBlank() && aiP != prefs.trProvider) {
            val q = Providers.tr(aiP)
            providerBlock(q.id, q.needsKey, q.editableBase, q.defaultModel, q.keyUrl, q.models)
        }
    }

    private fun voiceTab() {
        switch(getString(R.string.sw_tts), prefs.ttsOn) { prefs.ttsOn = it }
        switch(getString(R.string.sw_tap_speak), prefs.tapSpeak) { prefs.tapSpeak = it }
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
        heading(getString(R.string.tts_provider))
        val list = Providers.SPEECH
        spinner(list.map { "${groupName(it.tier)} · ${it.name}" }, list.indexOfFirst { it.id == prefs.ttsProvider }) {
            prefs.ttsProvider = list[it].id
            show(3)
        }
        val p = Providers.tts(prefs.ttsProvider)
        if (p.kind != "phone") {
            providerBlock(p.id, p.needsKey, p.editableBase, p.defaultModel, p.keyUrl, voice = p.defaultVoice)
            if (p.kind == "elevenlabs") {
                val out = TextView(this)
                addButton(getString(R.string.load_voices)) {
                    out.text = "…"
                    io.execute {
                        val r = try {
                            val v = Speaker(this, prefs).elevenVoices(prefs.key(p.id))
                            if (prefs.voice(p.id).isBlank() && v.isNotEmpty()) prefs.setVoice(p.id, v[0].first)
                            v.joinToString("\n") { "${it.second}: ${it.first}" }
                        } catch (e: Exception) {
                            "⚠ ${e.message}"
                        }
                        runOnUiThread { out.text = r }
                    }
                }
                body.addView(out.apply { setTextColor(dim); textSize = 13f; setTextIsSelectable(true) })
            }
        }
        addButton(getString(R.string.test), true) {
            val pair = prefs.pair
            val sample = when {
                Langs.isZh(pair.learn) -> "你好，很高兴认识你。"
                Langs.same(pair.learn, "es") -> "Hola, mucho gusto."
                else -> "Hello, nice to meet you."
            }
            val sp = Speaker(this, prefs)
            sp.onError = { msg -> runOnUiThread { para("⚠ $msg", coral) } }
            sp.speak(sample, pair.learn, if (prefs.fixedSpeed > 0) prefs.fixedSpeed else 1f)
        }
        para(getString(R.string.keys_note))
    }

    private fun wordsTab() {
        val all = Words.all()
        if (all.isEmpty()) {
            para(getString(R.string.words_empty), dim, 15f)
            return
        }
        addButton(getString(R.string.words_export), true) {
            startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).apply {
                type = "text/csv"
                putExtra(Intent.EXTRA_SUBJECT, "Subtwin words")
                putExtra(Intent.EXTRA_TEXT, Words.csv())
            }, getString(R.string.words_export)))
        }
        var lastLang = ""
        for (w in all.sortedWith(compareBy({ it.lang }, { -it.time }))) {
            if (w.lang != lastLang) {
                heading(Langs.label(w.lang))
                lastLang = w.lang
            }
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(0, dp(6), 0, dp(6))
            }
            val col = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
            col.addView(TextView(this).apply {
                text = w.word
                textSize = 22f
                setTextColor(ink)
                typeface = Typeface.DEFAULT_BOLD
            })
            if (w.reading.isNotBlank()) col.addView(TextView(this).apply { text = w.reading; textSize = 14f; setTextColor(teal) })
            if (w.translation.isNotBlank()) col.addView(TextView(this).apply { text = w.translation; textSize = 15f; setTextColor(gold) })
            row.addView(col, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            if (w.known) row.addView(TextView(this).apply { text = getString(R.string.known_badge); textSize = 12f; setTextColor(dim); setPadding(dp(6), 0, dp(6), 0) })
            row.addView(button("✕") { Words.remove(w) }, LinearLayout.LayoutParams(dp(44), dp(38)))
            body.addView(row)
            divider()
        }
    }
}
