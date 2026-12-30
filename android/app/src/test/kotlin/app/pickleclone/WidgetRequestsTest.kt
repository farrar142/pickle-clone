package app.pickleclone

import app.pickleclone.ui.widget.WIDGET_TTL_MS
import app.pickleclone.ui.widget.WidgetOpen
import app.pickleclone.ui.widget.WidgetRequests

import org.junit.Test
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull

class WidgetRequestsTest {
    private var now = 0L
    private val requests = WidgetRequests { now }

    @Test
    fun 누른_지_30초가_지나면_버린다() {
        requests.put(WidgetOpen.Call)
        now = WIDGET_TTL_MS + 1
        assertNull(requests.take(requests.pending.value!!))
        assertNull(requests.pending.value)
    }

    @Test
    fun 새_요청이_덮고_한_번만_쓴다() {
        requests.put(WidgetOpen.Call)
        val first = requests.pending.value!!
        requests.put(WidgetOpen.Chat)
        val second = requests.pending.value!!
        assertNull(requests.take(first))
        assertEquals(WidgetOpen.Chat, requests.take(second))
        assertNull(requests.take(second))
    }
}
