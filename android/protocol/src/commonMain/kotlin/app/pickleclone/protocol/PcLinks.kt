package app.pickleclone.protocol

import kotlin.time.Clock
import kotlinx.coroutines.flow.updateAndGet
import kotlinx.coroutines.flow.MutableStateFlow
import app.pickleclone.crypto.randomBytes
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * 이 폰이 등록한 PC 하나. 명령 카드의 PC 이름과 승인 가능 여부는 서버가 준 글이 아니라 여기서 정한다(명세 08 §8).
 * [level]·[serial]·[issuedAt] 은 이 폰이 마지막으로 서명해 보낸 상한이다.
 */
data class PcRecord(
    val id: String,
    val name: String,
    val pcPublicKey: String,
    val phonePublicKey: String,
    val userId: String,
    val level: String,
    val serial: Long,
    val issuedAt: Long,
    /** 「PC 에도 적용」을 닫은 수준. 같은 수준으로는 다시 묻지 않는다. */
    val declined: String? = null,
)

interface PcStore {
    fun get(id: String): PcRecord?
    fun put(record: PcRecord)
    fun remove(id: String)

    /** 계정이 지워졌다. */
    fun clear() {}

    /** 이 폰이 아는 PC 가 하나도 없다. */
    fun isEmpty(): Boolean
}

/** 목록의 한 줄. [record] 가 null 이면 이 폰으로는 승인할 수 없는 PC 다(다른 폰에서 등록). */
data class PcItem(val view: PcView, val record: PcRecord?) {
    val name: String get() = record?.name ?: view.name
}

sealed interface PcAdd {
    data class Added(val id: String) : PcAdd
    data object BadCode : PcAdd

    /** PC 의 HMAC 이 코드와 맞지 않는다. 아무것도 보내지 않았다. */
    data object NotVerified : PcAdd
    data class Refused(val error: ApiErrorBody?) : PcAdd
    data object Offline : PcAdd
}

const val PC_LEVEL_DEFAULT = "ask_always"
/** 낮은(자주 묻는) 것부터. */
val PC_LEVELS = listOf(PC_LEVEL_DEFAULT, "ask_irreversible", "ask_when_needed")

/** 상한의 수명은 30일이고, 7일 남았을 때부터 다시 서명한다. */
const val PC_CAP_RENEW_AFTER_MS = 23L * 24 * 60 * 60 * 1000

