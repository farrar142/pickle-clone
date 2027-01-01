package app.pickleclone.protocol

import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

data class StoredSession(val accessToken: String, val refreshToken: String, val userId: String)

/** 세션·로그인 진행 값의 로컬 저장소. 안드로이드 구현은 storage 모듈에 있다. */
interface SessionStore {
    fun load(): StoredSession?

    fun save(session: StoredSession)

    fun clear()

    /** 남이 끝낸 세션의 코드. 사용자가 안내를 보기 전에 앱이 죽어도 남는다. [clear] 가 지우지 않는다. */
    fun signedOutBy(): String? = null

    fun setSignedOutBy(code: String?) {}

    /** 계정이 지워졌다(명세 16 §7): 기기 id 말고는 저장한 것을 모두 지운다. */
    fun wipe() = clear()

    /** 이 설치에서 한 번이라도 로그인했다가 비웠는가. 그러면 앱을 열 때 초대 코드가 아니라 로그인 화면이다. */
    fun signedInBefore(): Boolean = false

    /** 브라우저로 나간 동안 앱 프로세스가 죽어도 복귀 때 쓸 수 있게 app_verifier 를 보관한다. */
    fun pendingVerifier(): String?

    fun setPendingVerifier(verifier: String?)

    /** 연결의 `app_verifier`(명세 06 §4). 로그인의 것과 따로 둔다. */
    fun connectVerifier(): String? = null

    fun setConnectVerifier(verifier: String?) {}

    /** 네이버 설정 맡기기에서 앱 비밀번호를 받을 때까지 두는 것(명세 21 §10). 로그아웃에 지운다. */
    fun naverSetup(): String? = null

    fun setNaverSetup(value: String?) {}

    /** 로그인 전에 누른 초대 링크의 코드. 가입을 마칠 때까지 갖고 있는다. */
    fun pendingInvite(): String? = null

    fun setPendingInvite(code: String?) {}

    /** 그 서버에서 「믿는 기기」로 받은 토큰(명세 09 §5). 로그아웃에도 남고, 다른 서버에는 주지 않는다. */
    fun trustToken(server: String): String? = null

    fun setTrustToken(server: String, token: String) {}

    /** 설치마다 한 번 만들어 계속 쓰는 기기 id(uuid). */
    fun deviceId(): String

    /** 한 번이라도 채팅까지 들어온 계정의 피클 이름(이름이 없어도 빈 글). null 이면 아직 온보딩 중이다. 오프라인 첫 실행의 갈림길이다(S20). */
    fun readyPickleName(): String? = null

    fun pickleLookCache(): String? = null
    fun setPickleLookCache(json: String?) {}

    fun setReadyPickleName(name: String?) {}

    /** 마지막으로 받은 보관함 첫 쪽(JSON). 오프라인으로 앱을 열어도 지난 목록을 보이려고 둔다(S20). */
    /** 링크로 받아 아직 「추가 확인」을 못 띄운 피클 ID. 가입을 마치기 전에 누른 링크가 앱이 죽어도 남는다(명세 05 §10). 세션과 따로 지운다. */
    fun pendingContact(): String? = null

    fun setPendingContact(contactId: String?) {}

    /** 대기 신청한 이 기기가 신청을 거둘 때 쓰는 값. null 이면 신청하지 않았다. */
    fun waitlistToken(): String? = null

    fun setWaitlistToken(token: String?) {}

    fun archiveCache(): String? = null

    fun setArchiveCache(json: String?) {}

    /** 마지막으로 받은 채팅 목록(JSON). 오프라인으로 열어도 지난 대화를 보이려고 둔다(S23). */
    fun chatCache(): String? = null

    fun setChatCache(json: String?) {}

    /** 쓰던 글(명세 21 §16.2). 로그아웃에 지운다. */
    fun chatDraft(): String? = null

    fun setChatDraft(text: String?) {}

    /** 마지막으로 본 말의 번호. 읽지 않은 말의 구분선에 쓴다. */
    fun chatReadSeq(): String? = null

    fun setChatReadSeq(seq: String?) {}

    /** 받아 둔 번들 원본(JSON). 카드는 번들이 있어야 그려지므로, 오프라인으로 처음 열어도 카드를 그리려고 둔다(#119). 계정과 무관해 로그아웃에도 남긴다. */
    fun bundleCache(): String? = null

    fun setBundleCache(json: String?) {}
}

class InMemorySessionStore(private val deviceId: String = "00000000-0000-4000-8000-000000000001") : SessionStore {
    private var signedOutBy: String? = null

    override fun signedOutBy(): String? = signedOutBy

    override fun setSignedOutBy(code: String?) {
        signedOutBy = code
    }

