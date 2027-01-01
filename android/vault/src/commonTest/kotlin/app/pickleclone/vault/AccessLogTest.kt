package app.pickleclone.vault

import app.pickleclone.crypto.hmacSha256
import app.pickleclone.crypto.randomBytes
import app.pickleclone.crypto.sha256
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test

private const val NOW = 1_794_555_525_999L

class AccessLogTest {
    private val vectors = Vectors.upstream
    private val log = vectors.at("log")
    private val account = AccountKeys.derive(bytes(vectors.str("keys", "master_key")))
    private val access = AccessLog(account)
    private val prefix = log.str("prefix")

    private fun tail(name: String, family: String) = name.removePrefix("$prefix/$family/")

    @Test
    fun `설정 기록의 이름을 업스트림처럼 읽는다`() {
        for (case in log.list("setting_names")) {
            val read = access.readSetting(case.str("tail"))!!
            assertEquals(case.str("time_ms").toLong(), read.timeMs)
            assertEquals(Setting.from(case.at("setting").jsonObject), read.setting)
        }
    }

    @Test
    fun `사용 기록의 이름을 업스트림처럼 읽는다`() {
        for (case in log.list("event_names")) {
            val read = access.readEvent(case.str("tail"))!!
            assertEquals(case.str("time_ms").toLong(), read.timeMs)
            assertEquals(case.str("body_hash"), read.bodyHash)
            val kinds = case.at("read_kinds").jsonArray.associate { it.jsonArray[0].jsonPrimitive.content to it.jsonArray[1].jsonPrimitive.content.toInt() }
            assertEquals(kinds, read.kinds)
        }
    }

    @Test
    fun `모양이나 tag 가 다른 이름은 기록이 아니다`() {
        for (case in log.list("refused_names")) {
            val family = case.str("family")
            val name = tail(case.str("stated"), family)
            assertNull(case.str("name"), if (family == "s") access.readSetting(name) else access.readEvent(name))
        }
    }

    @Test
    fun `지금 설정을 업스트림처럼 정한다`() {
        for (case in vectors.list("current_setting", "cases")) {
            val names = case.strings("names").map { tail(it, "s") }
            val current = access.currentSetting(names, case.str("now_ms").toLong())
            val expected = case.at("result")
            if (expected == JsonNull) {
                assertNull(case.str("name"), current)
                continue
            }
            val setting = Setting.from(expected.jsonObject)!!
            assertEquals(case.str("name"), CurrentSetting(setting, expected.str("last_ms").toLong(), current?.lastOnDays), current)
        }
    }

    private val node = VerifiedNode(vectors.str("list", "node"), bytes(vectors.str("list", "node")), ByteArray(32))

    private fun request(case: kotlinx.serialization.json.JsonObject): ListRequest {
        val request = case.at("request")
        return ListRequests.sign(
            account, LogFamily.entries.first { it.wire == request.str("family") }, request.str("after"),
            request.str("until_ms").toLong(), request.str("max_names").toInt(), true, bytes(request.str("nonce")),
        )
    }

    @Test
    fun `노드가 서명한 목록을 읽는다`() {
        for (case in vectors.list("list", "cases")) {
            val statement = case.at("statement")
            val list = request(case).openList(node, Json.decodeFromJsonElement<SignedMessage>(statement.at("signed")))
            assertEquals(statement.strings("names"), list.names)
            assertEquals(statement.str("complete").toBoolean(), list.complete)
            assertEquals(statement.str("scanned"), list.scanned)
            assertEquals(statement.str("time_ms").toLong(), list.timeMs)
        }
    }

    @Test
    fun `서명·nonce·범위가 다른 목록은 불러오지 못한다`() {
        val cases = vectors.list("list", "cases")
        val signed = Json.decodeFromJsonElement<SignedMessage>(cases[0].at("statement", "signed"))
        val tampered = bytes(signed.body).also { it[it.size - 5] = (it[it.size - 5] + 1).toByte() }
        assertThrows(VaultCryptoException::class) { request(cases[0]).openList(node, signed.copy(body = B64u.encode(tampered))) }
        assertThrows(VaultCryptoException::class) { request(cases[1]).openList(node, signed) }
        assertThrows(VaultCryptoException::class) {
            ListRequests.sign(account, LogFamily.SETTING, nonce = bytes(cases[0].str("request", "nonce")), untilMs = 1).openList(node, signed)
        }
    }

