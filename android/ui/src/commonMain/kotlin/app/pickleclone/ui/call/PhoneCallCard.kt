package app.pickleclone.ui.call

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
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
import app.pickleclone.designsystem.Text
import app.pickleclone.interpreter.BundleAction
import app.pickleclone.interpreter.BundleView
import app.pickleclone.interpreter.Value
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.PhoneCall
import app.pickleclone.protocol.endPhoneCall
import app.pickleclone.protocol.phoneCall
import app.pickleclone.protocol.phoneCalls
import androidx.compose.runtime.mutableIntStateOf
import kotlin.time.Instant
import app.pickleclone.protocol.answerAction
import app.pickleclone.protocol.approvePhoneCall
import app.pickleclone.protocol.myPhoneNumber
import app.pickleclone.ui.BundleCardFrame
import app.pickleclone.ui.cardStatus
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveCard
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.card_band_permission
import app.pickleclone.ui.resources.connect_dismiss_failed
import app.pickleclone.ui.resources.phone_dial_failed
import app.pickleclone.ui.resources.phone_request_failed
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

private const val SHARE_NUMBER = "shareNumber"
private const val REAL_CARD_VERSION = 3

/** `phone-call-card`: 전화 허락 카드. 연습(명세 07 §8)과 실제(명세 14 §6.4)가 같은 이름의 번들이다. */
@Composable
internal fun PhoneCallCard(card: ProactiveCard) {
    val ui = LocalProactive.current
    val scope = rememberCoroutineScope()
    val links = LocalUriHandler.current
    var busy by remember { mutableStateOf(false) }
    var failed by remember(card.state) { mutableStateOf<StringResource?>(null) }
    // 한도·차단으로 막힌 까닭(409 `phone_refused`). 카드 패치가 늦어도 바로 보인다.
    var refused by remember { mutableStateOf<String?>(null) }
    var share by rememberSaveable { mutableStateOf(false) }
    // 저장한 「내 전화번호」. null 이면 아직 모르거나 없다.
    var myNumber by remember { mutableStateOf<String?>(null) }
    var noNumber by remember { mutableStateOf(false) }
    val open = card.state.cardStatus() == "open"
    // 실제 전화 카드는 막힌 까닭을 번들의 자리(버튼에서 먼 위) 대신 「걸기」 바로 위에 그린다.
    val fields = (card.state as? Value.Obj)?.fields.orEmpty()
    val movesWarning = card.bundle.version == REAL_CARD_VERSION
    val warning = if (movesWarning && open) refused ?: (fields["warning"] as? Value.Str)?.v else null
    // 걸기를 누른 실제 전화 카드는 그 전화의 진행과 멈추는 단추를 보인다.
    val progress = if (movesWarning && card.state.cardStatus() == "done") {
        rememberCardCall((fields["number"] as? Value.Str)?.v.orEmpty(), card.createdAt)
    } else {
        null
    }
    val label = progress?.call?.let { phoneStatusLabel(it) }
    val shown = when {
        !movesWarning -> card.state
        label != null -> Value.Obj(fields + ("warning" to Value.Null) + ("statusText" to Value.Str(label)))
        else -> Value.Obj(fields + ("warning" to Value.Null))
    }
    if (share && open) {
        LaunchedEffect(ui.server) {
            val server = ui.server ?: return@LaunchedEffect
            val r = server.sessions.authorized { server.api.myPhoneNumber(it) }
            if (r is ApiResult.Ok) {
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
            val reason = (result as? ApiResult.Failure)?.error?.takeIf { it.code == "phone_refused" }?.message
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
                        send(true) {
                            if (cardVersion != null && wanted != null) {
                                server.api.approvePhoneCall(it, action.actionId, action.version, cardVersion, share, wanted)
                            } else {
                                server.api.answerAction(it, action.actionId, true, action.version)
                            }
                        }
                    }
                    is BundleAction.DismissAction -> if (server != null) send(false) { server.api.answerAction(it, action.actionId, false, action.version) }
                    else -> Unit
                }
            },
            // 알려 주기로 했는데 번호가 아직 없으면 저장하기 전에는 걸지 않는다.
            blocked = { share && myNumber == null && it is BundleAction.ApproveAction },
            frame = frame,
            switches = mapOf(SHARE_NUMBER to share),
            onSwitch = { name, on -> if (name == SHARE_NUMBER) share = on },
            belowSwitch = { name ->
                val server = ui.server
                if (name != SHARE_NUMBER) return@BundleView
                val number = share && server != null && (myNumber != null || noNumber)
                if (!number && warning == null) return@BundleView
                // 아래 버튼과 다른 줄만큼 띄운다.
                Column(Modifier.padding(bottom = PickleTheme.spacing.md), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md)) {
                    if (number) {
                        val saved = myNumber
                        if (saved != null) Text(saved, style = MaterialTheme.typography.bodyLarge, softWrap = false, maxLines = 1)
                        else MyNumberInput(server!!) { myNumber = it }
                    }
                    warning?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error) }
                }
            },
        )
        failed?.let { Text(stringResource(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
        progress?.call?.let { call ->
            PhoneStopButton(call.status, !progress.busy) { if (card.armed()) progress.stop() }
            if (progress.failed) Text(stringResource(Res.string.phone_request_failed), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        }
    }
}

private class CardCall(val call: PhoneCall?, val busy: Boolean, val failed: Boolean, val stop: () -> Unit)

/** 카드와 전화 행은 서버가 같은 때에 만든다. 카드 상태에는 전화 id 가 없어 번호와 만든 때로 찾는다. */
private const val SAME_REQUEST_SECONDS = 60L

@Composable
private fun rememberCardCall(number: String, cardCreatedAt: String): CardCall? {
    val server = LocalProactive.current.server ?: return null
    val made = remember(cardCreatedAt) { runCatching { Instant.parse(cardCreatedAt) }.getOrNull() } ?: return null
    val scope = rememberCoroutineScope()
    var id by rememberSaveable { mutableStateOf<String?>(null) }
    var call by remember { mutableStateOf<PhoneCall?>(null) }
    var version by remember { mutableIntStateOf(0) }
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    ReloadOnPhoneEvents(server, null, version) {
        val known = id
        val found = if (known != null) {
            (server.sessions.authorized { server.api.phoneCall(it, known) } as? ApiResult.Ok)?.value
        } else {
            (server.sessions.authorized { server.api.phoneCalls(it) } as? ApiResult.Ok)?.value
                ?.filter { !it.practice && !it.inbound && it.number == number }
                ?.mapNotNull { c -> runCatching { (Instant.parse(c.createdAt) - made).absoluteValue.inWholeSeconds }.getOrNull()?.let { c to it } }
                ?.filter { it.second <= SAME_REQUEST_SECONDS }
                ?.minByOrNull { it.second }?.first
        }
        if (found != null) {
            id = found.id
            call = found
        }
    }
    return CardCall(call, busy, failed) {
        val target = id
        if (target != null && !busy) {
            busy = true
            failed = false
            scope.launch {
                if (server.sessions.authorized { server.api.endPhoneCall(it, target) } is ApiResult.Ok) version++ else failed = true
                busy = false
            }
        }
    }
}
