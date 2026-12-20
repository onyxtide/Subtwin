package app.subtwin

import android.graphics.Color

/**
 * Skins for the app's own screens, the same six as the extension's settings page
 * (skins.css). Only these screens change; the panel over the video keeps its line
 * style. The choice is the extension's uiSkin, so a backup carries it both ways.
 */
object Skins {
    data class Skin(
        val id: String, val name: String,
        val bg: Int, val surface: Int, val line: Int, val lineHi: Int,
        val txt: Int, val muted: Int, val muted2: Int,
        /** The main accent (Default: coral) and the second signal colour (Default: teal). */
        val accent: Int, val second: Int,
    )

    private fun c(hex: String) = Color.parseColor(hex)

    val ALL = listOf(
        Skin("default", "", c("#120e26"), c("#1c1638"), c("#30285a"), c("#40386c"),
            c("#ece9f8"), c("#a098c4"), c("#645e8c"), c("#f2766b"), c("#5cc8c8")),
        Skin("neon", "Neon Terminal", c("#07080c"), c("#0d0f16"), c("#1e2333"), c("#33405c"),
            c("#e8ecf1"), c("#8f97ad"), c("#737c94"), c("#38e8ff"), c("#ff4d8d")),
        Skin("ember", "Ember", c("#140e0a"), c("#1c1510"), c("#3a2c22"), c("#5e4838"),
            c("#f3ece4"), c("#b9a89a"), c("#8e8073"), c("#ec9e5d"), c("#e06b4f")),
        Skin("mocha", "Mocha", c("#1a1815"), c("#262220"), c("#453e38"), c("#6b5f55"),
            c("#eaddcf"), c("#a5998e"), c("#978c82"), c("#8ba876"), c("#eaddcf")),
        Skin("ink", "Ink", c("#000000"), c("#0c0c0e"), c("#2a2a32"), c("#3a3a45"),
            c("#ececf1"), c("#9a9aa8"), c("#79798f"), c("#8ba3c7"), c("#ececf1")),
        Skin("dusk", "Dusk", c("#121018"), c("#1a1722"), c("#332e42"), c("#4e4668"),
            c("#ece8f4"), c("#a89bb8"), c("#897ca4"), c("#b794f6"), c("#e089c0")),
    )

    fun get(id: String) = ALL.firstOrNull { it.id == id } ?: ALL[0]
}
