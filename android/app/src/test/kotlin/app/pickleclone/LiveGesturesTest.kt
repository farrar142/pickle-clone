package app.pickleclone

import app.pickleclone.live.LiveCall
import app.pickleclone.live.LiveGestures
import app.pickleclone.live.Point
import app.pickleclone.live.PointerMode
import app.pickleclone.live.pasteChunks
import org.junit.Assert.assertEquals
import org.junit.Test

class LiveGesturesTest {
    private fun gestures(mode: PointerMode = PointerMode.Direct) = LiveGestures(slop = 8f).also { it.mode = mode }

    private fun LiveGestures.move(x: Float, y: Float) = move(mapOf(1L to Point(x, y)))

    private fun LiveGestures.two(a: Point, b: Point) = move(mapOf(1L to a, 2L to b))

    @Test
    fun 한_손가락_누르기는_그_자리_누르기() {
        for (mode in PointerMode.entries) {
            val g = gestures(mode)
            g.down(1, Point(10f, 20f))
            assertEquals(emptyList<LiveCall>(), g.move(12f, 21f))
            assertEquals(listOf(LiveCall.tap(10f, 20f)), g.up(1))
        }
    }

    @Test
    fun 한_손가락_끌기는_직접이면_스크롤_트랙패드면_커서() {
        val direct = gestures()
        direct.down(1, Point(100f, 100f))
        assertEquals(listOf(LiveCall.scroll(100f, 100f, 0f, -20f)), direct.move(100f, 80f))
        assertEquals(listOf(LiveCall.scroll(100f, 100f, 0f, -5f)), direct.move(100f, 75f))
        assertEquals(emptyList<LiveCall>(), direct.up(1))

        val pad = gestures(PointerMode.Trackpad)
        pad.down(1, Point(100f, 100f))
        assertEquals(listOf(LiveCall.moveCursor(30f, 0f)), pad.move(130f, 100f))
        assertEquals(emptyList<LiveCall>(), pad.longPress())
    }

    @Test
    fun 가로로_밀면_누른_채_끌고_뗄_때까지_유지한다() {
        val g = gestures()
        g.down(1, Point(100f, 100f))
        assertEquals(listOf(LiveCall.dragStart(100f, 100f), LiveCall.dragMove(130f, 105f)), g.move(130f, 105f))
        assertEquals(emptyList<LiveCall>(), g.longPress())
        assertEquals(listOf(LiveCall.dragMove(135f, 200f)), g.move(135f, 200f))
        assertEquals(listOf(LiveCall.dragEnd()), g.up(1))
    }

    @Test
    fun 세로와_대각선은_스크롤이고_가로로_꺾어도_그대로다() {
        for (to in listOf(Point(105f, 130f), Point(120f, 120f))) {
            val g = gestures()
            g.down(1, Point(100f, 100f))
            assertEquals(listOf(LiveCall.scroll(100f, 100f, to.x - 100f, to.y - 100f)), g.move(to.x, to.y))
            assertEquals(listOf(LiveCall.scroll(100f, 100f, 200f - to.x, 0f)), g.move(200f, to.y))
            assertEquals(emptyList<LiveCall>(), g.up(1))
        }
    }

    @Test
    fun 가로로_밀다_둘째_손가락이_닿으면_단추를_떼고_두_손가락이_된다() {
        val g = gestures()
        g.down(1, Point(40f, 50f))
        g.move(60f, 50f)
        assertEquals(listOf(LiveCall.dragEnd()), g.down(2, Point(80f, 50f)))
        assertEquals(listOf(LiveCall.zoom(3f, 70f, 50f)), g.two(Point(40f, 50f), Point(100f, 50f)))
        assertEquals(emptyList<LiveCall>(), g.up(1))
        assertEquals(emptyList<LiveCall>(), g.up(2))
    }

    @Test
    fun 길게_누르고_끌면_누른_채_이동한다() {
        val g = gestures()
        g.down(1, Point(10f, 10f))
        assertEquals(listOf(LiveCall.dragStart(10f, 10f)), g.longPress())
        assertEquals(listOf(LiveCall.dragMove(60f, 10f)), g.move(60f, 10f))
        g.down(2, Point(200f, 200f))
        assertEquals(listOf(LiveCall.dragEnd()), g.up(1))
        assertEquals(emptyList<LiveCall>(), g.up(2))
    }

    @Test
    fun 도중에_끊기면_단추를_뗀다() {
        val g = gestures()
        g.down(1, Point(10f, 10f))
        g.longPress()
        assertEquals(listOf(LiveCall.dragEnd()), g.cancel())
    }

    @Test
    fun 두_손가락_쓸기는_두_모드_모두_스크롤() {
        for (mode in PointerMode.entries) {
            val g = gestures(mode)
            g.down(1, Point(0f, 0f))
            g.down(2, Point(100f, 0f))
            assertEquals(listOf(LiveCall.scroll(50f, 30f, 0f, 30f)), g.two(Point(0f, 30f), Point(100f, 30f)))
            assertEquals(emptyList<LiveCall>(), g.up(2))
            assertEquals(emptyList<LiveCall>(), g.move(0f, 90f))
            assertEquals(emptyList<LiveCall>(), g.up(1))
        }
    }

    @Test
    fun 두_손가락_누르기는_가운데_자리의_오른쪽_누르기_한_번() {
        val g = gestures()
        g.down(1, Point(10f, 20f))
        g.down(2, Point(50f, 20f))
        assertEquals(emptyList<LiveCall>(), g.two(Point(12f, 21f), Point(51f, 20f)))
        assertEquals(listOf(LiveCall.rightTap(30f, 20f)), g.up(1))
        assertEquals(emptyList<LiveCall>(), g.up(2))
    }

    @Test
    fun 벌리면_화면만_확대한다() {
        val g = gestures(PointerMode.Trackpad)
        g.down(1, Point(40f, 50f))
        g.down(2, Point(60f, 50f))
        assertEquals(listOf(LiveCall.zoom(3f, 50f, 50f)), g.two(Point(20f, 50f), Point(80f, 50f)))
        assertEquals(listOf(LiveCall.zoom(0.5f, 50f, 50f)), g.two(Point(35f, 50f), Point(65f, 50f)))
    }

    @Test
    fun 호출은_pickleLive_함수가_된다() {
        assertEquals("window.pickleLive&&window.pickleLive.tap(1.5,2.0)", LiveCall.tap(1.5f, 2f).toJs())
        assertEquals("window.pickleLive&&window.pickleLive.setMode(\"trackpad\")", LiveCall.setMode(PointerMode.Trackpad).toJs())
        assertEquals("window.pickleLive&&window.pickleLive.keyboard(true)", LiveCall.keyboard(true).toJs())
        assertEquals("window.pickleLive&&window.pickleLive.paste(\"a\\\"b\\n\")", LiveCall.paste("a\"b\n").toJs())
    }

    @Test
    fun 붙여넣기는_500자까지_50자씩() {
        val chunks = pasteChunks("😀".repeat(600))
        assertEquals(10, chunks.size)
        assertEquals("😀".repeat(50), chunks.first())
        assertEquals(listOf("가나"), pasteChunks("가나"))
        assertEquals(emptyList<String>(), pasteChunks(""))
    }
}
