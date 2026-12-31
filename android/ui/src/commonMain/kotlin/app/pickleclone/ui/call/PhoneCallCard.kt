package app.pickleclone.ui.call

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.ui.Alignment
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.style.TextOverflow
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.Text
import app.pickleclone.interpreter.BundleAction
import app.pickleclone.interpreter.BundleView
import app.pickleclone.interpreter.Value
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.PhoneCall
import app.pickleclone.protocol.endPhoneCall
import app.pickleclone.protocol.PhoneCallDetail
import app.pickleclone.protocol.PhoneLine
import app.pickleclone.protocol.phoneCallDetail
import androidx.compose.runtime.mutableIntStateOf
import app.pickleclone.protocol.answerAction
import app.pickleclone.protocol.approvePhoneCall
import app.pickleclone.protocol.myPhoneNumber
import app.pickleclone.protocol.verifiedPhone
import app.pickleclone.ui.resources.phone_identity_verify_first
import app.pickleclone.ui.resources.phone_identity_verified
import app.pickleclone.designsystem.ResultKind
import app.pickleclone.designsystem.ResultLine
import app.pickleclone.ui.resources.phone_identity_verify_number
import androidx.compose.foundation.layout.fillMaxWidth
import app.pickleclone.ui.BundleCardFrame
import app.pickleclone.ui.askingNotificationOnCall
import app.pickleclone.ui.cardStatus
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveCard
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.card_band_permission
import app.pickleclone.ui.resources.connect_dismiss_failed
import app.pickleclone.ui.resources.peer_mine
import app.pickleclone.ui.resources.schedules_edit
import app.pickleclone.ui.resources.phone_number_save_first
import app.pickleclone.ui.resources.phone_dial_failed
import app.pickleclone.ui.resources.phone_record_open
import app.pickleclone.ui.resources.phone_request_failed
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

private const val SHARE_NUMBER = "shareNumber"
private const val REAL_CARD_VERSION = 3
private const val CARD_LINES = 3
private const val NUMBER_CHANGED = "phone_number_changed"

