package app.pickleclone.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleDisc
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.Text
import app.pickleclone.ui.peer.QrImage
import app.pickleclone.ui.peer.QrScanBlocked
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.close
import app.pickleclone.ui.resources.confirm
import app.pickleclone.ui.resources.qr_unavailable
import app.pickleclone.ui.resources.transfer_again
import app.pickleclone.ui.resources.transfer_cannot_undo
import app.pickleclone.ui.resources.transfer_claiming
import app.pickleclone.ui.resources.transfer_confirm_title
import app.pickleclone.ui.resources.transfer_confirm_warning
import app.pickleclone.ui.resources.transfer_continue
import app.pickleclone.ui.resources.transfer_device_failed
import app.pickleclone.ui.resources.transfer_expired
import app.pickleclone.ui.resources.transfer_key_differs
import app.pickleclone.ui.resources.transfer_location
import app.pickleclone.ui.resources.transfer_model
import app.pickleclone.ui.resources.transfer_nearby
import app.pickleclone.ui.resources.transfer_need_lock
import app.pickleclone.ui.resources.transfer_network
import app.pickleclone.ui.resources.transfer_network_failed
import app.pickleclone.ui.resources.transfer_not_found
import app.pickleclone.ui.resources.transfer_off
import app.pickleclone.ui.resources.transfer_other_account
import app.pickleclone.ui.resources.transfer_other_device
import app.pickleclone.ui.resources.transfer_permission
import app.pickleclone.ui.resources.transfer_qr
import app.pickleclone.ui.resources.transfer_rationale
import app.pickleclone.ui.resources.transfer_rationale_location
import app.pickleclone.ui.resources.transfer_reauth
import app.pickleclone.ui.resources.transfer_receive_failed
import app.pickleclone.ui.resources.transfer_receive_guide
import app.pickleclone.ui.resources.transfer_received
import app.pickleclone.ui.resources.transfer_retry_later
import app.pickleclone.ui.resources.transfer_scan_again
import app.pickleclone.ui.resources.transfer_searching
import app.pickleclone.ui.resources.transfer_send
import app.pickleclone.ui.resources.transfer_sent
import app.pickleclone.ui.resources.transfer_settings
import app.pickleclone.ui.resources.sign_out
import app.pickleclone.ui.resources.transfer_sign_in
import app.pickleclone.ui.resources.transfer_signed_in
import app.pickleclone.ui.resources.transfer_stale
import app.pickleclone.ui.resources.transfer_unconfirmed
import app.pickleclone.ui.resources.transfer_unlock
import app.pickleclone.ui.resources.transfer_unsupported_holder
import app.pickleclone.ui.resources.transfer_unsupported_new
import app.pickleclone.vault.KeyReceiver
import app.pickleclone.vault.KeySender
import app.pickleclone.vault.ProximityException
import app.pickleclone.vault.ReceiveState
import app.pickleclone.vault.SendFailure
import app.pickleclone.vault.SendState
import app.pickleclone.vault.Vault
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.datetime.TimeZone
import kotlinx.datetime.toLocalDateTime
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.stringResource
import kotlin.time.Instant

/** 새 기기: QR 을 띄우고 키를 받는다(명세 13). */
@Composable
fun KeyReceiveScreen(vault: Vault, onClose: () -> Unit, onSignInAgain: () -> Unit) {
    val device = LocalTransferDevice.current ?: platformTransferDevice()
    val signals = LocalTransferSignals.current
    val foreground = rememberForeground()
    BackHandler { onClose() }
    SecureScreen()
    KeepScreenOn()

    Prepared(device, TransferRole.NEW_DEVICE, onClose) { retry, blocked ->
        val receiver = remember { KeyReceiver(vault, device.link, device.model, signals, foreground) }
        LaunchedEffect(receiver) { receiver.run() }
        val state by receiver.state.collectAsState()
        val shown = state
        DisposableEffect(shown) {
            device.qrShown((shown as? ReceiveState.Showing)?.qr)
            onDispose { device.qrShown(null) }
        }
        when (shown) {
            ReceiveState.Preparing -> TransferFrame(onClose) { Progress() }
            is ReceiveState.Showing -> TransferFrame(onClose) {
                QrImage(shown.qr, stringResource(Res.string.transfer_qr))
                Body(if (shown.claimed) Res.string.transfer_other_device else Res.string.transfer_receive_guide)
            }
            is ReceiveState.Ended -> TransferFrame(onClose, dock = { Action(Res.string.transfer_again, retry) }) {
                Title(if (shown.expired) Res.string.transfer_expired else Res.string.transfer_receive_failed)
            }
            ReceiveState.Reauth -> TransferFrame(
                onClose,
                dock = { Action(Res.string.transfer_sign_in) { vault.rememberReceive(); onSignInAgain() } },
            ) { Title(Res.string.transfer_reauth) }
            is ReceiveState.Blocked -> blocked(shown.reason)
            ReceiveState.Done -> TransferFrame(onClose = null, dock = { Action(Res.string.confirm, onClose) }) {
                PickleDisc(PickleTheme.sizes.pickleKey)
                Title(Res.string.transfer_received)
            }
        }
    }
}

