package app.subtwin

import android.content.Context
import java.io.File

/**
 * Keeps the last crash in a file on the phone, so "Share diagnostics" can include it.
 * Nothing is ever sent by itself. The system still handles the crash as usual.
 */
object Crash {
    private var installed = false
    private fun file(ctx: Context) = File(ctx.applicationContext.filesDir, "last-crash.txt")

    @Synchronized
    fun install(ctx: Context) {
        if (installed) return
        installed = true
        val f = file(ctx)
        val before = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e ->
            runCatching { f.writeText("${java.util.Date()} on ${t.name}\n" + e.stackTraceToString().take(6000)) }
            before?.uncaughtException(t, e)
        }
    }

    fun last(ctx: Context): String = runCatching { file(ctx).takeIf { it.exists() }?.readText() }.getOrNull().orEmpty()
}