/** PC 등록과 상한 서명. */
class PcLinks(
    private val service: PcsService,
    private val key: PhoneKey,
    private val store: PcStore,
    /** 확장 팝업에 보일 내 이름. 못 받으면 null. */
    private val displayName: suspend () -> String?,
    private val now: () -> Long = { Clock.System.now().toEpochMilliseconds() },
) {
    // 상한 번호가 겹치지 않게 서명은 하나씩 한다.
    private val signing = Mutex()

    suspend fun list(): ApiResult<List<PcItem>> = when (val r = service.list()) {
        is ApiResult.Ok -> ApiResult.Ok(r.value.map { PcItem(it, record(it)) })
        is ApiResult.Failure -> r
        is ApiResult.NetworkError -> r
    }

    private fun record(view: PcView): PcRecord? =
        store.get(view.id)?.takeIf { it.pcPublicKey == view.pcPublicKey && it.phonePublicKey == key.publicKey }

    /** 이 폰 열쇠로 등록한 PC. 명령 카드의 이름과 승인 가능 여부는 여기서만 정한다. */
    fun approver(pcId: String): PcRecord? = store.get(pcId)?.takeIf { it.phonePublicKey == key.publicKey }

    // 답만 잃은 승인을 다시 보낼 때는 같은 서명이어야 서버가 같은 것으로 안다(ECDSA 서명은 매번 다르다).
    private val approvals = MutableStateFlow<Map<String, String>>(emptyMap())

    /** 앱이 화면에 그린 [input] 을 그대로 해시해 서명한다. [statement] 의 inputHash 는 쓰지 않는다. */
    suspend fun approve(requestId: String, statement: ApprovalStatement, input: kotlinx.serialization.json.JsonElement): ApiResult<Unit> {
        val message = approvalMessage(statement.copy(inputHash = inputHash(input)))
        return sendApproval(requestId, statement.nonce, message)
    }

    /** 화면 카드의 승인. [message] 는 화면에 그린 값으로 만든 [appGrantMessage]·[screenActMessage]. */
    suspend fun approveScreen(requestId: String, nonce: String, message: String): ApiResult<Unit> = sendApproval(requestId, nonce, message)

    private suspend fun sendApproval(requestId: String, nonce: String, message: String): ApiResult<Unit> {
        val id = "$requestId\n$message"
        val signature = approvals.value[id] ?: key.sign(message).let { signed ->
            approvals.updateAndGet { if (id in it) it else it + (id to signed) }.getValue(id)
        }
        return service.approve(requestId, nonce, signature)
    }

    suspend fun apps(pcId: String): ApiResult<PcAppList> = service.apps(pcId)

    /** 프로그램 하나를 끈다. 이 폰이 등록 때 받은 PC 열쇠로 답을 확인한 뒤에만 [PcRevoke.Revoked] 다. */
    suspend fun revokeApp(item: PcItem, appId: String): PcRevoke {
        val nonce = base64Url(randomBytes(16))
        val reply = (service.revokeApp(item.view.id, appId, nonce) as? ApiResult.Ok)?.value ?: return PcRevoke.Failed
        return when (reply.status) {
            "pending" -> PcRevoke.Pending
            "revoked" -> {
                val pcKey = item.record?.pcPublicKey
                val signature = reply.signature
                if (pcKey != null && signature != null && verifiedByPc(pcKey, appRevokeMessage(item.view.id, appId, nonce), signature)) {
                    PcRevoke.Revoked
                } else {
                    PcRevoke.Unverified
                }
            }
            else -> PcRevoke.Failed
        }
    }

    /** 카드의 창 그림. 못 받았거나 서명에 담긴 [sha256] 과 다르면 null. */
    suspend fun preview(id: String, sha256: String): ByteArray? {
        val bytes = (service.preview(id) as? ApiResult.Ok)?.value ?: return null
        return bytes.takeIf { base64Url(app.pickleclone.crypto.sha256(it)) == sha256 }
    }

    suspend fun commands(id: String) = service.commands(id)

    /** 작업 카드의 작업을 멈춘다. 이미 끝난 작업(409)은 멈춘 것으로 본다. */
    suspend fun stop(cardId: String): Boolean {
        val task = (service.taskOf(cardId) as? ApiResult.Ok)?.value ?: return false
        val r = service.stop(task)
        return r is ApiResult.Ok || (r is ApiResult.Failure && r.status == 409)
    }

    suspend fun add(typed: String, name: String): PcAdd {
        val code = normalizePairCode(typed) ?: return PcAdd.BadCode
        val myName = displayName() ?: return PcAdd.Offline
        val found = when (val r = service.lookup(pairCodeHash(code))) {
            is ApiResult.Ok -> r.value
            is ApiResult.Failure -> return PcAdd.Refused(r.error)
            is ApiResult.NetworkError -> return PcAdd.Offline
        }
        if (!sameMac(found.pcMac, pairMac(code, pairPcMacMessage(found.pcPublicKey)))) return PcAdd.NotVerified
        val phone = key.publicKey
        val record = PcRecord(found.pcId, name, found.pcPublicKey, phone, found.userId, PC_LEVEL_DEFAULT, 1, now())
        val request = PcPairConfirm(
            pcId = found.pcId,
            codeHash = pairCodeHash(code),
            name = name,
            displayName = myName,
            phonePublicKey = phone,
            phoneMac = pairMac(code, pairPhoneMacMessage(found.pcId, found.pcPublicKey, phone, found.userId, myName)),
            cap = signed(record),
        )
        // 승인은 됐는데 답만 잃어도 이 폰이 그 PC 를 알도록 먼저 저장한다.
        val before = store.get(found.pcId)
        store.put(record)
        return when (val r = service.confirm(request)) {
            is ApiResult.Ok -> PcAdd.Added(found.pcId)
            is ApiResult.Failure -> {
                if (before == null) store.remove(found.pcId) else store.put(before)
                PcAdd.Refused(r.error)
            }
            is ApiResult.NetworkError -> PcAdd.Offline
        }
    }

    suspend fun rename(id: String, name: String): ApiResult<Unit> = service.rename(id, name).also { r ->
        if (r is ApiResult.Ok) store.get(id)?.let { store.put(it.copy(name = name)) }
    }

    suspend fun delete(id: String): ApiResult<Unit> = service.delete(id).also { r ->
        if (r is ApiResult.Ok) store.remove(id)
    }

    /**
     * 지금 자율 수준 [level] 에 상한을 맞춘다: 낮추기는 바로, 만료가 가까우면 같은 수준을 다시 서명한다.
     * 올려야 해서 사용자 확인이 필요한 PC 를 돌려준다.
     */
    suspend fun sync(level: String): List<PcItem> {
        if (level !in PC_LEVELS || store.isEmpty()) return emptyList()
        val items = (list() as? ApiResult.Ok)?.value ?: return emptyList()
        val raise = mutableListOf<PcItem>()
        for (item in items) signing.withLock {
            val record = record(item.view) ?: return@withLock
            val order = PC_LEVELS.indexOf(level).compareTo(PC_LEVELS.indexOf(record.level))
            val due = now() - record.issuedAt >= PC_CAP_RENEW_AFTER_MS
            when {
                order < 0 -> send(item.view, record.copy(level = level, declined = null))
                due -> send(item.view, if (order == 0) record.copy(declined = null) else record)
                order == 0 && record.declined != null -> store.put(record.copy(declined = null))
            }
            if (order > 0 && record.declined != level) raise += PcItem(item.view, record(item.view))
        }
        return raise
    }

    /** [level] 로 서명해 보낸다. 하나라도 못 보내면 false. */
    suspend fun raise(items: List<PcItem>, level: String): Boolean {
        require(level in PC_LEVELS)
        var all = true
        for (item in items) signing.withLock {
            val record = record(item.view) ?: return@withLock
            if (!send(item.view, record.copy(level = level, declined = null))) all = false
        }
        return all
    }

    /**
     * 사용자가 이 PC 의 수준을 골랐다. [ceiling] 은 지금 피클 전체의 수준.
     * 그보다 낮게 골랐으면 앱을 열 때 올릴지 다시 묻지 않는다. 못 보냈으면 false.
     */
    suspend fun choose(item: PcItem, level: String, ceiling: String): Boolean {
        if (!raise(listOf(item), level)) return false
        if (PC_LEVELS.indexOf(level) < PC_LEVELS.indexOf(ceiling)) decline(listOf(item), ceiling)
        return true
    }

    /** 상한을 맞출 것이 있는가. 없으면 서버에 묻지 않는다. */
    val hasRecords: Boolean get() = !store.isEmpty()

    /** [record] 의 상한보다 [level] 이 높은가. */
    fun isRaise(record: PcRecord, level: String): Boolean = PC_LEVELS.indexOf(level) > PC_LEVELS.indexOf(record.level)

    fun decline(items: List<PcItem>, level: String) {
        for (item in items) store.get(item.view.id)?.let { store.put(it.copy(declined = level)) }
    }

    private fun signed(record: PcRecord): SignedPcCap {
        val cap = PcCap(record.id, record.userId, record.level, record.serial, record.issuedAt)
        return SignedPcCap(cap, key.sign(capMessage(cap)))
    }

    /** 보낸 것이 받아들여졌을 때만 저장한다. 못 보낸 낮춤은 다음에 다시 한다. */
    private suspend fun send(view: PcView, record: PcRecord): Boolean {
        val next = record.copy(serial = maxOf(record.serial, view.cap?.serial ?: 0) + 1, issuedAt = now())
        val ok = service.setCap(view.id, signed(next)) is ApiResult.Ok
        if (ok) store.put(next)
        return ok
    }
}
