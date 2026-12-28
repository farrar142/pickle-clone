package app.pickleclone.ui.peer

import app.pickleclone.designsystem.ClearFocusOnShow
import app.pickleclone.ui.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import kotlinx.coroutines.launch
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.PeerTalk
import app.pickleclone.ui.call.LocalOpenPhoneRecord
import app.pickleclone.ui.call.PhoneRecordScreen

/**
 * 채팅 화면을 감싸 피클끼리 대화를 잇는다: 연락처 탭이 여는 화면([LocalPeerTalkScreens]), 카드의 단추, 카드에서 연 용건 화면.
 * [chatRequests] 가 커지면(알림에서 들어옴) 용건 화면을 닫는다.
 */
@Composable
fun PeerTalkHost(
    talk: PeerTalk,
    chatRequests: Int = 0,
    /** 알림에서 연 전화 기록. 열었으면 [onPhoneRecordShown]. */
    phoneRecord: String? = null,
    onPhoneRecordShown: () -> Unit = {},
    content: @Composable (PeerCardActions) -> Unit) {
    var openErrand by rememberSaveable { mutableStateOf<String?>(null) }
    var openPhone by rememberSaveable { mutableStateOf<String?>(null) }
    var seenRequests by rememberSaveable { mutableStateOf(chatRequests) }
    LaunchedEffect(chatRequests) {
        if (chatRequests > seenRequests) {
            openErrand = null
            openPhone = null
        }
        seenRequests = chatRequests
    }
    LaunchedEffect(phoneRecord) {
        if (phoneRecord != null) {
            openErrand = null
            openPhone = phoneRecord
            onPhoneRecordShown()
        }
    }
    val scope = rememberCoroutineScope()
    var answering by remember { mutableStateOf(emptySet<String>()) }
    var rejecting by remember { mutableStateOf<Rejecting?>(null) }
    var failure by remember { mutableStateOf<Failure?>(null) }

    fun answer(proposalId: String, version: Int, approve: Boolean, text: String? = null) {
        if (proposalId in answering) return
        answering = answering + proposalId
        scope.launch {
            val failed = talk.answerProposal(proposalId, version, approve, text).failure()
            answering = answering - proposalId
            failure = failed
        }
    }

    val screens = remember(talk) {
        PeerTalkScreens(
            inbox = { onBack -> PeerInboxScreen(talk, onBack) },
            errand = { errandId, onBack -> PeerErrandScreen(talk, errandId, onBack) },
            requests = {
                when (val r = talk.inbox()) {
                    is ApiResult.Ok -> ApiResult.Ok(r.value.map { it.errandId })
                    is ApiResult.Failure -> r
                    is ApiResult.NetworkError -> r
                }
            },
        )
    }
    val actions = PeerCardActions(
        onAnswer = { proposalId, version, approve, appointment, name ->
            // 거절은 상대에게 가므로 확인 창을 거친다.
            if (!approve) rejecting = Rejecting(proposalId, version, name.takeUnless { appointment }) else answer(proposalId, version, true)
        },
        onOpen = { openErrand = it },
        answering = answering,
    )
    CompositionLocalProvider(LocalPeerTalkScreens provides screens, LocalOpenPhoneRecord provides { openPhone = it }) {
        Box(Modifier.fillMaxSize()) {
            content(actions)
            openErrand?.let { id ->
                BackHandler { openErrand = null }
                OverChat { PeerErrandScreen(talk, id) { openErrand = null } }
            }
            openPhone?.let { id ->
                BackHandler { openPhone = null }
                OverChat { PhoneRecordScreen(id) { openPhone = null } }
            }
        }
    }
    rejecting?.let { (proposalId, version, actionFor) ->
        RejectDialog(actionFor, onDismiss = { rejecting = null }) { text ->
            rejecting = null
            answer(proposalId, version, false, text)
        }
    }
    FailureDialog(failure) { failure = null }
}

/** 확인 창이 떠 있는 거절. `actionFor` 는 부탁한 사람의 이름이고 약속이면 null. */
private data class Rejecting(val proposalId: String, val version: Int, val actionFor: String?)

/** 채팅 위를 다 덮는 화면. */
@Composable
private fun OverChat(content: @Composable () -> Unit) {
    ClearFocusOnShow()
    Box(
        Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            // 아래의 채팅이 눌리지 않게 먹는다.
            .pointerInput(Unit) { detectTapGestures { } }
            .windowInsetsPadding(WindowInsets.statusBars)
            .navigationBarsPadding()
            .imePadding(),
    ) { content() }
}