    @Test
    fun `업스트림의 내용을 열고 바뀌었거나 없는 내용은 확인하지 못한다`() {
        val body = log.at("body")
        val record = EventRecord("fake", NOW, mapOf("provider_request" to 1), body.str("body_hash"))
        val events = access.openBody(record, body.str("content"))!!
        assertEquals(body.at("events"), kotlinx.serialization.json.JsonArray(events))
        val changed = bytes(body.str("content")).also { it[40] = (it[40] + 1).toByte() }
        assertNull(access.openBody(record, B64u.encode(changed)))
        // body_hash 는 맞지만 로그 키로 풀리지 않는 내용.
        assertNull(access.openBody(record.copy(bodyHash = B64u.encode(sha256(changed))), B64u.encode(changed)))
        assertNull(access.openBody(record, null))
    }

    private class Made(val name: String, val body: String)

    /** 노드가 쓰는 모양의 기록을 시험용으로 만든다. */
    private fun record(timeMs: Long, kinds: String, vararg events: String): Made {
        val plaintext = """{"v":4,"events":[${events.joinToString(",")}]}""".encodeToByteArray()
        val sealed = Hpke.seal(bytes(account.logPk), "pickle.secure.v4.log-body", ByteArray(0), plaintext, randomBytes(32))
        val body = sealed.enc + sealed.ct
        val tail = "${(9_999_999_999_999L - timeMs).toString().padStart(13, '0')}.$kinds.${B64u.encode(sha256(body))}"
        val key = account.nameKey()
        val tag = B64u.encode(hmacSha256(key, "pickle.secure.v4.log-name\n$prefix/e/$tail".encodeToByteArray()))
        return Made("$tail.$tag", B64u.encode(body))
    }

    private fun release(name: String, kind: String = "vault_secret") =
        """{"t":"secret_release","record_id":"fake-record","kind":"$kind","field":"value","origin":"https://shop.example","name":"$name","context":"fake-context"}"""

    private val login = record(NOW - 1_000, "secret_release-1", release("LOGIN_FAKE"))
    private val code = record(NOW - 2_000, "totp_code-1", """{"t":"totp_code","origin":"https://shop.example"}""")
    private val card = record(NOW - 3_000, "secret_release-1", release("", "vault_card"))
    private val secret = record(NOW - 4_000, "secret_release-2", release("SECRET_FAKE"), release("ONCE_FAKE", "one_time"))
    private val state = record(NOW - 5_000, "secret_store-1", """{"t":"secret_store","record_id":"fake-record"}""")
    private val later = record(NOW - 6_000, "later_kind-1", """{"t":"later_kind"}""")
    private val old = record(NOW - 8 * 86_400_000L, "secret_release-1", release("LOGIN_FAKE"))
    private val all = listOf(login, code, card, secret, state, later, old)

    private fun names(records: List<Made>) = records.map { it.name }
    private fun bodies(records: List<Made>) = records.associate { it.name to it.body }

    @Test
    fun `종류를 이름 접두어로 먼저 가른다`() {
        val read = access.entries(names(all), bodies(all))
        assertEquals(
            listOf("LOGIN", "CODE", "CARD", "SECRET", "SECRET", "STATE", "OTHER", "LOGIN"),
            read.entries.map { it.category.name },
        )
        assertEquals(0 to 0, read.missing to read.unverified)
        val first = read.entries.first()
        assertEquals(listOf("fake-record", "https://shop.example", "fake-context", "value"), listOf(first.recordId, first.origin, first.context, first.field))
    }

    @Test
    fun `최근 7일을 센다`() {
        assertEquals(AccessUsage(5, 0, 0, 0, false), access.usage(names(all), bodies(all), NOW, true))
        assertEquals(AccessUsage(5, 0, 0, 0, true), access.usage(names(all), bodies(all), NOW, false))
        // 내용이 없어도 값을 꺼낸 일은 이름으로 읽기다.
        assertEquals(AccessUsage(5, 0, 0, 0, false), access.usage(names(all), emptyMap(), NOW, true))
    }

    @Test
    fun `내용이 없는 기록은 종류와 시각만 보이고 확인하지 못한 기록이다`() {
        val read = access.entries(names(listOf(code, login)), emptyMap())
        assertEquals(2 to 0, read.missing to read.unverified)
        // 받은 내용이 이름의 지문과 다르면 빠진 것이 아니라 확인하지 못한 것이다.
        val swapped = access.entries(names(listOf(code)), mapOf(code.name to login.body))
        assertEquals(0 to 1, swapped.missing to swapped.unverified)
        assertEquals(listOf("secret_release", "totp_code"), read.entries.map { it.type })
        assertTrue(read.entries.none { it.verified || it.origin.isNotEmpty() || it.context.isNotEmpty() })
    }

    @Test
    fun `tag 가 바뀐 이름은 세지도 보이지도 않는다`() {
        val changed = login.name.dropLast(2) + if (login.name.endsWith("AA")) "BB" else "AA"
        assertNotNull(access.readEvent(login.name))
        assertEquals(AccessEntries(emptyList(), 0, 0), access.entries(listOf(changed), mapOf(changed to login.body)))
        assertEquals(AccessUsage(0, 0, 0, 0, false), access.usage(listOf(changed), mapOf(changed to login.body), NOW, true))
    }

