package app.pickleclone

import app.pickleclone.ui.SIDE_MENU_TAG
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import android.app.Application
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.core.app.ApplicationProvider
import app.pickleclone.call.CallBackend
import app.pickleclone.call.CallController
import app.pickleclone.call.CallForeground
import app.pickleclone.call.CallTransport
import app.pickleclone.call.TransportEvent
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.CallAvailability
import app.pickleclone.protocol.CallJoin
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.ConnectionState
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.call.CallEntry
import app.pickleclone.ui.call.LocalCall
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.emptyFlow
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import android.content.Intent
import android.net.Uri
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.pickleclone.ui.Incoming
import app.pickleclone.ui.IncomingUi
import app.pickleclone.ui.LocalIncoming
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertTrue


/** 앱 밖에서 들어온 것(명세 21 §16.30). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class IncomingTest {
    @get:Rule
    val rule = createComposeRule()

    private var time = 0L
    private var created = 0
    private val incoming = MutableStateFlow<Incoming?>(null)
    private val calls = CallController(
        CoroutineScope(Dispatchers.Unconfined),
        object : CallBackend {
            override suspend fun create(): ApiResult<CallJoin> {
                created++
                return ApiResult.Ok(CallJoin("c1", "ws://lk", "t"))
            }

            override suspend fun end(callId: String, reason: String) = Unit
        },
        {
            object : CallTransport {
                override suspend fun connect(url: String, token: String, onEvent: (TransportEvent) -> Unit) = onEvent(TransportEvent.AgentJoined)

                override suspend fun setMuted(muted: Boolean) {}

                override fun setSpeaker(on: Boolean) {}

                override fun close() {}
            }
        },
        object : CallForeground {
            override fun start(pickleName: String) {}

            override fun stop() {}
        },
        emptyFlow(),
        now = { time },
    )

    @Before
    fun 마이크를_허용하고_보인다() {
        shadowOf(ApplicationProvider.getApplicationContext<Application>()).grantPermissions(android.Manifest.permission.RECORD_AUDIO, android.Manifest.permission.POST_NOTIFICATIONS)
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(
                    LocalCall provides CallEntry(calls, now = { time }) { CallAvailability(true) },
                    LocalIncoming provides IncomingUi(incoming) { incoming.compareAndSet(it, null) },
                ) {
                    ChatHomeScreen("삐뺘", ChatState(connection = ConnectionState.Online, loaded = true), {}, { _, _ -> }, {})
                }
            }
        }
    }

    private fun arrive(what: Incoming) = rule.runOnIdle { incoming.value = what }

    private fun assertCalls(n: Int) = rule.runOnIdle { assertEquals(n, created) }

    @Test
    fun 바깥에서_부른_통화는_묻고_건다() {
        arrive(Incoming.Call)
        assertCalls(0)
        rule.onNodeWithText("삐뺘에게 전화할까요?").assertExists()
        rule.onNodeWithText("전화").performClick()
        assertCalls(1)
    }

    @Test
    fun 취소하면_걸지_않는다() {
        arrive(Incoming.Call)
        rule.onNodeWithText("취소").performClick()
        rule.onNodeWithText("삐뺘에게 전화할까요?").assertDoesNotExist()
        assertCalls(0)
    }

    @Test
    fun 받은_글은_입력칸에_채우고_보내지_않는다() {
        arrive(Incoming.Draft("장보기 목록"))
        rule.onNodeWithText("장보기 목록").assertExists()
        rule.runOnIdle { assertEquals(null, incoming.value) }
    }

    @Test
    fun 왼쪽_메뉴에서_연_연락처_위로_들어와도_채팅이_보인다() {
        rule.onNodeWithContentDescription("메뉴").performClick()
        rule.onNodeWithText("연락처").performClick()
        arrive(Incoming.Draft("장보기 목록"))
        rule.onNodeWithTag(SIDE_MENU_TAG).assertDoesNotExist()
        rule.onNodeWithText("준비 중이에요").assertDoesNotExist()
        rule.onNodeWithText("장보기 목록").assertExists()
    }

    @Test
    fun 공유받은_글과_제목을_초안으로_읽는다() {
        val context = ApplicationProvider.getApplicationContext<Application>()
        val got = incomingOf(context, Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_SUBJECT, "제목").putExtra(Intent.EXTRA_TEXT, "본문"))
        assertEquals("제목\n본문", (got as Incoming.Draft).text)
        assertEquals(Incoming.Call, incomingOf(context, Intent(Intent.ACTION_ASSIST)))
    }

    @Test
    fun 앱의_것과_파일_주소는_첨부로_받지_않는다() {
        val context = ApplicationProvider.getApplicationContext<Application>()
        fun share(uri: String) = incomingOf(context, Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_STREAM, Uri.parse(uri)))
        assertEquals(null, share("file:///data/data/${context.packageName}/files/a"))
        assertEquals(null, share("content://${context.packageName}.fileprovider/shared/a.md"))
        assertEquals(null, share("content://0@${context.packageName}.fileprovider/shared/a.md"))
        assertTrue((share("content://other.app/photo.jpg") as Incoming.Draft).files.size == 1)
    }
}
