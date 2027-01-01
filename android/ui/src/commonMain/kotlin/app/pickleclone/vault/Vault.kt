package app.pickleclone.vault

import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import app.pickleclone.crypto.randomBytes
import app.pickleclone.crypto.sha256
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.SessionManager
import kotlin.concurrent.Volatile
import kotlin.time.Clock
import kotlin.time.Instant
import kotlinx.coroutines.IO
import kotlinx.datetime.TimeZone
import kotlinx.datetime.YearMonth
import kotlinx.datetime.toLocalDateTime

private const val NAVER_MAIL_PROVIDER = "naver_mail"

/** [otherAccount] 는 이 기기에 다른 계정의 키만 있는 것이다. */
class VaultStatus(val key: KeyState, val overview: VaultOverview, val otherAccount: Boolean = false)

/**
 * 접근 기록 화면이 보는 것. [setting] 이 null 이거나 꺼져 있으면 「접근이 꺼져 있어요」.
 * [incomplete] 는 노드의 목록을 읽다가 실패한 것, [entries] 는 최신부터. [missing]·[unverified] 는 [AccessEntries] 의 것.
 */
class AccessReport(
    val setting: Setting?,
    val usage: AccessUsage,
    val entries: List<AccessEntry>,
    val missing: Int,
    val unverified: Int,
    val incomplete: Boolean,
    val items: List<VaultItemView>,
)

/**
 * 앱이 받는 노드는 빌드 설정이 정한다. 서버 응답으로 바뀌지 않는다.
 * [trust] 가 비어 있으면 `local` 개발 노드, 있으면 그 값([NodeTrust.parse] 의 JSON, base64url)으로 확인한 봉인 실행 환경 노드만 받는다.
 */
fun nodeVerifier(trust: String): NodeVerifier {
    if (trust.isBlank()) return LocalNodeVerifier()
    val json = requireNotNull(B64u.decode(trust.trim())) { "노드 확인 설정이 base64url 이 아니다" }
    return NitroNodeVerifier(NodeTrust.parse(json.decodeToString()))
}

/**
 * 금고의 앱 쪽 일: 키, 접근, 항목, 입력 카드(명세 03 §2·§4·§5·§8).
 * 값 평문은 인자로 받아 암호문을 만들고 버린다. 저장하지도 로그에 남기지도 않는다.
 */
