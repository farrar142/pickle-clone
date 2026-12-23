package kr.co.sandcorp.pickle.ui.call

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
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
import kr.co.sandcorp.pickle.designsystem.PickleTheme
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
    Surface(
        Modifier.fillMaxWidth(),
        shape = PickleTheme.shapes.card,
        color = PickleTheme.colors.bubbleAgent,
        contentColor = PickleTheme.colors.onBubbleAgent,
        tonalElevation = PickleTheme.elevation.flat,
    ) {
        Column(Modifier.padding(PickleTheme.spacing.cardPadding), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.cardGap)) {
            root.children?.firstOrNull { it.type == "Text" }?.string("text")?.let { Text(it, style = MaterialTheme.typography.titleMedium) }
            if (node != null) {
                PhoneQuestionForm(
                    PhoneQuestion(
                        node.string("phoneCallId").orEmpty(),
                        node.string("questionId").orEmpty(),
                        node.string("question").orEmpty(),
                        node.string("status").orEmpty(),
                        node.string("doneText"),
                    ),
                    card.armed,
                )
            }
        }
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
    Column(verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        if (q.question.isNotEmpty()) {
            Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, PickleTheme.shapes.card).padding(PickleTheme.spacing.md)) {
                Text(stringResource(R.string.phone_their_words), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(q.question, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (q.status != "open") {
            q.doneText?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            return@Column
        }
        OutlinedTextField(
            value = text,
            onValueChange = { text = it.take(ANSWER_MAX) },
            modifier = Modifier.fillMaxWidth(),
            enabled = !sent,
            label = { Text(stringResource(R.string.phone_answer_label)) },
        )
        Button(
            onClick = {
                if (server == null || busy || !armed()) return@Button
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
            modifier = Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget),
            enabled = !busy && !sent && text.isNotBlank(),
        ) { Text(stringResource(R.string.phone_answer_send)) }
        failed?.let { Text(stringResource(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
    }
}
