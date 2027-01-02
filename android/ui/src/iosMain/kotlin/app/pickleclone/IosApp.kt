package app.pickleclone

import app.pickleclone.ui.dropShared
import app.pickleclone.ui.takeShared
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.uikit.OnFocusBehavior
import androidx.compose.ui.window.ComposeUIViewController
import app.pickleclone.call.CallEngine
import app.pickleclone.call.CallForeground
import app.pickleclone.call.SystemCallDevice
import app.pickleclone.call.CallTransport
import app.pickleclone.call.SystemCallForeground
import app.pickleclone.ui.call.CallEntry
import app.pickleclone.call.iosCallTransport
import app.pickleclone.live.Takeovers
import app.pickleclone.designsystem.FollowSystemTextSize
import app.pickleclone.protocol.OtherBuild
import app.pickleclone.protocol.PHONE_LOCATION_BACKGROUND
import app.pickleclone.protocol.reportLocation
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ChatEngine
import app.pickleclone.protocol.ContactsApi
import app.pickleclone.protocol.LoginBrowser
import app.pickleclone.protocol.PcLinks
import app.pickleclone.protocol.PcsApi
import app.pickleclone.protocol.PhoneKey
import app.pickleclone.protocol.PhonebookApi
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.StoreChatCache
import app.pickleclone.protocol.WebSocketChatTransport
import app.pickleclone.protocol.task
import app.pickleclone.protocol.cardState
import app.pickleclone.protocol.TaskLookup
import app.pickleclone.protocol.TaskLiveBoard
import app.pickleclone.storage.AppStorage
import app.pickleclone.storage.GenericPassword
import app.pickleclone.storage.IosOutboxStore
import app.pickleclone.storage.IosPcStore
import app.pickleclone.storage.IosSessionStore
import app.pickleclone.storage.SecureEnclavePhoneKey
import app.pickleclone.ui.AppLock
import app.pickleclone.ui.Display
import app.pickleclone.ui.DisplayTheme
import app.pickleclone.ui.FileDisplayStore
import app.pickleclone.ui.LocalNotYet
import app.pickleclone.ui.LocalPairScanner
import app.pickleclone.ui.LocalStoreCheckout
import app.pickleclone.ui.StoreCheckout
import app.pickleclone.ui.NotYet
import app.pickleclone.ui.IosNotifications
import app.pickleclone.ui.answeredRequests
import app.pickleclone.ui.noticeContent
import app.pickleclone.ui.pendingRequestData
import app.pickleclone.ui.ringingData
import org.jetbrains.compose.resources.getString
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.notice_hidden
import platform.UIKit.UIApplicationState
import platform.UIKit.UIBackgroundTaskInvalid
import app.pickleclone.ui.PcUi
import app.pickleclone.ui.PickleRoot
import app.pickleclone.ui.StoreReview
import app.pickleclone.ui.requestStoreReview
import app.pickleclone.ui.apply
import app.pickleclone.ui.call.callEntry
import app.pickleclone.ui.elapsedMillis
import app.pickleclone.ui.peer.ContactsUi
import app.pickleclone.ui.peer.IosPhonebook
import app.pickleclone.ui.peer.IosQrScanner
import app.pickleclone.ui.peer.PhonebookUi
import app.pickleclone.ui.proactive.AlarmBridge
import app.pickleclone.ui.proactive.IosPhoneCalendar
import app.pickleclone.ui.proactive.IosPhoneData
import app.pickleclone.ui.useLanguage
import app.pickleclone.ui.widget.FolderWidgetStore
import app.pickleclone.ui.widget.IosWidgetPin
import app.pickleclone.ui.widget.IosWidgetSnapshot
import app.pickleclone.ui.widget.KeychainWidgetStore
import app.pickleclone.ui.widget.WidgetOpen
import platform.Foundation.timeIntervalSince1970
import platform.Foundation.NSDate
import app.pickleclone.ui.widget.SoundState
import app.pickleclone.ui.widget.SoundController
import app.pickleclone.ui.widget.SoundAction
import app.pickleclone.ui.widget.IosSoundOutput
import app.pickleclone.ui.widget.WidgetReloader
import app.pickleclone.ui.widget.WidgetStore
import app.pickleclone.vault.BackedUpMasterKeyStore
import app.pickleclone.vault.ICloudBlockStore
import app.pickleclone.vault.IosMasterKeyStore
import app.pickleclone.vault.MasterKeyStore
import app.pickleclone.vault.IosPendingKeyStore
import app.pickleclone.vault.Vault
import app.pickleclone.vault.VaultApi
import app.pickleclone.vault.nodeVerifier
import kotlin.coroutines.cancellation.CancellationException
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.launch
import platform.Foundation.NSBundle
import platform.Foundation.NSUserDefaults
import platform.Foundation.NSFileManager
import platform.Foundation.NSLocale
import platform.Foundation.NSNotificationCenter
import platform.Foundation.NSOperationQueue
import platform.Foundation.preferredLanguages
import platform.UIKit.UIApplication
import platform.UIKit.UIApplicationDidEnterBackgroundNotification
import platform.UIKit.UIApplicationWillEnterForegroundNotification
import platform.UIKit.UIViewController
import platform.UIKit.UIWindow
import platform.UIKit.UIWindowScene

