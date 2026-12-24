package app.pickleclone.ui

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.view.View
import android.view.Window
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.InterceptPlatformTextInput
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.PlatformTextInputMethodRequest
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.VisualTransformation
import java.util.WeakHashMap
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text

/** 창마다 지금 몇 곳이 캡처 금지를 요청하고 있는지. 마지막 하나가 나갈 때 푼다. */
private val secured = WeakHashMap<Window, Int>()

internal tailrec fun Context.activity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.activity()
    else -> null
}

/** 이것이 화면에 있는 동안 `FLAG_SECURE` 를 걸고 Autofill 에서 뺀다(명세 §2·§10). */
@Composable
fun SecureScreen() = Secured(blockAutofill = true)

/** 화면 캡처만 막는다: 비밀번호 관리자·자동 채우기는 써야 하는 로그인 화면(명세 09 §11). */
@Composable
fun CaptureBlock() = Secured(blockAutofill = false)

@Composable
private fun Secured(blockAutofill: Boolean) {
    val view = LocalView.current
    DisposableEffect(view) {
        val window = view.context.activity()?.window
        val autofill = view.importantForAutofill
        if (blockAutofill) view.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        if (window != null) {
            secured[window] = (secured[window] ?: 0) + 1
            window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        }
        onDispose {
            if (window != null) {
                val left = (secured[window] ?: 1) - 1
                if (left > 0) {
                    secured[window] = left
                } else {
                    secured.remove(window)
                    window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
                    view.importantForAutofill = autofill
                }
            }
        }
    }
}

/**
 * 비밀이나 아이디를 넣는 칸. 키보드 학습을 끄고, 글자를 고를 수 없어 복사·잘라내기 메뉴가 없다.
 * 값은 부른 쪽이 `remember` 로만 들고 있는다.
 */
@OptIn(ExperimentalComposeUiApi::class)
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
    InterceptPlatformTextInput(
        interceptor = { request, next ->
            next.startInputMethod(
                object : PlatformTextInputMethodRequest {
                    override fun createInputConnection(outAttributes: EditorInfo): InputConnection =
                        request.createInputConnection(outAttributes).also {
                            outAttributes.imeOptions = outAttributes.imeOptions or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
                        }
                },
            )
        },
    ) {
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
