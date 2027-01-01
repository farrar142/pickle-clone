package app.pickleclone.ui

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import app.pickleclone.Screen
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleMenu
import app.pickleclone.designsystem.PickleMenuItem
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.PHONE_CODE_LENGTH
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.country_cn
import app.pickleclone.ui.resources.country_gb
import app.pickleclone.ui.resources.country_id
import app.pickleclone.ui.resources.country_jp
import app.pickleclone.ui.resources.country_kr
import app.pickleclone.ui.resources.country_ph
import app.pickleclone.ui.resources.country_th
import app.pickleclone.ui.resources.country_tw
import app.pickleclone.ui.resources.country_unsupported
import app.pickleclone.ui.resources.country_us
import app.pickleclone.ui.resources.country_vn
import app.pickleclone.ui.resources.email_resend
import app.pickleclone.ui.resources.invite_confirm
import app.pickleclone.ui.resources.login_phone
import app.pickleclone.ui.resources.waitlist_apply
import app.pickleclone.ui.resources.phone_identity_code
import app.pickleclone.ui.resources.phone_identity_number
import app.pickleclone.ui.resources.phone_identity_send
import app.pickleclone.ui.resources.phone_identity_sent_to
import org.jetbrains.compose.resources.stringResource

private val COUNTRIES = listOf(
    "82" to Res.string.country_kr,
    "1" to Res.string.country_us,
    "81" to Res.string.country_jp,
    "86" to Res.string.country_cn,
    "886" to Res.string.country_tw,
    "44" to Res.string.country_gb,
    "84" to Res.string.country_vn,
    "66" to Res.string.country_th,
    "63" to Res.string.country_ph,
    "62" to Res.string.country_id,
)

@Composable
private fun countryLabel(code: String): String = COUNTRIES.firstOrNull { it.first == code }?.let { "${stringResource(it.second)} +$code" } ?: "+$code"

/** 국가 번호 고르기. [supported] 에 없는 나라를 고르면 알린다. */
@Composable
internal fun CountryField(supported: List<String>, selected: String, onSelect: (String) -> Unit, modifier: Modifier = Modifier) {
    var open by remember { mutableStateOf(false) }
    PickleButton(countryLabel(selected), { open = true }, modifier, ButtonKind.Outline)
    PickleMenu(open, { open = false }) {
        (COUNTRIES.map { it.first } + supported).distinct().forEach { code ->
            PickleMenuItem(countryLabel(code), {
                open = false
                onSelect(code)
            })
        }
    }
    if (selected !in supported) Text(stringResource(Res.string.country_unsupported), modifier, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
}

/** 전화번호 가입·로그인(명세 21 §16.27). */
@Composable
internal fun PhoneLoginScreen(screen: Screen.Phone, countries: List<String>, error: String?, actions: SignInActions) {
    BackHandler(onBack = actions.leavePhone)
    CaptureBlock()
    val busy = screen.busy
    val codeStep = screen.codeId != null
    key(screen.codeId) {
        var number by rememberSaveable { mutableStateOf(screen.number) }
        var country by rememberSaveable { mutableStateOf(if (screen.number.isEmpty()) countries.firstOrNull() ?: screen.country else screen.country) }
        var code by remember { mutableStateOf("") }
        val ready = !busy && if (codeStep) code.length == PHONE_CODE_LENGTH else number.isNotBlank() && country in countries
        val submit = { if (ready) { if (codeStep) actions.submitPhoneCode(code) else actions.sendPhoneCode(number, country) } }
        StepFrame(
            stringResource(if (screen.waitlist) Res.string.waitlist_apply else Res.string.login_phone),
            error,
            busy,
            stringResource(if (codeStep) Res.string.invite_confirm else Res.string.phone_identity_send),
            ready,
            { submit() },
            actions.leavePhone,
            if (codeStep) stringResource(Res.string.email_resend) to { actions.sendPhoneCode(screen.number, screen.country) } else null,
        ) {
            if (codeStep) {
                Text(stringResource(Res.string.phone_identity_sent_to, screen.number), style = MaterialTheme.typography.bodyMedium)
                PickleField(
                    value = code,
                    onValueChange = { code = it.filter { c -> c in '0'..'9' }.take(PHONE_CODE_LENGTH) },
                    label = stringResource(Res.string.phone_identity_code),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword, imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { submit() }),
                    inputModifier = Modifier.semantics { contentType = ContentType.SmsOtpCode },
                )
            } else {
                CountryField(countries, country, { country = it }, Modifier.fillMaxWidth())
                PickleField(
                    value = number,
                    onValueChange = { number = it.take(20) },
                    label = stringResource(Res.string.phone_identity_number),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone, imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { submit() }),
                )
            }
        }
    }
}
