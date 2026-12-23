package kr.co.sandcorp.pickle.ui.proactive

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.ConnectRequest
import kr.co.sandcorp.pickle.protocol.Connection
import kr.co.sandcorp.pickle.protocol.Connections
import kr.co.sandcorp.pickle.protocol.ProactiveServer
import kr.co.sandcorp.pickle.protocol.cancelSync
import kr.co.sandcorp.pickle.protocol.connections
import kr.co.sandcorp.pickle.protocol.disconnect
import kr.co.sandcorp.pickle.protocol.switchConnection
import kr.co.sandcorp.pickle.vault.Vault

internal const val CONNECTIONS_READY = true

/** 「연결된 앱 및 서비스」의 `editing` 값이 이것으로 시작하면 연결의 하위 화면이다. */
internal const val CONNECT_PAGE = "connect:"

private fun consentPage(provider: String, connectionId: String? = null) = "$CONNECT_PAGE$provider:${connectionId.orEmpty()}"

/**
 * 「연결된 앱 및 서비스」 위쪽의 「연결」(#470). [onOpen] 에 [CONNECT_PAGE] 로 시작하는 값을 주면 [ConnectPage] 가 열린다.
 * 서버의 연결 기능이 꺼져 있으면 아무것도 그리지 않는다.
 */
@Composable
internal fun ConnectSection(vault: Vault, naverReady: Boolean = NAVER_CONNECT_READY, onOpen: (String?) -> Unit) {
    val server = LocalProactive.current.server ?: return
    var attempt by remember { mutableIntStateOf(0) }
    var data by remember { mutableStateOf<Connections?>(null) }
    var accessOff by remember { mutableStateOf(false) }
    LaunchedEffect(server) {
        server.events.collect { if (it.type == "connection.updated" || it.type == "connection.failed") attempt++ }
    }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { attempt++ }
    LaunchedEffect(attempt) {
        (server.sessions.authorized { server.api.connections(it) } as? ApiResult.Ok)?.let { data = it.value }
        accessOff = data?.connections?.isNotEmpty() == true && vault.accessOff()
    }
    val shown = data?.takeIf { it.available.isNotEmpty() || it.connections.isNotEmpty() } ?: return

    Column(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm)) {
        Text(stringResource(R.string.connect_title), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurface)
        if (accessOff) Text(stringResource(R.string.connect_access_off), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        if (shown.connections.isEmpty()) ProactiveEmpty(R.string.connections_empty, Modifier.fillMaxWidth())
        for (connection in shown.connections) {
            ConnectionRow(server, connection, naverReady, onReconnect = { onOpen(consentPage(connection.provider, connection.id)) }) { attempt++ }
        }
        val addable = shown.available.filter { it == ConnectRequest.GOOGLE || (naverReady && it == ConnectRequest.NAVER) }
        if (addable.isNotEmpty()) AddConnection(addable) { onOpen(consentPage(it)) }
    }
}

/** 고를 서비스가 하나면 바로 열고, 둘이면 먼저 고른다. */
@Composable
private fun AddConnection(providers: List<String>, onPick: (String) -> Unit) {
    var choosing by remember { mutableStateOf(false) }
    Box(Modifier.fillMaxWidth()) {
        TextButton(onClick = { providers.singleOrNull()?.let(onPick) ?: run { choosing = true } }, modifier = Modifier.fillMaxWidth()) {
            Text(stringResource(R.string.connect_add))
        }
        DropdownMenu(expanded = choosing, onDismissRequest = { choosing = false }) {
            for (provider in providers) {
                DropdownMenuItem(
                    text = { Text(stringResource(providerName(provider))) },
                    onClick = {
                        choosing = false
                        onPick(provider)
                    },
                )
            }
        }
    }
}

@Composable
internal fun ConnectPage(vault: Vault, page: String, onOpen: (String?) -> Unit) {
    val (provider, connectionId) = page.removePrefix(CONNECT_PAGE).split(':', limit = 2).let { it[0] to it.getOrNull(1)?.ifEmpty { null } }
    Column(Modifier.fillMaxWidth()) {
        Text(
            stringResource(R.string.connect_consent_title, stringResource(providerName(provider))),
            modifier = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.onSurface,
        )
        val request = ConnectRequest(provider, connectionId)
        if (provider == ConnectRequest.NAVER) NaverConnect(vault, request) { onOpen(null) } else ConnectConsent(vault, request) { onOpen(null) }
    }
}