    private var session: StoredSession? = null
    private var pending: String? = null
    private var connect: String? = null
    private var naver: String? = null

    override fun naverSetup() = naver

    override fun setNaverSetup(value: String?) {
        naver = value
    }

    override fun connectVerifier() = connect

    override fun setConnectVerifier(verifier: String?) {
        connect = verifier
    }

    private val trust = mutableMapOf<String, String>()

    override fun trustToken(server: String) = trust[server]

    override fun setTrustToken(server: String, token: String) {
        trust[server] = token
    }

    override fun load() = session

    override fun save(session: StoredSession) {
        this.session = session
    }

    private var before = false

    override fun signedInBefore() = before

    override fun clear() {
        if (session != null) before = true
        session = null
        naver = null
        ready = null
        archive = null
        chat = null
        look = null
        draft = null
        read = null
    }

    private var chat: String? = null
    private var bundles: String? = null

    override fun bundleCache() = bundles

    override fun setBundleCache(json: String?) {
        bundles = json
    }

    override fun chatCache() = chat

    override fun setChatCache(json: String?) {
        chat = json
    }

    private var draft: String? = null
    private var read: String? = null

    override fun chatDraft() = draft

    override fun setChatDraft(text: String?) {
        draft = text
    }

    override fun chatReadSeq() = read

    override fun setChatReadSeq(seq: String?) {
        read = seq
    }

    private var look: String? = null

    override fun pickleLookCache() = look

    override fun setPickleLookCache(json: String?) {
        look = json
    }

    private var ready: String? = null
    private var archive: String? = null

    override fun readyPickleName() = ready

    override fun setReadyPickleName(name: String?) {
        ready = name
    }

    override fun archiveCache() = archive

    override fun setArchiveCache(json: String?) {
        archive = json
    }

    private var contact: String? = null

    override fun pendingContact() = contact

    override fun setPendingContact(contactId: String?) {
        contact = contactId
    }

    override fun pendingVerifier() = pending

    override fun setPendingVerifier(verifier: String?) {
        pending = verifier
    }

    private var waitlist: String? = null

    override fun waitlistToken() = waitlist

    override fun setWaitlistToken(token: String?) {
        waitlist = token
    }

    private var invite: String? = null

    override fun pendingInvite(): String? = invite

    override fun setPendingInvite(code: String?) {
        invite = code
    }

    override fun wipe() {
        clear()
        pending = null
        connect = null
        invite = null
        contact = null
        archive = null
        chat = null
        bundles = null
        trust.clear()
        ready = null
        look = null
        before = false
    }

    override fun deviceId() = deviceId
}

sealed interface RefreshOutcome {
    data class Refreshed(val session: StoredSession) : RefreshOutcome

    /** 갱신 토큰이 더는 안 된다. 저장한 세션을 지웠다. */
    data object SignedOut : RefreshOutcome

    /** 서버에 닿지 못했거나 서버 오류. 세션은 그대로 둔다. */
    data object Unavailable : RefreshOutcome
}

/** 남이 끝낸 세션의 갱신에 서버가 붙이는 코드. */
enum class SignOutReason(val code: String) {
    OtherDevice("signed_out_remote"),
    TooManyDevices("signed_out_limit"),
    Protection("signed_out_protection"),
}

private fun signOutReason(code: String?) = SignOutReason.entries.firstOrNull { it.code == code }

const val ACCOUNT_DELETED = "account_deleted"
const val ACCOUNT_DELETING = "account_deleting"

/** 정지된 계정의 요청에 서버가 붙이는 403 코드. */
const val ACCOUNT_SUSPENDED = "account_suspended"

/**
 * 세션 보관과 토큰 갱신. 갱신은 단일 비행(single-flight)이다: 여러 호출이 동시에 만료를 만나도
 * 서버에는 한 번만 가고, 나머지는 그 결과를 쓴다(서버가 갱신 토큰을 회전하므로 같은 토큰을 두 번 쓰면 안 된다).
 */
