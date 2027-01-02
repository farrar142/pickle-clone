package app.pickleclone

import androidx.core.app.NotificationManagerCompat
import android.os.Looper
import android.os.Handler
import android.app.Application
import android.content.res.Configuration
import android.os.Build
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.launch
import app.pickleclone.call.CallService
import app.pickleclone.widget.AndroidWidgetPin
import app.pickleclone.widget.AndroidWidgetSnapshot
import app.pickleclone.widget.updateWidgets
import app.pickleclone.call.LiveKitCallTransport
import app.pickleclone.live.Takeovers
import app.pickleclone.protocol.PHONE_LOCATION_BACKGROUND
import app.pickleclone.protocol.ApiResult
import app.pickleclone.ui.call.CallEntry
import app.pickleclone.ui.call.callEntry
import app.pickleclone.protocol.ChatEngine
import app.pickleclone.protocol.ContactsApi
import app.pickleclone.protocol.WebSocketChatTransport
import app.pickleclone.protocol.PcLinks
import app.pickleclone.protocol.PcsApi
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.SessionStore
import app.pickleclone.protocol.OutboxStore
import app.pickleclone.push.PushNotifier
import app.pickleclone.push.TaskProgressNotifier
import app.pickleclone.protocol.PhonebookApi
import app.pickleclone.ui.peer.AndroidPhonebook
import app.pickleclone.ui.proactive.AndroidPhoneCalendar
import app.pickleclone.ui.proactive.AndroidPhoneData
import app.pickleclone.ui.peer.ContactsUi
import app.pickleclone.ui.peer.PhonebookUi
import app.pickleclone.ui.PcUi
import app.pickleclone.storage.KeystorePhoneKey
import app.pickleclone.storage.SharedPrefsPcStore
import app.pickleclone.ui.AppLanguage
import app.pickleclone.ui.AppLock
import app.pickleclone.ui.Display
import app.pickleclone.ui.uiLanguage
import app.pickleclone.ui.SharedPrefsDisplayStore
import app.pickleclone.storage.SharedPrefsOutboxStore
import app.pickleclone.storage.SharedPrefsSessionStore
import app.pickleclone.vault.BackedUpMasterKeyStore
import app.pickleclone.vault.KeystoreMasterKeyStore
import app.pickleclone.vault.PlayBlockStore
import app.pickleclone.vault.SharedPrefsPendingKeyStore
import app.pickleclone.vault.Vault
import app.pickleclone.vault.VaultApi
import app.pickleclone.vault.nodeVerifier

/** 화면이 돌아가도(회전 등) 로그인 진행 상태가 남도록 컨트롤러를 앱 수명에 둔다. */
open class PickleApp : Application() {
    /** 시험은 가짜 서버와 메모리 저장소로 바꿔 끼운다. */
    internal open val serverUrl: String get() = ServerConfig.BASE_URL

    internal open fun newSessionStore(): SessionStore = SharedPrefsSessionStore(this)

    internal open fun newOutboxStore(): OutboxStore = SharedPrefsOutboxStore(this)

    /** 화면 설정. 활동을 다시 만들어도 같은 것을 쓴다. */
    val display by lazy { Display(SharedPrefsDisplayStore(this), applyLanguage = ::useChosenLanguage) }

    /** 앱 잠금과 화면 가리기. 프로세스에 하나다: 새로 시작하면 잠겨 있다. */
    val lock by lazy {
        AppLock(SharedPrefsDisplayStore(this, "pickle_lock"), now = android.os.SystemClock::elapsedRealtime).also {
            it.onEnabled = { NotificationManagerCompat.from(this).cancelAll() }
        }
    }

    // 화면·푸시·서비스 어느 쪽으로 깨어나든 첫 요청보다 먼저 언어를 적용한다.
    override fun onCreate() {
        super.onCreate()
        display
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        display.refreshLanguage()
        // 글자 크기·휴대폰 언어에 따라 위젯의 이름 줄과 설명이 달라진다.
        updateWidgets(this)
    }

    private val widgetSnapshot by lazy { AndroidWidgetSnapshot(this) }

    private fun useChosenLanguage(language: AppLanguage): String {
        val before = uiLanguage
        val now = applyLanguage(language)
        // 이어진 소켓은 붙을 때의 언어를 쓰고 있어 새로 붙인다.
        if (now != before && lazyController.isInitialized()) controller.chat.resume()
        // 이 함수는 [display] 를 만드는 중에도 불려, 위젯은 다음 차례에 다시 그린다.
        if (now != before) Handler(Looper.getMainLooper()).post { updateWidgets(this) }
        return now
    }

    private val store by lazy { newSessionStore() }
    internal val api by lazy {
        val verdict by lazy { installVerdict(this) }
        PickleApi(serverUrl, integrity = { verdict })
    }
    private val masterKeys by lazy { BackedUpMasterKeyStore(KeystoreMasterKeyStore(this), PlayBlockStore(this)) }
    private val pendingKeys by lazy { SharedPrefsPendingKeyStore(this) }
    private val pcStore by lazy { SharedPrefsPcStore(this) }
    private val outbox by lazy { newOutboxStore() }

