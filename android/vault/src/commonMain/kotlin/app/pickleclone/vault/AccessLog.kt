package app.pickleclone.vault

import app.pickleclone.crypto.constantTimeEquals
import app.pickleclone.crypto.hmacSha256
import app.pickleclone.crypto.sha256
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject

/** 설정 기록의 이름이 말하는 것. */
data class SettingRecord(val setting: Setting, val timeMs: Long)

/** 지금 설정. [lastMs] 는 그 설정을 말하는 가장 늦은 기록의 시각, [lastOnDays] 는 마지막으로 켠 설정의 유지 기간. */
data class CurrentSetting(val setting: Setting, val lastMs: Long, val lastOnDays: Int?)

/** 사용 기록의 이름이 말하는 것. [name] 은 접두어를 뗀 이름, [kinds] 는 종류별 이벤트 수. */
data class EventRecord(val name: String, val timeMs: Long, val kinds: Map<String, Int>, val bodyHash: String)

/** [REQUEST] 는 노드가 연결한 앱·메일에 보낸 요청, [ACCOUNT] 는 그 앱의 로그인을 받고 갱신하고 끊은 일이다. */
enum class AccessCategory { LOGIN, CODE, CARD, SECRET, STATE, SETTING, CONNECTION, REQUEST, ACCOUNT, OTHER }

/** 최근 7일 요약과 줄이 말하는 일. */
enum class AccessAction { READ, SEND, DELETE, CHANGE }

/** 설정이 바뀐 줄의 [AccessEntry.type]. [AccessEntry.field] 는 유지 기간(일). */
const val SETTING_TURNED_ON = "setting_on"
const val SETTING_TURNED_OFF = "setting_off"
const val SETTING_PERIOD = "setting_period"

private const val SAME_TASK_GAP_MS = 5 * 60_000L
private val CARD_FIELDS = setOf("card_number", "card_cvc")
private const val PROVIDER_REQUEST = "provider_request"
private const val MAIL_REQUEST = "mail_request"
private val ACCOUNT_EVENTS = setOf("token_exchange", "token_merge", "token_refresh", "token_revoke")
private const val DAY_MS = 86_400_000L
private val TASK_MEMO = Regex("^「(.*)」 작업에서 ")

/** 로그인 상태 기록의 메모가 말하는 작업 제목. */
val AccessEntry.task: String?
    get() = if (category == AccessCategory.STATE) TASK_MEMO.find(context)?.groupValues?.get(1) else null

private val AccessEntry.isCardFill: Boolean
    get() = verified && category == AccessCategory.CARD && field in CARD_FIELDS && recordId != null && origin.isNotEmpty() && context.isNotEmpty()

private fun AccessEntry.sameRequest(other: AccessEntry) =
    verified && other.verified && category == AccessCategory.REQUEST && other.category == AccessCategory.REQUEST &&
        provider == other.provider && service == other.service && action == other.action && context == other.context

private fun AccessEntry.sameFill(other: AccessEntry) =
    other.isCardFill && recordId == other.recordId && origin == other.origin && context == other.context

/**
 * 화면의 한 줄이 될 묶음으로 모은다. [entries] 는 최신부터이고 묶음은 가장 늦은 줄의 자리에 선다. 저장한 기록은 그대로다.
 *
 * 카드 번호와 CVC 를 넣은 기록은 작업 메모·카드·주소가 같고 5분 안이면 결제 한 번이다. 같은 칸을 또 넣었으면 다른 번이다.
 * 확인하지 못한 기록과 주소가 다른 기록은 묶지 않는다.
 *
 * 앱에 보낸 요청은 바로 붙어 있고 날짜([sameDay]), 앱, 한 일, 메모가 같으면 한 줄이다.
 *
 * 로그인 상태 줄은 같은 작업의 것을 모은다. 기록에는 작업을 가를 값이 없어(메모의 제목은 다른 작업도 같을 수 있다), 바로 붙어 있고 제목이 같고 5분 안인 줄만
 * 묶는다. 작업은 상태를 끝날 때 남기므로, 남긴 뒤에 되살린 줄은 다음 작업의 것이다. 메모를 모르는 줄은 혼자다.
 */
