package app.pickleclone.ui.proactive

import android.Manifest
import android.annotation.SuppressLint
import android.app.ActivityManager
import android.app.AppOpsManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.database.Cursor
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.net.Uri
import android.os.Build
import android.os.Process
import android.os.SystemClock
import android.provider.AlarmClock
import android.provider.MediaStore
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.pickleclone.protocol.PHONE_ALARM
import app.pickleclone.protocol.PHONE_LOCATION
import app.pickleclone.protocol.PHONE_LOCATION_BACKGROUND
import app.pickleclone.protocol.PhoneLocation
import app.pickleclone.protocol.PHONE_MUSIC
import app.pickleclone.protocol.PHONE_PHOTO_KIND
import app.pickleclone.protocol.PHONE_SCREEN_TIME
import app.pickleclone.protocol.PHONE_STEPS
import app.pickleclone.protocol.PhoneClockAsk
import app.pickleclone.protocol.PhoneItem
import app.pickleclone.protocol.PhoneItems
import app.pickleclone.protocol.PhoneReadParams
import app.pickleclone.protocol.PickedFile
import app.pickleclone.protocol.StepBase
import app.pickleclone.protocol.phoneInstant
import app.pickleclone.protocol.phoneRange
import app.pickleclone.protocol.screenOnMillis
import app.pickleclone.protocol.stepsItem
import app.pickleclone.ui.shrink
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import java.io.File
import java.util.Calendar
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

private const val ENABLED = "enabled"
private const val APP_TIME = "app_time"
private const val STEP_BASE = "step_base"
private const val SENSOR_WAIT_MS = 5_000L

/**
 * 안드로이드의 휴대폰 데이터. 미리 알림은 플랫폼에 없다.
 * 알람·타이머는 시계 앱에 넘기고, 걸음 수는 걸음 센서, 기기 사용 시간은 화면이 켜진 사건으로 센다(앱별 값은 읽지 않는다).
 */
class AndroidPhoneData(private val context: Context, private val watch: ((Boolean) -> Unit)? = null) : PhoneDataPlatform {
    private val prefs by lazy { context.getSharedPreferences("pickle_phone_data", Context.MODE_PRIVATE) }
    private val sensors get() = context.getSystemService(SensorManager::class.java)
    private val photoDir get() = File(context.cacheDir, "phone-photos")

    override var enabled: Set<String>
        get() = prefs.getStringSet(ENABLED, null).orEmpty().toSet()
        set(value) {
            prefs.edit().putStringSet(ENABLED, value).apply()
        }

    override var appTime: String?
        get() = prefs.getString(APP_TIME, null)
        set(value) {
            prefs.edit().putString(APP_TIME, value).apply()
        }

    override fun supports(kind: String) = when (kind) {
        PHONE_ALARM, PHONE_PHOTO_KIND, PHONE_MUSIC, PHONE_SCREEN_TIME, PHONE_LOCATION -> true
        PHONE_STEPS -> sensors?.getDefaultSensor(Sensor.TYPE_STEP_COUNTER) != null
        PHONE_LOCATION_BACKGROUND -> watch != null
        else -> false
    }

    override fun watchLocation(on: Boolean) {
        watch?.invoke(on)
    }

