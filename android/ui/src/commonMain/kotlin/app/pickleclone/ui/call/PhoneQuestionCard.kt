package app.pickleclone.ui.call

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
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.CardState
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.QuoteBlock
import app.pickleclone.designsystem.ResultKind
import app.pickleclone.designsystem.ResultLine
import app.pickleclone.designsystem.StatusCard
import app.pickleclone.designsystem.Text
import app.pickleclone.interpreter.ResolvedNode
import app.pickleclone.interpreter.Value
import app.pickleclone.interpreter.resolveBundle
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.CardSnapshot
import app.pickleclone.protocol.answerPhoneQuestion
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveCard
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.phone_answer_agree
import app.pickleclone.ui.resources.phone_answer_redial
import app.pickleclone.ui.resources.phone_answer_seconds_left
import app.pickleclone.ui.resources.phone_answer_label
import app.pickleclone.ui.resources.phone_answer_send
import app.pickleclone.ui.resources.phone_answered_already
import app.pickleclone.ui.resources.phone_owner_asked
import app.pickleclone.ui.resources.phone_request_failed
import app.pickleclone.ui.resources.phone_their_words
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource
import kotlin.time.Instant

private const val ANSWER_MAX = 500

/** 서버가 제안 값을 조건으로 읽는 답(명세 14 §8.3). 화면 말과 달리 번역하지 않는다. */
private const val AGREE_ANSWER = "그렇게 해요"

/** 연습 전화에서 피클이 주인에게 묻는 것 하나. [status] 는 `open`·`answered`·`expired`. */
data class PhoneQuestion(val phoneCallId: String, val questionId: String, val question: String, val status: String = "open", val doneText: String? = null)

/** 카드들 가운데 아직 답할 수 있는 질문. 받는 화면이 같은 것을 띄운다. */
fun openPhoneQuestions(cards: Collection<CardSnapshot>): List<PhoneQuestion> = cards.mapNotNull { card ->
    val state = card.state as? JsonObject ?: return@mapNotNull null
    fun text(key: String) = (state[key] as? JsonPrimitive)?.contentOrNull
    if (text("status") != "open") return@mapNotNull null
    PhoneQuestion(text("phoneCallId") ?: return@mapNotNull null, text("questionId") ?: return@mapNotNull null, text("question") ?: return@mapNotNull null)
}

/** `phone-question-card`: 주인 질문 카드. 연습(명세 07 §8)과 실제(명세 14 §8.5). */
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
    // 실제 전화에만 있는 값. 번들이 옮기지 않아 상태에서 바로 읽는다.
    val state = (card.state as? Value.Obj)?.fields.orEmpty()
    val secondsLeft = (state["answerBy"] as? Value.Str)?.v?.let { secondsUntil(it, card.now) }
    val agree = (state["agree"] as? Value.Bool)?.v == true
    // 30초 안에 답하는 카드라 어느 곳의 전화인지 제목에서 바로 읽히게 한다.
    val name = (state["name"] as? Value.Str)?.v?.takeIf { it.isNotBlank() }
    StatusCard(if (open) CardState.Ask else CardState.Done, band = if (open) stringResource(Res.string.phone_owner_asked) else null) {
        title?.let { Text(if (name == null) it else "$name · $it", style = MaterialTheme.typography.titleMedium) }
        if (question != null) PhoneQuestionForm(question, card.armed, agree, secondsLeft)
    }
}

private fun secondsUntil(until: String, now: String): Int? = runCatching {
    val left = (Instant.parse(until) - Instant.parse(now)).inWholeMilliseconds
    // 올림: 0.4초가 남았으면 1초다.
    ((left + 999) / 1000).coerceIn(0, REAL_ANSWER_SECONDS).toInt()
}.getOrNull()

private const val REAL_ANSWER_SECONDS = 30L

private fun ResolvedNode.string(key: String): String? = (props[key] as? Value.Str)?.v

/**
 * 「상대의 말」 상자와 답 칸. 상대의 말은 글로만 그린다(링크·버튼 없음).
 * [agree] 면 질문 끝의 「그렇게 해요: …」 줄을 상자 밖에 두고 버튼을 낸다. [secondsLeft] 는 실제 전화에만 있다.
 */
@Composable
fun PhoneQuestionForm(q: PhoneQuestion, armed: () -> Boolean = { true }, agree: Boolean = false, secondsLeft: Int? = null) {
    val server = LocalProactive.current.server
    val scope = rememberCoroutineScope()
    var text by rememberSaveable(q.questionId) { mutableStateOf("") }
    var sent by rememberSaveable(q.questionId) { mutableStateOf(false) }
    var busy by remember(q.questionId) { mutableStateOf(false) }
    var failed by remember(q.questionId) { mutableStateOf<StringResource?>(null) }
    var refused by remember(q.questionId) { mutableStateOf<String?>(null) }
    fun send(answer: String) {
        if (server == null || busy || !armed()) return
        busy = true
        failed = null
        refused = null
        scope.launch {
            val r = server.sessions.authorized { server.api.answerPhoneQuestion(it, q.phoneCallId, q.questionId, answer) }
            when {
                r is ApiResult.Ok -> sent = true
                // 늦은 답의 다시 걸기가 막힌 까닭(차단 번호 등)은 서버 말을 그대로 보인다.
                r is ApiResult.Failure && r.status == 409 && r.error?.code != "answered" && !r.error?.message.isNullOrEmpty() -> refused = r.error?.message
                r is ApiResult.Failure && r.status == 409 -> failed = Res.string.phone_answered_already
                else -> failed = Res.string.phone_request_failed
            }
            busy = false
        }
    }
    val proposal = if (agree) q.question.lineSequence().last().takeIf { it.startsWith("$AGREE_ANSWER: ") } else null
    val words = if (proposal == null) q.question else q.question.removeSuffix(proposal).trimEnd()
    Column(verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md)) {
        if (words.isNotEmpty() && q.status == "open") {
            QuoteBlock(stringResource(Res.string.phone_their_words)) {
                Text(words, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
            }
        }
        if (q.status != "open") {
            q.doneText?.let { ResultLine(if (q.status == "answered") ResultKind.Answered else ResultKind.Waiting, it) }
            return@Column
        }
        secondsLeft?.let {
            Text(
                if (it > 0) stringResource(Res.string.phone_answer_seconds_left, it) else stringResource(Res.string.phone_answer_redial),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (proposal != null) {
            Text(proposal, style = MaterialTheme.typography.bodyLarge)
            PickleButton(
                stringResource(Res.string.phone_answer_agree),
                onClick = { send(AGREE_ANSWER) },
                modifier = Modifier.fillMaxWidth(),
                enabled = !busy && !sent,
            )
        }
        PickleField(
            value = text,
            onValueChange = { text = it.take(ANSWER_MAX) },
            label = stringResource(Res.string.phone_answer_label),
            enabled = !sent,
            singleLine = false,
            error = refused ?: failed?.let { stringResource(it) },
        )
        PickleButton(
            stringResource(Res.string.phone_answer_send),
            onClick = { send(text.trim()) },
            modifier = Modifier.fillMaxWidth(),
            kind = if (proposal != null) ButtonKind.Outline else ButtonKind.Primary,
            enabled = !busy && !sent && text.isNotBlank(),
        )
    }
}
