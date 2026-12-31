package app.pickleclone.widget

import android.os.Build
import android.app.LocaleManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.content.res.Resources
import android.graphics.BitmapFactory
import android.os.Bundle
import android.os.SystemClock
import android.view.View
import android.widget.RemoteViews
import app.pickleclone.R
import app.pickleclone.protocol.PickleLook
import app.pickleclone.protocol.WireJson
import app.pickleclone.ui.widget.SoundAction
import app.pickleclone.ui.widget.SoundState
import app.pickleclone.ui.widget.SoundTrack
import app.pickleclone.ui.widget.WidgetOpen
import app.pickleclone.ui.widget.WidgetPin
import app.pickleclone.ui.widget.WidgetSnapshot
import java.io.File
import org.json.JSONObject

/** 2×1 의 이름은 이 글자 크기를 넘으면 숨긴다. 두 버튼 자리를 지킨다. */
private const val NAME_MAX_FONT_SCALE = 1.15f

/** 이 폭부터 큰 위젯이 소리 버튼을 보인다(4칸). */
private const val WIDE_MIN_DP = 250

private fun folder(context: Context) = File(context.filesDir, "widget")

private fun nameFile(context: Context) = File(folder(context), "snapshot.json")

private fun pictureFile(context: Context) = File(folder(context), "pickle.png")

/** 이름·모습·그림만 둔다. 위젯은 이 파일만 읽고 서버에 묻지 않는다. */
class AndroidWidgetSnapshot(private val context: Context) : WidgetSnapshot {
    override fun write(name: String, look: PickleLook?, png: ByteArray?) {
        folder(context).mkdirs()
        val json = JSONObject().put("name", name)
        look?.let { json.put("look", JSONObject(WireJson.encodeToString(PickleLook.serializer(), it))) }
        nameFile(context).writeText(json.toString())
        if (png == null) pictureFile(context).delete() else pictureFile(context).writeBytes(png)
        updateWidgets(context)
    }

    override fun clear() {
        folder(context).deleteRecursively()
        updateWidgets(context)
    }
}

class AndroidWidgetPin(private val context: Context) : WidgetPin {
    private val manager get() = context.getSystemService(AppWidgetManager::class.java)

    override val supported: Boolean get() = manager?.isRequestPinAppWidgetSupported == true

    override fun request() {
        manager?.requestPinAppWidget(ComponentName(context, LargeWidget::class.java), null, null)
    }
}

fun updateWidgets(context: Context) {
    val manager = context.getSystemService(AppWidgetManager::class.java) ?: return
    for (provider in listOf(SmallWidget(), LargeWidget())) {
        val ids = manager.getAppWidgetIds(ComponentName(context, provider.javaClass))
        if (ids.isNotEmpty()) provider.onUpdate(context, manager, ids)
    }
}

abstract class PickleWidget(private val layout: Int, private val hidesName: Boolean) : AppWidgetProvider() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        // 좁게 놓은 큰 위젯에는 소리 버튼이 들어가지 않는다.
        for (id in appWidgetIds) {
            val wide = !hidesName && appWidgetManager.getAppWidgetOptions(id).getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH) >= WIDE_MIN_DP
            appWidgetManager.updateAppWidget(id, widgetViews(context, if (wide) R.layout.widget_wide else layout, hidesName))
        }
    }

    override fun onAppWidgetOptionsChanged(context: Context, appWidgetManager: AppWidgetManager, appWidgetId: Int, newOptions: Bundle) {
        onUpdate(context, appWidgetManager, intArrayOf(appWidgetId))
    }

    override fun onReceive(context: Context, intent: Intent) {
        // 켠 뒤·업데이트 뒤에 오는 갱신: 서비스가 없는데 틀고 있다고 적혀 있으면 지운다.
        if (intent.action == AppWidgetManager.ACTION_APPWIDGET_UPDATE && !SoundService.running) {
            val prefs = SoundPrefs(context)
            prefs.load().takeIf { it.active }?.let { prefs.save(it.stopped()) }
        }
        if (intent.action == Intent.ACTION_LOCALE_CHANGED) updateWidgets(context) else super.onReceive(context, intent)
    }
}

class SmallWidget : PickleWidget(R.layout.widget_small, hidesName = true)

class LargeWidget : PickleWidget(R.layout.widget_large, hidesName = false)