/** `phone-call-card`: 전화 허락 카드. 연습(명세 07 §8)과 실제(명세 14 §6.4)가 같은 이름의 번들이다. */
@Composable
internal fun PhoneCallCard(card: ProactiveCard) {
    val ui = LocalProactive.current
    val scope = rememberCoroutineScope()
    val askNotification = askingNotificationOnCall()
    val links = LocalUriHandler.current
    var busy by remember { mutableStateOf(false) }
    var failed by remember(card.state) { mutableStateOf<StringResource?>(null) }
    // 한도·차단으로 막힌 까닭(409 `phone_refused`). 카드 패치가 늦어도 바로 보인다.
    var refused by remember { mutableStateOf<String?>(null) }
    val fields = (card.state as? Value.Obj)?.fields.orEmpty()
    // 처음 값은 서버가 정한다.
    var share by rememberSaveable { mutableStateOf((fields["shareDefault"] as? Value.Bool)?.v == true) }
    // 저장한 「내 전화번호」. null 이면 아직 모르거나 없다.
    var myNumber by remember { mutableStateOf<String?>(null) }
    var noNumber by remember { mutableStateOf(false) }
    // 저장한 번호를 카드에서 고치는 중.
    var editing by rememberSaveable { mutableStateOf(false) }
    // 서버가 번호가 바뀌었다고 하면 올려 다시 읽는다.
    var reload by remember { mutableIntStateOf(0) }
    val open = card.state.cardStatus() == "open"
    // 실제 전화 카드는 막힌 까닭을 번들의 자리(버튼에서 먼 위) 대신 「걸기」 바로 위에 그린다.
    val movesWarning = card.bundle.version == REAL_CARD_VERSION
    val warning = if (movesWarning && open) refused ?: (fields["warning"] as? Value.Str)?.v else null
    // 걸기를 누른 카드는 그 전화의 상태를 보인다. 실제 전화는 진행과 멈추는 단추도 보인다. 전화 id 가 없는 옛 카드는 보이지 않는다.
    val callId = (fields["phoneCallId"] as? Value.Str)?.v
    val progress = if (callId != null && card.state.cardStatus() == "done") rememberCardCall(callId) else null
    // 연습 전화는 잡히는 것이 없어 결과(「예약됨」)가 아니라 전화의 상태를 적는다.
    val label = progress?.call?.let { phoneStatusLabel(if (movesWarning) it else it.copy(resultLabel = null)) }
    val shown = when {
        label != null -> Value.Obj(fields + ("warning" to Value.Null) + ("statusText" to Value.Str(label)))
        !movesWarning -> card.state
        else -> Value.Obj(fields + ("warning" to Value.Null))
    }
    // 꺼 두면 상대가 연락할 길이 없는 전화(예약·변경·취소)에만 온다.
    val shareHint = if (open && !share) (fields["shareHint"] as? Value.Str)?.v else null
    // 번호 인증을 켠 서버(명세 17)는 번호를 적는 대신 인증한다.
    var mustVerify by remember { mutableStateOf(false) }
    val verify = LocalPhoneVerify.current
    if (share && open) {
        LaunchedEffect(ui.server, verify?.closed, reload) {
            val server = ui.server ?: return@LaunchedEffect
            val r = server.sessions.authorized { server.api.myPhoneNumber(it) }
            if (r is ApiResult.Ok) {
                mustVerify = server.sessions.authorized { server.api.verifiedPhone(it) } is ApiResult.Ok
                myNumber = r.value.number
                noNumber = r.value.number == null
            }
        }
    }
    fun send(approve: Boolean, call: suspend (String) -> ApiResult<Unit>) {
        val server = ui.server ?: return
        if (busy || !card.armed()) return
        busy = true
        failed = null
        refused = null
        scope.launch {
            val result = server.sessions.authorized { call(it) }
            val error = (result as? ApiResult.Failure)?.error
            if (error?.code == NUMBER_CHANGED) reload++
            val reason = error?.takeIf { it.code == "phone_refused" || it.code == NUMBER_CHANGED }?.message
            if (reason != null) refused = reason
            else if (result !is ApiResult.Ok) failed = if (approve) Res.string.phone_dial_failed else Res.string.connect_dismiss_failed
            busy = false
        }
    }
    // 실패(하루 횟수)는 다시 고를 것이 없어 끝난 카드다.
    val status = if (open) "open" else "done"
    BundleCardFrame(status, Res.string.card_band_permission) { plain ->
        val frame = if (movesWarning) plain.copy(compact = true) else plain
        BundleView(
            card.bundle,
            shown,
            card.now,
            onAction = { action ->
                val server = ui.server
                when (action) {
                    is BundleAction.OpenUrl -> runCatching { links.openUri(action.url) }
                    is BundleAction.ApproveAction -> if (server != null) {
                        val cardVersion = action.cardVersion
                        val wanted = action.wanted
                        askNotification()
                        val seen = myNumber.takeIf { share }
                        send(true) {
                            if (cardVersion != null && wanted != null) {
                                server.api.approvePhoneCall(it, action.actionId, action.version, cardVersion, share, wanted, seen)
                            } else {
                                server.api.answerAction(it, action.actionId, true, action.version)
                            }
                        }
                    }
                    is BundleAction.DismissAction -> if (server != null) send(false) { server.api.answerAction(it, action.actionId, false, action.version) }
                    else -> Unit
                }
            },
            // 알려 주기로 했는데 번호가 아직 없거나 고치는 중이면 저장하기 전에는 걸지 않는다.
            blocked = { share && (myNumber == null || editing) && it is BundleAction.ApproveAction },
            frame = frame,
            switches = mapOf(SHARE_NUMBER to share),
            onSwitch = { name, on -> if (name == SHARE_NUMBER) share = on },
            belowSwitch = { name ->
                val server = ui.server
                if (name != SHARE_NUMBER) return@BundleView
                val number = share && server != null && (myNumber != null || noNumber)
                if (!number && warning == null && shareHint == null) return@BundleView
                // 아래 버튼과 다른 줄만큼 띄운다.
                Column(Modifier.padding(bottom = PickleTheme.spacing.md), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md)) {
                    if (number) {
                        val saved = myNumber
                        if (saved != null && editing && open) {
                            MyNumberInput(server!!, initial = saved, onCancel = { editing = false }) {
                                myNumber = it
                                editing = false
                            }
                        }
                        else if (saved != null) {
                            // 큰 글씨에서는 「수정」이 다음 줄로 간다.
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm), itemVerticalAlignment = Alignment.CenterVertically) {
                                Text(saved, style = MaterialTheme.typography.bodyLarge, softWrap = false, maxLines = 1)
                                // 번호 인증을 켠 서버에서는 인증 화면에서 바꾼다.
                                if (open) PickleButton(stringResource(Res.string.schedules_edit), { if (mustVerify && verify != null) verify.open() else editing = true }, kind = ButtonKind.Text)
                            }
                            if (mustVerify && verify?.verified == true) ResultLine(ResultKind.Succeeded, stringResource(Res.string.phone_identity_verified))
                        }
                        else if (mustVerify && verify != null) {
                            PickleButton(stringResource(Res.string.phone_identity_verify_number), verify.open, Modifier.fillMaxWidth(), ButtonKind.Outline)
                            Text(stringResource(Res.string.phone_identity_verify_first), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        } else {
                            MyNumberInput(server!!) { myNumber = it }
                            // 저장하기 전에는 「걸기」가 꺼져 있다.
                            Text(stringResource(Res.string.phone_number_save_first), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    shareHint?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                    warning?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error) }
                }
            },
        )
        failed?.let { Text(stringResource(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
        progress?.call?.takeIf { movesWarning }?.let { call ->
            val live = isLivePhone(call.status)
            // 통화 중에는 방금 오간 말 몇 줄을 보인다. 전부는 기록에 있다.
            if (live) progress.lines.takeLast(CARD_LINES).forEach { line ->
                val who = if (line.speaker == "pickle") stringResource(Res.string.peer_mine) else call.name
                Text("$who · ${line.text}", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            val open = LocalOpenPhoneRecord.current
            if (open != null && (live || call.calledAt != null)) PickleButton(stringResource(Res.string.phone_record_open), { open(call.id) }, kind = ButtonKind.Text)
            PhoneStopButton(call.status, !progress.busy) { if (card.armed()) progress.stop() }
            if (progress.failed) Text(stringResource(Res.string.phone_request_failed), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        }
    }
}

private class CardCall(val call: PhoneCall?, val lines: List<PhoneLine>, val busy: Boolean, val failed: Boolean, val stop: () -> Unit)

@Composable
private fun rememberCardCall(id: String): CardCall? {
    val server = LocalProactive.current.server ?: return null
    val scope = rememberCoroutineScope()
    var detail by remember(id) { mutableStateOf<PhoneCallDetail?>(null) }
    var version by remember(id) { mutableIntStateOf(0) }
    var busy by remember(id) { mutableStateOf(false) }
    var failed by remember(id) { mutableStateOf(false) }
    ReloadOnPhoneEvents(server, id, version) {
        val r = server.sessions.authorized { server.api.phoneCallDetail(it, id) }
        if (r is ApiResult.Ok) detail = r.value
    }
    return CardCall(detail?.phoneCall, detail?.lines.orEmpty(), busy, failed) {
        if (!busy) {
            busy = true
            failed = false
            scope.launch {
                if (server.sessions.authorized { server.api.endPhoneCall(it, id) } is ApiResult.Ok) version++ else failed = true
                busy = false
            }
        }
    }
}
