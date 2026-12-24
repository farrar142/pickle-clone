package kr.co.sandcorp.pickle.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SchedulesTest {
    private fun schedule(state: String, every: String) = Schedule("1", "task", "user", "할 일", rule = ScheduleRule(every, "09:00"), state = state, version = 1)

    @Test
    fun 일회성_반복성_일시_중지로_나뉜다() {
        assertEquals(ScheduleGroup.Once, schedule("on", "once").group)
        assertEquals(ScheduleGroup.Repeating, schedule("on", "weekly").group)
        assertEquals(ScheduleGroup.Paused, schedule("paused", "once").group)
    }

    @Test
    fun 남은_시간() {
        assertEquals(Remaining.Soon, remaining(-1))
        assertEquals(Remaining.Minutes(59), remaining(59 * 60_000L))
        assertEquals(Remaining.Hours(23), remaining(24 * 3_600_000L - 1))
        assertEquals(Remaining.Days(2), remaining(50 * 3_600_000L))
    }

    @Test
    fun 고친_칸으로_규칙을_만든다() {
        assertEquals(ScheduleRule("once", "09:05", date = "2027-01-02"), draftRule("once", "9:05", "2027-01-02", 0, "", null))
        assertEquals(ScheduleRule("monthly", "23:59", day = 31), draftRule("monthly", "23:59", "", 0, "31", null))
        assertNull(draftRule("daily", "24:00", "", 0, "", null))
        // 매주 브리핑도 담을 것을 함께 보낸다.
        assertEquals(ScheduleRule("weekly", "08:00", weekday = 1, include = BriefingInclude(mail = false)), draftRule("weekly", "08:00", "", 1, "", BriefingInclude(mail = false)))
        assertNull(draftRule("once", "09:00", "2027-02-29", 0, "", null))
        assertNull(draftRule("monthly", "09:00", "", 0, "32", null))
    }
}
