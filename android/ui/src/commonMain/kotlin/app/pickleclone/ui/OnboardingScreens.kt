package app.pickleclone.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import app.pickleclone.ui.resources.marketing_agree
import app.pickleclone.ui.resources.pickle_name_suggestions
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.platform.LocalFocusManager
import org.jetbrains.compose.resources.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import app.pickleclone.UiError
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleDisc
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.ScreenState
import app.pickleclone.designsystem.ScreenStateKind
import app.pickleclone.designsystem.Text
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.account_delete
import app.pickleclone.ui.resources.error_underage
import app.pickleclone.ui.resources.error_birth_future
import app.pickleclone.ui.resources.error_birth_invalid
import app.pickleclone.ui.resources.next
import app.pickleclone.ui.resources.offline_message
import app.pickleclone.ui.resources.pickle_name_hint
import app.pickleclone.ui.resources.pickle_name_title
import app.pickleclone.ui.resources.profile_birth_day
import app.pickleclone.ui.resources.profile_birth_month
import app.pickleclone.ui.resources.profile_birth_year
import app.pickleclone.ui.resources.profile_name
import app.pickleclone.ui.resources.profile_title
import app.pickleclone.ui.resources.setting_in_progress
import app.pickleclone.ui.resources.sign_out
import app.pickleclone.ui.resources.terms_agree
import app.pickleclone.ui.resources.terms_body
import app.pickleclone.ui.resources.terms_title
import kotlinx.datetime.TimeZone
import kotlinx.datetime.todayIn
import kotlin.time.Clock
import org.jetbrains.compose.resources.StringResource

@Composable
private fun Headline(text: String) {
    Text(text, style = MaterialTheme.typography.headlineMedium)
}

@Composable
private fun NextButton(enabled: Boolean, busy: Boolean, onClick: () -> Unit) {
    PickleButton(stringResource(Res.string.next), onClick, Modifier.fillMaxWidth(), enabled = enabled && !busy)
}

@Composable
private fun Consent(checked: Boolean, label: StringResource, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget).toggleable(value = checked, role = Role.Checkbox, onValueChange = onChange),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
    ) {
        Checkbox(checked = checked, onCheckedChange = null)
        Text(stringResource(label), style = MaterialTheme.typography.bodyLarge)
    }
}

@Composable
fun ProfileScreen(
    error: UiError?,
    busy: Boolean,
    minAge: Int? = null,
    /** 나이가 모자란 화면의 「계정 지우기」(명세 16 §6·§7). null 이면 단추가 없다. */
    onDeleteAccount: (() -> Unit)? = null,
    /** 아직 약관에 동의하지 않았으면 이 화면에서 함께 받는다. */
    terms: Boolean = false,
    onSubmit: (name: String, birthDate: String, marketing: Boolean) -> Unit,
) {
    var agreed by rememberSaveable { mutableStateOf(false) }
    var marketing by rememberSaveable { mutableStateOf(false) }
    var name by rememberSaveable { mutableStateOf("") }
    var year by rememberSaveable { mutableStateOf("") }
    var month by rememberSaveable { mutableStateOf("") }
    var day by rememberSaveable { mutableStateOf("") }
    val focus = LocalFocusManager.current
    val today = remember { Clock.System.todayIn(TimeZone.currentSystemDefault()) }
    val issue = BirthDateInput.issue(year, month, day, today)
    val iso = BirthDateInput.isoOrNull(year, month, day, today)
    var confirming by rememberSaveable { mutableStateOf(false) }
    if (confirming && iso != null) {
        BirthLockConfirm(iso, onConfirm = {
            confirming = false
            onSubmit(name, iso, marketing)
        }, onDismiss = { confirming = false })
    }
    IntroScreen(
        center = false,
        dock = {
            if (terms) {
                Consent(agreed, Res.string.terms_agree) { agreed = it }
                Consent(marketing, Res.string.marketing_agree) { marketing = it }
            }
            NextButton(enabled = name.isNotBlank() && iso != null && (agreed || !terms), busy = busy, onClick = { iso?.let { if (BirthDateInput.locks(it, deviceRegion(), today)) confirming = true else onSubmit(name, it, marketing) } })
        },
    ) {
        Headline(stringResource(Res.string.profile_title))
        PickleField(name, { name = it }, stringResource(Res.string.profile_name))
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
            BirthPartField(year, Res.string.profile_birth_year, BirthDateInput.YEAR_LENGTH, Modifier.weight(2f)) {
                year = it
                if (it.length == BirthDateInput.YEAR_LENGTH) focus.moveFocus(FocusDirection.Next)
            }
            BirthPartField(month, Res.string.profile_birth_month, BirthDateInput.PART_LENGTH, Modifier.weight(1f)) {
                month = it
                if (it.length == BirthDateInput.PART_LENGTH) focus.moveFocus(FocusDirection.Next)
            }
            BirthPartField(day, Res.string.profile_birth_day, BirthDateInput.PART_LENGTH, Modifier.weight(1f), isError = issue != null) { day = it }
        }
        if (issue != null) {
            ErrorBox(stringResource(if (issue == BirthIssue.Future) Res.string.error_birth_future else Res.string.error_birth_invalid))
        }
        if (error == UiError.Underage && minAge != null) {
            ErrorBox(stringResource(Res.string.error_underage, minAge))
            if (onDeleteAccount != null) PickleButton(stringResource(Res.string.account_delete), onDeleteAccount, Modifier.fillMaxWidth(), ButtonKind.TextDanger)
        } else {
            ErrorBoxLine(error)
        }
        if (terms) {
            Text(stringResource(Res.string.terms_title), style = MaterialTheme.typography.titleMedium)
            Text(stringResource(Res.string.terms_body), style = MaterialTheme.typography.bodyMedium)
        }
        if (busy) Progress()
    }
}

