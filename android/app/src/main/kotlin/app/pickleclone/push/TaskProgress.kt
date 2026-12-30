package app.pickleclone.push

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import app.pickleclone.PickleApp
import app.pickleclone.R
import app.pickleclone.inAppLanguage
import app.pickleclone.protocol.CardSnapshot
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/** 작업 진행 알림의 데이터 메시지(`type=task_progress`, `server/packages/protocol` 의 `TaskProgressPushData`). */
data class TaskProgressPush(
    val userId: String,
    val taskId: String,
    val cardId: String,
    val seq: Long,
    /** running·input·approval·done·failed·removed */
    val state: String,
    val title: String,
    val body: String,
    val dismissAt: Long?,
    /** 단계마다의 구간 길이(명세 20 §4). 비었으면 구간 없는 막대다. */
    val segments: List<Int> = emptyList(),
    /** 채운 구간 수. */
    val done: Int = 0,
    /** `input`·`approval` 이 기다리는 요청. */
    val requestId: String? = null,
) {
    val ended: Boolean get() = state in ENDED

    companion object {
        private const val MAX_SEGMENTS = 5
        private val ENDED = setOf("done", "failed", "removed")
        private val STATES = ENDED + setOf("running", "input", "approval")

        fun from(data: Map<String, String>): TaskProgressPush? {
            if (data["type"] != "task_progress") return null
            fun value(key: String) = data[key]?.takeIf { it.isNotBlank() }
            val segments = data["segments"]?.split(',')?.map { it.toIntOrNull() ?: 0 }?.takeIf { list -> list.size <= MAX_SEGMENTS && list.all { it > 0 } }.orEmpty()
            return TaskProgressPush(
                userId = value("userId") ?: return null,
                taskId = value("taskId") ?: return null,
                cardId = value("cardId") ?: return null,
                seq = value("seq")?.toLongOrNull() ?: return null,
                state = value("state")?.takeIf { it in STATES } ?: return null,
                title = data["title"].orEmpty(),
                body = data["body"].orEmpty(),
                dismissAt = data["dismissAt"]?.toLongOrNull(),
                segments = segments,
                done = data["done"]?.toIntOrNull()?.coerceIn(0, segments.size) ?: 0,
                requestId = value("requestId"),
            )
        }
    }
}

/** 최근 작업마다의 마지막 `seq` 와, 더는 띄우지 않는지(끝남·지움). */
private class ProgressMarks(context: Context) {
    data class Mark(val seq: Long, val closed: Boolean)

    private val prefs = context.getSharedPreferences("pickle_task_progress", Context.MODE_PRIVATE)

    private fun load(): LinkedHashMap<String, Mark> {
        val marks = LinkedHashMap<String, Mark>()
        for (line in prefs.getString(KEY, "").orEmpty().lineSequence()) {
            val parts = line.split('\t')
            if (parts.size == 3) marks[parts[0]] = Mark(parts[1].toLongOrNull() ?: 0, parts[2] == "1")
        }
        return marks
    }

    operator fun get(taskId: String): Mark? = load()[taskId]

    /** 방금 바꾼 것이 맨 뒤다. 오래된 것부터 버린다. */
    operator fun set(taskId: String, mark: Mark) {
        val marks = load()
        marks.remove(taskId)
        marks[taskId] = mark
        val text = marks.entries.toList().takeLast(KEEP).joinToString("\n") { "${it.key}\t${it.value.seq}\t${if (it.value.closed) 1 else 0}" }
        prefs.edit().putString(KEY, text).apply()
    }

    fun clear() {
        prefs.edit().clear().apply()
    }

    private companion object {
        const val KEY = "marks"
        const val KEEP = 50
    }
}

/**
 * 작업마다 알림 하나(명세 20 §3). FCM 과 소켓이 같은 것을 가져와도 `seq` 로 한 번만 반영한다.
 * 앱이 앞에 있어도 띄운다.
 */
