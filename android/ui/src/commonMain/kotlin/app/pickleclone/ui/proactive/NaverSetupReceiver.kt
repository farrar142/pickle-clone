package app.pickleclone.ui.proactive

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleDialog
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ConnectRequest
import app.pickleclone.protocol.PendingNaverSetup
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.dropNaverSetup
import app.pickleclone.protocol.naverSetupSealed
import app.pickleclone.ui.SecureField
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.connect_access_off
import app.pickleclone.ui.resources.connect_access_on
import app.pickleclone.ui.resources.connect_agree
import app.pickleclone.ui.resources.connect_naver_address
import app.pickleclone.ui.resources.connect_naver_setup_cancel
import app.pickleclone.vault.NaverSetupKey
import app.pickleclone.vault.Vault
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.stringResource

/** 받아 푼 것. 비밀번호는 메모리에만 둔다. */
private class Received(val setup: PendingNaverSetup, val request: ConnectRequest, val password: String)

/**
 * 설정 맡기기가 만든 앱 비밀번호를 받아 「직접 입력」과 같은 길로 저장한다(명세 21 §10).
 * 앱을 열거나 다시 앞으로 올 때와 서버가 알릴 때 본다. 주소를 못 읽었거나 저장하지 못했으면 창을 띄운다.
 */
@Composable
internal fun NaverSetupReceiver(vault: Vault, server: ProactiveServer) {
    val scope = rememberCoroutineScope()
    val once = remember { Mutex() }
    var held by remember { mutableStateOf<Received?>(null) }
    var address by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<StringResource?>(null) }
    var accessOff by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }

    fun done() {
        server.connect.dropSetup()
        held = null
        error = null
        accessOff = false
    }

    suspend fun save(received: Received, account: String) {
        busy = true
        error = null
        when (val saved = saveNaver(vault, server, received.request, account, received.password, received.setup.taskId)) {
            NaverSaved.Sent -> {
                // 기다리는 입력 화면이 없다. 실패는 알림 창으로 온다.
                server.connect.leaveNaver()
                done()
            }
            NaverSaved.AccessOff -> accessOff = true
            NaverSaved.NeedsKey -> vault.openSetup(forConnect = true)
            is NaverSaved.Failed -> error = saved.text
        }
        busy = false
    }

    suspend fun receive() = once.withLock {
        val pending = server.connect.pendingSetup() ?: return@withLock
        // 작업 상태를 먼저 읽는다. 거꾸로면 그 사이에 끝난 작업의 글을 받기 전에 열쇠를 지운다.
        val running = server.connect.naverSetup()
        val result = server.sessions.authorized { server.api.naverSetupSealed(it, pending.taskId) }
        if (result is ApiResult.Failure && result.status == 404) {
            // 아직 만드는 중이면 기다리고, 작업이 끝났는데 없으면 만료·취소됐다.
            if (running != null && running.taskId != pending.taskId) done()
            return@withLock
        }
        val sealed = (result as? ApiResult.Ok)?.value ?: return@withLock
        val password = NaverSetupKey.decode(pending.key)?.open(sealed.enc, sealed.ct, pending.userId, pending.taskId) ?: return@withLock done()
        val request = ConnectRequest(ConnectRequest.NAVER, sealed.connectionId, pending.actionId)
        val received = Received(pending, request, password)
        held = received
        sealed.email?.let {
            address = it
            save(received, it)
        }
    }

    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { scope.launch { receive() } }
    LaunchedEffect(server) {
        server.events.collect { if (it.type == "connection.updated" && "naverSetup" in it.payload) receive() }
    }

    val received = held ?: return
    // 주소를 읽어 바로 저장하는 동안에는 띄우지 않는다.
    val account = naverAddress(address)
    if (busy && account != null) return
    PickleDialog(onDismissRequest = {}) {
        Surface(shape = PickleTheme.shapes.card, color = PickleTheme.colors.surfaceRaised) {
            Column(Modifier.fillMaxWidth().padding(PickleTheme.spacing.lg), Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                SectionTitle(stringResource(providerName(ConnectRequest.NAVER)))
                SecureField(address, { address = it }, stringResource(Res.string.connect_naver_address), keyboardType = KeyboardType.Email, enabled = !busy)
                error?.let { ErrorBox(stringResource(it)) }
                if (accessOff) {
                    ErrorBox(stringResource(Res.string.connect_access_off))
                    PickleButton(
                        stringResource(Res.string.connect_access_on),
                        { scope.launch { if (vault.turnOn() == null) accessOff = false } },
                        Modifier.fillMaxWidth(),
                        ButtonKind.Outline,
                    )
                }
                PickleButton(stringResource(Res.string.connect_agree), { account?.let { scope.launch { save(received, it) } } }, Modifier.fillMaxWidth(), enabled = !busy && account != null)
                PickleButton(
                    stringResource(Res.string.connect_naver_setup_cancel),
                    {
                        scope.launch {
                            server.sessions.authorized { server.api.dropNaverSetup(it, received.setup.taskId) }
                            done()
                        }
                    },
                    Modifier.fillMaxWidth(),
                    ButtonKind.Text,
                )
            }
        }
    }
}
