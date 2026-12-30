package app.pickleclone

import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.CardSnapshot
import app.pickleclone.protocol.ChatState
import app.pickleclone.push.AppForeground
import app.pickleclone.push.PushNotifier
import app.pickleclone.push.TaskProgressDismissReceiver
import app.pickleclone.push.TaskProgressNotifier
import app.pickleclone.push.TaskProgressPush
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.LocalNotifier
import app.pickleclone.ui.NotificationSetting
import app.pickleclone.ui.Notifier
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

private const val NOW = 1_000_000L
private const val HOUR = 60 * 60 * 1_000L

private fun push(seq: Int = 1, state: String = "running", taskId: String = "t1", vararg more: Pair<String, String>) = mapOf(
    "type" to "task_progress", "userId" to "u1", "taskId" to taskId, "cardId" to "c1", "seq" to "$seq", "state" to state,
    "title" to "맛집 조사", "body" to "검색하는 중",
) + more

private fun end(seq: Int, state: String = "done", taskId: String = "t1") =
    push(seq, state, taskId, "ended" to "1", "dismissAt" to "${NOW + 10 * 60_000}")

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TaskProgressTest {
    private val context: Application = ApplicationProvider.getApplicationContext()
    private val manager get() = context.getSystemService(NotificationManager::class.java)

    @Before
    fun setUp() {
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        AppForeground.reset()
    }

    private fun progress(user: String? = "u1", locked: Boolean = false, sdk: Int = 35, canPromote: Boolean = true) =
        TaskProgressNotifier(context, currentUserId = { user }, hideContent = { locked }, now = { NOW }, sdk = sdk, canPromote = { canPromote })

    /** 앱이 앞에 있어도 띄운다. */
    private fun notifier(progress: TaskProgressNotifier = progress()) = PushNotifier(context, isForeground = { true }, progress = progress)

    private fun shown(taskId: String = "t1"): Notification? = shadowOf(manager).getNotification(taskId, TaskProgressNotifier.ID)

    private fun Notification.text(key: String) = extras.getCharSequence(key)?.toString()

    private fun Notification.titleAndText() = text(Notification.EXTRA_TITLE) to text(Notification.EXTRA_TEXT)

    @Test
    fun `상태마다 제목과 본문과 색이 다르고 아이콘은 앱의 다른 알림과 같다`() {
        val notifier = notifier()
        val expected = listOf(
            Triple("running", "맛집 조사" to "검색하는 중", 0 to R.drawable.ic_notification),
            Triple("input", "입력이 필요해요" to "맛집 조사", 0xFF1A73E8.toInt() to R.drawable.ic_notification),
            Triple("approval", "허락이 필요해요" to "맛집 조사", 0xFF1A73E8.toInt() to R.drawable.ic_notification),
            Triple("failed", "하지 못했어요" to "맛집 조사", 0xFFE8710A.toInt() to R.drawable.ic_notification),
            Triple("done", "작업을 마쳤어요" to "맛집 조사", 0 to R.drawable.ic_notification),
        )
        expected.forEachIndexed { i, (state, words, look) ->
            assertTrue(notifier.handle(push(i + 1, state, state)))
            val posted = shown(state)!!
            assertEquals(state, words, posted.titleAndText())
            assertEquals(state, look.first, posted.color)
            assertEquals(state, look.second, posted.smallIcon.resId)
            assertEquals(state !in setOf("failed", "done"), posted.extras.getBoolean(Notification.EXTRA_PROGRESS_INDETERMINATE))
        }
        notifier.handle(push(9, "input", "choice", "body" to "선택을 기다리는 중"))
        assertEquals("선택이 필요해요", shown("choice")!!.text(Notification.EXTRA_TITLE))
        val posted = shown("running")!!
        assertEquals(NotificationManager.IMPORTANCE_LOW, manager.getNotificationChannel(posted.channelId).importance)
        assertTrue(posted.flags and Notification.FLAG_ONLY_ALERT_ONCE != 0)
        assertEquals(8 * HOUR, posted.timeoutAfter)
        val intent = shadowOf(posted.contentIntent).savedIntent
        assertEquals(PushNotifier.ACTION_OPEN_CARD, intent.action)
        assertEquals("c1", intent.getStringExtra(PushNotifier.EXTRA_CARD_ID))
    }

    private fun requestShown(requestId: String = "r1") = shadowOf(manager).getNotification(requestId, PushNotifier.PERMISSION_ID)

    private val request = mapOf("type" to "permission_request", "requestId" to "r1", "taskId" to "t1", "cardId" to "c2", "title" to "가게 로그인", "input" to "1")

    @Test
    fun `입력을 기다리는 일 하나에는 알림도 하나다`() {
        val notifier = PushNotifier(context, isForeground = { false }, progress = progress())
        // 요청이 먼저 와도 진행 알림이 요청으로 바뀐다.
        notifier.handle(push(1))
        assertTrue(notifier.handle(request))
        assertNull(requestShown())
        assertEquals(PushNotifier.PERMISSION_CHANNEL_ID, shown()!!.channelId)
        assertEquals("입력이 필요해요" to "가게 로그인", shown()!!.titleAndText())
        assertEquals(0, shown()!!.flags and Notification.FLAG_ONLY_ALERT_ONCE)
        // 뒤따라 온 진행 알림은 다시 울리지 않는다.
        notifier.handle(push(2, "input", "t1", "requestId" to "r1"))
        assertTrue(shown()!!.flags and Notification.FLAG_ONLY_ALERT_ONCE != 0)
        // 진행 알림이 없던 일은 요청 알림이 뜨고, 진행 알림이 뜨면 그것이 대신한다.
        notifier.handle(request + ("requestId" to "r2") + ("taskId" to "t2"))
        assertNotNull(requestShown("r2"))
        notifier.handle(push(1, "input", "t2", "requestId" to "r2"))
        assertNull(requestShown("r2"))
        assertNotNull(shown("t2"))
    }

    @Test
    fun `작업 진행을 끄면 떠 있던 것을 지우고 요청 알림이 뜬다`() {
        val notifier = PushNotifier(context, isForeground = { false }, progress = progress())
        notifier.handle(push(1))
        notifier.clearTaskProgress()
        assertNull(shown())
        assertTrue(notifier.handle(request))
        assertNotNull(requestShown())
    }

    @Test
    fun `같거나 낮은 seq 와 다른 계정의 것은 버린다`() {
        val notifier = notifier()
        assertTrue(notifier.handle(push(5)))
        assertFalse(notifier.handle(push(5)))
        assertFalse(notifier.handle(push(4, "input")))
        assertEquals("맛집 조사", shown()!!.text(Notification.EXTRA_TITLE))
        assertFalse(notifier(progress(user = "u2")).handle(push(9, taskId = "t2")))
        assertFalse(notifier(progress(user = null)).handle(push(9, taskId = "t2")))
        assertNull(shown("t2"))
    }

    @Test
    fun `밀어서 지운 작업과 끝난 작업은 다시 띄우지 않는다`() {
        val notifier = notifier()
        notifier.handle(push(1))
        TaskProgressDismissReceiver().onReceive(context, shadowOf(shown()!!.deleteIntent).savedIntent)
        manager.cancelAll()
        assertFalse(notifier.handle(push(2)))
        assertFalse(notifier.handle(end(3)))
        assertNull(shown())

        notifier.handle(push(1, taskId = "t2"))
        assertTrue(notifier.handle(end(2, taskId = "t2")))
        assertFalse(notifier.handle(push(3, taskId = "t2")))
        assertFalse(shown("t2")!!.flags and Notification.FLAG_ONGOING_EVENT != 0)
    }

    @Test
    fun `끝난 것은 10분 뒤에 지우고 지났거나 removed 면 바로 지운다`() {
        val notifier = notifier()
        notifier.handle(push(1))
        notifier.handle(end(2))
        assertEquals(10 * 60_000L, shown()!!.timeoutAfter)

        notifier.handle(push(1, taskId = "t2"))
        notifier.handle(push(2, "done", "t2", "dismissAt" to "$NOW"))
        assertNull(shown("t2"))

        notifier.handle(push(1, taskId = "t3"))
        notifier.handle(push(2, "removed", "t3", "title" to "", "body" to ""))
        assertNull(shown("t3"))
    }

    @Test
    fun `작업 끝 알림을 실제로 띄우면 진행 알림을 지운다`() {
        val done = mapOf("type" to "task_done", "taskId" to "t1", "cardId" to "c1", "title" to "맛집 조사", "status" to "succeeded", "summary" to "")
        val foreground = notifier()
        foreground.handle(push(1))
        assertFalse(foreground.handle(done))
        assertNotNull(shown())

        PushNotifier(context, isForeground = { false }, progress = progress()).handle(done)
        assertNull(shown())
        assertFalse(foreground.handle(end(2)))
        assertNull(shown())
    }

    @Test
    fun `Android 16 에서 도는 동안만 밀 수 없는 Live Update 다`() {
        fun posted(taskId: String, sdk: Int, canPromote: Boolean, data: Map<String, String> = push(taskId = taskId)): Notification {
            notifier(progress(sdk = sdk, canPromote = canPromote)).handle(data)
            return shown(taskId)!!
        }
        fun Notification.live() = (flags and Notification.FLAG_ONGOING_EVENT != 0) to extras.getBoolean("android.requestPromotedOngoing")

        assertEquals(true to true, posted("a", 36, true).live())
        assertEquals(false to false, posted("b", 36, false).live())
        assertEquals(false to false, posted("c", 35, true).live())
        assertEquals(false to false, posted("a", 36, true, end(2, taskId = "a")).live())
    }

    @Test
    fun `앱 잠금이 켜져 있으면 제목은 상태만이고 본문이 없다`() {
        val notifier = notifier(progress(locked = true))
        for ((seq, state) in listOf("running", "approval").withIndex()) {
            notifier.handle(push(seq + 1, state))
            val posted = shown()!!
            val phrase = if (state == "running") "작업 중" else "허락이 필요해요"
            assertEquals(phrase to null, posted.titleAndText())
            assertEquals(phrase to null, posted.publicVersion.titleAndText())
        }
    }

    @Test
    fun `잠그지 않아도 잠금 화면의 공개 판에는 제목과 본문이 없다`() {
        notifier().handle(push())
        val posted = shown()!!
        assertEquals(Notification.VISIBILITY_PRIVATE, posted.visibility)
        assertEquals("작업 중" to null, posted.publicVersion.titleAndText())
    }

    @Test
    fun `앞으로 오면 끝난 것을, 소켓만 쓰면 끝난 카드의 것을 지운다`() {
        val notifier = notifier()
        notifier.handle(push(1))
        notifier.handle(end(1, taskId = "t2"))
        TaskProgressNotifier.cancelEnded(context)
        assertNotNull(shown())
        assertNull(shown("t2"))

        fun cards(status: String) = mapOf("c1" to CardSnapshot(buildJsonObject { put("status", status) }, 1))
        notifier.cancelFinishedProgress(cards("running"))
        assertNotNull(shown())
        notifier.cancelFinishedProgress(cards("succeeded"))
        assertNull(shown())
    }

    @Test
    fun `단계가 있으면 끝난 구간까지만 채우고 done 만 끝까지 채운다`() {
        val notifier = notifier()
        val plan = arrayOf("segments" to "33,33,34", "done" to "1")
        var seq = 0
        for ((state, filled) in listOf("running" to 33, "approval" to 33, "failed" to 33, "done" to 100)) {
            notifier.handle(push(++seq, state, state, *plan))
            val extras = shown(state)!!.extras
            assertEquals(state, filled, extras.getInt(Notification.EXTRA_PROGRESS))
            assertEquals(state, 100, extras.getInt(Notification.EXTRA_PROGRESS_MAX))
            assertFalse(state, extras.getBoolean(Notification.EXTRA_PROGRESS_INDETERMINATE))
        }
        // 다 찬 뒤에도 도는 일에는 구간이 오지 않는다.
        notifier.handle(push(++seq, "running", "running"))
        assertTrue(shown("running")!!.extras.getBoolean(Notification.EXTRA_PROGRESS_INDETERMINATE))
        assertEquals(emptyList<Int>(), TaskProgressPush.from(push(1, more = arrayOf("segments" to "50,x")))!!.segments)
    }

    @Test
    fun `모르는 값은 읽지 않는다`() {
        assertNull(TaskProgressPush.from(push(state = "paused")))
        assertNull(TaskProgressPush.from(push() - "seq"))
    }
}

