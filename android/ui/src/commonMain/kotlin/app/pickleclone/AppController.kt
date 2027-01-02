package app.pickleclone

import app.pickleclone.ui.Incoming
import app.pickleclone.protocol.PHONE_LOCATION
import app.pickleclone.protocol.AccountSecurity
import app.pickleclone.protocol.QuietHours
import app.pickleclone.protocol.DeepLink
import app.pickleclone.protocol.OtherBuild
import app.pickleclone.designsystem.pickleLookPng
import app.pickleclone.protocol.PickleLook
import app.pickleclone.protocol.WireJson
import app.pickleclone.protocol.features
import app.pickleclone.protocol.setPickleLook
import app.pickleclone.ui.widget.WidgetOpen
import app.pickleclone.ui.widget.WidgetPin
import app.pickleclone.ui.widget.WidgetRequests
import app.pickleclone.ui.widget.WidgetSnapshot
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.serialization.builtins.nullable
import kotlinx.coroutines.CoroutineScope
import kotlinx.datetime.LocalDate
import kotlinx.datetime.TimeZone
import kotlinx.datetime.todayIn
import kotlin.time.Clock
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import app.pickleclone.live.Takeovers
import app.pickleclone.protocol.ReportRequest
import app.pickleclone.protocol.AccountPatch
import app.pickleclone.protocol.saveAccount
import app.pickleclone.protocol.ACCOUNT_DELETED
import app.pickleclone.protocol.ACCOUNT_SUSPENDED
import app.pickleclone.protocol.AccountSuspension
import app.pickleclone.protocol.ACCOUNT_DELETING
import app.pickleclone.protocol.AccountDeletionPreview
import app.pickleclone.protocol.accountDeletion
import app.pickleclone.protocol.deleteAccount
import app.pickleclone.ui.SignInReturn
import app.pickleclone.ui.AccountSave
import app.pickleclone.ui.AccountValues
import app.pickleclone.ui.deviceRegion
import app.pickleclone.protocol.PasswordRequest
import app.pickleclone.protocol.PhoneLoginCodeRequest
import app.pickleclone.protocol.PhoneLoginRequest
import app.pickleclone.protocol.PasswordResponse
import app.pickleclone.protocol.passkeyLoginOptions
import app.pickleclone.protocol.passkeyLogin
import app.pickleclone.protocol.mfaSignIn
import app.pickleclone.protocol.mfaAsk
import app.pickleclone.protocol.MfaRequest
import app.pickleclone.protocol.MfaChallenge
import app.pickleclone.protocol.RedeemResponse
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ProfileEdit
import app.pickleclone.protocol.WaitlistRequest
import app.pickleclone.protocol.myProfile
import app.pickleclone.protocol.saveProfile
import app.pickleclone.protocol.setPickleVoice
import app.pickleclone.protocol.AppVerifier
import app.pickleclone.protocol.ApiDictationServer
import app.pickleclone.protocol.ArchiveEngine
import app.pickleclone.protocol.AttachmentLibrary
import app.pickleclone.protocol.LinkPreviews
import app.pickleclone.protocol.AttachmentTray
import app.pickleclone.ui.AttachmentUi
import app.pickleclone.protocol.BundleStore
import app.pickleclone.protocol.StoreArchiveCache
import app.pickleclone.protocol.AuthLink
import app.pickleclone.protocol.AuthLinkResult
import app.pickleclone.protocol.ChatEngine
import app.pickleclone.protocol.DeviceRequests
import app.pickleclone.protocol.calendarTasks
import app.pickleclone.protocol.PhoneAppTime
import app.pickleclone.protocol.phoneDataTasks
import app.pickleclone.ui.proactive.PhoneDataPlatform
import app.pickleclone.ui.proactive.PhoneDataUi
import app.pickleclone.ui.proactive.PhoneCalendarPlatform
import app.pickleclone.protocol.ChatEvent
import app.pickleclone.protocol.ConnectFlow
import app.pickleclone.protocol.ContactLink
import app.pickleclone.protocol.ProfileLink
import app.pickleclone.protocol.JoinLink
import app.pickleclone.protocol.Device
import app.pickleclone.protocol.DictationServer
import app.pickleclone.protocol.LoggedInDevice
import app.pickleclone.protocol.MeResponse
import app.pickleclone.protocol.OnboardingStep
import app.pickleclone.protocol.PeerTalk
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.RedeemRequest
import app.pickleclone.protocol.ServerPeerTalk
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.SessionStore

data class InstallInfo(val deviceId: String, val model: String, val appVersion: String, val appBuild: String)

sealed interface Effect {
    /** Custom Tabs 로 연다. */
    data class OpenUrl(val url: String) : Effect
}

private const val REPORT_FILES_MAX = 5