fun foldRows(
    entries: List<AccessEntry>,
    sameDay: (Long, Long) -> Boolean = { a, b -> a / DAY_MS == b / DAY_MS },
): List<List<AccessEntry>> {
    val rows = mutableListOf<MutableList<AccessEntry>>()
    for (entry in entries) {
        val row = if (entry.category == AccessCategory.REQUEST) rows.lastOrNull()?.takeIf {
            entry.sameRequest(it.last()) && sameDay(entry.timeMs, it.last().timeMs)
        } else if (entry.isCardFill) rows.lastOrNull { entry.sameFill(it.first()) }?.takeIf {
            it.none { other -> other.field == entry.field } && it.last().timeMs - entry.timeMs <= SAME_TASK_GAP_MS
        } else rows.lastOrNull()?.takeIf {
            val later = it.last()
            entry.task != null && later.task == entry.task && later.timeMs - entry.timeMs <= SAME_TASK_GAP_MS &&
                !(entry.type == STORE && later.type == RELEASE)
        }
        if (row != null) row += entry else rows += mutableListOf(entry)
    }
    return rows
}

/**
 * 접근 기록의 한 줄. [verified] 가 false 면 내용이 없거나 달라 이름의 종류와 시각만 안다.
 * [context] 는 서버가 적은 말이라 노드가 확인한 값과 따로 보인다. [recordId] 는 내 항목과 맞춰 이름을 붙인다.
 */
data class AccessEntry(
    val record: String,
    val timeMs: Long,
    val category: AccessCategory,
    val type: String,
    val verified: Boolean,
    val field: String = "",
    val recordId: String? = null,
    val origin: String = "",
    val context: String = "",
    val provider: String = "",
    /** 제공자 안의 제품(`gmail` 처럼). 모르면 [provider]. */
    val service: String = "",
    val action: AccessAction? = null,
    /** 보낸 요청의 방법(메일은 한 일의 이름)과 호스트+경로. */
    val method: String = "",
    val target: String = "",
)

/** [missing] 은 서명한 목록에는 있는데 내용을 받지 못한 건수, [unverified] 는 받은 내용이 이름과 맞지 않는 건수. */
data class AccessEntries(val entries: List<AccessEntry>, val missing: Int, val unverified: Int)

/** 최근 7일의 횟수. [atLeast] 면 숫자 옆에 「이상」. */
data class AccessUsage(val read: Int, val send: Int, val delete: Int, val change: Int, val atLeast: Boolean)

private const val RTIME_TOP = 9_999_999_999_999L
private const val SETTING_ON_DAYS = 364
private const val MAX_EVENTS = 128
private const val MAX_BODY_BYTES = 1_048_576
private const val UNUSED_PREFIX = "no_"
private const val TOTP = "totp_code"
private const val RELEASE = "secret_release"
private const val STORE = "secret_store"
/** 노드가 값을 맡은 일과 지운 일. 값을 쓴 것이 아니라 줄로 보이지 않는다. */
private val NOT_USES = setOf("one_time_deposit", "one_time_discard")
/** 맡긴 인증번호를 쓴 기록의 `context` 머리(서버와 약속). */
private const val CODE_MARK = "[인증번호] "

/**
 * 한 계정 키의 접근 기록 이름과 내용을 읽는다. 이름의 `tag` 가 맞지 않으면 기록이 아니라
 * 세지도 보이지도 않는다. 지워진 기록은 알아내지 않는다.
 */
class AccessLog(private val keys: AccountKeys) {
    private val prefix = hex(sha256(utf8("pickle.secure.v4.log-prefix\n${keys.keyId}"))).take(32)

    fun readSetting(name: String): SettingRecord? {
        val parts = verifiedParts(LogFamily.SETTING, name, 6) ?: return null
        val timeMs = timeOf(parts[0]) ?: return null
        val gen = decimal(parts[1])?.takeIf { it in 1..MAX_INTEGER } ?: return null
        val days = decimal(parts[3]) ?: return null
        val setting = when (parts[2]) {
            "on" -> Setting(gen, true, days.toInt()).takeIf { days in 1..30 }
            "off" -> Setting(gen, false, 0).takeIf { days == 0L }
            else -> null
        } ?: return null
        if (B64u.decode(parts[4])?.size != 32) return null
        return SettingRecord(setting, timeMs)
    }