/** 로그아웃·계정 삭제·끊긴 세션은 진행 알림을 모두 지운다. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = SignedInApp::class)
class TaskProgressSessionTest {
    private val app get() = ApplicationProvider.getApplicationContext<SignedInApp>()
    private val manager get() = app.getSystemService(NotificationManager::class.java)

    @Before
    fun setUp() = shadowOf(app as Application).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)

    @After
    fun tearDown() = app.fake.shutdown()

    private fun show() {
        assertTrue(PushNotifier(app).handle(push()))
        assertEquals(1, manager.activeNotifications.size)
    }

    private fun assertCleared() {
        assertEquals(0, manager.activeNotifications.size)
        // 늦게 겹쳐 온 것도 띄우지 않는다.
        assertFalse(PushNotifier(app).handle(push(2)))
    }

    @Test
    fun `로그아웃하면 지운다`() {
        show()
        app.fake.on("POST", "/v1/auth/logout", "", 204)
        runBlocking { app.sessions.signOut() }
        assertCleared()
    }

    private fun sessionEnds(code: String) {
        show()
        app.fake.on("GET", "/v1/me", """{"error":{"code":"unauthorized"}}""", 401)
        app.fake.on("POST", "/v1/auth/refresh", """{"error":{"code":"$code"}}""", 401)
        runBlocking { assertTrue(app.sessions.authorized { app.api.me(it) } is ApiResult.Failure) }
        assertCleared()
    }

    @Test
    fun `다른 기기에서 계정을 지운 것을 알면 지운다`() = sessionEnds("account_deleted")

    @Test
    fun `세션이 끊긴 것을 알면 지운다`() = sessionEnds("invalid_grant")
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TaskProgressSettingTest {
    @get:Rule
    val rule = createComposeRule()

    @Test
    fun `알림 화면의 작업 진행 스위치는 바로 저장한다`() {
        val saved = mutableListOf<Boolean>()
        val notifier = object : Notifier by Notifier.None {
            override val showsTaskProgress = true
        }
        val setting = NotificationSetting(load = { true }, loadProgress = { true }, saveProgress = { saved.add(it) })
        rule.setContent {
            CompositionLocalProvider(LocalNotifier provides notifier) {
                PickleTheme { ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, {}, notifications = setting) }
            }
        }
        rule.onNodeWithText("나의 피클").performClick()
        rule.onNodeWithText("알림 설정").performScrollTo().performClick()
        rule.onNodeWithText("작업 진행").performClick()
        rule.waitForIdle()
        assertEquals(listOf(false), saved)
    }
}
