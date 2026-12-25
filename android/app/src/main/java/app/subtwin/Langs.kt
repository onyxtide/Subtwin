package app.subtwin

/** Generated from the extension's languages.js by hand-run node script. */
object Langs {
    data class Lang(val code: String, val native: String, val en: String, val deepl: String?)

    val ALL = listOf(
        Lang("zh-CN", "中文（简体）", "Simplified Chinese", "ZH-HANS"),
        Lang("zh-TW", "中文（繁體）", "Traditional Chinese", "ZH-HANT"),
        Lang("en", "English", "English", "EN-US"),
        Lang("ja", "日本語", "Japanese", "JA"),
        Lang("ko", "한국어", "Korean", "KO"),
        Lang("es", "Español", "Spanish", "ES"),
        Lang("fr", "Français", "French", "FR"),
        Lang("de", "Deutsch", "German", "DE"),
        Lang("ru", "Русский", "Russian", "RU"),
        Lang("pt", "Português", "Portuguese", "PT-BR"),
        Lang("it", "Italiano", "Italian", "IT"),
        Lang("ar", "العربية", "Arabic", "AR"),
        Lang("hi", "हिन्दी", "Hindi", "HI"),
        Lang("id", "Bahasa Indonesia", "Indonesian", "ID"),
        Lang("th", "ไทย", "Thai", "TH"),
        Lang("vi", "Tiếng Việt", "Vietnamese", "VI"),
        Lang("nl", "Nederlands", "Dutch", "NL"),
        Lang("pl", "Polski", "Polish", "PL"),
        Lang("tr", "Türkçe", "Turkish", "TR"),
        Lang("uk", "Українська", "Ukrainian", "UK"),
        Lang("sv", "Svenska", "Swedish", "SV"),
        Lang("da", "Dansk", "Danish", "DA"),
        Lang("no", "Norsk", "Norwegian", "NB"),
        Lang("fi", "Suomi", "Finnish", "FI"),
        Lang("cs", "Čeština", "Czech", "CS"),
        Lang("el", "Ελληνικά", "Greek", "EL"),
        Lang("hu", "Magyar", "Hungarian", "HU"),
        Lang("ro", "Română", "Romanian", "RO"),
        Lang("bg", "Български", "Bulgarian", "BG"),
        Lang("sk", "Slovenčina", "Slovak", "SK"),
        Lang("sl", "Slovenščina", "Slovenian", "SL"),
        Lang("hr", "Hrvatski", "Croatian", "HR"),
        Lang("sr", "Српски", "Serbian", "SR"),
        Lang("lt", "Lietuvių", "Lithuanian", "LT"),
        Lang("lv", "Latviešu", "Latvian", "LV"),
        Lang("et", "Eesti", "Estonian", "ET"),
        Lang("iw", "עברית", "Hebrew", "HE"),
        Lang("fa", "فارسی", "Persian", "FA"),
        Lang("bn", "বাংলা", "Bengali", "BN"),
        Lang("ta", "தமிழ்", "Tamil", "TA"),
        Lang("te", "తెలుగు", "Telugu", "TE"),
        Lang("mr", "मराठी", "Marathi", "MR"),
        Lang("ur", "اردو", "Urdu", "UR"),
        Lang("ms", "Bahasa Melayu", "Malay", "MS"),
        Lang("fil", "Filipino", "Filipino", "TL"),
        Lang("sw", "Kiswahili", "Swahili", "SW"),
        Lang("af", "Afrikaans", "Afrikaans", "AF"),
        Lang("ca", "Català", "Catalan", "CA"),
        Lang("eu", "Euskara", "Basque", "EU"),
        Lang("is", "Íslenska", "Icelandic", "IS"),
        Lang("am", "አማርኛ", "Amharic", null),
        Lang("ti", "ትግርኛ", "Tigrinya", null),
        Lang("mt", "Malti", "Maltese", null),
        Lang("yi", "ייִדיש", "Yiddish", null),
        Lang("ps", "پښتو", "Pashto", null),
        Lang("ckb", "کوردیی ناوەندی", "Central Kurdish (Sorani)", null),
        Lang("ku", "Kurdî", "Kurdish (Kurmanji)", null),
        Lang("ug", "ئۇيغۇرچە", "Uyghur", null),
        Lang("sd", "سنڌي", "Sindhi", null),
        Lang("ka", "ქართული", "Georgian", null),
        Lang("hy", "Հայերեն", "Armenian", null),
        Lang("ne", "नेपाली", "Nepali", null),
        Lang("pa", "ਪੰਜਾਬੀ", "Punjabi", null),
        Lang("gu", "ગુજરાતી", "Gujarati", null),
        Lang("kn", "ಕನ್ನಡ", "Kannada", null),
        Lang("ml", "മലയാളം", "Malayalam", null),
        Lang("or", "ଓଡ଼ିଆ", "Odia", null),
        Lang("si", "සිංහල", "Sinhala", null),
        Lang("km", "ខ្មែរ", "Khmer", null),
        Lang("lo", "ລາວ", "Lao", null),
        Lang("my", "မြန်မာ", "Burmese", null),
        Lang("bo", "བོད་སྐད", "Tibetan", null),
        Lang("mn", "Монгол", "Mongolian", null),
        Lang("kk", "Қазақ", "Kazakh", null),
        Lang("ky", "Кыргызча", "Kyrgyz", null),
        Lang("tg", "Тоҷикӣ", "Tajik", null),
        Lang("uz", "Oʻzbek", "Uzbek", null),
        Lang("az", "Azərbaycan", "Azerbaijani", null),
        Lang("be", "Беларуская", "Belarusian", null),
        Lang("mk", "Македонски", "Macedonian", null),
        Lang("yue", "粵語", "Cantonese", null),
        Lang("la", "Latina", "Latin", null),
        Lang("ha", "Hausa", "Hausa", null),
        Lang("yo", "Yorùbá", "Yoruba", null),
        Lang("zu", "isiZulu", "Zulu", null),
        Lang("so", "Soomaali", "Somali", null),
    )

