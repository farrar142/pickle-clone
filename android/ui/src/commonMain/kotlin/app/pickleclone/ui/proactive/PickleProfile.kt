package app.pickleclone.ui.proactive

import androidx.compose.foundation.layout.offset
import org.jetbrains.compose.resources.painterResource
import app.pickleclone.ui.resources.look_change
import app.pickleclone.ui.look.LookEditor
import app.pickleclone.ui.look.LocalLookEditor
import app.pickleclone.designsystem.PickleIcons
import androidx.compose.material3.Icon
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.clickable
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.material3.Text
import androidx.compose.runtime.remember
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.ui.resources.speech_apply
import androidx.compose.material3.RadioButton
import androidx.compose.ui.semantics.Role
import app.pickleclone.ui.AccountValues
import app.pickleclone.ui.basics.HistoryPage
import app.pickleclone.ui.basics.rememberHistoryServed
import app.pickleclone.ui.resources.history_title
import app.pickleclone.ui.resources.speech_casual
import app.pickleclone.ui.resources.speech_casual_example
import app.pickleclone.ui.resources.speech_casual_say
import app.pickleclone.ui.resources.speech_polite
import app.pickleclone.ui.resources.speech_polite_example
import app.pickleclone.ui.resources.speech_polite_say
import app.pickleclone.ui.resources.speech_title
import app.pickleclone.ui.BackHandler
import app.pickleclone.ui.LocalAccountProfile
import app.pickleclone.ui.basics.AccountEditor
import app.pickleclone.ui.basics.AccountField
import app.pickleclone.ui.resources.pickle_profile_name
import androidx.compose.runtime.produceState
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.Chevron
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.OverlayScreen
import app.pickleclone.designsystem.PickleDisc
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.ui.SubPage
import app.pickleclone.ui.call.VoiceList
import app.pickleclone.ui.call.voiceName
import app.pickleclone.ui.call.VoiceRow
import app.pickleclone.ui.call.rememberVoiceChoice
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.schedules_title
import app.pickleclone.ui.resources.voice_title
import org.jetbrains.compose.resources.stringResource

/** 채팅 머리의 피클을 누르면 여는 프로필. */
@Composable
fun PickleProfile(pickleName: String, onBack: () -> Unit, onSpeak: (String) -> Unit, voiceReady: Boolean = true) {
    var schedules by rememberSaveable { mutableStateOf(false) }
    var voices by rememberSaveable { mutableStateOf(false) }
    var renaming by rememberSaveable { mutableStateOf(false) }
    val account = LocalAccountProfile.current
    // 값을 바꾸는 API 가 없는 옛 서버에는 「이름」·「말투」 줄이 없다.
    val values by produceState<AccountValues?>(null, account, renaming) { value = account?.load() }
    var speech by rememberSaveable { mutableStateOf(false) }
    var history by rememberSaveable { mutableStateOf(false) }
    val historyServed = rememberHistoryServed()
    val style = values?.takeIf { it.country == "KR" || it.country == "JP" }?.speechStyle
    val featureOn = serverFeatureOn()
    val voice = rememberVoiceChoice(voiceReady)
    var look by rememberSaveable { mutableStateOf(false) }
    val editor = LocalLookEditor.current
    val canEdit = produceState(false, editor) { value = editor?.enabled() == true }.value
    val back = {
        when {
            schedules -> schedules = false
            voices -> voices = false
            renaming -> renaming = false
            look -> look = false
            speech -> speech = false
            history -> history = false
            else -> onBack()
        }
    }
    BackHandler(onBack = back)
    OverlayScreen {
        if (schedules) {
            // 목록·자세히·수정의 뒤로 가기는 그 화면이 정한다.
            SchedulesScreen(back)
        } else if (history) {
            HistoryPage(back)
        } else if (voices) {
            SubPage(stringResource(Res.string.voice_title), back) { VoiceList(voice) }
        } else if (renaming) {
            SubPage(stringResource(Res.string.pickle_profile_name), back) { AccountEditor(AccountField.PickleName.name) { renaming = false } }
        } else if (look && editor != null) {
            LookEditor(editor, values?.country, back)
        } else if (speech) {
            SubPage(stringResource(Res.string.speech_title), back) { SpeechStyles(style, onSpeak) }
        } else {
            SubPage(pickleName, back) {
                Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                    Box(Modifier.align(Alignment.CenterHorizontally).padding(vertical = PickleTheme.spacing.lg).then(if (canEdit) Modifier.clickable { look = true } else Modifier)) {
                        PickleDisc(PickleTheme.sizes.pickleLg)
                        if (canEdit) Icon(painterResource(PickleIcons.Writing), contentDescription = stringResource(Res.string.look_change), Modifier.align(Alignment.BottomEnd).offset(x = PickleTheme.sizes.icon).size(PickleTheme.sizes.icon), tint = MaterialTheme.colorScheme.primary)
                    }
                    if (canEdit) ListRow(stringResource(Res.string.look_change), onClick = { look = true }, trailing = { Chevron() })
                    if (values != null) ListRow(stringResource(Res.string.pickle_profile_name), detail = pickleName, onClick = { renaming = true }, trailing = { Chevron() })
                    if (style != null) ListRow(stringResource(Res.string.speech_title), detail = stringResource(if (style == "casual") Res.string.speech_casual else Res.string.speech_polite), onClick = { speech = true }, trailing = { Chevron() })
                    if (voice.offered) VoiceRow(voice.current?.let { voiceName(it) }.orEmpty()) { voices = true }
                    if (historyServed) ListRow(stringResource(Res.string.history_title), onClick = { history = true }, trailing = { Chevron() })
                    if (featureOn) ListRow(stringResource(Res.string.schedules_title), onClick = { schedules = true }, trailing = { Chevron() })
                }
            }
        }
    }
}