    @Test
    fun `no_ 짝이 있는 기록은 둘 다 보이지 않는다`() {
        val undone = record(NOW - 500, "no_secret_release-1", """{"t":"no_secret_release","of":"${login.name}"}""")
        val records = listOf(undone, login, code)
        assertEquals(listOf("totp_code"), access.entries(names(records), bodies(records)).entries.map { it.type })
        assertEquals(AccessUsage(1, 0, 0, 0, false), access.usage(names(records), bodies(records), NOW, true))
        // 앞 쪽에서 본 짝은 다음 쪽에도 남는다.
        val unused = mutableSetOf<String>()
        access.entries(listOf(undone.name), bodies(listOf(undone)), unused)
        assertTrue(access.entries(listOf(login.name), bodies(listOf(login)), unused).entries.isEmpty())
    }

    @Test
    fun `값을 맡기고 지운 일은 쓴 것으로 보이지도 세지도 않는다`() {
        val deposit = record(NOW - 500, "one_time_deposit-1", """{"t":"one_time_deposit","name":"ONCE_FAKE"}""")
        val discard = record(NOW - 600, "one_time_discard-1", """{"t":"one_time_discard","name":"ONCE_FAKE"}""")
        val records = listOf(deposit, discard)
        assertTrue(access.entries(names(records), bodies(records)).entries.isEmpty())
        assertTrue(access.entries(names(records), emptyMap()).entries.isEmpty())
        assertEquals(AccessUsage(0, 0, 0, 0, false), access.usage(names(records), bodies(records), NOW, true))
    }

    @Test
    fun `CONN_ 기록은 연결한 서비스로 보이고 사용 횟수로 세지 않는다`() {
        val used = record(NOW - 500, "use-1", """{"t":"use","name":"CONN_FAKE"}""")
        val lines = access.entries(names(listOf(used)), bodies(listOf(used))).entries
        assertEquals(listOf(AccessCategory.CONNECTION), lines.map { it.category })
        assertEquals(AccessUsage(0, 0, 0, 0, false), access.usage(names(listOf(used)), bodies(listOf(used)), NOW, true))
    }

    private fun sent(at: Long, method: String, host: String, path: String, context: String = "가짜 앱", provider: String = "google_workspace") = record(
        at, "provider_request-1",
        """{"t":"provider_request","provider":"$provider","method":"$method","host":"$host","path":"$path","context":"$context","time_ms":$at}""",
    )

    @Test
    fun `앱에 보낸 요청은 읽기·보내기·지우기·바꾸기로 센다`() {
        val records = listOf(
            sent(NOW - 1, "GET", "gmail.googleapis.com", "/gmail/v1/users/me/messages"),
            sent(NOW - 2, "POST", "gmail.googleapis.com", "/gmail/v1/users/me/messages/send"),
            sent(NOW - 3, "DELETE", "www.googleapis.com", "/calendar/v3/events/1"),
            sent(NOW - 4, "PATCH", "www.googleapis.com", "/drive/v3/files/1"),
            record(NOW - 5, "mail_request-1", """{"t":"mail_request","provider":"naver_mail","action":"submit","host":"smtp.example"}"""),
        )
        assertEquals(AccessUsage(1, 2, 1, 1, false), access.usage(names(records), bodies(records), NOW, true))
        val lines = access.entries(names(records), bodies(records)).entries
        assertEquals(listOf("gmail", "gmail", "google_calendar", "google_drive", "naver_mail"), lines.map { it.service })
        assertEquals("GET" to "gmail.googleapis.com/gmail/v1/users/me/messages", lines.first().method to lines.first().target)
        // 내용이 없으면 무엇을 했는지 알 수 없어 「이상」이다.
        assertEquals(AccessUsage(0, 0, 0, 0, true), access.usage(names(records), emptyMap(), NOW, true))
    }

    @Test
    fun `앱·날짜·한 일·메모가 같은 이어진 요청은 한 줄이다`() {
        val records = listOf(
            sent(NOW - 1, "GET", "gmail.googleapis.com", "/a"),
            sent(NOW - 2, "GET", "gmail.googleapis.com", "/b"),
            sent(NOW - 3, "GET", "gmail.googleapis.com", "/c", context = "다른 일"),
            sent(NOW - 86_400_001, "GET", "gmail.googleapis.com", "/d", context = "다른 일"),
        )
        val rows = foldRows(access.entries(names(records), bodies(records)).entries)
        assertEquals(listOf(2, 1, 1), rows.map { it.size })
    }

