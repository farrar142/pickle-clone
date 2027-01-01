package app.pickleclone.ui.proactive

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ConnectStart
import app.pickleclone.protocol.Finance
import app.pickleclone.protocol.FinanceConnection
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.disconnectFinance
import app.pickleclone.protocol.finance
import app.pickleclone.protocol.setFinancePeerShare
import app.pickleclone.ui.rememberOpenLink
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.connect_disconnect
import app.pickleclone.ui.resources.mcp_reconnect
import app.pickleclone.ui.resources.connect_status_disconnecting
import app.pickleclone.ui.resources.connect_status_reconnect
import app.pickleclone.ui.resources.finance_add
import app.pickleclone.ui.resources.finance_bank
import app.pickleclone.ui.resources.finance_card
import app.pickleclone.ui.resources.finance_disconnect_confirm
import app.pickleclone.ui.resources.finance_failed
import app.pickleclone.ui.resources.finance_investment
import app.pickleclone.ui.resources.finance_title
import app.pickleclone.ui.resources.peer_share_hint_apps
import app.pickleclone.vault.Vault
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/** 「연결된 앱」의 금융 계좌(읽기, 명세 21 §16.36). 업체가 없는 서버에서는 아무것도 그리지 않는다. */
@Composable
fun FinanceSection(vault: Vault) {
    val server = LocalProactive.current.server ?: return
    val returnFailed by server.connect.financeFailed.collectAsState()
    var revision by remember { mutableIntStateOf(0) }
    var data by remember { mutableStateOf<Finance?>(null) }
    LaunchedEffect(server, revision) {
        (server.sessions.authorized { server.api.finance(it) } as? ApiResult.Ok)?.let { data = it.value }
    }
    LaunchedEffect(server) { server.events.collect { if (it.type == "connection.updated") revision++ } }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { revision++ }
    val shown = data?.takeIf { it.available || it.connections.isNotEmpty() } ?: return

    val openLink = rememberOpenLink()
    val scope = rememberCoroutineScope()
    val attempt = remember { McpAttempt(vault) }
    val side = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)

    fun connect() {
        if (attempt.busy) return
        attempt.busy = true
        attempt.error = null
        scope.launch {
            if (attempt.ready()) {
                when (val r = server.connect.startFinance()) {
                    is ConnectStart.Open -> openLink(r.url)
                    is ConnectStart.Failed -> if (r.code == "access_off" || r.code == "key_required") attempt.refused(r.code) else attempt.error = Res.string.finance_failed
                }
            }
            attempt.busy = false
        }
    }

    Column(Modifier.fillMaxWidth()) {
        SectionTitle(stringResource(Res.string.finance_title))
        for (connection in shown.connections) {
            key(connection.id) { FinanceRow(server, connection, shown.available, ::connect) { revision++ } }
        }
        Column(side.padding(top = PickleTheme.spacing.sm), Arrangement.spacedBy(PickleTheme.spacing.sm)) {
            McpProblem(attempt, Res.string.finance_failed.takeIf { returnFailed })
            if (shown.available) PickleButton(stringResource(Res.string.finance_add), ::connect, Modifier.fillMaxWidth(), ButtonKind.Outline, !attempt.busy)
        }
    }
}

@Composable
private fun FinanceRow(server: ProactiveServer, connection: FinanceConnection, available: Boolean, onReconnect: () -> Unit, onChanged: () -> Unit) {
    val scope = rememberCoroutineScope()
    var leaving by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val side = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)

    fun run(action: suspend () -> ApiResult<Unit>) {
        busy = true
        scope.launch {
            failed = action() !is ApiResult.Ok
            busy = false
            onChanged()
        }
    }

    val kinds = mapOf("bank" to stringResource(Res.string.finance_bank), "card" to stringResource(Res.string.finance_card), "investment" to stringResource(Res.string.finance_investment))
    val state = when (connection.status) {
        "reconnect" -> stringResource(Res.string.connect_status_reconnect)
        "disconnecting" -> stringResource(Res.string.connect_status_disconnecting)
        else -> null
    }
    val lines = connection.accounts.map { "${kinds[it.kind].orEmpty()} · ${it.name} ••••${it.last4}" } + listOfNotNull(state)
    ListRow(
        connection.institution,
        detail = lines.joinToString("\n").ifEmpty { null },
        below = {
            Column {
                if (connection.status == "reconnect" && available) PickleButton(stringResource(Res.string.mcp_reconnect), onReconnect, kind = ButtonKind.Text, enabled = !busy)
                if (connection.status != "disconnecting") PickleButton(stringResource(Res.string.connect_disconnect), { leaving = true }, kind = ButtonKind.TextDanger, enabled = !busy)
            }
        },
    )
    if (connection.status == "connected") {
        PeerShareRow(connection.peerShare, !busy, side, Res.string.peer_share_hint_apps) { next ->
            run { server.sessions.authorized { server.api.setFinancePeerShare(it, connection.id, next) } }
        }
    }
    if (failed) Column(side) { ErrorBox(stringResource(Res.string.finance_failed)) }
    if (leaving) {
        PickleConfirmDialog(
            title = stringResource(Res.string.finance_disconnect_confirm, connection.institution),
            confirm = stringResource(Res.string.connect_disconnect),
            onConfirm = {
                leaving = false
                run { server.sessions.authorized { server.api.disconnectFinance(it, connection.id) } }
            },
            onDismiss = { leaving = false },
            dismiss = stringResource(Res.string.cancel),
            danger = true,
        )
    }
}
