package app.pickleclone.ui

import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource
import app.pickleclone.ui.resources.deletion_irreversible
import app.pickleclone.ui.resources.deletion_failed
import app.pickleclone.ui.resources.deletion_confirm_title
import app.pickleclone.ui.resources.deletion_confirm
import app.pickleclone.ui.resources.Res
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.DeleteOutcome
import androidx.compose.runtime.setValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.mutableStateOf
import app.pickleclone.ui.dictation.DictationUi
import app.pickleclone.ui.dictation.LocalDictation
import androidx.compose.runtime.produceState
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
import app.pickleclone.AppController
import app.pickleclone.Screen
import app.pickleclone.designsystem.Progress
import app.pickleclone.ui.call.CallEntry
import app.pickleclone.ui.call.CallHost
import app.pickleclone.ui.call.LocalCall
import app.pickleclone.ui.call.PhoneHost
import app.pickleclone.ui.call.openPhoneQuestions
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import app.pickleclone.ui.live.TakeoverHost
import app.pickleclone.ui.peer.PeerTalkHost
import app.pickleclone.ui.peer.ContactsUi
import app.pickleclone.ui.peer.LocalContacts
import app.pickleclone.ui.proactive.ConnectOverlay
import app.pickleclone.ui.proactive.LocalPhoneCalendar
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveUi
import app.pickleclone.vault.Vault

/** 약관 본문이 바뀌면 올린다. 서버는 동의한 판을 그대로 기록한다. */
const val TERMS_VERSION = "2026-12-21"

@Composable
fun PickleRoot(controller: AppController, notifier: Notifier, vault: Vault? = null, contacts: ContactsUi? = null, onLeaveApp: () -> Unit = rememberLeaveApp(), calls: CallEntry? = null, pcs: PcUi? = null) =
    SideSafeArea { Screens(controller, notifier, vault, contacts, onLeaveApp, calls, pcs) }

@Composable
private fun Screens(controller: AppController, notifier: Notifier, vault: Vault?, contacts: ContactsUi?, onLeaveApp: () -> Unit, calls: CallEntry?, pcs: PcUi?) {
    val screen by controller.screen.collectAsState()
    val keepAccess: suspend () -> Unit = remember(vault) { { vault?.keepAccess() } }
    when (val s = screen) {
        Screen.Loading -> Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            Box(contentAlignment = Alignment.Center) { Progress() }
        }
        is Screen.Invite, is Screen.Login, is Screen.Email -> {
            val ways by controller.loginWays.collectAsState()
            SignIn(s, ways, remember(controller) { controller.signInActions() })
        }
        // 온보딩 단계의 뒤로 가기는 앱을 닫지 않고 뒤로 보낸다: 활동이 살아 있어 다시 열면 쓰던 입력이 그대로다(S19).
        // 로그인을 브라우저로 마쳐 뒤로 가기 스택 아래에 Chrome 이 있어도 거기로 끌려가지 않는다.
        is Screen.Terms -> { BackHandler(onBack = onLeaveApp); TermsScreen(s.error, s.busy) { controller.launch { agreeTerms(TERMS_VERSION) } } }
        is Screen.Profile -> { BackHandler(onBack = onLeaveApp); ProfileStep(controller, s) }
        is Screen.PickleName -> { BackHandler(onBack = onLeaveApp); PickleNameScreen(s.error, s.busy) { name -> controller.launch { namePickle(name) } } }
        is Screen.Setting -> { BackHandler(onBack = onLeaveApp); SettingScreen(s.pickleName) { controller.launch { signOut() } } }
        Screen.Offline -> OfflineScreen { controller.launch { retryConnect() } }
        is Screen.Chat -> CompositionLocalProvider(LocalFeedbackEmail provides produceState<String?>(null, controller) { value = controller.feedbackEmail() }.value, LocalContacts provides contacts, LocalReports provides rememberReports(controller), LocalNotifier provides notifier, LocalAppVersion provides controller.appVersion, LocalProactive provides ProactiveUi(server = controller.proactive, keepAccess = keepAccess), LocalPhoneCalendar provides controller.phoneCalendar, LocalCall provides calls, LocalDictation provides remember(controller) { DictationUi(controller.dictationServer) }, LocalPcs provides pcs, LocalAccountProfile provides remember(controller) { AccountProfileUi(controller::account, controller::saveAccount) }, LocalAccountDeletion provides remember(controller) { AccountDeletionUi(controller::accountDeletionEnabled, controller::deletionPreview, controller::deleteAccount) { controller.launch { signOut(Screen.Login(inviteToken = null)) } } }, LocalSignInReturn provides controller.signInReturn, LocalAccountLogin provides AccountLoginUi(controller.accountLogin) { controller.launch { signOut(Screen.Login(inviteToken = null)) } }) { Box {
            val chatRequests = controller.chatRequests.collectAsState().value
            val phoneRecord = calls?.phone?.record?.collectAsState()?.value
            val attachments = remember(controller) { AttachmentUi(controller.attachments, controller.attachmentLibrary) }
            val home = @Composable {
                Box {
                    PeerTalkHost(controller.peerTalk, chatRequests, phoneRecord, { calls?.phone?.recordShown() }) { peer ->
                    HomeScreen(s.pickleName, controller.chat, attachments, controller.archive, controller.bundles, peer = peer, chatRequests = chatRequests, focusCardId = controller.focusCard.collectAsState().value, onCardFocused = controller::cardFocused, loadDevices = controller::devices, notifications = NotificationSetting(controller::notifyTaskDone, controller::setNotifyTaskDone, controller::notifyPeer, controller::setNotifyPeer, controller::notifyAll, controller::setNotifyAll), permission = PermissionUi(controller::autonomy, controller::applyAutonomy, controller.chat.autonomy), vault = vault, takeovers = controller.takeovers) { controller.launch { signOut(Screen.Login(inviteToken = null)) } }
                    }
                    TakeoverHost(controller.takeovers)
                    ConnectOverlay(vault)
                    if (pcs != null) PcCapHost(pcs)
                    ReportOverlay()
                }
            }
            if (calls != null) CallHost(calls.calls) { home() } else home()
            calls?.phone?.let { phone ->
                val online = remember(controller) { controller.chat.state.map { it.helloCount }.distinctUntilChanged() }.collectAsState(0).value
                val questions = remember(controller) { controller.chat.state.map { openPhoneQuestions(it.cards.values) }.distinctUntilChanged() }.collectAsState(emptyList()).value
                PhoneHost(phone, online, questions)
            }
        } }
    }
}