@Composable
private fun ConnectionRow(server: ProactiveServer, connection: Connection, naverReady: Boolean, onReconnect: () -> Unit, onChanged: () -> Unit) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var confirming by remember { mutableStateOf(false) }
    // 서버가 「허용하지 않음」을 알려 주지 않으면 켜 보고 안다.
    var refused by remember(connection.id, connection.status) { mutableStateOf(emptySet<Int>()) }
    val active = connection.status != "disconnecting"

    fun run(onRefused: () -> Unit = {}, call: suspend (String) -> ApiResult<Unit>) {
        if (busy) return
        busy = true
        failed = false
        scope.launch {
            val result = server.sessions.authorized(call)
            if (result is ApiResult.Failure && result.error?.code == "not_granted") onRefused() else failed = result !is ApiResult.Ok
            busy = false
            onChanged()
        }
    }

    Column(Modifier.fillMaxWidth().padding(vertical = PickleTheme.spacing.sm), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs)) {
        Text(connection.accountEmail, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
        val status = when (connection.status) {
            "reconnect" -> R.string.connect_status_reconnect
            "disconnecting" -> R.string.connect_status_disconnecting
            else -> R.string.connect_status_connected
        }
        Note("${stringResource(providerName(connection.provider))} · ${stringResource(status)}")
        if (!active) return@Column
        connection.sync?.let { sync ->
            // 읽을 것을 세기 전이거나 없으면(0/0) 보이지 않는다.
            if (sync.total > 0 && (sync.status == "queued" || sync.status == "reading")) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.connect_reading, sync.done, sync.total), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    TextButton(onClick = { run { server.api.cancelSync(it, connection.id) } }, enabled = !busy) { Text(stringResource(R.string.connect_stop_reading)) }
                }
            } else if (sync.status == "stopped") {
                Note(stringResource(R.string.connect_read_stopped))
            }
        }
        val naver = connection.provider == ConnectRequest.NAVER
        // 네이버는 메일만 있다.
        val sides = listOfNotNull(
            Triple(R.string.connect_mail, connection.mailOn, connection.granted?.mail),
            if (naver) null else Triple(R.string.connect_calendar, connection.calendarOn, connection.granted?.calendar),
        )
        var missing = false
        for ((label, on, granted) in sides) {
            if (granted == false || label in refused) {
                missing = true
                Note(stringResource(R.string.connect_not_granted, stringResource(label)))
            } else {
                Row(
                    Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget).toggleable(value = on, enabled = !busy, role = Role.Switch) { next ->
                        run(onRefused = { refused = refused + label }) {
                            if (label == R.string.connect_mail) server.api.switchConnection(it, connection.id, mailOn = next) else server.api.switchConnection(it, connection.id, calendarOn = next)
                        }
                    },
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(stringResource(label), Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
                    Switch(checked = on, onCheckedChange = null)
                }
            }
        }
        if (failed) Text(stringResource(R.string.connect_change_failed), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        if ((connection.status == "reconnect" || missing) && (!naver || naverReady)) {
            TextButton(onClick = onReconnect, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.connect_again)) }
        }
        TextButton(onClick = { confirming = true }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
            Text(stringResource(R.string.connect_disconnect), color = MaterialTheme.colorScheme.error)
        }
    }

    if (confirming) {
        var deleteMemories by remember { mutableStateOf(false) }
        AlertDialog(
            onDismissRequest = { confirming = false },
            title = { Text(stringResource(R.string.connect_disconnect_confirm, connection.accountEmail)) },
            text = {
                Column {
                    Text(stringResource(R.string.connect_disconnect_chat_stays))
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget).toggleable(value = deleteMemories, role = Role.Checkbox) { deleteMemories = it },
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
                    ) {
                        Checkbox(checked = deleteMemories, onCheckedChange = null)
                        Text(stringResource(R.string.connect_delete_memories))
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    confirming = false
                    val delete = deleteMemories
                    run { server.api.disconnect(it, connection.id, delete) }
                }) { Text(stringResource(R.string.connect_disconnect), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirming = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }
}

@Composable
private fun Note(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}
