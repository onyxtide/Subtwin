package app.subtwin

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The extension's 1.8.4/1.8.5 source handling, as ported: "mm" fillers and rolling context. */
class SourceTest {
    @Test
    fun mmBecomesHmm() {
        assertEquals("hmm.", Translator.cleanAsr("mm."))
        assertEquals("hmm, okay", Translator.cleanAsr("Mmm, okay"))
        assertEquals("well hmm I think", Translator.cleanAsr("well mm I think"))
        assertEquals("cut 5 mm off", Translator.cleanAsr("cut 5 mm off"))
        assertEquals("comment", Translator.cleanAsr("comment"))
    }

    @Test
    fun fillers() {
        assertTrue(Translator.isFiller("hmm."))
        assertTrue(Translator.isFiller(" Uh... "))
        assertFalse(Translator.isFiller("hmm, okay"))
    }

    @Test
    fun contextKeepsLastThreeWithoutTheLine() {
        val ctx = listOf(Ctx("a"), Ctx("b", "B"), Ctx("c", "C"), Ctx("d  e", "D"), Ctx("now"))
        val out = Translator.cleanContext(ctx, "now")
        assertEquals(listOf("b", "c", "d e"), out.map { it.s })
        val block = Translator.contextBlock(out, "Greek")
        assertTrue(block.contains("Earlier: c\nIn Greek: C"))
        assertEquals("", Translator.contextBlock(emptyList(), "Greek"))
    }
}
