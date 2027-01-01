package app.pickleclone.protocol

import kotlin.time.Clock
import kotlin.time.Instant
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid
import kotlinx.datetime.DateTimeUnit
import kotlinx.datetime.LocalDate
import kotlinx.datetime.TimeZone
import kotlinx.datetime.atStartOfDayIn
import kotlinx.datetime.plus
import kotlinx.datetime.toLocalDateTime
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement

// 휴대폰 데이터와 알람(명세 21 §16.31). 서버의 `deviceData.ts` 와 같은 꼴이다.

const val PHONE_ALARM = "alarm"
const val PHONE_REMINDERS = "reminders"
const val PHONE_PHOTO_KIND = "photos"
const val PHONE_MUSIC = "music"
const val PHONE_STEPS = "steps"
const val PHONE_SCREEN_TIME = "screen_time"
const val PHONE_LOCATION = "location"
const val PHONE_LOCATION_BACKGROUND = "location_background"
/** 화면에 두는 순서. */
val PHONE_KINDS = listOf(PHONE_ALARM, PHONE_REMINDERS, PHONE_PHOTO_KIND, PHONE_MUSIC, PHONE_STEPS, PHONE_SCREEN_TIME, PHONE_LOCATION, PHONE_LOCATION_BACKGROUND)

const val PHONE_READ = "phone.read"
const val PHONE_CLOCK = "phone.clock"
const val PHONE_PHOTOS = "phone.photos"

@Serializable
data class PhoneItem(
    val id: String? = null,
    val title: String,
    val detail: String? = null,
    /** ISO 순간이나 `YYYY-MM-DD`. */
    val at: String? = null,
)

@Serializable
data class PhoneLocation(val lat: Double, val lng: Double, val accuracy: Double? = null)

data class PhoneItems(val items: List<PhoneItem>, val truncated: Boolean = false)

@Serializable
data class PhoneReadParams(val kind: String, val query: String? = null, val from: String? = null, val to: String? = null, val limit: Int = 100)

@Serializable
data class PhoneClockAsk(
    /** `set_alarm` · `cancel_alarm` · `start_timer` */
    val action: String,
    val hour: Int? = null,
    val minute: Int? = null,
    val seconds: Int? = null,
    val label: String? = null,
)

@Serializable
private data class PhonePhotoParams(val ids: List<String>)

/** 이 휴대폰에서 읽고 맡는 것. */
interface PhoneDataStore {
    /** 플랫폼이 주는 것만 true. 아닌 것은 화면에 없다. */
    fun supports(kind: String): Boolean

    /** OS 권한이 있는가. 권한이 필요 없는 것은 true. */
    fun allowed(kind: String): Boolean

    /** 이 휴대폰에서 켠 것. 끈 것은 서버가 시켜도 읽지 않는다. */
    var enabled: Set<String>

    /** 피클 사용 시간을 적어 두는 곳. */
    var appTime: String?

    /** 켠 직후. 켠 때부터 세는 것의 기준을 잡는다. */
    suspend fun started(kind: String) {}

    /** [query] 는 찾는 말, [from]·[to] 는 ISO 순간이나 날짜. */
    suspend fun items(kind: String, params: PhoneReadParams): PhoneItems

    /** 오늘 기기 전체를 쓴 시간. 주지 않는 플랫폼·권한이 없으면 null. */
    suspend fun deviceScreenMillis(): Long? = null

    /** 백그라운드에서 도착·출발·먼 이동을 지켜본다. 끄면 멈추고 기억한 곳을 지운다. */
    fun watchLocation(on: Boolean) {}

    /** 지금 위치. 알 수 없으면 null. */
    suspend fun location(): PhoneLocation? = null

    /** 고른 사진을 위치 정보 없이 다시 쓴 사본. */
    suspend fun photos(ids: List<String>): List<PickedFile>

    fun discardPhotos() {}

    /** 끌 알람이 없으면 false. */
    suspend fun clock(ask: PhoneClockAsk): Boolean
}

fun durationText(millis: Long): String {
    val minutes = millis / 60_000
    return if (minutes < 60) "${minutes}분" else "${minutes / 60}시간 ${minutes % 60}분"
}

