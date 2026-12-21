package app.subtwin

import android.content.Context
import java.text.BreakIterator
import java.util.Locale

/** "Nice to meet you" for the preview of the panel in Settings. */
object Sample {
    private val TEXT = mapOf(
        "zh-CN" to "很高兴认识你！", "zh-TW" to "很高興認識你！", "en" to "Nice to meet you!", "ja" to "はじめまして、よろしく！",
        "ko" to "만나서 반가워요!", "es" to "¡Encantado de conocerte!", "fr" to "Ravi de te rencontrer !", "de" to "Schön, dich kennenzulernen!",
        "ru" to "Приятно познакомиться!", "pt" to "Prazer em conhecer você!", "it" to "Piacere di conoscerti!", "ar" to "سعيد بلقائك!",
        "hi" to "आपसे मिलकर खुशी हुई!", "id" to "Senang bertemu denganmu!", "th" to "ยินดีที่ได้รู้จัก", "vi" to "Rất vui được gặp bạn!",
        "nl" to "Leuk je te ontmoeten!", "pl" to "Miło cię poznać!", "tr" to "Tanıştığımıza memnun oldum!", "uk" to "Приємно познайомитися!",
        "sv" to "Trevligt att träffas!", "da" to "Hyggeligt at møde dig!", "no" to "Hyggelig å møte deg!", "fi" to "Hauska tavata!",
        "cs" to "Rád tě poznávám!", "el" to "Χαίρομαι που σε γνωρίζω!", "hu" to "Örülök, hogy megismertelek!", "ro" to "Îmi pare bine de cunoștință!",
        "bg" to "Приятно ми е да се запознаем!", "sk" to "Teší ma, že ťa spoznávam!", "sl" to "Lepo te je spoznati!", "hr" to "Drago mi je!",
        "sr" to "Драго ми је!", "lt" to "Malonu susipažinti!", "lv" to "Prieks iepazīties!", "et" to "Meeldiv tutvuda!",
        "iw" to "נעים להכיר!", "fa" to "از آشنایی با شما خوشبختم!", "bn" to "আপনার সাথে দেখা হয়ে ভালো লাগল!", "ta" to "உங்களைச் சந்தித்ததில் மகிழ்ச்சி!",
        "te" to "మిమ్మల్ని కలవడం సంతోషం!", "mr" to "तुम्हाला भेटून आनंद झाला!", "ur" to "آپ سے مل کر خوشی ہوئی!", "ms" to "Gembira bertemu anda!",
        "fil" to "Ikinagagalak kitang makilala!", "sw" to "Nimefurahi kukutana nawe!", "ca" to "Encantat de conèixer-te!",
    )

    fun line(lang: String): String = TEXT[lang] ?: TEXT.entries.firstOrNull { Langs.same(it.key, lang) }?.value ?: TEXT.getValue("en")

    /** The sample cut into words with their reading, as the panel does it. Loads the Chinese dictionary: not on the main thread. */
    fun tokens(ctx: Context, lang: String): List<Token> {
        val text = line(lang)
        if (Langs.isZh(lang)) {
            ZhDict.load(ctx)
            return ZhDict.segment(text)
        }
        val it = BreakIterator.getWordInstance(Locale.forLanguageTag(lang))
        it.setText(text)
        val out = mutableListOf<Token>()
        var start = it.first()
        var end = it.next()
        while (end != BreakIterator.DONE) {
            val w = text.substring(start, end)
            out.add(Token(w, if (Translit.needsReading(w)) Translit.romanize(w, lang).ifBlank { null } else null, null))
            start = end
            end = it.next()
        }
        return out
    }
}
