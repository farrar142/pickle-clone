package app.pickleclone

import android.app.Application
import android.os.Build
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.launch
import okhttp3.HttpUrl.Companion.toHttpUrl
import app.pickleclone.call.CallBackend
import app.pickleclone.call.CallController
import app.pickleclone.call.CallService
import app.pickleclone.call.LiveKitCallTransport
import app.pickleclone.call.PhoneBackend
import app.pickleclone.call.PhoneCallController
import app.pickleclone.protocol.choosePhoneScript
import app.pickleclone.protocol.declinePhoneCall
import app.pickleclone.protocol.endPhoneCall
import app.pickleclone.protocol.phoneCall
import app.pickleclone.protocol.phoneCallDetail
import app.pickleclone.protocol.phoneCalls
import app.pickleclone.protocol.pickUpPhoneCall
import app.pickleclone.live.Takeovers
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.callAvailability
import app.pickleclone.protocol.createCall
import app.pickleclone.protocol.endCall
import app.pickleclone.ui.call.CallEntry
import app.pickleclone.protocol.ChatEngine
import app.pickleclone.protocol.ContactsApi
import app.pickleclone.protocol.OkHttpChatTransport
import app.pickleclone.protocol.PcLinks
import app.pickleclone.protocol.PcsApi
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.SessionManager
import app.pickleclone.push.KeepAliveService
import app.pickleclone.push.PushNotifier
import app.pickleclone.push.SelfFirebase
import app.pickleclone.ui.peer.ContactsUi
import app.pickleclone.ui.PcUi
import app.pickleclone.storage.KeystorePhoneKey
import app.pickleclone.storage.SharedPrefsPcStore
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
class PickleApp : Application() {
    override fun onCreate() {
        super.onCreate()
        // 클라이언트(lazy)를 만들기 전에 저장한 주소와 지문을 넣는다. 저장 전이면 빈 지문이라 아무 데도 붙지 않는다.
        if (BuildConfig.SELF_SERVER) {
            SelfServer.load(this)
            // 앞서 받은 값으로 시작해야 뒤에서 온 FCM 메시지를 받는다.
            SelfFirebase.load(this)
        }
    }

    private val store by lazy { SharedPrefsSessionStore(this) }
    private val api by lazy { PickleApi(ServerConfig.BASE_URL) }
    private val sessions by lazy { SessionManager(api, store) }

    val vault: Vault by lazy {
        Vault(
            VaultApi(ServerConfig.BASE_URL),
            sessions,
            BackedUpMasterKeyStore(KeystoreMasterKeyStore(this), PlayBlockStore(this)),
            nodeVerifier(BuildConfig.VAULT_NODE_PLATFORM),
            SharedPrefsPendingKeyStore(this),
        )
    }

    val contacts: ContactsUi by lazy {
        ContactsUi(
            service = ContactsApi(ServerConfig.BASE_URL, sessions),
            serverBaseUrl = ServerConfig.BASE_URL,
            changes = merge(controller.chat.contactsChanged, controller.chat.peerChanged),
            pendingContact = controller.pendingContact,
            onContactLinkShown = controller::contactLinkShown,
        )
    }

    val pcs: PcUi by lazy {
        val links = PcLinks(
            PcsApi(ServerConfig.BASE_URL, sessions),
            KeystorePhoneKey(),
            SharedPrefsPcStore(this),
            displayName = { (sessions.authorized { api.me(it) } as? ApiResult.Ok)?.value?.user?.let { user -> user.name.orEmpty() } },
        )
        PcUi(links, controller.chat.pcsChanged, controller::autonomy, controller.chat.autonomy)
    }

