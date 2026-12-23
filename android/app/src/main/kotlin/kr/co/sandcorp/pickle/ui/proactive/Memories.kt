package kr.co.sandcorp.pickle.ui.proactive

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text

internal const val MEMORIES_READY = false

/** 「피클이 아는 것」: 「내가 알려 준 것」([facts])과 「메일·일정에서 알게 된 것」. */
@Composable
internal fun KnownByPickle(facts: @Composable () -> Unit) {
    if (!LocalProactive.current.ready.memories) return facts()
    var sub by rememberSaveable { mutableStateOf(0) }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xxl)) {
            listOf(R.string.memories_told, R.string.memories_learned).forEachIndexed { i, label ->
                Text(
                    stringResource(label),
                    modifier = Modifier.heightIn(min = PickleTheme.sizes.touchTarget).clickable(role = Role.Tab) { sub = i }.padding(vertical = PickleTheme.spacing.md),
                    style = MaterialTheme.typography.titleSmall,
                    color = if (sub == i) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Box(Modifier.weight(1f)) { if (sub == 0) facts() else LearnedMemories() }
    }
}

/** 메일·일정에서 알게 된 것(#476). */
@Composable
private fun LearnedMemories() {
    ProactiveEmpty(R.string.memories_empty)
}