class SessionManager(
    private val api: PickleApi,
    private val store: SessionStore,
    /** 로그아웃하거나 계정이 바뀌면 저장소 밖에 남은 것(못 보낸 말 등)을 비운다. 세션이 끝나는 모든 길이 여기를 지난다. */
    private val leaveDevice: () -> Unit = {},
    /** 그 사용자의 계정이 지워졌을 때 저장소 밖의 기기 데이터(보관함 키·PC·앱 잠금)를 지운다. */
    private val wipeDevice: (userId: String) -> Unit = {},
) {
    private val mutex = Mutex()

    private val _accountDeleted = MutableStateFlow(false)

    /** 이 기기의 계정이 지워졌다. 다시 로그인하면 내려간다. */
    val accountDeleted: StateFlow<Boolean> = _accountDeleted

    private val _signedOutBy = MutableStateFlow(signOutReason(store.signedOutBy()))

    /** 본인이 하지 않은 로그아웃의 까닭(명세 21 §16.26). 한 번 알리면 [dismissSignOutReason] 으로 내린다. */
    val signedOutBy: StateFlow<SignOutReason?> = _signedOutBy

    fun dismissSignOutReason() = noteSignedOutBy(null)

    private fun noteSignedOutBy(code: String?) {
        store.setSignedOutBy(code)
        _signedOutBy.value = signOutReason(code)
    }

    private val cleared = mutableListOf<() -> Unit>()

    /** 저장한 것을 지우는 모든 길(로그아웃·계정 삭제·갱신 거절·계정 바꿈)에서 부른다. 세션 밖에 둔 복사본을 지운다. */
    fun addOnCleared(callback: () -> Unit) {
        cleared += callback
    }

    private fun notifyCleared() = cleared.forEach { runCatching { it() } }

    private fun leave() {
        runCatching { leaveDevice() }
    }

    private fun end() {
        leave()
        runCatching { store.clear() }
        notifyCleared()
    }

    fun markDeleted(userId: String) {
        leave()
        runCatching { wipeDevice(userId) }
        runCatching { store.wipe() }
        notifyCleared()
        _accountDeleted.value = true
    }

    fun current(): StoredSession? = store.load()

    /** 세션을 저장하지 못하면 `false` — 로그인하지 못한 것으로 다룬다. */
    fun signIn(response: RedeemResponse): Boolean {
        _accountDeleted.value = false
        noteSignedOutBy(null)
        // 같은 계정의 토큰 교체가 아니면 앞에 남은 것을 비우고 들어온다.
        val previous = store.load()
        if (previous == null) leave() else if (previous.userId != response.user.id) end()
        return save(StoredSession(response.accessToken, response.refreshToken, response.user.id))
    }

    private fun save(session: StoredSession): Boolean = runCatching { store.save(session) }.isSuccess

    /**
     * @param staleAccess 만료됐다고 확인한 액세스 토큰. 그 사이 다른 호출이 이미 갱신했다면 서버를 부르지 않는다.
     */
    suspend fun refresh(staleAccess: String?): RefreshOutcome = mutex.withLock {
        val cur = store.load() ?: return@withLock RefreshOutcome.SignedOut
        if (staleAccess != null && cur.accessToken != staleAccess) return@withLock RefreshOutcome.Refreshed(cur)
        // 서버는 답하면서 앞의 갱신 토큰을 버린다. 부른 쪽이 취소돼도 받아서 저장하는 데까지 마친다.
        withContext(NonCancellable) {
            when (val r = api.refresh(cur.refreshToken)) {
                is ApiResult.Ok -> {
                    val next = cur.copy(accessToken = r.value.accessToken, refreshToken = r.value.refreshToken)
                    if (save(next)) {
                        RefreshOutcome.Refreshed(next)
                    } else {
                        // 서버는 앞의 갱신 토큰을 이미 버렸다. 남겨 두지 않고 다시 로그인하게 한다.
                        end()
                        RefreshOutcome.SignedOut
                    }
                }
                is ApiResult.Failure ->
                    if (r.status == 401) {
                        if (r.error?.code == ACCOUNT_DELETED) {
                            markDeleted(cur.userId)
                        } else {
                            end()
                            noteSignedOutBy(r.error?.code)
                        }
                        RefreshOutcome.SignedOut
                    } else {
                        RefreshOutcome.Unavailable
                    }
                is ApiResult.NetworkError -> RefreshOutcome.Unavailable
            }
        }
    }

    /** 인증이 필요한 호출. 401 이면 한 번 갱신하고 다시 부른다. */
    suspend fun <T> authorized(call: suspend (accessToken: String) -> ApiResult<T>): ApiResult<T> {
        val first = store.load() ?: return ApiResult.Failure(401, ApiErrorBody("unauthorized"))
        val result = call(first.accessToken)
        if (result !is ApiResult.Failure || result.status != 401) return result
        return when (val outcome = refresh(first.accessToken)) {
            is RefreshOutcome.Refreshed -> call(outcome.session.accessToken)
            RefreshOutcome.SignedOut -> result
            RefreshOutcome.Unavailable -> result
        }
    }

    /** 액세스 토큰이 만료됐으면 갱신해서라도 서버 세션을 닫는다. 실패해도 기기에서는 지운다. */
    suspend fun signOut() {
        authorized { api.logout(it) }
        end()
    }
}
