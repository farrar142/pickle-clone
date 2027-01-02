package app.pickleclone.ui

import app.pickleclone.Passkeys
import app.pickleclone.protocol.ConnectionState
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.drop
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.Lifecycle
import app.pickleclone.interpreter.LocalFileKind
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource
import app.pickleclone.ui.resources.deletion_irreversible
import app.pickleclone.ui.resources.account_sign_in_again
import app.pickleclone.ui.resources.deletion_failed
import app.pickleclone.ui.resources.deletion_reauth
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
import androidx.compose.runtime.SideEffect
import app.pickleclone.designsystem.LocalPickleLook
import app.pickleclone.ui.widget.LocalWidgetPin
import app.pickleclone.ui.look.LocalLookEditor
import app.pickleclone.ui.look.LookEditorUi
import app.pickleclone.ui.widget.LocalWidgetRequests
import app.pickleclone.call.CallPhase
import app.pickleclone.call.PhoneCallController
import app.pickleclone.call.PhonePhase
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import app.pickleclone.AppController
import androidx.compose.runtime.LaunchedEffect
import app.pickleclone.ui.resources.update_required_action
import app.pickleclone.ui.resources.update_required
import androidx.compose.ui.platform.LocalUriHandler
import app.pickleclone.UpdateRequired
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
import app.pickleclone.ui.proactive.LocalPhoneData
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveUi
import app.pickleclone.vault.Vault
import app.pickleclone.ui.call.VoiceChoice
import app.pickleclone.ui.call.VoiceList
import app.pickleclone.ui.call.rememberVoiceChoice

/** 약관 본문이 바뀌면 올린다. 서버는 동의한 판을 그대로 기록한다. */
const val TERMS_VERSION = "2026-12-21"

@Composable
fun PickleRoot(controller: AppController, notifier: Notifier, vault: Vault? = null, contacts: ContactsUi? = null, onLeaveApp: () -> Unit = rememberLeaveApp(), calls: CallEntry? = null, pcs: PcUi? = null, lock: AppLock? = null, review: StoreReview? = null, passkeys: Passkeys? = null) =
    SideSafeArea {
        val screen by controller.screen.collectAsState()
        // 피클 사용 시간은 앞에 켜 둔 동안만 센다.
        controller.phoneDataUi?.let { data ->
            LifecycleStartEffect(data) {
                data.appTime.foreground()
                onStopOrDispose { data.appTime.background() }
            }
        }
        val phone = calls?.phone
        val ringing = phone?.state?.collectAsState()?.value != null
        if (lock != null) SideEffect { lock.busy = { callInFront(controller, calls) } }
        LockLayer(
            lock,
            onLeaveApp,
            aboveShown = screen is Screen.Chat && ringing,
            above = { if (screen is Screen.Chat && phone != null) CompositionLocalProvider(LocalNotifier provides notifier) { IncomingPhone(controller, phone) } },
            onSignOut = { controller.launch { signOut(Screen.Login(inviteToken = null)) } },
        ) {
            SideEffect { lock?.onLeaveLocked = controller.widgetRequests::clear }
            CompositionLocalProvider(LocalLookEditor provides remember(controller) { LookEditorUi(controller::lookEnabled, controller::saveLook) }, LocalPickleLook provides controller.look.collectAsState().value, LocalWidgetRequests provides controller.widgetRequests, LocalIncoming provides remember(controller) { IncomingUi(controller.incoming, controller::consumed) }, LocalWidgetPin provides controller.widgetPin, LocalAppLock provides lock, LocalFileKind provides { mime, name -> fileKind(mime, name) }, LocalStoreReview provides review, LocalPasskeys provides passkeys) { Screens(controller, notifier, vault, contacts, onLeaveApp, calls, pcs) }
            controller.otherBuildLink.collectAsState().value?.let { OtherBuildDialog(it, controller::closeOtherBuildLink) }
        }
    }

