package app.pickleclone.push

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.provider.Settings

/**
 * 그 채널의 알림이 기기 설정에서 막혀 있으면 푸는 설정 화면, 아니면 null.
 * 앱 알림을 통째로 끈 때는 채널 화면에서 켤 수 없어 앱 알림 화면을 연다.
 */
fun deviceBlock(context: Context, channelId: String): Intent? {
    val manager = context.getSystemService(NotificationManager::class.java)
    val action = when {
        !manager.areNotificationsEnabled() -> Settings.ACTION_APP_NOTIFICATION_SETTINGS
        manager.getNotificationChannel(channelId)?.importance == NotificationManager.IMPORTANCE_NONE -> Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS
        else -> return null
    }
    return Intent(action)
        .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        .putExtra(Settings.EXTRA_CHANNEL_ID, channelId)
}
