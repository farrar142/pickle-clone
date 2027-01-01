package app.pickleclone.widget

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import app.pickleclone.BuildConfig
import app.pickleclone.R
import app.pickleclone.inAppLanguage
import app.pickleclone.ui.widget.SoundAction
import app.pickleclone.ui.widget.SoundController
import app.pickleclone.ui.widget.SoundOutput
import app.pickleclone.ui.widget.SoundState
import app.pickleclone.ui.widget.SoundTrack
import app.pickleclone.ui.widget.synthesize
import app.pickleclone.ui.widget.synthesizeChime
import java.io.File

/** 위젯이 읽는 소리 상태. */
class SoundPrefs(private val context: Context) {
    private val prefs get() = context.getSharedPreferences("widget_sounds", Context.MODE_PRIVATE)

    fun load(): SoundState = SoundState.fromValues(prefs.all.mapValues { it.value.toString() })

    fun save(state: SoundState) {
        prefs.edit().apply { state.toValues().forEach { (key, value) -> putString(key, value) } }.apply()
        updateWidgets(context)
    }
}

/** 위젯의 배경음악·소리·타이머. 틀거나 타이머가 도는 동안만 떠 있는다. */
class SoundService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private val players = mutableMapOf<SoundTrack, MediaPlayer>()
    private var chime: MediaPlayer? = null
    private var timer: Runnable? = null
    private val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build()
    private val focus by lazy {
        // 통화나 다른 앱의 소리가 가져가면 그만둔다.
        AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(attributes)
            .setOnAudioFocusChangeListener { if (it == AudioManager.AUDIOFOCUS_LOSS || it == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) interrupted() }
            .build()
    }
    private val audio get() = getSystemService(AudioManager::class.java)
    private var focused = false

    private val output = object : SoundOutput {
        override fun play(track: SoundTrack, volume: Float) {
            if (track == SoundTrack.Silence) release()
            else if (!focused) focused = audio.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
            val player = players.getOrPut(track) {
                player(file(track.name) { synthesize(track) }).apply {
                    isLooping = true
                    start()
                }
            }
            player.setVolume(volume, volume)
        }

        override fun stop(track: SoundTrack) {
            players.remove(track)?.release()
        }

        override fun release() {
            if (focused) audio.abandonAudioFocusRequest(focus)
            focused = false
        }

        override fun chime(volume: Float) {
            chime?.release()
            chime = player(file("chime") { synthesizeChime() }).apply {
                setVolume(volume, volume)
                start()
            }
        }

        override fun after(millis: Long?, block: () -> Unit) {
            timer?.let(handler::removeCallbacks)
            timer = millis?.let { Runnable(block).also { run -> handler.postDelayed(run, it) } }
        }
    }

    private val controller by lazy {
        val prefs = SoundPrefs(this)
        SoundController(output, System::currentTimeMillis, prefs::load, prefs::save, ended = {
            // 종소리가 끝난 뒤에 내려간다.
            handler.postDelayed({ if (!SoundPrefs(this).load().active) quit() }, CHIME_MS)
        })
    }

    override fun onCreate() {
        super.onCreate()
        running = true
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // startForegroundService 로 불렸으므로 끄는 것이어도 먼저 올린다.
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        SoundAction.of(intent?.action?.substringAfterLast('.'))?.let(controller::handle)
        if (!SoundPrefs(this).load().active) quit()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        players.values.forEach(MediaPlayer::release)
        players.clear()
        chime?.release()
        output.release()
        running = false
        // 시스템이 내렸으면 틀던 것이 없어졌다.
        SoundPrefs(this).let { prefs -> prefs.load().takeIf { it.active }?.let { prefs.save(it.stopped()) } }
        super.onDestroy()
    }

    private fun interrupted() {
        focused = false
        controller.silence()
        if (!SoundPrefs(this).load().active) quit()
    }

    private fun quit() {
        output.release()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun player(file: File) = MediaPlayer().apply {
        setAudioAttributes(attributes)
        setWakeMode(this@SoundService, PowerManager.PARTIAL_WAKE_LOCK)
        setDataSource(file.path)
        prepare()
    }

    private fun file(name: String, make: () -> ByteArray): File {
        val folder = File(cacheDir, "sounds").apply { mkdirs() }
        return File(folder, "$name.wav").also { if (!it.exists()) it.writeBytes(make()) }
    }

    private fun notification() = run {
        val phone = inAppLanguage()
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel(CHANNEL_ID, phone.getString(R.string.widget_sounds_channel), NotificationManager.IMPORTANCE_LOW))
        NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(phone.getString(R.string.widget_sounds_playing))
            .setOngoing(true)
            .addAction(0, phone.getString(R.string.widget_sounds_stop), intent(this, SoundAction.Stop))
            .build()
    }

    companion object {
        /** 이 프로세스에 서비스가 떠 있다. */
        var running = false
            private set

        private const val CHANNEL_ID = "sounds"
        private const val NOTIFICATION_ID = 7002
        private const val CHIME_MS = 2_500L

        fun intent(context: Context, action: SoundAction): PendingIntent = PendingIntent.getForegroundService(
            context,
            0,
            Intent(context, SoundService::class.java).setAction("${BuildConfig.BASE_APPLICATION_ID}.SOUND.${action.key}"),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }
}
