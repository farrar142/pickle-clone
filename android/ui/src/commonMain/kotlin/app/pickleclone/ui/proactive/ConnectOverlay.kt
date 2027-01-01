package app.pickleclone.ui.proactive

import androidx.compose.runtime.setValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.mutableStateOf
import app.pickleclone.vault.KeyState
import app.pickleclone.vault.VaultResult
import app.pickleclone.ui.resources.connect_key_required
import app.pickleclone.ui.call.PhoneVerifyHost
import app.pickleclone.ui.NotYet
import app.pickleclone.ui.resources.not_yet_ios
import app.pickleclone.ui.LocalNotYet
import app.pickleclone.ui.BackHandler
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.OverlayScreen
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.ScreenHeader
import app.pickleclone.protocol.ConnectProblem
import app.pickleclone.protocol.ConnectRequest
import app.pickleclone.ui.SecureScreen
import app.pickleclone.ui.peer.LocalContacts
import app.pickleclone.ui.peer.PhonebookPage
import app.pickleclone.ui.peer.rememberPhonebook
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.connect_access_off
import app.pickleclone.ui.resources.connect_consent_title
import app.pickleclone.ui.resources.connect_failed
import app.pickleclone.ui.resources.connect_failed_denied
import app.pickleclone.ui.resources.connect_failed_expired
import app.pickleclone.ui.resources.connect_failed_in_use
import app.pickleclone.ui.resources.connect_failed_naver_login
import app.pickleclone.ui.resources.connect_failed_network
import app.pickleclone.ui.resources.connect_failed_no_scope
import app.pickleclone.ui.resources.connect_failed_wrong_account
import app.pickleclone.ui.resources.connect_problem_account_title
import app.pickleclone.ui.resources.connect_problem_title
import app.pickleclone.ui.resources.phone_calendar_title
import app.pickleclone.ui.resources.phonebook_title
import app.pickleclone.vault.Vault
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

private const val PHONEBOOK_PROVIDER = "phonebook"
private const val PHONE_ACCESS_PREFIX = "phone:"

/** 채팅 카드에서 연 「연결 전 안내」와, App Link·연결 결과의 실패 알림(#470). */
@Composable
fun ConnectOverlay(vault: Vault?) {
    if (vault != null) KeyRefusedNotice(vault)
    val server = LocalProactive.current.server ?: return
    if (vault != null) NaverSetupReceiver(vault, server)
    val flow = server.connect
    LaunchedEffect(server) {
        server.events.collect {
            when (it.type) {
                "connection.updated" -> flow.onUpdated((it.payload["linked"] as? JsonPrimitive)?.contentOrNull)
                "connection.failed" -> flow.onFailed((it.payload["reason"] as? JsonPrimitive)?.contentOrNull, (it.payload["provider"] as? JsonPrimitive)?.contentOrNull)
            }
        }
    }
    val request by flow.request.collectAsState()
    val problem by flow.problem.collectAsState()
    val open = request
    // 휴대폰 캘린더와 주소록은 금고를 쓰지 않는다.
    val calendar = open?.provider == PHONE_CALENDAR_PROVIDER
    val phonebook = open?.provider == PHONEBOOK_PROVIDER
    val access = open?.provider?.takeIf { it.startsWith(PHONE_ACCESS_PREFIX) }?.removePrefix(PHONE_ACCESS_PREFIX)
    if (access != null) PhoneAccessRequest(access, flow::close)
    val phone = calendar || phonebook || access != null
    if (calendar || phonebook) {
        BackHandler(onBack = flow::close)
        OverlayScreen {
            Column(Modifier.fillMaxSize()) {
                if (calendar) {
                    ScreenHeader(stringResource(Res.string.connect_consent_title, stringResource(Res.string.phone_calendar_title)), onBack = flow::close)
                    PhoneCalendarPage(onConnected = flow::close)
                } else {
                    ScreenHeader(stringResource(Res.string.phonebook_title), onBack = flow::close)
                    // 「인증하기」가 이 화면 위에 열린다.
                    PhoneVerifyHost { LocalContacts.current?.phonebook?.let { PhonebookPage(it, rememberPhonebook(it)) } }
                }
            }
        }
    }
    // 키 설정 화면은 아래(채팅)에 뜬다. 그동안 비켜 있는다.
    if (!phone && vault != null && open != null && !vault.setupOpen.collectAsState().value) {
        SecureScreen()
        BackHandler(onBack = flow::close)
        OverlayScreen {
            Column(Modifier.fillMaxSize()) {
                ScreenHeader(stringResource(Res.string.connect_consent_title, stringResource(providerName(open.provider))), onBack = flow::close)
                if (open.provider == ConnectRequest.NAVER) NaverConnect(vault, open, flow::close) else ConnectConsent(vault, open, flow::close)
            }
        }
    }
    // 보관함이 없는 앱은 「연결」을 눌러도 열 화면이 없다.
    if (!phone && vault == null && open != null && NotYet.Vault in LocalNotYet.current) {
        PickleConfirmDialog(stringResource(Res.string.not_yet_ios), confirm = null, onConfirm = {}, onDismiss = flow::close)
    }
    problem?.let {
        val title = flow.account?.let { account -> stringResource(Res.string.connect_problem_account_title, account) } ?: stringResource(Res.string.connect_problem_title)
        PickleConfirmDialog(title, confirm = null, onConfirm = {}, onDismiss = flow::problemShown, message = stringResource(problemText(it)))
    }
}

internal fun problemText(problem: ConnectProblem): StringResource = when (problem) {
    ConnectProblem.Denied -> Res.string.connect_failed_denied
    ConnectProblem.Expired -> Res.string.connect_failed_expired
    ConnectProblem.Failed -> Res.string.connect_failed
    ConnectProblem.Network -> Res.string.connect_failed_network
    ConnectProblem.NoScope -> Res.string.connect_failed_no_scope
    ConnectProblem.InUse -> Res.string.connect_failed_in_use
    ConnectProblem.WrongAccount -> Res.string.connect_failed_wrong_account
    ConnectProblem.AccessOff -> Res.string.connect_access_off
    ConnectProblem.NaverLogin -> Res.string.connect_failed_naver_login
}

/** 키를 만들지 않아 연결하지 못했다. 그 사이에 키를 받았으면 알리지 않는다. */
@Composable
private fun KeyRefusedNotice(vault: Vault) {
    if (!vault.connectRefused.collectAsState().value) return
    var missing by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        val status = vault.status()
        if (status is VaultResult.Ok && status.value.key == KeyState.Ready) vault.connectRefusedShown() else missing = true
    }
    if (missing) PickleConfirmDialog(stringResource(Res.string.connect_key_required), confirm = null, onConfirm = {}, onDismiss = vault::connectRefusedShown)
}
