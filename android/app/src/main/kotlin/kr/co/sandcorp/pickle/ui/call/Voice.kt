package kr.co.sandcorp.pickle.ui.call

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.PickleVoices
import kr.co.sandcorp.pickle.protocol.pickleVoices
import kr.co.sandcorp.pickle.protocol.setPickleVoice
import kr.co.sandcorp.pickle.ui.proactive.LocalProactive

/** 피클의 통화 목소리. [voices] 가 둘 미만이면 고르는 줄이 없다. */
internal class VoiceChoice(val voices: PickleVoices, val failed: Boolean, val select: (String) -> Unit) {
    val offered get() = voices.voices.size > 1
    val label get() = voices.voices.firstOrNull { it.id == voices.voice }?.label.orEmpty()
}

/** [ready] 가 아니면 서버를 부르지 않는다. 서버에 닿지 못해도 줄이 없다. */
@Composable
internal fun rememberVoiceChoice(ready: Boolean): VoiceChoice {
    val server = LocalProactive.current.server
    val scope = rememberCoroutineScope()
    var voices by remember { mutableStateOf(PickleVoices()) }
    var saving by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(server, ready) {
        if (!ready || server == null) return@LaunchedEffect
        (server.sessions.authorized { server.api.pickleVoices(it) } as? ApiResult.Ok)?.let { voices = it.value }
    }
    return VoiceChoice(voices, failed) { id ->
        if (server == null || saving || id == voices.voice) return@VoiceChoice
        // 누르면 바로 바꾸고, 저장에 실패하면 이전 값으로 돌린다.
        val before = voices
        voices = before.copy(voice = id)
        saving = true
        failed = false
        scope.launch {
            if (server.sessions.authorized { server.api.setPickleVoice(it, id) } !is ApiResult.Ok) {
                voices = before
                failed = true
            }
            saving = false
        }
    }
}

/** 피클 프로필의 「목소리」 줄. */
@Composable
internal fun VoiceRow(label: String, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget).clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(stringResource(R.string.voice_title), Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
        Text(label, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
internal fun VoiceList(choice: VoiceChoice) {
    Column(Modifier.fillMaxWidth()) {
        for (voice in choice.voices.voices) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget)
                    .selectable(selected = voice.id == choice.voices.voice, role = Role.RadioButton) { choice.select(voice.id) }
                    .padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
                horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(voice.label, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
                RadioButton(selected = voice.id == choice.voices.voice, onClick = null)
            }
        }
        if (choice.failed) {
            Text(
                stringResource(R.string.voice_save_failed),
                Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
            )
        }
    }
}
