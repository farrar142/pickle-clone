package app.pickleclone.protocol

import kotlinx.coroutines.runBlocking
import kotlinx.datetime.TimeZone
import kotlinx.serialization.json.JsonObject
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File
import kotlin.time.Instant

private class FakePhone : PhoneDataStore {
    val calls = mutableListOf<String>()
    var granted = true
    var device: Long? = null
    var here: PhoneLocation? = PhoneLocation(37.5, 127.0, 20.0)
    var file: File? = null
    override var enabled: Set<String> = PHONE_KINDS.toSet()
    override var appTime: String? = null
    override fun supports(kind: String) = kind != PHONE_REMINDERS
    override fun allowed(kind: String) = granted
    override suspend fun items(kind: String, params: PhoneReadParams): PhoneItems {
        calls += "read $kind ${params.query}"
        return PhoneItems(List(3) { PhoneItem("$it", "곡 $it") })
    }
    override suspend fun deviceScreenMillis() = device
    override suspend fun location() = here
    override suspend fun photos(ids: List<String>): List<PickedFile> {
        calls += "photos $ids"
        val made = File.createTempFile("photo", ".jpg").apply { writeText("jpeg") }
        file = made
        return listOf(PickedFile(made.path, "photo.jpg", "image/jpeg", made.length()))
    }
    override fun discardPhotos() {
        file?.delete()
    }
    override suspend fun clock(ask: PhoneClockAsk): Boolean {
        calls += "${ask.action} ${ask.hour}:${ask.minute} ${ask.seconds} ${ask.label}"
        return ask.action != "cancel_alarm"
    }
}

private fun params(json: String) = WireJson.parseToJsonElement(json) as JsonObject

class PhoneDataTasksTest {
    private val phone = FakePhone()
    private var now = Instant.parse("2027-01-01T09:00:00Z").toEpochMilliseconds()
    private val appTime = PhoneAppTime(phone, { now }, { TimeZone.UTC })

    private fun tasks(url: String = "http://localhost:1"): Map<String, DeviceTask> {
        val store = InMemorySessionStore("mine").also { it.save(StoredSession("a1", "r1", "u1")) }
        val api = PickleApi(url)
        return phoneDataTasks(phone, appTime, api, SessionManager(api, store))
    }

    private fun run(kind: String, json: String, tasks: Map<String, DeviceTask> = tasks()) = runBlocking {
        tasks.getValue(kind).run(params(json)).let { "${it.ok} ${it.result ?: ""}".trim() }
    }

    @Test
    fun 같은_곳의_같은_일은_되풀이해_알리지_않는다() {
        var kept: String? = null
        val reports = LocationReports({ kept }, { kept = it }, { now })
        val home = PhoneLocation(37.5, 127.0)
        assertEquals(LOCATION_ARRIVE, reports.event(home, LOCATION_ARRIVE))
        assertEquals(LOCATION_LEAVE, reports.event(home, LOCATION_LEAVE))
        assertEquals(LOCATION_MOVE, reports.event(PhoneLocation(37.501, 127.0), LOCATION_ARRIVE))
        assertEquals(LOCATION_ARRIVE, reports.event(PhoneLocation(37.6, 127.0), LOCATION_ARRIVE))
        now += 8 * 24 * 60 * 60_000L
        assertEquals(LOCATION_ARRIVE, reports.event(home, LOCATION_ARRIVE))
        assertEquals(LOCATION_LEAVE to false, fenceStep(exited = true, arrived = true))
        assertEquals(LOCATION_MOVE to false, fenceStep(exited = true, arrived = false))
        assertEquals(LOCATION_ARRIVE to true, fenceStep(exited = false, arrived = false))
        assertEquals(null to true, fenceStep(exited = false, arrived = true))
    }

    @Test
    fun 켠_위치는_좌표로_답하고_알_수_없거나_끄면_주지_않는다() {
        assertEquals("""true {"lat":37.5,"lng":127.0,"accuracy":20.0}""", run(PHONE_READ, """{"kind":"location"}"""))
        phone.here = null
        assertEquals("""false {"reason":"unavailable"}""", run(PHONE_READ, """{"kind":"location"}"""))
        phone.enabled = emptySet()
        assertEquals("""false {"reason":"off"}""", run(PHONE_READ, """{"kind":"location"}"""))
    }

