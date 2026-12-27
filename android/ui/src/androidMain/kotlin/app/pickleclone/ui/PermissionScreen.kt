package app.pickleclone.ui

import org.jetbrains.compose.resources.stringResource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.ResultKind
import app.pickleclone.designsystem.ResultLine
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.Text
import app.pickleclone.designsystem.TopTabs
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.permission_always
import app.pickleclone.ui.resources.permission_always_description
import app.pickleclone.ui.resources.permission_applied
import app.pickleclone.ui.resources.permission_apply
import app.pickleclone.ui.resources.permission_apply_error
import app.pickleclone.ui.resources.permission_in_use
import app.pickleclone.ui.resources.permission_irreversible
import app.pickleclone.ui.resources.permission_irreversible_description
import app.pickleclone.ui.resources.permission_load_error
import app.pickleclone.ui.resources.permission_needed
import app.pickleclone.ui.resources.permission_needed_description
import app.pickleclone.ui.resources.permission_step_high
import app.pickleclone.ui.resources.permission_step_low
import app.pickleclone.ui.resources.permission_step_middle
import app.pickleclone.ui.resources.permission_talk
import app.pickleclone.ui.resources.permission_talk_note
import app.pickleclone.ui.resources.permission_talk_title
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.StringResource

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
private enum class Level(val wire: String, val step: StringResource, val title: StringResource, val description: StringResource) {
    Low("ask_always", Res.string.permission_step_low, Res.string.permission_always, Res.string.permission_always_description),
    Middle("ask_irreversible", Res.string.permission_step_middle, Res.string.permission_irreversible, Res.string.permission_irreversible_description),
    High("ask_when_needed", Res.string.permission_step_high, Res.string.permission_needed, Res.string.permission_needed_description),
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
        if (loadFailed) {
            LoadFailed(stringResource(Res.string.permission_load_error), { attempt++ })
        } else {
            Box(Modifier.fillMaxSize(), Alignment.Center) { Progress() }
        }
        return
    }
    val selected = picked ?: now
    val level = Level.entries.firstOrNull { it.wire == selected } ?: Level.Low
    val saved = Level.entries.firstOrNull { it.wire == now } ?: Level.Low
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        TopTabs(
            Level.entries.map { stringResource(it.step) },
            selected = level.ordinal,
            onSelect = {
                picked = Level.entries[it].wire
                applyFailed = false
            },
            marked = saved.ordinal,
            mark = stringResource(Res.string.permission_in_use),
        )
        Column(
            Modifier.fillMaxWidth().padding(PickleTheme.spacing.screenHorizontal),
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        ) {
            Text(stringResource(level.title), Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurface)
            Text(stringResource(level.description), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (applyFailed) ErrorBox(stringResource(Res.string.permission_apply_error, stringResource(saved.step)))
            if (level.wire == now) {
                ResultLine(ResultKind.Succeeded, stringResource(Res.string.permission_applied))
            } else {
                PickleButton(
                    stringResource(Res.string.permission_apply, pickleName),
                    {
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
                    Modifier.fillMaxWidth(),
                    enabled = !applying,
                )
            }
        }
        SectionTitle(stringResource(Res.string.permission_talk_title))
        Column(
            Modifier.fillMaxWidth().padding(PickleTheme.spacing.screenHorizontal),
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        ) {
            Text(stringResource(Res.string.permission_talk_note, pickleName), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            PickleButton(stringResource(Res.string.permission_talk, pickleName), onTalk, Modifier.fillMaxWidth(), ButtonKind.Outline)
        }
    }
}
