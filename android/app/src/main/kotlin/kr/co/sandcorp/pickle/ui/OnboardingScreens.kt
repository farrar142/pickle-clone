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
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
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
    var birth by rememberSaveable { mutableStateOf("") }
    StepColumn {
        Text(stringResource(R.string.profile_title), style = MaterialTheme.typography.displaySmall)
        OutlinedTextField(
            value = name,
            onValueChange = { name = it },
            label = { Text(stringResource(R.string.profile_name)) },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = birth,
            onValueChange = { birth = it.filter(Char::isDigit).take(8) },
            visualTransformation = BirthDateTransformation,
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

@Composable
fun ChatPlaceholderScreen(pickleName: String?, onSignOut: () -> Unit) {
    Column(
        Modifier.fillMaxSize().padding(PickleTheme.spacing.screenHorizontal),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.lg, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(pickleName ?: stringResource(R.string.app_name), style = MaterialTheme.typography.titleLarge)
        TextButton(onClick = onSignOut) { Text(stringResource(R.string.sign_out)) }
    }
}

/** 숫자 8자리를 YYYY-MM-DD 꼴로 보여 준다(저장되는 값은 숫자만). */
private object BirthDateTransformation : VisualTransformation {
    override fun filter(text: AnnotatedString): TransformedText {
        val d = text.text
        val shown = buildString {
            d.forEachIndexed { i, c ->
                if (i == 4 || i == 6) append('-')
                append(c)
            }
        }
        val map = object : OffsetMapping {
            override fun originalToTransformed(offset: Int) = offset + (if (offset > 4) 1 else 0) + (if (offset > 6) 1 else 0)

            override fun transformedToOriginal(offset: Int) = (offset - (if (offset > 4) 1 else 0) - (if (offset > 7) 1 else 0)).coerceIn(0, d.length)
        }
        return TransformedText(AnnotatedString(shown), map)
    }
}
