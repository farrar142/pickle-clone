package app.pickleclone.ui.peer

import app.pickleclone.ui.resources.peer_open_talk
import app.pickleclone.ui.resources.peer_open_failed
import app.pickleclone.ui.resources.peer_load_failed
import app.pickleclone.designsystem.ScreenStateKind
import app.pickleclone.designsystem.ScreenState
import app.pickleclone.ui.LocalFoundLine
import app.pickleclone.ui.foundLine
import app.pickleclone.ui.BackHandler
import app.pickleclone.ui.LocalNotifier
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.AskBadge
import app.pickleclone.designsystem.BottomDock
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.CardState
import app.pickleclone.designsystem.DecisionButtons
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.QuoteBlock
import app.pickleclone.designsystem.ResultKind
import app.pickleclone.designsystem.ResultLine
import app.pickleclone.designsystem.StatusCard
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.PeerErrand
import app.pickleclone.protocol.PeerProposal
import app.pickleclone.protocol.PeerTalk
import app.pickleclone.ui.resources.Res
import org.jetbrains.compose.resources.getString
import app.pickleclone.ui.resources.peer_action_agreed
import app.pickleclone.ui.resources.peer_action_from
import app.pickleclone.ui.resources.peer_answer
import app.pickleclone.ui.resources.peer_answer_field
import app.pickleclone.ui.resources.peer_answer_hint
import app.pickleclone.ui.resources.peer_approve_action
import app.pickleclone.ui.resources.peer_approve_appointment
import app.pickleclone.ui.resources.peer_cancel_appointment
import app.pickleclone.ui.resources.peer_cancel_appointment_confirm
import app.pickleclone.ui.resources.peer_cancel_title
import app.pickleclone.ui.resources.peer_cancel_title_at
import app.pickleclone.ui.resources.peer_changed
import app.pickleclone.ui.resources.peer_check
import app.pickleclone.ui.resources.peer_closed_agreed
import app.pickleclone.ui.resources.peer_closed_cancelled
import app.pickleclone.ui.resources.peer_closed_declined
import app.pickleclone.ui.resources.peer_closed_done
import app.pickleclone.ui.resources.peer_closed_expired
import app.pickleclone.ui.resources.peer_closed_failed
import app.pickleclone.ui.resources.peer_closed_limit
import app.pickleclone.ui.resources.peer_dismiss
import app.pickleclone.ui.resources.peer_block
import app.pickleclone.ui.resources.peer_block_message
import app.pickleclone.ui.resources.peer_block_title
import app.pickleclone.ui.resources.peer_keep
import app.pickleclone.ui.resources.peer_mine
import app.pickleclone.ui.resources.peer_of
import app.pickleclone.ui.resources.peer_outside
import app.pickleclone.ui.resources.peer_proposal_cancelled
import app.pickleclone.ui.resources.peer_proposal_rejected
import app.pickleclone.ui.resources.peer_proposal_void
import app.pickleclone.ui.resources.peer_question_from
import app.pickleclone.ui.resources.peer_quoted
import app.pickleclone.ui.resources.peer_reject
import app.pickleclone.ui.resources.peer_reject_appointment
import app.pickleclone.ui.resources.peer_skip
import app.pickleclone.ui.resources.peer_state_active
import app.pickleclone.ui.resources.peer_state_held
import app.pickleclone.ui.resources.peer_state_waiting
import app.pickleclone.ui.resources.peer_stop
import app.pickleclone.ui.resources.peer_stop_message
import app.pickleclone.ui.resources.peer_stop_message_alerted
import app.pickleclone.ui.resources.peer_stop_message_quiet
import app.pickleclone.ui.resources.peer_stop_title
import app.pickleclone.ui.resources.peer_time_changed
import app.pickleclone.ui.resources.peer_waiting_other
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

/**
 * 용건 하나: 두 피클의 말(읽기만), 확인·질문, 「그만두기」, 「약속 취소」.
 * 답할 질문이 있으면 질문 답 화면으로 먼저 연다. 거기서 뒤로 가면 대화다.
 */