/** 키를 가진 기기: QR 을 찍고 확인한 뒤 보낸다(명세 13). */
@Composable
fun KeySendScreen(vault: Vault, onClose: () -> Unit, onSignOut: () -> Unit = {}) {
    val device = LocalTransferDevice.current ?: platformTransferDevice()
    val signals = LocalTransferSignals.current
    val foreground = rememberForeground()
    SecureScreen()
    KeepScreenOn()

    Prepared(device, TransferRole.HOLDER, onClose) { retry, blocked ->
        val sender = remember { KeySender(vault, device.link, signals, foreground) }
        var scanBlocked by remember { mutableStateOf<StringResource?>(null) }
        LaunchedEffect(sender) {
            try {
                if (!sender.run { checkNotNull(device.scanner).scan() }) onClose()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                scanBlocked = (e as? QrScanBlocked)?.reason ?: Res.string.qr_unavailable
            }
        }
        val state by sender.state.collectAsState()
        val shown = state
        val why = scanBlocked
        if (why != null) {
            TransferFrame(onClose) { Title(why) }
        } else {
            when (shown) {
                SendState.Scanning -> TransferFrame(onClose) { Progress() }
                SendState.Claiming -> TransferFrame(onClose) {
                    Progress()
                    Body(Res.string.transfer_claiming)
                }
                is SendState.Confirm -> SendConfirm(shown, device, onCancel = onClose, onSend = sender::send)
                // 계정이 다르면 다시 찍어도 같다. 로그아웃해 새 기기와 같은 계정으로 들어온다.
                is SendState.Failed -> TransferFrame(
                    onClose,
                    dock = {
                        if (shown.why == SendFailure.OTHER_ACCOUNT) Action(Res.string.sign_out, onSignOut) else Action(Res.string.transfer_scan_again, retry)
                    },
                ) {
                    Title(shown.why.message)
                }
                is SendState.Blocked -> blocked(shown.reason)
                SendState.Sent -> TransferFrame(onClose = null, dock = { Action(Res.string.confirm, onClose) }) {
                    PickleDisc(PickleTheme.sizes.pickleKey)
                    Title(Res.string.transfer_sent)
                }
            }
        }
    }
}

private val SendFailure.message: StringResource
    get() = when (this) {
        SendFailure.STALE_QR -> Res.string.transfer_stale
        SendFailure.OTHER_ACCOUNT -> Res.string.transfer_other_account
        SendFailure.KEY_DIFFERS -> Res.string.transfer_key_differs
        SendFailure.NOT_FOUND -> Res.string.transfer_not_found
        SendFailure.ENDED -> Res.string.transfer_expired
        SendFailure.NETWORK -> Res.string.transfer_network_failed
        SendFailure.DEVICE -> Res.string.transfer_device_failed
        SendFailure.UNCONFIRMED -> Res.string.transfer_unconfirmed
    }

