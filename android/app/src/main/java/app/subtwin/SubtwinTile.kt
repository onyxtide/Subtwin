package app.subtwin

import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/** Quick settings tile: Subtwin on or off without leaving the video. */
class SubtwinTile : TileService() {

    override fun onStartListening() = paint()

    override fun onClick() {
        val prefs = Prefs(this)
        prefs.enabled = !prefs.enabled
        SubtwinService.instance?.refresh()
        paint()
    }

    private fun paint() {
        val t = qsTile ?: return
        t.state = when {
            SubtwinService.instance == null -> Tile.STATE_UNAVAILABLE
            Prefs(this).enabled -> Tile.STATE_ACTIVE
            else -> Tile.STATE_INACTIVE
        }
        t.label = getString(R.string.app_name)
        t.updateTile()
    }

    companion object {
        fun sync(ctx: android.content.Context) {
            runCatching {
                requestListeningState(ctx.applicationContext, android.content.ComponentName(ctx.applicationContext, SubtwinTile::class.java))
            }
        }
    }
}