    private fun granted(permission: String) = context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    private fun permissions(kind: String): Array<String> = when (kind) {
        PHONE_PHOTO_KIND -> when {
            Build.VERSION.SDK_INT >= 34 -> arrayOf(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
            Build.VERSION.SDK_INT >= 33 -> arrayOf(Manifest.permission.READ_MEDIA_IMAGES)
            else -> arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
        }
        PHONE_MUSIC -> arrayOf(if (Build.VERSION.SDK_INT >= 33) Manifest.permission.READ_MEDIA_AUDIO else Manifest.permission.READ_EXTERNAL_STORAGE)
        PHONE_STEPS -> if (Build.VERSION.SDK_INT >= 29) arrayOf(Manifest.permission.ACTIVITY_RECOGNITION) else emptyArray()
        PHONE_LOCATION -> arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
        PHONE_LOCATION_BACKGROUND -> if (Build.VERSION.SDK_INT >= 29) arrayOf(Manifest.permission.ACCESS_BACKGROUND_LOCATION) else emptyArray()
        else -> emptyArray()
    }

    // 사진은 고른 것만 허락해도 된다.
    // 백그라운드 위치의 지오펜스는 정확한 위치를 허락해야 친다.
    override fun allowed(kind: String) = permissions(kind).let { it.isEmpty() || it.any(::granted) } &&
        (kind != PHONE_LOCATION_BACKGROUND || granted(Manifest.permission.ACCESS_FINE_LOCATION))

    private fun usageAccess(): Boolean {
        if (Build.VERSION.SDK_INT < 29) return granted(Manifest.permission.PACKAGE_USAGE_STATS) || opMode() == AppOpsManager.MODE_ALLOWED
        return opMode() == AppOpsManager.MODE_ALLOWED
    }

    @Suppress("DEPRECATION")
    private fun opMode(): Int = context.getSystemService(AppOpsManager::class.java).let {
        if (Build.VERSION.SDK_INT >= 29) {
            it.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), context.packageName)
        } else {
            it.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), context.packageName)
        }
    }

    @Composable
    override fun rememberAsk(onAnswer: (String) -> Unit): (String) -> Unit {
        var asked by rememberSaveable { mutableStateOf("") }
        val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { onAnswer(asked) }
        val settings = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { onAnswer(asked) }
        return { kind ->
            asked = kind
            val needed = permissions(kind)
            when {
                kind == PHONE_SCREEN_TIME && Build.VERSION.SDK_INT >= 28 && !usageAccess() ->
                    // 설정 화면이 없는 기기에서는 피클 사용 시간만 잰다.
                    runCatching { settings.launch(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)) }.onFailure { onAnswer(kind) }
                needed.isNotEmpty() && !allowed(kind) -> permission.launch(needed)
                else -> onAnswer(kind)
            }
        }
    }

    override fun openSettings() {
        context.startActivity(
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
    }

    /** 켠 뒤의 누적 걸음. 센서가 답하지 않으면 null. */
    private suspend fun stepCount(): Long? = withTimeoutOrNull(SENSOR_WAIT_MS) {
        val manager = sensors ?: return@withTimeoutOrNull null
        val sensor = manager.getDefaultSensor(Sensor.TYPE_STEP_COUNTER) ?: return@withTimeoutOrNull null
        suspendCancellableCoroutine { waiting ->
            val listener = object : SensorEventListener {
                override fun onSensorChanged(event: SensorEvent) {
                    manager.unregisterListener(this)
                    if (waiting.isActive) waiting.resume(event.values[0].toLong())
                }

                override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
            }
            manager.registerListener(listener, sensor, SensorManager.SENSOR_DELAY_UI)
            waiting.invokeOnCancellation { manager.unregisterListener(listener) }
        }
    }

    // 앱이 앞에 없으면 OS 가 위치를 주지 않는다. 대략만 허락해도 쓴다.
    @SuppressLint("MissingPermission")
    override suspend fun location(): PhoneLocation? = withTimeoutOrNull(SENSOR_WAIT_MS * 2) {
        suspendCancellableCoroutine { waiting ->
            LocationServices.getFusedLocationProviderClient(context)
                // Wi-Fi·기지국 위치를 쓰지 않는 휴대폰은 균형 모드로는 위치를 받지 못한다.
                .getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, null)
                .addOnSuccessListener { found -> waiting.resume(found?.let { PhoneLocation(it.latitude, it.longitude, it.accuracy.toDouble()) }) }
                .addOnFailureListener { waiting.resume(null) }
        }
    }

    private fun bootedAt() = System.currentTimeMillis() - SystemClock.elapsedRealtime()

    override suspend fun started(kind: String) {
        if (kind != PHONE_STEPS) return
        val count = stepCount()
        prefs.edit().putString(STEP_BASE, count?.let { StepBase(it, System.currentTimeMillis()).toString() }).apply()
    }

    private suspend fun steps(): PhoneItems {
        val count = stepCount() ?: error("걸음 센서가 답하지 않았다")
        val base = StepBase.of(prefs.getString(STEP_BASE, null))
            ?: StepBase(count, System.currentTimeMillis()).also { prefs.edit().putString(STEP_BASE, it.toString()).apply() }
        return PhoneItems(listOf(stepsItem(count, base, bootedAt())))
    }

    private fun <T> query(uri: Uri, columns: Array<String>, selection: String?, order: String, row: (Cursor) -> T): List<T> =
        (context.contentResolver.query(uri, columns, selection, null, order) ?: error("읽지 못했다")).use { cursor ->
            buildList { while (cursor.moveToNext()) add(row(cursor)) }
        }

    private class Photo(val item: PhoneItem, val takenAt: Long, val matches: Boolean)

    private fun photoList(params: PhoneReadParams): PhoneItems {
        val range = phoneRange(params.from, params.to)
        val words = params.query?.trim().orEmpty()
        val columns = arrayOf(
            MediaStore.Images.Media._ID, MediaStore.Images.Media.DISPLAY_NAME, MediaStore.Images.Media.DATE_TAKEN,
            MediaStore.Images.Media.DATE_ADDED, MediaStore.Images.Media.BUCKET_DISPLAY_NAME,
        )
        val found = query(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, columns, null, "${MediaStore.Images.Media.DATE_ADDED} DESC") {
            val at = it.getLong(2).takeIf { taken -> taken > 0 } ?: (it.getLong(3) * 1000)
            val name = it.getString(1).orEmpty()
            val bucket = it.getString(4)
            Photo(PhoneItem(it.getString(0), name, bucket, phoneInstant(at)), at, words.isNotEmpty() && (name.contains(words, true) || bucket?.contains(words, true) == true))
        }.filter { it.takenAt in range }
        // 사진의 내용은 이름으로 알 수 없다. 이름·앨범에 맞는 것이 없으면 기간의 것을 다 준다.
        val picked = found.filter { it.matches }.ifEmpty { found }.sortedByDescending { it.takenAt }
        return PhoneItems(picked.take(params.limit).map { it.item }, picked.size > params.limit)
    }

    /** 보관함만 읽는다. 최근 재생은 플랫폼이 주지 않는다. */
    private fun music(params: PhoneReadParams): PhoneItems {
        val words = params.query?.trim().orEmpty()
        val columns = arrayOf(MediaStore.Audio.Media.TITLE, MediaStore.Audio.Media.ARTIST, MediaStore.Audio.Media.ALBUM)
        val found = query(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, columns, "${MediaStore.Audio.Media.IS_MUSIC} != 0", "${MediaStore.Audio.Media.DATE_ADDED} DESC") {
            PhoneItem(title = it.getString(0).orEmpty(), detail = listOfNotNull(it.getString(1), it.getString(2)).joinToString(" · "))
        }.filter { words.isEmpty() || it.title.contains(words, true) || it.detail.orEmpty().contains(words, true) }
        return PhoneItems(found.take(params.limit), found.size > params.limit)
    }

    override suspend fun items(kind: String, params: PhoneReadParams): PhoneItems = withContext(Dispatchers.IO) {
        when (kind) {
            PHONE_PHOTO_KIND -> photoList(params)
            PHONE_MUSIC -> music(params)
            PHONE_STEPS -> steps()
            else -> error("이 휴대폰에 없는 것: $kind")
        }
    }

    override suspend fun deviceScreenMillis(): Long? = withContext(Dispatchers.IO) {
        if (Build.VERSION.SDK_INT < 28 || !usageAccess()) return@withContext null
        val midnight = Calendar.getInstance().apply {
            set(Calendar.HOUR_OF_DAY, 0)
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }.timeInMillis
        val now = System.currentTimeMillis()
        val events = context.getSystemService(UsageStatsManager::class.java).queryEvents(midnight, now)
        val event = UsageEvents.Event()
        val screen = buildList {
            while (events.getNextEvent(event)) {
                when (event.eventType) {
                    UsageEvents.Event.SCREEN_INTERACTIVE -> add(event.timeStamp to true)
                    UsageEvents.Event.SCREEN_NON_INTERACTIVE -> add(event.timeStamp to false)
                }
            }
        }
        if (screen.isEmpty()) null else screenOnMillis(screen, midnight, now)
    }

    override suspend fun photos(ids: List<String>): List<PickedFile> = withContext(Dispatchers.IO) {
        discardPhotos()
        photoDir.mkdirs()
        ids.mapNotNull { id ->
            val number = id.toLongOrNull() ?: return@mapNotNull null
            val file = File(photoDir, "$number")
            runCatching {
                val uri = ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, number)
                context.contentResolver.openInputStream(uri)!!.use { input -> file.outputStream().use(input::copyTo) }
                // 다시 그려 위치·기기 정보를 없앤다.
                shrink(file, "photo-$number.jpg")
            }.getOrNull()
        }
    }

    override fun discardPhotos() {
        photoDir.deleteRecursively()
    }

    override suspend fun clock(ask: PhoneClockAsk): Boolean {
        // 뒤에 있는 앱은 시계 앱을 열 수 없고, 막혀도 알려 주지 않는다.
        val state = ActivityManager.RunningAppProcessInfo().also(ActivityManager::getMyMemoryState)
        check(state.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND) { "앱이 앞에 없다" }
        val intent = when (ask.action) {
            "set_alarm" -> Intent(AlarmClock.ACTION_SET_ALARM)
                .putExtra(AlarmClock.EXTRA_HOUR, requireNotNull(ask.hour))
                .putExtra(AlarmClock.EXTRA_MINUTES, requireNotNull(ask.minute))
            "start_timer" -> Intent(AlarmClock.ACTION_SET_TIMER).putExtra(AlarmClock.EXTRA_LENGTH, requireNotNull(ask.seconds))
            "cancel_alarm" -> Intent(AlarmClock.ACTION_DISMISS_ALARM).apply {
                when {
                    ask.hour != null -> {
                        putExtra(AlarmClock.EXTRA_ALARM_SEARCH_MODE, AlarmClock.ALARM_SEARCH_MODE_TIME)
                        putExtra(AlarmClock.EXTRA_HOUR, ask.hour)
                        putExtra(AlarmClock.EXTRA_MINUTES, ask.minute ?: 0)
                    }
                    ask.label != null -> putExtra(AlarmClock.EXTRA_ALARM_SEARCH_MODE, AlarmClock.ALARM_SEARCH_MODE_LABEL)
                    else -> putExtra(AlarmClock.EXTRA_ALARM_SEARCH_MODE, AlarmClock.ALARM_SEARCH_MODE_NEXT)
                }
            }
            else -> error("모르는 알람 동작")
        }
        ask.label?.let { intent.putExtra(AlarmClock.EXTRA_MESSAGE, it) }
        intent.putExtra(AlarmClock.EXTRA_SKIP_UI, true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
        return true
    }
}
