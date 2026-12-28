package app.pickleclone.ui.call

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalUriHandler
import app.pickleclone.designsystem.Text
import app.pickleclone.interpreter.BundleAction
import app.pickleclone.interpreter.BundleView
import app.pickleclone.protocol.ApiResult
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
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

private const val SHARE_NUMBER = "shareNumber"

/** `phone-call-card`: 전화 허락 카드. 연습(명세 07 §8)과 실제(명세 14 §6.4)가 같은 이름의 번들이다. */
@Composable
internal fun PhoneCallCard(card: ProactiveCard) {
    val ui = LocalProactive.current
    val scope = rememberCoroutineScope()
    val links = LocalUriHandler.current
    var busy by remember { mutableStateOf(false) }
    var failed by remember(card.state) { mutableStateOf<StringResource?>(null) }
    var share by rememberSaveable { mutableStateOf(false) }
    // 저장한 「내 전화번호」. null 이면 아직 모르거나 없다.
    var myNumber by remember { mutableStateOf<String?>(null) }
    var noNumber by remember { mutableStateOf(false) }
    val open = card.state.cardStatus() == "open"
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
        scope.launch {
            val result = server.sessions.authorized { call(it) }
            if (result !is ApiResult.Ok) failed = if (approve) Res.string.phone_dial_failed else Res.string.connect_dismiss_failed
            busy = false
        }
    }
    // 실패(하루 횟수)는 다시 고를 것이 없어 끝난 카드다.
    val status = if (open) "open" else "done"
    BundleCardFrame(status, Res.string.card_band_permission) { frame ->
        BundleView(
            card.bundle,
            card.state,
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
                if (name == SHARE_NUMBER && share && server != null) {
                    val saved = myNumber
                    if (saved != null) Text(saved, style = MaterialTheme.typography.bodyLarge, softWrap = false, maxLines = 1)
                    else if (noNumber) MyNumberInput(server) { myNumber = it }
                }
            },
        )
        failed?.let { Text(stringResource(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
    }
}
