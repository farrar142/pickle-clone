package kr.co.sandcorp.pickle

import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.protocol.ChatState
import kr.co.sandcorp.pickle.protocol.LoggedInDevice
import kr.co.sandcorp.pickle.ui.ChatHomeScreen
import kr.co.sandcorp.pickle.ui.MY_CHEVRON_TAG
import kr.co.sandcorp.pickle.ui.NotificationSetting
import org.junit.Assert.assertEquals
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

    private val all = listOf(
        "일일 사용량 한도", "한도 초기화 티켓", "연결된 앱 및 서비스", "개인 정보 보호 안내", "연결된 결제 수단",
        "추가 비밀 정보", "정보 공개 범위 설정", "권한 설정", "계정 보호", "차단한 사용자",
        "알림 설정", "화면 및 디자인", "홈 화면 위젯", "언어", "고객 지원",
    )
    private val working = listOf("개인 정보 보호 안내", "권한 설정", "계정 보호", "알림 설정")

    private var signedOut = 0

    private fun open(notifications: NotificationSetting = NotificationSetting(), loadDevices: suspend () -> List<LoggedInDevice>? = { emptyList() }) {
        rule.setContent { PickleTheme { ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, { signedOut++ }, loadDevices = loadDevices, notifications = notifications) } }
        rule.onNodeWithText("나의 피클").performClick()
    }

    @Test
    fun 줄_15개가_명세_순서로_있고_맨_아래에_앱_판_번호() {
        open()
        val tops = (all + BuildConfig.VERSION_NAME).map { rule.onNodeWithText(it).fetchSemanticsNode().positionInRoot.y }
        assertEquals(tops.sorted(), tops)
        assertEquals(tops.size, tops.distinct().size)
    }

    @Test
    fun 기능_줄만_눌리고_화살표가_있다() {
        open()
        for (label in all) {
            val row = rule.onNodeWithText(label)
            if (label in working) row.assertHasClickAction() else row.assertHasNoClickAction().assertIsNotEnabled()
        }
        rule.onAllNodesWithTag(MY_CHEVRON_TAG, useUnmergedTree = true).fetchSemanticsNodes().let { assertEquals(working.size, it.size) }
        // 흐린 줄은 눌러도 그대로 목록이다.
        rule.onNodeWithText("언어").performScrollTo().performClick()
        rule.onNodeWithText("고객 지원").assertExists()
    }

    @Test
    fun 기능_줄은_하위_화면으로_가고_뒤로_돌아온다() {
        open()
        for (label in working) {
            rule.onNodeWithText(label).performScrollTo().performClick()
            rule.onNodeWithText("일일 사용량 한도").assertDoesNotExist()
            rule.onNodeWithText(label).assertExists()
            rule.onNodeWithContentDescription("뒤로").performClick()
            rule.onNodeWithText("일일 사용량 한도").assertExists()
        }
    }

    private fun openDevices(loadDevices: suspend () -> List<LoggedInDevice>?) {
        open(loadDevices = loadDevices)
        rule.onNodeWithText("계정 보호").performScrollTo().performClick()
        rule.onNodeWithText("로그인된 기기").performClick()
    }

    @Test
    fun 로그인된_기기의_모델_판_마지막_접속과_이_기기_표시() {
        openDevices {
            listOf(
                LoggedInDevice("d1", "Pixel 9", "0.1.7", "2026-12-21T03:00:00Z", current = true),
                LoggedInDevice("d2", "Galaxy", "0.1.3", null),
            )
        }
        rule.onNodeWithText("Pixel 9").assertExists()
        rule.onNodeWithText("앱 0.1.7 · 마지막 접속 ", substring = true).assertExists()
        rule.onNodeWithText("앱 0.1.3").assertExists()
        assertEquals(1, rule.onAllNodesWithText("이 기기").fetchSemanticsNodes().size)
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
    fun 목록을_못_받으면_다시_시도() {
        var tries = 0
        openDevices { if (++tries == 1) null else listOf(LoggedInDevice("d1", "Pixel 9")) }
        rule.onNodeWithText("다시 시도").performClick()
        rule.onNodeWithText("Pixel 9").assertExists()
    }

    // 화면은 서버를 부르지 않는다(연결 없는 ChatState 그대로) — 오프라인에서도 같다.
    @Test
    fun 약관과_처리방침을_앱_안에서_연다() {
        open { error("문서 화면은 서버를 부르지 않는다") }
        rule.onNodeWithText("개인 정보 보호 안내").performScrollTo().performClick()
        for ((row, body) in listOf("이용약관" to "제1조 (목적)", "개인정보 처리방침" to "최소한의 정보만")) {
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
}