/** 통화·직접 조작 화면이 앞에 있는가. 받지 않은 전화는 잠금 위에 뜨므로 세지 않는다. */
private fun callInFront(controller: AppController, calls: CallEntry?): Boolean {
    val call = calls?.calls?.state?.value
    val phone = calls?.phone?.state?.value?.phase
    return (call != null && call.phase != CallPhase.Ended && !call.collapsed) ||
        phone == PhonePhase.Connecting || phone == PhonePhase.Active ||
        controller.takeovers.open.value?.visible == true
}

@Composable
private fun IncomingPhone(controller: AppController, phone: PhoneCallController) {
    val online = remember(controller) { controller.chat.state.map { it.helloCount }.distinctUntilChanged() }.collectAsState(0).value
    val questions = remember(controller) { controller.chat.state.map { openPhoneQuestions(it.cards.values) }.distinctUntilChanged() }.collectAsState(emptyList()).value
    PhoneHost(phone, online, questions)
}

@Composable
private fun Screens(controller: AppController, notifier: Notifier, vault: Vault?, contacts: ContactsUi?, onLeaveApp: () -> Unit, calls: CallEntry?, pcs: PcUi?) {
    val screen by controller.screen.collectAsState()
    val keepAccess: suspend () -> Unit = remember(vault) { { vault?.keepAccess() } }
    LaunchedEffect(controller) { controller.checkVersion(if (osName().startsWith("iOS")) "ios" else "android") }
    controller.updateRequired.collectAsState().value?.let {
        UpdateRequiredScreen(it)
        return
    }
    val suspension = controller.suspension.collectAsState().value
    val scope = rememberCoroutineScope()
    // 서버는 정지하며 실시간 연결을 끊는다. 붙어 있다가 끊긴 때와 앱으로 돌아온 때에 읽는다.
    LaunchedEffect(controller) {
        controller.chat.state.map { it.connection == ConnectionState.Online }.distinctUntilChanged()
            .drop(1).filter { !it }.collect { controller.checkSuspension() }
    }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        if (screen !is Screen.Loading || suspension != null) scope.launch { controller.checkSuspension() }
    }
    if (suspension != null) {
        LaunchedEffect(Unit) { calls?.calls?.end() }
        CompositionLocalProvider(LocalAccountDeletion provides remember(controller) { controller.accountDeletionUi() }) {
            SuspendedScreen(suspension, { controller.launch { checkSuspension() } }, { controller.launch { signOut(Screen.Login(inviteToken = null)) } }, onLeaveApp)
        }
        return
    }
    when (val s = screen) {
        Screen.Loading -> Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            Box(contentAlignment = Alignment.Center) { Progress() }
        }
        is Screen.Invite, is Screen.Login, is Screen.Email, is Screen.Phone, is Screen.Mfa -> {
            val ways by controller.loginWays.collectAsState()
            SignIn(s, ways, remember(controller) { controller.signInActions() }, controller.waitlisted.collectAsState().value)
            val endedBy by controller.signedOutBy.collectAsState()
            endedBy?.let { SignedOutNotice(it, controller::dismissSignOutReason) }
        }
        // 온보딩 단계의 뒤로 가기는 앱을 닫지 않고 뒤로 보낸다: 활동이 살아 있어 다시 열면 쓰던 입력이 그대로다(S19).
        // 로그인을 브라우저로 마쳐 뒤로 가기 스택 아래에 Chrome 이 있어도 거기로 끌려가지 않는다.
        // 두 단계가 한 화면이라 한 가지에서 그려야 쓰던 값이 남는다.
        is Screen.Terms, is Screen.Profile -> { BackHandler(onBack = onLeaveApp); ProfileStep(controller, s) }
        is Screen.PickleName -> { BackHandler(onBack = onLeaveApp); PickleNameStep(controller, s, keepAccess) }
        is Screen.Welcome -> { BackHandler(onBack = onLeaveApp); WelcomeScreen(controller, s, contacts, keepAccess) }
        is Screen.Setting -> { BackHandler(onBack = onLeaveApp); SettingScreen(s.pickleName) { controller.launch { signOut() } } }
        Screen.Offline -> OfflineScreen { controller.launch { retryConnect() } }
        is Screen.Chat -> CompositionLocalProvider(LocalLinkPreviews provides controller.linkPreviews::preview, LocalFeedbackEmail provides produceState<String?>(null, controller) { value = controller.feedbackEmail() }.value, LocalContacts provides contacts, LocalReports provides rememberReports(controller), LocalNotifier provides notifier, LocalAppVersion provides AppVersion(controller.appVersion, controller.appBuild), LocalProactive provides ProactiveUi(server = controller.proactive, keepAccess = keepAccess), LocalUsage provides rememberUsage(controller.proactive), LocalPhoneCalendar provides controller.phoneCalendar, LocalPhoneData provides controller.phoneDataUi, LocalCall provides calls, LocalDictation provides remember(controller) { DictationUi(controller.dictationServer) }, LocalPcs provides pcs, LocalAccountProfile provides remember(controller) { AccountProfileUi(controller::account, controller::saveAccount) }, LocalAccountDeletion provides remember(controller) { controller.accountDeletionUi() }, LocalSignInReturn provides controller.signInReturn, LocalAccountLogin provides AccountLoginUi(controller.accountLogin) { controller.launch { signOut(Screen.Login(inviteToken = null)) } }, LocalTwoStep provides TwoStepUi(controller.twoStep) { controller.launch { signOut(Screen.Login(inviteToken = null)) } }, LocalDeviceSignOut provides remember(controller) { controller::signOutDevice }) {
            SecurityPolicy(LocalAppLock.current, vault?.revision?.collectAsState()?.value, controller::accountSecurity)
            Box {
            // 잠긴 채로는 승인하지 못한다: 덮개를 푼 뒤에 뜬다.
            if (LocalAppLock.current?.locked != true) LoginRequestPrompt(controller.twoStep)
            val chatRequests = controller.chatRequests.collectAsState().value
            val phoneRecord = calls?.phone?.record?.collectAsState()?.value
            val attachments = remember(controller) { AttachmentUi(controller.attachments, controller.attachmentLibrary) }
            val home = @Composable {
                Box {
                    PeerTalkHost(controller.peerTalk, chatRequests, phoneRecord, { calls?.phone?.recordShown() }) { peer ->
                    HomeScreen(s.pickleName, controller.chat, attachments, controller.archive, controller.bundles, peer = peer, chatRequests = chatRequests, focusCardId = controller.focusCard.collectAsState().value, onCardFocused = controller::cardFocused, loadDevices = controller::devices, notifications = NotificationSetting(controller::notifyTaskDone, controller::setNotifyTaskDone, controller::notifyPeer, controller::setNotifyPeer, controller::notifyAll, controller::setNotifyAll, controller::notifyProgress, controller::setNotifyProgress, controller::notifyFriendRequest, controller::setNotifyFriendRequest, controller::notifyFriendAccept, controller::setNotifyFriendAccept, controller::notifyChat, controller::setNotifyChat, controller::quietHours, controller::setQuietHours, controller::marketing, controller::setMarketing), permission = PermissionUi(controller::autonomy, controller::applyAutonomy, controller.chat.autonomy), vault = vault, takeovers = controller.takeovers) { controller.launch { signOut(Screen.Login(inviteToken = null)) } }
                    }
                    TakeoverHost(controller.takeovers)
                    ConnectOverlay(vault)
                    if (pcs != null) PcCapHost(pcs)
                    ReportOverlay()
                    controller.openProfile.collectAsState().value?.let { UserProfileDialog(it, controller::closeProfile) }
                }
            }
            val review = LocalStoreReview.current
            if (calls != null && review != null) ReviewAfterCall(calls, review, controller.appVersion, controller::storeReviewEnabled)
            if (calls != null) CallHost(calls.calls) { home() } else home()
            // 잠겨 있으면 덮개 위에 그린다.
            if (LocalAppLock.current?.locked != true) calls?.phone?.let { IncomingPhone(controller, it) }
        } }
    }
}

