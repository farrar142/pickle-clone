package app.pickleclone

import app.pickleclone.protocol.CardSnapshot
import app.pickleclone.ui.answeredRequests
import app.pickleclone.ui.noticeContent
import app.pickleclone.ui.pendingRequestData
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NoticeContentTest {
    @Test
    fun 떠_있는_표시만_고치는_것은_알리지_않고_답장할_수_있는_것을_가린다() = runTest {
        assertNull(noticeContent(mapOf("type" to "task_progress", "taskId" to "t")))
        assertNull(noticeContent(mapOf("type" to "phone", "ended" to "1", "title" to "끝")))
        assertTrue(noticeContent(mapOf("type" to "schedule", "scheduleId" to "s", "title" to "물 마시기"))!!.replies)
        assertTrue(noticeContent(mapOf("type" to "suggestion", "title" to "확인해 볼 것이 있어요"))!!.replies)
        assertEquals(false, noticeContent(mapOf("type" to "peer", "errandId" to "e", "title" to "확인", "ask" to "1"))!!.replies)
        assertEquals(false, noticeContent(mapOf("type" to "friend_request", "title" to "요청"))!!.replies)
    }

    @Test
    fun 열린_요청만_띄우고_닫힌_요청은_거둔다() = runTest {
        fun card(request: String, status: String) = CardSnapshot(eventSeq = 1,
            state = buildJsonObject { put("requestId", request); put("status", status); put("title", "보내기") },
        )
        val cards = mapOf("a" to card("1", "open"), "b" to card("2", "approved"), "c" to card("3", "open"))
        val pending = pendingRequestData(cards, setOf("3"))
        assertEquals(listOf("1"), pending.map { it["requestId"] })
        assertEquals("보내기", noticeContent(pending.single())!!.body)
        assertEquals(listOf("2"), answeredRequests(cards.values))
    }
}
