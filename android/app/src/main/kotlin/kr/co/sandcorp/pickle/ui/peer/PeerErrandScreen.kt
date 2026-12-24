package kr.co.sandcorp.pickle.ui.peer

import kr.co.sandcorp.pickle.designsystem.BottomDock
import androidx.activity.compose.BackHandler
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
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.stringResource
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.AskBadge
import kr.co.sandcorp.pickle.designsystem.ButtonKind
import kr.co.sandcorp.pickle.designsystem.CardState
import kr.co.sandcorp.pickle.designsystem.DecisionButtons
import kr.co.sandcorp.pickle.designsystem.PickleButton
import kr.co.sandcorp.pickle.designsystem.PickleConfirmDialog
import kr.co.sandcorp.pickle.designsystem.PickleField
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.QuoteBlock
import kr.co.sandcorp.pickle.designsystem.ResultKind
import kr.co.sandcorp.pickle.designsystem.ResultLine
import kr.co.sandcorp.pickle.designsystem.StatusCard
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.PeerErrand
import kr.co.sandcorp.pickle.protocol.PeerProposal
import kr.co.sandcorp.pickle.protocol.PeerTalk

/**
 * 용건 하나: 두 피클의 말(읽기만), 확인·질문, 「그만두기」, 「약속 취소」.
 * 답할 질문이 있으면 질문 답 화면으로 먼저 연다. 거기서 뒤로 가면 대화다.
 */
@Composable
internal fun PeerErrandScreen(talk: PeerTalk, errandId: String, onBack: () -> Unit) {
    val loaded = rememberLoaded(talk, errandId) { talk.errand(errandId) }
    val errand = loaded.value
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<Failure?>(null) }
    var asking by rememberSaveable(errandId) { mutableStateOf<Boolean?>(null) }
    var rejecting by remember { mutableStateOf<PeerProposal?>(null) }
    var cancelling by remember { mutableStateOf<PeerProposal?>(null) }
    var stopping by remember { mutableStateOf(false) }
    val resources = LocalResources.current
    LaunchedEffect(errand != null) {
        if (errand != null && asking == null) asking = errand.question != null
    }
    /** [answered] 는 답하면서 보고 있던 제안. 그사이 시각이 바뀌어 실패했으면 앞뒤를 함께 말한다. */
    fun run(answered: PeerProposal? = null, call: suspend () -> ApiResult<Unit>) {
        if (busy) return
        busy = true
        scope.launch {
            var failed = call().failure()
            if (answered != null && failed?.res == R.string.peer_changed) {
                val latest = (talk.errand(errandId) as? ApiResult.Ok)?.value?.proposals
                timeChange(answered, latest.orEmpty())?.let { (from, to) ->
                    failed = Failure(R.string.peer_changed, resources.getString(R.string.peer_time_changed, from, to))
                }
            }
            failure = failed
            busy = false
            loaded.reload()
        }
    }
    fun answer(p: PeerProposal, approve: Boolean, text: String? = null) = run(p) { talk.answerProposal(p.id, p.version, approve, text) }
    if (errand == null) {
        PeerPage("", onBack) { LoadingOrFailed(loaded.failure, loaded.reload) }
        return
    }
    val question = errand.question
    if (asking == true && question != null) {
        BackHandler { asking = false }
        PeerPage(stringResource(R.string.peer_question_from, errand.contactName), { asking = false }) {
            QuestionAnswer(errand, busy) { text -> run { talk.answerQuestion(question.id, text) } }
        }
    } else {
        PeerPage(
            stringResource(R.string.peer_of, errand.contactName),
            onBack,
            actions = {
                if (errand.state != "closed") {
                    PickleButton(stringResource(R.string.peer_stop), { stopping = true }, kind = ButtonKind.TextDanger, enabled = !busy)
                }
            },
        ) {
            Conversation(
                errand,
                busy,
                onAsk = { asking = true },
                onApprove = { answer(it, true) },
                onReject = { if (it.kind == "appointment") rejecting = it else answer(it, false) },
                onCancelAppointment = { cancelling = it },
            )
        }
    }
    rejecting?.let { p ->
        RejectDialog(onDismiss = { rejecting = null }) { text ->
            rejecting = null
            answer(p, false, text)
        }
    }
    cancelling?.let { p ->
        val start = p.startsAt()
        PickleConfirmDialog(
            title = if (start == null) {
                stringResource(R.string.peer_cancel_title, errand.contactName)
            } else {
                stringResource(R.string.peer_cancel_title_at, start.short(), errand.contactName)
            },
            message = stringResource(R.string.peer_cancel_appointment_confirm),
            confirm = stringResource(R.string.peer_cancel_appointment),
            dismiss = stringResource(R.string.peer_keep),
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
            title = stringResource(R.string.peer_stop_title, errand.contactName),
            message = stringResource(
                when (errand.stopNotifies) {
                    true -> R.string.peer_stop_message_alerted
                    false -> R.string.peer_stop_message_quiet
                    null -> R.string.peer_stop_message
                },
                errand.contactName,
            ),
            confirm = stringResource(R.string.peer_stop),
            dismiss = stringResource(R.string.peer_dismiss),
            danger = true,
            onDismiss = { stopping = false },
            onConfirm = {
                stopping = false
                run { talk.cancelErrand(errand.id) }
            },
        )
    }
    FailureDialog(failure) { failure = null }
}

