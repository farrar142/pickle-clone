package app.pickleclone

import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import androidx.activity.ComponentActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.protocol.CardSnapshot
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatState
import app.pickleclone.ui.CardsUi
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.DeviceUnlock
import app.pickleclone.ui.LocalDeviceUnlock
import app.pickleclone.ui.PermissionUi
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog
import java.io.File

/**
 * 금고 카드·금고 화면·권한 설정을 그린다. 늘 그려 보고, 그림 파일은 폴더를 줄 때만 남긴다:
 * ./gradlew :app:testProdDebugUnitTest --tests '*VaultScreenshotTest' -Ppickle.screenshotDir=<폴더> (android/ 기준)
 */
@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "+w360dp-h800dp-xhdpi")
class VaultScreenshotTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val server = FakeServer()
    private val node = FakeVault(server)
    private val vault = node.vault(Harness(server))
    private val bundle = parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/vault-card.bundle.json").readText())!!

    @After
    fun down() = server.shutdown()

    private val prompts = mutableListOf<String>()

    @Composable
    private fun Home(form: String, extra: String = "", site: String = "shop.example") {
        val state = """{"requestId":"req-1","form":"$form","site":"$site","label":"통관 번호","once":false,"status":"open","doneText":""$extra}"""
        val unlock = object : DeviceUnlock {
            @Composable
            override fun Prompt(title: String, onResult: (Boolean) -> Unit) {
                LaunchedEffect(Unit) {
                    prompts += title
                    onResult(true)
                }
            }
        }
        CompositionLocalProvider(LocalDeviceUnlock provides unlock) {
            PickleTheme {
                ChatHomeScreen(
                    pickleName = "피클",
                    state = ChatState(
                        items = listOf(ChatItem("m:c", "c", null, "pickle", "card", Json.parseToJsonElement("""{"cardId":"c1","bundleRef":"vault-card@1"}""").jsonObject, 3)),
                        loaded = true,
                        cards = mapOf("c1" to CardSnapshot(Json.parseToJsonElement(state), 5)),
                    ),
                    onSend = {},
                    onChoose = { _, _ -> },
                    onSignOut = {},
                    cards = CardsUi(mapOf("vault-card@1" to bundle), "2026-12-22T04:00:00.000Z", vault = vault, holdMillis = 0),
                    permission = PermissionUi(load = { "ask_irreversible" }),
                )
            }
        }
    }

    private fun await(text: String) = rule.waitUntil(5_000) { rule.onAllNodes(hasText(text)).fetchSemanticsNodes().isNotEmpty() }

    private fun open(text: String) {
        rule.waitUntil(5_000) { rule.onAllNodes(hasText(text) and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText(text).apply { runCatching { performScrollTo() } }.performClick()
    }

    private fun save(name: String) = draw(name, rule.activity.window.decorView)

    private fun saveDialog(name: String) = draw(name, ShadowDialog.getLatestDialog().window!!.decorView)

    private fun draw(name: String, view: View) {
        rule.waitForIdle()
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        val dir = System.getProperty("pickle.screenshotDir").orEmpty()
        if (dir.isEmpty()) return
        File(dir).mkdirs()
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun card(name: String, form: String, wait: String, extra: String = "", site: String = "shop.example") {
        runBlocking { assertNull(vault.createKey()) }
        rule.setContent { Home(form, extra, site) }
        await(wait)
        save(name)
    }

    @Test
    fun 로그인_카드() = card("vault-login", "login", "로그인", ""","reason":"wrong_password"""")

    /** 어두운 화면·글씨 200%·폭 320dp. 호스트는 자르지 않는다. */
    @Test
    @Config(qualifiers = "+w320dp-h1600dp-night-xhdpi", fontScale = 2f)
    fun 로그인_카드_큰_글씨_어두운_화면() = card("vault-login-large-dark", "login", "로그인", site = "accounts.google.com")

    @Test
    @Config(qualifiers = "+ja")
    fun 로그인_카드_일본어() = card("vault-login-ja", "login", "ログイン", site = "accounts.google.com")

    @Test
    @Config(qualifiers = "+en")
    fun 로그인_카드_영어() = card("vault-login-en", "login", "Sign in", ""","topHost":"shop.example"""", site = "accounts.google.com")

    @Test
    fun 보호_방법_시트() {
        card("vault-login-service", "login", "로그인", site = "accounts.google.com")
        open("여기에 넣은 비밀번호는 암호화해 저장하고 AI 모델에 보내지 않아요")
        await("보호 방법")
        saveDialog("vault-protect")
    }

    @Test
    fun 처음_넣는_곳_카드() = card(
        "vault-card-site", "card_site", "결제하고 이곳에 넣기",
        ""","cardLast4":"1111","recordId":"rec-fake-0001","chain":["shop.example","pay.example"],"purchase":{"title":"우유 2개, 식빵 1개","lines":["합계 12,400원"]}""",
    )

    @Test
    fun 접근_카드() = card("vault-access", "access", "카드·연결 접근 켜기")

    @Test
    fun 끝난_카드() = card("vault-ended", "login", "금고에 저장했어요", ""","status":"done","doneText":"금고에 저장했어요"""")

    private fun item(kind: String, more: String): String {
        val record = node.sent("POST", "/v1/vault/items").last().getValue("record")
        return """{"id":"item-1","keyId":"k","kind":"$kind",$more,"record":$record}"""
    }

    private fun secret() {
        runBlocking {
            assertNull(vault.createKey())
            assertNull(vault.turnOn())
            assertNull(vault.saveSecret(null, "통관 번호", "fake-secret-000", listOf("shop.example"), false))
        }
    }

    private fun page(row: String) {
        rule.setContent { Home("future") }
        rule.tab("나의 피클")
        open(row)
    }

    @Test
    fun 결제_수단_목록과_추가() {
        secret()
        node.items = "[${item("card", """"card":{"last4":"3456","exp":"12/99","holder":"KIM HANEUL"}""")}]"
        page("연결된 결제 수단")
        await("카드 추가")
        save("vault-payments")
        open("카드 추가")
        await("저장")
        save("vault-card-add")
    }

    @Test
    fun 비밀_정보_상세() {
        secret()
        node.items = "[${item("secret", """"label":"통관 번호","sites":["shop.example"]""")}]"
        page("추가 비밀 정보")
        open("통관 번호")
        await("비밀 정보 삭제")
        save("vault-secret-detail")
    }

    @Test
    fun 개인_정보는_보기마다_기기_잠금을_푼다() {
        secret()
        runBlocking { assertNull(vault.saveInfo("집 주소", "가짜시 가짜로 1")) }
        node.items = "[${item("info", """"label":"집 주소","sites":[]""")}]"
        page("개인 정보")
        open("집 주소")
        await("개인 정보 삭제")
        save("vault-info-detail")
        val entered = prompts.size
        open("보기")
        await("가짜시 가짜로 1")
        assertEquals(listOf("보기"), prompts.drop(entered))
    }

    @Test
    fun 카드_상세() {
        secret()
        node.items = "[${item("card", """"card":{"last4":"3456","exp":"12/99","holder":"KIM HANEUL"}""")}]"
        page("연결된 결제 수단")
        open("끝 3456")
        await("카드 삭제")
        save("vault-card-detail")
    }

    @Test
    fun 접근_기록() {
        secret()
        // 손잡이가 가운데라야 남은 구간이 보인다.
        runBlocking { assertNull(vault.setDays(7)) }
        node.event(System.currentTimeMillis(), "totp_code", """{"t":"totp_code","name":"LOGIN_FAKE","record_id":"gone","context":"가짜 메모"}""")
        page("연결된 앱 및 서비스")
        await("접근 기록")
        save("vault-apps")
        open("접근 기록")
        await("지금 암호화로 보호하고 있어요")
        save("vault-log")
    }

    /** 어두운 화면·글씨 200%·폭 320dp 의 상세. 넘치면 겹치지 않고 밀린다. */
    @Test
    @Config(qualifiers = "+w320dp-h640dp-night-xhdpi", fontScale = 2f)
    fun 접근_기록_상세_큰_글씨() {
        secret()
        val memo = "「가짜 주문」 작업에서 shop.example를 거쳐 pay.example에 저장한 값을 넣음"
        for (field in listOf("card_number", "card_cvc")) {
            node.event(
                System.currentTimeMillis(), "secret_release",
                """{"t":"secret_release","kind":"vault_card","field":"$field","record_id":"gone","origin":"https://pay.example","context":"$memo"}""",
            )
        }
        page("연결된 앱 및 서비스")
        open("접근 기록")
        await("지금 암호화로 보호하고 있어요")
        rule.onNode(hasScrollToNodeAction()).performScrollToNode(hasText("카드를 넣었어요"))
        rule.onNodeWithText("카드를 넣었어요").performClick()
        await("넣은 주소")
        saveDialog("vault-log-detail-large")
        rule.onNodeWithText("닫기").performScrollTo().assertIsDisplayed()
        saveDialog("vault-log-detail-large-end")
    }

    @Test
    fun 권한_설정() {
        page("권한 설정")
        await("적용했어요")
        save("permit-level")
    }
}