    private fun settingName(timeMs: Long, gen: Long, state: String, days: Int): String {
        val tail = "${(9_999_999_999_999L - timeMs).toString().padStart(13, '0')}.$gen.$state.$days.${B64u.encode(ByteArray(32))}"
        val key = account.nameKey()
        return "$tail.${B64u.encode(hmacSha256(key, "pickle.secure.v4.log-name\n$prefix/s/$tail".encodeToByteArray()))}"
    }

    @Test
    fun `켜고 끄고 기간을 바꾼 일은 줄이 되고 같은 gen 의 갱신은 되지 않는다`() {
        val names = listOf(
            settingName(1_000, 1, "on", 30),
            settingName(2_000, 1, "on", 30), // 앱을 열 때의 갱신
            settingName(3_000, 2, "on", 7),
            settingName(4_000, 3, "off", 0),
            settingName(5_000, 4, "on", 7),
            settingName(6_000, 5, "on", 7), // 만료 뒤에 같은 기간으로 다시 켠 것
        )
        val lines = access.settingChanges(names.reversed())
        assertEquals(
            listOf(1_000L to SETTING_TURNED_ON, 3_000L to SETTING_PERIOD, 4_000L to SETTING_TURNED_OFF, 5_000L to SETTING_TURNED_ON, 6_000L to SETTING_TURNED_ON),
            lines.map { it.timeMs to it.type },
        )
        assertEquals(listOf("30", "7", "0", "7", "7"), lines.map { it.field })
        assertTrue(lines.all { it.verified && it.category == AccessCategory.SETTING })
    }

    private fun state(timeMs: Long, context: String, type: String = "secret_store", verified: Boolean = true) =
        AccessEntry("r$timeMs", timeMs, AccessCategory.STATE, type, verified, context = context)

    private fun memo(task: String) = "「$task」 작업에서 shop.example 로그인 상태를 남김"
    private val minute = 60_000L

    @Test
    fun `바로 붙은 같은 작업의 로그인 상태 줄만 묶고 확인하지 못한 줄은 혼자다`() {
        val entries = listOf(
            state(60 * minute, memo("장보기")),
            state(60 * minute - 1, memo("장보기"), "secret_release"),
            state(60 * minute - 2, "", verified = false),
            state(60 * minute - 3, memo("장보기")),
            state(60 * minute - 4, memo("예약")),
            state(60 * minute - 5, memo("장보기")),
            state(50 * minute, memo("장보기")),
        )
        assertEquals(
            listOf(listOf(entries[0], entries[1]), listOf(entries[2]), listOf(entries[3]), listOf(entries[4]), listOf(entries[5]), listOf(entries[6])),
            foldRows(entries),
        )
    }

    @Test
    fun `제목이 같은 작업이 잇따라도 남긴 뒤에 되살린 줄에서 끊고 카드 줄이 끼어도 끊는다`() {
        val card = AccessEntry("card", 9 * minute, AccessCategory.CARD, "secret_release", true, context = memo("쿠키 세트 결제"))
        val entries = listOf(
            state(10 * minute, memo("쿠키 세트 결제")),
            card,
            state(8 * minute, memo("쿠키 세트 결제"), "secret_release"),
            state(8 * minute - 1, memo("쿠키 세트 결제")),
            state(8 * minute - 2, memo("쿠키 세트 결제"), "secret_release"),
        )
        assertEquals(
            listOf(listOf(entries[0]), listOf(entries[1]), listOf(entries[2]), listOf(entries[3], entries[4])),
            foldRows(entries),
        )
    }

    @Test
    fun `카드 번호와 CVC 는 같은 작업·카드·주소의 한 번만 묶는다`() {
        fun fill(time: Long, field: String, origin: String = "https://pay.example", context: String = "가짜 결제", verified: Boolean = true) =
            AccessEntry("$time", time, AccessCategory.CARD, "secret_release", verified, field, "fake-card", origin, context)
        val entries = listOf(
            fill(9 * minute, "card_cvc"),
            fill(9 * minute - 1, "card_number"),
            fill(9 * minute - 2, "card_cvc"), // 같은 칸을 또 넣었으니 앞선 다른 번이다.
            fill(9 * minute - 3, "card_number"),
            fill(8 * minute, "card_cvc", origin = "https://other.example"),
            fill(8 * minute - 1, "card_number"),
            fill(7 * minute, "card_cvc", context = "다른 가짜 결제"),
            fill(7 * minute - 1, "card_number", verified = false),
            fill(1 * minute, "card_number"),
        )
        assertEquals(
            listOf(listOf(0, 1), listOf(2, 3), listOf(4), listOf(5), listOf(6), listOf(7), listOf(8)),
            foldRows(entries).map { row -> row.map(entries::indexOf) },
        )
    }
}