private fun widgetViews(context: Context, layout: Int, hidesName: Boolean): RemoteViews {
    val snapshot = runCatching { JSONObject(nameFile(context).readText()) }.getOrNull()
    val phone = phoneLanguage(context)
    val name = snapshot?.optString("name").orEmpty().ifBlank { phone.getString(R.string.widget_default_name) }
    val look = snapshot?.optJSONObject("look")
    val picture = pictureFile(context).takeIf { it.exists() }?.let { BitmapFactory.decodeFile(it.path) }
    return RemoteViews(context.packageName, layout).apply {
        // setBackgroundColor 는 모서리를 없앤다.
        setInt(R.id.widget_root, "setBackgroundResource", background(look?.takeIf { it.optString("kind") == "plain" }?.optString("color")))
        if (picture != null) setImageViewBitmap(R.id.widget_picture, picture) else setImageViewResource(R.id.widget_picture, R.drawable.widget_pickle)
        setTextViewText(R.id.widget_name, name)
        val hidden = hidesName && context.resources.configuration.fontScale > NAME_MAX_FONT_SCALE
        setViewVisibility(R.id.widget_name, if (hidden) View.GONE else View.VISIBLE)
        setContentDescription(R.id.widget_chat, phone.getString(if (endsWithVowel(name)) R.string.widget_chat_desc_vowel else R.string.widget_chat_desc, name))
        setContentDescription(R.id.widget_call, phone.getString(R.string.widget_call_desc, name))
        setOnClickPendingIntent(R.id.widget_root, openIntent(context, WidgetOpen.Chat))
        setOnClickPendingIntent(R.id.widget_chat, openIntent(context, WidgetOpen.Chat))
        setOnClickPendingIntent(R.id.widget_call, openIntent(context, WidgetOpen.Call))
        if (layout == R.layout.widget_wide) soundViews(context, phone, SoundPrefs(context).load())
    }
}

private fun RemoteViews.soundViews(context: Context, phone: Context, state: SoundState) {
    val ambient = when (state.ambient) {
        SoundTrack.Rain -> R.string.widget_sound_rain
        SoundTrack.Waves -> R.string.widget_sound_waves
        else -> R.string.widget_sound
    }
    setTextViewText(R.id.widget_music, phone.getString(if (state.music) R.string.widget_music_on else R.string.widget_music))
    setTextViewText(R.id.widget_sound, phone.getString(ambient))
    setTextViewText(R.id.widget_volume, phone.getString(R.string.widget_volume, state.volume))
    val left = state.timerEndsAt - System.currentTimeMillis()
    val counting = state.timerMinutes > 0 && left > 0
    setViewVisibility(R.id.widget_countdown, if (counting) View.VISIBLE else View.GONE)
    setChronometerCountDown(R.id.widget_countdown, true)
    setChronometer(R.id.widget_countdown, SystemClock.elapsedRealtime() + left, null, counting)
    setTextViewText(R.id.widget_timer, if (counting) phone.getString(R.string.widget_timer_minutes, state.timerMinutes) else phone.getString(R.string.widget_timer))
    setContentDescription(R.id.widget_volume_down, phone.getString(R.string.widget_volume_down))
    setContentDescription(R.id.widget_volume_up, phone.getString(R.string.widget_volume_up))
    for ((id, action) in listOf(
        R.id.widget_music to SoundAction.Music,
        R.id.widget_sound to SoundAction.Ambient,
        R.id.widget_volume_down to SoundAction.VolumeDown,
        R.id.widget_volume_up to SoundAction.VolumeUp,
        R.id.widget_timer to SoundAction.Timer,
    )) setOnClickPendingIntent(id, SoundService.intent(context, action))
}

/** 위젯의 문구는 앱에서 고른 언어가 아니라 휴대폰 언어를 따른다. 버튼 글자는 런처가 그렇게 읽는다. */
internal fun phoneLanguage(context: Context): Context {
    // 앱 언어를 고르면 이 프로세스의 `Resources.getSystem()` 도 그 언어가 된다. 13 부터는 휴대폰 언어를 따로 묻는다.
    val locales = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        context.getSystemService(LocaleManager::class.java).systemLocales
    } else {
        Resources.getSystem().configuration.locales
    }
    return context.createConfigurationContext(Configuration(context.resources.configuration).apply { setLocales(locales) })
}

/** 받침 없는 한글로 끝나면 「와」를 쓴다. */
private fun endsWithVowel(name: String): Boolean = name.last().let { it in '가'..'힣' && (it - '가') % 28 == 0 }

private fun background(color: String?): Int = when (color) {
    null -> R.drawable.widget_bg
    "blue" -> R.drawable.widget_bg_blue
    "purple" -> R.drawable.widget_bg_purple
    "pink" -> R.drawable.widget_bg_pink
    "red" -> R.drawable.widget_bg_red
    "orange" -> R.drawable.widget_bg_orange
    "yellow" -> R.drawable.widget_bg_yellow
    "gray" -> R.drawable.widget_bg_gray
    // 모르는 색은 그림과 같이 초록으로 본다.
    else -> R.drawable.widget_bg_green
}

private fun openIntent(context: Context, open: WidgetOpen): PendingIntent = PendingIntent.getActivity(
    context,
    open.ordinal,
    Intent(context, WidgetEntryActivity::class.java).setAction(open.action),
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
)
