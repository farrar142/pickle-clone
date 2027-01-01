package app.pickleclone.ui.call

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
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
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import app.pickleclone.designsystem.Chevron
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.CallVoice
import app.pickleclone.protocol.PickleVoices
import app.pickleclone.protocol.pickleVoices
import app.pickleclone.protocol.setPickleVoice
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.voice_preview_failed
import app.pickleclone.ui.resources.voice_save_failed
import app.pickleclone.ui.resources.voice_injoon
import app.pickleclone.ui.resources.voice_sunhi
import app.pickleclone.ui.resources.voice_title
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/** 피클의 통화 목소리. [voices] 가 둘 미만이면 고르는 줄이 없다. */
internal class VoiceChoice(val voices: PickleVoices, val failed: Boolean, val select: (String) -> Unit) {
    val offered get() = voices.voices.size > 1
    val current get() = voices.voices.firstOrNull { it.id == voices.voice }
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
        voices = before.copy(voice = id, reset = false)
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

/** 서버의 목소리 이름은 한글뿐이라 아는 목소리는 화면 언어로 쓴다. */
@Composable
internal fun voiceName(voice: CallVoice): String = when (voice.id) {
    "ko-KR-SunHiNeural" -> stringResource(Res.string.voice_sunhi)
    "ko-KR-InJoonNeural" -> stringResource(Res.string.voice_injoon)
    else -> voice.label
}

/** 피클 프로필의 「목소리」 줄. */
@Composable
internal fun VoiceRow(label: String, onClick: () -> Unit) {
    ListRow(
        stringResource(Res.string.voice_title),
        onClick = onClick,
        trailing = {
            Text(label, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Chevron()
        },
    )
}

@Composable
internal fun VoiceList(choice: VoiceChoice) {
    val preview = rememberVoicePreview()
    Column(Modifier.fillMaxWidth()) {
        for (voice in choice.voices.voices) {
            val selected = voice.id == choice.voices.voice
            ListRow(
                voiceName(voice),
                modifier = Modifier.selectable(selected = selected, role = Role.RadioButton) { choice.select(voice.id) },
                trailing = {
                    VoicePlayButton(voice, preview)
                    RadioButton(selected = selected, onClick = null)
                },
            )
        }
        if (preview.failed) ErrorBox(stringResource(Res.string.voice_preview_failed), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md))
        if (choice.failed) ErrorBox(stringResource(Res.string.voice_save_failed), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md))
    }
}
