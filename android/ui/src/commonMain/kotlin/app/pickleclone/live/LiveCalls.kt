package app.pickleclone.live

import app.pickleclone.chunkedByCodePoints
import app.pickleclone.takeCodePoints

import kotlin.math.abs
import kotlin.math.hypot
import kotlinx.serialization.json.JsonPrimitive

enum class PointerMode(val wire: String) { Direct("direct"), Trackpad("trackpad") }

/** `window.pickleLive` 의 호출 하나. 좌표·거리는 WebView 의 CSS px 이고, 거리는 손가락이 움직인 만큼이다. */
data class LiveCall(val name: String, val args: List<Any> = emptyList()) {
    fun toJs(): String = "window.pickleLive&&window.pickleLive.$name(${args.joinToString(",") { arg -> if (arg is String) JsonPrimitive(arg).toString() else arg.toString() }})"

    companion object {
        fun setMode(mode: PointerMode) = LiveCall("setMode", listOf(mode.wire))
        fun tap(x: Float, y: Float) = LiveCall("tap", listOf(x, y))
        fun rightTap(x: Float, y: Float) = LiveCall("rightTap", listOf(x, y))
        fun dragStart(x: Float, y: Float) = LiveCall("dragStart", listOf(x, y))
        fun dragMove(x: Float, y: Float) = LiveCall("dragMove", listOf(x, y))
        fun dragEnd() = LiveCall("dragEnd")
        fun swipe(x: Float, y: Float, dx: Float, dy: Float) = LiveCall("swipe", listOf(x, y, dx, dy))
        fun scroll(x: Float, y: Float, dx: Float, dy: Float) = LiveCall("scroll", listOf(x, y, dx, dy))
        fun moveCursor(dx: Float, dy: Float) = LiveCall("moveCursor", listOf(dx, dy))
        fun zoom(factor: Float, x: Float, y: Float) = LiveCall("zoom", listOf(factor, x, y))
        fun center() = LiveCall("center")
        fun keyboard(open: Boolean) = LiveCall("keyboard", listOf(open))
        fun paste(text: String) = LiveCall("paste", listOf(text))
    }
}

const val PASTE_MAX = 500
const val PASTE_PER_SECOND = 50

/** 붙여넣기를 500자까지, 1초에 보낼 50자씩으로 나눈다. 글자(code point)를 쪼개지 않는다. */
fun pasteChunks(text: String): List<String> {
    return text.takeCodePoints(PASTE_MAX).chunkedByCodePoints(PASTE_PER_SECOND)
}

data class Point(val x: Float, val y: Float)

/**
 * 손짓을 호출로 바꾼다(넷째 조각 명세 §9의 표). 시간은 재지 않는다: 누른 채 길게 누르기 시간이 지나면 부른 쪽이 [longPress] 를 부른다.
 * 직접 모드의 한 손가락 끌기는 처음 [slop] 을 넘긴 방향이 가로면 누른 채 끌고(슬라이더), 아니면 스크롤하며 손을 뗄 때까지 간다.
 * 두 손가락은 벌리기(확대)와 쓸기(스크롤) 중 먼저 [slop] 을 넘긴 쪽으로 손을 뗄 때까지 간다. 어느 쪽도 넘기 전에 떼면 오른쪽 누르기다.
 */
class LiveGestures(private val slop: Float) {
    private enum class Phase { Idle, Pending, Moving, Dragging, Two, Done }

    private enum class Pinch { Zoom, Move }

    var mode = PointerMode.Direct
    private var phase = Phase.Idle
    private val pointers = LinkedHashMap<Long, Point>()
    private var start = Point(0f, 0f)
    private var last = Point(0f, 0f)
    private var lastSpread = 0f
    private var pinch: Pinch? = null
    /** 가로로 밀어 시작한 끌기. 둘째 손가락이 닿으면 확대하려던 것으로 보고 단추를 뗀다. */
    private var swiped = false
    /** 움직이기 전에 두 손가락이 닿았다: 그대로 떼면 오른쪽 누르기. */
    private var twoTap = false

    /** 아직 누르기·끌기·길게 누르기 중 무엇인지 모른다. */
    val pending: Boolean get() = phase == Phase.Pending

