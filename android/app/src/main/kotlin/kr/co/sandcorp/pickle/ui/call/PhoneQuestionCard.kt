package kr.co.sandcorp.pickle.ui.call

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.CardState
import kr.co.sandcorp.pickle.designsystem.PickleButton
import kr.co.sandcorp.pickle.designsystem.PickleField
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.QuoteBlock
import kr.co.sandcorp.pickle.designsystem.ResultKind
import kr.co.sandcorp.pickle.designsystem.ResultLine
import kr.co.sandcorp.pickle.designsystem.StatusCard
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.interpreter.ResolvedNode
import kr.co.sandcorp.pickle.interpreter.Value
import kr.co.sandcorp.pickle.interpreter.resolveBundle
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.CardSnapshot
import kr.co.sandcorp.pickle.protocol.answerPhoneQuestion
import kr.co.sandcorp.pickle.ui.proactive.LocalProactive
import kr.co.sandcorp.pickle.ui.proactive.ProactiveCard

private const val ANSWER_MAX = 500

/** 연습 전화에서 피클이 주인에게 묻는 것 하나. [status] 는 `open`·`answered`·`expired`. */
data class PhoneQuestion(val phoneCallId: String, val questionId: String, val question: String, val status: String = "open", val doneText: String? = null)

/** 카드들 가운데 아직 답할 수 있는 질문. 받는 화면이 같은 것을 띄운다. */
internal fun openPhoneQuestions(cards: Collection<CardSnapshot>): List<PhoneQuestion> = cards.mapNotNull { card ->
    val state = card.state as? JsonObject ?: return@mapNotNull null
    fun text(key: String) = (state[key] as? JsonPrimitive)?.contentOrNull
    if (text("status") != "open") return@mapNotNull null
    PhoneQuestion(text("phoneCallId") ?: return@mapNotNull null, text("questionId") ?: return@mapNotNull null, text("question") ?: return@mapNotNull null)
}

/** `phone-question-card@1`: 연습 전화의 주인 질문 카드(명세 07 §8). */
@Composable
internal fun PhoneQuestionCard(card: ProactiveCard) {
    val root = remember(card.bundle, card.state, card.now) { resolveBundle(card.bundle, card.state, card.now) } ?: return
    val node = root.children?.firstOrNull { it.type == "PhoneQuestion" }
    val title = root.children?.firstOrNull { it.type == "Text" }?.string("text")
    val question = node?.let {
        PhoneQuestion(
            it.string("phoneCallId").orEmpty(),
            it.string("questionId").orEmpty(),
            it.string("question").orEmpty(),
            it.string("status").orEmpty(),
            it.string("doneText"),
        )
    }
    val open = question?.status == "open"
    StatusCard(if (open) CardState.Ask else CardState.Done, band = if (open) stringResource(R.string.phone_owner_asked) else null) {
        title?.let { Text(it, style = MaterialTheme.typography.titleMedium) }
        if (question != null) PhoneQuestionForm(question, card.armed)
    }
}

private fun ResolvedNode.string(key: String): String? = (props[key] as? Value.Str)?.v

/** 「상대의 말」 상자와 답 칸. 상대의 말은 글로만 그린다(링크·버튼 없음). */
@Composable
internal fun PhoneQuestionForm(q: PhoneQuestion, armed: () -> Boolean = { true }) {
    val server = LocalProactive.current.server
    val scope = rememberCoroutineScope()
    var text by rememberSaveable(q.questionId) { mutableStateOf("") }
    var sent by rememberSaveable(q.questionId) { mutableStateOf(false) }
    var busy by remember(q.questionId) { mutableStateOf(false) }
    var failed by remember(q.questionId) { mutableStateOf<Int?>(null) }
    Column(verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md)) {
        if (q.question.isNotEmpty() && q.status == "open") {
            QuoteBlock(stringResource(R.string.phone_their_words)) {
                Text(q.question, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
            }
        }
        if (q.status != "open") {
            q.doneText?.let { ResultLine(if (q.status == "answered") ResultKind.Answered else ResultKind.Waiting, it) }
            return@Column
        }
        PickleField(
            value = text,
            onValueChange = { text = it.take(ANSWER_MAX) },
            label = stringResource(R.string.phone_answer_label),
            enabled = !sent,
            singleLine = false,
            error = failed?.let { stringResource(it) },
        )
        PickleButton(
            stringResource(R.string.phone_answer_send),
            onClick = {
                if (server == null || busy || !armed()) return@PickleButton
                busy = true
                failed = null
                scope.launch {
                    val r = server.sessions.authorized { server.api.answerPhoneQuestion(it, q.phoneCallId, q.questionId, text.trim()) }
                    when {
                        r is ApiResult.Ok -> sent = true
                        r is ApiResult.Failure && r.status == 409 -> failed = R.string.phone_answered_already
                        else -> failed = R.string.phone_request_failed
                    }
                    busy = false
                }
            },
            modifier = Modifier.fillMaxWidth(),
            enabled = !busy && !sent && text.isNotBlank(),
        )
    }
}
