package app.subtwin

/**
 * The apps Subtwin works in, and what counts as a playing video in each. Kept free of
 * Android, so unit tests can check it. A new video app also goes into
 * res/xml/subtwin_service.xml (packageNames); a social app does not, see [SOCIAL].
 */
object Apps {
    const val YT = "com.google.android.youtube"
    const val NF = "com.netflix.mediaclient"
    const val CR = "com.crunchyroll.crunchyroid"
    const val IG = "com.instagram.android"
    const val FB = "com.facebook.katana"
    const val X = "com.twitter.android"

    /** Video apps. YouTube gives captions as text; all others are read from the picture. */
    val VIDEO = linkedMapOf(
        YT to "YouTube", NF to "Netflix", CR to "Crunchyroll",
        "com.amazon.avod.thirdpartyclient" to "Prime Video", "com.disney.disneyplus" to "Disney+",
        "com.wbd.stream" to "HBO Max", "com.mubi" to "MUBI", "com.mseven.android" to "Cinobo",
        "com.yanka.mc" to "MasterClass",
        "com.vimeo.android.videoapp" to "Vimeo", "tv.danmaku.bili" to "bilibili",
        "tv.danmaku.bilibilihd" to "bilibili", "com.bstar.intl" to "bilibili",
    )

    /**
     * Apps that hold far more than video (messages, feeds, comments). Off until you turn
     * them on (Start > Apps); until then the service does not even get their events. When
     * on, they are read only while a video fills the screen, see [playing].
     */
    val SOCIAL = linkedMapOf(IG to "Instagram", FB to "Facebook", X to "X")

    val NAMES: Map<String, String> = VIDEO + SOCIAL

    val BILI = setOf("tv.danmaku.bili", "tv.danmaku.bilibilihd", "com.bstar.intl")

    /** Subtwin may look at this app: a video app, or a social app you turned on. */
    fun watched(pkg: String?, socialOn: Set<String>): Boolean =
        pkg != null && (pkg in VIDEO || (pkg in SOCIAL && pkg in socialOn))

    /** Instagram's Reels viewer. The same views also show a reel inside the feed, so size counts too. */
    val IG_VIEWER = setOf("clips_viewer_view_pager", "clips_viewer_container", "clips_video_container")
    /** Lists of comments or messages over a video: not a moment to read the screen. */
    val PRIVATE_LIST = Regex("comment\\w*(thread|list|sheet|recycler)|direct_(thread|inbox)|message_list")

    /** Full-screen video screens: X's ImmersiveMediaPlayerActivity, Facebook's FullScreenVideoPlayerActivity. */
    private val VIDEO_SCREEN = Regex("(ImmersiveMedia|MediaPlayer|VideoPlayer)\\w*Activity$")

    /** What one look at the app in front found. */
    data class Look(
        val pkg: String,
        /** The name of the screen (activity) last opened, "" when not known. */
        val screen: String = "",
        /** A player's own view was seen in the last few seconds. */
        val player: Boolean = false,
        val sideways: Boolean = false,
        val tablet: Boolean = false,
        /** Something plays sound, now or a moment ago. */
        val sound: Boolean = false,
        /** Instagram's Reels viewer fills the screen. */
        val reel: Boolean = false,
        /** A text field has the cursor, or comments or messages are open over the video. */
        val personal: Boolean = false,
    )

    /**
     * Is a video being watched? Netflix and Crunchyroll say so themselves. An app whose
     * player Subtwin does not know plays full screen, sideways. A tablet is sideways in
     * its menus as well, so there something has to play sound too.
     */
    fun playing(l: Look): Boolean = when (l.pkg) {
        IG -> l.reel && !l.personal
        X -> VIDEO_SCREEN.containsMatchIn(l.screen) && !l.personal
        // Facebook hides the names of its views: the full-screen player is a screen of its
        // own, or, on a phone (whose feed stays upright), whatever plays sideways.
        FB -> !l.personal && l.sound && (VIDEO_SCREEN.containsMatchIn(l.screen) || (l.sideways && !l.tablet))
        NF -> l.player || l.screen.contains("PlayerActivity")
        CR -> l.player
        else -> l.player || (l.sideways && (!l.tablet || l.sound))
    }

    /**
     * The part of the screen subtitles are looked for in, as (top, bottom) shares of the
     * height, when neither the player nor you say where they are.
     */
    fun strip(pkg: String, sideways: Boolean): Pair<Float, Float> = when {
        pkg == NF -> 0.40f to 1f
        pkg == CR -> 0.50f to 1f
        // Upright, creators put the words around the middle; the name, the description
        // and the buttons of the app are at the bottom.
        pkg in SOCIAL && !sideways -> 0.28f to 0.84f
        // The lower part, away from bilibili's flying comments.
        else -> 0.55f to 1f
    }

    /** YouTube: the red "Live" label of the time bar, shown only for a live video. */
    fun isLiveLabel(id: String, sideways: Boolean): Boolean =
        id == "time_bar_live_label" || (sideways && LIVE_LABEL.containsMatchIn(id))

    /** YouTube: the video's length in the time bar. A live video has none. */
    fun isLengthLabel(id: String): Boolean = id == "time_bar_total_time"

    private val LIVE_LABEL = Regex("(^|_)live_(label|badge|indicator)$")

    /** View names worth having in Share diagnostics when no player was found. */
    val HINT_ID = Regex("video|player|reel|clip|immersive|caption|subtitle|exo_", RegexOption.IGNORE_CASE)
}
