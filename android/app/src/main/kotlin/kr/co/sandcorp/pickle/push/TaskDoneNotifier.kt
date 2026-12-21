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

/** 작업 끝 알림. 앱이 전경이면 아무것도 띄우지 않는다. */
class TaskDoneNotifier(private val context: Context, private val isForeground: () -> Boolean = { AppForeground.isForeground }) {
    /** 데이터 메시지를 받았다. 알림을 띄웠으면 true. */
    fun handle(data: Map<String, String>): Boolean {
        val push = TaskDonePush.from(data) ?: return false
        if (isForeground()) return false
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false
        ensureChannel()
        val label = context.getString(if (push.ok) R.string.push_done else R.string.push_failed)
        val n = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(push.title.ifBlank { label })
            .setContentText(push.summary.ifBlank { label })
            .setSubText(label)
            .setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(context, push.taskId.hashCode(), openChatIntent(context, push.cardId), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            .build()
        NotificationManagerCompat.from(context).notify(push.taskId, NOTIFICATION_ID, n)
        return true
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < 26) return
        val nm = context.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL_ID, context.getString(R.string.push_channel), NotificationManager.IMPORTANCE_DEFAULT))
    }

    companion object {
        const val CHANNEL_ID = "task_done"
        const val NOTIFICATION_ID = 1
        const val ACTION_OPEN_CHAT = "kr.co.sandcorp.pickle.OPEN_CHAT"
        const val EXTRA_CARD_ID = "cardId"

        /** 알림을 누르면 앱을 열어 채팅으로 간다. */
        fun openChatIntent(context: Context, cardId: String): Intent =
            Intent(context, MainActivity::class.java)
                .setAction(ACTION_OPEN_CHAT)
                .putExtra(EXTRA_CARD_ID, cardId)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
}
