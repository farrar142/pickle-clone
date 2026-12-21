package kr.co.sandcorp.pickle.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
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
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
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
private fun StepColumn(content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier.fillMaxSize().padding(PickleTheme.spacing.xxl),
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
    StepColumn {
        Text(stringResource(R.string.terms_title), style = MaterialTheme.typography.headlineSmall)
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
    var birth by rememberSaveable { mutableStateOf("") }
    StepColumn {
        Text(stringResource(R.string.profile_title), style = MaterialTheme.typography.headlineSmall)
        OutlinedTextField(
            value = name,
            onValueChange = { name = it },
            label = { Text(stringResource(R.string.profile_name)) },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = birth,
            onValueChange = { birth = it },
            label = { Text(stringResource(R.string.profile_birth)) },
            placeholder = { Text(stringResource(R.string.profile_birth_example)) },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            modifier = Modifier.fillMaxWidth(),
        )
        ErrorLine(error)
        SubmitButton(
            stringResource(R.string.next),
            enabled = name.isNotBlank() && birth.isNotBlank(),
            busy = busy,
            onClick = { onSubmit(name, birth) },
        )
    }
}

@Composable
fun PickleNameScreen(error: UiError?, busy: Boolean, onSubmit: (String) -> Unit) {
    var name by rememberSaveable { mutableStateOf("") }
    StepColumn {
        Text(stringResource(R.string.pickle_name_title), style = MaterialTheme.typography.headlineSmall)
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
fun SettingScreen(pickleName: String) {
    StepColumn {
        Text(
            stringResource(R.string.setting_in_progress, pickleName),
            style = MaterialTheme.typography.headlineSmall,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth(),
        )
        Box(Modifier.fillMaxWidth(), Alignment.Center) { CircularProgressIndicator() }
    }
}

@Composable
fun ChatPlaceholderScreen(pickleName: String?) {
    Box(Modifier.fillMaxSize(), Alignment.Center) {
        Text(
            pickleName ?: stringResource(R.string.app_name),
            style = MaterialTheme.typography.titleLarge,
        )
    }
}
