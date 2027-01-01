package app.pickleclone

import app.pickleclone.ui.isRiskyFile
import app.pickleclone.ui.ArchiveTab
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.performTouchInput
import android.webkit.WebView
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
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
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ArchiveState
import app.pickleclone.protocol.Artifact
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.ViewerState
import app.pickleclone.ui.ARTIFACT_BASE_URL
import app.pickleclone.ui.ArchiveActions
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.ChatWindowActions
import app.pickleclone.ui.configureIsolatedWebView

@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ArchiveScreenTest {
    @get:Rule
    val rule = createComposeRule()

    private val year = java.time.LocalDate.now().year // 지난해 날짜의 머리글에는 연도가 붙는다
    private val a1 = Artifact("a1", "t1", "데이트_코스.md", "text/markdown", 1536, "$year-12-03T00:00:00Z")
    private val a2 = Artifact("a2", "t2", "맛집.md", "text/markdown", 512, "$year-12-02T00:00:00Z")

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
        rule.tab("보관함")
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
        assertEquals("12월 3일 09:00", app.pickleclone.ui.createdLabel("2026-12-03T00:00:00Z", kotlinx.datetime.TimeZone.of("Asia/Seoul")))
        assertEquals(null, app.pickleclone.ui.createdLabel(""))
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

    private val photo = Artifact("p1", null, "바다.jpg", "image/jpeg", 2048, "$year-12-03T03:00:00Z", messageSeq = 7)
    private val sheet = Artifact("x1", null, "견적.pdf", "application/pdf", 4096, "$year-12-01T03:00:00Z", messageSeq = 5)

    @Test
    fun 파일은_문서에_사진은_미디어에_날짜별로_놓인다() {
        show(ArchiveState(items = listOf(a1, photo, sheet), loaded = true))
        rule.onNodeWithText("데이트_코스.md").assertExists()
        rule.onNodeWithText("12월 3일").assertExists()
        rule.onNodeWithText("12월 1일").assertExists()
        rule.onNodeWithContentDescription("바다.jpg").assertDoesNotExist()
        rule.onNodeWithText("미디어").performClick()
        rule.onNodeWithContentDescription("바다.jpg").assertExists()
        rule.onNodeWithText("12월 3일").assertExists()
        rule.onNodeWithText("견적.pdf").assertDoesNotExist()
    }

    @Test
    fun 파일_메뉴의_열기_복사_채팅에서_보기() {
        val outside = mutableListOf<String>()
        val copied = mutableListOf<String>()
        val jumped = mutableListOf<Long>()
        rule.setContent {
            PickleTheme {
                ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, {}, archive = ArchiveState(items = listOf(sheet), loaded = true), archiveActions = ArchiveActions(onOpenOutside = { outside += it.id }, onCopy = { copied += it.id }), window = ChatWindowActions(onOpen = { jumped += it }))
            }
        }
        rule.tab("보관함")
        fun menu(item: String) {
            rule.onNodeWithContentDescription("더 보기").performClick()
            rule.onNodeWithText(item).performClick()
        }
        menu("열기")
        menu("복사")
        assertEquals(listOf("x1"), outside)
        assertEquals(listOf("x1"), copied)
        menu("채팅에서 보기")
        assertEquals(listOf(5L), jumped)
        rule.onNodeWithText("문서").assertDoesNotExist()
    }

    @Test
    fun 사진은_크게_보고_저장_복사_지우기를_한다() {
        val saved = mutableListOf<String>()
        val copied = mutableListOf<String>()
        val deleted = mutableListOf<String>()
        var state by mutableStateOf(ArchiveState(items = listOf(photo), loaded = true))
        val actions = ArchiveActions(onSave = { saved += it.id }, onCopy = { copied += it.id }, onDelete = { deleted += it.id })
        rule.setContent { PickleTheme { ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, {}, archive = state, archiveActions = actions) } }
        rule.tab("보관함")
        rule.onNodeWithText("미디어").performClick()
        rule.onNodeWithContentDescription("바다.jpg").performClick()
        rule.onNodeWithContentDescription("휴대폰에 저장").performClick()
        rule.onNodeWithContentDescription("복사").performClick()
        assertEquals(listOf("p1"), saved)
        assertEquals(listOf("p1"), copied)
        rule.onNodeWithContentDescription("더 보기").performClick()
        rule.onNodeWithText("지우기").performClick()
        rule.onNodeWithText("통화 기록", substring = true).assertExists()
        rule.onNodeWithText("지우기").performClick()
        assertEquals(listOf("p1"), deleted)
        // 지워졌다는 소식이 오면 크게 보던 창도 닫힌다.
        state = state.copy(items = emptyList())
        rule.onNodeWithContentDescription("복사").assertDoesNotExist()
        rule.onNodeWithText("아직 생성한 미디어가 없어요").assertExists()
    }

    @Test
    fun 보관함의_동영상은_안에서_틀고_종류는_말로_적는다() {
        val clip = Artifact("v1", null, "clip.mp4", "video/mp4", 2048, "2026-12-03T03:00:00Z")
        val word = Artifact("w1", null, "견적서.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", 4096, "2026-12-01T03:00:00Z")
        val fetched = mutableListOf<String>()
        val actions = ArchiveActions(onFetch = { fetched += it.id; "/tmp/clip.mp4" })
        rule.setContent { PickleTheme { ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, {}, archive = ArchiveState(items = listOf(word, clip), loaded = true), archiveActions = actions) } }
        rule.tab("보관함")
        rule.onNodeWithText("Word 문서 · 4.0 KB · ", substring = true).assertExists()
        rule.onNodeWithText("미디어").performClick()
        rule.onNodeWithText("▶", useUnmergedTree = true).assertExists()
        rule.onNodeWithContentDescription("clip.mp4").performClick()
        rule.waitForIdle()
        rule.onNodeWithTag("video").assertExists()
        rule.onNodeWithText("동영상 · 2.0 KB · ", substring = true).assertExists()
        assertEquals(listOf("v1"), fetched)
    }

    @Test
    fun 길게_눌러_여러_파일을_골라_한_번에_지운다() {
        val gone = mutableListOf<String>()
        rule.setContent { PickleTheme { ArchiveTab(ArchiveState(listOf(a1, a2), loaded = true), ArchiveActions(onDelete = { gone += it.id })) } }
        rule.onNodeWithText("데이트_코스.md").performTouchInput { longClick() }
        rule.onNodeWithText("맛집.md").performClick()
        rule.onNodeWithText("2개 선택").assertExists()
        rule.onNodeWithText("지우기").performClick()
        rule.onNodeWithText("파일 2개를 지울까요?").assertExists()
        rule.onAllNodesWithText("지우기")[1].performClick()
        assertEquals(setOf("a1", "a2"), gone.toSet())
    }

    @Test
    fun 검사하지_않은_파일과_위험한_파일을_표시한다() {
        rule.setContent { PickleTheme { ArchiveTab(ArchiveState(listOf(a1, a2.copy(scan = "flagged"), a1.copy(id = "a3", name = "깨끗.md", scan = "clean")), loaded = true), ArchiveActions()) } }
        rule.onAllNodesWithText("검사 안 됨", substring = true).assertCountEquals(1)
        rule.onAllNodesWithText("위험한 파일", substring = true).assertCountEquals(1)
    }

    @Test
    fun 위험할_수_있는_파일은_열기_전에_묻는다() {
        assertTrue(isRiskyFile("app.APK", "application/octet-stream"))
        assertTrue(isRiskyFile("a", "application/zip"))
        assertFalse(isRiskyFile("가게.pdf", "application/pdf"))
    }

    @Test
    fun 동영상_재생_속도를_고른다() {
        val video = Artifact("v1", null, "clip.mp4", "video/mp4", 10, "$year-12-03T00:00:00Z")
        rule.setContent { PickleTheme { ArchiveTab(ArchiveState(listOf(video), loaded = true), ArchiveActions(onFetch = { "/tmp/clip.mp4" })) } }
        rule.onNodeWithText("미디어").performClick()
        rule.onNodeWithContentDescription("clip.mp4").performClick()
        rule.onNodeWithText("1×").assertIsSelected()
        rule.onNodeWithText("1.5×").performClick()
        rule.onNodeWithText("1.5×").assertIsSelected()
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
        rule.tab("보관함")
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