    fun get(code: String): Lang? = ALL.firstOrNull { it.code == code } ?: ALL.firstOrNull { same(it.code, code) }

    fun en(code: String) = get(code)?.en ?: code

    /** "English", not "English (English)"; one set of brackets for Chinese. */
    fun label(code: String) = get(code)?.let { if (it.native.equals(it.en, true)) it.native else "${it.native} · ${it.en}" } ?: code

    /** Same base language, ignoring script/region: zh-CN ~ zh, es ~ es-419. */
    fun same(a: String?, b: String?): Boolean {
        if (a == null || b == null) return false
        return base(a) == base(b)
    }

    /**
     * One code per language: Android, ML Kit and Google write some of them differently
     * (he and iw, nb and no, id and in, tl and fil), so a Norwegian phone got English as
     * its own language and Hebrew subtitles counted as a third language.
     */
    fun base(code: String): String = when (val b = code.replace('_', '-').substringBefore('-').lowercase()) {
        "he" -> "iw"
        "nb", "nn" -> "no"
        "in" -> "id"
        "tl" -> "fil"
        "ji" -> "yi"
        "cmn" -> "zh"
        else -> b
    }

    /** Languages whose letters ML Kit on the phone cannot read: Greek, Cyrillic, Arabic, Hebrew, Thai and more. */
    private val NO_LOCAL_OCR = setOf(
        "el", "ru", "uk", "bg", "sr", "mk", "be", "kk", "ky", "mn", "tg", "ar", "iw", "fa", "ur", "ps",
        "th", "lo", "km", "my", "hy", "ka", "am", "ti", "bn", "ta", "te", "kn", "ml", "gu", "pa", "si", "or",
    )

    fun noLocalOcr(code: String): Boolean = base(code) in NO_LOCAL_OCR

    fun isZh(code: String?) = code != null && code.lowercase().startsWith("zh")
}
