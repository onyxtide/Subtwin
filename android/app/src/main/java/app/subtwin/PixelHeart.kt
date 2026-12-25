package app.subtwin

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.drawable.Drawable

/** The small pixel heart of the Support tab, drawn in the skin's own accent colour. */
class PixelHeart(private val color: Int, private val sizePx: Int) : Drawable() {
    private val paint = Paint().apply { isAntiAlias = false }

    override fun getIntrinsicWidth() = sizePx
    override fun getIntrinsicHeight() = sizePx * ROWS.size / COLS

    override fun draw(canvas: Canvas) {
        val b = bounds
        // Whole pixels only: a blurred edge would not look like pixels.
        val cell = maxOf(1, minOf(b.width() / COLS, b.height() / ROWS.size))
        val x0 = b.left + (b.width() - cell * COLS) / 2
        val y0 = b.top + (b.height() - cell * ROWS.size) / 2
        ROWS.forEachIndexed { y, row ->
            row.forEachIndexed { x, c ->
                if (c != '.') {
                    paint.color = when (c) {
                        '+' -> mix(color, Color.WHITE, 0.65f)
                        '-' -> mix(color, Color.BLACK, 0.28f)
                        else -> color
                    }
                    val l = (x0 + x * cell).toFloat()
                    val t = (y0 + y * cell).toFloat()
                    canvas.drawRect(l, t, l + cell, t + cell, paint)
                }
            }
        }
    }

    override fun setAlpha(alpha: Int) {}
    override fun setColorFilter(filter: ColorFilter?) {}
    @Deprecated("Asked for by older Android only")
    override fun getOpacity() = PixelFormat.TRANSLUCENT

    companion object {
        /** '#' the colour, '+' the glint, '-' the shaded side. */
        val ROWS = listOf(
            ".##...##.",
            "#+##.###-",
            "#+######-",
            "########-",
            ".######-.",
            "..####-..",
            "...##-...",
            "....-....",
        )
        val COLS = ROWS[0].length

        private fun mix(a: Int, b: Int, t: Float): Int = Color.rgb(
            (Color.red(a) + (Color.red(b) - Color.red(a)) * t).toInt(),
            (Color.green(a) + (Color.green(b) - Color.green(a)) * t).toInt(),
            (Color.blue(a) + (Color.blue(b) - Color.blue(a)) * t).toInt(),
        )
    }
}
