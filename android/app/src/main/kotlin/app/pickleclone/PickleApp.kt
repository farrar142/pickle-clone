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
import app.pickleclone.call.CallService
import app.pickleclone.call.LiveKitCallTransport
import app.pickleclone.live.Takeovers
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
import app.pickleclone.push.PushNotifier
import app.pickleclone.protocol.PhonebookApi
import app.pickleclone.ui.peer.AndroidPhonebook
import app.pickleclone.ui.proactive.AndroidPhoneCalendar
import app.pickleclone.ui.peer.ContactsUi
import app.pickleclone.ui.peer.PhonebookUi
import app.pickleclone.ui.PcUi
import app.pickleclone.storage.KeystorePhoneKey
import app.pickleclone.storage.SharedPrefsPcStore
import app.pickleclone.ui.Display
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
class PickleApp : Application() {
    /** 화면 설정. 활동을 다시 만들어도 같은 것을 쓴다. */
    val display by lazy { Display(SharedPrefsDisplayStore(this), languageSelectable = true) }

    private val store by lazy { SharedPrefsSessionStore(this) }
    internal val api by lazy { PickleApi(ServerConfig.BASE_URL) }
    private val masterKeys by lazy { BackedUpMasterKeyStore(KeystoreMasterKeyStore(this), PlayBlockStore(this)) }
    private val pendingKeys by lazy { SharedPrefsPendingKeyStore(this) }
    private val pcStore by lazy { SharedPrefsPcStore(this) }
    private val outbox by lazy { SharedPrefsOutboxStore(this) }
    internal val sessions by lazy {
        SessionManager(api, store) { userId ->
            masterKeys.delete(userId)
            pendingKeys.pending = null
            pcStore.clear()
            outbox.save(emptyList())
        }
    }

    val vault: Vault by lazy {
        Vault(
            VaultApi(ServerConfig.BASE_URL),
            sessions,
            masterKeys,
            nodeVerifier(BuildConfig.VAULT_NODE_PLATFORM),
            pendingKeys,
        )
    }

    val contacts: ContactsUi by lazy {
        ContactsUi(
            service = ContactsApi(ServerConfig.BASE_URL, sessions),
            serverBaseUrl = ServerConfig.BASE_URL,
            changes = merge(controller.chat.contactsChanged, controller.chat.peerChanged),
            pendingContact = controller.pendingContact,
            onContactLinkShown = controller::contactLinkShown,
            phonebook = PhonebookUi(PhonebookApi(ServerConfig.BASE_URL, sessions), AndroidPhonebook(this)),
        )
    }

    val pcs: PcUi by lazy {
        val links = PcLinks(
            PcsApi(ServerConfig.BASE_URL, sessions),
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
            inAppLanguage().getString(R.string.phone_channel),
            android.os.SystemClock::elapsedRealtime,
            onCancelled = { PushNotifier(this).seenPhone(it) },
        )
    }

    val controller: AppController by lazy {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val chat = ChatEngine(api, sessions, WebSocketChatTransport(ServerConfig.BASE_URL), CoroutineScope(SupervisorJob() + Dispatchers.Default), outboxStore = outbox, cache = app.pickleclone.protocol.StoreChatCache(store))
        val notifier = PushNotifier(this)
        scope.launch { chat.state.map { it.cards }.distinctUntilChanged().collect { notifier.cancelAnswered(it.values) } }
        scope.launch { chat.pushes.collect { notifier.handle(it) } }
        AppController(
            phoneCalendar = AndroidPhoneCalendar(this),
            api = api,
            sessions = sessions,
            store = store,
            install = InstallInfo(store.deviceId(), Build.MODEL ?: "unknown", BuildConfig.VERSION_NAME),
            serverBaseUrl = ServerConfig.BASE_URL,
            scope = scope,
            takeovers = Takeovers(api, sessions, scope, ServerConfig.LIVE_URL, android.os.SystemClock::elapsedRealtime),
            pushToken = { app.pickleclone.push.Fcm.token(this) },
            chat = chat,
        )
    }
}