/** 앱을 닫지 않고 뒤로 보낸다. 입력 상태가 남는다. */
@Composable
expect fun rememberLeaveApp(): () -> Unit

private fun AppController.signInActions() = SignInActions(
    loadLoginWays = { loadLoginWays() },
    retryLoginWays = { launch { loadLoginWays() } },
    sendCode = { reset, email ->
        launch {
            when {
                reset && email != null -> sendResetCode(email)
                reset -> sendResetCode()
                email != null -> sendSignupCode(email)
                else -> sendSignupCode()
            }
        }
    },
    submitCode = { code, recovery -> launch { submitCode(code, recovery = recovery) } },
    choosePassword = { password -> launch { choosePassword(password) } },
    resetPassword = { code, password, recovery -> launch { resetPassword(code, password, recovery) } },
    recoverySaved = { launch { recoverySaved() } },
    leaveEmail = ::leaveEmail,
    submitInvite = { code -> launch { submitInvite(code) } },
    haveAccount = ::haveAccount,
    passwordLogin = { email, password -> launch { passwordLogin(email, password) } },
    startReset = ::startReset,
    startSignup = ::startSignup,
    chooseProvider = ::chooseProvider,
    backToInvite = ::backToInvite,
)

/** 가입의 생년월일 단계. 나이가 모자라면 확인 창을 거쳐 반쯤 만든 계정을 지운다(명세 16 §6·§7). */
@Composable
private fun ProfileStep(controller: AppController, s: Screen.Profile) {
    var confirming by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    ProfileScreen(s.error, s.busy, s.minAge, onDeleteAccount = if (controller.canDeleteAccount) ({ failed = false; confirming = true }) else null) { name, birth -> controller.launch { saveProfile(name, birth) } }
    if (confirming) {
        PickleConfirmDialog(
            title = stringResource(Res.string.deletion_confirm_title),
            confirm = stringResource(Res.string.deletion_confirm),
            onConfirm = {
                scope.launch {
                    when (controller.deleteAccount(null)) {
                        DeleteOutcome.Accepted -> confirming = false
                        DeleteOutcome.Reauth -> controller.signOut(Screen.Login(inviteToken = null))
                        else -> failed = true
                    }
                }
            },
            onDismiss = { confirming = false },
            message = stringResource(if (failed) Res.string.deletion_failed else Res.string.deletion_irreversible),
            danger = true,
        )
    }
}
