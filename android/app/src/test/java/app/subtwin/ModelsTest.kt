package app.subtwin

import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.net.InetAddress
import java.net.ServerSocket

/** AI models: no thinking before a subtitle line, and an answer in the language that was asked for. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ModelsTest {
    private val server = ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"))
    private val asked = java.util.Collections.synchronizedList(ArrayList<JSONObject>())

    /** An OpenAI-style server on this computer; [answer] gives status and text for each request. */
    private fun translator(answer: (JSONObject) -> Pair<Int, String>): Translator {
        kotlin.concurrent.thread(isDaemon = true) {
            while (!server.isClosed) try {
                server.accept().use { x ->
                    val input = x.getInputStream()
                    fun line(): String = buildString {
                        while (true) {
                            val c = input.read()
                            if (c < 0 || c == '\n'.code) break
                            if (c != '\r'.code) append(c.toChar())
                        }
                    }
                    var length = 0
                    while (true) {
                        val h = line()
                        if (h.isEmpty()) break
                        if (h.startsWith("content-length:", true)) length = h.substringAfter(':').trim().toInt()
                    }
                    val req = JSONObject(String(input.readNBytes(length)))
                    asked.add(req)
                    val (code, text) = answer(req)
                    val body = (if (code == 200) JSONObject().put("choices", JSONArray().put(JSONObject().put("message", JSONObject().put("content", text))))
                    else JSONObject().put("error", JSONObject().put("message", text))).toString().toByteArray()
                    x.getOutputStream().write("HTTP/1.1 $code X\r\nContent-Type: application/json\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n".toByteArray() + body)
                }
            } catch (_: java.io.IOException) {
            }
        }
        val prefs = Prefs(RuntimeEnvironment.getApplication()).apply {
            trProvider = "custom"
            setBaseUrl("custom", "http://127.0.0.1:${server.localPort}/v1")
            setModel("custom", model)
        }
        return Translator(prefs)
    }
    private var model = "some-model"

    @After
    fun stop() = server.close()

    private fun system(r: JSONObject) = r.getJSONArray("messages").getJSONObject(0).getString("content")

    @Test
    fun wrongLanguage() {
        // Greek or English where Chinese was asked for.
        assertTrue(Logic.wrongLanguage("Πού πας;", "Πού πας;", "el", "zh-CN"))
        assertTrue(Logic.wrongLanguage("Πού πας;", "Where are you going?", "en", "zh-CN"))
        assertTrue(Logic.wrongLanguage("Come on!", "Come on!", "en", "zh-CN"))
        assertTrue(Logic.wrongLanguage("COME ON!", "COME ON!", "en", "zh-CN"))
        assertFalse(Logic.wrongLanguage("你要去哪儿？", "Πού πας;", "el", "zh-CN"))
        // Names and abbreviations stay as they are.
        assertFalse(Logic.wrongLanguage("Netflix", "Netflix", "en", "zh-CN"))
        assertFalse(Logic.wrongLanguage("John Smith!", "John Smith!", "en", "el"))
        assertFalse(Logic.wrongLanguage("OK", "OK", "en", "el"))
        assertFalse(Logic.wrongLanguage("♪", "♪", null, "el"))
        // One script: the line given back, or the language reader's word.
        assertTrue(Logic.wrongLanguage("I have to go now", "I have to go now.", "en", "es", "en"))
        assertTrue(Logic.wrongLanguage("I have to go now.", "I have to go now.", "en", "es"))
        assertFalse(Logic.wrongLanguage("Tengo que irme ya.", "I have to go now.", "en", "es", "es"))
        assertTrue(Logic.wrongLanguage("I really have to leave right now.", "Πρέπει να φύγω τώρα αμέσως.", "el", "es", "en"))
        // Norwegian read as Danish is no reason to ask again.
        assertFalse(Logic.wrongLanguage("Jeg må virkelig gå nå med en gang.", "I really have to leave.", "en", "no", "da"))
    }

    @Test
    fun askedAgainInStrongerWords() {
        val t = translator { r ->
            if (system(r).contains("IMPORTANT")) 200 to "你要去哪儿？" else 200 to "Πού πας;"
        }
        assertEquals("你要去哪儿？", t.translate("Πού πας;", "zh-CN", "el"))
        assertEquals(2, asked.size)
        assertTrue(system(asked[0]).contains("Greek"))
        // This model needs the stronger words: the next line gets them at once.
        assertEquals("你要去哪儿？", t.translate("Πού πας τώρα;", "zh-CN", "el"))
        assertEquals(3, asked.size)
    }

    @Test
    fun neverTheWrongLanguage() {
        val t = translator { 200 to "Πού πας;" }
        assertThrows(IllegalStateException::class.java) { t.translate("Πού πας;", "zh-CN", "el") }
        assertEquals(2, asked.size)
    }

    @Test
    fun aRefusedEffortIsSteppedDownOnce() {
        model = "gpt-oss-120b"
        val t = translator { r ->
            if (r.has("reasoning_effort")) 400 to "Unsupported value: reasoning_effort" else 200 to "你好，世界"
        }
        assertEquals("你好，世界", t.translate("Hello, world", "zh-CN", "en"))
        assertEquals(listOf(true, false), asked.map { it.has("reasoning_effort") })
        assertEquals(2000, asked[0].getInt("max_tokens"))
        assertEquals(400, asked[1].getInt("max_tokens"))
        t.translate("Hello again", "zh-CN", "en")
        assertEquals(3, asked.size)
    }

    @Test
    fun leastThinking() {
        val google = "https://generativelanguage.googleapis.com/v1beta/openai"
        fun effort(base: String, model: String) = Thinking.quick(base, model).effort
        assertEquals("", effort(google, "gemini-flash-lite-latest"))
        assertEquals("minimal", effort(google, "gemini-3.6-flash"))
        assertEquals("low", effort(google, "gemini-3.8-flash"))
        assertEquals("low", effort(google, "gemini-4-neon"))
        assertEquals("none", effort("https://api.x.ai/v1", "grok-4.3"))
        assertEquals("low", effort("https://api.x.ai/v1", "grok-4.7"))
        assertEquals("none", effort("https://api.openai.com/v1", "gpt-5.1-mini"))
        assertEquals("minimal", effort("https://api.openai.com/v1", "gpt-5-nano"))
        assertEquals("", effort("https://api.openai.com/v1", "gpt-4o-mini"))
        assertEquals("low", effort("https://api.groq.com/openai/v1", "openai/gpt-oss-20b"))
        assertEquals("low", effort("https://api.moonshot.ai/v1", "kimi-k3"))
        assertEquals("thinking", Thinking.quick("https://api.deepseek.com", "deepseek-flash").switch)
        assertEquals("enable_thinking", Thinking.quick("https://dashscope-intl.aliyuncs.com/compatible-mode/v1", "qwen-flash").switch)
        // A server of your own gets nothing it may not know.
        assertEquals(Thinking.Quick(), Thinking.quick("http://192.168.1.5:11434/v1", "llama3"))
        assertEquals(listOf("minimal", "low", ""), listOf("none", "minimal", "low").map { Thinking.next(it) })
    }
}
