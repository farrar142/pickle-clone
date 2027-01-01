package app.pickleclone

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.interpreter.toValue
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.MyProfileScreen
import app.pickleclone.ui.UserProfileDialog
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveCard
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.ui.proactive.ProactiveUi
import app.pickleclone.ui.proactive.proactiveCardFor
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 명세 21 §16.7: 계정 프로필. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ProfileScreenTest {
    @get:Rule
    val rule = createComposeRule()

    private val fake = FakeServer()

    @After
    fun down() = fake.shutdown()

    private fun show(content: @Composable () -> Unit) {
        val api = PickleApi(fake.baseUrl)
        val sessions = SessionManager(api, InMemorySessionStore().apply { save(StoredSession("a", "r", "u1")) })
        val server = ProactiveServer(api, sessions, MutableSharedFlow<ServerEvent.Proactive>())
        rule.setContent { PickleTheme { CompositionLocalProvider(LocalProactive provides ProactiveUi(server = server)) { content() } } }
    }

    private fun await(text: String) = rule.waitUntil(5_000) { rule.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }

    private val mine = """{"name":"민","pronouns":"","bio":"산책을 좋아해요","lightIntro":"","hasPhoto":false,"version":3,"link":"https://app.test/u/abcdefghij12"}"""

    @Test
    fun 편집한_것은_본_버전과_함께_저장하고_그사이_바뀌면_덮지_않는다() {
        fake.on("GET", "/v1/profile", mine)
        fake.on("PUT", "/v1/profile", """{"error":{"code":"profile_conflict","message":"x"}}""", 409)
        show { MyProfileScreen() }
        await("산책을 좋아해요")
        rule.onNodeWithText("프로필 편집").performClick()
        rule.onNodeWithText("산책을 좋아해요").performTextReplacement("달려요")
        rule.onNodeWithText("저장").performScrollTo().performClick()
        await("다른 기기에서 프로필이 바뀌었어요")
        assertEquals("""{"version":3,"name":"민","pronouns":"","bio":"달려요","lightIntro":""}""", fake.requests.single { it.method == "PUT" }.body.readUtf8())
        rule.onNodeWithText("저장").assertIsNotEnabled()
        fake.on("GET", "/v1/profile", mine.replace("산책을 좋아해요", "다른 기기의 소개"))
        rule.onNodeWithText("새 내용 불러오기").performScrollTo().performClick()
        await("다른 기기의 소개")
    }

    @Test
    fun 불러오지_못하면_알리고_다시_시도한다() {
        show { MyProfileScreen() }
        await("프로필을 불러오지 못했어요")
        fake.on("GET", "/v1/profile", mine)
        rule.onNodeWithText("다시 시도").performClick()
        await("산책을 좋아해요")
    }

    @Test
    fun 남의_프로필을_팔로우한다() {
        fake.on("GET", "/v1/users/abcdefghij12/profile", """{"name":"솔","pronouns":"","bio":"","lightIntro":"안녕","hasPhoto":false,"following":false,"self":false}""")
        fake.on("PUT", "/v1/users/abcdefghij12/follow", "{}")
        show { UserProfileDialog("abcdefghij12") {} }
        await("팔로우")
        rule.onNodeWithText("팔로우").performClick()
        await("팔로우 취소")
    }

    @Test
    fun 열_수_없는_프로필은_그렇게_알린다() {
        show { UserProfileDialog("abcdefghij12") {} }
        await("열 수 없는 프로필이에요")
        rule.onNodeWithText("팔로우").assertDoesNotExist()
    }

    @Test
    fun 소개_초안은_고를_때만_보낸다() {
        fake.on("POST", "/v1/profile/drafts/a1/apply", "{}")
        val bundle = parseBundle(java.io.File(System.getProperty("pickle.fixtures"), "bundles/profile-intro-card.bundle.json").readText())!!
        val state = buildJsonObject {
            put("actionId", "a1"); put("version", 0); put("bio", "새 소개"); put("lightIntro", "한 줄"); put("status", "open"); put("statusText", null as String?)
        }.toValue()
        show { proactiveCardFor("profile-intro-card")!!(ProactiveCard(bundle, state, "2026-01-01T00:00:00.000Z") { true }) }
        rule.onNodeWithText("새 소개").assertExists()
        rule.onNodeWithText("버리기").assertExists()
        assertEquals(0, fake.requests.size)
        rule.onNodeWithText("이 초안으로 바꾸기").performClick()
        rule.waitUntil(5_000) { fake.requests.size == 1 }
        assertEquals("""{"version":0}""", fake.requests.single().body.readUtf8())
    }
}