/** 앱을 닫지 않고 뒤로 보낸다. 입력 상태가 남는다. */
@Composable
expect fun rememberLeaveApp(): () -> Unit

private fun AppController.accountDeletionUi() = AccountDeletionUi(::accountDeletionEnabled, ::deletionPreview, ::deleteAccount) { launch { signOut(Screen.Login(inviteToken = null)) } }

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
    passkeyLogin = { passkeys -> launch { passkeyLogin(passkeys) } },
    mfaChoose = { step -> launch { mfaChoose(step) } },
    mfaSubmit = { code -> launch { mfaSubmit(code) } },
    mfaResend = { launch { mfaSendSms() } },
    mfaPoll = { mfaPoll() },
    mfaCancel = { launch { mfaCancel() } },
    startPhone = ::startPhone,
    sendPhoneCode = { number, country -> launch { sendPhoneLoginCode(number, country) } },
    submitPhoneCode = { code -> launch { submitPhoneCode(code) } },
    leavePhone = ::leavePhone,
    startWaitlist = ::startWaitlist,
    leaveWaitlist = { launch { leaveWaitlist() } },
    regionSupported = ::regionSupported,
)

/** 가입의 생년월일 단계. 나이가 모자라면 확인 창을 거쳐 반쯤 만든 계정을 지운다(명세 16 §6·§7). */
@Composable
private fun ProfileStep(controller: AppController, s: Screen) {
    val profile = s as? Screen.Profile
    val terms = s as? Screen.Terms
    var confirming by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var reauth by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    ProfileScreen(profile?.error ?: terms?.error, profile?.busy ?: terms?.busy ?: false, profile?.minAge, onDeleteAccount = if (controller.canDeleteAccount) ({ failed = false; reauth = false; confirming = true }) else null, terms = terms != null) { name, birth, marketing -> controller.launch { signUpProfile(name, birth, TERMS_VERSION, marketing) } }
    if (confirming) {
        PickleConfirmDialog(
            title = stringResource(Res.string.deletion_confirm_title),
            confirm = stringResource(if (reauth) Res.string.account_sign_in_again else Res.string.deletion_confirm),
            onConfirm = {
                if (reauth) controller.launch { signOut(Screen.Login(inviteToken = null)) } else scope.launch {
                    when (controller.deleteAccount(null)) {
                        DeleteOutcome.Accepted -> confirming = false
                        DeleteOutcome.Reauth -> reauth = true
                        else -> failed = true
                    }
                }
            },
            onDismiss = { confirming = false },
            message = stringResource(if (reauth) Res.string.deletion_reauth else if (failed) Res.string.deletion_failed else Res.string.deletion_irreversible),
            danger = true,
        )
    }
}

/** 피클 이름과 목소리. 목소리는 피클이 생긴 뒤에 저장한다. */
@Composable
private fun PickleNameStep(controller: AppController, s: Screen.PickleName, keepAccess: suspend () -> Unit) {
    var picked by rememberSaveable { mutableStateOf<String?>(null) }
    CompositionLocalProvider(LocalProactive provides ProactiveUi(server = controller.proactive, keepAccess = keepAccess)) {
        val saved = rememberVoiceChoice(ready = true)
        val choice = VoiceChoice(saved.voices.copy(voice = picked ?: saved.voices.voice), failed = false) { picked = it }
        PickleNameScreen(s.error, s.busy, voices = { if (choice.offered) VoiceList(choice) }) { name -> controller.launch { namePickle(name, picked) } }
    }
}

/** 최소 판보다 낮은 앱. 뒤로 가기로 지나가지 못한다. */
@Composable
private fun UpdateRequiredScreen(update: UpdateRequired) {
    val uris = LocalUriHandler.current
    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        CenteredState(
            stringResource(Res.string.update_required),
            action = update.url?.let { stringResource(Res.string.update_required_action) },
            onAction = { update.url?.let { runCatching { uris.openUri(it) } } },
        )
    }
}
