package app.pickleclone

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ConnectFlow
import app.pickleclone.protocol.ConnectRequest
import app.pickleclone.protocol.PhoneAppTime
import app.pickleclone.protocol.PhoneClockAsk
import app.pickleclone.protocol.PhoneItems
import app.pickleclone.protocol.PhoneReadParams
import app.pickleclone.protocol.PickedFile
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.proactive.ConnectOverlay
import app.pickleclone.ui.proactive.LocalPhoneData
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.PhoneDataPlatform
import app.pickleclone.ui.proactive.PhoneDataSection
import app.pickleclone.ui.proactive.PhoneDataUi
import app.pickleclone.ui.proactive.ProactiveUi
import kotlinx.coroutines.flow.MutableSharedFlow
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

private class FakePhoneData : PhoneDataPlatform {
    override var enabled: Set<String> = emptySet()
    override var appTime: String? = null
    var kinds = setOf("music")
    var denies = false
    override fun supports(kind: String) = kind in kinds
    override fun allowed(kind: String) = !denies
    override suspend fun items(kind: String, params: PhoneReadParams) = PhoneItems(emptyList())
    override suspend fun photos(ids: List<String>) = emptyList<PickedFile>()
    override suspend fun clock(ask: PhoneClockAsk) = true

    @Composable
    override fun rememberAsk(onAnswer: (String) -> Unit): (String) -> Unit = onAnswer

    override fun openSettings() {}
}

@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PhoneDataScreenTest {
    @get:Rule
    val rule = createComposeRule()

    private val server = FakeServer()
    private val harness = Harness(server)
    private val flow = ConnectFlow(harness.api, harness.sessions, harness.store, server.baseUrl)
    private val proactive = ProactiveServer(harness.api, harness.sessions, MutableSharedFlow<ServerEvent.Proactive>(), flow)
    private val phone = FakePhoneData()

    @After
    fun down() = server.shutdown()

    @Test
    fun 허용_창을_거쳐_켜고_끊으면_바로_끈다() {
        harness.store.save(StoredSession("access", "refresh", FakeVault.USER))
        server.on("GET", "/v1/phone-data", """{"deviceId":"d1","devices":[],"shared":[]}""")
        server.on("PUT", "/v1/devices/d1/phone-data/music", "", 204)
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive), LocalPhoneData provides PhoneDataUi(phone, PhoneAppTime(phone))) { PhoneDataSection() }
            }
        }
        rule.waitUntilExactlyOneExists(hasText("음악"), 5_000)
        // 플랫폼이 주지 않는 것은 보이지 않는다.
        assertEquals(0, rule.onAllNodesWithText("걸음 수").fetchSemanticsNodes().size)
        rule.onNodeWithText("접근 허용").performClick()
        assertEquals(0, server.count("/v1/devices/d1/phone-data/music"))
        server.on("GET", "/v1/phone-data", """{"deviceId":"d1","devices":[{"id":"d1","kinds":["music"]}],"shared":[]}""")
        rule.onAllNodesWithText("접근 허용")[1].performClick()
        rule.waitUntilExactlyOneExists(hasText("끊기"), 5_000)
        assertEquals(setOf("music"), phone.enabled)
        rule.onNodeWithText("끊기").performClick()
        assertEquals(emptySet<String>(), phone.enabled)
    }

    @Test
    fun 거절한_안내는_누른_줄_바로_아래에_보인다() {
        harness.store.save(StoredSession("access", "refresh", FakeVault.USER))
        server.on("GET", "/v1/phone-data", """{"deviceId":"d1","devices":[],"shared":[]}""")
        phone.kinds = setOf("music", "steps")
        phone.denies = true
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive), LocalPhoneData provides PhoneDataUi(phone, PhoneAppTime(phone))) { PhoneDataSection() }
            }
        }
        rule.waitUntilExactlyOneExists(hasText("음악"), 5_000)
        rule.onAllNodesWithText("접근 허용")[0].performClick()
        rule.onAllNodesWithText("접근 허용")[2].performClick()
        fun top(text: String) = rule.onNodeWithText(text).fetchSemanticsNode().positionInRoot.y
        assert(top("설정 열기") > top("음악"))
        assert(top("설정 열기") < top("걸음 수"))
    }

    @Test
    fun 대화의_카드에서_열면_그_종류를_물어_켜고_닫는다() {
        harness.store.save(StoredSession("access", "refresh", FakeVault.USER))
        server.on("GET", "/v1/phone-data", """{"deviceId":"d1","devices":[],"shared":[]}""")
        server.on("PUT", "/v1/devices/d1/phone-data/music", "", 204)
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive), LocalPhoneData provides PhoneDataUi(phone, PhoneAppTime(phone))) { ConnectOverlay(null) }
            }
        }
        flow.open(ConnectRequest("phone:music", actionId = "a1"))
        rule.waitUntilExactlyOneExists(hasText("음악 접근 허용"), 5_000)
        rule.onNodeWithText("접근 허용").performClick()
        rule.waitUntil(5_000) { flow.request.value == null }
        assertEquals(1, server.count("/v1/devices/d1/phone-data/music"))
        assertEquals(setOf("music"), phone.enabled)
    }
}