class TaskProgressNotifier(
    private val base: Context,
    private val currentUserId: () -> String? = { (base.applicationContext as? PickleApp)?.sessions?.current()?.userId },
    /** 앱 잠금이 켜져 있으면 제목은 상태만, 본문은 없다. */
    private val hideContent: () -> Boolean = { (base.applicationContext as? PickleApp)?.lock?.enabled == true },
    private val now: () -> Long = System::currentTimeMillis,
    private val sdk: Int = Build.VERSION.SDK_INT,
    private val canPromote: () -> Boolean = { NotificationManagerCompat.from(base).canPostPromotedNotifications() },
    private val isForeground: () -> Boolean = { AppForeground.isForeground },
) {
    private val context get() = base.inAppLanguage()
    private val marks = ProgressMarks(base)

    /** 알림을 띄웠거나 고쳤으면 true. */
    fun handle(push: TaskProgressPush): Boolean = synchronized(LOCK) {
        if (push.userId != currentUserId()) return false
        val mark = marks[push.taskId]
        if (mark != null && push.seq <= mark.seq) return false
        marks[push.taskId] = ProgressMarks.Mark(push.seq, closed = push.ended || mark?.closed == true)
        val left = if (push.ended) (push.dismissAt ?: (now() + DISMISS_MS)) - now() else TIMEOUT_MS
        if (push.state == "removed" || left <= 0) {
            cancel(push.taskId)
            return false
        }
        // 지웠거나 끝난 작업은 다시 띄우지 않는다.
        if (mark?.closed == true) return false
        // 「작업 진행」이 꺼져 있으면 요청 알림만 뜬다.
        if (!channelOn(base)) return false
        post(push, minOf(left, TIMEOUT_MS))
    }

    private fun post(push: TaskProgressPush, timeoutMs: Long): Boolean {
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false
        ensureChannel(base)
        val phrase = context.getString(
            when (push.state) {
                "input" -> if (push.body in CHOICE_LABELS) R.string.task_progress_choice else R.string.push_input
                "approval" -> R.string.push_permission
                "done" -> R.string.task_progress_done
                "failed" -> R.string.push_failed
                else -> R.string.task_progress_working
            },
        )
        val hidden = hideContent()
        val running = push.state == "running"
        val title = if (hidden || !running) phrase else push.title.ifBlank { phrase }
        val text = when {
            hidden -> null
            running -> push.body.ifBlank { null }
            else -> push.title.ifBlank { null }
        }
        // Android 16 의 Live Update 만 밀 수 없게 둔다. 그 아래와 허용하지 않은 기기는 보통 알림이다.
        val live = !push.ended && sdk >= 36 && canPromote()
        val open = PendingIntent.getActivity(context, "progress-${push.taskId}".hashCode(), PushNotifier.openCardIntent(context, push.cardId), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val dismiss = PendingIntent.getBroadcast(
            context,
            push.taskId.hashCode(),
            Intent(context, TaskProgressDismissReceiver::class.java).putExtra(EXTRA_TASK_ID, push.taskId),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        // 기다리는 일 하나에는 알림도 하나다: 입력·허락을 기다리면 이 알림이 요청 알림이 되고 한 번 소리를 낸다.
        val asking = push.state == "input" || push.state == "approval"
        val alerted = asking && (alreadyAsking(push.taskId, push.requestId) || requestShown(push.requestId))
        val loud = asking && requestChannelOn() && (alerted || !isForeground())
        val channel = if (loud) PushNotifier.PERMISSION_CHANNEL_ID else CHANNEL_ID
        if (loud) push.requestId?.let { NotificationManagerCompat.from(base).cancel(it, PushNotifier.PERMISSION_ID) }
        val public = builder(push.state, channel).setContentTitle(phrase).build()
        val notification = builder(push.state, channel)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(progressBar(push))
            .setContentIntent(open)
            .setDeleteIntent(dismiss)
            // 도는 동안 누르면 남고(지우면 다음 갱신이 다시 띄운다), 끝난 것은 누르면 지운다.
            .setAutoCancel(push.ended)
            .setOngoing(live)
            .setRequestPromotedOngoing(live)
            .setOnlyAlertOnce(alerted || !loud)
            .setPriority(if (loud) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_LOW)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(public)
            .setTimeoutAfter(timeoutMs)
            .addExtras(
                Bundle().apply {
                    putString(PushNotifier.EXTRA_CARD_ID, push.cardId)
                    putBoolean(EXTRA_ENDED, push.ended)
                    push.requestId?.let { putString(EXTRA_REQUEST_ID, it) }
                },
            )
            .build()
        NotificationManagerCompat.from(context).notify(push.taskId, ID, notification)
        return true
    }

    private fun builder(state: String, channel: String): NotificationCompat.Builder {
        val builder = NotificationCompat.Builder(context, channel).setSmallIcon(R.drawable.ic_notification)
        when (state) {
            "input", "approval" -> builder.setColor(COLOR_YOUR_TURN)
            "failed" -> builder.setColor(COLOR_FAILED)
        }
        return builder
    }

    private fun shown(id: Int) = base.getSystemService(NotificationManager::class.java).activeNotifications.filter { it.id == id }

    private fun alreadyAsking(taskId: String, requestId: String?): Boolean = shown(ID).any {
        it.tag == taskId && it.notification.channelId == PushNotifier.PERMISSION_CHANNEL_ID &&
            (requestId == null || it.notification.extras.getString(EXTRA_REQUEST_ID).let { old -> old == null || old == requestId })
    }

    private fun requestShown(requestId: String?): Boolean = shown(PushNotifier.PERMISSION_ID).any { it.tag == requestId }

    private fun requestChannelOn(): Boolean =
        base.getSystemService(NotificationManager::class.java).getNotificationChannel(PushNotifier.PERMISSION_CHANNEL_ID)?.importance != NotificationManager.IMPORTANCE_NONE

    /**
     * 요청 알림을 띄울 자리에 그 작업의 진행 알림이 있으면 그것을 요청으로 바꾼다. 바꿨거나 이미 요청이면 true —
     * false 면 부른 쪽이 요청 알림을 띄운다. [taskId] 를 모르면 요청 id 로 찾는다.
     */
    fun asRequest(requestId: String, taskId: String, phrase: Int, title: String): Boolean = synchronized(LOCK) {
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false
        if (!channelOn(base) || !requestChannelOn()) return false
        val current = shown(ID).firstOrNull {
            !it.notification.extras.getBoolean(EXTRA_ENDED) && (it.tag == taskId || it.notification.extras.getString(EXTRA_REQUEST_ID) == requestId)
        } ?: return false
        val tag = current.tag ?: return false
        if (alreadyAsking(tag, requestId)) return true
        // 채널은 부른 쪽이 만든다.
        val notification = Notification.Builder.recoverBuilder(context, current.notification)
            .setChannelId(PushNotifier.PERMISSION_CHANNEL_ID)
            .setContentTitle(context.getString(phrase))
            .setContentText(title.takeUnless { hideContent() })
            .setColor(COLOR_YOUR_TURN)
            .setOnlyAlertOnce(false)
            .addExtras(Bundle().apply { putString(EXTRA_REQUEST_ID, requestId) })
            .build()
        NotificationManagerCompat.from(context).notify(tag, ID, notification)
        return true
    }

    /** 「작업 진행」을 껐다: 떠 있는 것을 바로 지운다. */
    fun cancelAll() = synchronized(LOCK) { shown(ID).forEach { cancel(it.tag ?: return@forEach) } }

    /**
     * 진행 막대. 단계가 있으면 구간과 구간 끝의 점을 두고 끝난 구간까지만 채운다(Android 16 아래는 점 없는 막대).
     * 없으면 끝나지 않은 동안은 끝없는 막대, `done` 만 끝까지 채운다.
     */
    private fun progressBar(push: TaskProgressPush): NotificationCompat.ProgressStyle {
        val style = NotificationCompat.ProgressStyle()
        if (push.segments.isEmpty()) {
            return when (push.state) {
                "done" -> style.setProgress(FULL)
                "failed" -> style.setProgress(0)
                else -> style.setProgressIndeterminate(true)
            }
        }
        var end = 0
        for (length in push.segments) {
            end += length
            style.addProgressSegment(NotificationCompat.ProgressStyle.Segment(length))
            style.addProgressPoint(NotificationCompat.ProgressStyle.Point(end))
        }
        return style.setProgress(if (push.state == "done") end else push.segments.take(push.done).sum())
    }

    private fun cancel(taskId: String) = NotificationManagerCompat.from(base).cancel(taskId, ID)

    /** 그 작업의 「작업 끝」 알림을 띄웠다: 진행 알림은 거두고 다시 띄우지 않는다. */
    fun replacedByDone(taskId: String) = synchronized(LOCK) {
        val channel = base.getSystemService(NotificationManager::class.java).getNotificationChannel(PushNotifier.TASK_DONE_CHANNEL_ID)
        if (!NotificationManagerCompat.from(base).areNotificationsEnabled() || channel?.importance == NotificationManager.IMPORTANCE_NONE) return
        marks[taskId] = ProgressMarks.Mark(marks[taskId]?.seq ?: 0, closed = true)
        cancel(taskId)
    }

    /** 소켓으로만 받는 빌드(FCM 없음): 끊긴 사이 끝난 작업의 알림을 받은 작업 카드로 거둔다. */
    fun cancelFinished(cards: Map<String, CardSnapshot>) = cancelShown(base) { notification ->
        if (notification.extras.getBoolean(EXTRA_ENDED)) return@cancelShown false
        val state = cards[notification.extras.getString(PushNotifier.EXTRA_CARD_ID)]?.state as? JsonObject
        (state?.get("status") as? JsonPrimitive)?.contentOrNull in FINISHED
    }

    companion object {
        const val CHANNEL_ID = "task_progress"
        const val ID = 14
        const val EXTRA_TASK_ID = "taskId"
        private const val EXTRA_ENDED = "taskEnded"
        private const val EXTRA_REQUEST_ID = "taskRequestId"
        private const val TIMEOUT_MS = 8 * 60 * 60 * 1_000L
        private const val DISMISS_MS = 10 * 60 * 1_000L
        private const val FULL = 100
        private const val COLOR_YOUR_TURN = 0xFF1A73E8.toInt()
        private const val COLOR_FAILED = 0xFFE8710A.toInt()
        private val FINISHED = setOf("succeeded", "failed")

        /** 고르기는 `state` 가 `input` 이고 본문이 서버의 고정 문구(`CHOICE_WAITING_LABEL`)다. */
        private val CHOICE_LABELS = setOf("선택을 기다리는 중", "Waiting for your choice", "選択を待っています")
        private val LOCK = Any()

        private fun ensureChannel(context: Context) {
            val manager = context.getSystemService(NotificationManager::class.java)
            // 입력·허락을 기다리는 진행 알림은 요청 알림의 채널로 간다.
            manager.createNotificationChannel(
                NotificationChannel(PushNotifier.PERMISSION_CHANNEL_ID, context.inAppLanguage().getString(R.string.push_permission_channel), NotificationManager.IMPORTANCE_HIGH),
            )
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, context.inAppLanguage().getString(R.string.task_progress_channel), NotificationManager.IMPORTANCE_LOW),
            )
        }

        /** 서버에 알리는 값: 앱 알림과 「작업 진행」 채널이 모두 켜져 있다. */
        fun channelOn(context: Context): Boolean {
            ensureChannel(context)
            return deviceBlock(context, CHANNEL_ID) == null
        }

        /** 앱이 앞으로 왔다: 끝난 것을 지운다. */
        fun cancelEnded(context: Context) = cancelShown(context) { it.extras.getBoolean(EXTRA_ENDED) }

        /** 로그아웃·계정 삭제·끊긴 세션: 띄운 것과 적어 둔 것을 모두 비운다. */
        fun clear(context: Context) = synchronized(LOCK) {
            cancelShown(context) { true }
            ProgressMarks(context).clear()
        }

        /** 밀어서 지웠다: 그 작업은 다시 띄우지 않는다. */
        fun dismissed(context: Context, taskId: String) = synchronized(LOCK) {
            val marks = ProgressMarks(context)
            marks[taskId] = ProgressMarks.Mark(marks[taskId]?.seq ?: 0, closed = true)
        }

        private fun cancelShown(context: Context, which: (Notification) -> Boolean) {
            val manager = context.getSystemService(NotificationManager::class.java)
            for (shown in manager.activeNotifications) {
                if (shown.id == ID && which(shown.notification)) manager.cancel(shown.tag, shown.id)
            }
        }
    }
}

class TaskProgressDismissReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        TaskProgressNotifier.dismissed(context, intent.getStringExtra(TaskProgressNotifier.EXTRA_TASK_ID) ?: return)
    }
}