    /**
     * 사람이 접근을 켜고 끄거나 유지 기간을 바꾼 줄. 명령 하나가 `gen` 하나이고, 앱을 열 때의 `renew` 는 같은 `gen` 이라
     * 줄이 되지 않는다. 만료는 기록을 남기지 않는다.
     */
    fun settingChanges(names: List<String>): List<AccessEntry> {
        var previous: Setting? = null
        return names.distinct().mapNotNull { name -> readSetting(name)?.let { name to it } }
            .groupBy { it.second.setting.gen }
            .entries
            .sortedBy { it.key }
            .map { it.value }
            .map { records ->
                val setting = records.map { it.second.setting }.minWithOrNull(compareBy<Setting> { it.on }.thenBy { it.days })!!
                val (name, first) = records.filter { it.second.setting == setting }.minBy { it.second.timeMs }
                val before = previous
                previous = setting
                val type = when {
                    !setting.on -> SETTING_TURNED_OFF
                    before != null && before.on && before.days != setting.days -> SETTING_PERIOD
                    else -> SETTING_TURNED_ON
                }
                AccessEntry(name, first.timeMs, AccessCategory.SETTING, type, verified = true, field = setting.days.toString())
            }
    }

    fun readEvent(name: String): EventRecord? {
        val parts = verifiedParts(LogFamily.EVENT, name, 4) ?: return null
        val timeMs = timeOf(parts[0]) ?: return null
        val kinds = LinkedHashMap<String, Int>()
        var last = ""
        for (item in parts[1].split('~')) {
            val kind = item.substringBeforeLast('-', "")
            val count = decimal(item.substringAfterLast('-'))?.takeIf { it in 1..MAX_EVENTS } ?: return null
            if (!KIND.matches(kind) || kind <= last) return null
            last = kind
            kinds[kind] = count.toInt()
        }
        if (kinds.values.sum() > MAX_EVENTS || B64u.decode(parts[2])?.size != 32) return null
        return EventRecord(name, timeMs, kinds, parts[2])
    }

    /**
     * 끝까지 읽은 설정 목록의 이름들로 지금 설정을 정한다. `now` 는 목록의 노드 시각. 기록이 없으면 null(꺼짐).
     * 높은 `gen` 이 먼저고, 같으면 노드에 UK 를 덜 남기는 쪽(off, 짧은 기간)이 먼저다.
     */
    fun currentSetting(names: List<String>, nowMs: Long): CurrentSetting? {
        val records = names.distinct().mapNotNull(::readSetting)
        val top = records.map { it.setting }.minWithOrNull(
            compareByDescending<Setting> { it.gen }.thenBy { it.on }.thenBy { it.days },
        ) ?: return null
        val last = records.filter { it.setting == top }.maxOf { it.timeMs }
        val lapsed = top.on && nowMs - last >= SETTING_ON_DAYS * DAY_MS
        val lastOn = records.map { it.setting }.filter { it.on }.minWithOrNull(compareByDescending<Setting> { it.gen }.thenBy { it.days })
        return CurrentSetting(if (lapsed) Setting(top.gen, false, 0) else top, last, lastOn?.days)
    }

    /** `body_hash` 가 같고 로그 키로 풀리는 내용의 이벤트들. 아니면 null. */
    internal fun openBody(record: EventRecord, body: String?): List<JsonObject>? {
        val bytes = body?.let(B64u::decode) ?: return null
        if (bytes.size <= 32 || bytes.size > MAX_BODY_BYTES || B64u.encode(sha256(bytes)) != record.bodyHash) return null
        return try {
            val plaintext = Hpke.open(
                keys.logPrivateKey(), bytes.copyOf(32), "pickle.secure.v4.log-body", ByteArray(0), bytes.copyOfRange(32, bytes.size),
            )
            val json = parseJsonObject(plaintext, VaultCryptoException.OPEN_FAILED)
            val events = (json["events"] as? JsonArray)?.map { it as? JsonObject }
            if (json.long("v") != 4L || events.isNullOrEmpty() || events.any { it?.text("t") == null }) null
            else events.filterNotNull()
        } catch (_: VaultCryptoException) {
            null
        }
    }

