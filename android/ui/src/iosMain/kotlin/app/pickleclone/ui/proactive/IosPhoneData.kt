@file:OptIn(ExperimentalForeignApi::class)

package app.pickleclone.ui.proactive

import androidx.compose.runtime.Composable
import app.pickleclone.protocol.PHONE_ALARM
import app.pickleclone.protocol.LocationReports
import app.pickleclone.protocol.PHONE_LOCATION
import app.pickleclone.protocol.PHONE_LOCATION_BACKGROUND
import app.pickleclone.protocol.PhoneLocation
import app.pickleclone.protocol.PHONE_MUSIC
import app.pickleclone.protocol.PHONE_PHOTO_KIND
import app.pickleclone.protocol.PHONE_REMINDERS
import app.pickleclone.protocol.PHONE_SCREEN_TIME
import app.pickleclone.protocol.PHONE_STEPS
import app.pickleclone.protocol.PhoneClockAsk
import app.pickleclone.protocol.PhoneItem
import app.pickleclone.protocol.PhoneItems
import app.pickleclone.protocol.PhoneReadParams
import app.pickleclone.protocol.PickedFile
import app.pickleclone.protocol.phoneInstant
import app.pickleclone.protocol.phoneRange
import app.pickleclone.ui.shrink
import kotlin.coroutines.resume
import kotlin.time.Instant
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.datetime.TimeZone
import kotlinx.datetime.atStartOfDayIn
import kotlinx.datetime.toLocalDateTime
import platform.CoreMotion.CMPedometer
import platform.EventKit.EKEntityType
import platform.EventKit.EKEventStore
import platform.EventKit.EKReminder
import platform.Foundation.NSCalendar
import platform.Foundation.NSData
import platform.Foundation.NSDate
import platform.Foundation.NSFileManager
import platform.Foundation.NSSortDescriptor
import platform.Foundation.NSTemporaryDirectory
import platform.Foundation.NSURL
import platform.Foundation.NSUserDefaults
import platform.Foundation.dateWithTimeIntervalSince1970
import platform.Foundation.timeIntervalSince1970
import platform.Foundation.writeToFile
import platform.MediaPlayer.MPMediaItem
import platform.MediaPlayer.MPMediaLibrary
import platform.MediaPlayer.MPMediaQuery
import platform.Photos.PHAsset
import platform.Photos.PHAssetMediaTypeImage
import platform.Photos.PHAssetResource
import platform.Photos.PHFetchOptions
import platform.Photos.PHImageManager
import platform.Photos.PHImageRequestOptions
import platform.Photos.PHPhotoLibrary
import platform.UIKit.UIApplication
import platform.UIKit.UIApplicationOpenSettingsURLString
import platform.darwin.dispatch_async
import platform.darwin.dispatch_get_main_queue

private const val ENABLED = "pickle.phone.enabled"
private const val APP_TIME = "pickle.phone.appTime"
private const val REPORTS = "pickle.phone.locationReports"

/** `EKAuthorizationStatusFullAccess`·`PHAuthorizationStatusAuthorized`·`Limited`·`MPMediaLibraryAuthorizationStatusAuthorized`·`CMAuthorizationStatusAuthorized`. */
private const val EK_FULL = 3L
private const val PH_AUTHORIZED = 3L
private const val PH_LIMITED = 4L
private const val MP_AUTHORIZED = 3L
private const val CM_AUTHORIZED = 3L
private const val PH_READ_WRITE = 2L

/** 걸음 센서가 내주는 가장 긴 기간. */
private const val PEDOMETER_MS = 7 * 24 * 60 * 60_000L

/** AlarmKit(iOS 26)은 Swift 로만 쓸 수 있다. 답은 메인에서 부르지 않아도 된다. */
interface AlarmBridge {
    fun supported(): Boolean

    fun allowed(): Boolean

    fun authorize(done: () -> Unit)

    fun setAlarm(hour: Int, minute: Int, label: String?, done: (Boolean) -> Unit)

    fun startTimer(seconds: Int, label: String?, done: (Boolean) -> Unit)

