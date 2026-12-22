package kr.co.sandcorp.pickle.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text

/** 권한 설정이 서버와 주고받는 것. */
class PermissionUi(
    /** 지금 저장값. 못 받으면 null. */
    val load: suspend () -> String? = { null },
    /** 저장에 성공하면 true. */
    val apply: suspend (level: String) -> Boolean = { false },
    /** 다른 기기·채팅에서 바뀐 값(`autonomy.changed`). */
    val changes: Flow<String> = emptyFlow(),
)

/** 칸 순서와 문구(둘째 조각 명세 §2). */
private enum class Level(val wire: String, val step: Int, val title: Int, val description: Int) {
    Low("ask_always", R.string.permission_step_low, R.string.permission_always, R.string.permission_always_description),
    Middle("ask_irreversible", R.string.permission_step_middle, R.string.permission_irreversible, R.string.permission_irreversible_description),
    High("ask_when_needed", R.string.permission_step_high, R.string.permission_needed, R.string.permission_needed_description),
}

@Composable
internal fun PermissionScreen(pickleName: String, ui: PermissionUi, onTalk: () -> Unit) {
    var current by remember { mutableStateOf<String?>(null) }
    /** 사용자가 고르던 칸. null 이면 현재값을 따라간다. */
    var picked by rememberSaveable { mutableStateOf<String?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    var loadFailed by remember { mutableStateOf(false) }
    var applying by remember { mutableStateOf(false) }
    var applyFailed by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) { ui.changes.collect { current = it } }
    LaunchedEffect(attempt) {
        loadFailed = false
        val loaded = ui.load()
        // 받는 동안 이벤트가 왔으면 그 값이 더 새것이다.
        if (current == null) current = loaded
        loadFailed = current == null
    }
    val now = current
    if (now == null) {
        Box(Modifier.fillMaxSize(), Alignment.Center) {
            if (loadFailed) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(stringResource(R.string.permission_load_error), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    TextButton(onClick = { attempt++ }) { Text(stringResource(R.string.connect_retry)) }
                }
            } else {
                CircularProgressIndicator()
            }
        }
        return
    }
    val selected = picked ?: now
    val level = Level.entries.firstOrNull { it.wire == selected } ?: Level.Low
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(PickleTheme.spacing.screenHorizontal),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
    ) {
        Row(
            Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, PickleTheme.shapes.pill).selectableGroup(),
        ) {
            for (l in Level.entries) {
                val on = l == level
                Box(
                    Modifier
                        .weight(1f)
                        .heightIn(min = PickleTheme.sizes.touchTarget)
                        .background(if (on) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant, PickleTheme.shapes.pill)
                        .selectable(selected = on, role = Role.RadioButton) {
                            picked = l.wire
                            applyFailed = false
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        stringResource(l.step),
                        style = MaterialTheme.typography.titleSmall,
                        color = if (on) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        Text(stringResource(level.title), style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
        Text(stringResource(level.description), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (applyFailed) Text(stringResource(R.string.permission_apply_error), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        val applied = level.wire == now
        Button(
            onClick = {
                applying = true
                applyFailed = false
                scope.launch {
                    if (ui.apply(level.wire)) {
                        current = level.wire
                        picked = null
                    } else {
                        applyFailed = true
                    }
                    applying = false
                }
            },
            enabled = !applied && !applying,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(if (applied) stringResource(R.string.permission_applied) else stringResource(R.string.permission_apply, pickleName))
        }
        Text(stringResource(R.string.permission_talk_note, pickleName), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        OutlinedButton(onClick = onTalk, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.permission_talk, pickleName)) }
    }
}
