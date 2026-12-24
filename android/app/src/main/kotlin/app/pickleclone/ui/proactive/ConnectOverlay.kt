package app.pickleclone.ui.proactive

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import app.pickleclone.R
import app.pickleclone.designsystem.OverlayScreen
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.ScreenHeader
import app.pickleclone.protocol.ConnectProblem
import app.pickleclone.protocol.ConnectRequest
import app.pickleclone.ui.SecureScreen
import app.pickleclone.vault.Vault

/** 채팅 카드에서 연 「연결 전 안내」와, App Link·연결 결과의 실패 알림(#470). */
@Composable
internal fun ConnectOverlay(vault: Vault?) {
    val server = LocalProactive.current.server ?: return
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
    // 키 설정 화면은 아래(채팅)에 뜬다. 그동안 비켜 있는다.
    if (vault != null && open != null && !vault.setupOpen.collectAsState().value) {
        SecureScreen()
        BackHandler(onBack = flow::close)
        OverlayScreen {
            Column(Modifier.fillMaxSize()) {
                ScreenHeader(stringResource(R.string.connect_consent_title, stringResource(providerName(open.provider))), onBack = flow::close)
                if (open.provider == ConnectRequest.NAVER) NaverConnect(vault, open, flow::close) else ConnectConsent(vault, open, flow::close)
            }
        }
    }
    problem?.let {
        val title = flow.account?.let { account -> stringResource(R.string.connect_problem_account_title, account) } ?: stringResource(R.string.connect_problem_title)
        PickleConfirmDialog(title, confirm = null, onConfirm = {}, onDismiss = flow::problemShown, message = stringResource(problemText(it)))
    }
}

internal fun problemText(problem: ConnectProblem): Int = when (problem) {
    ConnectProblem.Denied -> R.string.connect_failed_denied
    ConnectProblem.Expired -> R.string.connect_failed_expired
    ConnectProblem.Failed -> R.string.connect_failed
    ConnectProblem.Network -> R.string.connect_failed_network
    ConnectProblem.NoScope -> R.string.connect_failed_no_scope
    ConnectProblem.InUse -> R.string.connect_failed_in_use
    ConnectProblem.WrongAccount -> R.string.connect_failed_wrong_account
    ConnectProblem.AccessOff -> R.string.connect_access_off
    ConnectProblem.NaverLogin -> R.string.connect_failed_naver_login
}