    /**
     * 사용 기록 한 묶음을 줄로 만든다. [bodies] 는 이름별 `log/records` 의 `body`.
     * `no_<kind>` 는 뒤에 쓰인 기록이 앞 기록을 가리키므로, [unused] 는 쪽을 넘겨 가며 같은 것을 준다.
     */
    fun entries(names: List<String>, bodies: Map<String, String?>, unused: MutableSet<String> = mutableSetOf()): AccessEntries {
        val opened = open(names, bodies, unused)
        val entries = opened.flatMap { (record, events) ->
            when {
                record.name in unused -> emptyList()
                events == null -> record.kinds.keys.filterNot { it.startsWith(UNUSED_PREFIX) || it in NOT_USES }.map { kind ->
                    AccessEntry(record.name, record.timeMs, categoryOf(kind, "", "", ""), kind, verified = false)
                }
                else -> events.filterNot { it.text("t")!!.startsWith(UNUSED_PREFIX) || it.text("t") in NOT_USES }.map { entryOf(record, it) }
            }
        }
        var missing = 0
        var unverified = 0
        for ((record, events) in opened) {
            if (events != null || record.name in unused) continue
            val count = record.kinds.filterKeys { !it.startsWith(UNUSED_PREFIX) && it !in NOT_USES }.values.sum()
            if (bodies[record.name] == null) missing += count else unverified += count
        }
        return AccessEntries(entries, missing, unverified)
    }

    private fun entryOf(record: EventRecord, event: JsonObject): AccessEntry {
        val type = event.text("t")!!
        val provider = event.text("provider").orEmpty()
        val method = event.text(if (type == MAIL_REQUEST) "action" else "method").orEmpty()
        val host = event.text("host").orEmpty()
        val path = event.text("path").orEmpty()
        val context = event.text("context").orEmpty()
        return AccessEntry(
            record = record.name,
            // 초 단위 시각은 노드가 적은 일의 시각이다. 없으면 기록의 시각.
            timeMs = event.long("time_ms")?.takeIf { it > 0 } ?: record.timeMs,
            category = categoryOf(type, event.text("name").orEmpty(), event.text("kind").orEmpty(), context),
            type = type,
            verified = true,
            field = event.text("field").orEmpty(),
            recordId = event.text("record_id"),
            origin = event.text("origin").orEmpty(),
            context = context.removePrefix(CODE_MARK),
            provider = provider,
            service = serviceOf(provider, host, path),
            action = actionOf(type, method, host, path, context),
            method = method,
            target = host + path,
        )
    }

    /** 최근 7일의 읽기·보내기·지우기·바꾸기 횟수. [names] 는 그 기간까지 읽은 사용 목록, [complete] 는 목록을 끝(또는 기간 밖)까지 읽었는지. */
    fun usage(names: List<String>, bodies: Map<String, String?>, nowMs: Long, complete: Boolean): AccessUsage {
        val unused = mutableSetOf<String>()
        val opened = open(names, bodies, unused).filter { it.first.timeMs >= nowMs - 7 * DAY_MS }
        val counts = IntArray(AccessAction.entries.size)
        var atLeast = !complete
        for ((record, events) in opened) {
            if (record.name in unused) continue
            if (events == null) {
                // 값을 꺼낸 것은 이름만으로 읽기다. 보낸 요청은 무엇을 했는지 알 수 없다.
                for (kind in listOf(RELEASE, TOTP)) {
                    counts[AccessAction.READ.ordinal] += maxOf(0, (record.kinds[kind] ?: 0) - (record.kinds[UNUSED_PREFIX + kind] ?: 0))
                }
                if (PROVIDER_REQUEST in record.kinds || MAIL_REQUEST in record.kinds) atLeast = true
                continue
            }
            for (event in events) entryOf(record, event).action?.let { counts[it.ordinal]++ }
        }
        return AccessUsage(
            counts[AccessAction.READ.ordinal], counts[AccessAction.SEND.ordinal],
            counts[AccessAction.DELETE.ordinal], counts[AccessAction.CHANGE.ordinal], atLeast,
        )
    }

    /** 최신부터. `no_<kind>` 가 가리키는 기록은 [unused] 에 담는다. */
    private fun open(names: List<String>, bodies: Map<String, String?>, unused: MutableSet<String>) =
        names.distinct().mapNotNull(::readEvent).sortedByDescending { it.timeMs }.map { record ->
            val events = openBody(record, bodies[record.name])
            events?.filter { it.text("t")!!.startsWith(UNUSED_PREFIX) }?.forEach { it.text("of")?.let(unused::add) }
            record to events
        }

