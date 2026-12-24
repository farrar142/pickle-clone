package kr.co.sandcorp.pickle.ui

import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import kr.co.sandcorp.pickle.designsystem.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import java.time.LocalDate
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.ButtonKind
import kr.co.sandcorp.pickle.designsystem.ErrorBox
import kr.co.sandcorp.pickle.designsystem.LoadFailed
import kr.co.sandcorp.pickle.designsystem.PickleButton
import kr.co.sandcorp.pickle.designsystem.PickleDisc
import kr.co.sandcorp.pickle.designsystem.PickleField
import kr.co.sandcorp.pickle.designsystem.Progress
import kr.co.sandcorp.pickle.designsystem.ScreenState
import kr.co.sandcorp.pickle.designsystem.ScreenStateKind
import kr.co.sandcorp.pickle.UiError
import kr.co.sandcorp.pickle.designsystem.PickleTheme

@Composable
private fun Headline(text: String) {
    Text(text, style = MaterialTheme.typography.headlineMedium)
}

@Composable
private fun NextButton(enabled: Boolean, busy: Boolean, onClick: () -> Unit) {
    PickleButton(stringResource(R.string.next), onClick, Modifier.fillMaxWidth(), enabled = enabled && !busy)
}

@Composable
fun TermsScreen(error: UiError?, busy: Boolean, onAgree: () -> Unit) {
    var agreed by rememberSaveable { mutableStateOf(false) }
    IntroScreen(
        center = false,
        dock = {
            Row(
                Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget)
                    .toggleable(value = agreed, role = Role.Checkbox, onValueChange = { agreed = it }),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
            ) {
                Checkbox(checked = agreed, onCheckedChange = null)
                Text(stringResource(R.string.terms_agree), style = MaterialTheme.typography.bodyLarge)
            }
            NextButton(enabled = agreed, busy = busy, onClick = onAgree)
        },
    ) {
        Headline(stringResource(R.string.terms_title))
        Text(stringResource(R.string.terms_body), style = MaterialTheme.typography.bodyMedium)
        ErrorBoxLine(error)
        if (busy) Progress()
    }
}

@Composable
fun ProfileScreen(error: UiError?, busy: Boolean, onSubmit: (name: String, birthDate: String) -> Unit) {
    var name by rememberSaveable { mutableStateOf("") }
    var year by rememberSaveable { mutableStateOf("") }
    var month by rememberSaveable { mutableStateOf("") }
    var day by rememberSaveable { mutableStateOf("") }
    val focus = LocalFocusManager.current
    val today = remember { LocalDate.now() }
    val issue = BirthDateInput.issue(year, month, day, today)
    val iso = BirthDateInput.isoOrNull(year, month, day, today)
    IntroScreen(
        center = false,
        dock = { NextButton(enabled = name.isNotBlank() && iso != null, busy = busy, onClick = { iso?.let { onSubmit(name, it) } }) },
    ) {
        Headline(stringResource(R.string.profile_title))
        PickleField(name, { name = it }, stringResource(R.string.profile_name))
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
            BirthPartField(year, R.string.profile_birth_year, BirthDateInput.YEAR_LENGTH, Modifier.weight(2f)) {
                year = it
                if (it.length == BirthDateInput.YEAR_LENGTH) focus.moveFocus(FocusDirection.Next)
            }
            BirthPartField(month, R.string.profile_birth_month, BirthDateInput.PART_LENGTH, Modifier.weight(1f)) {
                month = it
                if (it.length == BirthDateInput.PART_LENGTH) focus.moveFocus(FocusDirection.Next)
            }
            BirthPartField(day, R.string.profile_birth_day, BirthDateInput.PART_LENGTH, Modifier.weight(1f), isError = issue != null) { day = it }
        }
        if (issue != null) {
            ErrorBox(stringResource(if (issue == BirthIssue.Future) R.string.error_birth_future else R.string.error_birth_invalid))
        }
        ErrorBoxLine(error)
        if (busy) Progress()
    }
}

@Composable
private fun BirthPartField(value: String, label: Int, maxLength: Int, modifier: Modifier, isError: Boolean = false, onChange: (String) -> Unit) {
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
fun PickleNameScreen(error: UiError?, busy: Boolean, onSubmit: (String) -> Unit) {
    var name by rememberSaveable { mutableStateOf("") }
    val nameError = error?.takeIf { it == UiError.InvalidPickleName }
    IntroScreen(dock = { NextButton(enabled = name.isNotBlank(), busy = busy, onClick = { onSubmit(name) }) }) {
        PickleDisc(PickleTheme.sizes.pickleIntro)
        Headline(stringResource(R.string.pickle_name_title))
        PickleField(name, { name = it }, stringResource(R.string.pickle_name_hint), error = nameError?.let { errorText(it) })
        ErrorBoxLine(error.takeIf { nameError == null })
        if (busy) Progress()
    }
}

@Composable
fun SettingScreen(pickleName: String, onSignOut: () -> Unit) {
    IntroFrame(dock = { PickleButton(stringResource(R.string.sign_out), onSignOut, Modifier.fillMaxWidth(), ButtonKind.Text) }) {
        ScreenState(ScreenStateKind.Waiting, stringResource(R.string.setting_in_progress, pickleName, objectParticle(pickleName)), Modifier.weight(1f))
    }
}

/** 세션은 있으나 서버에 닿지 못한 시작 화면. 연결이 돌아오면 저절로 넘어간다. */
@Composable
fun OfflineScreen(onChangeServer: (() -> Unit)? = null, onRetry: () -> Unit) {
    val dock: (@Composable ColumnScope.() -> Unit)? = onChangeServer?.let { change -> { PickleButton(stringResource(R.string.self_change_server), change, Modifier.fillMaxWidth(), ButtonKind.Text) } }
    IntroFrame(dock) { LoadFailed(stringResource(R.string.offline_message), onRetry, Modifier.weight(1f)) }
}