@Composable
internal fun BirthPartField(value: String, label: StringResource, maxLength: Int, modifier: Modifier, isError: Boolean = false, onChange: (String) -> Unit) {
    PickleField(
        value = value,
        onValueChange = { onChange(BirthDateInput.digits(it, maxLength)) },
        label = stringResource(label),
        modifier = modifier,
        isError = isError,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
    )
}

@Composable
fun PickleNameScreen(
    error: UiError?,
    busy: Boolean,
    /** 통화 목소리를 고르는 자리. 고를 수 없는 서버에서는 줄이 없다. */
    voices: @Composable () -> Unit = {},
    onSubmit: (String) -> Unit,
) {
    var name by rememberSaveable { mutableStateOf("") }
    val nameError = error?.takeIf { it == UiError.InvalidPickleName }
    IntroScreen(dock = { NextButton(enabled = name.isNotBlank(), busy = busy, onClick = { onSubmit(name) }) }) {
        PickleDisc(PickleTheme.sizes.pickleIntro)
        Headline(stringResource(Res.string.pickle_name_title))
        PickleField(name, { name = it }, stringResource(Res.string.pickle_name_hint), error = nameError?.let { errorText(it) })
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
            for (suggested in stringResource(Res.string.pickle_name_suggestions).split(',')) {
                PickleButton(suggested, { name = suggested }, kind = ButtonKind.Outline)
            }
        }
        voices()
        ErrorBoxLine(error.takeIf { nameError == null })
        if (busy) Progress()
    }
}

@Composable
fun SettingScreen(pickleName: String, onSignOut: () -> Unit) {
    IntroFrame(dock = { PickleButton(stringResource(Res.string.sign_out), onSignOut, Modifier.fillMaxWidth(), ButtonKind.Text) }) {
        ScreenState(ScreenStateKind.Waiting, stringResource(Res.string.setting_in_progress, pickleName, objectParticle(pickleName)), Modifier.weight(1f))
    }
}

/** 세션은 있으나 서버에 닿지 못한 시작 화면. 연결이 돌아오면 저절로 넘어간다. */
@Composable
fun OfflineScreen(onRetry: () -> Unit) {
    IntroFrame { LoadFailed(stringResource(Res.string.offline_message), onRetry, Modifier.weight(1f)) }
}