/** 아이폰에 아직 없는 것(#992). 채운 것은 여기서 뺀다. */
private val NOT_YET = emptySet<NotYet>()

private const val TASK_LIVE_MARKS = "taskLiveMarks"

/**
 * 아이폰의 앱 조립(안드로이드의 `PickleApp`). 앱에 하나만 만든다.
 *
 * [phoneKey] 는 Secure Enclave 가 없는 개발 빌드의 대체 키다. 없으면 Secure Enclave 를 쓴다.
 * [liveUrl] 은 직접 조작 화면(live)의 주소다. 비어 있으면 화면을 열지 않는다.
 * [otherServerUrl] 은 다른 빌드(운영 ↔ 시험)의 서버다. 비어 있으면 그 링크를 가려내지 않는다. [testBuild] 는 이 앱이 시험 빌드인가다.
 * [newCallEngine] 은 Swift 의 LiveKit 구현이다. 통화마다 새로 만든다.
 * 위젯 확장에 넘기는 길은 빌드 구성이 고른다: [widgetGroup](App Group id) 또는 [widgetKeychainGroup](키체인 공유 그룹) 하나만 값이 있다.
 * 위젯을 뺀 빌드는 둘 다 빈 값이다. [widgetReloader] 는 Swift 의 WidgetKit 새로 그리기다.
 */
