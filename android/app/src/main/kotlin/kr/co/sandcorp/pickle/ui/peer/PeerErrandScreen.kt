package kr.co.sandcorp.pickle.ui.peer

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.res.stringResource
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.PeerErrand
import kr.co.sandcorp.pickle.protocol.PeerProposal
import kr.co.sandcorp.pickle.protocol.PeerTalk
import kr.co.sandcorp.pickle.ui.SubPage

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
    LaunchedEffect(errand != null) {
        if (errand != null && asking == null) asking = errand.question != null
    }
    fun run(call: suspend () -> ApiResult<Unit>) {
        if (busy) return
        busy = true
        scope.launch {
            failure = call().failure()
            busy = false
            loaded.reload()
        }
    }
    if (errand == null) {
        SubPage("", onBack) { LoadingOrFailed(loaded.failure, loaded.reload) }
        return
    }
    val question = errand.question
    if (asking == true && question != null) {
        BackHandler { asking = false }
        SubPage(stringResource(R.string.peer_question_from, errand.contactName), { asking = false }) {
            QuestionAnswer(errand, busy) { text -> run { talk.answerQuestion(question.id, text) } }
        }
    } else {
        SubPage(stringResource(R.string.peer_of, errand.contactName), onBack) {
            Conversation(
                errand,
                busy,
                onAsk = { asking = true },
                onApprove = { run { talk.answerProposal(it.id, it.version, true) } },
                onReject = { if (it.kind == "appointment") rejecting = it else run { talk.answerProposal(it.id, it.version, false) } },
                onCancelAppointment = { cancelling = it },
                onStop = { run { talk.cancelErrand(errand.id) } },
            )
        }
    }
    rejecting?.let { p ->
        RejectDialog(onDismiss = { rejecting = null }) { text ->
            rejecting = null
            run { talk.answerProposal(p.id, p.version, false, text) }
        }
    }
    cancelling?.let { p ->
        ConfirmDialog(stringResource(R.string.peer_cancel_appointment_confirm), stringResource(R.string.peer_cancel_appointment), { cancelling = null }) {
            cancelling = null
            run { talk.cancelProposal(p.id) }
        }
    }
    FailureDialog(failure?.res, failure?.server) { failure = null }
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
    onStop: () -> Unit,
) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
    ) {
        Text(stringResource(stateText(errand)), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        for (m in errand.messages) {
            Column(Modifier.fillMaxWidth(), horizontalAlignment = if (m.mine) Alignment.End else Alignment.Start) {
                Text(
                    if (m.mine) stringResource(R.string.peer_mine) else stringResource(R.string.peer_of, errand.contactName),
                    style = MaterialTheme.typography.labelSmall,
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
            PeerBox {
                Text(stringResource(R.string.peer_question_from, errand.contactName), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(q.question, style = MaterialTheme.typography.bodyMedium)
                Button(onClick = onAsk) { Text(stringResource(R.string.peer_answer)) }
            }
        }
        for (p in errand.proposals) Proposal(errand.contactName, p, busy, onApprove, onReject, onCancelAppointment)
        if (errand.state != "closed") TextButton(onClick = onStop, enabled = !busy) { Text(stringResource(R.string.peer_stop)) }
    }
}

@Composable
private fun Proposal(
    contactName: String,
    p: PeerProposal,
    busy: Boolean,
    onApprove: (PeerProposal) -> Unit,
    onReject: (PeerProposal) -> Unit,
    onCancel: (PeerProposal) -> Unit,
) {
    PeerBox {
        for (row in p.rows) {
            Row(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                Text(row.label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(row.value, style = MaterialTheme.typography.bodyMedium)
            }
        }
        if (p.kind == "action") Text(stringResource(R.string.peer_action_from, contactName), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        val status = when {
            p.status == "open" && p.myAnswer == "approve" -> R.string.peer_waiting_other
            p.status == "open" -> null
            p.status == "agreed" -> R.string.peer_proposal_agreed
            p.status == "cancelled" -> R.string.peer_proposal_cancelled
            p.status == "void" -> R.string.peer_proposal_void
            else -> R.string.peer_proposal_rejected
        }
        if (status != null) {
            Text(stringResource(status), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                Button(onClick = { onApprove(p) }, enabled = !busy) {
                    Text(stringResource(if (p.kind == "appointment") R.string.peer_approve_appointment else R.string.peer_approve_action))
                }
                OutlinedButton(onClick = { onReject(p) }, enabled = !busy) { Text(stringResource(R.string.peer_reject)) }
            }
        }
        if (p.cancellable) TextButton(onClick = { onCancel(p) }, enabled = !busy) { Text(stringResource(R.string.peer_cancel_appointment)) }
    }
}

@Composable
private fun PeerBox(content: @Composable () -> Unit) {
    Column(
        Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface, PickleTheme.shapes.card).padding(PickleTheme.spacing.cardPadding),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
    ) { content() }
}

/** 질문 답: 질문, 상대의 말 인용, 답 입력, 「답하지 않기」. */
@Composable
private fun QuestionAnswer(errand: PeerErrand, busy: Boolean, onAnswer: (String?) -> Unit) {
    val question = errand.question ?: return
    var text by rememberSaveable(question.id) { mutableStateOf("") }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
    ) {
        Text(question.question, style = MaterialTheme.typography.titleSmall)
        errand.messages.lastOrNull { !it.mine }?.let { m ->
            PeerBox {
                Text(m.text, style = MaterialTheme.typography.bodyMedium)
                Text(stringResource(R.string.peer_of, errand.contactName), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        OutlinedTextField(
            value = text,
            onValueChange = { text = it.take(PEER_TEXT_MAX) },
            modifier = Modifier.fillMaxWidth(),
            label = { Text(stringResource(R.string.peer_answer_field)) },
            supportingText = { Text(stringResource(R.string.peer_answer_hint, errand.contactName)) },
        )
        Button(onClick = { onAnswer(text.trim()) }, enabled = !busy && text.isNotBlank(), modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.peer_answer)) }
        TextButton(onClick = { onAnswer(null) }, enabled = !busy, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.peer_skip)) }
    }
}
