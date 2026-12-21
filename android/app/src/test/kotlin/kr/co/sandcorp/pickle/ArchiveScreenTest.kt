package kr.co.sandcorp.pickle

import android.webkit.WebView
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.protocol.ArchiveState
import kr.co.sandcorp.pickle.protocol.Artifact
import kr.co.sandcorp.pickle.protocol.ChatState
import kr.co.sandcorp.pickle.protocol.ViewerState
import kr.co.sandcorp.pickle.ui.ARTIFACT_BASE_URL
import kr.co.sandcorp.pickle.ui.ArchiveActions
import kr.co.sandcorp.pickle.ui.ChatHomeScreen
import kr.co.sandcorp.pickle.ui.configureIsolatedWebView

@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ArchiveScreenTest {
    @get:Rule
    val rule = createComposeRule()

    private val a1 = Artifact("a1", "t1", "데이트_코스.md", "text/markdown", 1536, "2026-12-03T00:00:00Z")
    private val a2 = Artifact("a2", "t2", "맛집.md", "text/markdown", 512, "2026-12-02T00:00:00Z")

    private class Calls {
        val opened = mutableListOf<String>()
        val saved = mutableListOf<String>()
        val shared = mutableListOf<String>()
        var refreshed = 0
        var more = 0
        var closed = 0

        fun actions() = ArchiveActions(
            onRefresh = { refreshed++ },
            onLoadMore = { more++ },
            onOpen = { id, _ -> opened += id },
            onCloseViewer = { closed++ },
            onSave = { saved += it.id },
            onShare = { shared += it.id },
        )
    }

    private fun show(archive: ArchiveState, viewer: ViewerState? = null, calls: Calls = Calls()): Calls {
        rule.setContent {
            PickleTheme { ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, {}, archive = archive, viewer = viewer, archiveActions = calls.actions()) }
        }
        rule.onNodeWithText("보관함").performClick()
        return calls
    }

    @Test
    fun 비었으면_빈_상태_문구와_미디어_탭은_빈_상태() {
        val calls = show(ArchiveState(loaded = true))
        rule.onNodeWithText("아직 생성한 문서가 없어요").assertExists()
        assertEquals(1, calls.refreshed) // 탭을 열면 목록을 새로 받는다
        rule.onNodeWithText("미디어").performClick()
        rule.onNodeWithText("아직 생성한 미디어가 없어요").assertExists()
    }

    @Test
    fun 받기_전에는_빈_상태_문구를_보이지_않는다() {
        show(ArchiveState(loaded = false))
        rule.onAllNodesWithText("아직 생성한 문서가 없어요").assertCountEqualsZero()
    }

    @Test
    fun 목록은_이름과_MD_크기를_보이고_항목을_탭하면_시트를_연다() {
        val calls = show(ArchiveState(items = listOf(a1, a2), loaded = true))
        rule.onNodeWithText("데이트_코스.md").assertExists()
        rule.onNodeWithText("MD · 1.5 KB · ", substring = true).assertExists()
        rule.onNodeWithText("MD · 512 B · ", substring = true).assertExists()
        assertEquals("12월 3일 09:00", kr.co.sandcorp.pickle.ui.createdLabel("2026-12-03T00:00:00Z", java.time.ZoneId.of("Asia/Seoul")))
        assertEquals(null, kr.co.sandcorp.pickle.ui.createdLabel(""))
        rule.onNodeWithText("맛집.md").performClick()
        assertEquals(listOf("a2"), calls.opened)
    }

    @Test
    fun 더_보기_메뉴에서_저장과_공유를_부른다() {
        val calls = show(ArchiveState(items = listOf(a1, a2), loaded = true))
        rule.onAllNodesWithContentDescription("더 보기")[0].performClick()
        rule.onNodeWithText("파일에 저장").performClick()
        assertEquals(listOf("a1"), calls.saved)
        rule.onAllNodesWithContentDescription("더 보기")[0].performClick()
        rule.onNodeWithText("공유").performClick()
        assertEquals(listOf("a1"), calls.shared)
        assertTrue(calls.opened.isEmpty()) // 메뉴를 눌러도 시트는 열리지 않는다
    }

    @Test
    fun 다음_쪽이_있으면_끝에서_더_받는다() {
        val calls = show(ArchiveState(items = listOf(a1), next = "c1", loaded = true))
        rule.waitForIdle()
        assertTrue(calls.more >= 1)
    }

    @Test
    fun 다음_쪽이_없으면_더_받지_않는다() {
        val calls = show(ArchiveState(items = listOf(a1), next = null, loaded = true))
        rule.waitForIdle()
        assertEquals(0, calls.more)
    }

    @Test
    fun 새_문서가_이벤트로_오면_목록_맨_위에_보인다() {
        var state by mutableStateOf(ArchiveState(items = listOf(a2), loaded = true))
        rule.setContent { PickleTheme { ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, {}, archive = state) } }
        rule.onNodeWithText("보관함").performClick()
        state = state.copy(items = listOf(a1) + state.items)
        rule.onNodeWithText("데이트_코스.md").assertExists()
        rule.onNodeWithText("맛집.md").assertExists()
    }

    @Test
    fun 시트는_이름과_닫기_저장_공유를_갖고_각각_부른다() {
        val calls = show(ArchiveState(items = listOf(a1), loaded = true), ViewerState.Ready("a1", a1, "<p>본문</p>"))
        rule.onNodeWithContentDescription("닫기").performClick()
        assertEquals(1, calls.closed)
        rule.onNodeWithContentDescription("파일에 저장").performClick()
        rule.onNodeWithContentDescription("공유").performClick()
        assertEquals(listOf("a1"), calls.saved)
        assertEquals(listOf("a1"), calls.shared)
    }

    @Test
    fun 시트_실패는_문구와_다시_시도() {
        val calls = show(ArchiveState(loaded = true), ViewerState.Failed("a1", notFound = false))
        rule.onNodeWithText("문서를 열 수 없어요").assertExists()
        rule.onNodeWithText("다시 시도").performClick()
        assertEquals(listOf("a1"), calls.opened)
    }

    @Test
    fun 시트_오프라인_실패는_파일_이름과_네트워크_문구를_보이고_저장_공유는_감춘다() {
        show(ArchiveState(loaded = true), ViewerState.Failed("a1", notFound = false, name = "데이트_코스.md", offline = true))
        rule.onNodeWithText("데이트_코스.md").assertExists()
        rule.onNodeWithText("네트워크에 연결되지 않아 문서를 열 수 없어요").assertExists()
        rule.onNodeWithContentDescription("파일에 저장").assertDoesNotExist()
        rule.onNodeWithContentDescription("공유").assertDoesNotExist()
    }

    @Test
    fun 시트_없는_문서는_찾을_수_없다는_문구() {
        show(ArchiveState(loaded = true), ViewerState.Failed("x", notFound = true))
        rule.onNodeWithText("문서를 찾을 수 없어요").assertExists()
    }

    @Test
    fun 격리_WebView_는_JS가_꺼지고_네트워크가_막힌다() {
        val web = WebView(ApplicationProvider.getApplicationContext())
        val links = mutableListOf<String>()
        configureIsolatedWebView(web) { links += it }
        with(web.settings) {
            assertFalse(javaScriptEnabled)
            assertTrue(blockNetworkLoads)
            assertTrue(blockNetworkImage)
            assertFalse(allowFileAccess)
            assertFalse(allowContentAccess)
            assertFalse(domStorageEnabled)
            assertFalse(javaScriptCanOpenWindowsAutomatically)
        }
        assertEquals("https://artifact-host.invalid/", ARTIFACT_BASE_URL)
    }

    @Test
    fun 격리_WebView_는_본문_문서만_싣고_다른_요청은_막고_눌린_링크만_바깥으로_넘긴다() {
        val web = WebView(ApplicationProvider.getApplicationContext())
        val links = mutableListOf<String>()
        configureIsolatedWebView(web) { links += it }
        val client = web.webViewClient
        fun req(url: String, gesture: Boolean, mainFrame: Boolean = true) = object : android.webkit.WebResourceRequest {
            override fun getUrl() = android.net.Uri.parse(url)
            override fun isForMainFrame() = mainFrame
            override fun isRedirect() = false
            override fun hasGesture() = gesture
            override fun getMethod() = "GET"
            override fun getRequestHeaders() = emptyMap<String, String>()
        }
        // 눌린 링크: 이 화면은 이동하지 않고(true) 바깥으로 넘긴다. 자동 이동(제스처 없음)은 넘기지도 않는다.
        assertTrue(client.shouldOverrideUrlLoading(web, req("https://example.test/x", true)))
        assertTrue(client.shouldOverrideUrlLoading(web, req("https://evil.test/auto", false)))
        assertEquals(listOf("https://example.test/x"), links)
        // loadDataWithBaseURL 로 실은 본문 문서(최상위 data:)는 통과시킨다. 막으면 시트가 WebView 오류 페이지가 된다(B1).
        assertNull(client.shouldInterceptRequest(web, req("data:text/html;charset=utf-8;base64,PGgxPg==", false)))
        // 하위 요청(이미지·스타일·프레임 …)은 data: 든 http(s) 든 403 으로 막는다.
        assertEquals(403, client.shouldInterceptRequest(web, req("https://evil.test/a.png", false, mainFrame = false))!!.statusCode)
        assertEquals(403, client.shouldInterceptRequest(web, req("data:text/html,x", false, mainFrame = false))!!.statusCode)
        assertEquals(403, client.shouldInterceptRequest(web, req("https://evil.test/page", false))!!.statusCode)
    }
}

private fun androidx.compose.ui.test.SemanticsNodeInteractionCollection.assertCountEqualsZero() {
    assertEquals(0, fetchSemanticsNodes(atLeastOneRootRequired = false).size)
}
