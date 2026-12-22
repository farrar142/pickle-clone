package kr.co.sandcorp.pickle.push

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import kr.co.sandcorp.pickle.MainActivity
import kr.co.sandcorp.pickle.R

/** 작업 끝·허락 요청 알림. 앱이 전경이면 아무것도 띄우지 않는다. */
class PushNotifier(private val context: Context, private val isForeground: () -> Boolean = { AppForeground.isForeground }) {
    /** 데이터 메시지를 받았다. 알림을 띄웠으면 true. */
    fun handle(data: Map<String, String>): Boolean {
        val done = TaskDonePush.from(data)
        val permission = PermissionPush.from(data)
        if (done == null && permission == null) return false
        if (isForeground()) return false
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false
        ensureChannels()
        if (done != null) showTaskDone(done) else showPermission(permission!!)
        return true
    }

    private fun showTaskDone(push: TaskDonePush) {
        val label = context.getString(if (push.ok) R.string.push_done else R.string.push_failed)
        val n = builder(TASK_DONE_CHANNEL_ID, push.taskId, openChatIntent(context, push.cardId))
            .setContentTitle(push.title.ifBlank { label })
            .setContentText(push.summary.ifBlank { label })
            .setSubText(label)
            .build()
        NotificationManagerCompat.from(context).notify(push.taskId, TASK_DONE_ID, n)
    }

    private fun showPermission(push: PermissionPush) {
        val n = builder(PERMISSION_CHANNEL_ID, push.requestId, openCardIntent(context, push.cardId))
            .setContentTitle(context.getString(R.string.push_permission))
            .setContentText(push.title)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .build()
        NotificationManagerCompat.from(context).notify(push.requestId, PERMISSION_ID, n)
    }

    private fun builder(channelId: String, key: String, intent: Intent) = NotificationCompat.Builder(context, channelId)
        .setSmallIcon(R.drawable.ic_notification)
        .setAutoCancel(true)
        .setContentIntent(PendingIntent.getActivity(context, key.hashCode(), intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))

    private fun ensureChannels() {
        if (Build.VERSION.SDK_INT < 26) return
        val nm = context.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(TASK_DONE_CHANNEL_ID, context.getString(R.string.push_channel), NotificationManager.IMPORTANCE_DEFAULT))
        nm.createNotificationChannel(NotificationChannel(PERMISSION_CHANNEL_ID, context.getString(R.string.push_permission_channel), NotificationManager.IMPORTANCE_HIGH))
    }

    companion object {
        const val TASK_DONE_CHANNEL_ID = "task_done"
        const val PERMISSION_CHANNEL_ID = "permission"
        const val TASK_DONE_ID = 1
        const val PERMISSION_ID = 2
        const val ACTION_OPEN_CHAT = "kr.co.sandcorp.pickle.OPEN_CHAT"
        const val ACTION_OPEN_CARD = "kr.co.sandcorp.pickle.OPEN_CARD"
        const val EXTRA_CARD_ID = "cardId"

        /** 알림을 누르면 앱을 열어 채팅으로 간다. */
        fun openChatIntent(context: Context, cardId: String): Intent =
            Intent(context, MainActivity::class.java)
                .setAction(ACTION_OPEN_CHAT)
                .putExtra(EXTRA_CARD_ID, cardId)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)

        /** 채팅의 그 카드 말풍선으로 간다. */
        fun openCardIntent(context: Context, cardId: String): Intent = openChatIntent(context, cardId).setAction(ACTION_OPEN_CARD)
    }
}