/** 서버의 결과 표시를 앱의 아이콘·색으로. */
internal fun peerResultKind(kind: String?): ResultKind = when (kind) {
    "ok" -> ResultKind.Succeeded
    "no" -> ResultKind.Declined
    "fail" -> ResultKind.Failed
    "waiting" -> ResultKind.Waiting
    else -> ResultKind.Answered
}

private fun stateText(errand: PeerErrand): Int = when (errand.state) {
    "held" -> R.string.peer_state_held
    "waiting_owner" -> R.string.peer_state_waiting
    "closed" -> when (errand.closedReason) {
        "agreed" -> if (errand.appointmentCancelled) R.string.peer_proposal_cancelled else R.string.peer_closed_agreed
        "declined" -> R.string.peer_closed_declined
        "cancelled" -> R.string.peer_closed_cancelled
        "expired" -> R.string.peer_closed_expired
        "limit" -> R.string.peer_closed_limit
        "failed" -> R.string.peer_closed_failed
        else -> R.string.peer_closed_done
    }
    else -> R.string.peer_state_active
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
                AskBadge(stringResource(R.string.peer_state_waiting), Modifier.align(Alignment.CenterHorizontally))
            } else if (errand.state != "closed" || errand.outcomeText == null && (errand.closedReason != "agreed" || shown.isEmpty())) {
                // 끝난 용건은 아래 카드가 말한다.
                Text(
                    stringResource(stateText(errand)),
                    modifier = Modifier.align(Alignment.CenterHorizontally),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            for (m in errand.messages) {
                Column(side.fillMaxWidth(), horizontalAlignment = if (m.mine) Alignment.End else Alignment.Start) {
                    Text(
                        if (m.mine) stringResource(R.string.peer_mine) else stringResource(R.string.peer_of, errand.contactName),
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
                StatusCard(CardState.Ask, side, stringResource(R.string.peer_check)) {
                    Text(q.question, style = MaterialTheme.typography.bodyLarge)
                    PickleButton(stringResource(R.string.peer_answer), onAsk, Modifier.fillMaxWidth())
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
    StatusCard(if (ask) CardState.Ask else CardState.Done, modifier, if (ask) stringResource(R.string.peer_check) else null) {
        if (ask && said != null) {
            QuoteBlock(stringResource(R.string.peer_outside)) {
                Text(stringResource(R.string.peer_quoted, said), style = MaterialTheme.typography.bodyMedium)
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        }
        for (row in p.rows) ProposalLine(row, previous?.rows?.firstOrNull { it.label == row.label }?.value)
        if (p.kind == "action") {
            Text(stringResource(R.string.peer_action_from, contactName), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        val appointment = p.kind == "appointment"
        when {
            outcome != null -> ResultLine(outcome.second, outcome.first)
            ask -> {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                DecisionButtons(
                    stringResource(if (appointment) R.string.peer_approve_appointment else R.string.peer_approve_action),
                    { onApprove(p) },
                    stringResource(if (appointment) R.string.peer_reject_appointment else R.string.peer_reject),
                    { onReject(p) },
                    enabled = !busy,
                )
            }
            p.status == "open" -> ResultLine(ResultKind.Answered, stringResource(R.string.peer_waiting_other))
            p.status == "agreed" -> ResultLine(ResultKind.Succeeded, stringResource(if (appointment) R.string.peer_closed_agreed else R.string.peer_action_agreed))
            p.status == "void" -> ResultLine(ResultKind.Waiting, stringResource(R.string.peer_proposal_void))
            p.status == "cancelled" -> ResultLine(ResultKind.Declined, stringResource(R.string.peer_proposal_cancelled))
            appointment -> ResultLine(ResultKind.Declined, stringResource(R.string.peer_proposal_rejected))
            p.status == "expired" -> ResultLine(ResultKind.Waiting, stringResource(R.string.peer_closed_expired))
            else -> ResultLine(ResultKind.Declined, stringResource(R.string.peer_closed_declined))
        }
        if (p.cancellable) {
            PickleButton(stringResource(R.string.peer_cancel_appointment), { onCancel(p) }, Modifier.fillMaxWidth(), ButtonKind.TextDanger, !busy)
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
                QuoteBlock(stringResource(R.string.peer_outside)) {
                    Text(stringResource(R.string.peer_quoted, m.text), style = MaterialTheme.typography.bodyMedium)
                }
            }
            Text(question.question, style = MaterialTheme.typography.titleLarge)
            PickleField(
                text,
                { text = it.take(PEER_TEXT_MAX) },
                stringResource(R.string.peer_answer_field),
                help = stringResource(R.string.peer_answer_hint, errand.contactName),
                singleLine = false,
            )
        }
        BottomDock {
            PickleButton(stringResource(R.string.peer_answer), { onAnswer(text.trim()) }, Modifier.fillMaxWidth(), enabled = !busy && text.isNotBlank())
            PickleButton(stringResource(R.string.peer_skip), { onAnswer(null) }, Modifier.fillMaxWidth(), ButtonKind.Text, !busy)
        }
    }
}
