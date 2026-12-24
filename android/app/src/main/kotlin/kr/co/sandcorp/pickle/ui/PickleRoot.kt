package kr.co.sandcorp.pickle.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import kr.co.sandcorp.pickle.AppController
import kr.co.sandcorp.pickle.Screen
import kr.co.sandcorp.pickle.designsystem.Progress
import kr.co.sandcorp.pickle.ui.call.CallEntry
import kr.co.sandcorp.pickle.ui.call.CallHost
import kr.co.sandcorp.pickle.ui.call.LocalCall
import kr.co.sandcorp.pickle.ui.call.PhoneHost
import kr.co.sandcorp.pickle.ui.call.openPhoneQuestions
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kr.co.sandcorp.pickle.ui.live.TakeoverHost
import kr.co.sandcorp.pickle.ui.peer.PeerTalkHost
import kr.co.sandcorp.pickle.ui.peer.ContactsUi
import kr.co.sandcorp.pickle.ui.peer.LocalContacts
import kr.co.sandcorp.pickle.ui.proactive.ConnectOverlay
import kr.co.sandcorp.pickle.ui.proactive.LocalProactive
import kr.co.sandcorp.pickle.ui.proactive.ProactiveUi
import kr.co.sandcorp.pickle.vault.Vault

/** 약관 본문이 바뀌면 올린다. 서버는 동의한 판을 그대로 기록한다. */
const val TERMS_VERSION = "2026-12-21"

@Composable
fun PickleRoot(controller: AppController, vault: Vault? = null, contacts: ContactsUi? = null, onLeaveApp: () -> Unit = rememberLeaveApp(), calls: CallEntry? = null, pcs: PcUi? = null, onChangeServer: (() -> Unit)? = null) {
    val screen by controller.screen.collectAsState()
    val keepAccess: suspend () -> Unit = remember(vault) { { vault?.keepAccess() } }
    when (val s = screen) {
        Screen.Loading -> Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            Box(contentAlignment = Alignment.Center) { Progress() }
        }
        // `self` 빌드는 초대·OAuth 없이 접속 코드 하나다.
        is Screen.Invite -> if (onChangeServer != null) SelfCodeScreen(s.error, false, { controller.launch { signInWithCode(it) } }, onChangeServer) else InviteScreen(
            error = s.error,
            busy = s.busy,
            onSubmit = { code -> controller.launch { submitInvite(code) } },
            onHaveAccount = controller::haveAccount,
            linkCode = s.code,
        )
        is Screen.Login -> if (onChangeServer != null) SelfCodeScreen(s.error, s.busy, { controller.launch { signInWithCode(it) } }, onChangeServer) else LoginScreen(
            error = s.error,
            busy = s.busy,
            onProvider = controller::chooseProvider,
            onBack = controller::backToInvite,
        )
        // 온보딩 단계의 뒤로 가기는 앱을 닫지 않고 뒤로 보낸다: 활동이 살아 있어 다시 열면 쓰던 입력이 그대로다(S19).
        // 로그인을 브라우저로 마쳐 뒤로 가기 스택 아래에 Chrome 이 있어도 거기로 끌려가지 않는다.
        is Screen.Terms -> { BackHandler(onBack = onLeaveApp); TermsScreen(s.error, s.busy) { controller.launch { agreeTerms(TERMS_VERSION) } } }
        is Screen.Profile -> { BackHandler(onBack = onLeaveApp); ProfileScreen(s.error, s.busy) { name, birth -> controller.launch { saveProfile(name, birth) } } }
        is Screen.PickleName -> { BackHandler(onBack = onLeaveApp); PickleNameScreen(s.error, s.busy) { name -> controller.launch { namePickle(name) } } }
        is Screen.Setting -> { BackHandler(onBack = onLeaveApp); SettingScreen(s.pickleName) { controller.launch { signOut() } } }
        Screen.Offline -> OfflineScreen(onChangeServer) { controller.launch { retryConnect() } }
        is Screen.Chat -> CompositionLocalProvider(LocalContacts provides contacts, LocalProactive provides ProactiveUi(server = controller.proactive, keepAccess = keepAccess), LocalCall provides calls, LocalPcs provides pcs) { Box {
            val chatRequests = controller.chatRequests.collectAsState().value
            val phoneRecord = calls?.phone?.record?.collectAsState()?.value
            PeerTalkHost(controller.peerTalk, chatRequests, phoneRecord, { calls?.phone?.recordShown() }) { peer ->
            ChatScreen(s.pickleName, controller.chat, controller.archive, controller.bundles, peer = peer, chatRequests = chatRequests, focusCardId = controller.focusCard.collectAsState().value, onCardFocused = controller::cardFocused, loadDevices = controller::devices, notifications = NotificationSetting(controller::notifyTaskDone, controller::setNotifyTaskDone, controller::notifyPeer, controller::setNotifyPeer), permission = PermissionUi(controller::autonomy, controller::applyAutonomy, controller.chat.autonomy), vault = vault, takeovers = controller.takeovers) { controller.launch { signOut(Screen.Login(inviteToken = null)) } }
            }
            TakeoverHost(controller.takeovers)
            ConnectOverlay(vault)
            if (pcs != null) PcCapHost(pcs)
            if (calls != null) CallHost(calls.calls)
            calls?.phone?.let { phone ->
                val online = remember(controller) { controller.chat.state.map { it.helloCount }.distinctUntilChanged() }.collectAsState(0).value
                val questions = remember(controller) { controller.chat.state.map { openPhoneQuestions(it.cards.values) }.distinctUntilChanged() }.collectAsState(emptyList()).value
                PhoneHost(phone, online, questions)
            }
        } }
    }
}

/** 앱을 닫지 않고 작업(task)째 뒤로 보낸다. 활동은 살아 있어 입력 상태가 남는다. */
@Composable
fun rememberLeaveApp(): () -> Unit {
    val context = androidx.compose.ui.platform.LocalContext.current
    return androidx.compose.runtime.remember(context) {
        {
            var c = context
            while (c is android.content.ContextWrapper && c !is android.app.Activity) c = c.baseContext
            (c as? android.app.Activity)?.moveTaskToBack(true)
            Unit
        }
    }
}