/** 앞에 켜 둔 동안만 센다. 켜기 전의 시간은 없다. */
class PhoneAppTime(
    private val store: PhoneDataStore,
    private val now: () -> Long = { Clock.System.now().toEpochMilliseconds() },
    private val zone: () -> TimeZone = { TimeZone.currentSystemDefault() },
) {
    private var since: Long? = null

    private data class Record(val enabledAt: Long, val day: String, val millis: Long)

    private fun load(): Record? = store.appTime?.split(';')?.takeIf { it.size == 3 }?.let { (at, day, ms) ->
        Record(at.toLongOrNull() ?: return null, day, ms.toLongOrNull() ?: return null)
    }

    private fun save(r: Record) {
        store.appTime = "${r.enabledAt};${r.day};${r.millis}"
    }

    private fun date(millis: Long) = Instant.fromEpochMilliseconds(millis).toLocalDateTime(zone()).date

    fun foreground() {
        since = now()
    }

    fun background() {
        flush()
        since = null
    }

    fun enable() = save(Record(now(), date(now()).toString(), 0))

    fun clear() {
        store.appTime = null
    }

    private fun flush(): Record? {
        val record = load() ?: return null
        val at = now()
        val today = date(at)
        var millis = if (record.day == today.toString()) record.millis else 0
        since?.let {
            millis += (at - maxOf(it, record.enabledAt, today.atStartOfDayIn(zone()).toEpochMilliseconds())).coerceAtLeast(0)
            since = at
        }
        return Record(record.enabledAt, today.toString(), millis).also(::save)
    }

    /** 오늘의 피클 사용 시간. 오늘 켰으면 언제부터 쟀는지를 덧붙인다. */
    fun item(): PhoneItem {
        val record = flush() ?: Record(now(), date(now()).toString(), 0).also(::save)
        val from = Instant.fromEpochMilliseconds(record.enabledAt)
        val partial = date(record.enabledAt).toString() == record.day
        return PhoneItem(
            title = "피클 사용 시간 ${durationText(record.millis)}",
            detail = if (partial) "${from.toLocalDateTime(zone()).time.toString().take(5)} 부터 잰 것" else null,
            at = record.day,
        )
    }
}

private fun refused(reason: String) = DeviceAnswer(false, JsonObject(mapOf("reason" to JsonPrimitive(reason))))

/** 서버가 시키는 읽기·사진 가져오기·알람. */
@OptIn(ExperimentalUuidApi::class)
fun phoneDataTasks(
    store: PhoneDataStore,
    appTime: PhoneAppTime,
    api: PickleApi,
    sessions: SessionManager,
): Map<String, DeviceTask> {
    fun off(kind: String) = when {
        kind !in store.enabled || !store.supports(kind) -> refused("off")
        !store.allowed(kind) -> refused("denied")
        else -> null
    }

    val read = DeviceTask { raw ->
        val params = WireJson.decodeFromJsonElement<PhoneReadParams>(raw)
        if (params.kind == PHONE_ALARM) return@DeviceTask DeviceAnswer(false)
        off(params.kind)?.let { return@DeviceTask it }
        if (params.kind == PHONE_LOCATION) {
            val here = store.location() ?: return@DeviceTask refused("unavailable")
            return@DeviceTask DeviceAnswer(true, WireJson.encodeToJsonElement(PhoneLocation.serializer(), here) as JsonObject)
        }
        val found = if (params.kind == PHONE_SCREEN_TIME) {
            val device = store.deviceScreenMillis()?.let { PhoneItem(title = "기기 전체 사용 시간 ${durationText(it)}") }
            PhoneItems(listOfNotNull(appTime.item(), device))
        } else {
            store.items(params.kind, params)
        }
        val items = WireJson.encodeToJsonElement(ListSerializer(PhoneItem.serializer()), found.items.take(params.limit))
        DeviceAnswer(true, JsonObject(mapOf("items" to items, "truncated" to JsonPrimitive(found.truncated || found.items.size > params.limit))))
    }

    val photos = DeviceTask { raw ->
        off(PHONE_PHOTO_KIND)?.let { return@DeviceTask it }
        val ids = WireJson.decodeFromJsonElement<PhonePhotoParams>(raw).ids
        try {
            val uploaded = store.photos(ids).mapNotNull { file ->
                (sessions.authorized { api.uploadAttachment(it, Uuid.random().toString(), file) {} } as? ApiResult.Ok)?.value?.id
            }
            DeviceAnswer(uploaded.isNotEmpty(), JsonObject(mapOf("artifactIds" to JsonArray(uploaded.map(::JsonPrimitive)))))
        } finally {
            store.discardPhotos()
        }
    }

    val clock = DeviceTask { raw ->
        off(PHONE_ALARM)?.let { return@DeviceTask it }
        if (store.clock(WireJson.decodeFromJsonElement<PhoneClockAsk>(raw))) DeviceAnswer(true) else refused("not_found")
    }

    return mapOf(PHONE_READ to read, PHONE_PHOTOS to photos, PHONE_CLOCK to clock)
}