    val calls: CallEntry by lazy {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val backend = object : CallBackend {
            override suspend fun create() = sessions.authorized { api.createCall(it) }

            override suspend fun end(callId: String, reason: String) {
                sessions.authorized { api.endCall(it, callId, reason) }
            }
        }
        val controller = controller
        val calls = CallController(scope, backend, { LiveKitCallTransport(this) }, CallService.foreground(this), controller.proactive.events, android.os.SystemClock::elapsedRealtime)
        val phoneBackend = object : PhoneBackend {
            override suspend fun list() = sessions.authorized { api.phoneCalls(it) }

            override suspend fun get(id: String) = sessions.authorized { api.phoneCall(it, id) }

            override suspend fun lines(id: String) = when (val r = sessions.authorized { api.phoneCallDetail(it, id) }) {
                is ApiResult.Ok -> ApiResult.Ok(r.value.lines)
                is ApiResult.Failure -> r
                is ApiResult.NetworkError -> r
            }

            override suspend fun pickUp(id: String) = sessions.authorized { api.pickUpPhoneCall(it, id) }

            override suspend fun decline(id: String) = sessions.authorized { api.declinePhoneCall(it, id) }

            override suspend fun end(id: String) = sessions.authorized { api.endPhoneCall(it, id) }

            override suspend fun script(id: String, script: String) = sessions.authorized { api.choosePhoneScript(it, id, script) }
        }
        val phone = PhoneCallController(
            scope,
            phoneBackend,
            { LiveKitCallTransport(this, openMic = false) },
            CallService.foreground(this),
            controller.proactive.events,
            getString(R.string.phone_channel),
            onCancelled = { PushNotifier(this).seenPhone(it) },
        )
        // 로그아웃하면 통화도 끝낸다.
        scope.launch {
            controller.screen.collect {
                if (it is Screen.Login || it is Screen.Invite) {
                    calls.end()
                    phone.reset()
                }
            }
        }
        CallEntry(calls, phone = phone) { (sessions.authorized { api.callAvailability(it) } as? ApiResult.Ok)?.value }
    }

    val controller: AppController by lazy {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val chat = ChatEngine(api, sessions, OkHttpChatTransport(ServerConfig.BASE_URL.toHttpUrl()), CoroutineScope(SupervisorJob() + Dispatchers.Default), outboxStore = SharedPrefsOutboxStore(this), cache = app.pickleclone.protocol.StoreChatCache(store))
        val notifier = PushNotifier(this)
        scope.launch { chat.state.map { it.cards }.distinctUntilChanged().collect { notifier.cancelAnswered(it.values) } }
        scope.launch { chat.pushes.collect { notifier.handle(it) } }
        AppController(
            api = api,
            sessions = sessions,
            store = store,
            install = InstallInfo(store.deviceId(), Build.MODEL ?: "unknown", BuildConfig.VERSION_NAME),
            serverBaseUrl = ServerConfig.BASE_URL,
            scope = scope,
            takeovers = Takeovers(api, sessions, scope, ServerConfig.LIVE_URL, android.os.SystemClock::elapsedRealtime),
            pushToken = { app.pickleclone.push.Fcm.token(this) },
            chat = chat,
        ).also { controller ->
            if (!BuildConfig.SELF_SERVER) return@also
            scope.launch {
                controller.screen.collect {
                    when (it) {
                        // 서버에 Firebase 가 있으면 FCM 으로, 없으면 연결을 살려 둔다.
                        is Screen.Chat -> {
                            val config = sessions.authorized { token -> api.pushConfig(token, BuildConfig.APPLICATION_ID) }
                            if (config is ApiResult.Ok) SelfFirebase.save(this@PickleApp, config.value.firebase)
                            if (app.pickleclone.push.Fcm.enabled(this@PickleApp)) {
                                KeepAliveService.stop(this@PickleApp)
                                controller.syncPushToken()
                            } else {
                                KeepAliveService.start(this@PickleApp)
                            }
                        }
                        is Screen.Login, is Screen.Invite -> KeepAliveService.stop(this@PickleApp)
                        else -> Unit
                    }
                }
            }
        }
    }
}
