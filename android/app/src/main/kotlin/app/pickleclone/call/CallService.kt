package app.pickleclone.call

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import app.pickleclone.BuildConfig
import app.pickleclone.MainActivity
import app.pickleclone.PickleApp
import app.pickleclone.R
import app.pickleclone.inAppLanguage

/** 홈 화면으로 나가도 마이크를 쓰도록 통화 동안 떠 있는다. 통화 화면이 앞에 있을 때 시작한다. */
class CallService : Service() {
    private val systemCall by lazy { SystemCall(applicationContext) }

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(newBase.inAppLanguage())
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_END) {
            endAll()
            return START_NOT_STICKY
        }
        val name = intent?.getStringExtra(EXTRA_NAME) ?: getString(R.string.app_name)
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel(CHANNEL_ID, getString(R.string.call_channel), NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        val end = PendingIntent.getService(this, 1, Intent(this, CallService::class.java).setAction(ACTION_END), PendingIntent.FLAG_IMMUTABLE)
        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(name)
            .setContentText(getString(R.string.call_ongoing))
            .setContentIntent(open)
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .addAction(0, getString(R.string.call_end), end)
            .build()
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        systemCall.start(name, ::endAll)
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        systemCall.stop()
        super.onDestroy()
    }

    /** 최근 앱에서 밀어내면 통화를 끝낸다. */
    override fun onTaskRemoved(rootIntent: Intent?) = endAll()

    /** 통화나 받은 연습 전화. 둘은 겹치지 않는다. */
    private fun endAll(reason: String = CallController.REASON_USER) {
        val entry = (application as PickleApp).calls
        entry.calls.end(reason)
        entry.phone?.hangUp()
        stopSelf()
    }

    companion object {
        private const val CHANNEL_ID = "call"
        private const val NOTIFICATION_ID = 7001
        private const val ACTION_END = BuildConfig.BASE_APPLICATION_ID + ".CALL_END"
        private const val EXTRA_NAME = "name"

        fun foreground(context: Context) = object : CallForeground {
            // 앱이 앞에 있을 때만 불려 startService 로 충분하다. startForegroundService 는 바로 끝낸 통화에서 앱을 죽인다.
            override fun start(pickleName: String) {
                context.startService(Intent(context, CallService::class.java).putExtra(EXTRA_NAME, pickleName))
            }

            override fun stop() {
                context.stopService(Intent(context, CallService::class.java))
            }
        }
    }
}