@Serializable
data class PhoneDataDevice(val id: String, val model: String? = null, val kinds: List<String> = emptyList())

@Serializable
data class PhoneDataView(val deviceId: String? = null, val devices: List<PhoneDataDevice> = emptyList(), val shared: List<String> = emptyList())

/** 옛 서버에는 없다(404). */
suspend fun PickleApi.phoneData(accessToken: String): ApiResult<PhoneDataView> =
    get("v1/phone-data", accessToken) { WireJson.decodeFromString(PhoneDataView.serializer(), it) }

suspend fun PickleApi.enablePhoneData(accessToken: String, deviceId: String, kind: String): ApiResult<Unit> =
    put("v1/devices/$deviceId/phone-data/$kind", "{}", accessToken) {}

suspend fun PickleApi.disablePhoneData(accessToken: String, deviceId: String, kind: String): ApiResult<Unit> =
    delete("v1/devices/$deviceId/phone-data/$kind", accessToken) {}

suspend fun PickleApi.setPhoneShare(accessToken: String, kind: String, share: String): ApiResult<Unit> =
    patch("v1/phone-data/$kind", JsonObject(mapOf("peerShare" to JsonPrimitive(share))).toString(), accessToken) {}

/** [from]·[to] 의 밀리초 범위. 날짜만 오면 그날 하루를 다 담는다. */
fun phoneRange(from: String?, to: String?, zone: TimeZone = TimeZone.currentSystemDefault()): LongRange {
    fun millis(value: String?, end: Boolean): Long? = value?.let {
        if (it.length == 10) {
            val day = LocalDate.parse(it)
            (if (end) day.plus(1, DateTimeUnit.DAY) else day).atStartOfDayIn(zone).toEpochMilliseconds() - if (end) 1 else 0
        } else {
            Instant.parse(it).toEpochMilliseconds()
        }
    }
    return (millis(from, false) ?: 0L)..(millis(to, true) ?: Long.MAX_VALUE)
}

fun phoneInstant(millis: Long): String = Instant.fromEpochMilliseconds(millis).toString()

/** 켠 때의 걸음 센서 값. */
data class StepBase(val count: Long, val at: Long) {
    override fun toString() = "$count;$at"

    companion object {
        fun of(text: String?): StepBase? = text?.split(';')?.takeIf { it.size == 2 }?.let { (count, at) ->
            StepBase(count.toLongOrNull() ?: return null, at.toLongOrNull() ?: return null)
        }
    }
}

/** 걸음 센서는 켠 뒤부터 센다. 다시 켠 휴대폰은 센서가 0 부터 다시 센다. */
fun stepsItem(current: Long, base: StepBase, bootedAt: Long, zone: TimeZone = TimeZone.currentSystemDefault()): PhoneItem {
    val rebooted = base.at < bootedAt
    val since = Instant.fromEpochMilliseconds(if (rebooted) bootedAt else base.at).toLocalDateTime(zone)
    val count = if (rebooted) current else (current - base.count).coerceAtLeast(0)
    return PhoneItem(title = "${count}걸음", detail = "${since.date} ${since.time.toString().take(5)} 부터 센 것")
}

/** [events] 는 (시각, 화면이 켜졌는가). 첫 사건이 꺼짐이면 [start] 부터 켜져 있었다. */
fun screenOnMillis(events: List<Pair<Long, Boolean>>, start: Long, end: Long): Long {
    var onSince: Long? = if (events.firstOrNull()?.second == false) start else null
    var total = 0L
    for ((at, on) in events) {
        if (on) {
            if (onSince == null) onSince = at
        } else {
            onSince?.let { total += at - it }
            onSince = null
        }
    }
    onSince?.let { total += end - it }
    return total
}