/** 확인 화면(명세 13). 기본 선택은 「취소」다. */
@Composable
fun SendConfirm(state: SendState.Confirm, device: TransferDevice, onCancel: () -> Unit, onSend: () -> Unit) {
    var unlocking by remember { mutableStateOf(false) }
    var needsLock by remember { mutableStateOf(false) }
    BackHandler { onCancel() }
    IntroScreen(
        dock = {
            val wide = Modifier.fillMaxWidth()
            PickleButton(stringResource(Res.string.cancel), onCancel, wide)
            PickleButton(
                stringResource(Res.string.transfer_send),
                { if (device.hasScreenLock()) unlocking = true else needsLock = true },
                wide,
                ButtonKind.OutlineDanger,
                enabled = state.nearby && !state.sending && !unlocking,
            )
        },
    ) {
        Title(Res.string.transfer_confirm_title)
        Text(stringResource(Res.string.transfer_confirm_warning), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
        Text(
            stringResource(if (state.nearby) Res.string.transfer_nearby else Res.string.transfer_searching),
            style = MaterialTheme.typography.titleMedium,
        )
        Column {
            ListRow(stringResource(Res.string.transfer_model), detail = state.claim.model)
            ListRow(stringResource(Res.string.transfer_signed_in), detail = localTime(state.claim.signedInAt))
        }
        if (state.claim.differentNetwork) {
            Text(stringResource(Res.string.transfer_network), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
        }
        if (needsLock) Text(stringResource(Res.string.transfer_need_lock), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
        Text(stringResource(Res.string.transfer_cannot_undo), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
    }
    if (unlocking) {
        LocalDeviceUnlock.current.Prompt(stringResource(Res.string.transfer_unlock)) {
            unlocking = false
            if (it) onSend()
        }
    }
}

/** 서버의 시각을 이 기기의 시간대로. 읽지 못하면 받은 그대로. */
internal fun localTime(iso: String): String = runCatching {
    Instant.parse(iso).toLocalDateTime(TimeZone.currentSystemDefault()).monthDayTime()
}.getOrDefault(iso)

private typealias BlockedContent = @Composable (ProximityException.Reason) -> Unit

/** 권한이 없으면 까닭을 먼저 보이고, 블루투스를 확인한 뒤에 [content] 를 그린다. `retry` 는 확인부터 다시 한다. */
@Composable
private fun Prepared(device: TransferDevice, role: TransferRole, onClose: () -> Unit, content: @Composable (retry: () -> Unit, blocked: BlockedContent) -> Unit) {
    var asked by remember { mutableStateOf(!device.needsPermission(role)) }
    var attempt by remember { mutableIntStateOf(0) }
    var checked by remember(attempt) { mutableStateOf<Pair<Boolean, ProximityException.Reason?>>(false to null) }
    val retry: () -> Unit = { attempt++ }
    val blocked: BlockedContent = { reason ->
        TransferFrame(
            onClose,
            dock = {
                if (reason == ProximityException.Reason.PERMISSION || reason == ProximityException.Reason.LOCATION_OFF) {
                    Action(Res.string.transfer_settings) { device.openSettings(reason) }
                }
                if (reason != ProximityException.Reason.UNSUPPORTED) Action(Res.string.transfer_scan_again.takeIf { role == TransferRole.HOLDER } ?: Res.string.transfer_again, retry)
            },
        ) {
            Body(
                when (reason) {
                    ProximityException.Reason.OFF -> Res.string.transfer_off
                    ProximityException.Reason.PERMISSION -> Res.string.transfer_permission
                    ProximityException.Reason.LOCATION_OFF -> Res.string.transfer_location
                    ProximityException.Reason.FAILED -> Res.string.transfer_retry_later
                    ProximityException.Reason.UNSUPPORTED ->
                        if (role == TransferRole.HOLDER) Res.string.transfer_unsupported_holder else Res.string.transfer_unsupported_new
                },
            )
        }
    }
    if (!asked) {
        TransferFrame(onClose, dock = { Action(Res.string.transfer_continue) { asked = true } }) {
            Body(Res.string.transfer_rationale)
            if (role == TransferRole.NEW_DEVICE && device.scanNeedsLocation) Body(Res.string.transfer_rationale_location)
        }
        return
    }
    LaunchedEffect(attempt) { checked = true to device.prepare(role) }
    val (done, reason) = checked
    when {
        !done -> TransferFrame(onClose) { Progress() }
        reason != null -> blocked(reason)
        else -> content(retry, blocked)
    }
}

@Composable
private fun TransferFrame(onClose: (() -> Unit)?, dock: @Composable ColumnScope.() -> Unit = {}, content: @Composable ColumnScope.() -> Unit) {
    IntroScreen(
        dock = {
            dock()
            if (onClose != null) PickleButton(stringResource(Res.string.close), onClose, Modifier.fillMaxWidth(), ButtonKind.Text)
        },
        align = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(PickleTheme.spacing.lg), Alignment.CenterHorizontally, content)
    }
}

@Composable
private fun Action(label: StringResource, onClick: () -> Unit) = PickleButton(stringResource(label), onClick, Modifier.fillMaxWidth())

@Composable
private fun Title(text: StringResource) =
    Text(stringResource(text), style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurface, textAlign = TextAlign.Center)

@Composable
private fun Body(text: StringResource) =
    Text(stringResource(text), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface, textAlign = TextAlign.Center)

/** 앱이 앞에 있는가(안드로이드 `onStop`, 아이폰 `didEnterBackground` 면 아니다). */
@Composable
private fun rememberForeground(): StateFlow<Boolean> {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val scope = rememberCoroutineScope()
    return remember(lifecycle) {
        lifecycle.currentStateFlow
            .map { it.isAtLeast(Lifecycle.State.STARTED) }
            .stateIn(scope, SharingStarted.Eagerly, lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED))
    }
}
