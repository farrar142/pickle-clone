package app.pickleclone.protocol

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private class FakeSurface : TaskLiveSurface {
    val live = LinkedHashMap<String, TaskLive>()
    val ends = mutableListOf<Pair<TaskLive, Long?>>()
    var startable = true

    override fun shown() = live.values.toList()

    override fun show(view: TaskLive): Boolean {
        if (view.taskId !in live && !startable) return false
        live[view.taskId] = view
        return true
    }

    override fun end(view: TaskLive, dismissAtMs: Long?) {
        live.remove(view.taskId)
        ends += view to dismissAtMs
    }
}

class TaskLiveTest {
    private val surface = FakeSurface()
    private var saved = ""
    private var user: String? = "u"
    private var hidden = false
    private var time = 1_000L
    private fun board() = TaskLiveBoard(surface, { saved }, { saved = it }, { user }, { hidden }, { time })
    private val board = board()

    private fun data(seq: Int, state: String = "running", vararg more: Pair<String, String>) = mapOf(
        "type" to "task_progress", "userId" to "u", "taskId" to "t", "cardId" to "c", "seq" to "$seq",
        "state" to state, "title" to "제목", "body" to "찾는 중",
    ) + more

    @Test
    fun 단계와_글을_보이고_갱신한다() {
        board.handle(data(1, more = arrayOf("segments" to "33,33,34", "done" to "1")))
        assertEquals(TaskLive("t", "c", "running", "제목", "찾는 중", listOf(33, 33, 34), 1, false), surface.live["t"])
        board.handle(data(2) + ("body" to "쓰는 중"))
        assertEquals("쓰는 중", surface.live["t"]?.body)
    }

    @Test
    fun 지난_번호와_다른_계정은_버린다() {
        board.handle(data(5))
        board.handle(data(4) + ("body" to "옛 글"))
        board.handle(data(9) + ("userId" to "x") + ("body" to "남의 글"))
        assertEquals("찾는 중", surface.live["t"]?.body)
    }

    @Test
    fun 고르기를_기다리는_것은_따로_적는다() {
        board.handle(data(1, "input") + ("body" to "선택을 기다리는 중"))
        assertEquals("choice", surface.live["t"]?.state)
        board.handle(data(2, "input"))
        assertEquals("input", surface.live["t"]?.state)
    }

    @Test
    fun 끝나면_서버가_준_때까지_두고_닫는다() {
        board.handle(data(1))
        board.handle(data(2, "done", "ended" to "1", "dismissAt" to "5000"))
        assertEquals("done", surface.ends.single().first.state)
        assertEquals(5000L, surface.ends.single().second)
        board.handle(data(3))
        assertTrue(surface.live.isEmpty())
    }

    @Test
    fun 그만둔_일은_바로_지운다() {
        board.handle(data(1))
        board.handle(data(2, "removed", "ended" to "1"))
        assertNull(surface.ends.single().second)
    }

    @Test
    fun 밀어서_지운_것은_다시_띄우지_않는다() {
        board.handle(data(1))
        surface.live.clear()
        board.handle(data(2))
        board().handle(data(3))
        assertTrue(surface.live.isEmpty())
    }

    @Test
    fun 뒤에_있어_못_띄운_것은_다음에_띄운다() {
        surface.startable = false
        board.handle(data(1))
        surface.startable = true
        board.handle(data(2))
        assertEquals(1, surface.live.size)
    }

    @Test
    fun 내용_숨기기가_바뀌면_다시_그린다() {
        board.handle(data(1))
        hidden = true
        board.redraw()
        assertTrue(surface.live.getValue("t").hidden)
        hidden = false
        board.redraw()
        assertFalse(surface.live.getValue("t").hidden)
    }

    @Test
    fun 작업_끝_알림이_뜨면_거두고_다시_띄우지_않는다() {
        board.handle(data(1))
        board.replaced("t")
        board.handle(data(2, "done", "ended" to "1"))
        assertTrue(surface.live.isEmpty())
        assertNull(surface.ends.single().second)
    }

    @Test
    fun 앱을_다시_열면_끝난_일은_닫고_도는_일은_카드에_맞춘다() = runTest {
        for (id in listOf("done", "gone", "run", "offline")) board.handle(data(1) + ("taskId" to id) + ("cardId" to "c-$id"))
        val card = Json.parseToJsonElement("""{"status":"running","currentLabel":"마무리","plan":{"segments":[50,50],"done":1}}""")
        board.reconcile { view ->
            when (view.taskId) {
                "done" -> TaskLookup.Status("done")
                "gone" -> TaskLookup.Missing
                "run" -> TaskLookup.Status("running", card)
                else -> TaskLookup.Unknown
            }
        }
        assertEquals(setOf("run", "offline"), surface.live.keys)
        assertEquals(listOf<Long?>(null, null), surface.ends.map { it.second })
        assertEquals("마무리", surface.live.getValue("run").body)
        assertEquals(1, surface.live.getValue("run").done)
        board.handle(data(2) + ("taskId" to "done"))
        assertFalse("done" in surface.live)
    }

    @Test
    fun 끄고_다시_켜면_돌던_작업이_다음_갱신에_뜬다() {
        board.handle(data(1))
        board.off()
        assertTrue(surface.live.isEmpty())
        time += 10_000
        board().handle(data(2))
        assertEquals(listOf("t"), surface.live.keys.toList())
    }

    @Test
    fun 밀어서_지운_작업은_끄고_켜도_뜨지_않는다() {
        board.handle(data(1))
        surface.live.clear()
        board.off()
        time += 10_000
        board.handle(data(2))
        assertTrue(surface.live.isEmpty())
    }

    @Test
    fun 끈_직후_날아온_갱신은_띄우지_않는다() {
        board.handle(data(1))
        board.off()
        time += 9_999
        board.handle(data(2))
        board.handle(data(1) + ("taskId" to "처음 보는 작업"))
        assertTrue(surface.live.isEmpty())
        time += 1
        board.handle(data(3))
        assertEquals(listOf("t"), surface.live.keys.toList())
    }

    @Test
    fun 못_띄웠던_작업도_끄고_켜면_다음_갱신에_뜬다() {
        surface.startable = false
        board.handle(data(1))
        board.off()
        surface.startable = true
        board.handle(data(2))
        assertTrue(surface.live.isEmpty())
        time += 10_000
        board.handle(data(3))
        assertEquals(listOf("t"), surface.live.keys.toList())
    }

    @Test
    fun 끄면_모두_닫고_로그아웃하면_적은_것도_비운다() {
        board.handle(data(1))
        board.off()
        assertTrue(surface.live.isEmpty())
        board.clear()
        assertEquals("", saved)
    }
}