    fun down(id: Long, at: Point): List<LiveCall> {
        pointers[id] = at
        var out = emptyList<LiveCall>()
        when {
            phase == Phase.Idle -> {
                phase = Phase.Pending
                swiped = false
                twoTap = false
                start = at
                last = at
            }
            pointers.size == 2 && (phase == Phase.Pending || phase == Phase.Moving || (phase == Phase.Dragging && swiped)) -> {
                if (phase == Phase.Dragging) out = listOf(LiveCall.dragEnd())
                twoTap = phase == Phase.Pending
                phase = Phase.Two
                pinch = null
                last = centroid()
                start = last
                lastSpread = spread()
            }
        }
        return out
    }

    fun move(points: Map<Long, Point>): List<LiveCall> {
        points.forEach { (id, p) -> if (id in pointers) pointers[id] = p }
        val first = pointers.values.firstOrNull() ?: return emptyList()
        return when (phase) {
            Phase.Pending -> if (hypot(first.x - start.x, first.y - start.y) <= slop) {
                emptyList()
            } else if (mode == PointerMode.Direct && abs(first.x - start.x) > abs(first.y - start.y)) {
                phase = Phase.Dragging
                swiped = true
                last = first
                listOf(LiveCall.dragStart(start.x, start.y), LiveCall.dragMove(first.x, first.y))
            } else {
                phase = Phase.Moving
                drag(first)
            }
            Phase.Moving -> drag(first)
            Phase.Dragging -> if (first == last) {
                emptyList()
            } else {
                last = first
                listOf(LiveCall.dragMove(first.x, first.y))
            }
            Phase.Two -> twoFingers()
            Phase.Idle, Phase.Done -> emptyList()
        }
    }

    fun longPress(): List<LiveCall> {
        if (phase != Phase.Pending) return emptyList()
        phase = Phase.Dragging
        return listOf(LiveCall.dragStart(start.x, start.y))
    }

    fun up(id: Long): List<LiveCall> {
        val primary = pointers.keys.firstOrNull() == id
        if (pointers.remove(id) == null) return emptyList()
        val out = when {
            phase == Phase.Pending -> listOf(LiveCall.tap(start.x, start.y))
            phase == Phase.Dragging && primary -> listOf(LiveCall.dragEnd())
            phase == Phase.Two && twoTap && pinch == null -> listOf(LiveCall.rightTap(start.x, start.y))
            else -> emptyList()
        }
        // 남은 손가락은 모두 뗄 때까지 아무것도 하지 않는다.
        if (pointers.isEmpty()) phase = Phase.Idle else if (primary || phase == Phase.Two) phase = Phase.Done
        return out
    }

    fun cancel(): List<LiveCall> {
        val out = if (phase == Phase.Dragging) listOf(LiveCall.dragEnd()) else emptyList()
        pointers.clear()
        phase = Phase.Idle
        return out
    }

    private fun drag(to: Point): List<LiveCall> {
        val dx = to.x - last.x
        val dy = to.y - last.y
        last = to
        if (dx == 0f && dy == 0f) return emptyList()
        return listOf(if (mode == PointerMode.Direct) LiveCall.scroll(start.x, start.y, dx, dy) else LiveCall.moveCursor(dx, dy))
    }

    private fun twoFingers(): List<LiveCall> {
        if (pointers.size < 2) return emptyList()
        val c = centroid()
        val s = spread()
        if (pinch == null) {
            val spreadBy = abs(s - lastSpread)
            val movedBy = hypot(c.x - start.x, c.y - start.y)
            if (maxOf(spreadBy, movedBy) <= slop) return emptyList()
            pinch = if (spreadBy > movedBy) Pinch.Zoom else Pinch.Move
        }
        if (pinch == Pinch.Zoom) {
            if (lastSpread <= 0f || s == lastSpread) return emptyList()
            val factor = s / lastSpread
            lastSpread = s
            return listOf(LiveCall.zoom(factor, c.x, c.y))
        }
        val dx = c.x - last.x
        val dy = c.y - last.y
        last = c
        if (dx == 0f && dy == 0f) return emptyList()
        return listOf(LiveCall.swipe(c.x, c.y, dx, dy))
    }

    private fun two() = pointers.values.take(2)

    private fun centroid() = two().let { (a, b) -> Point((a.x + b.x) / 2, (a.y + b.y) / 2) }

    private fun spread() = two().let { (a, b) -> hypot(a.x - b.x, a.y - b.y) }
}
