package app.pickleclone.ui.call

import app.pickleclone.ui.resources.voice_preview_stop
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.PlainTooltip
import androidx.compose.material3.TooltipBox
import androidx.compose.material3.TooltipDefaults
import androidx.compose.material3.rememberTooltipState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.intl.Locale
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.SystemTextSize
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.CallVoice
import app.pickleclone.protocol.voicePreview
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.voice_preview_korean
import app.pickleclone.ui.resources.voice_preview_play
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

/** WAV 를 끝까지 튼다. 취소하면 멈춘다. */
interface SamplePlayer {
    suspend fun play(wav: ByteArray)
}

/** null 이면 기기의 재생기를 쓴다. 시험이 바꿔 끼운다. */
val LocalSamplePlayer = compositionLocalOf<SamplePlayer?> { null }

@Composable
internal expect fun rememberDeviceSamplePlayer(): SamplePlayer

/** 목소리 견본 듣기(명세 18 §7). 하나씩만 틀고, 통화 중에는 틀지 않는다. */
/** [playing] 은 지금 틀고 있는 목소리. 그 목소리를 다시 누르면 멈춘다. */
internal class VoicePreview(val enabled: Boolean, val failed: Boolean, val playing: String?, val play: (String) -> Unit)

@Composable
internal fun rememberVoicePreview(): VoicePreview {
    val server = LocalProactive.current.server
    val player = LocalSamplePlayer.current ?: rememberDeviceSamplePlayer()
    val scope = rememberCoroutineScope()
    val inCall = LocalCall.current?.calls?.state?.collectAsState()?.value != null
    val lang = Locale.current.language.take(2).lowercase().takeIf { it == "en" || it == "ja" } ?: "ko"
    var playing by remember { mutableStateOf<Job?>(null) }
    var current by remember { mutableStateOf<String?>(null) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(inCall) {
        if (inCall) {
            playing?.cancel()
            current = null
        }
    }
    return VoicePreview(!inCall && server != null, failed, current) { voice ->
        if (server == null || inCall) return@VoicePreview
        playing?.cancel()
        failed = false
        if (current == voice) {
            current = null
            return@VoicePreview
        }
        current = voice
        playing = scope.launch {
            val got = server.sessions.authorized { server.api.voicePreview(it, voice, lang) }
            if (got !is ApiResult.Ok) {
                failed = true
                current = null
                return@launch
            }
            try {
                player.play(got.value)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                failed = true
            }
            // 다른 목소리로 바꾸면 이 일은 취소돼 여기에 오지 않는다.
            current = null
        }
    }
}

/** 견본이 한국어뿐이라 다른 화면 언어에서는 툴팁으로 알린다. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun VoicePlayButton(voice: CallVoice, preview: VoicePreview) {
    val button = @Composable {
        IconButton({ preview.play(voice.id) }, enabled = preview.enabled) {
            val playing = preview.playing == voice.id
            Icon(
                painterResource(if (playing) PickleIcons.Stop else PickleIcons.Speaker),
                contentDescription = stringResource(if (playing) Res.string.voice_preview_stop else Res.string.voice_preview_play, voiceName(voice)),
            )
        }
    }
    if (voice.id.startsWith("ko-") && Locale.current.language != "ko") {
        TooltipBox(
            positionProvider = TooltipDefaults.rememberPlainTooltipPositionProvider(),
            tooltip = { PlainTooltip { SystemTextSize { Text(stringResource(Res.string.voice_preview_korean)) } } },
            state = rememberTooltipState(),
            content = button,
        )
    } else {
        button()
    }
}
