package kr.co.sandcorp.pickle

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
import kr.co.sandcorp.pickle.call.CallBackend
import kr.co.sandcorp.pickle.call.CallController
import kr.co.sandcorp.pickle.call.CallService
import kr.co.sandcorp.pickle.call.LiveKitCallTransport
import kr.co.sandcorp.pickle.call.PhoneBackend
import kr.co.sandcorp.pickle.call.PhoneCallController
import kr.co.sandcorp.pickle.protocol.choosePhoneScript
import kr.co.sandcorp.pickle.protocol.declinePhoneCall
import kr.co.sandcorp.pickle.protocol.endPhoneCall
import kr.co.sandcorp.pickle.protocol.phoneCall
import kr.co.sandcorp.pickle.protocol.phoneCallDetail
import kr.co.sandcorp.pickle.protocol.phoneCalls
import kr.co.sandcorp.pickle.protocol.pickUpPhoneCall
import kr.co.sandcorp.pickle.live.Takeovers
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.callAvailability
import kr.co.sandcorp.pickle.protocol.createCall
import kr.co.sandcorp.pickle.protocol.endCall
import kr.co.sandcorp.pickle.ui.call.CallEntry
import kr.co.sandcorp.pickle.protocol.ChatEngine
import kr.co.sandcorp.pickle.protocol.ContactsApi
import kr.co.sandcorp.pickle.protocol.OkHttpChatTransport
import kr.co.sandcorp.pickle.protocol.PcLinks
import kr.co.sandcorp.pickle.protocol.PcsApi
import kr.co.sandcorp.pickle.protocol.PickleApi
import kr.co.sandcorp.pickle.protocol.SessionManager
import kr.co.sandcorp.pickle.push.PushNotifier
import kr.co.sandcorp.pickle.ui.peer.ContactsUi
import kr.co.sandcorp.pickle.ui.PcUi
import kr.co.sandcorp.pickle.storage.KeystorePhoneKey
import kr.co.sandcorp.pickle.storage.SharedPrefsPcStore
import kr.co.sandcorp.pickle.storage.SharedPrefsOutboxStore
import kr.co.sandcorp.pickle.storage.SharedPrefsSessionStore
import kr.co.sandcorp.pickle.vault.BackedUpMasterKeyStore
import kr.co.sandcorp.pickle.vault.KeystoreMasterKeyStore
import kr.co.sandcorp.pickle.vault.PlayBlockStore
import kr.co.sandcorp.pickle.vault.SharedPrefsPendingKeyStore
import kr.co.sandcorp.pickle.vault.Vault
import kr.co.sandcorp.pickle.vault.VaultApi
import kr.co.sandcorp.pickle.vault.nodeVerifier

/** 화면이 돌아가도(회전 등) 로그인 진행 상태가 남도록 컨트롤러를 앱 수명에 둔다. */
class PickleApp : Application() {
    override fun onCreate() {
        super.onCreate()
        // 클라이언트(lazy)를 만들기 전에 저장한 주소와 지문을 넣는다. 저장 전이면 빈 지문이라 아무 데도 붙지 않는다.
        if (BuildConfig.SELF_SERVER) SelfServer.load(this)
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
        val chat = ChatEngine(api, sessions, OkHttpChatTransport(ServerConfig.BASE_URL.toHttpUrl()), CoroutineScope(SupervisorJob() + Dispatchers.Default), outboxStore = SharedPrefsOutboxStore(this), cache = kr.co.sandcorp.pickle.protocol.StoreChatCache(store))
        val notifier = PushNotifier(this)
        scope.launch { chat.state.map { it.cards }.distinctUntilChanged().collect { notifier.cancelAnswered(it.values) } }
        AppController(
            api = api,
            sessions = sessions,
            store = store,
            install = InstallInfo(store.deviceId(), Build.MODEL ?: "unknown", BuildConfig.VERSION_NAME),
            serverBaseUrl = ServerConfig.BASE_URL,
            scope = scope,
            takeovers = Takeovers(api, sessions, scope, ServerConfig.LIVE_URL, android.os.SystemClock::elapsedRealtime),
            pushToken = { kr.co.sandcorp.pickle.push.Fcm.token(this) },
            chat = chat,
        )
    }
}
