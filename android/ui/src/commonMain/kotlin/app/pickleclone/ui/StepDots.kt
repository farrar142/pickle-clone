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
import org.jetbrains.compose.resources.stringResource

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