@Composable
fun PeerErrandScreen(talk: PeerTalk, errandId: String, onBack: () -> Unit) {
    val loaded = rememberLoaded(talk, errandId) { talk.errand(errandId) }
    val errand = loaded.value
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<Failure?>(null) }
    var asking by rememberSaveable(errandId) { mutableStateOf<Boolean?>(null) }
    var rejecting by remember { mutableStateOf<PeerProposal?>(null) }
    var cancelling by remember { mutableStateOf<PeerProposal?>(null) }
    var stopping by remember { mutableStateOf(false) }
    var blocking by remember { mutableStateOf(false) }
    var profile by rememberSaveable(errandId) { mutableStateOf(false) }
    val notifier = LocalNotifier.current
    LaunchedEffect(errandId) { notifier.cancelStart(errandId) }
    LaunchedEffect(errand != null) {
        if (errand != null && asking == null) asking = errand.question != null
    }
    /** [answered] 는 답하면서 보고 있던 제안. 그사이 시각이 바뀌어 실패했으면 앞뒤를 함께 말한다. */
    fun run(answered: PeerProposal? = null, call: suspend () -> ApiResult<Unit>) {
        if (busy) return
        busy = true
        scope.launch {
            var failed = call().failure()
            if (answered != null && failed?.res == Res.string.peer_changed) {
                val latest = (talk.errand(errandId) as? ApiResult.Ok)?.value?.proposals
                timeChange(answered, latest.orEmpty())?.let { (from, to) ->
                    failed = Failure(Res.string.peer_changed, getString(Res.string.peer_time_changed, from, to))
                }
            }
            failure = failed
            busy = false
            loaded.reload()
        }
    }
    fun answer(p: PeerProposal, approve: Boolean, text: String? = null) = run(p) { talk.answerProposal(p.id, p.version, approve, text) }
    if (errand == null) {
        val failed = loaded.failure
        PeerPage("", onBack) {
            if (failed == Res.string.peer_load_failed) {
                ScreenState(ScreenStateKind.Failed, stringResource(Res.string.peer_open_failed), action = stringResource(Res.string.peer_open_talk), onAction = loaded.reload)
            } else {
                LoadingOrFailed(failed, loaded.reload)
            }
        }
        return
    }
    // 위의 이름을 누르면 연락처면 프로필(차단이 있다)로, 아니면 차단할지 묻는다.
    val contacts = LocalContacts.current
    val contactId = errand.contactId.takeIf { contacts != null }
    if (profile && contactId != null) {
        BackHandler { profile = false }
        ContactDetail(contacts!!, contactId, onErrand = null, onBack = { profile = false }, onRemoved = {
            profile = false
            onBack()
        })
        return
    }
    val question = errand.question
    if (asking == true && question != null) {
        BackHandler { asking = false }
        PeerPage(stringResource(Res.string.peer_question_from, errand.contactName), { asking = false }) {
            QuestionAnswer(errand, busy) { text -> run { talk.answerQuestion(question.id, text) } }
        }
    } else {
        PeerPage(
            stringResource(Res.string.peer_of, errand.contactName),
            onBack,
            actions = {
                if (errand.state != "closed") {
                    PickleButton(stringResource(Res.string.peer_stop), { stopping = true }, kind = ButtonKind.TextDanger, enabled = !busy)
                }
            },
            onTitle = { if (contactId != null) profile = true else blocking = true },
        ) {
            Conversation(
                errand,
                busy,
                onAsk = { asking = true },
                onApprove = { answer(it, true) },
                onReject = { rejecting = it },
                onCancelAppointment = { cancelling = it },
            )
        }
    }
    rejecting?.let { p ->
        RejectDialog(errand?.contactName.takeIf { p.kind == "action" }, onDismiss = { rejecting = null }) { text ->
            rejecting = null
            answer(p, false, text)
        }
    }
    cancelling?.let { p ->
        val start = p.startsAt()
        PickleConfirmDialog(
            title = if (start == null) {
                stringResource(Res.string.peer_cancel_title, errand.contactName)
            } else {
                stringResource(Res.string.peer_cancel_title_at, start.short(), errand.contactName)
            },
            message = stringResource(Res.string.peer_cancel_appointment_confirm),
            confirm = stringResource(Res.string.peer_cancel_appointment),
            dismiss = stringResource(Res.string.peer_keep),
            danger = true,
            onDismiss = { cancelling = null },
            onConfirm = {
                cancelling = null
                run { talk.cancelProposal(p.id) }
            },
        )
    }
    if (stopping) {
        PickleConfirmDialog(
            title = stringResource(Res.string.peer_stop_title, errand.contactName),
            message = stringResource(
                when (errand.stopNotifies) {
                    true -> Res.string.peer_stop_message_alerted
                    false -> Res.string.peer_stop_message_quiet
                    null -> Res.string.peer_stop_message
                },
                errand.contactName,
            ),
            confirm = stringResource(Res.string.peer_stop),
            dismiss = stringResource(Res.string.peer_dismiss),
            danger = true,
            onDismiss = { stopping = false },
            onConfirm = {
                stopping = false
                run { talk.cancelErrand(errand.id) }
            },
        )
    }
    if (blocking) {
        PickleConfirmDialog(
            title = stringResource(Res.string.peer_block_title, errand.contactName),
            message = stringResource(Res.string.peer_block_message),
            confirm = stringResource(Res.string.peer_block),
            dismiss = stringResource(Res.string.peer_dismiss),
            danger = true,
            onDismiss = { blocking = false },
            onConfirm = {
                blocking = false
                scope.launch {
                    failure = talk.blockFromInbox(errandId).failure()
                    if (failure == null) onBack()
                }
            },
        )
    }
    FailureDialog(failure) { failure = null }
}