class IosApp(
    serverUrl: String,
    appScheme: String,
    allowLocalHttp: Boolean,
    appVersion: String,
    appBuild: String,
    model: String,
    phoneKey: PhoneKey?,
    newCallEngine: () -> CallEngine,
    systemCall: SystemCallDevice,
    allowRemoteHttp: Boolean,
    private val widgetGroup: String,
    widgetKeychainGroup: String,
    widgetReloader: WidgetReloader,
    liveUrl: String,
    vaultNodeTrust: String,
    keySync: String,
    otherServerUrl: String,
    testBuild: Boolean,
    alarms: AlarmBridge? = null,
    private val push: PushBridge? = null,
    private val activities: LiveActivityBridge? = null,
    private val checkout: StoreCheckout? = null,
) {
    /** 공유 확장(`PickleShare`)이 담아 두는 곳. App Group 이 없는 구성에는 없다. */
    private val shareInbox: String? = widgetGroup.takeIf { it.isNotEmpty() }
        ?.let { NSFileManager.defaultManager.containerURLForSecurityApplicationGroupIdentifier(it)?.path }
        ?.let { "$it/share-inbox" }

    init {
        // 아이폰은 설정 앱의 앱 언어를 따른다(명세 16 §10).
        // Compose 문구의 중국어는 번체 하나이고 여기서 못 바꾸므로, 간체 휴대폰도 번체로 맞춘다.
        val preferred = NSLocale.preferredLanguages.firstOrNull() as? String ?: "ko"
        useLanguage(if (preferred.startsWith("zh")) "zh-Hant" else preferred)
    }

    private val baseUrl = serverUrl(serverUrl, allowLocalHttp, allowRemoteHttp)
    private val live = if (liveUrl.isBlank()) "" else serverUrl(liveUrl, allowLocalHttp, allowRemoteHttp)
    private val otherBuild = OtherBuild(otherServerUrl, staging = !testBuild)
    private val storage = AppStorage()
    private val store = IosSessionStore(storage)
    private val display = Display(FileDisplayStore(storage.file("display")), themeSelectable = true)
    private val lock = AppLock(FileDisplayStore(storage.file("lock")))
    private val review = StoreReview(FileDisplayStore(storage.file("review")), show = ::requestStoreReview)
    private val api = PickleApi(baseUrl, platform = "ios", integrity = { "stub:ok" })
    // iCloud Keychain 은 유료 개발자 계정이 있는 빌드에서만 켠다. 비면 키는 이 기기에만 둔다.
    private val masterKeys: MasterKeyStore = IosMasterKeyStore(storage).let {
        if (keySync.isBlank()) it else BackedUpMasterKeyStore(it, ICloudBlockStore(), shared = true)
    }
    private val pendingKeys = IosPendingKeyStore(storage)
    private val pcStore = IosPcStore(storage)
    private val outbox = IosOutboxStore(storage)
    /** 세션이 끝나거나 계정이 바뀔 때 비우는 것. */
    private fun leaveDevice() {
        pendingKeys.pending = null
        outbox.save(emptyList())
        IosNotifications.removeAll()
        phoneData.enabled = phoneData.enabled - PHONE_LOCATION_BACKGROUND
        phoneData.watchLocation(false)
        activities?.endAll()
        taskLive?.clear()
        fcmToken = null
        push?.forget()
    }

    private val sessions = SessionManager(api, store, leaveDevice = ::leaveDevice) { userId ->
        masterKeys.delete(userId)
        pcStore.clear()
        lock.clear()
    }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val browser = LoginBrowser(baseUrl, ::keyWindow, appScheme.ifEmpty { null })

    private val hasWidget = widgetGroup.isNotEmpty() || widgetKeychainGroup.isNotEmpty()
    private val widgets: WidgetStore? by lazy { if (hasWidget) widgetStore(widgetGroup, widgetKeychainGroup) else null }

    /** 위젯의 배경음악·타이머. 위젯이 없는 빌드에는 없다. */
    private val sounds: SoundController? by lazy {
        widgets?.let { store ->
            val output = IosSoundOutput()
            SoundController(
                output,
                now = { (NSDate().timeIntervalSince1970 * 1000).toLong() },
                load = { SoundState.fromValues(store.loadSounds()) },
                save = { store.saveSounds(it.toValues()); widgetReloader.reload() },
            ).also { output.onInterrupted = it::silence }
        }
    }


    /** 앱이 꺼진 채 위치로 깨어나도 여기서 다시 지켜본다. */
    private val phoneData: IosPhoneData = IosPhoneData(alarms) { where, event ->
        scope.launch { sessions.authorized { api.reportLocation(it, where, event) } }
    }.also { if (PHONE_LOCATION_BACKGROUND in it.enabled) it.watchLocation(true) }

    /** 마지막으로 받은 FCM 토큰. */
    private var fcmToken: String? = null

    private val taskLive: TaskLiveBoard? = activities?.let {
        val defaults = NSUserDefaults.standardUserDefaults
        TaskLiveBoard(
            IosTaskLiveSurface(it),
            load = { defaults.stringForKey(TASK_LIVE_MARKS).orEmpty() },
            save = { marks -> defaults.setObject(marks, TASK_LIVE_MARKS) },
            userId = { sessions.current()?.userId },
            hidden = { lock.enabled || lock.hideNotifications },
            now = { (NSDate().timeIntervalSince1970 * 1000).toLong() },
        )
    }

    private val controller: AppController = AppController(
        api = api,
        sessions = sessions,
        store = store,
        install = InstallInfo(store.deviceId(), model, appVersion, appBuild),
        serverBaseUrl = baseUrl,
        otherBuild = otherBuild,
        scope = scope,
        takeovers = Takeovers(api, sessions, scope, live, ::elapsedMillis),
        phoneCalendar = IosPhoneCalendar(),
        phoneData = phoneData,
        pushToken = { fcmToken },
        widget = if (hasWidget) IosWidgetSnapshot(widgets, widgetReloader) else null,
        widgetPin = IosWidgetPin.takeIf { hasWidget },
        chat = ChatEngine(
            api,
            sessions,
            WebSocketChatTransport(baseUrl),
            CoroutineScope(SupervisorJob() + Dispatchers.IO),
            outboxStore = outbox,
            cache = StoreChatCache(store),
        ),
    )

    private val vault = Vault(
        VaultApi(baseUrl),
        sessions,
        masterKeys,
        // 앱이 받는 금고 노드를 확인하는 값. 안드로이드 빌드 설정과 같고 서버 응답으로 바뀌지 않는다(명세 03 §4).
        nodeVerifier(vaultNodeTrust),
        pendingKeys,
    )

    private val scanner = IosQrScanner()

    private val contacts = ContactsUi(
        service = ContactsApi(baseUrl, sessions),
        serverBaseUrl = baseUrl,
        changes = merge(controller.chat.contactsChanged, controller.chat.peerChanged),
        pendingContact = controller.pendingContact,
        onContactLinkShown = controller::contactLinkShown,
        scanner = scanner,
        phonebook = PhonebookUi(PhonebookApi(baseUrl, sessions), IosPhonebook()),
        otherBuild = otherBuild,
    )

    private val pcs by lazy {
        val links = PcLinks(
            PcsApi(baseUrl, sessions),
            phoneKey ?: SecureEnclavePhoneKey(),
            pcStore,
            displayName = { (sessions.authorized { api.me(it) } as? ApiResult.Ok)?.value?.user?.let { it.name.orEmpty() } },
        )
        PcUi(links, controller.chat.pcsChanged, controller::autonomy, controller.chat.autonomy)
    }

    /** 통화는 앱이 떠 있을 때만 받는다. 통화 중에 뒤로 가면 오디오 배경 모드가 잇는다. */
    private val calls: CallEntry = callEntry(
        scope,
        api,
        sessions,
        controller,
        // 통화와 겹치지 않게 틀던 것을 멈춘다. 마이크를 열지 않고 들어가는 것은 걸려 온 전화다.
        { openMic ->
            sounds?.callStarted()
            val transport = iosCallTransport(newCallEngine(), openMic)
            if (openMic) transport else object : CallTransport by transport {
                override fun close() {
                    transport.close()
                    sounds?.callEnded()
                }
            }
        },
        // 거는 통화는 시스템 통화를 올리기 전에 멈춘다. 람다는 통화를 건 뒤에 불린다.
        SystemCallForeground(systemCall) { calls.calls }.let { system ->
            object : CallForeground by system {
                override fun start(pickleName: String) {
                    sounds?.callStarted()
                    system.start(pickleName)
                }

                override fun stop() {
                    system.stop()
                    sounds?.callEnded()
                }
            }
        },
        // 걸려 온 전화는 시스템 통화로 올리지 않는다.
        phoneForeground = object : CallForeground {
            override fun start(pickleName: String) = Unit

            override fun stop() = Unit
        },
        foregroundName = { "" },
        now = ::elapsedMillis,
        // 취소에는 결과 푸시가 없어 여기서 걸려 온 알림을 거둔다.
        onCancelled = IosNotifications::cancelRinging,
    )

    /** 앱이 앞에 있으면 표시는 화면이 한다(안드로이드와 같다). 걸려 온 전화만 알린다. */
    private suspend fun notifyData(data: Map<String, String>, once: Boolean = false) {
        if (data["type"] == "task_progress") {
            writeHidden()
            taskLive?.handle(data)
        }
        if (push != null && data["type"] == "phone_live") showCall(data)
        val notice = noticeContent(data) ?: return
        if (UIApplication.sharedApplication.applicationState == UIApplicationState.UIApplicationStateActive && !presents(notice.type, notice.id)) return
        val hidden = lock.enabled || lock.hideNotifications
        val hiddenText = getString(Res.string.notice_hidden)
        if (once) IosNotifications.postOnce(notice, hidden, hiddenText) else IosNotifications.post(notice, hidden, hiddenText)
        // 「작업 끝」 알림이 진행 현황을 대신한다(안드로이드와 같다).
        if (notice.type == "task_done") IosNotifications.ifShown { taskLive?.replaced(notice.id) }
    }

    /** 앱이 앞에 있어도 알릴 것인가: 전화는 받는 화면이 안 보이면 알린다. */
    fun presents(type: String, phoneCallId: String): Boolean = type == "phone" && calls.phone?.onScreen(phoneCallId) != true

    /** 알림 서비스 확장과 잠금 화면 현황이 읽는 값. */
    private fun writeHidden() {
        if (widgetGroup.isNotEmpty()) NSUserDefaults(suiteName = widgetGroup).setBool(lock.enabled || lock.hideNotifications, forKey = "hideNotifications")
    }

    private fun showCall(data: Map<String, String>) {
        val key = data["phoneCallId"] ?: return
        writeHidden()
        activities?.call(key, data["state"] ?: "running", data["title"].orEmpty(), data["body"].orEmpty(), data["ended"] != null)
    }

    /** 잠금·내용 숨기기가 바뀐 것을 떠 있는 현황에 옮긴다. */
    private fun redrawActivities() {
        writeHidden()
        taskLive?.redraw()
        activities?.redrawCalls()
    }

    /** 앱을 열었다: 끝난 현황은 닫고 남은 것은 서버의 지금 상태에 맞춘다. */
    private fun reconcileActivities() {
        val board = taskLive ?: return
        activities?.clearEnded()
        scope.launch {
            board.reconcile { view ->
                when (val found = sessions.authorized { api.task(it, view.taskId) }) {
                    is ApiResult.Ok -> TaskLookup.Status(
                        found.value.status,
                        (sessions.authorized { api.cardState(it, view.cardId) } as? ApiResult.Ok)?.value,
                    )
                    is ApiResult.Failure -> if (found.status == 404) TaskLookup.Missing else TaskLookup.Unknown
                    is ApiResult.NetworkError -> TaskLookup.Unknown
                }
            }
        }
    }

    /** 알림을 눌렀다. 앱 잠금이 켜져 있으면 푼 뒤에 연다. */
    fun openNotification(type: String, cardId: String, phoneCallId: String) {
        lock.afterUnlock {
            when {
                type == "friend_request" || type == "friend_accept" -> controller.showContacts()
                type == "phone" && phoneCallId.isNotEmpty() -> {
                    controller.showChat()
                    calls.phone?.open(phoneCallId, tapped = true)
                }
                else -> controller.showChat(cardId.ifEmpty { null })
            }
        }
    }

    /** 알림에서 보낸 답장. 앱이 떠 있지 않아도 채팅의 말이 된다. */
    @OptIn(ExperimentalUuidApi::class)
    fun reply(text: String, done: (Boolean) -> Unit) {
        scope.launch {
            val clientId = Uuid.random().toString()
            done(sessions.authorized { api.sendReply(it, text, clientId) } is ApiResult.Ok)
        }
    }

    /** 뒤로 간 직후에는 시스템이 잠깐 더 돌려 준다. 그동안 온 알림과 답을 기다리는 요청을 띄운다. */
    private fun notifyOnLeave() {
        var task = UIBackgroundTaskInvalid
        task = UIApplication.sharedApplication.beginBackgroundTaskWithExpirationHandler { UIApplication.sharedApplication.endBackgroundTask(task) }
        redrawActivities()
        val chat = controller.chat.state.value
        val phone = calls.phone
        scope.launch {
            pendingRequestData(chat.cards, chat.answering).forEach { notifyData(it, once = true) }
            // 받는 화면을 두고 나갔다.
            phone?.ringingId?.let { notifyData(ringingData(it, phone.ringingLabel.orEmpty())) }
        }
    }

    init {
        IosNotifications.refresh()
        // 잠금·내용 숨기기를 켜면 이미 떠 있는 알림의 내용도 거둔다.
        lock.onEnabled = {
            IosNotifications.removeAll()
            redrawActivities()
        }
        IosNotifications.liveActivities = activities != null
        IosNotifications.endActivities = { taskLive?.off() }
        activities?.watchTokens { key, token -> scope.launch { sessions.authorized { api.registerLiveActivity(it, key, token) } } }
        scope.launch { controller.chat.pushes.collect { notifyData(it) } }
        scope.launch { controller.chat.state.map { it.cards }.distinctUntilChanged().collect { IosNotifications.remove(answeredRequests(it.values)) } }
        push?.register { token ->
            scope.launch {
                fcmToken = token
                controller.syncPushToken(token)
            }
        }
        // 로그아웃한 화면에는 앞 계정의 현황을 남기지 않는다.
        scope.launch { controller.screen.collect { if (it is Screen.Login || it is Screen.Invite) activities?.endAll() } }
        scope.launch { controller.screen.map { it is Screen.Chat }.distinctUntilChanged().collect { if (it) reconcileActivities() } }
        scope.launch { controller.effects.collect { if (it is Effect.OpenUrl) signInWithBrowser(it.url) } }
        NSNotificationCenter.defaultCenter.addObserverForName(UIApplicationWillEnterForegroundNotification, null, NSOperationQueue.mainQueue) {
            controller.chat.resume()
            IosNotifications.refresh()
            if (controller.screen.value is Screen.Chat) {
                keepVault()
                reconcileActivities()
            }
        }
        NSNotificationCenter.defaultCenter.addObserverForName(UIApplicationDidEnterBackgroundNotification, null, NSOperationQueue.mainQueue) {
            lock.leave()
            notifyOnLeave()
        }
        NSNotificationCenter.defaultCenter.addObserverForName(UIApplicationWillEnterForegroundNotification, null, NSOperationQueue.mainQueue) { lock.comeBack() }
        // 금고: 채팅에 들어온 때와 다시 앞으로 올 때마다 접근을 이어 간다(명세 03 §4).
        scope.launch { controller.screen.map { it is Screen.Chat }.distinctUntilChanged().collect { if (it) keepVault() } }
        // 로그아웃한 사이에 담긴 것은 다음 계정에 넘기지 않는다.
        scope.launch {
            controller.screen.collect { if (it !is Screen.Chat && it != Screen.Loading && it != Screen.Offline) dropShared(shareInbox) }
        }
        scope.launch { controller.open(null, restored = false) }
    }

    fun viewController(): UIViewController = ComposeUIViewController(
        // 키보드는 화면의 `imePadding` 이 피한다. 여기서 화면을 또 밀면 두 번 올라간다.
        configure = { onFocusBehavior = OnFocusBehavior.DoNothing },
    ) {
        FollowSystemTextSize {
            DisplayTheme(display) {
                LaunchedEffect(display.theme) { keyWindow().apply(display.theme) }
                CompositionLocalProvider(LocalNotYet provides NOT_YET, LocalPairScanner provides scanner, LocalStoreCheckout provides checkout) {
                    // 아이폰 키보드에는 닫는 키가 없다. 누를 것이 없는 곳을 누르면 닫는다.
                    val focus = LocalFocusManager.current
                    Box(Modifier.pointerInput(focus) { detectTapGestures { focus.clearFocus() } }) {
                        TransferPasteHost {
                            val passkeys = remember { IosPasskeys() }
                            PickleRoot(controller, IosNotifications, passkeys = passkeys, vault = vault, contacts = contacts, calls = calls, pcs = pcs, lock = lock, review = review)
                        }
                    }
                }
            }
        }
    }

    /** 개발용 앱 스킴 링크로 열렸을 때. */
    fun openUrl(url: String) {
        lock.afterUnlock { scope.launch { controller.onLink(url) } }
    }

    /** 위젯에서 눌렀다. 앱 잠금이 켜져 있으면 푼 뒤에 화면이 쓴다. */
    fun openFromWidget(call: Boolean) {
        controller.openFromWidget(if (call) WidgetOpen.Call else WidgetOpen.Chat)
    }

    /** 위젯의 소리 버튼([SoundAction.key]). */
    fun soundAction(key: String) {
        SoundAction.of(key)?.let { sounds?.handle(it) }
    }

    /** iOS 가 백그라운드 새로 고침으로 깨웠다. 끝나면 [done]. */
    fun refreshInBackground(done: () -> Unit) {
        scope.launch {
            try {
                vault.onBackground()
            } finally {
                done()
            }
        }
    }

    private fun keepVault() {
        controller.launch { vault.onForeground() }
        takeShared(shareInbox)?.let { lock.afterUnlock { controller.receive(it) } }
        // 앱이 죽어 멈춘 소리는 앱을 열면 위젯에서도 지운다.
        sounds?.sync()
    }

    private fun signInWithBrowser(url: String) {
        scope.launch {
            try {
                browser.open(url)?.let { controller.onLink(it) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: IllegalStateException) {
                // 창을 열지 못했다. 로그인 화면이 그대로라 다시 누를 수 있다.
            }
        }
    }

    private fun widgetStore(appGroup: String, keychainGroup: String): WidgetStore? {
        if (keychainGroup.isNotEmpty()) {
            // 확장의 `installStamp` 와 같은 값이다.
            val install = NSBundle.mainBundle.bundlePath.split('/').dropLast(1).last()
            fun item(account: String) = GenericPassword("app.pickleclone.widget", account, keychainGroup)
            return KeychainWidgetStore(item("snapshot"), item("sounds"), install)
        }
        return NSFileManager.defaultManager.containerURLForSecurityApplicationGroupIdentifier(appGroup)?.path?.let { FolderWidgetStore("$it/widget") }
    }

    private fun keyWindow(): UIWindow = UIApplication.sharedApplication.connectedScenes
        .filterIsInstance<UIWindowScene>()
        .flatMap { scene -> scene.windows.filterIsInstance<UIWindow>() }
        .first { it.isKeyWindow() }
}
