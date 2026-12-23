package kr.co.sandcorp.pickle.ui

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.keyframes
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.MaterialTheme
import kr.co.sandcorp.pickle.designsystem.Text
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleTheme

/** 피클 쪽 말풍선 자리의 입력 중 표시. 점 셋이 차례로 밝아진다. */
@Composable
internal fun TypingBubble() {
    val label = stringResource(R.string.chat_typing)
    val dim = PickleTheme.alpha.pending
    val transition = rememberInfiniteTransition(label = "typing")
    Column(verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs)) {
    Row(
        Modifier
            .semantics { contentDescription = label }
            .background(PickleTheme.colors.bubbleAgent, PickleTheme.shapes.bubbleAgent)
            .padding(horizontal = PickleTheme.spacing.lg, vertical = PickleTheme.spacing.lg),
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        for (i in 0 until 3) {
            val a by transition.animateFloat(
                initialValue = dim,
                targetValue = dim,
                animationSpec = infiniteRepeatable(
                    keyframes {
                        durationMillis = 1200
                        dim at (i * 200)
                        1f at (i * 200 + 300)
                        dim at (i * 200 + 600)
                    },
                    RepeatMode.Restart,
                ),
                label = "dot$i",
            )
            Box(Modifier.size(PickleTheme.spacing.sm).alpha(a).background(PickleTheme.colors.onBubbleAgent, PickleTheme.shapes.pill))
        }
    }
    // 점이 이미 같은 말로 읽힌다.
    Text(label, Modifier.clearAndSetSemantics {}, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
