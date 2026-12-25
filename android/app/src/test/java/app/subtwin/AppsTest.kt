package app.subtwin

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class AppsTest {
    private fun look(pkg: String) = Apps.Look(pkg)

    /** A video app in one list and not the other would be shown in Settings and never work. */
    @Test
    fun theServiceListensToEveryVideoAppAndNoSocialOne() {
        val xml = File("src/main/res/xml/subtwin_service.xml").readText()
        val listed = Regex("packageNames=\"([^\"]+)\"").find(xml)!!.groupValues[1].split(",").toSet()
        assertEquals(Apps.VIDEO.keys, listed)
        assertTrue(Apps.SOCIAL.keys.none { it in listed })
    }

    @Test
    fun socialAppsOnlyOnceTurnedOn() {
        assertTrue(Apps.watched("com.wbd.stream", emptySet()))
        assertFalse(Apps.watched(Apps.IG, emptySet()))
        assertTrue(Apps.watched(Apps.IG, setOf(Apps.IG)))
        assertFalse(Apps.watched(Apps.X, setOf(Apps.IG)))
        // A name from an old setting that is neither: never.
        assertFalse(Apps.watched("com.bank", setOf("com.bank")))
        assertFalse(Apps.watched(null, emptySet()))
    }

    @Test
    fun videoAppsPlaySideways() {
        for (p in listOf("com.wbd.stream", "com.mubi", "com.mseven.android", "com.yanka.mc")) {
            assertFalse(Apps.playing(look(p)))
            assertTrue(Apps.playing(look(p).copy(sideways = true)))
            assertTrue(Apps.playing(look(p).copy(player = true)))
            // A tablet lies sideways in the menus too.
            assertFalse(Apps.playing(look(p).copy(sideways = true, tablet = true)))
            assertTrue(Apps.playing(look(p).copy(sideways = true, tablet = true, sound = true)))
        }
        // These two say it themselves.
        assertFalse(Apps.playing(look(Apps.NF).copy(sideways = true, sound = true)))
        assertTrue(Apps.playing(look(Apps.NF).copy(screen = "com.netflix.mediaclient.ui.player.PlayerActivity")))
        assertFalse(Apps.playing(look(Apps.CR).copy(sideways = true, sound = true)))
    }

    @Test
    fun socialAppsOnlyWhileAVideoFillsTheScreen() {
        val x = "com.twitter.explore.immersivemediaplayer.ui.activity.ImmersiveMediaPlayerActivity"
        assertTrue(Apps.playing(look(Apps.X).copy(screen = x)))
        assertFalse(Apps.playing(look(Apps.X).copy(screen = x, personal = true)))
        assertFalse(Apps.playing(look(Apps.X).copy(screen = "com.twitter.app.main.MainActivity", sideways = true, sound = true)))
        assertTrue(Apps.playing(look(Apps.IG).copy(reel = true)))
        assertFalse(Apps.playing(look(Apps.IG).copy(reel = true, personal = true)))
        assertFalse(Apps.playing(look(Apps.IG).copy(sideways = true, sound = true)))
        assertTrue(Apps.playing(look(Apps.FB).copy(screen = "com.facebook.video.activity.FullScreenVideoPlayerActivity", sound = true)))
        assertTrue(Apps.playing(look(Apps.FB).copy(sideways = true, sound = true)))
        assertFalse(Apps.playing(look(Apps.FB).copy(sound = true)))
        assertFalse(Apps.playing(look(Apps.FB).copy(sideways = true, sound = true, tablet = true)))
        assertFalse(Apps.playing(look(Apps.FB).copy(sideways = true)))
    }

    @Test
    fun commentsAndMessagesAreKnown() {
        for (id in listOf("layout_comment_thread_recycler_view", "comment_sheet", "direct_thread_messages", "message_list"))
            assertTrue(id, Apps.PRIVATE_LIST.containsMatchIn(id))
        for (id in listOf("comment_button", "comment_count", "like_button", "clips_viewer_view_pager"))
            assertFalse(id, Apps.PRIVATE_LIST.containsMatchIn(id))
    }

    @Test
    fun liveVideos() {
        assertTrue(Apps.isLiveLabel("time_bar_live_label", false))
        assertTrue(Apps.isLiveLabel("live_badge", true))
        // Upright, a badge may belong to another video in the list.
        assertFalse(Apps.isLiveLabel("live_badge", false))
        assertFalse(Apps.isLiveLabel("alive_label_x", true))
        assertTrue(Apps.isLengthLabel("time_bar_total_time"))
    }

    @Test
    fun wrongLettersAreNoticed() {
        val greekReadAsLatin = "A0etnoes tov mio onuavtiko opko"
        assertEquals(true, Logic.nonsense(greekReadAsLatin, emptyList()))
        assertEquals(true, Logic.nonsense(greekReadAsLatin, listOf("es" to 0.31f)))
        assertEquals(false, Logic.nonsense("a line that is long enough here", listOf("en" to 0.97f)))
        assertNull(Logic.nonsense("Hola", emptyList()))
        assertTrue(Langs.noLocalOcr("el"))
        assertTrue(Langs.noLocalOcr("he"))
        assertFalse(Langs.noLocalOcr("zh-CN"))
        assertFalse(Langs.noLocalOcr("hi"))
    }
}