/** 초대 코드 → 로그인 → 세션 저장까지의 흐름. 안드로이드에 기대지 않아 JVM 에서 시험한다. */
class AppController(
    private val api: PickleApi,
    private val sessions: SessionManager,
    private val store: SessionStore,
    private val install: InstallInfo,
    private val serverBaseUrl: String,
    private val scope: CoroutineScope,
    private val newVerifier: () -> String = AppVerifier::newVerifier,
    /** 세팅 이후(채팅) 실시간 연결. 세팅 중 화면은 이 연결의 `hello`·`pickle.ready` 로 끝난 것을 안다. */
    val chat: ChatEngine,
    /** 보관함 목록·md 보기. `artifact.created` 가 오면 목록 맨 위에 붙는다. */
    val archive: ArchiveEngine = ArchiveEngine(api, sessions, scope, StoreArchiveCache(store)),
    val bundles: BundleStore = BundleStore(api, store),
    /** 보낸 첨부 다시 읽기와, 입력칸에 올리는 중인 것. */
    val attachmentLibrary: AttachmentLibrary = AttachmentLibrary(api, sessions),
    val linkPreviews: LinkPreviews = LinkPreviews(api, sessions),
    val attachments: AttachmentTray = AttachmentTray(api, sessions, scope, attachmentLibrary),
    /** 브라우저 직접 조작. live 주소가 없으면 카드의 「직접 하기」가 열리지 않는다. */
    val takeovers: Takeovers = Takeovers(api, sessions, scope, liveUrl = ""),
    /** 이 기기의 FCM 토큰. FCM 이 꺼진 빌드(google-services.json 없음)는 null. */
    private val pushToken: suspend () -> String? = { null },
    /** 「작업 진행」 알림 채널이 켜져 있는가. 토큰과 함께 서버에 알린다. */
    private val taskProgress: () -> Boolean = { false },
    /** 휴대폰 캘린더. 서버가 시키는 읽기·쓰기를 한다. */
    val phoneCalendar: PhoneCalendarPlatform? = null,
    private val now: () -> Long = { Clock.System.now().toEpochMilliseconds() },
    /** 휴대폰 데이터와 알람. 서버가 시키는 읽기와 알람을 한다. */
    phoneData: PhoneDataPlatform? = null,
    /** 세팅 화면을 남은 만큼만 더 보일 때 쓴다(시험은 바꿔 끼운다). */
    private val pause: suspend (Long) -> Unit = { kotlinx.coroutines.delay(it) },
    /** 위젯이 읽는 사본을 쓰는 곳. 위젯이 없는 빌드는 null. */
    private val widget: WidgetSnapshot? = null,
    val widgetPin: WidgetPin? = null,
    private val renderLook: (PickleLook) -> ByteArray = { pickleLookPng(it) },
    /** 기기의 나라. 가입을 받는 지역인지 본다(시험은 바꿔 끼운다). */
    private val region: () -> String? = { deviceRegion() },
    /** 다른 빌드의 링크를 가려낸다. */
    private val otherBuild: OtherBuild? = null,
) {
    val appVersion: String get() = install.appVersion
    val appBuild: String get() = install.appBuild

    val phoneDataUi: PhoneDataUi? = phoneData?.let { PhoneDataUi(it, PhoneAppTime(it, now)) }

    private val _updateRequired = MutableStateFlow<UpdateRequired?>(null)
    val updateRequired: StateFlow<UpdateRequired?> = _updateRequired

    /** 켤 때 한 번 묻는다. 못 받으면 막지 않는다. */
    suspend fun checkVersion(platform: String) {
        val policy = (api.appVersion(platform) as? ApiResult.Ok)?.value ?: return
        val minimum = policy.minVersion ?: return
        if (versionBelow(appVersion, minimum)) _updateRequired.value = UpdateRequired(policy.updateUrl)
    }

    private val _suspension = MutableStateFlow<AccountSuspension?>(null)

    /** 정지된 계정이면 그 까닭. 화면 전체를 대신한다. */
    val suspension: StateFlow<AccountSuspension?> = _suspension

    /** 정지 상태를 읽는다. 정지가 풀렸으면 서버의 현재 단계로 다시 들어간다. 못 받으면 그대로 둔다. */
    suspend fun checkSuspension() {
        if (sessions.current() == null) return
        val state = (sessions.authorized { api.suspension(it) } as? ApiResult.Ok)?.value ?: return
        val was = _suspension.value
        _suspension.value = state.takeIf { it.suspended }
        if (was != null && !state.suspended) enterSignedIn()
    }

    /** 세팅 화면에 들어온 시각. 세팅이 일찍 끝나도 이 화면을 [SETTING_MIN_MS] 는 보인다. */
    private var settingSince: Long? = null

    private var pickleName: String? = null

    private val _look = MutableStateFlow(store.pickleLookCache()?.let { runCatching { WireJson.decodeFromString(PickleLook.serializer(), it) }.getOrNull() })

    /** 내 피클의 모습. 마지막에 안 값을 기기에 두어 켜자마자 그 모습이다. */
    val look: StateFlow<PickleLook?> = _look

    val widgetRequests = WidgetRequests()

    private val _incoming = MutableStateFlow<Incoming?>(null)

    /** 화면이 한 번 쓰고 [consumed] 로 비운다. */
    val incoming: StateFlow<Incoming?> = _incoming.asStateFlow()

    /** 로그인해 있지 않으면 버린다. */
    fun receive(incoming: Incoming) {
        val current = _screen.value
        if (current is Screen.Chat || current == Screen.Loading || current == Screen.Offline) _incoming.value = incoming
    }

    fun consumed(incoming: Incoming) {
        _incoming.compareAndSet(incoming, null)
    }

    private fun applyLook(look: PickleLook?) {
        store.setPickleLookCache(look?.let { WireJson.encodeToString(PickleLook.serializer(), it) })
        _look.value = look
    }

    /** 서버에 모습 편집이 있는가. */
    suspend fun lookEnabled(): Boolean = (sessions.authorized { api.features(it) } as? ApiResult.Ok)?.value?.pickleLook == true

    suspend fun saveLook(look: PickleLook?): Boolean {
        val saved = sessions.authorized { api.setPickleLook(it, look) } is ApiResult.Ok
        if (saved) applyLook(look)
        return saved
    }

    /** 위젯에서 눌렀다. 로그인·온보딩 중이면 버린다. */
    fun openFromWidget(open: WidgetOpen) {
        val current = _screen.value
        if (current is Screen.Chat || current == Screen.Loading || current == Screen.Offline) widgetRequests.put(open)
    }

    /** 이 서버가 계정 삭제를 켰다(가입 중 화면의 「계정 지우기」). */
    var canDeleteAccount = false
        private set

    /** 삭제를 보냈는데 응답을 못 받은 사용자. */
    private var deletingUser: String? = null

    /** 피클끼리 대화 화면·카드가 쓰는 서버. */
    val peerTalk: PeerTalk = ServerPeerTalk(api, sessions, chat)

    val dictationServer: DictationServer = ApiDictationServer(api, sessions)

    /** 연결·예약·기억·둘러보기 화면이 쓰는 서버. */
    val proactive = ProactiveServer(api, sessions, chat.proactive, ConnectFlow(api, sessions, store, serverBaseUrl, newVerifier))

    private val _screen = MutableStateFlow<Screen>(Screen.Loading)
    val screen: StateFlow<Screen> = _screen

    private val _loginWays = MutableStateFlow<LoginWays>(LoginWays.Default)
    val loginWays: StateFlow<LoginWays> = _loginWays

    private val _effects = Channel<Effect>(Channel.BUFFERED)
    val effects = _effects.receiveAsFlow()

    private val _chatRequests = MutableStateFlow(0)

    /** 알림을 눌러 들어올 때마다 1씩 커진다. 채팅 화면이 보고 채팅 탭으로 돌아간다. */
    val chatRequests: StateFlow<Int> = _chatRequests

    private val _focusCard = MutableStateFlow<String?>(null)

    /** 알림에서 가야 할 카드. 채팅 화면이 그 말풍선으로 옮긴 뒤 [cardFocused] 로 비운다. */
    val focusCard: StateFlow<String?> = _focusCard

    private val _pendingContact = MutableStateFlow(store.pendingContact())

    /** 링크로 받은 피클 ID. 채팅에 들어와 있으면 연락처 탭이 「추가 확인」을 띄우고 [contactLinkShown] 으로 비운다. */
    val pendingContact: StateFlow<String?> = _pendingContact

    /** 프로필 링크로 열 남의 프로필(공개 값). 가입 전에 받았으면 대화 화면에 오면 뜬다. */
    private val _otherBuildLink = MutableStateFlow<OtherBuild?>(null)

    /** 다른 빌드의 링크를 열었다: 그렇다고 알린다. */
    val otherBuildLink: StateFlow<OtherBuild?> = _otherBuildLink

    fun closeOtherBuildLink() {
        _otherBuildLink.value = null
    }

    private val _openProfile = MutableStateFlow<String?>(null)
    val openProfile: StateFlow<String?> = _openProfile

    fun closeProfile() {
        _openProfile.value = null
    }

    /** 친구 알림을 눌렀다: 연락처 목록을 연다. 빈 ID 는 「추가 확인」 없이 목록이다. 기다리는 추가 링크는 덮지 않는다. */
    fun showContacts() {
        if (_pendingContact.value == null) _pendingContact.value = ""
    }

    fun contactLinkShown() {
        setPendingContact(null)
    }

    private fun setPendingContact(contactId: String?) {
        store.setPendingContact(contactId)
        _pendingContact.value = contactId
    }

    fun showChat(cardId: String? = null) {
        _focusCard.value = cardId
        _chatRequests.value += 1
    }

    fun cardFocused() {
        _focusCard.value = null
    }

    /** 토큰과 진행 알림 채널 상태를 서버에 등록한다(로그인 상태일 때만). 토큰이 갱신됐으면 `token` 으로 부른다. 실패해도 앱은 계속 돈다. */
    suspend fun syncPushToken(token: String? = null) {
        if (sessions.current() == null) return
        val t = token ?: pushToken() ?: return
        sessions.authorized { api.registerPushToken(it, t, taskProgress()) }
    }

    /** 이 프로세스에서 앱 버전을 서버에 알렸는가. 덮어 깔면 프로세스가 새로 뜬다. */
    private var versionReported = false

    private suspend fun reportAppVersion() {
        if (versionReported) return
        versionReported = sessions.authorized { api.saveAppVersion(it, install.appVersion) } is ApiResult.Ok
    }

    init {
        scope.launch(start = CoroutineStart.UNDISPATCHED) { sessions.accountDeleted.collect { if (it) leaveDeleted() } }
        scope.launch(start = CoroutineStart.UNDISPATCHED) { chat.artifacts.collect { archive.onCreated(it) } }
        val tasks = phoneCalendar?.let { calendarTasks(it) }.orEmpty() + phoneDataUi?.let { phoneDataTasks(it.platform, it.appTime, api, sessions) }.orEmpty()
        val deviceRequests = DeviceRequests(api, sessions, store, scope, tasks)
        scope.launch(start = CoroutineStart.UNDISPATCHED) { chat.deviceRequests.collect(deviceRequests::handle) }
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            chat.deletedArtifacts.collect {
                archive.onDeleted(it)
                attachmentLibrary.forget(it)
            }
        }
        sessions.addOnCleared {
            _look.value = null
            widgetRequests.clear()
            _incoming.value = null
            widget?.clear()
            phoneDataUi?.let {
                it.platform.enabled = emptySet()
                it.appTime.clear()
            }
        }
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            chat.proactive.collect { ev ->
                if (ev.type != "pickle.look") return@collect
                val value = ev.payload["look"] ?: return@collect
                runCatching { WireJson.decodeFromJsonElement(PickleLook.serializer().nullable, value) }.onSuccess(::applyLook)
            }
        }
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            _screen.collect { if (it !is Screen.Chat && it != Screen.Loading && it != Screen.Offline) {
                widgetRequests.clear()
                _incoming.value = null
            } }
        }
        widget?.let { snapshot ->
            scope.launch(start = CoroutineStart.UNDISPATCHED) {
                combine(_screen, _look) { screen, look -> (screen as? Screen.Chat)?.let { it.pickleName.orEmpty() to look } }
                    .distinctUntilChanged()
                    // 지운 뒤에 남은 화면으로 다시 쓰지 않는다.
                    .collect { it?.takeIf { sessions.current() != null }?.let { (name, look) -> snapshot.write(name, look, look?.let(renderLook)) } }
            }
        }
        // 구독이 먼저 걸려야 첫 `hello` 를 놓치지 않는다.
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            chat.events.collect { ev ->
                when (ev) {
                    // 붙기 전에 끝났을 수도 있어 한 번 /v1/me 로 확인한다.
                    ChatEvent.Connected, ChatEvent.PickleReady -> {
                        if (ev == ChatEvent.Connected) scope.launch { reportAppVersion() }
                        if (_screen.value is Screen.Setting || _screen.value == Screen.Offline) enterSignedIn()
                    }
                    ChatEvent.SignedOut -> if (!sessions.accountDeleted.value) {
                        leaveSession()
                        _screen.value = if (sessions.current() == null) Screen.Invite() else Screen.Login(null, UiError.LoginFailed)
                    }
                }
            }
        }
    }

    /** 계정이 지워졌다. 저장한 것은 [SessionManager.markDeleted] 가 지웠고 여기서는 화면과 메모리를 비운다. */
    private fun leaveDeleted() {
        deletingUser = null
        _screen.value = Screen.Invite(deleted = true)
        leaveSession()
        signInReturn.clear()
    }

    /** 세션이 끝날 때 화면 쪽 메모리에 남은 것을 비운다. 로그아웃·세션 만료·계정 삭제가 모두 지난다. */
    private fun leaveSession() {
        chat.stop()
        takeovers.close()
        archive.clear()
        attachments.clear()
        attachmentLibrary.clear()
        linkPreviews.clear()
        _focusCard.value = null
        setPendingContact(null)
        accountLogin.clear()
        twoStep.clear()
        proactive.connect.clear()
        pickleName = null
        welcome = emptyList()
        inviterName = null
        _suspension.value = null
    }

    /** 서버가 계정 삭제를 켰는가. 못 받았으면 false. */
    suspend fun accountDeletionEnabled(): Boolean = (sessions.authorized { api.me(it) } as? ApiResult.Ok)?.value?.accountDeletion == true

    /** 지우기 전에 보일 것. 못 받으면 null — 인터넷이 없으면 삭제를 시작하지 않는다. */
    suspend fun deletionPreview(): AccountDeletionPreview? = (sessions.authorized { api.accountDeletion(it) } as? ApiResult.Ok)?.value

    /** 응답을 못 받으면 같은 요청을 다시 보낸다. 401 `account_deleted` 는 접수된 것이다. */
    suspend fun deleteAccount(pickleName: String?): DeleteOutcome {
        val userId = sessions.current()?.userId ?: return DeleteOutcome.Failed
        repeat(DELETE_TRIES) { attempt ->
            if (attempt > 0) pause(DELETE_RETRY_MS)
            when (val r = sessions.authorized { api.deleteAccount(it, pickleName) }) {
                is ApiResult.Ok -> return accepted(userId)
                is ApiResult.Failure -> return when (r.error?.code) {
                    ACCOUNT_DELETED -> accepted(userId)
                    "reauth_required" -> DeleteOutcome.Reauth
                    "pickle_name_mismatch" -> DeleteOutcome.NameMismatch
                    else -> DeleteOutcome.Failed
                }
                is ApiResult.NetworkError -> deletingUser = userId
            }
        }
        return DeleteOutcome.Failed
    }

    private fun accepted(userId: String): DeleteOutcome {
        if (!sessions.accountDeleted.value) sessions.markDeleted(userId)
        return DeleteOutcome.Accepted
    }

    /**
     * 화면이 (다시) 만들어질 때 부른다. 프로세스가 죽었다 복원되면 컨트롤러는 새로 만들어져 Loading 인 채라서,
     * 복원 여부와 상관없이 Loading 이면 시작한다. 링크는 새로 열린 경우에만 처리한다(회전으로 다시 만들어질 때 같은 링크를 또 쓰지 않게).
     */
    suspend fun open(link: String?, restored: Boolean) {
        if (!restored && link != null) onLink(link)
        if (_screen.value == Screen.Loading) start()
    }

    /** 앱을 열 때. 저장된 세션이 있으면 서버 단계에서 이어 가고, 없으면 초대 코드 화면(로그인한 적이 있으면 로그인 화면). */
    suspend fun start() {
        if (sessions.current() == null) {
            val invite = store.pendingInvite()
            _screen.value = if (invite == null && store.signedInBefore()) Screen.Login(inviteToken = null) else Screen.Invite(code = invite)
            return
        }
        _screen.value = Screen.Loading
        enterSignedIn()
    }

    private val _waitlisted = MutableStateFlow(store.waitlistToken() != null)

    /** 이 기기에서 대기 신청을 했다. */
    val waitlisted: StateFlow<Boolean> = _waitlisted

    /** 지금 지역에서 가입을 받는가. 서버가 가리지 않거나 지역을 모르면 받는다. */
    fun regionSupported(countries: List<String>): Boolean = countries.isEmpty() || (region()?.uppercase() ?: return true) in countries

    /** 「대기 신청」: 번호 인증 화면을 연다. */
    fun startWaitlist() {
        _screen.value = Screen.Phone(inviteToken = null, waitlist = true)
    }

    private fun setWaitlistToken(token: String?) {
        store.setWaitlistToken(token)
        _waitlisted.value = token != null
    }

    /** 「신청 취소」. 서버에서 지우지 못하면 신청됨으로 남는다. */
    suspend fun leaveWaitlist() {
        val token = store.waitlistToken() ?: return
        val r = api.leaveWaitlist(token)
        // 400 은 서버가 모르는 값이다: 남겨 둘 것이 없다.
        if (r is ApiResult.Ok || (r as? ApiResult.Failure)?.status == 400) setWaitlistToken(null)
        else _screen.value = Screen.Invite(error = UiError.Network)
    }

    /** 초대 코드를 낸 사람. 가입 흐름에서 연락처에 넣고 알린다. */
    private var inviter: String? = null
    private var inviterName: String? = null
    private var welcome: List<WelcomeStep> = emptyList()

    suspend fun submitInvite(code: String) {
        _screen.value = Screen.Invite(busy = true)
        _screen.value = when (val r = api.checkInvite(code.trim(), install.deviceId)) {
            is ApiResult.Ok -> {
                // 새로 가입하면 가입 흐름에서 추가한다. 이미 가입한 사람에게는 채팅에서 「추가 확인」으로 묻는다.
                inviter = r.value.inviterContactId
                inviter?.let(::setPendingContact)
                Screen.Login(inviteToken = r.value.inviteToken)
            }
            is ApiResult.Failure -> Screen.Invite(error = inviteError(r.error?.code))
            is ApiResult.NetworkError -> Screen.Invite(error = UiError.Network)
        }
    }

    /** 로그인 화면을 띄울 때 부른다. 한 번 읽은 답은 다시 못 읽어도 남긴다. */
    suspend fun loadLoginWays() {
        val read = when (val r = api.authMethods()) {
            is ApiResult.Ok -> LoginWays.of(r.value)
            is ApiResult.Failure -> if (r.status == 404) LoginWays.Default else LoginWays.Unreadable
            is ApiResult.NetworkError -> LoginWays.Unreadable
        }
        if (read != LoginWays.Unreadable || _loginWays.value !is LoginWays.Known) _loginWays.value = read
    }

    /** 「이미 가입했어요」: 코드 없이 로그인 화면으로. */
    fun haveAccount() {
        _screen.value = Screen.Login(inviteToken = null)
    }

    private fun device() = Device(install.deviceId, install.model, install.appVersion)

    /** 「나의 피클」 → 「로그인」. */
    val signInReturn = SignInReturn { sessions.current()?.userId }

    val twoStep by lazy { TwoStep(api, sessions) }

    val accountLogin by lazy { AccountLogin(api, sessions, store, serverBaseUrl, ::device) }

    private fun emailError(r: ApiResult<*>) = EmailError((r as? ApiResult.Failure)?.let { it.error?.message.orEmpty() })

    /** 이메일·비밀번호 로그인. 새 기기면 메일 코드 단계로 간다. */
    suspend fun passwordLogin(email: String, password: String) {
        val cur = _screen.value as? Screen.Login ?: return
        if (cur.busy) return
        _screen.value = cur.copy(busy = true, error = null, emailError = null)
        val request = PasswordRequest(device(), email = email.trim(), password = password, trustToken = store.trustToken(serverBaseUrl), mfa = true)
        val r = api.password("login", request)
        val body = (r as? ApiResult.Ok)?.value
        val session = body?.session()
        when {
            session != null -> enter(session, body.trustToken)
            body?.mfa != null -> startMfa(cur.inviteToken, body.mfa!!)
            body?.flowId != null -> _screen.value = Screen.Email(cur.inviteToken, EmailStep.DeviceCode(email.trim(), body.flowId!!, body.mail))
            else -> _screen.value = cur.copy(busy = false, error = null, emailError = emailError(r))
        }
    }

    fun startPhone() {
        val cur = _screen.value as? Screen.Login ?: return
        _screen.value = Screen.Phone(cur.inviteToken)
    }

    /** 단계의 「뒤로」: 코드 단계면 번호로, 번호 단계면 로그인 화면으로. */
    fun leavePhone() {
        val cur = _screen.value as? Screen.Phone ?: return
        _screen.value = when {
            cur.codeId != null -> cur.copy(codeId = null, busy = false, error = null)
            cur.waitlist -> Screen.Invite()
            else -> Screen.Login(cur.inviteToken)
        }
    }

    /** 코드를 보낸다(번호 단계와 「다시 보내기」). 서버는 번호가 등록돼 있지 않아도 같은 답을 준다. */
    suspend fun sendPhoneLoginCode(number: String, country: String) {
        val cur = _screen.value as? Screen.Phone ?: return
        if (cur.busy) return
        val busy = cur.copy(number = number.trim(), country = country, busy = true, error = null)
        _screen.value = busy
        val r = api.phoneLoginCode(PhoneLoginCodeRequest(busy.number, country, device()))
        if (_screen.value != busy) return
        val codeId = (r as? ApiResult.Ok)?.value?.codeId
        _screen.value = if (codeId != null) busy.copy(codeId = codeId, busy = false) else busy.copy(busy = false, error = emailError(r))
    }

    suspend fun submitPhoneCode(code: String) {
        val cur = _screen.value as? Screen.Phone ?: return
        val codeId = cur.codeId ?: return
        if (cur.busy) return
        val busy = cur.copy(busy = true, error = null)
        _screen.value = busy
        if (cur.waitlist) {
            val joined = api.joinWaitlist(WaitlistRequest(codeId, code.filterNot(Char::isWhitespace), cur.number, cur.country))
            if (_screen.value != busy) return
            if (joined is ApiResult.Ok) {
                setWaitlistToken(joined.value.token)
                _screen.value = Screen.Invite()
            } else {
                _screen.value = busy.copy(busy = false, error = emailError(joined))
            }
            return
        }
        val r = api.phoneLogin(PhoneLoginRequest(codeId, code.filterNot(Char::isWhitespace), cur.number, cur.country, device(), cur.inviteToken, mfa = true))
        val body = (r as? ApiResult.Ok)?.value
        val session = body?.session()
        when {
            session != null -> enter(session, null)
            body?.mfa != null -> startMfa(cur.inviteToken, body.mfa!!)
            // 이 번호의 계정이 없고 초대도 없다: 초대 코드부터 받는다.
            (r as? ApiResult.Failure)?.error?.code == "invite_required" -> _screen.value = Screen.Invite(error = UiError.InviteRequired)
            else -> _screen.value = busy.copy(busy = false, error = emailError(r))
        }
    }

    fun startSignup() {
        val cur = _screen.value as? Screen.Login ?: return
        _screen.value = Screen.Email(cur.inviteToken, EmailStep.Address)
    }

    fun startReset() {
        val cur = _screen.value as? Screen.Login ?: return
        _screen.value = Screen.Email(cur.inviteToken, EmailStep.ResetAddress)
    }

    /** 재설정 코드를 보낸다(주소 단계와 「다시 보내기」). 서버는 주소가 없어도 같은 답을 준다. */
    suspend fun sendResetCode(email: String? = null) = emailStep { cur ->
        val to = email?.trim() ?: (cur.step as? EmailStep.Reset)?.email ?: return@emailStep
        val r = api.password("reset/start", PasswordRequest(device(), email = to))
        val body = (r as? ApiResult.Ok)?.value
        val flowId = body?.flowId
        _screen.value = if (flowId != null) cur.copy(step = EmailStep.Reset(to, flowId, body.mail), busy = false, error = null) else cur.copy(busy = false, error = emailError(r))
    }

    /** 새 비밀번호를 정한다. 끝나면 새 복구 코드를 보여 준다. */
    suspend fun resetPassword(code: String, password: String, recovery: Boolean) = emailStep { cur ->
        val step = cur.step as? EmailStep.Reset ?: return@emailStep
        val request = PasswordRequest(
            device(),
            email = step.email,
            password = password,
            flowId = step.flowId.takeIf { !recovery },
            code = code.trim().takeIf { !recovery },
            recoveryCode = code.trim().takeIf { recovery },
            mfa = true,
        )
        showRecovery(cur, api.password("reset/complete", request))
    }

    /** 세션과 복구 코드가 온 답. 복구 코드를 본 뒤에 들어간다. */
    private fun showRecovery(cur: Screen.Email, r: ApiResult<PasswordResponse>) {
        val body = (r as? ApiResult.Ok)?.value
        val session = body?.session()
        _screen.value = if (session != null || body?.mfa != null) {
            body.trustToken?.let { store.setTrustToken(serverBaseUrl, it) }
            cur.copy(step = EmailStep.Recovery(body.recoveryCodes, session, body.keyTaken, body.mfa), busy = false, error = null)
        } else {
            cur.copy(busy = false, error = emailError(r))
        }
    }

    /** 단계 화면의 「뒤로」: 로그인 화면으로. */
    fun leaveEmail() {
        val cur = _screen.value as? Screen.Email ?: return
        _screen.value = Screen.Login(cur.inviteToken)
    }

    /** 가입 코드를 보낸다(주소 단계와 「다시 보내기」). */
    suspend fun sendSignupCode(email: String? = null) = emailStep { cur ->
        val to = email?.trim() ?: (cur.step as? EmailStep.SignupCode)?.email ?: return@emailStep
        val r = api.password("signup/start", PasswordRequest(device(), email = to, inviteToken = cur.inviteToken))
        val flowId = (r as? ApiResult.Ok)?.value?.flowId
        _screen.value = if (flowId != null) cur.copy(step = EmailStep.SignupCode(to, flowId), busy = false, error = null) else cur.copy(busy = false, error = emailError(r))
    }

    /** 메일 코드(`recovery` 면 복구 코드)를 확인한다. */
    suspend fun submitCode(code: String, recovery: Boolean = false) = emailStep { cur ->
        when (val step = cur.step) {
            is EmailStep.SignupCode -> {
                val r = api.password("signup/verify", PasswordRequest(device(), flowId = step.flowId, code = code))
                val token = (r as? ApiResult.Ok)?.value?.signupToken
                _screen.value = if (token != null) cur.copy(step = EmailStep.NewPassword(step.email, token), busy = false, error = null) else cur.copy(busy = false, error = emailError(r))
            }
            is EmailStep.DeviceCode -> {
                val request = PasswordRequest(device(), flowId = step.flowId, code = code.takeIf { !recovery }, recoveryCode = code.trim().takeIf { recovery }, mfa = true)
                val r = api.password("login/verify", request)
                val body = (r as? ApiResult.Ok)?.value
                val session = body?.session()
                val second = body?.mfa
                when {
                    session != null -> enter(session, body.trustToken)
                    second != null -> {
                        body.trustToken?.let { store.setTrustToken(serverBaseUrl, it) }
                        startMfa(cur.inviteToken, second)
                    }
                    else -> _screen.value = cur.copy(busy = false, error = emailError(r))
                }
            }
            else -> _screen.value = cur.copy(busy = false)
        }
    }

    /** 가입의 마지막: 비밀번호를 정하면 복구 코드를 보여 준다. */
    suspend fun choosePassword(password: String) = emailStep { cur ->
        val step = cur.step as? EmailStep.NewPassword ?: return@emailStep
        showRecovery(cur, api.password("signup/complete", PasswordRequest(device(), signupToken = step.signupToken, password = password)))
    }

    suspend fun recoverySaved() = emailStep { cur ->
        val step = cur.step as? EmailStep.Recovery ?: return@emailStep
        val session = step.session
        if (session != null) enter(session, null) else step.mfa?.let { startMfa(cur.inviteToken, it) }
    }

    /** 2단계 화면. 기본 방식으로 열고, 문자면 코드를 바로 보낸다. */
    private suspend fun startMfa(inviteToken: String?, challenge: MfaChallenge) {
        val sms = challenge.defaultMethod == "sms"
        // 문자로 들어온 계정은 인증 앱이 없으면 2단계에서 고를 코드가 복구 코드뿐이다.
        val step = if (sms) MfaStep.Sms else if ("totp" in challenge.methods) MfaStep.Totp else MfaStep.Backup
        _screen.value = Screen.Mfa(inviteToken, challenge, step)
        if (sms) mfaSendSms()
    }

    private fun mfaRequest(cur: Screen.Mfa, code: String? = null, backup: String? = null) = MfaRequest(cur.challenge.token, device(), code, backup)

    /** 2단계의 다른 길로. 문자는 코드를 보내고, 승인은 로그인한 기기에 묻는다. */
    suspend fun mfaChoose(step: MfaStep) {
        val cur = _screen.value as? Screen.Mfa ?: return
        if (cur.busy) return
        _screen.value = cur.copy(step = step, error = null, denied = false)
        if (step == MfaStep.Sms) mfaSendSms()
        // 요청을 못 보냈으면 기다릴 것이 없다: 있던 길로 돌아간다.
        if (step == MfaStep.Approval && !mfaAskFor("approval")) {
            (_screen.value as? Screen.Mfa)?.let { _screen.value = it.copy(step = cur.step) }
        }
    }

    suspend fun mfaSendSms() {
        mfaAskFor("sms")
    }

    private suspend fun mfaAskFor(path: String): Boolean {
        val cur = _screen.value as? Screen.Mfa ?: return false
        _screen.value = cur.copy(busy = true, error = null)
        val r = api.mfaAsk(path, mfaRequest(cur))
        val now = _screen.value as? Screen.Mfa ?: return false
        if (r is ApiResult.Ok) _screen.value = now.copy(busy = false) else mfaFailed(now, r)
        return r is ApiResult.Ok
    }

    suspend fun mfaSubmit(code: String) {
        val cur = _screen.value as? Screen.Mfa ?: return
        if (cur.busy) return
        _screen.value = cur.copy(busy = true, error = null)
        val backup = cur.step == MfaStep.Backup
        val r = api.mfaSignIn("verify", mfaRequest(cur, code = code.filterNot(Char::isWhitespace).takeIf { !backup }, backup = code.trim().takeIf { backup }))
        val session = (r as? ApiResult.Ok)?.value?.session()
        if (session != null) return enter(session, null)
        // 그 사이에 취소했으면 늦게 온 답으로 화면을 덮지 않는다.
        val now = _screen.value as? Screen.Mfa ?: return
        if (now.challenge.token == cur.challenge.token) mfaFailed(now, r)
    }

    /** 승인을 한 번 확인한다. 화면이 떠 있는 동안 되풀이해 부른다. */
    suspend fun mfaPoll() {
        val cur = _screen.value as? Screen.Mfa ?: return
        if (cur.step != MfaStep.Approval || cur.busy || cur.denied) return
        val r = api.mfaSignIn("approval/result", mfaRequest(cur))
        // 그 사이에 다른 길로 갔으면 답을 버리지 않고는 못 쓴다: 세션은 받는다.
        val body = (r as? ApiResult.Ok)?.value
        val session = body?.session()
        when {
            session != null -> enter(session, null)
            _screen.value != cur -> Unit
            body?.status == "denied" -> _screen.value = cur.copy(denied = true)
            r is ApiResult.Failure -> mfaFailed(cur, r)
        }
    }

    suspend fun mfaCancel() {
        val cur = _screen.value as? Screen.Mfa ?: return
        _screen.value = Screen.Login(cur.inviteToken)
        api.mfaAsk("cancel", mfaRequest(cur))
    }

    private fun mfaFailed(cur: Screen.Mfa, r: ApiResult<*>) {
        _screen.value = if ((r as? ApiResult.Failure)?.error?.code == "mfa_expired") {
            Screen.Login(cur.inviteToken, UiError.LoginExpired)
        } else {
            cur.copy(busy = false, error = emailError(r))
        }
    }

    /** 패스키 로그인. 2단계를 또 묻지 않는다. */
    suspend fun passkeyLogin(passkeys: Passkeys) {
        val cur = _screen.value as? Screen.Login ?: return
        if (cur.busy) return
        _screen.value = cur.copy(busy = true, error = null, emailError = null)
        val options = api.passkeyLoginOptions()
        val ready = (options as? ApiResult.Ok)?.value
        if (ready == null) {
            _screen.value = cur.copy(busy = false, emailError = emailError(options))
            return
        }
        val answer = passkeys.get(ready.options.toString())
        if (answer == null) {
            _screen.value = cur.copy(busy = false)
            return
        }
        val r = api.passkeyLogin(ready.flowId, device(), WireJson.parseToJsonElement(answer))
        val session = (r as? ApiResult.Ok)?.value?.session()
        if (session != null) enter(session, null) else _screen.value = cur.copy(busy = false, emailError = emailError(r))
    }

    private suspend fun emailStep(work: suspend (Screen.Email) -> Unit) {
        val cur = _screen.value as? Screen.Email ?: return
        if (cur.busy) return
        val busy = cur.copy(busy = true, error = null)
        _screen.value = busy
        work(busy)
    }

    private suspend fun enter(session: RedeemResponse, trustToken: String?) {
        trustToken?.let { store.setTrustToken(serverBaseUrl, it) }
        if (!sessions.signIn(session)) return failLogin(UiError.Network)
        store.setPendingInvite(null)
        // 계정이 생기면 서버가 대기 신청을 지운다.
        setWaitlistToken(null)
        welcome = emptyList()
        enterSignedIn()
    }

    /** 로그인된 기기 목록. 못 받으면 null. */
    val signedOutBy get() = sessions.signedOutBy

    fun dismissSignOutReason() = sessions.dismissSignOutReason()

    /** [id] 가 null 이면 다른 기기 모두. */
    suspend fun signOutDevice(id: String?): Boolean =
        sessions.authorized { if (id == null) api.signOutOtherDevices(it) else api.signOutDevice(it, id) } is ApiResult.Ok

    /** 못 받았거나 옛 서버면 null. */
    suspend fun accountSecurity(): AccountSecurity? = (sessions.authorized { api.accountSecurity(it) } as? ApiResult.Ok)?.value

    suspend fun devices(): List<LoggedInDevice>? = (sessions.authorized { api.devices(it) } as? ApiResult.Ok)?.value?.items

    /** 계정의 값. 못 받았거나 바꾸는 API 가 없는 옛 서버면 null. */
    suspend fun account(): AccountValues? {
        val me = (sessions.authorized { api.me(it) } as? ApiResult.Ok)?.value ?: return null
        val locked = me.user.birthLocked ?: return null
        return AccountValues(me.user.name, me.user.birthDate, me.user.country, locked, me.pickle?.name, me.pickle?.speechStyle)
    }

    suspend fun saveAccount(patch: AccountPatch): AccountSave = when (val r = sessions.authorized { api.saveAccount(it, patch) }) {
        is ApiResult.Ok -> {
            // 채팅 머리와 프로필의 이름을 바로 바꾼다.
            val renamed = r.value.pickleName
            if (patch.pickleName != null && renamed != null && _screen.value is Screen.Chat) {
                pickleName = renamed
                store.setReadyPickleName(renamed)
                _screen.value = Screen.Chat(renamed)
            }
            AccountSave.Saved
        }
        is ApiResult.Failure -> AccountSave.Failed(r.error?.code, r.error?.minAge)
        is ApiResult.NetworkError -> AccountSave.Failed(null, null, unknown = true)
    }

    /** 「의견 보내기」 받는 주소. 서버에 없거나 못 받으면 null. */
    suspend fun storeReviewEnabled(): Boolean = (sessions.authorized { api.me(it) } as? ApiResult.Ok)?.value?.storeReview == true

    suspend fun feedbackEmail(): String? = (sessions.authorized { api.me(it) } as? ApiResult.Ok)?.value?.feedbackEmail

    val deviceModel: String get() = install.model

    /** 「모든 알림」. 못 받았거나 서버에 없으면 null. */
    suspend fun notifyAll(): Boolean? = (sessions.authorized { api.me(it) } as? ApiResult.Ok)?.value?.settings?.notifyAll

    suspend fun setNotifyAll(on: Boolean): Boolean = sessions.authorized { api.saveNotificationSettings(it, all = on) } is ApiResult.Ok

    /** 조용한 시간. 못 받았거나 서버에 없으면 null. */
    suspend fun quietHours(): QuietHours? = (sessions.authorized { api.me(it) } as? ApiResult.Ok)?.value?.settings?.let { s ->
        QuietHours(s.notifyQuiet ?: return null, s.quietFrom ?: return null, s.quietTo ?: return null)
    }

    suspend fun setQuietHours(quiet: QuietHours): Boolean = sessions.authorized { api.saveNotificationSettings(it, quiet = quiet.on, quietFrom = quiet.from, quietTo = quiet.to) } is ApiResult.Ok

    /** 「작업 진행」 알림이 켜져 있는가. 못 받았거나 서버에 없으면 null. */
    suspend fun notifyProgress(): Boolean? = (sessions.authorized { api.me(it) } as? ApiResult.Ok)?.value?.settings?.notifyProgress

    suspend fun setNotifyProgress(on: Boolean): Boolean = sessions.authorized { api.saveNotificationSettings(it, progress = on) } is ApiResult.Ok

    /** 문제 신고의 스크린샷·녹화를 올리는 상자. */
    fun reportFiles(): AttachmentUi = AttachmentUi(AttachmentTray(api, sessions, scope, attachmentLibrary, limit = REPORT_FILES_MAX), attachmentLibrary)

    suspend fun sendReport(report: ReportRequest): ApiResult<Unit> = sessions.authorized { api.sendReport(it, report) }

    /** 「작업 끝」 알림이 켜져 있는가. 못 받으면 null. */
    suspend fun notifyTaskDone(): Boolean? = (sessions.authorized { api.me(it) } as? ApiResult.Ok)?.value?.settings?.notifyTaskDone

    /** 「작업 끝」 알림을 저장한다. 저장됐으면 true. */
    suspend fun setNotifyTaskDone(on: Boolean): Boolean = sessions.authorized { api.saveNotificationSettings(it, on) } is ApiResult.Ok

    /** 「피클 대화」 알림이 켜져 있는가. 못 받았거나 서버에 없으면 null. */
    suspend fun notifyPeer(): Boolean? = (sessions.authorized { api.me(it) } as? ApiResult.Ok)?.value?.settings?.notifyPeer

    suspend fun setNotifyPeer(on: Boolean): Boolean = sessions.authorized { api.saveNotificationSettings(it, peer = on) } is ApiResult.Ok

    /** 「새 친구 요청」 알림. 옛 서버면 null. */
    suspend fun notifyFriendRequest(): Boolean? = (sessions.authorized { api.me(it) } as? ApiResult.Ok)?.value?.settings?.notifyFriendRequest

    suspend fun setNotifyFriendRequest(on: Boolean): Boolean = sessions.authorized { api.saveNotificationSettings(it, friendRequest = on) } is ApiResult.Ok

    /** 「친구 요청 수락됨」 알림. 옛 서버면 null. */
    suspend fun notifyFriendAccept(): Boolean? = (sessions.authorized { api.me(it) } as? ApiResult.Ok)?.value?.settings?.notifyFriendAccept

    suspend fun setNotifyFriendAccept(on: Boolean): Boolean = sessions.authorized { api.saveNotificationSettings(it, friendAccept = on) } is ApiResult.Ok

    /** 대화 정보의 알림 스위치. 옛 서버면 null. */
    /** 광고성 정보 수신. 옛 서버면 null. */
    suspend fun marketing(): Boolean? = (sessions.authorized { api.me(it) } as? ApiResult.Ok)?.value?.settings?.marketing

    suspend fun setMarketing(on: Boolean): Boolean = sessions.authorized { api.saveNotificationSettings(it, marketing = on) } is ApiResult.Ok

    /** 대화 정보의 알림 스위치. 옛 서버면 null. */
    suspend fun notifyChat(): Boolean? = (sessions.authorized { api.me(it) } as? ApiResult.Ok)?.value?.settings?.notifyChat

    suspend fun setNotifyChat(on: Boolean): Boolean = sessions.authorized { api.saveNotificationSettings(it, chat = on) } is ApiResult.Ok

    /** 권한 설정의 지금 값. 못 받으면 null. 비었으면 서버가 쓰는 기본(`ask_always`). */
    suspend fun autonomy(): String? = (sessions.authorized { api.me(it) } as? ApiResult.Ok)?.value?.pickle?.let { it.autonomy ?: "ask_always" }

    suspend fun applyAutonomy(level: String): Boolean = sessions.authorized { api.setAutonomy(it, level) } is ApiResult.Ok

    /** 로그아웃: 서버 세션을 폐기하고(실패해도) 저장소를 비운 뒤 `next` 화면으로. */
    suspend fun signOut(next: Screen = Screen.Invite()) {
        welcome = emptyList()
        leaveSession()
        sessions.signOut()
        store.setPendingVerifier(null)
        _screen.value = if (sessions.accountDeleted.value) Screen.Invite(deleted = true) else next
    }

    fun backToInvite() {
        _screen.value = Screen.Invite()
    }

    fun chooseProvider(provider: String) {
        val cur = _screen.value as? Screen.Login ?: return
        val verifier = newVerifier()
        store.setPendingVerifier(verifier)
        _effects.trySend(Effect.OpenUrl(api.startUrl(provider, AppVerifier.challenge(verifier), cur.inviteToken)))
    }

    /** App Link 로 돌아왔을 때(또는 `/app/ticket` 페이지의 「앱에서 열기」). 아는 주소가 아니면 무시한다. */
    suspend fun onLink(url: String?) {
        // 다른 빌드의 로그인·연결 복귀 주소가 이 빌드의 흐름을 건드리지 않게 맨 먼저 본다.
        otherBuild?.takeIf { it.owns(url, serverBaseUrl) }?.let { _otherBuildLink.value = it; return }
        if (proactive.connect.onLink(url)) return
        when (val link = DeepLink.parse(url)) {
            DeepLink.Chat -> return receive(Incoming.Chat)
            DeepLink.Call -> return receive(Incoming.Call)
            DeepLink.Account -> return receive(Incoming.Account)
            is DeepLink.Draft -> return receive(Incoming.Draft(link.text))
            null -> Unit
        }
        ContactLink.parse(url, serverBaseUrl)?.let { return setPendingContact(it) }
        ProfileLink.parse(url, serverBaseUrl)?.let { _openProfile.value = it; return }
        JoinLink.parse(url, serverBaseUrl)?.let { return onJoinLink(it) }
        when (val link = AuthLink.parse(url, serverBaseUrl)) {
            AuthLinkResult.NotAuthLink -> Unit
            AuthLinkResult.MissingTicket -> failLogin(UiError.LoginFailed)
            is AuthLinkResult.Error -> {
                store.setPendingVerifier(null)
                if (link.code == "invite_required") {
                    _screen.value = Screen.Invite(error = UiError.InviteRequired)
                } else {
                    failLogin(loginError(link.code))
                }
            }
            is AuthLinkResult.Ticket -> redeem(link.ticket)
        }
    }

    /** 로그인 전이면 코드를 칸에 채운다. 이미 가입한 사람에게는 아직 안 쓴 초대를 만든 사람을 「추가 확인」으로 띄운다. */
    private suspend fun onJoinLink(code: String) {
        if (sessions.current() == null) {
            store.setPendingInvite(code)
            _screen.value = Screen.Invite(code = code)
            return
        }
        (api.checkInvite(code, install.deviceId) as? ApiResult.Ok)?.value?.inviterContactId?.let(::setPendingContact)
    }

    private suspend fun redeem(ticket: String) {
        val verifier = store.pendingVerifier()
        if (verifier == null) {
            // 로그인 중이 아니고 이미 세션이 있으면 지난 링크(쓴 티켓)다. 화면을 그대로 둔다.
            if (sessions.current() == null) failLogin(UiError.LoginExpired)
            return
        }
        val previous = _screen.value as? Screen.Login
        _screen.value = (previous ?: Screen.Login(null)).copy(busy = true, error = null)
        val res = api.redeem(RedeemRequest(ticket, verifier, Device(install.deviceId, install.model, install.appVersion), mfa = true))
        when (res) {
            is ApiResult.Ok -> {
                store.setPendingVerifier(null)
                res.value.mfa?.let { return startMfa(previous?.inviteToken, it) }
                store.setPendingInvite(null)
                val session = res.value.session() ?: return failLogin(UiError.LoginFailed)
                if (!sessions.signIn(session)) return failLogin(UiError.Network)
                setWaitlistToken(null)
                // 로그인 응답에는 피클 이름이 없다. /v1/me 로 이름과 단계를 함께 받는다(F7).
                enterSignedIn()
            }
            is ApiResult.Failure -> {
                store.setPendingVerifier(null)
                val deleting = deletingUser
                // 기기·설치 확인에 막힌 까닭은 서버의 글로 보인다.
                val refused = res.error?.takeIf { it.code.startsWith("integrity_") }
                if (res.error?.code == ACCOUNT_DELETING && deleting != null) {
                    sessions.markDeleted(deleting)
                } else if (refused != null) {
                    _screen.value = Screen.Login(previous?.inviteToken, emailError = EmailError(refused.message))
                } else {
                    failLogin(UiError.LoginExpired)
                }
            }
            is ApiResult.NetworkError -> failLogin(UiError.Network, keepVerifier = true)
        }
    }

    /** 서버의 현재 단계를 받아 그 화면으로. 앱을 껐다 켜거나 단계가 어긋났을 때 여기로 돌아온다. */
    suspend fun enterSignedIn() {
        when (val me = sessions.authorized { api.me(it) }) {
            is ApiResult.Ok -> {
                routeMe(me.value)
                syncPushToken()
            }
            is ApiResult.Failure -> {
                // 세션이 더는 안 된다(갱신 토큰이 거부돼 저장소가 비었다).
                if (sessions.accountDeleted.value) return
                if (me.error?.code == ACCOUNT_SUSPENDED) {
                    // 까닭을 못 받아도 정지 화면에 둔다.
                    if (_suspension.value == null) _suspension.value = AccountSuspension(suspended = true)
                    checkSuspension()
                    return
                }
                if (sessions.current() == null) _screen.value = Screen.Invite() else _screen.value = Screen.Login(null, UiError.LoginFailed)
            }
            is ApiResult.NetworkError -> {
                // 세션은 그대로다. 로그인 화면이 아니라 연결을 기다리는 곳에 두고, 실시간 연결의 재접속으로 깨어난다(F8).
                // 이미 채팅까지 들어온 적이 있으면 연결 대기 화면에 가두지 않고 채팅·보관함으로 들여보낸다. 보관함은 지난 목록이 보인다(S20).
                val ready = store.readyPickleName()
                if (ready != null) {
                    pickleName = ready.ifEmpty { null }
                    _screen.value = Screen.Chat(pickleName)
                } else {
                    _screen.value = Screen.Offline
                }
                chat.start()
            }
        }
    }

    /** 연결 대기 화면의 「다시 시도」. */
    suspend fun retryConnect() {
        if (_screen.value != Screen.Offline) return
        _screen.value = Screen.Loading
        enterSignedIn()
    }

    private suspend fun routeMe(me: MeResponse) {
        me.pickle?.let { applyLook(it.look) }
        pickleName = me.pickle?.name ?: pickleName
        canDeleteAccount = me.accountDeletion
        // 이벤트를 놓쳐 단계가 setting 에 머물러도 readyAt 이 있으면 끝난 것이다.
        val step = if (me.onboardingStep == OnboardingStep.SETTING && me.pickle?.readyAt != null) OnboardingStep.AUTONOMY else me.onboardingStep
        route(step)
    }

    private suspend fun route(step: String) {
        val next = when (step) {
            OnboardingStep.TERMS -> Screen.Terms()
            OnboardingStep.PROFILE -> Screen.Profile()
            OnboardingStep.PICKLE_NAME -> Screen.PickleName()
            OnboardingStep.SETTING -> Screen.Setting(pickleName.orEmpty())
            else -> Screen.Chat(pickleName)
        }
        // 가입 흐름이 남았으면 그 화면을 먼저 보인다. 세팅은 뒤에서 계속된다.
        if (welcome.isNotEmpty() && (next is Screen.Setting || next is Screen.Chat)) {
            _screen.value = Screen.Welcome(welcome.first(), pickleName.orEmpty(), inviterName)
            chat.start()
            return
        }
        if (next is Screen.Setting) {
            if (_screen.value !is Screen.Setting) settingSince = now()
        } else if (_screen.value is Screen.Setting) {
            // 세팅이 곧바로 끝나도 「…세팅하는 중이에요」를 지나치지 않게, 들어온 뒤 지난 만큼을 빼고 기다린다.
            val left = settingSince?.let { SETTING_MIN_MS - (now() - it) } ?: 0
            if (left > 0) pause(left)
            // 기다리는 동안 로그아웃 등으로 화면이 바뀌었으면 덮지 않는다.
            if (_screen.value !is Screen.Setting) return
            settingSince = null
        }
        _screen.value = next
        if (next is Screen.Chat) store.setReadyPickleName(next.pickleName.orEmpty())
        // 세팅부터는 실시간 연결을 둔다(여러 번 불러도 한 번만 시작).
        if (step == OnboardingStep.SETTING || _screen.value is Screen.Chat) chat.start()
    }

    suspend fun agreeTerms(version: String, marketing: Boolean = false) = submit({ Screen.Terms(it, busy = false) }, { Screen.Terms(busy = true) }) { t -> api.agreeTerms(t, version, marketing) }

    /** 이름·생년월일과 약관을 한 화면에서 낸다. 서버의 단계는 약관 → 프로필 순서 그대로다. */
    suspend fun signUpProfile(name: String, birthDate: String, version: String, marketing: Boolean) {
        if (_screen.value is Screen.Terms) agreeTerms(version, marketing)
        if (_screen.value is Screen.Profile) saveProfile(name, birthDate)
    }

    suspend fun saveProfile(name: String, birthDate: String, country: String? = deviceRegion()) {
        val n = name.trim()
        val birth = normalizeBirthDate(birthDate)
        if (n.isEmpty() || n.length > 40 || !isValidBirthDate(birth)) {
            _screen.value = Screen.Profile(error = UiError.InvalidProfile)
            return
        }
        submit({ Screen.Profile(it) }, { Screen.Profile(busy = true) }) { t -> api.saveProfile(t, n, birth, country) }
    }

    suspend fun namePickle(name: String, voice: String? = null) {
        val n = name.trim()
        if (n.isEmpty() || n.length > 40) {
            _screen.value = Screen.PickleName(error = UiError.InvalidPickleName)
            return
        }
        pickleName = n
        submit({ Screen.PickleName(it) }, { Screen.PickleName(busy = true) }, onOk = { prepareWelcome(voice) }) { t -> api.namePickle(t, n) }
    }

    /** 피클이 생긴 직후: 고른 목소리를 두고 남은 단계를 정한다. 못 하는 것은 건너뛴다. */
    private suspend fun prepareWelcome(voice: String?) {
        if (voice != null) sessions.authorized { api.setPickleVoice(it, voice) }
        inviterName = inviter?.let { id -> (sessions.authorized { api.addInviter(it, id) } as? ApiResult.Ok)?.value }
        // 넣었으면 채팅에서 다시 묻지 않는다.
        if (inviterName != null && _pendingContact.value == inviter) setPendingContact(null)
        inviter = null
        welcome = listOfNotNull(
            // 광고성 정보 항목을 주지 않는 지난 서버는 세팅 중에 모습을 받지 않는다.
            WelcomeStep.Look.takeIf { lookEnabled() && marketing() != null },
            WelcomeStep.Intro,
            WelcomeStep.Inviter.takeIf { inviterName != null },
            WelcomeStep.Contacts,
            WelcomeStep.Location.takeIf { phoneDataUi?.platform?.supports(PHONE_LOCATION) == true },
        )
    }

    /** 가입 흐름의 한 단계를 마치거나 건너뛰었다. */
    suspend fun welcomeDone(step: WelcomeStep) {
        if (welcome.firstOrNull() != step) return
        welcome = welcome.drop(1)
        val next = welcome.firstOrNull()
        if (next != null) _screen.value = Screen.Welcome(next, pickleName.orEmpty(), inviterName) else enterSignedIn()
    }

    /** 「소개 만들기」의 저장. */
    suspend fun saveIntro(bio: String): Boolean {
        val mine = (sessions.authorized { api.myProfile(it) } as? ApiResult.Ok)?.value ?: return false
        return sessions.authorized { api.saveProfile(it, ProfileEdit(mine.version, mine.name, mine.pronouns, bio.trim(), mine.lightIntro)) } is ApiResult.Ok
    }

    /** 온보딩 호출 하나. 서버가 409(단계 어긋남)로 답하면 서버의 현재 단계 화면으로 맞춘다. */
    private suspend fun submit(
        onError: (UiError) -> Screen,
        busy: () -> Screen,
        onOk: suspend () -> Unit = {},
        call: suspend (String) -> ApiResult<app.pickleclone.protocol.StepResponse>,
    ) {
        _screen.value = busy()
        when (val r = sessions.authorized(call)) {
            is ApiResult.Ok -> {
                onOk()
                route(r.value.onboardingStep)
            }
            is ApiResult.Failure -> when {
                r.status == 409 && r.error?.currentStep != null -> route(r.error?.currentStep.orEmpty())
                r.status == 401 || r.error?.code == ACCOUNT_SUSPENDED -> enterSignedIn()
                r.error?.code == "underage" -> _screen.value = Screen.Profile(UiError.Underage, minAge = r.error?.minAge)
                r.error?.code == "offensive" -> _screen.value = onError(UiError.Offensive)
                r.status == 400 -> _screen.value = onError(errorFor400())
                else -> _screen.value = onError(UiError.SaveFailed)
            }
            is ApiResult.NetworkError -> _screen.value = onError(UiError.Network)
        }
    }

    // 400 은 화면에서 이미 걸렀어야 할 입력 오류다. 어느 화면이든 같은 문구로 알린다.
    private fun errorFor400() = when (_screen.value) {
        is Screen.Profile -> UiError.InvalidProfile
        is Screen.PickleName -> UiError.InvalidPickleName
        else -> UiError.SaveFailed
    }

    /** 숫자 8자리(19900131)도 받아 서버가 쓰는 YYYY-MM-DD 로 맞춘다. */
    private fun normalizeBirthDate(v: String): String {
        val t = v.trim()
        return if (t.length == 8 && t.all { it.isDigit() }) "${t.take(4)}-${t.substring(4, 6)}-${t.substring(6)}" else t
    }

    private fun isValidBirthDate(v: String): Boolean = try {
        val d = LocalDate.parse(v)
        d.year >= 1900 && d <= Clock.System.todayIn(TimeZone.currentSystemDefault())
    } catch (_: Exception) {
        false
    }

    private fun failLogin(error: UiError, keepVerifier: Boolean = false) {
        if (!keepVerifier) store.setPendingVerifier(null)
        val prev = _screen.value as? Screen.Login
        _screen.value = Screen.Login(prev?.inviteToken, error)
    }

    private fun inviteError(code: String?) = when (code) {
        "invite_used" -> UiError.InviteUsed
        "invite_closed" -> UiError.InviteClosed
        "rate_limited" -> UiError.RateLimited
        else -> UiError.InviteInvalid
    }

    private fun loginError(code: String) = when (code) {
        "access_denied" -> UiError.AccessDenied
        "state_expired" -> UiError.LoginExpired
        else -> UiError.LoginFailed
    }

    /** UI 가 코루틴 범위 없이 부를 때 쓰는 편의. */
    fun launch(block: suspend AppController.() -> Unit) {
        scope.launch { block() }
    }
}

/** 세팅 화면을 보이는 최소 시간. */
const val SETTING_MIN_MS = 1_500L

private const val DELETE_TRIES = 3
private const val DELETE_RETRY_MS = 2_000L
