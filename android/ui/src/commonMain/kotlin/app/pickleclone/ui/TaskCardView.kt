package app.pickleclone.ui

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.CardState
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.ResultKind
import app.pickleclone.designsystem.ResultLine
import app.pickleclone.designsystem.StatusCard
import app.pickleclone.designsystem.Text
import app.pickleclone.interpreter.ResolvedNode
import app.pickleclone.interpreter.Value
import app.pickleclone.protocol.taskPlan
import app.pickleclone.interpreter.stringify
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.pc_stop
import app.pickleclone.ui.resources.pc_stop_failed
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.jetbrains.compose.resources.stringResource

internal const val TASK_CARD = "task-card"

/** 작업 카드 번들의 글: 제목, 머리띠에 둘 상태, 아래 설명. */
internal data class TaskCardText(val title: String, val status: String, val captions: List<String>)

/** 글과 줄로만 된 카드를 읽는다. 다른 것이 섞였으면 null(번들 그대로 그린다). */
internal fun taskCardText(root: ResolvedNode): TaskCardText? {
    if (root.type != "Card") return null
    var title: String? = null
    val status = mutableListOf<String>()
    val captions = mutableListOf<String>()
    for (child in root.children.orEmpty()) {
        when (child.type) {
            "Row" -> {
                val parts = child.children.orEmpty()
                if (parts.any { it.type != "Text" }) return null
                status += parts.joinToString(" ") { it.string("text") }
            }
            "Text" -> when (child.string("style")) {
                "title" -> title = child.string("text")
                "caption" -> captions += child.string("text")
                else -> status += child.string("text")
            }
            else -> return null
        }
    }
    return TaskCardText(title ?: return null, status.joinToString(" "), captions)
}

private fun ResolvedNode.string(key: String): String = props[key]?.takeIf { it !is Value.Null }?.let(::stringify).orEmpty()

private fun JsonElement?.string(key: String): String? = ((this as? JsonObject)?.get(key) as? JsonPrimitive)?.content

private fun taskState(state: JsonElement): CardState {
    val unable = state.string("unable") == "true"
    return when (state.string("status")) {
        "running" -> CardState.Running
        "failed" -> CardState.Failed
        "awaiting_permission" -> CardState.Waiting
        "queued", "provisioning" -> CardState.Waiting
        else -> if (unable) CardState.Failed else CardState.Done
    }
}

/**
 * 결정 카드가 떠 있으면([decisionOpen]) 기다리는 작업은 한 줄로 줄어든다.
 * 답한 허락 카드가 아래에 있으면([answeredBelow]) 그 카드가 일을 말하므로 상태 한 줄만 남긴다 — 제목이 두 번 보이면 일이 둘로 읽힌다. 실패는 남긴다.
 * 끝난 금고 카드가 아래에 있을 때([vaultBelow])도 같다. 「비밀번호를 모르겠어요」처럼 못 한 일도 그 카드가 까닭을 말하므로 줄이고, 오류로 실패한 것만 남긴다.
 */
@Composable
internal fun TaskStatusCard(task: TaskCardText, state: JsonElement, decisionOpen: Boolean, answeredBelow: Boolean = false, vaultBelow: Boolean = false, onStop: (suspend () -> Boolean)? = null) {
    val card = taskState(state)
    val current = state.string("currentLabel").orEmpty()
    val status = if (current.isEmpty()) task.status else task.status.replace(current, storedText(current))
    // PC 에서 도는 작업에는 「멈추기」가 있어야 해서 줄이지 않는다.
    val stop = onStop.takeIf { card == CardState.Running }
    val said = stop == null && (answeredBelow && card != CardState.Failed) || (vaultBelow && state.string("status") != "failed")
    if (said && status.isNotEmpty()) {
        Text(status, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        return
    }
    if (decisionOpen && card == CardState.Waiting) {
        Text("${task.title} · $status", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        return
    }
    StatusCard(card, band = status.ifEmpty { null }) {
        Text(task.title, style = MaterialTheme.typography.titleMedium)
        for (caption in task.captions) {
            Text(caption, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        // 다 찬 뒤에도 도는 일은 몇 단계인지 더 말할 것이 없다.
        taskPlan(state)?.let { plan ->
            val done = if (card == CardState.Done) plan.segments.size else plan.done
            if (done < plan.segments.size || card == CardState.Done || card == CardState.Failed) StepDots(plan.segments, done)
        }
        if (stop != null) StopButton(stop)
    }
}

@Composable
private fun StopButton(onStop: suspend () -> Boolean) {
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    if (failed) ResultLine(ResultKind.Failed, stringResource(Res.string.pc_stop_failed))
    PickleButton(
        stringResource(Res.string.pc_stop),
        {
            busy = true
            failed = false
            scope.launch {
                failed = !onStop()
                // 받아들여졌으면 작업 카드가 바뀔 때까지 다시 누르지 않는다.
                busy = !failed
            }
        },
        Modifier.fillMaxWidth(),
        ButtonKind.OutlineDanger,
        enabled = !busy,
    )
}
