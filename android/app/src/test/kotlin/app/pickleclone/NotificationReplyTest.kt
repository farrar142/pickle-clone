package app.pickleclone

import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import android.os.Bundle
import android.os.Looper
import androidx.core.app.RemoteInput
import androidx.test.core.app.ApplicationProvider
import app.pickleclone.push.AppForeground
import app.pickleclone.push.PushNotifier
import app.pickleclone.push.ReplyReceiver
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

private val DONE = mapOf("type" to "task_done", "taskId" to "t1", "cardId" to "c1", "title" to "맛집 조사", "status" to "succeeded", "summary" to "식당 세 곳을 찾았어요.")
private val START = mapOf("type" to "peer", "errandId" to "e1", "start" to "1", "title" to "민수님 피클과 대화를 시작했어요")
private val CONNECTION = mapOf("type" to "connection", "connectionId" to "k1", "title" to "다시 연결해 주세요")

/** 알림의 분류·답장·내용 숨기기(명세 21 §16.21). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = SignedInApp::class)
class NotificationReplyTest {
    private val app: SignedInApp = ApplicationProvider.getApplicationContext()
    private val manager get() = app.getSystemService(NotificationManager::class.java)
    private fun shown(tag: String, id: Int): Notification? = shadowOf(manager).getNotification(tag, id)

    @Before
    fun setUp() {
        shadowOf(app).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        AppForeground.reset()
    }

    @After
    fun tearDown() = app.fake.shutdown()

    @Test
    fun 대화_시작과_일반_알림은_각자의_분류로_간다() {
        val notifier = PushNotifier(app)
        assertTrue(notifier.handle(START))
        assertEquals(PushNotifier.PEER_START_CHANNEL_ID, shown("e1", PushNotifier.PEER_START_ID)!!.channelId)
        // 그 대화를 열면 거둔다.
        notifier.cancelStart("e1")
        assertNull(shown("e1", PushNotifier.PEER_START_ID))
        assertTrue(notifier.handle(CONNECTION))
        assertEquals(PushNotifier.GENERAL_CHANNEL_ID, shadowOf(manager).activeNotifications.single { it.tag == "k1" }.notification.channelId)
        assertEquals("일반 알림", manager.getNotificationChannel(PushNotifier.GENERAL_CHANNEL_ID).name.toString())
    }

    @Test
    fun 알림에서_답장을_보내면_메시지로_가고_알림을_거둔다() {
        app.fake.on("POST", "/v1/messages", """{"messageId":"m1"}""")
        PushNotifier(app).handle(DONE)
        val action = shown("t1", PushNotifier.TASK_DONE_ID)!!.actions.single()
        assertEquals("답장", action.title.toString())

        val filled = Intent(shadowOf(action.actionIntent).savedIntent)
        RemoteInput.addResultsToIntent(
            arrayOf(RemoteInput.Builder(ReplyReceiver.KEY_TEXT).build()),
            filled,
            Bundle().apply { putCharSequence(ReplyReceiver.KEY_TEXT, "고마워") },
        )
        ReplyReceiver().onReceive(app, filled)
        awaitMain { shown("t1", PushNotifier.TASK_DONE_ID) == null }

        val sent = app.fake.requests.single { it.method == "POST" && it.path == "/v1/messages" }
        assertTrue(sent.body.readUtf8().contains("\"text\":\"고마워\""))
    }

    @Test
    fun 보내지_못한_답장은_그_자리에_알린다() {
        app.fake.on("POST", "/v1/messages", """{"error":{"code":"rate_limited"}}""", 429)
        PushNotifier(app).handle(DONE)
        val filled = Intent(shadowOf(shown("t1", PushNotifier.TASK_DONE_ID)!!.actions.single().actionIntent).savedIntent)
        RemoteInput.addResultsToIntent(
            arrayOf(RemoteInput.Builder(ReplyReceiver.KEY_TEXT).build()),
            filled,
            Bundle().apply { putCharSequence(ReplyReceiver.KEY_TEXT, "고마워") },
        )
        ReplyReceiver().onReceive(app, filled)
        // 내용 숨기기가 켜져 있어도 실패는 실패로 보인다.
        app.lock.chooseHideNotifications(true)
        awaitMain { shown("t1", PushNotifier.TASK_DONE_ID)?.extras?.getCharSequence(Notification.EXTRA_TITLE)?.toString() == "답장을 보내지 못했어요" }
    }

    @Test
    fun 피클_대화_알림은_확인_요청에만_답장이_없다() {
        val result = mapOf("type" to "peer", "errandId" to "e2", "cardId" to "c2", "title" to "민수")
        val notifier = PushNotifier(app)
        notifier.handle(result)
        assertNotNull(shown("e2", PushNotifier.PEER_ID)!!.actions)
        notifier.handle(result + ("errandId" to "e3") + ("ask" to "1"))
        assertNull(shown("e3", PushNotifier.PEER_ID)!!.actions)
    }

    @Test
    fun 앱_잠금이_켜져_있으면_답장을_달지_않는다() {
        app.lock.chooseEnabled(true)
        PushNotifier(app).handle(DONE)
        assertNull(shown("t1", PushNotifier.TASK_DONE_ID)!!.actions)
    }

    @Test
    fun 알림_내용_숨기기는_앱_잠금_없이도_제목과_본문을_가린다() {
        app.lock.chooseHideNotifications(true)
        PushNotifier(app).handle(DONE)
        val posted = shown("t1", PushNotifier.TASK_DONE_ID)!!
        val text = posted.extras.getCharSequence(Notification.EXTRA_TITLE).toString() + posted.extras.getCharSequence(Notification.EXTRA_TEXT)
        assertTrue("맛집" !in text && "식당" !in text)
        assertNull(posted.actions)
    }

    /** 답장은 다른 스레드의 통신 뒤 메인에서 이어진다: 그 일이 끝나는 것을 기다린다. */
    private fun awaitMain(done: () -> Boolean) {
        val deadline = System.nanoTime() + 5_000_000_000L
        while (!done()) {
            check(System.nanoTime() < deadline) { "답장 처리가 끝나지 않았다" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.onSpinWait()
        }
    }
}
