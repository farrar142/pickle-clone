package app.pickleclone.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.VisualTransformation
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text

/** 이것이 화면에 있는 동안 화면 캡처를 막고 Autofill 에서 뺀다(명세 §2·§10). */
@Composable
expect fun SecureScreen()

/** 안의 입력칸에서 키보드 학습을 끈다. */
@Composable
internal expect fun NoKeyboardLearning(content: @Composable () -> Unit)

/**
 * 비밀이나 아이디를 넣는 칸. 키보드 학습을 끄고, 글자를 고를 수 없어 복사·잘라내기 메뉴가 없다.
 * 값은 부른 쪽이 `remember` 로만 들고 있는다.
 */
@Composable
fun SecureField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
    secret: Boolean = false,
    keyboardType: KeyboardType = if (secret) KeyboardType.Password else KeyboardType.Text,
    enabled: Boolean = true,
    error: String? = null,
    placeholder: String? = null,
    /** 보이는 모양만 바꾼다([secret] 이면 가리기가 먼저다). */
    shownAs: VisualTransformation = VisualTransformation.None,
) {
    var field by remember { mutableStateOf(TextFieldValue(value)) }
    val shown = if (field.text == value) field else TextFieldValue(value, TextRange(value.length))
    NoKeyboardLearning {
        Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs)) {
            // 이름은 칸의 접근성 이름으로 한 번만 읽는다.
            Text(label, Modifier.clearAndSetSemantics {}, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelMedium)
            OutlinedTextField(
                value = shown,
                onValueChange = {
                    field = it.copy(selection = TextRange(it.selection.end))
                    if (it.text != value) onValueChange(it.text)
                },
                modifier = Modifier.fillMaxWidth().semantics {
                    contentDescription = label
                    if (error != null) error(error)
                },
                enabled = enabled,
                placeholder = placeholder?.let { { Text(it, style = MaterialTheme.typography.bodyLarge) } },
                isError = error != null,
                singleLine = true,
                shape = PickleTheme.shapes.field,
                textStyle = MaterialTheme.typography.bodyLarge,
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = keyboardType),
                visualTransformation = if (secret) PasswordVisualTransformation() else shownAs,
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = PickleTheme.colors.surfaceRaised,
                    unfocusedContainerColor = PickleTheme.colors.surfaceRaised,
                    errorContainerColor = PickleTheme.colors.surfaceRaised,
                    errorTextColor = MaterialTheme.colorScheme.error,
                ),
            )
            if (error != null) Text(error, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
        }
    }
}
