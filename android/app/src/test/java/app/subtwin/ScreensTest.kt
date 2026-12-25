package app.subtwin

import android.app.AlertDialog
import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * Opens every tab with every section, taps what can be tapped, and turns the phone.
 * With SUBTWIN_SHOTS=<folder> in the environment it also saves a picture of each.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w393dp-h851dp-420dpi")
class ScreensTest {
    private fun views(v: View): Sequence<View> = sequence {
        yield(v)
        if (v is ViewGroup) for (i in 0 until v.childCount) yieldAll(views(v.getChildAt(i)))
    }

    private fun texts(v: View) = views(v).filterIsInstance<TextView>()
    private fun shown(v: View) = generateSequence(v) { it.parent as? View }.all { it.visibility == View.VISIBLE }

    private fun click(root: View, text: String) {
        val t = texts(root).firstOrNull { it.text.toString() == text && shown(it) } ?: throw AssertionError("no \"$text\"")
        generateSequence<View>(t) { it.parent as? View }.first { it.hasOnClickListeners() }.performClick()
        settle()
    }

    private fun settle() {
        repeat(3) {
            Thread.sleep(60)
            shadowOf(android.os.Looper.getMainLooper()).idleFor(50, TimeUnit.MILLISECONDS)
        }
    }

    /** The whole page, also the part below the screen. */
    private fun shoot(name: String, v: View, width: Int = 1032) {
        val dir = System.getenv("SUBTWIN_SHOTS") ?: return
        v.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED))
        v.layout(0, 0, v.measuredWidth, v.measuredHeight)
        val b = Bitmap.createBitmap(v.measuredWidth, maxOf(1, v.measuredHeight), Bitmap.Config.ARGB_8888)
        Canvas(b).apply { drawColor(0xFF120E26.toInt()); v.draw(this) }
        File(dir, "$name.png").outputStream().use { b.compress(Bitmap.CompressFormat.PNG, 90, it) }
    }

    private fun page(a: MainActivity): LinearLayout {
        val f = MainActivity::class.java.getDeclaredField("body").apply { isAccessible = true }
        return f.get(a) as LinearLayout
    }

    private fun walk(lang: String) {
        RuntimeEnvironment.setQualifiers("+$lang")
        val c = Robolectric.buildActivity(MainActivity::class.java).setup()
        val a = c.get()
        val root = a.window.decorView
        for ((i, tab) in listOf(R.string.tab_start, R.string.tab_langs, R.string.tab_translate, R.string.tab_voice, R.string.tab_words, R.string.tab_support, R.string.tab_about).withIndex()) {
            click(root, a.getString(tab))
            if (i == 0) for (s in listOf(R.string.style_title, R.string.sec_place, R.string.apps_title, R.string.ocr_title, R.string.diag_title)) click(root, a.getString(s))
            settle()
            assertTrue("$lang tab $i is empty", texts(page(a)).count { shown(it) } > 3)
            shoot("$lang-$i", page(a))
        }
        c.pause().stop().destroy()
    }

    @Test
    fun everyTabInEnglish() = walk("en")

    /** 0.9.1 and 0.9.2 closed at once on Android 11 and newer; nothing had opened them. */
    @Test
    @Config(sdk = [26, 30, 33, 35])
    fun opensOnOldAndNewAndroid() {
        val c = Robolectric.buildActivity(MainActivity::class.java).setup()
        assertTrue(page(c.get()).childCount > 3)
        c.pause().stop().destroy()
    }

    @Test
    fun everyTabInOtherLanguages() = listOf("el", "de", "ru", "ja", "zh-rCN", "ta", "in", "tl").forEach { walk(it) }

    @Test
    fun aWordBeingTypedSurvivesTheList() {
        val c = Robolectric.buildActivity(MainActivity::class.java).setup()
        val a = c.get()
        val root = a.window.decorView
        click(root, a.getString(R.string.tab_words))
        val f = views(page(a)).filterIsInstance<EditText>().first { shown(it) }
        f.setText("half a wo")
        Words.save("你好", "zh-CN", "nǐ hǎo", "hello", false, "你好，世界。", "Hello, world.")
        Words.save("世界", "zh-CN", "shì jiè", "world", true)
        settle()
        assertTrue(texts(page(a)).any { it.text.toString() == "你好" && shown(it) })
        assertEquals("half a wo", views(page(a)).filterIsInstance<EditText>().first { shown(it) }.text.toString())
        shoot("words", page(a))
        // Tap the word, correct its meaning.
        click(root, "你好")
        val d = ShadowDialog.getLatestDialog() as AlertDialog
        val fields = views(d.window!!.decorView).filterIsInstance<EditText>().toList()
        fields[1].setText("hi")
        shoot("edit", d.window!!.decorView, 900)
        d.getButton(AlertDialog.BUTTON_POSITIVE).performClick()
        settle()
        assertEquals("hi", Words.find("你好", "zh-CN")?.translation)
        // Remove it, and take that back.
        val x = texts(page(a)).first { it.text.toString() == "✕" }
        x.performClick()
        settle()
        (ShadowDialog.getLatestDialog() as AlertDialog).getButton(AlertDialog.BUTTON_POSITIVE).performClick()
        settle()
        assertEquals(1, Words.all().size)
        click(root, a.getString(R.string.undo))
        assertEquals(2, Words.all().size)
        c.pause().stop().destroy()
    }

    @Test
    fun aPairFromTheSearchableList() {
        val c = Robolectric.buildActivity(MainActivity::class.java).setup()
        val a = c.get()
        val root = a.window.decorView
        click(root, a.getString(R.string.tab_langs))
        texts(page(a)).first { it.text.toString().endsWith("\u25be") }.performClick()
        settle()
        val d = ShadowDialog.getLatestDialog() as AlertDialog
        val v = d.window!!.decorView
        views(v).filterIsInstance<EditText>().first().setText("greek")
        settle()
        val list = views(v).filterIsInstance<android.widget.ListView>().first()
        assertEquals(1, list.adapter.count)
        shoot("langs-dialog", v, 900)
        list.performItemClick(list.adapter.getView(0, null, list), 0, 0)
        settle()
        views(page(a)).filterIsInstance<android.widget.Button>().last { it.text.toString() == a.getString(R.string.pair_add) }.performClick()
        settle()
        assertNotNull(Prefs(a).pairs.firstOrNull { it.learn == "el" })
        c.pause().stop().destroy()
    }
}