    /** [hour] 가 -1 이면 시각으로 고르지 않는다. 끈 것이 없으면 false. */
    fun cancelAlarm(hour: Int, minute: Int, label: String?, done: (Boolean) -> Unit)
}

private fun now() = (NSDate().timeIntervalSince1970 * 1000).toLong()

private fun NSDate.millis() = (timeIntervalSince1970 * 1000).toLong()

private fun date(millis: Long) = NSDate.dateWithTimeIntervalSince1970(millis / 1000.0)

/**
 * 아이폰의 휴대폰 데이터. 기기 전체 사용 시간은 플랫폼이 앱 밖으로 내주지 않아 피클 사용 시간만 잰다.
 * 알람·타이머는 [alarms] 가 있고 iOS 26 이상일 때만 있다.
 */
class IosPhoneData(
    private val alarms: AlarmBridge?,
    private val report: ((PhoneLocation, String) -> Unit)? = null,
) : PhoneDataPlatform {
    private val defaults get() = NSUserDefaults.standardUserDefaults
    private val photoDir = NSTemporaryDirectory() + "phone-photos/"

    private val location by lazy { IosLocation() }
    private val reports = LocationReports(
        { NSUserDefaults.standardUserDefaults.stringForKey(REPORTS) },
        { NSUserDefaults.standardUserDefaults.setObject(it, REPORTS) },
    )
    private val visits by lazy { IosVisits { where, event -> report?.invoke(where, reports.event(where, event)) } }

    override fun watchLocation(on: Boolean) {
        if (on) visits.start() else {
            visits.stop()
            reports.clear()
        }
    }

    override suspend fun location(): PhoneLocation? = location.current()

    override var enabled: Set<String>
        get() = defaults.stringForKey(ENABLED)?.split(',')?.filter { it.isNotEmpty() }?.toSet().orEmpty()
        set(value) = defaults.setObject(value.joinToString(","), ENABLED)

    override var appTime: String?
        get() = defaults.stringForKey(APP_TIME)
        set(value) = if (value == null) defaults.removeObjectForKey(APP_TIME) else defaults.setObject(value, APP_TIME)

    override fun supports(kind: String) = when (kind) {
        PHONE_ALARM -> alarms?.supported() == true
        PHONE_STEPS -> CMPedometer.isStepCountingAvailable()
        PHONE_REMINDERS, PHONE_PHOTO_KIND, PHONE_MUSIC, PHONE_SCREEN_TIME, PHONE_LOCATION -> true
        PHONE_LOCATION_BACKGROUND -> report != null
        else -> false
    }

    override fun allowed(kind: String) = when (kind) {
        PHONE_ALARM -> alarms?.allowed() == true
        PHONE_REMINDERS -> EKEventStore.authorizationStatusForEntityType(EKEntityType.EKEntityTypeReminder).toLong() == EK_FULL
        PHONE_PHOTO_KIND -> PHPhotoLibrary.authorizationStatusForAccessLevel(PH_READ_WRITE).toLong().let { it == PH_AUTHORIZED || it == PH_LIMITED }
        PHONE_MUSIC -> MPMediaLibrary.authorizationStatus().toLong() == MP_AUTHORIZED
        PHONE_STEPS -> CMPedometer.authorizationStatus().toLong() == CM_AUTHORIZED
        PHONE_LOCATION -> location.allowed()
        PHONE_LOCATION_BACKGROUND -> location.alwaysAllowed()
        else -> true
    }

    @Composable
    override fun rememberAsk(onAnswer: (String) -> Unit): (String) -> Unit = { kind ->
        val done: () -> Unit = { dispatch_async(dispatch_get_main_queue()) { onAnswer(kind) } }
        when (kind) {
            PHONE_ALARM -> alarms?.authorize(done) ?: done()
            PHONE_REMINDERS -> EKEventStore().requestFullAccessToRemindersWithCompletion { _, _ -> done() }
            PHONE_PHOTO_KIND -> PHPhotoLibrary.requestAuthorizationForAccessLevel(PH_READ_WRITE) { done() }
            PHONE_MUSIC -> MPMediaLibrary.requestAuthorization { done() }
            // 한 번 읽어야 권한 창이 뜬다.
            PHONE_STEPS -> CMPedometer().queryPedometerDataFromDate(date(now() - 60_000), NSDate()) { _, _ -> done() }
            PHONE_LOCATION -> location.authorize(done)
            PHONE_LOCATION_BACKGROUND -> location.authorizeAlways(done)
            else -> done()
        }
    }

    override fun openSettings() {
        val url = NSURL.URLWithString(UIApplicationOpenSettingsURLString) ?: return
        UIApplication.sharedApplication.openURL(url, emptyMap<Any?, Any>(), null)
    }

    private suspend fun reminders(params: PhoneReadParams): PhoneItems {
        val store = EKEventStore()
        val found = suspendCancellableCoroutine<List<EKReminder>?> { waiting ->
            val predicate = store.predicateForIncompleteRemindersWithDueDateStarting(null, null, null)
            store.fetchRemindersMatchingPredicate(predicate) { list -> waiting.resume(list?.filterIsInstance<EKReminder>()) }
        } ?: error("미리 알림을 읽지 못했다")
        val range = phoneRange(params.from, params.to)
        val ranged = params.from != null || params.to != null
        val words = params.query?.trim().orEmpty()
        val items = found.mapNotNull { reminder ->
            val parts = reminder.dueDateComponents
            val due = parts?.let { NSCalendar.currentCalendar.dateFromComponents(it) }?.millis()
            if (ranged && (due == null || due !in range)) return@mapNotNull null
            // 시각이 없는 것은 날짜만 준다.
            val at = due?.let {
                if (parts.hour == Long.MAX_VALUE) Instant.fromEpochMilliseconds(it).toLocalDateTime(TimeZone.currentSystemDefault()).date.toString() else phoneInstant(it)
            }
            PhoneItem(reminder.calendarItemIdentifier, reminder.title.orEmpty(), reminder.notes, at)
        }.filter { words.isEmpty() || it.title.contains(words, true) || it.detail?.contains(words, true) == true }
            .sortedBy { it.at ?: "9999" }
        return PhoneItems(items.take(params.limit), items.size > params.limit)
    }

    private fun photoList(params: PhoneReadParams): PhoneItems {
        val range = phoneRange(params.from, params.to)
        val options = PHFetchOptions()
        options.sortDescriptors = listOf(NSSortDescriptor(key = "creationDate", ascending = false))
        val assets = PHAsset.fetchAssetsWithMediaType(PHAssetMediaTypeImage, options)
        val items = ArrayList<PhoneItem>()
        var index = 0uL
        // 이름으로는 내용을 알 수 없어 찾는 말은 쓰지 않는다. 새것부터라 범위를 지나면 멈춘다.
        while (index < assets.count && items.size <= params.limit) {
            val asset = assets.objectAtIndex(index++) as PHAsset
            val at = asset.creationDate?.millis() ?: continue
            if (at < range.first) break
            if (at > range.last) continue
            val name = (PHAssetResource.assetResourcesForAsset(asset).firstOrNull() as? PHAssetResource)?.originalFilename ?: "photo"
            items += PhoneItem(asset.localIdentifier, name, null, phoneInstant(at))
        }
        return PhoneItems(items.take(params.limit), items.size > params.limit)
    }

    private fun music(params: PhoneReadParams): PhoneItems {
        val songs = MPMediaQuery.songsQuery().items?.filterIsInstance<MPMediaItem>().orEmpty()
        val words = params.query?.trim().orEmpty()
        val range = phoneRange(params.from, params.to)
        val ranged = params.from != null || params.to != null
        // 최근에 들은 것이 앞이다.
        val found = songs.filter { song ->
            val played = song.lastPlayedDate?.millis()
            (!ranged || (played != null && played in range)) &&
                (words.isEmpty() || listOfNotNull(song.title, song.artist, song.albumTitle).any { it.contains(words, true) })
        }.sortedByDescending { it.lastPlayedDate?.millis() ?: 0 }
        val items = found.take(params.limit).map {
            PhoneItem(title = it.title.orEmpty(), detail = listOfNotNull(it.artist, it.albumTitle).joinToString(" · "), at = it.lastPlayedDate?.let { at -> phoneInstant(at.millis()) })
        }
        return PhoneItems(items, found.size > params.limit)
    }

    private suspend fun steps(params: PhoneReadParams): PhoneItems {
        val zone = TimeZone.currentSystemDefault()
        val now = now()
        val midnight = Instant.fromEpochMilliseconds(now).toLocalDateTime(zone).date.atStartOfDayIn(zone).toEpochMilliseconds()
        val range = phoneRange(params.from, params.to, zone)
        val from = maxOf(if (params.from == null) midnight else range.first, now - PEDOMETER_MS)
        val to = minOf(range.last, now)
        check(from < to) { "셀 수 없는 기간" }
        val pedometer = CMPedometer()
        val count = suspendCancellableCoroutine<Long?> { waiting ->
            pedometer.queryPedometerDataFromDate(date(from), date(to)) { data, _ -> waiting.resume(data?.numberOfSteps?.longValue) }
        } ?: error("걸음 수를 읽지 못했다")
        fun text(at: Long) = Instant.fromEpochMilliseconds(at).toLocalDateTime(zone).let { "${it.date} ${it.time.toString().take(5)}" }
        return PhoneItems(listOf(PhoneItem(title = "${count}걸음", detail = "${text(from)} 부터 ${text(to)} 까지")))
    }

    override suspend fun items(kind: String, params: PhoneReadParams): PhoneItems = when (kind) {
        PHONE_REMINDERS -> reminders(params)
        PHONE_PHOTO_KIND -> withContext(Dispatchers.IO) { photoList(params) }
        PHONE_MUSIC -> withContext(Dispatchers.IO) { music(params) }
        PHONE_STEPS -> steps(params)
        else -> error("이 휴대폰에 없는 것: $kind")
    }

    override suspend fun photos(ids: List<String>): List<PickedFile> = withContext(Dispatchers.IO) {
        discardPhotos()
        NSFileManager.defaultManager.createDirectoryAtPath(photoDir, true, null, null)
        val assets = PHAsset.fetchAssetsWithLocalIdentifiers(ids, null)
        (0uL until assets.count).mapNotNull { index ->
            val asset = assets.objectAtIndex(index) as PHAsset
            val options = PHImageRequestOptions()
            options.networkAccessAllowed = true
            val data = suspendCancellableCoroutine<NSData?> { waiting ->
                PHImageManager.defaultManager().requestImageDataAndOrientationForAsset(asset, options) { data, _, _, _ -> waiting.resume(data) }
            } ?: return@mapNotNull null
            val path = "$photoDir$index"
            if (!data.writeToFile(path, atomically = true)) return@mapNotNull null
            // 다시 그려 위치·기기 정보를 없앤다.
            shrink(path, "photo-$index.jpg")
        }
    }

    override fun discardPhotos() {
        NSFileManager.defaultManager.removeItemAtPath(photoDir, null)
    }

    override suspend fun clock(ask: PhoneClockAsk): Boolean {
        val bridge = requireNotNull(alarms)
        return suspendCancellableCoroutine { waiting ->
            val done: (Boolean) -> Unit = { waiting.resume(it) }
            when (ask.action) {
                "set_alarm" -> bridge.setAlarm(requireNotNull(ask.hour), requireNotNull(ask.minute), ask.label) { check(it, waiting) }
                "start_timer" -> bridge.startTimer(requireNotNull(ask.seconds), ask.label) { check(it, waiting) }
                "cancel_alarm" -> bridge.cancelAlarm(ask.hour ?: -1, ask.minute ?: 0, ask.label, done)
                else -> waiting.resumeWith(Result.failure(IllegalStateException("모르는 알람 동작")))
            }
        }
    }

    private fun check(ok: Boolean, waiting: kotlin.coroutines.Continuation<Boolean>) {
        waiting.resumeWith(if (ok) Result.success(true) else Result.failure(IllegalStateException("알람을 맞추지 못했다")))
    }
}
