package app.pickleclone

import app.pickleclone.ui.DisplayStore
import app.pickleclone.ui.StoreReview
import org.junit.Assert.assertEquals
import org.junit.Test

/** 평가 창을 요청하는 때(명세 21 §16.22). */
class StoreReviewTest {
    private val values = mutableMapOf<String, String>()
    private val store = object : DisplayStore {
        override fun get(key: String) = values[key]

        override fun put(key: String, value: String) {
            values[key] = value
        }
    }
    private var now = 1_000L
    private var shown = 0
    private val review = StoreReview(store, { now }) { shown++ }

    @Test
    fun `같은 판에서는 한 번, 판이 바뀌어도 간격이 지나야 다시 요청한다`() {
        review.callEnded("a", "1")
        review.callEnded("a", "2")
        assertEquals(1, shown)

        now += 365L * 24 * 60 * 60 * 1000
        review.callEnded("b", "1")
        assertEquals(1, shown)
        review.callEnded("c", "2")
        assertEquals(2, shown)

        now += 1_000
        review.callEnded("d", "3")
        assertEquals(2, shown)
    }
}
