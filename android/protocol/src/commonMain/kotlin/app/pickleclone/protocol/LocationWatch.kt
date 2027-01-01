package app.pickleclone.protocol

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.time.Clock
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

// 백그라운드 위치(명세 21 §16.29). 도착·출발·먼 이동을 서버에 알린다. 말을 걸지는 서버가 정한다.

const val LOCATION_ARRIVE = "arrive"
const val LOCATION_LEAVE = "leave"
const val LOCATION_MOVE = "move"

/** 같은 장소로 치는 거리. 지오펜스의 반지름이기도 하다. */
const val LOCATION_PLACE_METERS = 500.0
private const val REMEMBER_MS = 7 * 24 * 60 * 60_000L
private const val REMEMBER_COUNT = 20

private fun meters(lat: Double, lng: Double, other: PhoneLocation): Double {
    val rad = PI / 180
    val x = (other.lng - lng) * rad * cos((lat + other.lat) / 2 * rad)
    return hypot(x, (other.lat - lat) * rad) * 6_371_000
}

/**
 * 같은 장소의 같은 일은 한 주에 한 번만 알린다. 되풀이한 것은 이동으로 보내 위치만 새로 한다.
 * 다닌 곳의 기록은 휴대폰에만 둔다.
 */
class LocationReports(
    private val load: () -> String?,
    private val save: (String?) -> Unit,
    private val now: () -> Long = { Clock.System.now().toEpochMilliseconds() },
) {
    fun event(where: PhoneLocation, event: String): String {
        if (event == LOCATION_MOVE) return event
        val at = now()
        val kept = load()?.split('\n').orEmpty().filter { line -> line.split(';').getOrNull(3)?.toLongOrNull()?.let { at - it < REMEMBER_MS } == true }
        val again = kept.any { line ->
            val (kind, lat, lng) = line.split(';')
            kind == event && meters(lat.toDouble(), lng.toDouble(), where) < LOCATION_PLACE_METERS
        }
        if (again) return LOCATION_MOVE
        save((kept + "$event;${where.lat};${where.lng};$at").takeLast(REMEMBER_COUNT).joinToString("\n"))
        return event
    }

    fun clear() = save(null)
}

/**
 * 안드로이드의 지오펜스 하나를 옮겨 가며 본다. 벗어나면 그곳에 새 울타리를 치고, 머물면 도착이다.
 * 돌려주는 것은 알릴 일(없으면 null)과 머무르는 중인가.
 */
fun fenceStep(exited: Boolean, arrived: Boolean): Pair<String?, Boolean> = when {
    exited -> (if (arrived) LOCATION_LEAVE else LOCATION_MOVE) to false
    else -> (if (arrived) null else LOCATION_ARRIVE) to true
}

suspend fun PickleApi.reportLocation(accessToken: String, where: PhoneLocation, event: String): ApiResult<Unit> =
    post("v1/location", JsonObject(mapOf("lat" to JsonPrimitive(where.lat), "lng" to JsonPrimitive(where.lng), "event" to JsonPrimitive(event))).toString(), accessToken) {}
