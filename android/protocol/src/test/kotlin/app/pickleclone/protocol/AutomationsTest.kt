package app.pickleclone.protocol

import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AutomationsTest {
    private val server = MockWebServer()
    private val api by lazy { PickleApi(server.url("/").toString().trimEnd('/')) }

    @After
    fun down() = server.shutdown()

    private fun automation(state: String, trigger: String) = Automation("a1", "면접 메일", trigger, "면접 메일", "notify", state = state, version = 1)

    @Test
    fun 상태와_종류로_묶는다() {
        assertEquals(ScheduleGroup.Repeating, automation("on", "cycle").group)
        assertEquals(ScheduleGroup.Watching, automation("on", "mail").group)
        assertEquals(ScheduleGroup.Watching, automation("on", "web").group)
        assertEquals(ScheduleGroup.Paused, automation("paused", "cycle").group)
        assertNull(automation("ended", "web").group)
    }

    @Test
    fun 목록의_꼴을_읽고_모르는_값은_둔다() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """{"automations":[{"id":"a1","title":"운동화","triggerType":"web","condition":"5만원 아래","action":"notify","instruction":"알려 줘","state":"paused",
                "pausedReason":"새_까닭","nextCheckAt":null,"version":2,"ringAtNight":true,"below":50000,"url":"https://shop.example.test/1","extra":1},
                {"id":"a2","title":"물 마시기","triggerType":"cycle","condition":"2시간마다","action":"notify","instruction":"물","state":"on","checking":true,
                "nextCheckAt":"2999-01-01T00:00:00Z","version":1,"ringAtNight":false,"cycle":{"every":"hours","hours":2}}]}""",
            ),
        )
        val list = (api.automations("t") as ApiResult.Ok).value
        assertEquals("새_까닭", list[0].pausedReason)
        assertEquals(50000.0, list[0].below!!, 0.0)
        assertEquals(AutomationCycle("hours", hours = 2), list[1].cycle)
        assertEquals("/v1/automations", server.takeRequest().path)
    }

    @Test
    fun 고친_것만_보낸다() = runTest {
        server.enqueue(MockResponse().setBody("{}"))
        server.enqueue(MockResponse().setBody("{}"))
        api.updateAutomation("t", "a1", 3, cycle = AutomationCycle("weekdays", time = "08:30"), ringAtNight = true)
        api.updateAutomation("t", "a1", 4, below = 45000.0)
        assertEquals("""{"version":3,"ringAtNight":true,"cycle":{"time":"08:30"}}""", server.takeRequest().body.readUtf8())
        assertEquals("""{"version":4,"below":45000}""", server.takeRequest().body.readUtf8())
    }

    @Test
    fun 칸의_글을_검사한다() {
        assertEquals(AutomationCycle("weekdays", time = "09:05"), draftCycle("weekdays", "9:05", ""))
        assertEquals(AutomationCycle("hours", hours = 12), draftCycle("hours", "", "12"))
        assertNull(draftCycle("hours", "", "1"))
        assertNull(draftCycle("hours", "", "13"))
        assertEquals(49900.5, draftBelow("49,900.5")!!, 0.0)
        assertNull(draftBelow("0"))
        assertNull(draftBelow("만원"))
        assertEquals("10000000", belowText(1.0E7))
    }
}
