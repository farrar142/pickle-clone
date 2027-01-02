package app.pickleclone.push

import android.provider.Settings
import app.pickleclone.ui.call.isLivePhone
import app.pickleclone.protocol.phoneCalls
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.ApiResult
import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import app.pickleclone.BuildConfig
import app.pickleclone.MainActivity
import app.pickleclone.PickleApp
import app.pickleclone.ui.NotificationKind
import app.pickleclone.ui.Notifier
import app.pickleclone.R
import app.pickleclone.inAppLanguage
import app.pickleclone.protocol.CardSnapshot
import app.pickleclone.ui.isChoice

/** 작업 끝·허락 요청 알림. 앱이 전경이면 띄우지 않는다(연습 전화는 받는 화면이 보일 때만). */
class PushNotifier(
    private val base: Context,
    /** 종류별 파일이 만드는 알림(`type=briefing`·`schedule`·`connection`·`phone`). */
    private val notices: List<(Context, Map<String, String>) -> Notice?> = listOf(::briefingNotice, ::suggestionNotice, ::scheduleNotice, ::connectionNotice, ::phoneNotice, ::friendNotice, ::loginRequestNotice, ::nearbyNotice),
    /** 그 전화의 받는 화면·통화 화면이 지금 눈앞에 있다. */
    private val phoneOnScreen: (String) -> Boolean = { id -> AppForeground.resumed && (base.applicationContext as? PickleApp)?.calls?.phone?.onScreen(id) == true },
    /** 앱 잠금이나 「알림 내용 숨기기」가 켜져 있으면 알림에 내용을 싣지 않는다. */
    private val hideContent: () -> Boolean = { (base.applicationContext as? PickleApp)?.lock?.let { it.enabled || it.hideNotifications } == true },
    private val progress: TaskProgressNotifier = TaskProgressNotifier(base, hideContent = hideContent),
    private val isForeground: () -> Boolean = { AppForeground.isForeground },
) : Notifier {
    /** 앱에서 고른 언어로 글을 읽는다. */
    private val context get() = base.inAppLanguage()

    /** 데이터 메시지를 받았다. 알림을 띄웠으면 true. */
    fun handle(data: Map<String, String>): Boolean {
        if (data["type"] == "phone_live") return phoneLive(data)
        if (data["type"] == "task_progress") return TaskProgressPush.from(data)?.let(progress::handle) == true
        val done = TaskDonePush.from(data)
        val permission = PermissionPush.from(data)
        val peer = PeerPush.from(data)
        val notice = notices.firstNotNullOfOrNull { it(context, data) }
        if (done == null && permission == null && peer == null && notice == null) return false
        // 연습 전화는 홈으로 가는 사이에도 오므로, 받는 화면이 실제로 보일 때만 알리지 않는다.
        if (if (notice?.id == PHONE_ID) notice.tag in AppForeground.seenPhones || phoneOnScreen(notice.tag) else isForeground()) return false
        if (notice != null) {
            val notification = noticeOf(notice)
            if (notice.replies) notification.addReply(notice.tag, notice.id)
            return post(notice.tag, notice.id, notification.build())
        }
        if (peer != null) {
            val notification = peerTalk(peer)
            // 확인 요청은 카드에서 답해야 한다: 채팅으로 가는 답장을 달지 않는다.
            val id = if (peer.start) PEER_START_ID else PEER_ID
            if (!peer.ask) notification.addReply(peer.errandId, id)
            // 대화 시작은 같은 용건의 확인 요청을 덮지 않게 자리를 따로 둔다.
            return post(peer.errandId, id, notification.build())
        }
        if (done == null) return askFor(permission!!)
        val posted = post(done.taskId, TASK_DONE_ID, taskDone(done).addReply(done.taskId, TASK_DONE_ID).build())
        if (posted) progress.replacedByDone(done.taskId)
        return posted
    }

    override val showsTaskProgress: Boolean get() = true

    fun cancelFinishedProgress(cards: Map<String, CardSnapshot>) = progress.cancelFinished(cards)

    /**
     * 실제 전화를 거는 중·통화 중의 진행 중 알림. 소리 없이 떠 있고 누르면 그 카드로 간다. `ended` 면 지운다.
     * 지우는 알림이 닿지 않아도 통화 한도가 지나면 사라진다.
     */
    private fun phoneLive(data: Map<String, String>): Boolean {
        val phoneCallId = data["phoneCallId"]?.takeIf { it.isNotBlank() } ?: return false
        if (data["ended"] != null) {
            NotificationManagerCompat.from(context).cancel(phoneCallId, PHONE_LIVE_ID)
            return false
        }
        val title = data["title"]?.takeIf { it.isNotBlank() } ?: return false
        if (Build.VERSION.SDK_INT >= 26) {
            context.getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(PHONE_LIVE_CHANNEL_ID, context.getString(R.string.phone_live_channel), NotificationManager.IMPORTANCE_LOW),
            )
        }
        val card = data["cardId"].orEmpty()
        val notification = builder(PHONE_LIVE_CHANNEL_ID, "live-$phoneCallId", openCardIntent(context, card))
            .setContentTitle(title)
            .setContentText(data["body"])
            .setOngoing(true)
            .setAutoCancel(false)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setTimeoutAfter(PHONE_LIVE_TIMEOUT_MS)
            .build()
        return post(phoneCallId, PHONE_LIVE_ID, notification)
    }

    /**
     * 알림을 막 허용했다: 허용 전에 온 `phone_live` 는 버려졌으므로, 지금 도는 실제 전화의 진행 중 알림을 앱이 만든다.
     * 끝난 전화는 띄우지 않는다. 누르면 갈 카드는 [cards] 에서 찾고, 아직 없으면 채팅이 열린다.
     */
    suspend fun restoreLive(api: PickleApi, sessions: SessionManager, cards: Map<String, CardSnapshot>) {
        val calls = (sessions.authorized { api.phoneCalls(it) } as? ApiResult.Ok)?.value ?: return
        for (call in calls) {
            if (call.practice || call.inbound || !isLivePhone(call.status)) continue
            val card = cards.entries.firstOrNull { (it.value.state as? JsonObject)?.text("phoneCallId") == call.id }?.key.orEmpty()
            phoneLive(
                mapOf(
                    "phoneCallId" to call.id,
                    "title" to context.getString(R.string.phone_live_title),
                    "body" to context.getString(R.string.phone_live_body, call.label),
                    "cardId" to card,
                ),
            )
        }
    }

    /** 걸려 오는 중에 받는 화면을 두고 나갔다. */
    fun notifyRinging(phoneCallId: String, label: String) {
        val body = context.getString(R.string.phone_ring_body, label)
        handle(mapOf("type" to "phone", "phoneCallId" to phoneCallId, "ringing" to "1", "title" to context.getString(R.string.phone_channel), "body" to body))
    }

    /** 그 전화의 결과·기록을 앱에서 봤다: 남은 알림을 거두고, 늦게 온 푸시도 띄우지 않는다. */
    override fun seenPhone(phoneCallId: String) {
        AppForeground.seenPhones += phoneCallId
        cancelRinging(phoneCallId)
        NotificationManagerCompat.from(context).cancel(phoneCallId, PHONE_LIVE_ID)
    }

    override fun cancelRinging(phoneCallId: String) {
        NotificationManagerCompat.from(context).cancel(phoneCallId, PHONE_ID)
    }

    override fun blockedSettings(): (() -> Unit)? {
        if (context.getSystemService(NotificationManager::class.java).areNotificationsEnabled()) return null
        return { context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
    }

    override fun unblock(kind: NotificationKind): (() -> Unit)? {
        if (kind == NotificationKind.TaskProgress) TaskProgressNotifier.channelOn(base)
        val channel = when (kind) {
            NotificationKind.TaskDone -> TASK_DONE_CHANNEL_ID
            NotificationKind.Peer -> PEER_CHANNEL_ID
            NotificationKind.TaskProgress -> TaskProgressNotifier.CHANNEL_ID
            NotificationKind.Friend -> FRIEND_CHANNEL_ID
        }
        val settings = deviceBlock(context, channel)
            // 「피클 대화」 줄은 대화 시작 분류를 기기에서 끈 것도 보인다.
            ?: (if (kind == NotificationKind.Peer) deviceBlock(context, PEER_START_CHANNEL_ID) else null)
            ?: return null
        return { context.startActivity(settings) }
    }

    /**
     * 앱이 뒤로 갔다: 아직 답을 기다리는 허락·입력·직접 조작 요청을 알린다(전경에서 버린 푸시를 대신한다).
     * [answering] 은 버튼을 눌러 확정을 기다리는 요청이다.
     */
    fun notifyPending(cards: Map<String, CardSnapshot>, answering: Set<String> = emptySet()) {
        for ((cardId, card) in cards) {
            val state = card.state as? JsonObject ?: continue
            val requestId = state.text("requestId") ?: continue
            if (state.text("status") != "open" || requestId in answering) continue
            val form = state.text("form")
            val takeover = state.text("host") != null
            val title = when {
                form != null -> inputTitle(form, state)
                takeover -> context.getString(R.string.push_takeover)
                else -> state.text("title").orEmpty()
            }
            val push = PermissionPush(requestId, taskId = "", cardId, title, input = form != null || takeover, choice = card.state.isChoice())
            askFor(push)
        }
    }

    /** 그 작업의 진행 알림이 떠 있으면 그것이 요청 알림이 되고, 없으면 요청 알림을 띄운다. */
    private fun askFor(push: PermissionPush): Boolean {
        ensureChannels()
        return progress.asRequest(push.requestId, push.taskId, phraseOf(push), push.title) || post(push.requestId, PERMISSION_ID, permissionRequest(push))
    }

    override fun clearTaskProgress() = progress.cancelAll()

    /** 입력 카드의 알림 본문. 서버가 푸시에 싣는 제목(`inputTitle`)과 같은 말이다. */
    private fun inputTitle(form: String, state: JsonObject): String = when (form) {
        "login" -> context.getString(R.string.push_input_login, state.text("site").orEmpty())
        "code" -> context.getString(R.string.push_input_code, state.text("site").orEmpty())
        "card" -> context.getString(R.string.push_input_card)
        "access" -> context.getString(R.string.push_input_access)
        "card_site" -> context.getString(R.string.push_input_card_site)
        "item_site" -> context.getString(R.string.push_input_item_site)
        else -> state.text("label") ?: context.getString(R.string.push_input_secret)
    }

    private fun post(tag: String, id: Int, notification: Notification, hidden: Boolean = hideContent()): Boolean {
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false
        ensureChannels()
        // 권한 확인과 notify 를 한 함수에 둔다 — lint(MissingPermission)는 함수 밖의 확인을 보지 못한다.
        if (hidden) hide(notification)
        NotificationManagerCompat.from(context).notify(tag, id, notification)
        return true
    }

    /** 제목은 종류 이름(채널 이름)만, 본문은 고정 문구로 바꾼다. */
    private fun hide(notification: Notification) {
        val kind = context.getSystemService(NotificationManager::class.java).getNotificationChannel(notification.channelId)?.name
        notification.extras.apply {
            putCharSequence(Notification.EXTRA_TITLE, kind)
            putCharSequence(Notification.EXTRA_TEXT, context.getString(R.string.push_hidden))
            remove(Notification.EXTRA_SUB_TEXT)
            remove(Notification.EXTRA_BIG_TEXT)
        }
        notification.tickerText = null
    }

    /** 앱에서 답했거나 만료돼 닫힌 카드의 허락·입력 알림을 거둔다. */
    fun cancelAnswered(cards: Collection<CardSnapshot>) {
        val notifications = NotificationManagerCompat.from(context)
        for (card in cards) {
            val state = card.state as? JsonObject ?: continue
            val requestId = state.text("requestId") ?: continue
            if (state.text("status") != "open") notifications.cancel(requestId, PERMISSION_ID)
        }
    }

    override fun cancelStart(errandId: String) {
        NotificationManagerCompat.from(context).cancel(errandId, PEER_START_ID)
    }

    /** 채팅에서 본 작업의 끝·피클 대화 알림을 거둔다. 보지 않은 작업의 알림은 남긴다(#339). */
    override fun cancelSeen(cardIds: Set<String>) {
        if (cardIds.isEmpty()) return
        val nm = context.getSystemService(NotificationManager::class.java)
        for (shown in nm.activeNotifications) {
            if ((shown.id == TASK_DONE_ID || shown.id == PEER_ID) && shown.notification.extras.getString(EXTRA_CARD_ID) in cardIds) nm.cancel(shown.tag, shown.id)
        }
    }

    private fun JsonObject.text(key: String): String? = (this[key] as? JsonPrimitive)?.contentOrNull

    private fun taskDone(push: TaskDonePush): NotificationCompat.Builder {
        val label = context.getString(if (push.ok) R.string.push_done else R.string.push_failed)
        val task = push.title.ifBlank { label }
        return builder(TASK_DONE_CHANNEL_ID, push.taskId, openChatIntent(context, push.cardId))
            // 하지 못한 일은 제목이 그 말을 하고 작업 이름은 위 줄로 간다.
            .setContentTitle(if (push.ok) task else label)
            .setContentText(push.summary.ifBlank { task })
            .setSubText(if (push.ok) label else push.title.ifBlank { null })
            .addExtras(Bundle().apply { putString(EXTRA_CARD_ID, push.cardId) })
    }

    private fun peerTalk(push: PeerPush): NotificationCompat.Builder =
        builder(if (push.start) PEER_START_CHANNEL_ID else PEER_CHANNEL_ID, push.errandId, openCardIntent(context, push.cardId))
            .setContentTitle(push.title)
            .setContentText(push.body.ifBlank { null })
            .addExtras(Bundle().apply { putString(EXTRA_CARD_ID, push.cardId) })

    /**
     * 알림에서 바로 답장(명세 21 §16.21). 보낸 말은 내 피클과의 채팅에 간다.
     * 내용을 숨기는 중(앱 잠금·「알림 내용 숨기기」)이면 달지 않고, 그 밖에도 잠금 화면에서는 기기 인증을 거친다.
     */
    private fun NotificationCompat.Builder.addReply(tag: String, id: Int): NotificationCompat.Builder {
        if (hideContent()) return this
        val label = context.getString(R.string.push_reply)
        val intent = Intent(context, ReplyReceiver::class.java).putExtra(ReplyReceiver.EXTRA_TAG, tag).putExtra(ReplyReceiver.EXTRA_ID, id)
        // 답장 글을 시스템이 담아 주어야 해 MUTABLE 이다. 받는 곳은 이 앱의 receiver 로 못 박혀 있다.
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
        val action = NotificationCompat.Action.Builder(0, label, PendingIntent.getBroadcast(context, "$tag:$id".hashCode(), intent, flags))
            .addRemoteInput(RemoteInput.Builder(ReplyReceiver.KEY_TEXT).setLabel(label).build())
            .setAuthenticationRequired(true)
            .build()
        return addAction(action)
    }

    /** 보내지 못한 답장: 같은 알림 자리에 알리고, 누르면 채팅이 열린다. */
    fun replyFailed(tag: String, id: Int) {
        ensureChannels()
        val failed = builder(GENERAL_CHANNEL_ID, tag, openChatIntent(context, "")).setContentTitle(context.getString(R.string.push_reply_failed)).build()
        // 고정 문구라 내용 숨기기가 켜져 있어도 가리지 않는다: 가리면 실패한 줄 모른다.
        post(tag, id, failed, hidden = false)
    }

    /** 본문은 고정 문구이고 누르면 채팅이 열린다(명세 06 §10). */
    private fun noticeOf(notice: Notice): NotificationCompat.Builder {
        if (Build.VERSION.SDK_INT >= 26) {
            context.getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(notice.channelId, context.getString(notice.channelName), if (notice.urgent) NotificationManager.IMPORTANCE_HIGH else NotificationManager.IMPORTANCE_DEFAULT),
            )
        }
        return builder(notice.channelId, notice.tag, notice.intent ?: openChatIntent(context, ""))
            .setContentTitle(notice.title)
            .setContentText(notice.body)
            .setPriority(if (notice.urgent) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT)
            .apply { notice.timeoutMs?.let(::setTimeoutAfter) }
    }

    private fun phraseOf(push: PermissionPush): Int = when {
        push.choice -> R.string.task_progress_choice
        push.input -> R.string.push_input
        else -> R.string.push_permission
    }

    private fun permissionRequest(push: PermissionPush): Notification =
        builder(PERMISSION_CHANNEL_ID, push.requestId, openCardIntent(context, push.cardId))
            .setContentTitle(context.getString(phraseOf(push)))
            .setContentText(push.title)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            // 나갈 때마다 같은 요청을 덮어써도 다시 울리지 않는다.
            .setOnlyAlertOnce(true)
            .build()

    private fun builder(channelId: String, key: String, intent: Intent) = NotificationCompat.Builder(context, channelId)
        .setSmallIcon(R.drawable.ic_notification)
        .setAutoCancel(true)
        .setContentIntent(PendingIntent.getActivity(context, key.hashCode(), intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))

    private fun ensureChannels() {
        if (Build.VERSION.SDK_INT < 26) return
        val nm = context.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(TASK_DONE_CHANNEL_ID, context.getString(R.string.push_channel), NotificationManager.IMPORTANCE_DEFAULT))
        nm.createNotificationChannel(NotificationChannel(PEER_CHANNEL_ID, context.getString(R.string.push_peer_channel), NotificationManager.IMPORTANCE_HIGH))
        // 「연결」 알림은 「일반 알림」 분류로 옮겼다.
        nm.deleteNotificationChannel("connection")
        nm.createNotificationChannel(NotificationChannel(PEER_START_CHANNEL_ID, context.getString(R.string.peer_start_channel), NotificationManager.IMPORTANCE_DEFAULT))
        nm.createNotificationChannel(NotificationChannel(GENERAL_CHANNEL_ID, context.getString(R.string.general_channel), NotificationManager.IMPORTANCE_DEFAULT))
        nm.createNotificationChannel(NotificationChannel(PERMISSION_CHANNEL_ID, context.getString(R.string.push_permission_channel), NotificationManager.IMPORTANCE_HIGH))
    }

    companion object {
        const val TASK_DONE_CHANNEL_ID = "task_done"
        const val PERMISSION_CHANNEL_ID = "permission"
        const val TASK_DONE_ID = 1
        const val PERMISSION_ID = 2
        const val PEER_CHANNEL_ID = "peer_talk"
        const val PEER_ID = 3
        const val PEER_START_CHANNEL_ID = "peer_start"
        const val PEER_START_ID = 16
        const val GENERAL_CHANNEL_ID = "general"
        const val PHONE_ID = 12
        const val PHONE_LIVE_ID = 13
        const val PHONE_LIVE_CHANNEL_ID = "phone_live"
        private const val PHONE_LIVE_TIMEOUT_MS = 10 * 60 * 1_000L
        const val ACTION_OPEN_PHONE = BuildConfig.BASE_APPLICATION_ID + ".OPEN_PHONE"
        const val EXTRA_PHONE_CALL_ID = "phoneCallId"
        const val ACTION_OPEN_CHAT = BuildConfig.BASE_APPLICATION_ID + ".OPEN_CHAT"
        const val ACTION_OPEN_CARD = BuildConfig.BASE_APPLICATION_ID + ".OPEN_CARD"
        const val EXTRA_CARD_ID = "cardId"
        const val ACTION_OPEN_CONTACTS = BuildConfig.BASE_APPLICATION_ID + ".OPEN_CONTACTS"
        const val FRIEND_CHANNEL_ID = "friend"
        const val LOGIN_CHANNEL_ID = "login_request"

        /** 친구 요청·수락 알림을 누르면 연락처로 간다. */
        fun openContactsIntent(context: Context): Intent = openChatIntent(context, "").setAction(ACTION_OPEN_CONTACTS)

        /** 알림을 누르면 앱을 열어 채팅으로 간다. */
        fun openChatIntent(context: Context, cardId: String): Intent =
            Intent(context, MainActivity::class.java)
                .setAction(ACTION_OPEN_CHAT)
                .putExtra(EXTRA_CARD_ID, cardId)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)

        /** 그 연습 전화의 받는 화면을 연다. */
        fun openPhoneIntent(context: Context, phoneCallId: String): Intent =
            openChatIntent(context, "").setAction(ACTION_OPEN_PHONE).putExtra(EXTRA_PHONE_CALL_ID, phoneCallId)

        /** 채팅의 그 카드 말풍선으로 간다. */
        fun openCardIntent(context: Context, cardId: String): Intent = openChatIntent(context, cardId).setAction(ACTION_OPEN_CARD)
    }
}
