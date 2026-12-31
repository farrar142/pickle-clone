package app.pickleclone

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ConnectFlow
import app.pickleclone.protocol.ConnectRequest
import app.pickleclone.protocol.PhoneCalendar
import app.pickleclone.protocol.PhoneEvent
import app.pickleclone.protocol.PhoneEventValues
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.proactive.ConnectOverlay
import app.pickleclone.ui.proactive.LocalPhoneCalendar
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.PHONE_CALENDAR_PROVIDER
import app.pickleclone.ui.proactive.PhoneCalendarPlatform
import app.pickleclone.ui.proactive.ProactiveUi
import kotlin.time.Instant
import kotlinx.coroutines.flow.MutableSharedFlow
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

private class FakePhoneCalendar(private val answer: Boolean) : PhoneCalendarPlatform {
    private var granted = false
    override var written: List<String> = emptyList()
    override fun allowed() = granted
    override suspend fun calendars() = emptyList<PhoneCalendar>()
    override suspend fun events(from: Instant, to: Instant) = emptyList<PhoneEvent>()
    override suspend fun find(id: String): PhoneEvent? = null
    override suspend fun create(calendarId: String, values: PhoneEventValues, timeZone: String) = Unit
    override suspend fun update(id: String, values: PhoneEventValues, timeZone: String) = Unit
    override suspend fun delete(id: String) = Unit
    override suspend fun updateAll(id: String, values: PhoneEventValues, timeZone: String) = Unit
    override suspend fun deleteAll(id: String) = Unit

    @Composable
    override fun rememberAsk(onAnswer: () -> Unit): () -> Unit = {
        granted = answer
        onAnswer()
    }

    override fun openSettings() = Unit
}

@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PhoneCalendarScreenTest {
    @get:Rule
    val rule = createComposeRule()

    private val server = FakeServer()
    private val harness = Harness(server)
    private val flow = ConnectFlow(harness.api, harness.sessions, harness.store, server.baseUrl)
    private val proactive = ProactiveServer(harness.api, harness.sessions, MutableSharedFlow<ServerEvent.Proactive>(), flow)

    @After
    fun down() = server.shutdown()

    private fun open(answer: Boolean) {
        harness.store.save(StoredSession("access", "refresh", FakeVault.USER))
        server.on("GET", "/v1/calendar-devices", """{"available":true,"deviceId":"d1","devices":[]}""")
        server.on("PUT", "/v1/devices/d1/calendar", "", 204)
        flow.open(ConnectRequest(PHONE_CALENDAR_PROVIDER, actionId = "a1"))
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive), LocalPhoneCalendar provides FakePhoneCalendar(answer)) { ConnectOverlay(null) }
            }
        }
        rule.waitUntilExactlyOneExists(hasText("이 휴대폰 연결"), 5_000)
    }

    @Test
    fun 허락하면_이_휴대폰을_켜고_닫는다() {
        open(answer = true)
        assertEquals(0, server.count("/v1/devices/d1/calendar"))
        rule.onNodeWithText("이 휴대폰 연결").performClick()
        rule.waitUntil(5_000) { flow.request.value == null }
        assertEquals(1, server.count("/v1/devices/d1/calendar"))
    }

    @Test
    fun 거절하면_설정_안내만_하고_켜지_않는다() {
        open(answer = false)
        rule.onNodeWithText("이 휴대폰 연결").performClick()
        rule.onNodeWithText("설정에서 허용해 주세요").assertExists()
        assertEquals(0, server.count("/v1/devices/d1/calendar"))
    }
}