class Vault(
    internal val api: VaultApi,
    internal val sessions: SessionManager,
    internal val keys: MasterKeyStore,
    private val verifier: NodeVerifier,
    private val pendingStore: PendingKeyStore = MemoryPendingKeyStore(),
    private val now: () -> Long = { Clock.System.now().toEpochMilliseconds() },
    internal val io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val commands = Mutex()

    private val _revision = MutableStateFlow(0)

    /** 키나 항목이 바뀔 때마다 커진다. 화면은 이것을 보고 다시 읽는다. */
    val revision: StateFlow<Int> = _revision

    private val _setupOpen = MutableStateFlow(false)

    /** 키 설정 화면을 연 곳. 제목을 정한다. */
    var setupSubject = SetupSubject.LOGIN
        private set

    /** 키 설정 화면을 띄워 둘지. */
    val setupOpen: StateFlow<Boolean> = _setupOpen

    private val _available = MutableStateFlow(false)

    /** 서버가 금고를 켜 두었다고 확인됐는지. 「나의 피클」의 금고 줄은 이때만 눌린다. */
    val available: StateFlow<Boolean> = _available

    suspend fun refreshAvailable() {
        when (val r = sessions.authorized { api.overview(it) }) {
            is ApiResult.Ok -> _available.value = true
            is ApiResult.Failure -> if (r.error?.code == "vault_unavailable") _available.value = false
            // 못 물었으면 마지막으로 안 값을 둔다.
            else -> Unit
        }
    }

    @Volatile private var resume = false

    @Volatile private var resumeReceive = false

    /** 「다른 기기에서 가져오기」를 하다가 다시 로그인하고 돌아온 직후면 true. 한 번만 답한다. */
    fun takeReceiveResume(): Boolean = resumeReceive.also { resumeReceive = false }

    /** 다시 로그인하고 돌아온 직후면 true. 키 설정 화면이 한 번 물어 곧바로 만든다. */
    fun takeResume(): Boolean = resume.also { resume = false }

    /** 앱을 열 때와 다시 앞으로 올 때(명세 §4). 키를 바꾸던 중이었으면 키 설정 화면을 띄워 이어 간다. */
    suspend fun onForeground() {
        when (takePending()) {
            null -> keepAccess()
            false -> {
                resume = true
                openSetup()
            }
            true -> {
                resumeReceive = true
                openSetup()
            }
        }
    }

    fun openSetup(subject: SetupSubject = SetupSubject.LOGIN, forConnect: Boolean = false) {
        setupSubject = subject
        setupForConnect = forConnect
        _connectRefused.value = false
        _setupOpen.value = true
    }

    private var setupForConnect = false
    private val _connectRefused = MutableStateFlow(false)

    /** 연결하려다 연 키 설정 화면을 그냥 닫았다. */
    val connectRefused: StateFlow<Boolean> = _connectRefused

    /** 사용자가 키 설정 화면을 닫았다. */
    fun dismissSetup() {
        _connectRefused.value = setupForConnect
        closeSetup()
    }

    fun connectRefusedShown() {
        _connectRefused.value = false
    }

    fun closeSetup() {
        _setupOpen.value = false
        _revision.value += 1
    }

    /** 키가 같은 계정의 기기들로 동기화되는가. 찾는 데 몇 분 걸릴 수 있다고 알린다. */
    val keysSynced: Boolean get() = keys.synced

    val publicSources: Pair<String, String>? get() = verifier.publicSources

    suspend fun status(): VaultResult<VaultStatus> {
        val userId = userId() ?: return VaultResult.Failed(VaultError.Failed)
        val overview = when (val r = sessions.authorized { api.overview(it) }) {
            is ApiResult.Ok -> r.value
            else -> return VaultResult.Failed(errorOf(r))
        }
        val serverKey = overview.key ?: return withContext(io) { VaultResult.Ok(VaultStatus(KeyState.NoServerKey, overview, keys.holdsOnlyOthers(userId))) }
        return withContext(io) {
            try {
                var mine = loadKeys(userId)?.use { it.keyId }
                // 같은 계정의 다른 기기에서 바꾼 키가 동기화돼 왔으면 그것을 쓴다.
                if (mine != serverKey.keyId) {
                    keys.syncedCopy(userId)?.let { copy ->
                        val copied = AccountKeys.derive(copy).use { it.keyId }
                        if (copied == serverKey.keyId) {
                            keys.save(userId, copy)
                            mine = copied
                        }
                        copy.fill(0)
                    }
                }
                if (mine == serverKey.keyId) keys.confirm(userId)
                val state = if (mine == serverKey.keyId) KeyState.Ready else KeyState.Mismatch
                VaultResult.Ok(VaultStatus(state, overview, state != KeyState.Ready && keys.holdsOnlyOthers(userId)))
            } catch (_: Exception) {
                VaultResult.Failed(VaultError.Device)
            }
        }
    }

    /**
     * 새 MK 를 만들어 등록하고 접근을 켠다. 서버에 올리기 전에 기기에 먼저 저장한다 —
     * 저장이 안 되는 기기에서 서버의 옛 항목을 지우지 않는다. 서버에 키가 있으면 방금 로그인한 세션이어야 한다.
     */
    suspend fun createKey(): VaultError? {
        val userId = userId() ?: return VaultError.Failed
        val challenge = when (val r = sessions.authorized { api.keyChallenge(it) }) {
            is ApiResult.Ok -> r.value
            else -> return errorOf(r)
        }
        val request = withContext(io) {
            val master = AccountKeys.newMasterKey()
            try {
                AccountKeys.derive(master).use { derived ->
                    keys.save(userId, master)
                    RegisterKeyRequest(derived.signPk, derived.logPk, challenge, Bind.keyProof(derived, userId, challenge))
                }
            } catch (_: Exception) {
                null
            } finally {
                master.fill(0)
            }
        } ?: return VaultError.Device
        val registered = sessions.authorized { api.registerKey(it, request) }
        if (registered !is ApiResult.Ok) return errorOf(registered)
        withContext(io) { keys.confirm(userId) }
        _revision.value += 1
        // 켜지 못해도 키는 만들어졌다. 다음에 앱을 열 때 설정 기록이 없으면 다시 켠다.
        keepAccess()
        return null
    }

    private var returnPlace: Pair<String, String>? = null

    /** 다시 로그인하러 가기 전에 보던 화면을 적어 둔다. 로그아웃하면 화면 상태가 사라진다. */
    fun rememberPlace(place: String) {
        returnPlace = userId()?.let { it to place }
    }

    /** 적어 둔 화면. 같은 사용자에게 한 번만 답한다. */
    fun takePlace(): String? = returnPlace?.also { returnPlace = null }?.takeIf { it.first == userId() }?.second

    /** 키를 바꾸기 전에 다시 로그인한다. 부른 쪽이 로그아웃해 로그인 화면으로 보낸다. */
    fun rememberNewKey() {
        val userId = userId() ?: return
        pendingStore.pending = PendingKey(userId, now())
        _setupOpen.value = false
    }

    /** 옮겨 받기 전에 다시 로그인한다. 부른 쪽이 로그아웃해 로그인 화면으로 보낸다. */
    fun rememberReceive() {
        val userId = userId() ?: return
        pendingStore.pending = PendingKey(userId, now(), receive = true)
        _setupOpen.value = false
    }

    /** 다시 로그인하고 돌아온 사람이면 하던 것이 옮겨 받기인지. 아니면 `null`. 한 번만 답한다. */
    private fun takePending(): Boolean? {
        val pending = pendingStore.pending ?: return null
        val userId = userId() ?: return null
        pendingStore.pending = null
        return pending.receive.takeIf { pending.userId == userId && now() - pending.atMs in 0..PENDING_KEY_MS }
    }

    /** 옮겨 받은 MK 를 저장한 뒤. 화면들이 다시 읽고 접근을 이어 간다. */
    internal suspend fun received() {
        _revision.value += 1
        keepAccess()
    }

    /** 앱을 열 때: 설정 기록이 없으면 `set(30)`, 있으면 `renew`(명세 §4). 키가 없는 기기는 아무것도 하지 않는다. */
    suspend fun keepAccess(): VaultError? = withReadyKeys { keys, userId, overview ->
        commands.withLock {
            val node = node(overview) ?: return@withLock VaultError.Failed
            when (val current = currentSetting(keys, node)) {
                is VaultResult.Failed -> current.error
                is VaultResult.Ok -> when {
                    current.value == null -> change(keys, userId, node, null, ::firstSet).takeUnless { it == VaultError.AccessOff }
                    else -> send(keys, userId, node, Command.Renew).let { if (it is VaultResult.Failed) it.error else null }
                }
            }
        }
    }

    /**
     * 연결한 서비스의 비밀번호를 `CONN_` 기록과 `bind` 로 만든다(명세 06 §7).
     * 금고 항목으로 저장하지 않아 모델의 비밀 목록에 없다.
     */
    suspend fun sealConnection(password: String, site: String, nodeAccount: String? = null): VaultResult<SealedConnection> {
        if (!VaultValues.isStoredValue(password)) return VaultResult.Failed(VaultError.Invalid)
        var sealed: SealedConnection? = null
        val error = withReadyKeys { keys, userId, _ ->
            // [nodeAccount] 가 있으면 보안 서버만 여는 메일 비밀번호 기록이다.
            val plaintext = if (nodeAccount == null) {
                VaultValues.secretPlaintext(password, randomName("CONN_"), Sites.Places(listOf(site)))
            } else {
                buildJsonObject { put("username", nodeAccount); put("password", password) }.toString().encodeToByteArray()
            }
            val record = try {
                if (nodeAccount == null) Records.seal(keys, userId, RecordKind.VAULT_SECRET, plaintext)
                else Records.seal(keys, userId, RecordKind.APP_PASSWORD, plaintext, NAVER_MAIL_PROVIDER)
            } finally {
                plaintext.fill(0)
            }
            sealed = SealedConnection(record, Bind.item(keys, userId, listOf(record.id), listOf(site), false))
            null
        }
        return sealed?.let { VaultResult.Ok(it) } ?: VaultResult.Failed(error ?: VaultError.Failed)
    }

    /** 사용자가 접근을 꺼 두었는가(명세 06 §7). 키가 없거나 못 읽으면 false. */
    suspend fun accessOff(): Boolean {
        var off = false
        withReadyKeys { keys, _, overview ->
            val node = node(overview) ?: return@withReadyKeys VaultError.Failed
            (currentSetting(keys, node) as? VaultResult.Ok)?.let { off = it.value?.on == false }
            null
        }
        return off
    }

    /** 접근을 켠다. 기간은 마지막으로 켰을 때의 것(끈 뒤에도), 기록이 없으면 30일. */
    suspend fun turnOn(): VaultError? = withReadyKeys { keys, userId, overview ->
        commands.withLock {
            val node = node(overview) ?: return@withLock VaultError.Failed
            when (val current = readSettings(keys, node)) {
                is VaultResult.Failed -> current.error
                is VaultResult.Ok -> change(keys, userId, node, current.value?.setting) { seen ->
                    Command.Set(seen, daysToTurnOn(seen, current.value?.lastOnDays))
                }
            }
        }
    }

    /** 지금 [turnOn] 하면 유지되는 일수. 키가 없거나 못 읽으면 null. */
    suspend fun turnOnDays(): Int? {
        var days: Int? = null
        withReadyKeys { keys, _, overview ->
            val node = node(overview) ?: return@withReadyKeys VaultError.Failed
            (readSettings(keys, node) as? VaultResult.Ok)?.let { days = daysToTurnOn(it.value?.setting, it.value?.lastOnDays) }
            null
        }
        return days
    }

    private fun daysToTurnOn(seen: Setting?, lastOnDays: Int?): Int = seen?.takeIf { it.on }?.days ?: lastOnDays ?: DEFAULT_DAYS

    /** 처음 켜기. 그 사이에 설정이 생겼으면 보내지 않는다. */
    private fun firstSet(seen: Setting?): Command? = if (seen == null) Command.Set(null, DEFAULT_DAYS) else null

    /** 「설정」의 접근 유지 기간. 꺼져 있으면 [turnOn] 이 먼저다. */
    suspend fun setDays(days: Int): VaultError? = changeSetting { seen -> seen?.takeIf { it.on }?.let { Command.Set(it, days) } }

    /** 「카드·연결 접근 끄기」. 저장한 항목은 남는다. */
    suspend fun turnOff(): VaultError? = changeSetting { Command.Off() }

    private suspend fun changeSetting(command: (Setting?) -> Command?): VaultError? = withReadyKeys { keys, userId, overview ->
        commands.withLock {
            val node = node(overview) ?: return@withLock VaultError.Failed
            when (val current = currentSetting(keys, node)) {
                is VaultResult.Failed -> current.error
                is VaultResult.Ok -> change(keys, userId, node, current.value, command)
            }
        }
    }

    /**
     * 접근 기록(명세 §11): 노드가 서명한 이름 목록을 읽고, 본문을 받아 로그 키로 푼다.
     * 설정 목록을 못 읽거나 서명이 맞지 않으면 통째로 실패다. 사용 목록은 읽은 데까지만 보이고 [AccessReport.incomplete] 다.
     */
    suspend fun accessReport(): VaultResult<AccessReport> {
        var report: AccessReport? = null
        val error = withReadyKeys { keys, _, overview ->
            val node = node(overview) ?: return@withReadyKeys VaultError.Failed
            val settings = when (val r = listSettings(keys, node)) {
                is VaultResult.Ok -> r.value
                is VaultResult.Failed -> return@withReadyKeys r.error
            }
            val setting = AccessLog(keys).currentSetting(settings.names, settings.nowMs)?.setting
            val names = mutableListOf<String>()
            val bodies = mutableMapOf<String, String?>()
            var after = ""
            var nowMs = 0L
            var complete = false
            var failed: VaultError? = null
            for (index in 0 until MAX_EVENT_PAGES) {
                val request = ListRequests.sign(keys, LogFamily.EVENT, after = after, maxNames = EVENT_PAGE)
                val statement = when (val r = sessions.authorized { api.logList(it, request.request) }) {
                    is ApiResult.Ok -> r.value
                    else -> {
                        failed = errorOf(r)
                        break
                    }
                }
                val page = request.openList(node, statement)
                if (index == 0) nowMs = page.timeMs
                val found = mutableMapOf<String, String?>()
                for (chunk in page.names.chunked(EVENT_PAGE)) {
                    when (val r = sessions.authorized { api.logRecords(it, LogFamily.EVENT, chunk) }) {
                        is ApiResult.Ok -> found += r.value
                        else -> failed = errorOf(r)
                    }
                    if (failed != null) break
                }
                if (failed != null) break
                names += page.names
                bodies += found
                if (page.complete) {
                    complete = true
                    break
                }
                after = page.scanned
            }
            // 한 쪽도 못 읽었으면 보여 줄 것이 없다.
            if (failed != null && names.isEmpty()) return@withReadyKeys failed
            val log = AccessLog(keys)
            val entries = log.entries(names, bodies)
            // 최신부터 읽으므로 7일보다 오래된 이름까지 왔으면 그 기간은 다 읽은 것이다.
            val coversWeek = complete || names.any { name -> log.readEvent(name)?.let { it.timeMs < nowMs - WEEK_MS } == true }
            report = AccessReport(
                setting,
                log.usage(names, bodies, nowMs, coversWeek),
                (entries.entries + log.settingChanges(settings.names)).sortedByDescending { it.timeMs },
                entries.missing,
                entries.unverified,
                !complete,
                overview.items,
            )
            null
        }
        return report?.let { VaultResult.Ok(it) } ?: VaultResult.Failed(error ?: VaultError.Failed)
    }

    /**
     * 백그라운드에서 깨어났을 때: 켜 둔 접근만 유지 기간을 다시 시작한다. 새로 켜거나 화면을 띄우지 않는다.
     */
    suspend fun onBackground() {
        if (userId() == null || pendingStore.pending != null || now() - keptAt < BACKGROUND_GAP_MS) return
        withReadyKeys { keys, userId, overview ->
            commands.withLock {
                val node = node(overview) ?: return@withLock VaultError.Failed
                when (val current = currentSetting(keys, node)) {
                    is VaultResult.Failed -> current.error
                    is VaultResult.Ok -> if (current.value?.on != true) null
                    else send(keys, userId, node, Command.Renew).let { if (it is VaultResult.Failed) it.error else null.also { keptAt = now() } }
                }
            }
        }
    }

    private var keptAt = 0L

    private val _logSettingsOpen = MutableStateFlow(false)

    /** 접근 기록의 「설정」 시트. 여는 버튼은 화면 머리에 있다. */
    val logSettingsOpen: StateFlow<Boolean> = _logSettingsOpen

    fun showLogSettings(open: Boolean) {
        _logSettingsOpen.value = open
    }

    /** 접근 카드의 「접근 켜기」. */
    suspend fun approveAccess(requestId: String): VaultError? {
        turnOn()?.let { return it }
        return answer { api.completeAccess(it, requestId) }
    }

    /** 로그인 카드의 「금고에 저장」. */
    suspend fun saveLogin(requestId: String, site: String, username: String, password: String): VaultError? {
        val stored = storedSite(site)
        if (username.isBlank() || username.length > 320 || !VaultValues.isStoredValue(password) || !VaultValues.isHost(stored)) return VaultError.Invalid
        return withReadyKeys { keys, userId, overview ->
            // 서버는 사이트·아이디가 같은 항목을 덮는다. 보내지 않은 2단계 키는 지워지므로 이어 싣는다.
            val old = overview.items.firstOrNull { it.kind == "login" && it.site == stored && it.username == username.trim() }
            val record = sealPassword(keys, userId, password, old?.let { nameOf(keys, it.record) } ?: randomName("LOGIN_"), stored)
            val item = SaveItemRequest(
                kind = "login",
                record = record,
                totpRecord = old?.totpRecord,
                bind = Bind.item(keys, userId, listOfNotNull(record.id, old?.totpRecord?.id), listOf(stored), false),
                site = stored,
                username = username.trim(),
            )
            answer { api.complete(it, requestId, item) }.also { if (it == null || it == VaultError.NotApplied) _revision.value += 1 }
        }
    }

    /** 「연결된 앱 및 서비스」에서 바꾼다. 빈 비밀번호·2단계 키는 그대로 둔다. */
    suspend fun updateLogin(item: VaultItemView, username: String, password: String, totp: String): VaultError? {
        val site = item.site ?: return VaultError.Failed
        val key = totp.filterNot { it.isWhitespace() || it == '-' }.uppercase()
        if (username.isBlank() || username.length > 320) return VaultError.Invalid
        if (password.isNotEmpty() && !VaultValues.isStoredValue(password)) return VaultError.Invalid
        if (key.isNotEmpty() && !TOTP_KEY.matches(key)) return VaultError.Invalid
        return withReadyKeys { keys, userId, _ ->
            val record = if (password.isEmpty()) {
                item.record
            } else {
                sealPassword(keys, userId, password, nameOf(keys, item.record) ?: randomName("LOGIN_"), site)
            }
            val totpRecord = if (key.isEmpty()) item.totpRecord else {
                val plaintext = VaultValues.valuePlaintext(key)
                try {
                    Records.seal(keys, userId, RecordKind.VAULT_TOTP, plaintext)
                } finally {
                    plaintext.fill(0)
                }
            }
            val next = SaveItemRequest(
                kind = "login",
                record = record,
                totpRecord = totpRecord,
                bind = Bind.item(keys, userId, listOfNotNull(record.id, totpRecord?.id), listOf(site), false),
                site = site,
                username = username.trim(),
            )
            call { api.updateItem(it, item.id, next) }.also { if (it == null) _revision.value += 1 }
        }
    }

    private fun thisMonth() = Instant.fromEpochMilliseconds(now()).toLocalDateTime(TimeZone.currentSystemDefault()).let { YearMonth(it.year, it.month) }

    fun cardProblems(card: CardInput): Map<CardField, CardProblem> = cardProblems(card, thisMonth())

    fun isExpired(expiry: String): Boolean = cardExpired(expiry, thisMonth())

    /** 「결제 수단」 카드([requestId])와 「카드 추가」. 번호·CVC 만 암호문에 넣고 끝 네 자리·유효기간·명의자·우편번호는 서버가 평문으로 갖는다. */
    suspend fun saveCard(requestId: String?, card: CardInput): VaultError? {
        val number = card.number.filterNot { it == ' ' || it == '-' }
        val expiry = cardExpiry(card.expiry)
        val holder = card.holder.trim()
        if (expiry == null || cardProblems(card).isNotEmpty()) return VaultError.Invalid
        return withReadyKeys { keys, userId, overview ->
            if (hasCard(keys, overview, number, expiry)) return@withReadyKeys VaultError.CardExists
            val plaintext = VaultValues.cardPlaintext(number, card.cvc)
            val record = try {
                Records.seal(keys, userId, RecordKind.VAULT_CARD, plaintext)
            } finally {
                plaintext.fill(0)
            }
            save(requestId, SaveItemRequest(kind = "card", record = record, card = CardPublic(number.takeLast(4), expiry, holder, card.zip.trim().ifEmpty { null })))
        }
    }

    /** 끝 네 자리와 유효기간이 같은 카드만 이 기기에서 풀어 번호를 맞춰 본다. 값은 밖으로 나가지 않는다. 못 푸는 기록은 다른 카드로 본다. */
    private fun hasCard(keys: AccountKeys, overview: VaultOverview, number: String, expiry: String): Boolean =
        overview.items.any { item ->
            item.kind == "card" && item.card?.last4 == number.takeLast(4) && item.card.exp == expiry && runCatching {
                val plaintext = Records.open(keys, item.record)
                try {
                    Json.parseToJsonElement(plaintext.decodeToString()).jsonObject["number"]?.jsonPrimitive?.content == number
                } finally {
                    plaintext.fill(0)
                }
            }.getOrDefault(false)
        }

    /** 비밀 정보 카드의 「저장」([requestId])과 「비밀 정보 추가」. [sites] 가 비면 「특정 사이트에서만 사용」을 끈 것이다. */
    suspend fun saveSecret(requestId: String?, label: String, value: String, sites: List<String>, allowPlain: Boolean): VaultError? {
        val name = label.trim()
        if (name.isEmpty() || name.length > 80 || !VaultValues.isStoredValue(value) || !validSites(sites)) return VaultError.Invalid
        return withReadyKeys { keys, userId, _ ->
            val make = { secretItem(keys, userId, name, randomName("SECRET_"), value, sites, allowPlain) }
            if (requestId != null) save(requestId, make()) else add(listOf(userId, "secret", name, value, allowPlain.toString()) + sites, make)
        }
    }

    /** 「개인 정보 추가」: 주소·전화처럼 피클이 일에 필요할 때 읽는 값. 사이트를 정하지 않는다. */
    suspend fun saveInfo(label: String, value: String): VaultError? {
        val name = label.trim()
        if (name.isEmpty() || name.length > 80 || !VaultValues.isStoredValue(value)) return VaultError.Invalid
        return withReadyKeys { keys, userId, _ ->
            add(listOf(userId, "info", name, value)) {
                val item = secretItem(keys, userId, name, randomName("SECRET_"), value, emptyList(), false)
                SaveItemRequest(kind = "info", record = item.record, bind = item.bind, label = name)
            }
        }
    }

    /** 쓰이는 곳·일반 입력칸 허용을 바꾼다. 장소는 암호문 안에 있으므로 앱이 풀어 다시 만든다. */
    suspend fun updateSecret(item: VaultItemView, sites: List<String>, allowPlain: Boolean): VaultError? {
        val label = item.label ?: return VaultError.Failed
        if (!validSites(sites)) return VaultError.Invalid
        return withReadyKeys { keys, userId, _ ->
            val plaintext = Records.open(keys, item.record)
            val old = try {
                VaultValues.readNamedSecret(plaintext)
            } finally {
                plaintext.fill(0)
            }
            val next = secretItem(keys, userId, label, old.name, old.value, sites, allowPlain)
            call { api.updateItem(it, item.id, next) }.also { if (it == null) _revision.value += 1 }
        }
    }

    /** 「보기」: 기록을 이 기기에서 푼다. 값은 화면에만 있다. */
    suspend fun reveal(item: VaultItemView): VaultResult<String> {
        var value: String? = null
        val error = withReadyKeys { keys, _, _ ->
            val plaintext = Records.open(keys, item.record)
            try {
                value = VaultValues.readNamedSecret(plaintext).value
            } finally {
                plaintext.fill(0)
            }
            null
        }
        return value?.let { VaultResult.Ok(it) } ?: VaultResult.Failed(error ?: VaultError.Failed)
    }

    /**
     * 인증번호의 「확인」과 「맡기기」(명세 §5): 접근을 늘린 뒤 노드 메모리에 맡기고(`deposit`) id 만 api 에 답한다.
     * 접근이 꺼져 있으면 아무것도 맡기지 않고 [VaultError.AccessOff]. [site] 가 `null` 이면 사이트를 정하지 않는다.
     */
    suspend fun handOver(requestId: String, site: String?, value: String, typedInChat: Boolean = false): VaultError? {
        val stored = site?.let(::storedSite)
        if (!VaultValues.isOneTimeValue(value) || stored != null && !VaultValues.isHost(stored)) return VaultError.Invalid
        return withReadyKeys { keys, userId, overview ->
            val id = B64u.encode(randomBytes(16))
            val deposited = commands.withLock {
                val node = node(overview) ?: return@withLock VaultError.Failed
                val current = when (val r = currentSetting(keys, node)) {
                    is VaultResult.Ok -> r.value
                    is VaultResult.Failed -> return@withLock r.error
                }
                if (current == null) {
                    change(keys, userId, node, null, ::firstSet)?.let { return@withLock it }
                } else {
                    if (!current.on) return@withLock VaultError.AccessOff
                    when (val r = send(keys, userId, node, Command.Renew)) {
                        is VaultResult.Failed -> return@withLock r.error
                        is VaultResult.Ok -> if (!r.value.ok) return@withLock VaultError.AccessOff
                    }
                }
                val deposit = Command.Deposit(id, randomName("ONCE_"), stored?.let { Sites.Places(listOf(it)) } ?: Sites.Everywhere, value)
                when (val r = send(keys, userId, node, deposit)) {
                    is VaultResult.Failed -> r.error
                    is VaultResult.Ok -> if (r.value.ok) null else VaultError.Failed
                }
            }
            deposited ?: answer { api.completeOneTime(it, requestId, id, typedInChat) }
        }
    }

    /** 「이곳에 넣기」: 카드에 보인 호스트 문자열 그대로 서명한다(명세 §5 「확인의 증거」). */
    suspend fun confirmCardSite(requestId: String, recordId: String, chain: List<String>): VaultError? {
        if (chain.isEmpty() || !chain.all(VaultValues::isHost)) return VaultError.Failed
        return withReadyKeys { keys, userId, _ ->
            val bind = Bind.cardSite(keys, userId, recordId, chain)
            answer { api.completeCardSite(it, requestId, bind) }
        }
    }

    /** 사이트를 정하지 않은 비밀 값을 처음 넣는 곳의 「이곳에 넣기」(21 §9). */
    suspend fun confirmItemSite(requestId: String, recordId: String, chain: List<String>): VaultError? {
        if (chain.isEmpty() || !chain.all(VaultValues::isHost)) return VaultError.Failed
        return withReadyKeys { keys, userId, _ ->
            val bind = Bind.itemSite(keys, userId, recordId, chain)
            answer { api.completeCardSite(it, requestId, bind) }
        }
    }

    suspend fun deleteItem(id: String): VaultError? = call { api.deleteItem(it, id) }.also { if (it == null) _revision.value += 1 }

    /** 닫기(`closed`)와 「모르겠어요」(`forgot`). [what] 은 모르는 것이 아이디일 때 `username`. */
    suspend fun dismiss(requestId: String, reason: String = "closed", what: String? = null): VaultError? = answer { api.dismiss(it, requestId, reason, what) }

    /** 외부 간편결제. 서버에 구현이 없거나 못 물으면 null 이고 화면에 줄이 없다. */
    suspend fun wallet(): WalletView? = (sessions.authorized { api.wallet(it) } as? ApiResult.Ok)?.value

    /** 연결을 시작한다. 실패하면 null. */
    suspend fun connectWallet(): WalletConnect? = (sessions.authorized { api.connectWallet(it) } as? ApiResult.Ok)?.value

    /** 서버가 「아이디를 모르겠어요」를 받는가. 못 물으면 아니다. */
    suspend fun canForgetUsername(): Boolean = (sessions.authorized { api.features(it) } as? ApiResult.Ok)?.value?.vaultForgotId == true

    private suspend fun save(requestId: String?, item: SaveItemRequest): VaultError? {
        val error = if (requestId == null) call { api.createItem(it, item) } else answer { api.complete(it, requestId, item) }
        if (error == null || error == VaultError.NotApplied) _revision.value += 1
        return error
    }

    /** 저장했다는 답을 받지 못한 「더하기」. 열쇠는 내용의 해시다. */
    private val unanswered = mutableMapOf<String, SaveItemRequest>()

    /** 같은 내용을 다시 누르면 같은 기록을 보내 하나만 남는다. */
    private suspend fun add(content: List<String>, make: () -> SaveItemRequest): VaultError? {
        val key = B64u.encode(sha256(content.joinToString("\u0000").encodeToByteArray()))
        val item = unanswered.getOrPut(key, make)
        return save(null, item).also { if (it == null) unanswered.remove(key) }
    }

    private fun validSites(sites: List<String>) =
        sites.size <= 8 && sites.distinct().size == sites.size && sites.all { VaultValues.isHost(it) }

    private fun secretItem(keys: AccountKeys, userId: String, label: String, name: String, value: String, sites: List<String>, allowPlain: Boolean): SaveItemRequest {
        val plaintext = VaultValues.secretPlaintext(value, name, if (sites.isEmpty()) Sites.Everywhere else Sites.Places(sites))
        val record = try {
            Records.seal(keys, userId, RecordKind.VAULT_SECRET, plaintext)
        } finally {
            plaintext.fill(0)
        }
        return SaveItemRequest(
            kind = "secret",
            record = record,
            bind = Bind.item(keys, userId, listOf(record.id), sites, allowPlain),
            label = label,
            sites = sites,
            allowPlain = allowPlain,
        )
    }

    internal fun userId(): String? = sessions.current()?.userId

    internal fun loadKeys(userId: String): AccountKeys? {
        val master = keys.load(userId) ?: return null
        return try {
            AccountKeys.derive(master)
        } finally {
            master.fill(0)
        }
    }

    /** 서버의 키와 같은 기기 키가 있을 때만 [block] 을 부른다. */
    private suspend fun withReadyKeys(block: suspend (AccountKeys, String, VaultOverview) -> VaultError?): VaultError? {
        val status = when (val r = status()) {
            is VaultResult.Ok -> r.value
            is VaultResult.Failed -> return r.error
        }
        if (status.key != KeyState.Ready) return VaultError.NoKey
        val userId = userId() ?: return VaultError.Failed
        return withContext(io) {
            try {
                val derived = loadKeys(userId) ?: return@withContext VaultError.NoKey
                derived.use { block(it, userId, status.overview) }
            } catch (_: VaultCryptoException) {
                VaultError.Failed
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (_: Exception) {
                VaultError.Device
            }
        }
    }

    private suspend fun node(overview: VaultOverview): VerifiedNode? {
        val info = overview.nodes.firstOrNull() ?: (sessions.authorized { api.nodes(it) } as? ApiResult.Ok)?.value?.firstOrNull() ?: return null
        return try {
            verifier.verify(info)
        } catch (_: VaultCryptoException) {
            null
        }
    }

    /** 설정 목록을 끝까지 읽어 지금 설정을 정한다. 기록이 없으면 `Ok(null)`. */
    private suspend fun currentSetting(keys: AccountKeys, node: VerifiedNode): VaultResult<Setting?> = when (val r = readSettings(keys, node)) {
        is VaultResult.Ok -> VaultResult.Ok(r.value?.setting)
        is VaultResult.Failed -> r
    }

    private suspend fun readSettings(keys: AccountKeys, node: VerifiedNode): VaultResult<CurrentSetting?> = when (val r = listSettings(keys, node)) {
        is VaultResult.Ok -> VaultResult.Ok(AccessLog(keys).currentSetting(r.value.names, r.value.nowMs))
        is VaultResult.Failed -> r
    }

    /** 설정 기록의 이름 전부와 마지막 목록의 노드 시각. */
    private class SettingNames(val names: List<String>, val nowMs: Long)

    private suspend fun listSettings(keys: AccountKeys, node: VerifiedNode): VaultResult<SettingNames> {
        val names = mutableListOf<String>()
        var after = ""
        repeat(MAX_LIST_PAGES) {
            val request = ListRequests.sign(keys, LogFamily.SETTING, after = after)
            val statement = when (val r = sessions.authorized { api.logList(it, request.request) }) {
                is ApiResult.Ok -> r.value
                else -> return VaultResult.Failed(errorOf(r))
            }
            val page = request.openList(node, statement)
            names += page.names
            if (page.complete) return VaultResult.Ok(SettingNames(names, page.timeMs))
            after = page.scanned
        }
        return VaultResult.Failed(VaultError.Failed)
    }

    /**
     * `set`·`off`. `setting_changed` 면 다시 읽고 한 번 더 한다. [command] 가 null 이면 보내지 않고,
     * 지금 설정이 켜져 있지 않으면 [VaultError.AccessOff] 다.
     */
    private suspend fun change(keys: AccountKeys, userId: String, node: VerifiedNode, seen: Setting?, command: (Setting?) -> Command?): VaultError? {
        var current = seen
        repeat(2) { attempt ->
            val next = command(current) ?: return if (current?.on == true) null else VaultError.AccessOff
            val reply = when (val r = send(keys, userId, node, next)) {
                is VaultResult.Ok -> r.value
                is VaultResult.Failed -> return r.error
            }
            if (reply.ok) return null
            if (reply.code != "setting_changed" || attempt > 0) return VaultError.Failed
            current = when (val r = currentSetting(keys, node)) {
                is VaultResult.Ok -> r.value
                is VaultResult.Failed -> return r.error
            }
        }
        return VaultError.Failed
    }

    /** 명령마다 `challenge` 를 새로 받고 답의 노드 서명·nonce 를 확인한다. */
    private suspend fun send(keys: AccountKeys, userId: String, node: VerifiedNode, command: Command): VaultResult<Reply> {
        val challenge = when (val r = sessions.authorized { api.nodeChallenge(it, node.id) }) {
            is ApiResult.Ok -> r.value
            else -> return VaultResult.Failed(errorOf(r))
        }
        val sent = Commands.seal(keys, node, userId, challenge, command)
        return when (val r = sessions.authorized { api.command(it, node.id, sent.envelope) }) {
            is ApiResult.Ok -> VaultResult.Ok(sent.openReply(r.value))
            else -> VaultResult.Failed(errorOf(r))
        }
    }

    private fun sealPassword(keys: AccountKeys, userId: String, password: String, name: String, site: String): VaultRecord {
        val plaintext = VaultValues.secretPlaintext(password, name, Sites.Places(listOf(site)))
        return try {
            Records.seal(keys, userId, RecordKind.VAULT_SECRET, plaintext)
        } finally {
            plaintext.fill(0)
        }
    }

    private fun nameOf(keys: AccountKeys, record: VaultRecord): String? = try {
        val plaintext = Records.open(keys, record)
        try {
            VaultValues.readNamedSecret(plaintext).name
        } finally {
            plaintext.fill(0)
        }
    } catch (_: VaultCryptoException) {
        null
    }

    private suspend fun <T> call(request: suspend (String) -> ApiResult<T>): VaultError? {
        val result = sessions.authorized(request)
        return if (result is ApiResult.Ok) null else errorOf(result)
    }

    /** 입력 카드의 답. 채팅 말이 먼저 닫았으면 [VaultError.NotApplied]. */
    private suspend fun answer(request: suspend (String) -> ApiResult<Boolean>): VaultError? {
        val result = sessions.authorized(request)
        return if (result !is ApiResult.Ok) errorOf(result) else if (result.value) null else VaultError.NotApplied
    }

    internal fun errorOf(result: ApiResult<*>): VaultError = when {
        result is ApiResult.NetworkError -> VaultError.Network
        result is ApiResult.Failure && result.error?.code == "reauth_required" -> VaultError.Reauth
        result is ApiResult.Failure && result.error?.code in listOf("key_mismatch", "key_required") -> VaultError.NoKey
        else -> VaultError.Failed
    }

    private companion object {
        const val DEFAULT_DAYS = 30
        const val MAX_LIST_PAGES = 100
        const val BACKGROUND_GAP_MS = 3_600_000L
        const val MAX_EVENT_PAGES = 20
        const val EVENT_PAGE = 100
        const val WEEK_MS = 7 * 86_400_000L
        const val NAME_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
        val TOTP_KEY = Regex("[A-Z2-7]{16,128}=*")

        /** 글자 수의 배수를 넘는 바이트는 버려 글자가 고르게 나오게 한다. */
        fun randomName(prefix: String): String {
            val limit = 256 - 256 % NAME_CHARS.length
            val name = StringBuilder()
            while (name.length < 8) {
                randomBytes(16).map { it.toInt() and 0xff }.filter { it < limit }.take(8 - name.length)
                    .forEach { name.append(NAME_CHARS[it % NAME_CHARS.length]) }
            }
            return prefix + name
        }
    }
}