/** 서버의 결과 표시를 앱의 아이콘·색으로. */
fun peerResultKind(kind: String?): ResultKind = when (kind) {
    "ok" -> ResultKind.Succeeded
    "no" -> ResultKind.Declined
    "fail" -> ResultKind.Failed
    "waiting" -> ResultKind.Waiting
    else -> ResultKind.Answered
}

private fun stateText(errand: PeerErrand): StringResource = when (errand.state) {
    "held" -> Res.string.peer_state_held
    "waiting_owner" -> Res.string.peer_state_waiting
    "closed" -> when (errand.closedReason) {
        "agreed" -> if (errand.appointmentCancelled) Res.string.peer_proposal_cancelled else Res.string.peer_closed_agreed
        "declined" -> Res.string.peer_closed_declined
        "cancelled" -> Res.string.peer_closed_cancelled
        "expired" -> Res.string.peer_closed_expired
        "limit" -> Res.string.peer_closed_limit
        "failed" -> Res.string.peer_closed_failed
        else -> Res.string.peer_closed_done
    }
    else -> Res.string.peer_state_active
}

@Composable
private fun Conversation(
    errand: PeerErrand,
    busy: Boolean,
    onAsk: () -> Unit,
    onApprove: (PeerProposal) -> Unit,
    onReject: (PeerProposal) -> Unit,
    onCancelAppointment: (PeerProposal) -> Unit,
) {
    // 새 판이 나온 지난 제안은 따로 보이지 않고, 새 판에서 바뀐 값을 짚는다.
    val shown = errand.proposals.filterNot { p -> p.status == "void" && errand.proposals.any { it.kind == p.kind && it.version > p.version } }
    val said = errand.messages.lastOrNull { !it.mine }?.text
    Box(Modifier.fillMaxSize(), Alignment.BottomCenter) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(vertical = PickleTheme.spacing.md),
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        ) {
            val side = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)
            if (errand.state == "waiting_owner") {
                AskBadge(stringResource(Res.string.peer_state_waiting), Modifier.align(Alignment.CenterHorizontally))
            } else if (errand.state != "closed" || errand.outcomeText == null && (errand.closedReason != "agreed" || shown.isEmpty())) {
                // 끝난 용건은 아래 카드가 말한다.
                Text(
                    stringResource(stateText(errand)),
                    modifier = Modifier.align(Alignment.CenterHorizontally),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            val found = LocalFoundLine.current
            for (m in errand.messages) {
                Column(side.fillMaxWidth().foundLine(m.n != null && m.n == found), horizontalAlignment = if (m.mine) Alignment.End else Alignment.Start) {
                    Text(
                        if (m.mine) stringResource(Res.string.peer_mine) else stringResource(Res.string.peer_of, errand.contactName),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(
                        m.text,
                        modifier = Modifier
                            .widthIn(max = PickleTheme.sizes.bubbleMaxWidth)
                            .background(
                                if (m.mine) PickleTheme.colors.bubbleMine else PickleTheme.colors.bubbleAgent,
                                if (m.mine) PickleTheme.shapes.bubbleMine else PickleTheme.shapes.bubbleAgent,
                            )
                            .padding(horizontal = PickleTheme.spacing.lg, vertical = PickleTheme.spacing.md),
                        style = MaterialTheme.typography.bodyMedium,
                        color = if (m.mine) PickleTheme.colors.onBubbleMine else PickleTheme.colors.onBubbleAgent,
                    )
                }
            }
            errand.question?.let { q ->
                StatusCard(CardState.Ask, side, stringResource(Res.string.peer_check)) {
                    Text(q.question, style = MaterialTheme.typography.bodyLarge)
                    PickleButton(stringResource(Res.string.peer_answer), onAsk, Modifier.fillMaxWidth())
                }
            }
            for (p in shown) {
                val previous = errand.proposals.filter { it.kind == p.kind && it.version < p.version }.maxByOrNull { it.version }
                val outcome = errand.outcomeText.takeIf { errand.state == "closed" && p == shown.last() }
                Proposal(errand.contactName, p, previous.takeIf { p.status == "open" }, said, busy, outcome?.let { it to peerResultKind(errand.outcomeKind) }, side, onApprove, onReject, onCancelAppointment)
            }
            if (errand.state == "closed" && shown.isEmpty()) {
                errand.outcomeText?.let { text -> StatusCard(CardState.Done, side) { ResultLine(peerResultKind(errand.outcomeKind), text) } }
            }
        }
    }
}

