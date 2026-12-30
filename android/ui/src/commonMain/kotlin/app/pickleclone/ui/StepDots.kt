package app.pickleclone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.task_steps_done
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import org.jetbrains.compose.resources.stringResource

/** 작업 카드의 `plan`(명세 20 §4): 구간 길이와 채운 구간 수. */
internal data class TaskPlan(val segments: List<Int>, val done: Int)

/** `plan` 이 없거나(옛 서버) 읽을 수 없으면 null. */
internal fun taskPlan(state: JsonElement): TaskPlan? {
    val plan = (state as? JsonObject)?.get("plan") as? JsonObject ?: return null
    val segments = (plan["segments"] as? JsonArray)?.map { (it as? JsonPrimitive)?.intOrNull ?: 0 } ?: return null
    if (segments.isEmpty() || segments.size > 5 || segments.any { it <= 0 }) return null
    val done = (plan["done"] as? JsonPrimitive)?.intOrNull ?: return null
    return TaskPlan(segments, done.coerceIn(0, segments.size))
}

/** 단계마다 구간 하나와 끝의 점 하나. 끝난 구간까지만 채운다. */
@Composable
internal fun StepDots(segments: List<Int>, done: Int) {
    val said = stringResource(Res.string.task_steps_done, done, segments.size)
    Row(
        Modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = said },
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xxs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        segments.forEachIndexed { i, length ->
            val color = if (i < done) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant
            Box(Modifier.weight(length.toFloat()).height(PickleTheme.spacing.xs).background(color, CircleShape))
            Box(Modifier.size(PickleTheme.spacing.sm).background(color, CircleShape))
        }
    }
}
