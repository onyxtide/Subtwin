package app.subtwin.probe

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.util.TypedValue
import android.view.ViewGroup
import android.widget.Button
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/** Setup steps, live log and a Share button for the probe results. */
class MainActivity : Activity() {

    private lateinit var status: TextView
    private lateinit var logView: TextView
    private lateinit var shot: ImageView
    private val onLog: () -> Unit = { refresh() }

    private fun dp(v: Int) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ProbeLog.init(this)

        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(24), dp(16), dp(16))
        }
        val title = TextView(this).apply {
            text = "Subtwin Probe 0.2"
            textSize = 22f
            setTextColor(Color.rgb(242, 118, 107))
        }
        col.addView(title)

        val steps = TextView(this).apply {
            textSize = 14f
            text = """
                1. Tap "Accessibility settings" and turn on Subtwin Probe.
                   Greyed out? Tap "App info", then the ⋮ menu, "Allow restricted settings", and try again.
                2. Play something with subtitles ON in Netflix, Crunchyroll and YouTube (1 to 2 minutes each).
                3. Crunchyroll: keep OCR on and watch 2 to 3 minutes with subtitles, in portrait and in fullscreen.
                   The bar shows what OCR reads. Netflix and YouTube: 30 seconds each is enough.
                4. Come back here and tap "Share log".
            """.trimIndent()
        }
        col.addView(steps)

        status = TextView(this).apply {
            textSize = 15f
            setPadding(0, dp(12), 0, dp(8))
        }
        col.addView(status)

        fun row(vararg buttons: Pair<String, () -> Unit>) {
            val r = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            for ((label, action) in buttons) {
                r.addView(Button(this).apply {
                    text = label
                    textSize = 12f
                    setOnClickListener { action() }
                }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            }
            col.addView(r)
        }
        row(
            "Accessibility settings" to { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) },
            "App info" to {
                startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
            },
        )
        row(
            "Share log" to { share() },
            "Save to Downloads" to { saveToDownloads() },
        )
        row(
            "Bar on/off" to { ProbeService.instance?.toggleOverlay(); refresh() },
            "Clear" to { ProbeLog.clear() },
        )

        shot = ImageView(this).apply { adjustViewBounds = true }
        col.addView(shot, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        logView = TextView(this).apply {
            textSize = 11f
            setTextIsSelectable(true)
            typeface = android.graphics.Typeface.MONOSPACE
        }
        col.addView(logView)

        setContentView(ScrollView(this).apply { addView(col) })
    }

    override fun onResume() {
        super.onResume()
        ProbeLog.listen(onLog)
        refresh()
    }

    override fun onPause() {
        ProbeLog.unlisten(onLog)
        super.onPause()
    }

    private fun refresh() {
        val svc = ProbeService.instance
        status.text = if (svc != null) {
            "Service: ON" + (if (svc.overlayOn) ", bar visible" else ", bar hidden")
        } else {
            "Service: OFF (turn it on in Accessibility settings)"
        }
        status.setTextColor(if (svc != null) Color.rgb(92, 200, 200) else Color.rgb(242, 118, 107))
        val b = ProbeService.lastShot
        if (b != null) shot.setImageBitmap(b)
        logView.text = ProbeLog.text().lines().takeLast(400).joinToString("\n")
    }

    private fun share() {
        // Intents have a ~1 MB binder limit; the full log goes to Downloads instead.
        val body = ProbeLog.text().takeLast(90_000)
        val i = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_SUBJECT, "Subtwin probe log")
            putExtra(Intent.EXTRA_TEXT, body)
        }
        startActivity(Intent.createChooser(i, "Share probe log"))
    }

    private fun saveToDownloads() {
        if (android.os.Build.VERSION.SDK_INT < 29) {
            android.widget.Toast.makeText(this, "Needs Android 10+, use Share", android.widget.Toast.LENGTH_LONG).show()
            return
        }
        val name = "subtwin-probe-" + System.currentTimeMillis() / 1000 + ".txt"
        val values = android.content.ContentValues().apply {
            put(android.provider.MediaStore.Downloads.DISPLAY_NAME, name)
            put(android.provider.MediaStore.Downloads.MIME_TYPE, "text/plain")
        }
        val uri = contentResolver.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
        val ok = uri != null && try {
            contentResolver.openOutputStream(uri)?.use { it.write(ProbeLog.text().toByteArray()) }
            true
        } catch (_: Exception) {
            false
        }
        android.widget.Toast.makeText(this, if (ok) "Saved Downloads/$name" else "Could not save", android.widget.Toast.LENGTH_LONG).show()
    }
}