    /** 세션이 끝나거나 계정이 바뀔 때 비우는 것. */
    private fun leaveDevice() {
        pendingKeys.pending = null
        outbox.save(emptyList())
        // 푸시로만 깨어난 프로세스에는 컨트롤러가 없다.
        widgetSnapshot.clear()
        phoneData.enabled = phoneData.enabled - PHONE_LOCATION_BACKGROUND
        phoneData.watchLocation(false)
        NotificationManagerCompat.from(this).cancelAll()
        // 세션이 끝나는 것이면 이 기기의 푸시 토큰도 버린다. 서버에 로그아웃이 닿지 않아도 옛 토큰으로는 오지 않는다.
        if (store.load() != null) app.pickleclone.push.Fcm.deleteToken(this)
    }

    internal val sessions by lazy {
        SessionManager(api, store, leaveDevice = ::leaveDevice) { userId ->
            masterKeys.delete(userId)
            pcStore.clear()
            lock.clear()
        }.also { manager ->
            // 저장한 세션을 지운 뒤라, 그 사이에 겹쳐 온 진행 알림도 남지 않는다.
            manager.addOnCleared { TaskProgressNotifier.clear(this) }
        }
    }

    val vault: Vault by lazy {
        Vault(
            VaultApi(serverUrl),
            sessions,
            masterKeys,
            nodeVerifier(BuildConfig.VAULT_NODE_TRUST),
            pendingKeys,
        )
    }

    val contacts: ContactsUi by lazy {
        ContactsUi(
            service = ContactsApi(serverUrl, sessions),
            serverBaseUrl = serverUrl,
            changes = merge(controller.chat.contactsChanged, controller.chat.peerChanged),
            pendingContact = controller.pendingContact,
            onContactLinkShown = controller::contactLinkShown,
            phonebook = PhonebookUi(PhonebookApi(serverUrl, sessions), AndroidPhonebook(this)),
            otherBuild = ServerConfig.OTHER_BUILD,
        )
    }

    val pcs: PcUi by lazy {
        val links = PcLinks(
            PcsApi(serverUrl, sessions),
            KeystorePhoneKey(),
            pcStore,
            displayName = { (sessions.authorized { api.me(it) } as? ApiResult.Ok)?.value?.user?.let { user -> user.name.orEmpty() } },
        )
        PcUi(links, controller.chat.pcsChanged, controller::autonomy, controller.chat.autonomy)
    }

    val calls: CallEntry by lazy {
        callEntry(
            CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate),
            api,
            sessions,
            controller,
            { openMic -> LiveKitCallTransport(this, openMic = openMic) },
            CallService.foreground(this),
            { inAppLanguage().getString(R.string.phone_channel) },
            android.os.SystemClock::elapsedRealtime,
            onCancelled = { PushNotifier(this).seenPhone(it) },
        )
    }

    private val phoneData: AndroidPhoneData by lazy<AndroidPhoneData> {
        AndroidPhoneData(this) { on ->
            val watch = LocationWatch(this)
            if (on) CoroutineScope(Dispatchers.Main.immediate).launch { watch.start(phoneData::location) } else watch.stop()
        }.also { if (PHONE_LOCATION_BACKGROUND in it.enabled) it.watchLocation(true) }
    }

    private val lazyController = lazy {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val chat = ChatEngine(api, sessions, WebSocketChatTransport(serverUrl), CoroutineScope(SupervisorJob() + Dispatchers.Default), outboxStore = outbox, cache = app.pickleclone.protocol.StoreChatCache(store))
        val notifier = PushNotifier(this)
        scope.launch { chat.state.map { it.cards }.distinctUntilChanged().collect { notifier.cancelAnswered(it.values) } }
        scope.launch { chat.pushes.collect { notifier.handle(it) } }
        if (!app.pickleclone.push.Fcm.enabled(this)) {
            scope.launch { chat.state.map { it.cards }.distinctUntilChanged().collect { notifier.cancelFinishedProgress(it) } }
        }
        AppController(
            phoneCalendar = AndroidPhoneCalendar(this),
            phoneData = phoneData,
            api = api,
            sessions = sessions,
            store = store,
            install = InstallInfo(store.deviceId(), Build.MODEL ?: "unknown", BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE.toString()),
            serverBaseUrl = serverUrl,
            otherBuild = ServerConfig.OTHER_BUILD,
            scope = scope,
            takeovers = Takeovers(api, sessions, scope, ServerConfig.LIVE_URL, android.os.SystemClock::elapsedRealtime),
            pushToken = { app.pickleclone.push.Fcm.token(this) },
            taskProgress = { TaskProgressNotifier.channelOn(this) },
            chat = chat,
            widget = widgetSnapshot,
            widgetPin = AndroidWidgetPin(this),
        )
    }

    val controller: AppController by lazyController
}
