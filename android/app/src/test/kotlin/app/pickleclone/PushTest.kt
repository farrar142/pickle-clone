package app.pickleclone

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import app.pickleclone.protocol.CardSnapshot
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.ComponentName
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertFalse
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
import app.pickleclone.protocol.StoredSession
import app.pickleclone.push.AppForeground
import app.pickleclone.push.PermissionPush
import app.pickleclone.push.PushNotifier
import app.pickleclone.push.TaskDonePush

private val DONE = mapOf("type" to "task_done", "taskId" to "t1", "cardId" to "c1", "title" to "맛집 조사", "status" to "succeeded", "summary" to "식당 세 곳을 찾았어요.")

private val ASK = mapOf("type" to "permission_request", "requestId" to "r1", "taskId" to "t1", "cardId" to "p1", "title" to "귤을 주문할까요?")

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PushNotifyTest {
    private val context: Application = ApplicationProvider.getApplicationContext()
    private val nm get() = shadowOf(context.getSystemService(NotificationManager::class.java))

    @Before
    fun setUp() {
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        AppForeground.reset()
    }

    @Test
    fun 뒤에_갔다가_돌아올_때만_돌아온_것이다() {
        AppForeground.reset()
        assertFalse(AppForeground.onStart()) // 처음 켬
        AppForeground.onStop(rotating = true)
        assertFalse(AppForeground.onStart())
        AppForeground.onStop()
        assertTrue(AppForeground.onStart())
    }

    @Test
    fun 앱에서_답하거나_만료된_카드의_알림은_거둔다() {
        val notifier = PushNotifier(context)
        fun card(status: String) = listOf(CardSnapshot(buildJsonObject { put("requestId", "r1"); put("status", status) }, 1))
        for (closed in listOf("answered", "done", "expired")) {
            notifier.handle(ASK)
            notifier.cancelAnswered(card("open"))
            assertEquals(1, nm.size())
            notifier.cancelAnswered(card(closed))
            assertEquals(0, nm.size())
        }
    }

    @Test
    fun 본_작업의_끝_알림만_거둔다() {
        val notifier = PushNotifier(context)
        notifier.handle(DONE)
        notifier.handle(DONE + mapOf("taskId" to "t2", "cardId" to "c2", "status" to "failed"))
        notifier.handle(ASK)
        notifier.cancelSeen(setOf("c2", "p1"))
        assertEquals(2, nm.size())
        notifier.cancelSeen(setOf("c1"))
        assertEquals(1, nm.size())
    }

    private fun open(requestId: String, vararg fields: Pair<String, String>, status: String = "open") = CardSnapshot(
        buildJsonObject {
            put("requestId", requestId)
            put("status", status)
            fields.forEach { put(it.first, it.second) }
        },
        1,
    )

    private fun posted(id: String) = nm.getNotification(id, PushNotifier.PERMISSION_ID)

    @Test
    fun 전경에서_버린_요청은_앱을_나갈_때_알린다() {
        AppForeground.onStart()
        val notifier = PushNotifier(context)
        assertFalse(notifier.handle(ASK))
        assertTrue(AppForeground.onStop())
        notifier.notifyPending(mapOf("p1" to open("r1", "title" to "귤을 주문할까요?")))
        assertEquals("허락이 필요해요", posted("r1").extras.getString("android.title"))
        assertEquals("귤을 주문할까요?", posted("r1").extras.getString("android.text"))
        assertEquals("p1", shadowOf(posted("r1").contentIntent).savedIntent.getStringExtra(PushNotifier.EXTRA_CARD_ID))
    }

    @Test
    fun 입력과_직접_조작_요청도_하나씩만_알린다() {
        val notifier = PushNotifier(context)
        val cards = mapOf(
            "v1" to open("r2", "form" to "login", "site" to "shop.example"),
            "k1" to open("r3", "host" to "shop.example"),
            "old" to open("r4", "title" to "지난 요청", status = "answered"),
            "sent" to open("r5", "title" to "방금 누른 요청"),
        )
        notifier.notifyPending(cards, answering = setOf("r5"))
        notifier.notifyPending(cards, answering = setOf("r5"))
        assertEquals(2, nm.size())
        assertEquals("입력이 필요해요", posted("r2").extras.getString("android.title"))
        assertEquals("shop.example 로그인", posted("r2").extras.getString("android.text"))
        assertEquals("직접 해야 하는 단계가 있어요", posted("r3").extras.getString("android.text"))
    }

    @Test
    fun 회전은_나간_것이_아니다() {
        AppForeground.onStart()
        assertFalse(AppForeground.onStop(rotating = true))
    }

    @Test
    fun 전경이면_표시하지_않는다() {
        AppForeground.onStart()
        assertEquals(false, PushNotifier(context).handle(DONE))
        assertEquals(0, nm.size())
    }

    @Test
    fun 후경이면_작업_제목과_결과_한_줄로_알림을_만든다() {
        assertEquals(true, PushNotifier(context).handle(DONE))
        assertEquals(1, nm.size())
        val n = nm.allNotifications.single()
        assertEquals("맛집 조사", shadowOf(n).contentTitle.toString())
        assertEquals("식당 세 곳을 찾았어요.", shadowOf(n).contentText.toString())
    }

    @Test
    fun 작은_아이콘은_단색_알림_아이콘이다() {
        PushNotifier(context).handle(DONE)
        assertEquals(R.drawable.ic_notification, nm.allNotifications.single().smallIcon.resId)
    }

    @Test
    fun FCM_기본_알림_아이콘도_같은_아이콘이다() {
        val info = context.packageManager.getApplicationInfo(context.packageName, android.content.pm.PackageManager.GET_META_DATA)
        assertEquals(R.drawable.ic_notification, info.metaData.getInt("com.google.firebase.messaging.default_notification_icon"))
    }

    @Test
    fun 알림을_누르면_채팅으로_가는_인텐트() {
        PushNotifier(context).handle(DONE)
        val intent = shadowOf(nm.allNotifications.single().contentIntent).savedIntent
        assertEquals(ComponentName(context, MainActivity::class.java), intent.component)
        assertEquals(PushNotifier.ACTION_OPEN_CHAT, intent.action)
        assertEquals("c1", intent.getStringExtra(PushNotifier.EXTRA_CARD_ID))
    }

    @Test
    fun 친구_알림은_누르면_연락처로_간다() {
        val title = "민수 님이 친구가 되고 싶어 해요"
        assertTrue(PushNotifier(context, isForeground = { false }).handle(mapOf("type" to "friend_request", "title" to title)))
        val shown = nm.allNotifications.single()
        assertEquals(PushNotifier.FRIEND_CHANNEL_ID, shown.channelId)
        assertEquals(PushNotifier.ACTION_OPEN_CONTACTS, shadowOf(shown.contentIntent).savedIntent.action)
    }

    @Test
    fun 권한이_없거나_모르는_메시지는_조용히_건너뛴다() {
        assertEquals(false, PushNotifier(context).handle(mapOf("type" to "other")))
        assertEquals(false, PushNotifier(context).handle(DONE - "cardId"))
        shadowOf(context).denyPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        assertEquals(false, PushNotifier(context).handle(DONE))
        assertEquals(0, nm.size())
    }

    @Test
    fun 허락_요청은_후경에서_제목과_카드_제목_한_줄로_띄우고_누르면_그_카드로_간다() {
        assertEquals(true, PushNotifier(context).handle(ASK))
        val n = nm.allNotifications.single()
        assertEquals("허락이 필요해요", shadowOf(n).contentTitle.toString())
        assertEquals("귤을 주문할까요?", shadowOf(n).contentText.toString())
        assertEquals("permission", n.channelId)
        val intent = shadowOf(n.contentIntent).savedIntent
        assertEquals(PushNotifier.ACTION_OPEN_CARD, intent.action)
        assertEquals("p1", intent.getStringExtra(PushNotifier.EXTRA_CARD_ID))
    }

    @Test
    fun 입력_카드_푸시는_입력이_필요해요로_띄우고_누르면_그_카드로_간다() {
        assertEquals(true, PushNotifier(context).handle(ASK + ("input" to "1")))
        val n = nm.allNotifications.single()
        assertEquals("입력이 필요해요", shadowOf(n).contentTitle.toString())
        val intent = shadowOf(n.contentIntent).savedIntent
        assertEquals(PushNotifier.ACTION_OPEN_CARD, intent.action)
        assertEquals("p1", intent.getStringExtra(PushNotifier.EXTRA_CARD_ID))
    }

    @Test
    fun 허락_요청도_전경이면_띄우지_않는다() {
        AppForeground.onStart()
        assertEquals(false, PushNotifier(context).handle(ASK))
        assertEquals(0, nm.size())
    }

    @Test
    fun 알림_채널은_작업_끝_기본과_허락_피클_대화_높음이다() {
        PushNotifier(context).handle(ASK)
        val channels = context.getSystemService(NotificationManager::class.java).notificationChannels.associate { it.id to it.importance }
        assertEquals(mapOf("task_done" to NotificationManager.IMPORTANCE_DEFAULT, "permission" to NotificationManager.IMPORTANCE_HIGH, "peer_talk" to NotificationManager.IMPORTANCE_HIGH, "peer_start" to NotificationManager.IMPORTANCE_DEFAULT, "general" to NotificationManager.IMPORTANCE_DEFAULT, "task_progress" to NotificationManager.IMPORTANCE_LOW), channels)
    }

    @Test
    fun 허락_데이터_읽기() {
        assertEquals(PermissionPush("r1", "t1", "p1", "귤을 주문할까요?"), PermissionPush.from(ASK))
        assertNull(PermissionPush.from(ASK - "cardId"))
        assertNull(PermissionPush.from(DONE))
    }

    @Test
    fun 하지_못한_일은_제목이_하지_못했어요이고_본문에서_되풀이하지_않는다() {
        for (data in listOf(DONE + ("summary" to "하지 못했어요 · 가게가 닫혀 있었어요."), DONE + ("status" to "failed") + ("summary" to "가게가 닫혀 있었어요."), DONE + ("summary" to "Couldn’t do it · 가게가 닫혀 있었어요."), DONE + ("summary" to "できませんでした · 가게가 닫혀 있었어요."), DONE + ("summary" to "無法完成 · 가게가 닫혀 있었어요."), DONE + ("summary" to "Yapılamadı · 가게가 닫혀 있었어요."))) {
            context.getSystemService(NotificationManager::class.java).cancelAll()
            PushNotifier(context).handle(data)
            val n = nm.allNotifications.single()
            assertEquals("하지 못했어요", shadowOf(n).contentTitle.toString())
            assertEquals("가게가 닫혀 있었어요.", shadowOf(n).contentText.toString())
            assertEquals("맛집 조사", n.extras.getCharSequence(android.app.Notification.EXTRA_SUB_TEXT).toString())
        }
    }

    @Test
    fun 데이터_메시지_읽기() {
        assertEquals(TaskDonePush("t1", "c1", "맛집 조사", true, "식당 세 곳을 찾았어요."), TaskDonePush.from(DONE))
        assertEquals(false, TaskDonePush.from(DONE + ("status" to "failed"))!!.ok)
        assertNull(TaskDonePush.from(emptyMap()))
    }

    @Test
    fun 전화를_거는_동안_조용한_진행_중_알림을_두고_끝나면_지운다() {
        val notifier = PushNotifier(context, isForeground = { false })
        val live = mapOf("type" to "phone_live", "phoneCallId" to "p1", "title" to "전화 대행", "body" to "치과에 전화하고 있어요", "cardId" to "c1")
        assertTrue(notifier.handle(live))
        val posted = nm.getNotification("p1", PushNotifier.PHONE_LIVE_ID)
        assertTrue(posted.flags and Notification.FLAG_ONGOING_EVENT != 0)
        assertTrue(posted.timeoutAfter > 0)
        assertEquals(NotificationManager.IMPORTANCE_LOW, context.getSystemService(NotificationManager::class.java).getNotificationChannel(posted.channelId).importance)
        val intent = shadowOf(posted.contentIntent).savedIntent
        assertEquals(PushNotifier.ACTION_OPEN_CARD, intent.action)
        assertEquals("c1", intent.getStringExtra(PushNotifier.EXTRA_CARD_ID))

        // 주인에게 묻는 알림은 진행 중 알림과 다른 칸이고 소리가 난다.
        assertTrue(notifier.handle(mapOf("type" to "phone", "phoneCallId" to "p1", "title" to "전화 대행", "body" to "물어볼 것이 있어요")))
        val ask = nm.getNotification("p1", PushNotifier.PHONE_ID)
        assertEquals(NotificationManager.IMPORTANCE_HIGH, context.getSystemService(NotificationManager::class.java).getNotificationChannel(ask.channelId).importance)
        assertEquals(2, nm.size())

        notifier.handle(mapOf("type" to "phone_live", "phoneCallId" to "p1", "ended" to "1"))
        assertNull(nm.getNotification("p1", PushNotifier.PHONE_LIVE_ID))
        assertEquals(1, nm.size())
    }

    @Test
    fun 알림을_허용하면_도는_전화의_진행_중_알림을_바로_띄운다() {
        val server = FakeServer()
        val harness = Harness(server).also { it.store.save(StoredSession("access", "refresh", "u1")) }
        fun call(id: String, status: String) = """{"id":"$id","label":"치과","status":"$status","practice":false}"""
        server.on("GET", "/v1/phone-calls", """{"phoneCalls":[${call("p1", "dialing")},${call("p2", "completed")}]}""")
        val card = CardSnapshot(buildJsonObject { put("status", "done"); put("phoneCallId", "p1") }, 1)
        val notifier = PushNotifier(context, isForeground = { true })

        runBlocking { notifier.restoreLive(harness.api, harness.sessions, mapOf("c1" to card)) }

        val posted = nm.getNotification("p1", PushNotifier.PHONE_LIVE_ID)
        assertEquals("치과에 전화하고 있어요", posted.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
        assertEquals("c1", shadowOf(posted.contentIntent).savedIntent.getStringExtra(PushNotifier.EXTRA_CARD_ID))
        // 이미 끝난 전화는 띄우지 않는다.
        assertEquals(1, nm.size())
        server.shutdown()
    }

    @Test
    fun 앱_잠금이_켜져_있으면_알림에_종류_이름만_싣는다() {
        PushNotifier(context, hideContent = { true }).apply {
            handle(DONE)
            handle(ASK)
        }
        val done = nm.getNotification("t1", PushNotifier.TASK_DONE_ID).extras
        assertEquals("작업 끝", done.getCharSequence("android.title").toString())
        assertEquals("앱에서 확인해 주세요", done.getCharSequence("android.text").toString())
        assertEquals(null, done.getCharSequence("android.subText"))
        assertEquals("앱에서 확인해 주세요", posted("r1").extras.getCharSequence("android.text").toString())
    }
}

class PushTokenTest {
    private lateinit var fake: FakeServer

    @Before
    fun setUp() {
        fake = FakeServer()
    }

    @After
    fun tearDown() = fake.shutdown()

    private fun controller(h: Harness, token: String?) = AppController(
        api = h.api, sessions = h.sessions, store = h.store, install = InstallInfo(h.store.deviceId(), "Pixel", "0.1.1", "1"),
        serverBaseUrl = fake.baseUrl, scope = CoroutineScope(SupervisorJob() + Dispatchers.Default), chat = h.chat, pushToken = { token },
    )

    @Test
    fun 토큰이_갱신되면_서버에_등록한다() = runBlocking {
        val h = Harness(fake).also { it.store.save(StoredSession("a1", "r1", "u1")) }
        fake.on("POST", "/v1/devices/push-token", "", 204)
        controller(h, null).syncPushToken("new-token")
        val req = fake.requests.single { it.path == "/v1/devices/push-token" }
        assertEquals("Bearer a1", req.getHeader("Authorization"))
        val body = req.body.readUtf8()
        assertTrue(body.contains("\"fcmToken\":\"new-token\""))
        assertTrue(body.contains("\"taskProgress\":false"))
    }

    @Test
    fun 로그인하면_가진_토큰을_등록한다() = runBlocking {
        val h = Harness(fake).also { it.store.save(StoredSession("a1", "r1", "u1")) }
        fake.on("GET", "/v1/me", """{"user":{"id":"u1"},"pickle":null,"onboardingStep":"terms"}""")
        fake.on("POST", "/v1/devices/push-token", "", 204)
        controller(h, "cur-token").start()
        assertTrue(fake.requests.single { it.path == "/v1/devices/push-token" }.body.readUtf8().contains("cur-token"))
    }

    @Test
    fun FCM_이_꺼진_빌드나_로그아웃_상태는_호출하지_않는다() = runBlocking {
        val h = Harness(fake)
        controller(h, "t").syncPushToken()
        h.store.save(StoredSession("a1", "r1", "u1"))
        controller(h, null).syncPushToken()
        assertEquals(0, fake.count("/v1/devices/push-token"))
    }

    @Test
    fun 알림에서_들어오면_채팅_요청이_커진다() {
        val c = controller(Harness(fake), null)
        assertEquals(0, c.chatRequests.value)
        c.showChat()
        assertEquals(1, c.chatRequests.value)
        assertNull(c.focusCard.value)
        c.showChat("p1")
        assertEquals("p1", c.focusCard.value)
        c.cardFocused()
        assertNull(c.focusCard.value)
        assertNotNull(c)
    }
}