    @Test
    fun 켠_것만_읽고_끄거나_권한이_없거나_플랫폼에_없으면_읽지_않는다() {
        assertEquals(
            """true {"items":[{"id":"0","title":"곡 0"},{"id":"1","title":"곡 1"}],"truncated":true}""",
            run(PHONE_READ, """{"kind":"music","query":"재즈","limit":2}"""),
        )
        phone.enabled = setOf(PHONE_MUSIC, PHONE_REMINDERS)
        assertEquals("""false {"reason":"off"}""", run(PHONE_READ, """{"kind":"steps"}"""))
        assertEquals("""false {"reason":"off"}""", run(PHONE_READ, """{"kind":"reminders"}"""))
        assertEquals("""false {"reason":"off"}""", run(PHONE_PHOTOS, """{"ids":["1"]}"""))
        assertEquals("""false {"reason":"off"}""", run(PHONE_CLOCK, """{"action":"start_timer","seconds":60}"""))
        phone.granted = false
        assertEquals("""false {"reason":"denied"}""", run(PHONE_READ, """{"kind":"music"}"""))
        assertEquals(listOf("read music 재즈"), phone.calls)
    }

    @Test
    fun 알람과_타이머를_맡기고_끌_것이_없으면_알린다() {
        assertEquals("true", run(PHONE_CLOCK, """{"action":"set_alarm","hour":7,"minute":30,"label":"약"}"""))
        assertEquals("true", run(PHONE_CLOCK, """{"action":"start_timer","seconds":180}"""))
        assertEquals("""false {"reason":"not_found"}""", run(PHONE_CLOCK, """{"action":"cancel_alarm","hour":7,"minute":30}"""))
        assertEquals(listOf("set_alarm 7:30 null 약", "start_timer null:null 180 null", "cancel_alarm 7:30 null null"), phone.calls)
    }

    @Test
    fun 사용_시간은_켠_뒤_앞에_있던_시간과_기기_합계만_준다() {
        appTime.foreground()
        now += 60 * 60_000
        appTime.enable()
        now += 5 * 60_000
        appTime.background()
        now += 60 * 60_000
        phone.device = 125 * 60_000
        assertEquals(
            """true {"items":[{"title":"피클 사용 시간 5분","detail":"10:00 부터 잰 것","at":"2027-01-01"},{"title":"기기 전체 사용 시간 2시간 5분"}],"truncated":false}""",
            run(PHONE_READ, """{"kind":"screen_time"}"""),
        )
        // 다음 날은 0 부터이고 언제부터라는 말이 없다.
        now += 24 * 60 * 60_000
        phone.device = null
        assertEquals("""true {"items":[{"title":"피클 사용 시간 0분","at":"2027-01-02"}],"truncated":false}""", run(PHONE_READ, """{"kind":"screen_time"}"""))
    }

    @Test
    fun 고른_사진을_올리고_사본을_지운다() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody("""{"id":"art1","kind":"file","name":"photo.jpg","mime":"image/jpeg","size":4,"createdAt":"2027-01-01T00:00:00Z"}"""))
            server.start()
            assertEquals("""true {"artifactIds":["art1"]}""", run(PHONE_PHOTOS, """{"ids":["9"]}""", tasks(server.url("/").toString().trimEnd('/'))))
            assertEquals("POST /v1/attachments", server.takeRequest().let { "${it.method} ${it.path!!.substringBefore('?')}" })
        }
        assertEquals(listOf("photos [9]"), phone.calls)
        assertEquals(false, phone.file!!.exists())
    }

    @Test
    fun 걸음과_화면과_날짜의_범위() {
        val zone = TimeZone.UTC
        val day = Instant.parse("2027-01-01T00:00:00Z").toEpochMilliseconds()
        assertEquals(PhoneItem(title = "30걸음", detail = "2027-01-01 00:00 부터 센 것"), stepsItem(130, StepBase(100, day), day - 1, zone))
        // 다시 켠 휴대폰은 켠 때부터의 값이다.
        assertEquals("130걸음", stepsItem(130, StepBase(100, day), day + 1, zone).title)
        assertEquals(StepBase(5, 6), StepBase.of(StepBase(5, 6).toString()))
        assertEquals(40L, screenOnMillis(listOf(10L to false, 70L to true), 0, 100))
        assertEquals(20L, screenOnMillis(listOf(30L to true, 35L to true, 50L to false), 0, 100))
        assertEquals(day..day + 86_399_999, phoneRange("2027-01-01", "2027-01-01", zone))
    }
}
