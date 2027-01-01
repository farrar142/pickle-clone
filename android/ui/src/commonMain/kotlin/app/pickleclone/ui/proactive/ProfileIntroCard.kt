package app.pickleclone.ui.proactive

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.Value
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.answerProfileDraft
import app.pickleclone.ui.BundleCardFrame
import app.pickleclone.ui.cardStatus
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.connect_retry
import app.pickleclone.ui.resources.profile_draft_load_failed
import app.pickleclone.ui.resources.profile_draft_apply
import app.pickleclone.ui.resources.profile_draft_discard
import app.pickleclone.ui.resources.profile_draft_new
import app.pickleclone.ui.resources.profile_draft_new_say
import app.pickleclone.ui.resources.profile_draft_title
import app.pickleclone.ui.resources.profile_save_failed
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

internal const val PROFILE_INTRO_CARD = "profile-intro-card"

@Composable
internal fun ProfileIntroLoadFailed(onRetry: () -> Unit) {
    Column(Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal), Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        ErrorBox(stringResource(Res.string.profile_draft_load_failed))
        PickleButton(stringResource(Res.string.connect_retry), onRetry, kind = ButtonKind.Outline)
    }
}

/** `profile-intro-card@1`: 소개 초안. 고르기 전에는 프로필에 쓰지 않는다. */
@Composable
internal fun ProfileIntroCard(card: ProactiveCard) {
    val server = LocalProactive.current.server ?: return
    val say = LocalSayInChat.current
    val fields = (card.state as? Value.Obj)?.fields.orEmpty()
    fun text(name: String) = (fields[name] as? Value.Str)?.v
    val actionId = text("actionId").orEmpty()
    val version = (fields["version"] as? Value.Num)?.v?.toInt() ?: 0
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failed by remember(card.state) { mutableStateOf(false) }
    val status = card.state.cardStatus()
    val again = stringResource(Res.string.profile_draft_new_say)
    fun answer(apply: Boolean) {
        if (busy || !card.armed()) return
        busy = true
        failed = false
        scope.launch {
            val r = server.sessions.authorized { server.api.answerProfileDraft(it, actionId, apply, version) }
            // 그사이 바뀐 것은 카드의 글이 알린다.
            failed = r !is ApiResult.Ok && (r as? ApiResult.Failure)?.error?.code != "profile_conflict"
            busy = false
        }
    }
    BundleCardFrame(status) {
        Column(Modifier.fillMaxWidth().padding(PickleTheme.spacing.cardPadding), Arrangement.spacedBy(PickleTheme.spacing.cardGap)) {
            Text(stringResource(Res.string.profile_draft_title), style = MaterialTheme.typography.titleMedium)
            text("lightIntro")?.takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.titleSmall) }
            Text(text("bio").orEmpty(), style = MaterialTheme.typography.bodyMedium)
            text("statusText")?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            if (status == "open") {
                PickleButton(stringResource(Res.string.profile_draft_apply), { answer(true) }, Modifier.fillMaxWidth(), enabled = !busy)
                if (say != null) PickleButton(stringResource(Res.string.profile_draft_new), { if (card.armed()) say(again) }, Modifier.fillMaxWidth(), ButtonKind.Text, !busy)
                PickleButton(stringResource(Res.string.profile_draft_discard), { answer(false) }, Modifier.fillMaxWidth(), ButtonKind.Text, !busy)
            }
            if (failed) ErrorBox(stringResource(Res.string.profile_save_failed))
        }
    }
}
