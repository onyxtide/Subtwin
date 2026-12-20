package app.subtwin

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.abs

/**
 * Read area by hand, as the extension's OCR area: a box over the video that you
 * drag onto the subtitles and stretch by its edges. Save keeps it for this app and
 * this orientation; Automatic goes back to Subtwin's own guess.
 *
 * [start] is the area in screen pixels; [onDone] gets the area in screen pixels,
 * null for Automatic, and is not called on Cancel. [skin] colours it as the app's
 * screens; [top] keeps the buttons below the status bar and the camera. Back cancels.
 */
@SuppressLint("ViewConstructor")
class AreaView(
    ctx: Context, start: Rect, hint: String, save: String, auto: String, cancel: String,
    private val onDone: (Rect?) -> Unit, private val onCancel: () -> Unit,
    skin: Skins.Skin = Skins.get("default"), top: Int = 0,
) : FrameLayout(ctx) {
    private val d = resources.displayMetrics.density
    private val box = RectF(start)
    private var placed = false

    private val frame = object : View(ctx) {
        private val dim = Paint().apply { color = Color.argb(120, 0, 0, 0) }
        private val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = skin.second
            style = Paint.Style.STROKE
            strokeWidth = 3 * d
        }
        private val knob = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = skin.second }

        override fun onDraw(c: Canvas) {
            val w = width.toFloat()
            val h = height.toFloat()
            c.drawRect(0f, 0f, w, box.top, dim)
            c.drawRect(0f, box.bottom, w, h, dim)
            c.drawRect(0f, box.top, box.left, box.bottom, dim)
            c.drawRect(box.right, box.top, w, box.bottom, dim)
            c.drawRoundRect(box, 6 * d, 6 * d, edge)
            keepFromBackGesture()
            val r = 7 * d
            for (x in listOf(box.left, box.centerX(), box.right)) for (y in listOf(box.top, box.centerY(), box.bottom)) {
                if (x == box.centerX() && y == box.centerY()) continue
                c.drawCircle(x, y, r, knob)
            }
        }

        /**
         * Dragging the left or right edge near the side of the screen started Android's
         * back gesture, which closed the video. Those edges are kept from it.
         */
        private fun keepFromBackGesture() {
            if (Build.VERSION.SDK_INT < 29) return
            val g = (28 * d).toInt()
            val t = (box.top - g).toInt()
            val b = (box.bottom + g).toInt()
            systemGestureExclusionRects = listOf(
                Rect((box.left - g).toInt(), t, (box.left + g).toInt(), b),
                Rect((box.right - g).toInt(), t, (box.right + g).toInt(), b),
            )
        }

        // Which edges a press holds: 1 left, 2 top, 4 right, 8 bottom; 16 = the whole box.
        private var mode = 0
        private var lastX = 0f
        private var lastY = 0f

        @SuppressLint("ClickableViewAccessibility")
        override fun onTouchEvent(e: MotionEvent): Boolean {
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    val g = 28 * d
                    val x = e.x
                    val y = e.y
                    val inX = x > box.left - g && x < box.right + g
                    val inY = y > box.top - g && y < box.bottom + g
                    mode = 0
                    if (inY && abs(x - box.left) < g) mode = mode or 1
                    if (inX && abs(y - box.top) < g) mode = mode or 2
                    if (inY && abs(x - box.right) < g) mode = mode or 4
                    if (inX && abs(y - box.bottom) < g) mode = mode or 8
                    if (mode == 0 && box.contains(x, y)) mode = 16
                    lastX = x
                    lastY = y
                    return mode != 0
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = e.x - lastX
                    val dy = e.y - lastY
                    lastX = e.x
                    lastY = e.y
                    val w = width.toFloat()
                    val h = height.toFloat()
                    val minW = 60 * d
                    val minH = 24 * d
                    if (mode == 16) {
                        val ox = dx.coerceIn(-box.left, w - box.right)
                        val oy = dy.coerceIn(-box.top, h - box.bottom)
                        box.offset(ox, oy)
                    } else {
                        if (mode and 1 != 0) box.left = (box.left + dx).coerceIn(0f, box.right - minW)
                        if (mode and 4 != 0) box.right = (box.right + dx).coerceIn(box.left + minW, w)
                        if (mode and 2 != 0) box.top = (box.top + dy).coerceIn(0f, box.bottom - minH)
                        if (mode and 8 != 0) box.bottom = (box.bottom + dy).coerceIn(box.top + minH, h)
                    }
                    invalidate()
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> mode = 0
            }
            return true
        }
    }

    init {
        addView(frame, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        val bar = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding((12 * d).toInt(), (10 * d).toInt(), (12 * d).toInt(), (10 * d).toInt())
            background = GradientDrawable().apply {
                setColor(Color.argb(235, Color.red(skin.surface), Color.green(skin.surface), Color.blue(skin.surface)))
                setStroke((1 * d).toInt(), skin.line)
                cornerRadius = 16 * d
            }
        }
        bar.addView(TextView(ctx).apply {
            text = hint
            textSize = 14f
            setTextColor(skin.txt)
            gravity = Gravity.CENTER
        })
        val row = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL; setPadding(0, (8 * d).toInt(), 0, 0) }
        fun btn(label: String, primary: Boolean, action: () -> Unit) = Button(ctx).apply {
            text = label
            textSize = 14f
            isAllCaps = false
            setTextColor(if (primary) skin.bg else skin.txt)
            background = GradientDrawable().apply {
                setColor(if (primary) skin.second else skin.line)
                cornerRadius = 22 * d
            }
            minHeight = (44 * d).toInt()
            minimumHeight = (44 * d).toInt()
            setPadding((14 * d).toInt(), 0, (14 * d).toInt(), 0)
            setOnClickListener { action() }
        }
        val lp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, (44 * d).toInt()).apply { marginEnd = (6 * d).toInt() }
        row.addView(btn(save, true) { onDone(screenBox()) }, lp)
        row.addView(btn(auto, false) { onDone(null) }, lp)
        row.addView(btn(cancel, false) { onCancel() }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, (44 * d).toInt()))
        bar.addView(row)
        addView(bar, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply {
            topMargin = maxOf((24 * d).toInt(), top)
        })
        isFocusableInTouchMode = true
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        requestFocus()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode == KeyEvent.KEYCODE_BACK) {
            if (event.action == KeyEvent.ACTION_UP) onCancel()
            return true
        }
        return super.dispatchKeyEvent(event)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        super.onLayout(changed, l, t, r, b)
        if (!placed && width > 0) {
            // The start box is in screen pixels; this window may not start at the top left.
            placed = true
            val loc = IntArray(2)
            getLocationOnScreen(loc)
            box.offset(-loc[0].toFloat(), -loc[1].toFloat())
            box.intersect(0f, 0f, width.toFloat(), height.toFloat())
            frame.invalidate()
        }
    }

    private fun screenBox(): Rect {
        val loc = IntArray(2)
        getLocationOnScreen(loc)
        return Rect(
            (box.left + loc[0]).toInt(), (box.top + loc[1]).toInt(),
            (box.right + loc[0]).toInt(), (box.bottom + loc[1]).toInt(),
        )
    }
}
