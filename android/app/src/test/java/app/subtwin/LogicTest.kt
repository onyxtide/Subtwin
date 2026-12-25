package app.subtwin

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LogicTest {
    @Test
    fun growingCaptions() {
        assertTrue(Logic.grows("so today we are", "so today we are going to"))
        assertTrue(Logic.grows("Well,", "Well, I think"))
        assertFalse(Logic.grows("so today we are", "another line that is longer"))
        assertFalse(Logic.grows("so today we are", "so today"))
        assertFalse(Logic.grows("", "anything"))
    }

    @Test
    fun soundDescriptionsAreNotSpoken() {
        assertEquals("", Logic.speakable("[music]"))
        assertEquals("", Logic.speakable("♪♪"))
        assertEquals("Hello there", Logic.speakable("(sighs) Hello there"))
        assertEquals("你好", Logic.speakable("（笑）你好"))
    }

    @Test
    fun oneLineAnswers() {
        assertEquals("a b", Logic.oneLine("a\n b\n"))
    }

    @Test
    fun shortLinesFollowTheVideo() {
        // "Vale, vamos" alone was read as Portuguese in a Spanish video.
        val guess = listOf("pt" to 0.6f, "es" to 0.3f)
        assertEquals("es", Logic.pickLang("Vale, vamos", guess, "es", listOf("es", "en")))
        // Nothing before it: a language of the pair when the reader finds it possible.
        assertEquals("es", Logic.pickLang("Vale, vamos", guess, "", listOf("es", "en")))
        // The same while another pair is in use, when a saved pair learns that language.
        assertEquals("es", Logic.pickLang("Vale, vamos", guess, "", listOf("zh-CN", "en", "zh-CN", "es")))
        assertEquals("pt", Logic.pickLang("Vale, vamos", guess, "", listOf("zh-CN", "en")))
        // A long and clear line is believed whatever came before.
        val sure = listOf("fr" to 0.97f)
        assertEquals("fr", Logic.pickLang("Je ne sais pas ce que tu veux dire", sure, "es", listOf("es", "en")))
        // Latin letters are never taken for the Greek of the lines before.
        assertEquals("en", Logic.pickLang("Hello", listOf("en" to 0.9f), "el", listOf("es", "en")))
        assertEquals("und", Logic.pickLang("Mm", emptyList(), "", listOf("es", "en")))
    }

    @Test
    fun sureNeedsLengthAndConfidence() {
        assertNull(Logic.sure("Hola", listOf("es" to 0.99f)))
        assertNull(Logic.sure("a line that is long enough here", listOf("en" to 0.5f)))
        assertEquals("en", Logic.sure("a line that is long enough here", listOf("en" to 0.95f)))
        assertNull(Logic.sure("konnichiwa minna-san genki desu ka", listOf("ja-Latn" to 0.95f)))
    }

    @Test
    fun languageCodesOfOneLanguage() {
        for ((a, b) in listOf("he" to "iw", "nb" to "no", "in" to "id", "tl" to "fil", "zh" to "zh-TW", "es-419" to "es")) {
            assertTrue("$a $b", Langs.same(a, b))
        }
        assertFalse(Langs.same("es", "pt"))
        assertEquals("no", Langs.get("nb")?.code)
        assertEquals("zh-TW", Langs.get("zh-TW")?.code)
    }

    @Test
    fun everySampleIsALanguageWeHave() {
        assertEquals("Nice to meet you!", Sample.line("xx"))
        assertEquals(Sample.line("no"), Sample.line("nb"))
        assertTrue(Sample.line("zh-TW") != Sample.line("zh-CN"))
    }

    @Test
    fun lettersThatNameTheirLanguage() {
        assertEquals("el", Logic.byLetters("Ναι."))
        assertEquals("el", Logic.byLetters("Ο John έφυγε."))
        assertEquals("th", Logic.byLetters("ไปไหน"))
        assertNull(Logic.byLetters("Hello, Νίκο!"))
        assertNull(Logic.byLetters("Привет"))
        assertNull(Logic.byLetters("..."))
        // Every code it can answer with is one of ours.
        for (t in listOf("ລາວ", "ខ្មែរ", "မြန်မာ", "ქართული", "Հայերեն", "தமிழ்", "తెలుగు", "ಕನ್ನಡ", "മലയാളം", "ગુજરાતી", "ਪੰਜਾਬੀ", "සිංහල")) {
            assertEquals(Logic.byLetters(t), Langs.get(Logic.byLetters(t)!!)?.code)
        }
    }
}
