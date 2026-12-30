package app.pickleclone

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.onRoot
import app.pickleclone.protocol.ChatState
import app.pickleclone.ui.AccountLoginUi
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.LocalAccountLogin
import app.pickleclone.ui.LocalSignInReturn
import app.pickleclone.ui.SignInReturn
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.dp
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.interpreter.toValue
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.StoredSession
import app.pickleclone.push.PushNotifier
import app.pickleclone.ui.LocalNotifier
import app.pickleclone.ui.MyTab
import app.pickleclone.ui.NotificationSetting
import app.pickleclone.ui.PermissionUi
import app.pickleclone.ui.call.PhoneVerifyHost
import app.pickleclone.ui.call.smsCodeIn
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveCard
import app.pickleclone.ui.proactive.ProactiveUi
import app.pickleclone.ui.proactive.proactiveCardFor
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/** 전화번호 인증 화면과 전화 카드의 인증 연결(명세 17 §3). 그림은 폴더를 줄 때만 남긴다. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "+w360dp-h800dp-xhdpi")
class PhoneIdentityScreenTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val server = FakeServer()
    private val harness = Harness(server).also { it.store.save(StoredSession("access", "refresh", "u1")) }
    private val proactive = ProactiveServer(harness.api, harness.sessions, MutableSharedFlow<ServerEvent.Proactive>(extraBufferCapacity = 4))

    @After
    fun down() = server.shutdown()

    private fun show(content: @Composable () -> Unit) = rule.setContent {
        PickleTheme(darkTheme = isSystemInDarkTheme()) {
            CompositionLocalProvider(LocalProactive provides ProactiveUi(server = proactive), LocalNotifier provides PushNotifier(LocalContext.current)) {
                Surface(Modifier.fillMaxSize()) { content() }
            }
        }
    }

    private fun myTab(page: String?) = show { MyTab({}, { emptyList() }, NotificationSetting(), "콩이", PermissionUi(), onTalk = {}, startPage = page) }

    private fun await(text: String) = rule.waitUntil(5_000) {
        rule.waitForIdle()
        rule.onAllNodes(hasText(text, substring = true)).fetchSemanticsNodes().isNotEmpty()
    }

    private fun awaitRequest(method: String, path: String) = rule.waitUntil(5_000) {
        rule.waitForIdle()
        server.requests.any { it.method == method && it.path == path }
    }

    private fun body(method: String, path: String) = server.requests.last { it.method == method && it.path == path }.body.clone().readUtf8()

    private fun absent(text: String) = rule.onNodeWithText(text, substring = true).assertDoesNotExist()

    private fun click(text: String) = rule.onNodeWithText(text).performScrollTo().performClick()

    private fun type(text: String) = rule.onNode(hasSetTextAction()).performScrollTo().performTextInput(text)

    private fun shot(name: String) {
        val dir = System.getProperty("pickle.screenshotDir").orEmpty()
        if (dir.isEmpty()) return
        rule.waitForIdle()
        val view = rule.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(dir).mkdirs()
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun none() = server.on("GET", VERIFIED, """{"number":null,"discoverable":true,"delivery":"log"}""")

    private fun codes() = server.on("POST", "$VERIFIED/codes", """{"codeId":"c1","expiresIn":300,"resendIn":60}""")

    private fun verified(discoverable: Boolean) = """{"number":"01000000000","discoverable":$discoverable,"delivery":"log"}"""

    @Test
    fun `꺼 둔 서버는 내 전화번호 줄과 내 계정이 그대로다`() {
        server.on("GET", "/v1/me/phone", """{"number":null}""")
        myTab(null)
        await("내 전화번호")
        awaitRequest("GET", VERIFIED)
        click("계정 보호")
        await("로그인된 기기")
        rule.onNodeWithText("전화번호").assertDoesNotExist()
    }

    @Test
    fun `켠 서버는 내 계정에 전화번호를 두고 옛 줄을 없앤다`() {
        none()
        server.on("GET", "/v1/me/phone", """{"number":null}""")
        myTab(null)
        await("계정 보호")
        awaitRequest("GET", VERIFIED)
        rule.onNodeWithText("내 전화번호").assertDoesNotExist()
        click("계정 보호")
        await("전화번호")
        click("전화번호")
        await("인증 코드 받기")
    }

    @Test
    fun `찾기를 끈 채 인증하고 지운다`() {
        none()
        codes()
        server.on("POST", "$VERIFIED/verify", verified(false))
        server.on("DELETE", VERIFIED, "", 204)
        myTab("Phone")
        await("번호를 저장한 사람의 연락처에 내가 피클 사용자로 보여요")
        shot("phone-identity-empty")
        type("01000000000")
        rule.onNode(isToggleable()).performScrollTo().performClick()
        absent("내가 피클 사용자로 보여요")
        await("새로 이어지지 않아요. 이미 생긴 연락처는 남아요")
        click("인증 코드 받기")
        await("문자를 보내지 않는 서버예요. 서버 관리자에게 코드를 받아 주세요")
        assertEquals("""{"number":"01000000000","discoverable":false}""", body("POST", "$VERIFIED/codes"))
        rule.onNodeWithText("남은 시간", substring = true).assertExists()
        rule.onNodeWithText("코드 다시 받기", substring = true).assertIsNotEnabled()
        rule.onNodeWithText("010-0000-0000", substring = true).assertExists()
        click("번호 고치기")
        rule.onNode(hasSetTextAction()).assertTextContains("01000000000")
        click("인증 코드 받기")
        await("남은 시간")
        type("123456")
        shot("phone-identity-code")
        click("인증")
        await("번호를 인증했어요")
        await("010-0000-0000")
        assertEquals("""{"codeId":"c1","code":"123456"}""", body("POST", "$VERIFIED/verify"))
        rule.onNode(isToggleable()).assertIsOff()
        rule.onNodeWithText("새로 이어지지 않아요", substring = true).assertExists()
        absent("내가 피클 사용자로 보여요")
        rule.onNodeWithText("전화번호 변경").assertExists()
        shot("phone-identity-verified")
        click("지우기")
        rule.onAllNodes(hasText("지우기")).onLast().performClick()
        awaitRequest("DELETE", VERIFIED)
        await("인증 코드 받기")
    }

    @Test
    fun `거절된 까닭을 보인다`() {
        none()
        fun refuse(path: String, status: Int, code: String, extra: String = "") = server.on("POST", "$VERIFIED/$path", """{"error":{"code":"$code"$extra}}""", status)
        myTab("Phone")
        await("인증 코드 받기")
        type("01000000000")
        refuse("codes", 429, "rate_limited", ""","retryAfterSeconds":42""")
        click("인증 코드 받기")
        await("지금은 코드를 더 보낼 수 없어요.")
        rule.onNodeWithText("초 뒤에 다시 해 주세요", substring = true).assertExists()
        refuse("codes", 403, "reauth_required")
        click("인증 코드 받기")
        await("번호를 바꾸거나 지우려면 다시 로그인해 주세요.")
        codes()
        click("인증 코드 받기")
        await("남은 시간")
        type("000000")
        refuse("verify", 400, "code_wrong")
        click("인증")
        await("코드가 맞지 않아요.")
        refuse("verify", 409, "number_in_use")
        click("인증")
        await("다른 계정에 등록된 번호예요.")
        rule.onNodeWithText("인증 코드 받기").assertExists()
    }

    @Test
    fun `전화 카드에서 번호를 인증하고 돌아와 건다`() {
        val bundle = parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/phone-call-card-3.bundle.json").readText())!!
        val state = Json.parseToJsonElement(
            """{"actionId":"a1","version":0,"title":"전화 걸기","name":"바른치과","number":"02-000-0000","sourceTitle":null,"sourceUrl":null,
            "rows":[{"label":"용건","value":"예약"}],"warning":null,"when":"now","approveLabel":"걸기","status":"open","statusText":null,"shareDefault":true,"shareHint":null}""",
        ).jsonObject.toValue()
        none()
        codes()
        server.on("GET", "/v1/me/phone", """{"number":null}""")
        server.on("POST", "/v1/actions/a1/approve", "{}")
        server.handler = { request ->
            // 인증하면 서버가 「내 전화번호」에도 같은 번호를 쓴다.
            if (request.path == "$VERIFIED/verify") server.on("GET", "/v1/me/phone", """{"number":"010-0000-0000"}""")
            null
        }
        server.on("POST", "$VERIFIED/verify", verified(true))
        show {
            PhoneVerifyHost {
                Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) {
                    proactiveCardFor("phone-call-card")!!(ProactiveCard(bundle, state, "2026-03-02T05:00:00.000Z") { true })
                }
            }
        }
        await("번호 인증하기")
        rule.onNode(hasSetTextAction()).assertDoesNotExist()
        rule.onNodeWithText("걸기").assertIsNotEnabled()
        shot("phone-identity-card")
        click("번호 인증하기")
        await("인증 코드 받기")
        type("01000000000")
        click("인증 코드 받기")
        await("남은 시간")
        type("123456")
        click("인증")
        // 인증하면 화면이 닫히고 카드가 번호를 다시 읽는다.
        await("번호를 인증했어요")
        await("010-0000-0000")
        rule.onNodeWithText("남은 시간", substring = true).assertDoesNotExist()
        // 저장한 번호의 「수정」은 입력칸 대신 인증 화면을 연다.
        rule.onNodeWithText("수정").performScrollTo().performClick()
        await("인증 코드 받기")
        rule.onNodeWithContentDescription("뒤로").performClick()
        await("010-0000-0000")
        rule.onNodeWithText("걸기").performScrollTo().assertIsDisplayed().performClick()
        awaitRequest("POST", "/v1/actions/a1/approve")
        assertEquals("""{"version":0,"cardVersion":3,"shareNumber":true,"when":"now","myNumber":"010-0000-0000"}""", body("POST", "/v1/actions/a1/approve"))
    }

    @Test
    fun `다시 로그인하면 같은 계정만 적어 둔 번호로 돌아온다`() {
        var user = "u1"
        val returns = SignInReturn { user }
        var signedIn by mutableStateOf(true)
        server.on("GET", VERIFIED, verified(true))
        server.on("POST", "$VERIFIED/codes", """{"error":{"code":"reauth_required"}}""", 403)
        val login = AccountLoginUi(harness.controller.accountLogin) { signedIn = false }
        show {
            CompositionLocalProvider(LocalSignInReturn provides returns, LocalAccountLogin provides login) {
                if (signedIn) ChatHomeScreen("콩이", ChatState(), {}, { _, _ -> }, {}) else androidx.compose.material3.Text("로그인 화면")
            }
        }
        fun signInAgain(number: String) {
            click("전화번호 변경")
            type(number)
            click("인증 코드 받기")
            await("번호를 바꾸거나 지우려면 다시 로그인해 주세요.")
            click("다시 로그인")
            await("로그인 화면")
        }
        rule.onNodeWithText("나의 피클").performClick()
        await("계정 보호")
        click("계정 보호")
        await("전화번호")
        click("전화번호")
        await("전화번호 변경")
        signInAgain("01000000001")
        signedIn = true
        await("인증 코드 받기")
        rule.onNode(hasSetTextAction()).assertTextContains("01000000001")

        // 다른 계정으로 로그인하면 이어 가지 않는다.
        click("인증 코드 받기")
        await("번호를 바꾸거나 지우려면 다시 로그인해 주세요.")
        click("다시 로그인")
        await("로그인 화면")
        user = "u2"
        signedIn = true
        rule.waitForIdle()
        absent("01000000001")
        rule.onNodeWithText("전화번호 변경").assertDoesNotExist()
    }

    @Test
    fun `문자에서 여섯 자리 코드만 뽑는다`() {
        assertEquals("123456", smsCodeIn("[Pickle] 인증 코드 123456. 5분 안에 넣어 주세요."))
        assertEquals(null, smsCodeIn("문의 0200000000"))
    }

    /** 영어·큰 글씨·다크·좁은 화면에서도 마지막 단추까지 밀어서 누른다. */
    @Test
    @Config(sdk = [35], qualifiers = "+en-rUS-w320dp-h480dp-night-xhdpi", fontScale = 2f)
    fun `큰 글씨와 다크에서도 끝까지 누를 수 있다`() {
        server.on("GET", VERIFIED, verified(true))
        myTab("Phone")
        await("010-0000-0000")
        shot("phone-identity-large-dark")
        rule.onNodeWithText("Remove").performScrollTo().assertIsDisplayed()
        codes()
        click("Change number")
        type("01000000000")
        click("Get code")
        await("Time left")
        shot("phone-identity-large-dark-code")
        fits("010-0000-0000")
        fits("Edit number")
        rule.onNodeWithText("Send a new code", substring = true).performScrollTo().assertIsDisplayed()
    }

    @Test
    @Config(sdk = [35], qualifiers = "+ja-rJP-w320dp-h640dp-xhdpi", fontScale = 2f)
    fun `일본어 큰 글씨에서도 코드 화면이 잘리지 않는다`() {
        none()
        codes()
        myTab("Phone")
        await("認証コードを受け取る")
        type("01000000000")
        click("認証コードを受け取る")
        await("残り時間")
        fits("010-0000-0000")
        fits("番号を直す")
        fits("コードを再送")
    }

    /** 스크롤해 보이고 옆으로 화면을 넘지 않는다. */
    private fun fits(text: String) {
        val node = rule.onNodeWithText(text, substring = true).performScrollTo().assertIsDisplayed()
        val bounds = node.getUnclippedBoundsInRoot()
        val root = rule.onRoot().getUnclippedBoundsInRoot()
        assertTrue(text, bounds.left >= root.left && bounds.right <= root.right)
    }

    private companion object {
        const val VERIFIED = "/v1/me/verified-phone"
    }
}