@Composable
private fun Proposal(
    contactName: String,
    p: PeerProposal,
    previous: PeerProposal?,
    said: String?,
    busy: Boolean,
    /** 이 카드가 말하는 끝난 용건의 결과. */
    outcome: Pair<String, ResultKind>?,
    modifier: Modifier,
    onApprove: (PeerProposal) -> Unit,
    onReject: (PeerProposal) -> Unit,
    onCancel: (PeerProposal) -> Unit,
) {
    val ask = p.status == "open" && p.myAnswer == null
    StatusCard(if (ask) CardState.Ask else CardState.Done, modifier, if (ask) stringResource(Res.string.peer_check) else null) {
        if (ask && said != null) {
            QuoteBlock(stringResource(Res.string.peer_outside)) {
                Text(stringResource(Res.string.peer_quoted, said), style = MaterialTheme.typography.bodyMedium)
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        }
        for (row in p.rows) ProposalLine(row, previous?.rows?.firstOrNull { it.label == row.label }?.value)
        if (p.kind == "action") {
            Text(stringResource(Res.string.peer_action_from, contactName), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        val appointment = p.kind == "appointment"
        when {
            outcome != null -> ResultLine(outcome.second, outcome.first)
            ask -> {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                DecisionButtons(
                    stringResource(if (appointment) Res.string.peer_approve_appointment else Res.string.peer_approve_action),
                    { onApprove(p) },
                    stringResource(if (appointment) Res.string.peer_reject_appointment else Res.string.peer_reject),
                    { onReject(p) },
                    enabled = !busy,
                )
            }
            p.status == "open" -> ResultLine(ResultKind.Answered, stringResource(Res.string.peer_waiting_other))
            p.status == "agreed" -> ResultLine(ResultKind.Succeeded, stringResource(if (appointment) Res.string.peer_closed_agreed else Res.string.peer_action_agreed))
            p.status == "void" -> ResultLine(ResultKind.Waiting, stringResource(Res.string.peer_proposal_void))
            p.status == "cancelled" -> ResultLine(ResultKind.Declined, stringResource(Res.string.peer_proposal_cancelled))
            appointment -> ResultLine(ResultKind.Declined, stringResource(Res.string.peer_proposal_rejected))
            p.status == "expired" -> ResultLine(ResultKind.Waiting, stringResource(Res.string.peer_closed_expired))
            else -> ResultLine(ResultKind.Declined, stringResource(Res.string.peer_closed_declined))
        }
        if (p.cancellable) {
            PickleButton(stringResource(Res.string.peer_cancel_appointment), { onCancel(p) }, Modifier.fillMaxWidth(), ButtonKind.TextDanger, !busy)
        }
    }
}

/** 질문 답: 상대의 말 인용, 질문, 답 입력. 아래에 「답하기」·「답하지 않기」. */
@Composable
private fun QuestionAnswer(errand: PeerErrand, busy: Boolean, onAnswer: (String?) -> Unit) {
    val question = errand.question ?: return
    var text by rememberSaveable(question.id) { mutableStateOf("") }
    Column(Modifier.fillMaxSize().imePadding()) {
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.lg),
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.lg),
        ) {
            errand.messages.lastOrNull { !it.mine }?.let { m ->
                QuoteBlock(stringResource(Res.string.peer_outside)) {
                    Text(stringResource(Res.string.peer_quoted, m.text), style = MaterialTheme.typography.bodyMedium)
                }
            }
            Text(question.question, style = MaterialTheme.typography.titleLarge)
            PickleField(
                text,
                { text = it.take(PEER_TEXT_MAX) },
                stringResource(Res.string.peer_answer_field),
                help = stringResource(Res.string.peer_answer_hint, errand.contactName),
                singleLine = false,
            )
        }
        BottomDock {
            PickleButton(stringResource(Res.string.peer_answer), { onAnswer(text.trim()) }, Modifier.fillMaxWidth(), enabled = !busy && text.isNotBlank())
            PickleButton(stringResource(Res.string.peer_skip), { onAnswer(null) }, Modifier.fillMaxWidth(), ButtonKind.Text, !busy)
        }
    }
}
