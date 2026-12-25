package app.subtwin

import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.view.View
import android.view.ViewGroup
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.TimeUnit

/** What the app keeps: lists of models and voices, shared keys, a voice per service. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w393dp-h851dp-420dpi")
class SettingsTest {
    private fun prefs() = Prefs(RuntimeEnvironment.getApplication())

    private fun views(v: View): Sequence<View> = sequence {
        yield(v)
        if (v is ViewGroup) for (i in 0 until v.childCount) yieldAll(views(v.getChildAt(i)))
    }

    private fun page(a: MainActivity) = MainActivity::class.java.getDeclaredField("body").apply { isAccessible = true }.get(a) as LinearLayout
    private fun has(a: MainActivity, s: String) = views(page(a)).filterIsInstance<TextView>().any { it !is android.widget.EditText && it.text.toString() == s }
    private fun tap(a: MainActivity, s: String) {
        val t = views(a.window.decorView).filterIsInstance<TextView>().first { it !is android.widget.EditText && it.text.toString() == s }
        generateSequence<View>(t) { it.parent as? View }.first { it.hasOnClickListeners() }.performClick()
        idle()
    }

    private fun idle(until: () -> Boolean = { true }) {
        var n = 0
        do {
            Thread.sleep(40)
            shadowOf(android.os.Looper.getMainLooper()).idleFor(50, TimeUnit.MILLISECONDS)
        } while (!until() && n++ < 100)
    }

    /** Mario's report: after a while, or after another language pair, the models had to be loaded again. */
    @Test
    fun loadedModelsStay() {
        val ok = java.util.concurrent.atomic.AtomicBoolean(true)
        val server = ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"))
        kotlin.concurrent.thread(isDaemon = true) {
            while (!server.isClosed) try {
                server.accept().use { x ->
                    val from = x.getInputStream().bufferedReader()
                    while (!from.readLine().isNullOrEmpty()) Unit
                    val body = if (ok.get()) """{"data":[${(1..20).joinToString(",") { "{\"id\":\"model-$it\"}" }}]}""" else "{}"
                    x.getOutputStream().write("HTTP/1.1 ${if (ok.get()) "200 OK" else "500 Oops"}\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n$body".toByteArray())
                }
            } catch (_: java.io.IOException) {
            }
        }
        try {
            prefs().apply {
                trProvider = "custom"
                setBaseUrl("custom", "http://127.0.0.1:${server.localPort}/v1")
                setModel("custom", "model-17")
            }
            var c = Robolectric.buildActivity(MainActivity::class.java).setup()
            var a = c.get()
            tap(a, a.getString(R.string.tab_translate))
            assertFalse(has(a, "model-1"))
            tap(a, a.getString(R.string.load_models))
            idle { has(a, "model-17") }
            // The one in use is on top, the rest behind Show more.
            assertTrue(has(a, "model-17"))
            assertFalse(has(a, "model-20"))
            tap(a, a.getString(R.string.words_more, 8))
            assertTrue(has(a, "model-20"))
            // Another tab and back.
            tap(a, a.getString(R.string.tab_langs))
            tap(a, a.getString(R.string.tab_translate))
            assertTrue(has(a, "model-17"))
            c.pause().stop().destroy()
            // Another language pair, and the app closed and opened again.
            prefs().apply { pairs = listOf(Prefs.Pair("es", "el"), Prefs.Pair("zh-CN", "en")); activePair = 1 }
            c = Robolectric.buildActivity(MainActivity::class.java).setup()
            a = c.get()
            tap(a, a.getString(R.string.tab_translate))
            assertTrue(has(a, "model-17"))
            // A refresh that fails says so and keeps the list.
            ok.set(false)
            tap(a, a.getString(R.string.reload_list))
            idle { views(page(a)).filterIsInstance<TextView>().any { it.text.startsWith("⚠") } }
            assertTrue(views(page(a)).filterIsInstance<TextView>().any { it.text.startsWith("⚠") })
            assertTrue(has(a, "model-17"))
            assertEquals("model-17", prefs().model("custom"))
            c.pause().stop().destroy()
            // Another key is another account: its list is not known yet.
            prefs().setKey("custom", "other")
            assertTrue(prefs().loaded("models", "custom").isEmpty())
        } finally {
            server.close()
        }
    }

    @Test
    fun oneKeyForTheServicesOfACompany() {
        val p = prefs()
        assertNull(p.keyFrom("grok-tts"))
        p.setKey("grok", "xai-1")
        assertEquals("grok", p.keyFrom("grok-tts"))
        assertEquals("xai-1", p.keyFor("grok-tts"))
        p.setKey("grok-tts", "xai-2")
        assertEquals("xai-2", p.keyFor("grok-tts"))
        assertEquals("xai-1", p.keyFor("grok"))
        // A server of your own: its key stays with it, and it gets no other.
        p.setKey("openai", "sk-1")
        p.setBaseUrl("openai", "https://my.server/v1")
        assertEquals("", p.keyFor("openai-tts"))
        assertEquals("", p.keyFor("deepl"))
    }

    @Test
    fun everyServiceKeepsItsWordVoice() {
        val p = prefs()
        p.wordTts = "elevenlabs"
        p.wordVoice = "abc"
        p.wordTts = "grok-tts"
        assertEquals("", p.wordVoice)
        p.wordVoice = "ara"
        p.wordTts = "elevenlabs"
        assertEquals("abc", p.wordVoice)
        p.wordTts = "grok-tts"
        assertEquals("ara", p.wordVoice)
    }

    @Test
    fun socialAppsStartOffAndAreNotInTheBackup() {
        val p = prefs()
        assertTrue(p.socialOn.isEmpty())
        val c = Robolectric.buildActivity(MainActivity::class.java).setup()
        val a = c.get()
        tap(a, a.getString(R.string.apps_title))
        views(page(a)).filterIsInstance<android.widget.Switch>().first { it.text == "Instagram" }.performClick()
        idle()
        assertEquals(setOf(Apps.IG), prefs().socialOn)
        assertFalse(p.phoneSettings().toString().contains("instagram"))
        c.pause().stop().destroy()
    }

    /** Google Play: no payment links. The build from the website has them, with the donate link. */
    @Test
    fun theSupportTab() {
        val c = Robolectric.buildActivity(MainActivity::class.java).setup()
        val a = c.get()
        tap(a, a.getString(R.string.tab_support))
        assertTrue(has(a, a.getString(R.string.support_title)))
        assertEquals(BuildConfig.SHOW_SUPPORT_LINKS, has(a, "PayPal"))
        assertEquals(BuildConfig.SHOW_SUPPORT_LINKS, has(a, "Ko-fi"))
        assertEquals(!BuildConfig.SHOW_SUPPORT_LINKS, has(a, a.getString(R.string.support_rate)))
        fun opened(s: String): android.content.Intent {
            views(page(a)).filterIsInstance<Button>().first { it.text.toString() == s }.performClick()
            return shadowOf(a).nextStartedActivity
        }
        if (BuildConfig.SHOW_SUPPORT_LINKS) {
            assertEquals("https://www.paypal.com/donate/?hosted_button_id=WET87U6YLULZG", opened("PayPal").dataString)
            assertEquals("https://ko-fi.com/mariokade", opened("Ko-fi").dataString)
        } else assertEquals("market://details?id=app.subtwin", opened(a.getString(R.string.support_rate)).dataString)
        val sent = opened(a.getString(R.string.support_share)).getParcelableExtra<android.content.Intent>(android.content.Intent.EXTRA_INTENT)!!
        val link = if (BuildConfig.SHOW_SUPPORT_LINKS) "https://subtwin.stream" else "https://play.google.com/store/apps/details?id=app.subtwin"
        assertTrue(sent.getStringExtra(android.content.Intent.EXTRA_TEXT)!!.endsWith(link))
        c.pause().stop().destroy()
    }

    /** Both lines grow together, a tap at a time. */
    @Test
    fun plusAndMinusGrowBothLines() {
        prefs().textSize = 20
        val c = Robolectric.buildActivity(MainActivity::class.java).setup()
        val a = c.get()
        tap(a, a.getString(R.string.tab_start))
        tap(a, a.getString(R.string.sec_place))
        val panel = views(page(a)).filterIsInstance<OverlayView>().last()
        fun size(paint: String): Float {
            panel.measure(View.MeasureSpec.makeMeasureSpec(1000, View.MeasureSpec.AT_MOST), View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED))
            return (OverlayView::class.java.getDeclaredField(paint).apply { isAccessible = true }.get(panel) as android.graphics.Paint).textSize
        }
        fun press(sign: String) {
            views(page(a)).first { it.contentDescription == "${a.getString(R.string.text_size)} $sign" }.performClick()
            idle()
        }
        val learn = size("learnP")
        val mine = size("mineP")
        repeat(5) { press("+") }
        assertEquals(25, prefs().textSize)
        assertEquals(1.25f, size("learnP") / learn, 0.01f)
        assertEquals(1.25f, size("mineP") / mine, 0.01f)
        repeat(20) { press("\u2212") }
        assertEquals(12, prefs().textSize)
        c.pause().stop().destroy()
    }
}
