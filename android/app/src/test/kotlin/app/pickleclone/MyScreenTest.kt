package app.pickleclone

import app.pickleclone.ui.LocalFeedbackEmail
import app.pickleclone.ui.AppVersion
import app.pickleclone.ui.LocalAppVersion
import app.pickleclone.ui.LocalDeviceSignOut
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.LoggedInDevice
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.MY_CHEVRON_TAG
import app.pickleclone.ui.NotificationSetting
import app.pickleclone.ui.PermissionUi
import kotlinx.coroutines.flow.MutableSharedFlow
import org.robolectric.annotation.GraphicsMode
import androidx.compose.ui.test.onLast
import org.junit.Assert.assertTrue
import org.junit.Assert.assertEquals
import androidx.compose.ui.test.performTextReplacement
import app.pickleclone.ui.AccountProfileUi
import app.pickleclone.ui.AccountSave
import app.pickleclone.ui.AccountValues
import app.pickleclone.ui.LocalAccountProfile
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class MyScreenTest {
    @get:Rule
    val rule = createComposeRule()

    private val rows = listOf(
        "연결된 앱 및 서비스", "연결된 결제 수단", "추가 비밀 정보",
        "권한 설정", "차단한 사람",
        "내 계정", "개인 정보를 안전하게 보호하고 있어요", "알림 설정", "화면 및 디자인", "언어",
    )
    private val working = listOf("권한 설정", "내 계정", "개인 정보를 안전하게 보호하고 있어요", "알림 설정", "화면 및 디자인", "언어")

    private var signedOut = 0
    private val sent = mutableListOf<String>()

    private fun open(notifications: NotificationSetting = NotificationSetting(), loadDevices: suspend () -> List<LoggedInDevice>? = { emptyList() }, permission: PermissionUi = PermissionUi(), feedbackEmail: String? = null) {
        rule.setContent {
            CompositionLocalProvider(LocalAppVersion provides AppVersion(BuildConfig.VERSION_NAME, "7"), LocalFeedbackEmail provides feedbackEmail) {
                PickleTheme { ChatHomeScreen("삐뺘", ChatState(), { sent += it }, { _, _ -> }, { signedOut++ }, loadDevices = loadDevices, notifications = notifications, permission = permission) }
            }
        }
        rule.tab("나의 피클")
    }

    @Test
    fun 구역과_줄이_명세_순서로_있고_맨_아래에_앱_판_번호() {
        open()
        val order = listOf("연결") + rows.take(3) + "피클이 지키는 것" + rows.subList(3, 5) + "계정" + rows.subList(5, 7) + "앱 사용" + rows.drop(7) + "앱 버전: ${BuildConfig.VERSION_NAME} (7)"
        val tops = order.map { rule.onNodeWithText(it).fetchSemanticsNode().positionInRoot.y }
        assertEquals(tops.sorted(), tops)
        assertEquals(tops.size, tops.distinct().size)
    }

    @Test
    fun 기능_줄만_눌리고_화살표가_있다() {
        open()
        for (label in rows) {
            val row = rule.onNodeWithText(label)
            if (label in working) row.assertHasClickAction() else row.assertHasNoClickAction().assertIsNotEnabled()
        }
        rule.onAllNodesWithTag(MY_CHEVRON_TAG, useUnmergedTree = true).fetchSemanticsNodes().let { assertEquals(working.size, it.size) }
        // 받을 곳이 없으면 고객 지원 구역을 두지 않는다.
        rule.onNodeWithText("고객 지원").assertDoesNotExist()
    }

    @Test
    fun 기능_줄은_하위_화면으로_가고_뒤로_돌아온다() {
        open()
        for (label in working) {
            rule.onNodeWithText(label).performScrollTo().performClick()
            rule.onNodeWithText("앱 사용").assertDoesNotExist()
            // 개인 정보 줄이 여는 화면의 제목은 줄의 이름과 다르다.
            rule.onNodeWithText(if (label == "개인 정보를 안전하게 보호하고 있어요") "데이터와 개인 정보" else label).assertExists()
            rule.onNodeWithContentDescription("뒤로").performClick()
            rule.onNodeWithText("앱 사용").assertExists()
        }
    }

    @Test
    fun 의견_받는_주소가_있으면_고객_지원에_의견_보내기가_있다() {
        open(feedbackEmail = "feedback@example.com")
        rule.onNodeWithText("의견 보내기").performScrollTo().assertHasClickAction()
    }

    private fun openDevices(loadDevices: suspend () -> List<LoggedInDevice>?) {
        open(loadDevices = loadDevices)
        rule.onNodeWithText("내 계정").performScrollTo().performClick()
        rule.onNodeWithText("로그인된 기기").performClick()
    }

    @Test
    fun 로그인된_기기의_모델_판_마지막_접속과_이_기기_표시() {
        openDevices {
            listOf(
                LoggedInDevice("d1", "Pixel 9", "0.1.7", "2026-12-21T03:00:00Z", current = true),
                LoggedInDevice("d2", "Galaxy", "0.1.3", "2026-12-20T03:00:00Z"),
            )
        }
        rule.onNodeWithText("Pixel 9").assertExists()
        // 지금 쓰는 기기의 저장 시각은 토큰을 갱신한 때라 늦다. 시각 대신 지금 쓰는 중임을 보인다(#252).
        rule.onNodeWithText("앱 0.1.7 · 지금 사용 중").assertExists()
        rule.onNodeWithText("앱 0.1.3 · 마지막 접속 ", substring = true).assertExists()
        assertEquals(1, rule.onAllNodesWithText("이 기기").fetchSemanticsNodes().size)
    }

    @Test
    @Config(qualifiers = "+w320dp-h640dp", fontScale = 2f)
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun 큰_글씨_좁은_화면에서_이_기기_표시는_한_줄이다() {
        openDevices { listOf(LoggedInDevice("d1", "sdk_gphone64_arm64 긴 기기 이름", current = true)) }
        val size = rule.onNodeWithText("이 기기").fetchSemanticsNode().size
        assertTrue("$size", size.width > size.height)
    }

    @Test
    fun 내_계정_맨_아래에서도_확인한_뒤_로그아웃한다() {
        open()
        rule.onNodeWithText("내 계정").performScrollTo().performClick()
        rule.onNodeWithText("로그아웃").performScrollTo().performClick()
        assertEquals(0, signedOut)
        rule.onAllNodesWithText("로그아웃").onLast().performClick()
        assertEquals(1, signedOut)
    }

    @Test
    fun 로그아웃은_확인한_뒤에만() {
        openDevices { emptyList() }
        rule.onNodeWithText("이 기기 로그아웃").performClick()
        rule.onNodeWithText("취소").performClick()
        assertEquals(0, signedOut)
        rule.onNodeWithText("이 기기 로그아웃").performClick()
        rule.onNodeWithText("로그아웃").performClick()
        assertEquals(1, signedOut)
    }

    @Test
    fun 다른_기기는_확인한_뒤_하나씩_또는_모두_로그아웃한다() {
        val asked = mutableListOf<String?>()
        var ok = false
        rule.setContent {
            CompositionLocalProvider(LocalAppVersion provides AppVersion(BuildConfig.VERSION_NAME, "7"), LocalDeviceSignOut provides { id -> asked += id; ok }) {
                PickleTheme { ChatHomeScreen("삐뺘", ChatState(), { sent += it }, { _, _ -> }, { signedOut++ }, loadDevices = { listOf(LoggedInDevice("d1", "Pixel 9", current = true), LoggedInDevice("d2", "Galaxy", removable = true)) }) }
            }
        }
        rule.tab("나의 피클")
        rule.onNodeWithText("내 계정").performScrollTo().performClick()
        rule.onNodeWithText("로그인된 기기").performClick()
        // 지금 기기 줄에는 버튼이 없어 하나뿐이다.
        rule.onNodeWithText("로그아웃").performClick()
        rule.onNodeWithText("Galaxy에서 로그아웃할까요?").assertExists()
        assertTrue(asked.isEmpty())
        rule.onAllNodesWithText("로그아웃").onLast().performClick()
        rule.onNodeWithText("로그아웃하지 못했어요. 다시 시도해 주세요.").assertExists()
        ok = true
        rule.onAllNodesWithText("로그아웃").onLast().performClick()
        rule.onNodeWithText("다른 기기 모두 로그아웃").performClick()
        rule.onAllNodesWithText("로그아웃").onLast().performClick()
        assertEquals(listOf("d2", "d2", null), asked)
        assertEquals(0, signedOut)
    }

    @Test
    fun 로그아웃을_알리지_않는_서버의_다른_기기에는_단추가_없다() {
        rule.setContent {
            CompositionLocalProvider(LocalAppVersion provides AppVersion(BuildConfig.VERSION_NAME, "7"), LocalDeviceSignOut provides { true }) {
                PickleTheme { ChatHomeScreen("삐뺘", ChatState(), { sent += it }, { _, _ -> }, { signedOut++ }, loadDevices = { listOf(LoggedInDevice("d2", "Galaxy")) }) }
            }
        }
        rule.tab("나의 피클")
        rule.onNodeWithText("내 계정").performScrollTo().performClick()
        rule.onNodeWithText("로그인된 기기").performClick()
        rule.onNodeWithText("Galaxy").assertExists()
        rule.onNodeWithText("로그아웃").assertDoesNotExist()
        rule.onNodeWithText("다른 기기 모두 로그아웃").assertDoesNotExist()
    }

    @Test
    fun 목록을_못_받으면_다시_시도() {
        var tries = 0
        openDevices { if (++tries == 1) null else listOf(LoggedInDevice("d1", "Pixel 9")) }
        rule.onNodeWithText("다시 시도").performClick()
        rule.onNodeWithText("Pixel 9").assertExists()
    }

    // 화면은 서버를 부르지 않는다(연결 없는 ChatState 그대로) — 오프라인에서도 같다.
    @Test
    fun 약관과_처리방침을_앱_안에서_연다() {
        open(loadDevices = { error("문서 화면은 서버를 부르지 않는다") })
        rule.onNodeWithText("개인 정보를 안전하게 보호하고 있어요").performScrollTo().performClick()
        for ((row, body) in listOf("이용약관" to "제1조 (목적)", "개인정보 처리방침" to "최소한의 정보만", "보안 서버 확인 방법" to "PCR0")) {
            rule.onNodeWithText(row).performClick()
            rule.onNodeWithText(body, substring = true).assertExists()
            rule.onNodeWithContentDescription("뒤로").performClick()
        }
    }

    private fun openNotifications(setting: NotificationSetting) {
        open(setting)
        rule.onNodeWithText("알림 설정").performScrollTo().performClick()
    }

    @Test
    fun 알림_스위치는_누르면_바로_저장한다_허락_요청을_끄는_줄은_없다() {
        val saved = mutableListOf<Boolean>()
        openNotifications(NotificationSetting(load = { true }, save = { saved += it; true }))
        rule.onNode(isToggleable()).assertIsOn()
        rule.onNodeWithText("작업 끝").performClick()
        rule.onNode(isToggleable()).assertIsOff()
        assertEquals(listOf(false), saved)
        rule.onNodeWithText("허락", substring = true).assertDoesNotExist()
    }

    @Test
    fun 저장에_실패하면_이전_값으로_돌리고_오류를_보인다() {
        openNotifications(NotificationSetting(load = { false }, save = { false }))
        rule.onNodeWithText("작업 끝").performClick()
        rule.onNode(isToggleable()).assertIsOff()
        rule.onNodeWithText("저장하지 못했어요", substring = true).assertExists()
    }

    @Test
    fun 알림_설정을_못_받으면_다시_시도() {
        var result: Boolean? = null
        openNotifications(NotificationSetting(load = { result }))
        rule.onNodeWithText("알림 설정을 불러오지 못했어요").assertExists()
        result = true
        rule.onNodeWithText("다시 시도").performClick()
        rule.onNode(isToggleable()).assertIsOn()
    }

    private val changes = MutableSharedFlow<String>(extraBufferCapacity = 4)
    private val applied = mutableListOf<String>()
    private var applyOk = true

    private fun openPermission(load: suspend () -> String? = { "ask_irreversible" }) {
        open(permission = PermissionUi(load, { applied += it; applyOk }, changes))
        rule.onNodeWithText("권한 설정").performScrollTo().performClick()
    }

    private fun assertApplied() {
        rule.onNodeWithText("적용했어요").assertExists()
        rule.onNodeWithText("삐뺘에게 적용하기").assertDoesNotExist()
    }

    @Test
    fun 권한_설정은_저장값에서_시작하고_칸을_고르면_문구가_바뀐다() {
        openPermission()
        rule.onNodeWithText("중간").assertIsSelected()
        rule.onNodeWithText("사용 중").assertExists()
        rule.onNodeWithText("되돌리기 힘든 일만 허락 받기").assertExists()
        assertApplied()
        for ((step, name, description) in listOf(
            Triple("최소", "매번 허락 받기", "내가 부탁한 일만 하고, 모든 작업 전에 먼저 허락을 받아요."),
            Triple("최고", "필요할 때만 허락 받기", "모든 작업을 스스로 판단해서, 허락이 필요하다고 생각할 때만 물어봐요."),
        )) {
            rule.onNodeWithText(step).performClick()
            rule.onNodeWithText(name).assertExists()
            rule.onNodeWithText(description, substring = true).assertExists()
            rule.onNodeWithText("삐뺘에게 적용하기").assertIsEnabled()
        }
    }

    @Test
    fun 적용하면_적용했어요_실패하면_오류와_함께_다시_열린다() {
        openPermission()
        rule.onNodeWithText("최고").performClick()
        applyOk = false
        rule.onNodeWithText("삐뺘에게 적용하기").performClick()
        rule.onNodeWithText("적용하지 못했어요. 「중간」 단계 그대로예요.").assertExists()
        applyOk = true
        rule.onNodeWithText("삐뺘에게 적용하기").assertIsEnabled().performClick()
        assertApplied()
        rule.onNodeWithText("적용하지 못했어요", substring = true).assertDoesNotExist()
        assertEquals(listOf("ask_when_needed", "ask_when_needed"), applied)
    }

    @Test
    fun 밖에서_바뀌면_현재값만_갱신하고_고르던_칸은_남는다() {
        openPermission()
        rule.waitForIdle() // 화면이 이벤트를 듣기 시작한 뒤에 흘린다.
        // 고르기 전에는 현재값을 따라간다.
        changes.tryEmit("ask_always")
        rule.onNodeWithText("최소").assertIsSelected()
        rule.onNodeWithText("최고").performClick()
        changes.tryEmit("ask_irreversible")
        rule.onNodeWithText("최고").assertIsSelected()
        rule.onNodeWithText("삐뺘에게 적용하기").assertIsEnabled()
        changes.tryEmit("ask_when_needed")
        assertApplied()
    }

    @Test
    fun 값을_못_받으면_다시_시도() {
        var tries = 0
        openPermission { if (++tries == 1) null else "ask_always" }
        rule.onNodeWithText("다시 시도").performClick()
        rule.onNodeWithText("최소").assertIsSelected()
    }

    @Test
    fun 말하기는_채팅으로_가서_빈_입력창에만_예시를_채우고_보내지_않는다() {
        openPermission()
        val example = "앞으로 OO에 보내는 이메일은 그냥 보내 줘"
        rule.onNodeWithText("삐뺘에게 말하기").performScrollTo().performClick()
        rule.onNodeWithContentDescription("메시지를 입력하세요").assertTextEquals(example)
        rule.onNodeWithContentDescription("메시지를 입력하세요").performTextReplacement("쓰던 말")
        rule.tab("나의 피클")
        rule.onNodeWithText("권한 설정").performScrollTo().performClick()
        rule.onNodeWithText("삐뺘에게 말하기").performScrollTo().performClick()
        rule.onNodeWithContentDescription("메시지를 입력하세요").assertTextEquals("쓰던 말")
        assertEquals(emptyList<String>(), sent)
    }

    @Test
    fun 앞날인_생년월일은_없는_날짜가_아니라_앞날이라고_한다() {
        val account = AccountProfileUi(load = { AccountValues("삐뺘", "1990-01-01", "KR", false, "콩이") }, save = { AccountSave.Saved })
        rule.setContent {
            CompositionLocalProvider(LocalAccountProfile provides account) { PickleTheme { ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, {}) } }
        }
        rule.tab("나의 피클")
        rule.onNodeWithText("내 계정").performScrollTo().performClick()
        rule.onNodeWithText("생년월일").performClick()
        rule.onNodeWithText("1990").performTextReplacement("2999")
        rule.onNodeWithText("오늘 이후의 날짜는 쓸 수 없어요.").assertExists()
    }
}