    /** 저장한 값의 이름 접두어가 먼저고, 그다음 이벤트와 항목의 종류. */
    private fun categoryOf(type: String, name: String, kind: String, context: String): AccessCategory = when {
        type == PROVIDER_REQUEST || type == MAIL_REQUEST -> AccessCategory.REQUEST
        type in ACCOUNT_EVENTS -> AccessCategory.ACCOUNT
        // 연결한 서비스의 기록(명세 06 §7). 만든 줄(`secret_store`)도 여기다.
        name.startsWith("CONN_") -> AccessCategory.CONNECTION
        name.startsWith("LOGIN_") -> AccessCategory.LOGIN
        // 인증번호인지는 서버의 말로만 안다. 맡긴 값(`ONCE_`)에만 받는다.
        name.startsWith("ONCE_") && context.startsWith(CODE_MARK) -> AccessCategory.CODE
        name.startsWith("SECRET_") || name.startsWith("ONCE_") -> AccessCategory.SECRET
        name.startsWith("STATE_") || type == STORE -> AccessCategory.STATE
        type == TOTP -> AccessCategory.CODE
        kind == RecordKind.VAULT_CARD.wire -> AccessCategory.CARD
        else -> AccessCategory.OTHER
    }

    /** 업스트림 공개 프로그램과 같은 가름. 값을 꺼낸 일은 읽기다. */
    private fun actionOf(type: String, method: String, host: String, path: String, context: String): AccessAction? = when (type) {
        RELEASE, TOTP -> AccessAction.READ
        MAIL_REQUEST -> if (method == "submit") AccessAction.SEND else AccessAction.READ
        PROVIDER_REQUEST -> when {
            path.endsWith("/send") || path.endsWith("/sendMail") || path == "/api/chat.postMessage" -> AccessAction.SEND
            method == "POST" && path.endsWith("/messages") && ("/chats/" in path || "/channels/" in path) -> AccessAction.SEND
            host == "api.link.com" && method == "POST" && path.startsWith("/spend_requests") -> AccessAction.CHANGE
            method == "GET" || READ_MEMOS.any(context::startsWith) -> AccessAction.READ
            method == "DELETE" -> AccessAction.DELETE
            else -> AccessAction.CHANGE
        }
        else -> null
    }

    private fun serviceOf(provider: String, host: String, path: String): String = when (provider) {
        "google_workspace" -> when {
            host == "gmail.googleapis.com" -> "gmail"
            path.startsWith("/calendar/") -> "google_calendar"
            path.startsWith("/drive/") || path.startsWith("/upload/drive/") -> "google_drive"
            else -> provider
        }
        "microsoft", "microsoft_graph" -> when {
            "/chats/" in path || "/teams/" in path || "/joinedTeams" in path -> "teams"
            "/messages" in path || "/mailFolders" in path || "/sendMail" in path -> "outlook_mail"
            "/events" in path || "/calendar" in path -> "outlook_calendar"
            else -> provider
        }
        else -> provider
    }

    /** `front.tag` 의 `tag` 가 이 키의 것이면 접두어를 뗀 이름의 조각들. */
    private fun verifiedParts(family: LogFamily, name: String, count: Int): List<String>? {
        val parts = name.split('.')
        if (parts.size != count || !isUtf8Text(name)) return null
        val front = "$prefix/${family.wire}/${name.substringBeforeLast('.')}"
        val stated = B64u.decode(parts.last())?.takeIf { it.size == 32 } ?: return null
        val expected = hmacSha256(keys.nameKey(), utf8("pickle.secure.v4.log-name\n$front"))
        return parts.takeIf { constantTimeEquals(expected, stated) }
    }

    private fun timeOf(rtime: String): Long? =
        rtime.takeIf { it.length == 13 && it.all { c -> c in '0'..'9' } }?.let { RTIME_TOP - it.toLong() }

    private fun decimal(text: String): Long? =
        text.takeIf { it.length in 1..16 && it.all { c -> c in '0'..'9' } && (it.length == 1 || it[0] != '0') }?.toLong()

    private companion object {
        val KIND = Regex("[a-z0-9_]{1,32}")
        val READ_MEMOS = listOf("git fetch ", "gh GET ", "gh HEAD ", "gh graphql read ")
    }
}
