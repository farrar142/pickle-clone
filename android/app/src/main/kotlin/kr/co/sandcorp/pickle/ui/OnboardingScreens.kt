package kr.co.sandcorp.pickle.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import kr.co.sandcorp.pickle.designsystem.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.text.style.TextAlign
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.UiError
import kr.co.sandcorp.pickle.designsystem.PickleTheme

@Composable
private fun StepColumn(scroll: Boolean = true, content: @Composable ColumnScope.() -> Unit) {
    // 키보드가 올라와도 버튼이 가리지 않도록 키보드 높이만큼 비우고, 칸이 많으면 스크롤한다.
    Column(
        Modifier.fillMaxSize().imePadding().let { if (scroll) it.verticalScroll(rememberScrollState()) else it }.padding(PickleTheme.spacing.screenHorizontal),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.lg, Alignment.CenterVertically),
    ) { content() }
}

@Composable
private fun SubmitButton(label: String, enabled: Boolean, busy: Boolean, onClick: () -> Unit) {
    Button(onClick = onClick, enabled = enabled && !busy, modifier = Modifier.fillMaxWidth()) {
        if (busy) CircularProgressIndicator() else Text(label)
    }
}

@Composable
fun TermsScreen(error: UiError?, busy: Boolean, onAgree: () -> Unit) {
    var agreed by rememberSaveable { mutableStateOf(false) }
    StepColumn(scroll = false) {
        Text(stringResource(R.string.terms_title), style = MaterialTheme.typography.displaySmall)
        Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
            Text(stringResource(R.string.terms_body), style = MaterialTheme.typography.bodyMedium)
        }
        Row(
            Modifier.toggleable(value = agreed, role = Role.Checkbox, onValueChange = { agreed = it }),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Checkbox(checked = agreed, onCheckedChange = null)
            Text(stringResource(R.string.terms_agree))
        }
        ErrorLine(error)
        SubmitButton(stringResource(R.string.next), enabled = agreed, busy = busy, onClick = onAgree)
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
    StepColumn {
        Text(stringResource(R.string.profile_title), style = MaterialTheme.typography.displaySmall)
        OutlinedTextField(
            value = name,
            onValueChange = { name = it },
            label = { Text(stringResource(R.string.profile_name)) },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
            BirthPartField(year, R.string.profile_birth_year, BirthDateInput.YEAR_LENGTH, Modifier.weight(2f)) {
                year = it
                if (it.length == BirthDateInput.YEAR_LENGTH) focus.moveFocus(FocusDirection.Next)
            }
            BirthPartField(month, R.string.profile_birth_month, BirthDateInput.PART_LENGTH, Modifier.weight(1f)) {
                month = it
                if (it.length == BirthDateInput.PART_LENGTH) focus.moveFocus(FocusDirection.Next)
            }
            BirthPartField(day, R.string.profile_birth_day, BirthDateInput.PART_LENGTH, Modifier.weight(1f)) { day = it }
        }
        if (issue != null) {
            Text(
                stringResource(if (issue == BirthIssue.Future) R.string.error_birth_future else R.string.error_birth_invalid),
                color = MaterialTheme.colorScheme.error,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        ErrorLine(error)
        SubmitButton(
            stringResource(R.string.next),
            enabled = name.isNotBlank() && iso != null,
            busy = busy,
            onClick = { iso?.let { onSubmit(name, it) } },
        )
    }
}

@Composable
private fun BirthPartField(value: String, label: Int, maxLength: Int, modifier: Modifier, onChange: (String) -> Unit) {
    OutlinedTextField(
        value = value,
        onValueChange = { onChange(BirthDateInput.digits(it, maxLength)) },
        label = { Text(stringResource(label)) },
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
        modifier = modifier,
    )
}

@Composable
fun PickleNameScreen(error: UiError?, busy: Boolean, onSubmit: (String) -> Unit) {
    var name by rememberSaveable { mutableStateOf("") }
    StepColumn {
        Text(stringResource(R.string.pickle_name_title), style = MaterialTheme.typography.displaySmall)
        OutlinedTextField(
            value = name,
            onValueChange = { name = it },
            label = { Text(stringResource(R.string.pickle_name_hint)) },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        ErrorLine(error)
        SubmitButton(stringResource(R.string.next), enabled = name.isNotBlank(), busy = busy, onClick = { onSubmit(name) })
    }
}

@Composable
fun SettingScreen(pickleName: String, onSignOut: () -> Unit) {
    StepColumn(scroll = false) {
        Text(
            stringResource(R.string.setting_in_progress, pickleName, objectParticle(pickleName)),
            style = MaterialTheme.typography.displaySmall,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth(),
        )
        Box(Modifier.fillMaxWidth(), Alignment.Center) { CircularProgressIndicator() }
        TextButton(onClick = onSignOut, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.sign_out)) }
    }
}

/** 세션은 있으나 서버에 닿지 못한 시작 화면. 연결이 돌아오면 저절로 넘어간다. */
@Composable
fun OfflineScreen(onRetry: () -> Unit) {
    StepColumn(scroll = false) {
        Text(
            stringResource(R.string.error_network),
            style = MaterialTheme.typography.titleMedium,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth(),
        )
        Box(Modifier.fillMaxWidth(), Alignment.Center) { CircularProgressIndicator() }
        TextButton(onClick = onRetry, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.connect_retry)) }
    }
}