/** 말투 고르기: 고르면 예시 대화를 보이고, 「적용하기」를 눌러야 그 말을 내 말로 보낸다(명세 16 §9). */
@Composable
private fun SpeechStyles(current: String?, onSpeak: (String) -> Unit) {
    val styles = listOf(
        "polite" to Triple(Res.string.speech_polite, Res.string.speech_polite_example, Res.string.speech_polite_say),
        "casual" to Triple(Res.string.speech_casual, Res.string.speech_casual_example, Res.string.speech_casual_say),
    )
    var picked by rememberSaveable { mutableStateOf(current) }
    var applied by remember { mutableStateOf(false) }
    val (_, example, say) = (styles.firstOrNull { it.first == picked } ?: styles.first()).second
    val phrase = stringResource(say)
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        for ((style, texts) in styles) {
            val selected = style == picked
            ListRow(
                stringResource(texts.first),
                modifier = Modifier.selectable(selected = selected, role = Role.RadioButton) { picked = style },
                trailing = { RadioButton(selected = selected, onClick = null) },
            )
        }
        Column(Modifier.fillMaxWidth().padding(PickleTheme.spacing.screenHorizontal, PickleTheme.spacing.lg), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
            Text(
                phrase,
                Modifier.align(Alignment.End).background(PickleTheme.colors.bubbleMine, PickleTheme.shapes.bubbleMine).padding(PickleTheme.spacing.lg, PickleTheme.spacing.md),
                style = MaterialTheme.typography.bodyMedium,
                color = PickleTheme.colors.onBubbleMine,
            )
            Text(
                stringResource(example),
                Modifier.background(PickleTheme.colors.bubbleAgent, PickleTheme.shapes.bubbleAgent).padding(PickleTheme.spacing.lg, PickleTheme.spacing.md),
                style = MaterialTheme.typography.bodyMedium,
                color = PickleTheme.colors.onBubbleAgent,
            )
            PickleButton(
                stringResource(Res.string.speech_apply),
                {
                    applied = true
                    onSpeak(phrase)
                },
                Modifier.fillMaxWidth(),
                enabled = !applied && picked != current,
            )
        }
    }
}
