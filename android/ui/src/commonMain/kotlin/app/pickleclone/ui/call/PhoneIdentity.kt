package app.pickleclone.ui.call

import app.pickleclone.ui.resources.contacts_find_by_number
import app.pickleclone.ui.resources.contacts_verify
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.ResultKind
import app.pickleclone.designsystem.ResultLine
import app.pickleclone.ui.LocalSignInReturn
import app.pickleclone.ui.MY_PHONE_PAGE
import app.pickleclone.ui.resources.phone_identity_edit_number
import app.pickleclone.ui.resources.phone_identity_notice_off
import app.pickleclone.ui.resources.phone_identity_sent_to
import app.pickleclone.ui.resources.phone_identity_verified
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.SwitchRow
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.PHONE_CODE_LENGTH
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.VerifiedPhone
import app.pickleclone.protocol.deleteVerifiedPhone
import app.pickleclone.protocol.requestPhoneCode
import app.pickleclone.protocol.setPhoneDiscoverable
import app.pickleclone.protocol.verifiedPhone
import app.pickleclone.protocol.verifyPhoneCode
import app.pickleclone.ui.BackHandler
import app.pickleclone.ui.CountryField
import app.pickleclone.ui.FullScreen
import app.pickleclone.ui.LocalAccountLogin
import app.pickleclone.ui.SubPage
import app.pickleclone.ui.elapsedMillis
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.account_sign_in_again
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.phone_identity_is_login
import app.pickleclone.ui.resources.phone_identity_other_login
import app.pickleclone.ui.resources.phone_identity_device_new
import app.pickleclone.ui.resources.country_unsupported
import app.pickleclone.ui.resources.phone_identity_change
import app.pickleclone.ui.resources.phone_identity_code
import app.pickleclone.ui.resources.phone_identity_code_expired
import app.pickleclone.ui.resources.phone_identity_code_wrong
import app.pickleclone.ui.resources.phone_identity_discoverable
import app.pickleclone.ui.resources.phone_identity_log_server
import app.pickleclone.ui.resources.phone_identity_notice
import app.pickleclone.ui.resources.phone_identity_number
import app.pickleclone.ui.resources.phone_identity_number_in_use
import app.pickleclone.ui.resources.phone_identity_rate_limited
import app.pickleclone.ui.resources.phone_identity_reauth
import app.pickleclone.ui.resources.phone_identity_remaining
import app.pickleclone.ui.resources.phone_identity_remove
import app.pickleclone.ui.resources.phone_identity_remove_message
import app.pickleclone.ui.resources.phone_identity_remove_title
import app.pickleclone.ui.resources.phone_identity_resend
import app.pickleclone.ui.resources.phone_identity_resend_in
import app.pickleclone.ui.resources.phone_identity_send
import app.pickleclone.ui.resources.phone_identity_sms_unavailable
import app.pickleclone.ui.resources.phone_identity_title
import app.pickleclone.ui.resources.phone_identity_verify
import app.pickleclone.ui.resources.phone_identity_wait
import app.pickleclone.ui.resources.phone_my_number_failed
import app.pickleclone.ui.resources.phone_my_number_invalid
import app.pickleclone.ui.resources.phone_request_failed
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.stringResource

/** 번호 인증을 켠 서버인가(명세 17 §2). 꺼진 서버는 404, 알기 전에는 null. */
@Composable
internal fun rememberPhoneIdentity(server: ProactiveServer?, key: Any? = null): Boolean? {
    var served by rememberSaveable { mutableStateOf<Boolean?>(null) }
    LaunchedEffect(server, key) {
        if (server == null) return@LaunchedEffect
        when (server.sessions.authorized { server.api.verifiedPhone(it) }) {
            is ApiResult.Ok -> served = true
            is ApiResult.Failure -> served = false
            is ApiResult.NetworkError -> Unit
        }
    }
    return served
}

/** 번호 인증을 켠 서버에서 내가 아직 인증하지 않았으면 인증을 안내한다(명세 17 §7). */
@Composable
internal fun VerifyHint() {
    val verify = LocalPhoneVerify.current ?: return
    val server = LocalProactive.current.server ?: return
    var unverified by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(server, verify.closed) {
        when (val r = server.sessions.authorized { server.api.verifiedPhone(it) }) {
            is ApiResult.Ok -> unverified = r.value.number == null
            is ApiResult.Failure -> unverified = false
            is ApiResult.NetworkError -> Unit
        }
    }
    if (verify.verified) {
        ResultLine(ResultKind.Succeeded, stringResource(Res.string.phone_identity_verified), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md))
        return
    }
    if (!unverified) return
    Column(
        Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
    ) {
        Text(stringResource(Res.string.contacts_find_by_number), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        PickleButton(stringResource(Res.string.contacts_verify), verify.open, Modifier.fillMaxWidth(), ButtonKind.Outline)
    }
}

/** 전화 카드의 「번호 인증하기」. [closed] 는 화면을 닫은 횟수라, 바뀌면 번호를 다시 읽는다. [verified] 는 방금 인증하고 닫았다. */
internal class PhoneVerify(val closed: Int, val verified: Boolean, val open: () -> Unit)

internal val LocalPhoneVerify = compositionLocalOf<PhoneVerify?> { null }

/** [content] 위에 전화번호 화면을 덮어 연다. 인증하거나 뒤로 가면 보던 자리로 돌아온다. [dismiss] 가 바뀌면 닫는다. */
@Composable
fun PhoneVerifyHost(dismiss: Int = 0, content: @Composable () -> Unit) {
    var open by rememberSaveable { mutableStateOf(false) }
    var closed by remember { mutableIntStateOf(0) }
    var verified by remember { mutableStateOf(false) }
    val close: () -> Unit = {
        open = false
        closed++
    }
    LaunchedEffect(dismiss) { if (dismiss > 0) open = false }
    CompositionLocalProvider(LocalPhoneVerify provides PhoneVerify(closed, verified) {
        verified = false
        open = true
    }, content = content)
    val server = LocalProactive.current.server
    if (open && server != null) {
        BackHandler { close() }
        FullScreen { SubPage(stringResource(Res.string.phone_identity_title), close) { PhoneIdentityPage(server, onVerified = {
            verified = true
            close()
        }) } }
    }
}

private class Refusal(val message: StringResource, val reauth: Boolean = false)

private fun refusal(result: ApiResult<*>): Refusal {
    val code = (result as? ApiResult.Failure)?.error?.code
    return when (code) {
        "invalid_number" -> Refusal(Res.string.phone_my_number_invalid)
        "reauth_required" -> Refusal(Res.string.phone_identity_reauth, reauth = true)
        "rate_limited" -> Refusal(Res.string.phone_identity_rate_limited)
        "code_wrong" -> Refusal(Res.string.phone_identity_code_wrong)
        "code_expired" -> Refusal(Res.string.phone_identity_code_expired)
        "number_in_use" -> Refusal(Res.string.phone_identity_number_in_use)
        "sms_unavailable" -> Refusal(Res.string.phone_identity_sms_unavailable)
        "country_unsupported" -> Refusal(Res.string.country_unsupported)
        "number_device_new" -> Refusal(Res.string.phone_identity_device_new)
        "number_other_login" -> Refusal(Res.string.phone_identity_other_login)
        "number_is_login" -> Refusal(Res.string.phone_identity_is_login)
        else -> Refusal(Res.string.phone_request_failed)
    }
}

private fun shownNumber(number: String) = if (number.length == 11 && number.startsWith('0')) "${number.take(3)}-${number.substring(3, 7)}-${number.drop(7)}" else number

private fun clock(seconds: Long) = "${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}"

/** 「나의 피클 > 내 계정 > 전화번호」(명세 17 §3). 번호 없음·코드 보냄·인증함. */
@Composable
internal fun PhoneIdentityPage(server: ProactiveServer, onVerified: () -> Unit = {}) {
    var load by remember { mutableIntStateOf(0) }
    var loaded by remember { mutableStateOf<VerifiedPhone?>(null) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(load) {
        failed = false
        when (val r = server.sessions.authorized { server.api.verifiedPhone(it) }) {
            is ApiResult.Ok -> loaded = r.value
            else -> failed = true
        }
    }
    val phone = loaded
    if (phone == null) {
        Box(Modifier.fillMaxSize()) {
            if (failed) LoadFailed(stringResource(Res.string.phone_my_number_failed), { load++ })
            else Progress(Modifier.align(Alignment.Center))
        }
        return
    }

    val scope = rememberCoroutineScope()
    val returns = LocalSignInReturn.current
    // 다시 로그인하기 전에 적어 둔 번호.
    var number by rememberSaveable { mutableStateOf(returns?.takeNumber().orEmpty()) }
    var changing by rememberSaveable { mutableStateOf(number.isNotEmpty() && phone.number != null) }
    var done by rememberSaveable { mutableStateOf(false) }
    // 코드 화면에서 「번호 고치기」를 눌렀다. 보낸 것과 같으면 다시 보내지 않는다.
    var editing by rememberSaveable { mutableStateOf(false) }
    var sentNumber by rememberSaveable { mutableStateOf("") }
    var sentCountry by rememberSaveable { mutableStateOf("") }
    var sentDiscoverable by rememberSaveable { mutableStateOf(true) }
    var discoverable by rememberSaveable { mutableStateOf(phone.discoverable) }
    var country by rememberSaveable { mutableStateOf(phone.countries.firstOrNull() ?: "82") }
    var codeId by rememberSaveable { mutableStateOf<String?>(null) }
    var code by rememberSaveable { mutableStateOf("") }
    // 기기가 켜진 뒤의 시각([elapsedMillis]).
    var expiresAt by rememberSaveable { mutableLongStateOf(0L) }
    var resendAt by rememberSaveable { mutableLongStateOf(0L) }
    var retryAt by rememberSaveable { mutableLongStateOf(0L) }
    var now by remember { mutableLongStateOf(elapsedMillis()) }
    var busy by remember { mutableStateOf(false) }
    var refused by remember { mutableStateOf<Refusal?>(null) }
    var removing by rememberSaveable { mutableStateOf(false) }
    var sends by remember { mutableIntStateOf(0) }
    if (sends > 0 || codeId != null) SmsCodeListener(sends) { code = it }
    LaunchedEffect(expiresAt, resendAt, retryAt) {
        now = elapsedMillis()
        while (now < maxOf(expiresAt, resendAt, retryAt)) {
            delay(1000)
            // 잠든 동안 지난 시간은 따라잡는다.
            now = maxOf(elapsedMillis(), now + 1000)
        }
    }
    fun left(until: Long) = ((until - now + 999) / 1000).coerceAtLeast(0)

    fun <T> call(request: suspend (String) -> ApiResult<T>, onRefused: (String?) -> Unit = {}, onOk: (T) -> Unit) {
        if (busy) return
        busy = true
        refused = null
        retryAt = 0
        scope.launch {
            val r = server.sessions.authorized { request(it) }
            if (r is ApiResult.Ok) {
                onOk(r.value)
            } else {
                refused = refusal(r)
                val error = (r as? ApiResult.Failure)?.error
                error?.retryAfterSeconds?.let { retryAt = elapsedMillis() + it * 1000L }
                onRefused(error?.code)
            }
            busy = false
        }
    }
    fun send() {
        if (editing && codeId != null && number == sentNumber && country == sentCountry && discoverable == sentDiscoverable && left(expiresAt) > 0) {
            editing = false
            refused = null
            return
        }
        sends++
        call({ server.api.requestPhoneCode(it, number, discoverable, country) }) { sent ->
            codeId = sent.codeId
            sentNumber = number
            sentCountry = country
            sentDiscoverable = discoverable
            editing = false
            code = ""
            val at = elapsedMillis()
            expiresAt = at + sent.expiresIn * 1000L
            resendAt = at + sent.resendIn * 1000L
        }
    }

    val inset = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)

    @Composable
    fun note(text: String) = Text(text, inset, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)

    val notice = stringResource(if (discoverable) Res.string.phone_identity_notice else Res.string.phone_identity_notice_off)

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(vertical = PickleTheme.spacing.lg), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md)) {
        val pending = codeId.takeIf { !editing }
        val saved = phone.number
        when {
            pending != null -> {
                note(stringResource(Res.string.phone_identity_sent_to, shownNumber(sentNumber)))
                PickleButton(stringResource(Res.string.phone_identity_edit_number), { editing = true; refused = null }, inset, ButtonKind.Text, enabled = !busy)
                if (phone.delivery == "log") note(stringResource(Res.string.phone_identity_log_server))
                PickleField(
                    code,
                    { code = it.filter { c -> c in '0'..'9' }.take(PHONE_CODE_LENGTH); refused = null },
                    stringResource(Res.string.phone_identity_code),
                    inset,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                    inputModifier = Modifier.semantics { contentType = ContentType.SmsOtpCode },
                )
                note(stringResource(Res.string.phone_identity_remaining, clock(left(expiresAt))))
                PickleButton(
                    stringResource(Res.string.phone_identity_verify),
                    {
                        call(
                            { server.api.verifyPhoneCode(it, pending, code) },
                            // 그 코드는 쓴 것이 됐다.
                            onRefused = { if (it == "number_in_use") codeId = null },
                        ) {
                            loaded = it
                            discoverable = it.discoverable
                            codeId = null
                            changing = false
                            number = ""
                            done = true
                            onVerified()
                        }
                    },
                    inset,
                    enabled = !busy && code.length == PHONE_CODE_LENGTH,
                )
                val wait = left(resendAt)
                PickleButton(
                    if (wait > 0) stringResource(Res.string.phone_identity_resend_in, clock(wait)) else stringResource(Res.string.phone_identity_resend),
                    { send() },
                    inset,
                    ButtonKind.Text,
                    enabled = !busy && wait == 0L,
                )
            }
            saved == null || changing -> {
                CountryField(phone.countries, country, { country = it; refused = null }, inset)
                PickleField(
                    number,
                    { number = it.take(20); refused = null },
                    stringResource(Res.string.phone_identity_number),
                    inset,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
                )
                // 번호를 바꿀 때는 지금 값이 그대로라 스위치가 없다.
                if (saved == null) SwitchRow(stringResource(Res.string.phone_identity_discoverable), discoverable, { discoverable = it }, detail = notice) else note(notice)
                PickleButton(stringResource(Res.string.phone_identity_send), { send() }, inset, enabled = !busy && number.isNotBlank() && country in phone.countries)
            }
            else -> {
                Text(shownNumber(saved), inset, style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurface)
                if (done) ResultLine(ResultKind.Succeeded, stringResource(Res.string.phone_identity_verified), inset)
                SwitchRow(
                    stringResource(Res.string.phone_identity_discoverable),
                    discoverable,
                    { on ->
                        discoverable = on
                        call({ server.api.setPhoneDiscoverable(it, on) }, onRefused = { discoverable = !on }) { loaded = it }
                    },
                    detail = notice,
                    enabled = !busy,
                )
                PickleButton(stringResource(Res.string.phone_identity_change), { changing = true; done = false; refused = null }, inset, ButtonKind.Outline, enabled = !busy)
                PickleButton(stringResource(Res.string.phone_identity_remove), { removing = true }, inset, ButtonKind.TextDanger, enabled = !busy)
            }
        }
        refused?.let { r ->
            ErrorBox(stringResource(r.message), inset)
            val wait = left(retryAt)
            if (wait > 0) note(stringResource(Res.string.phone_identity_wait, wait.toInt()))
            val login = LocalAccountLogin.current
            if (r.reauth && login != null) {
                PickleButton(stringResource(Res.string.account_sign_in_again), {
                    returns?.keep(MY_PHONE_PAGE, if (changing) number else "")
                    login.signInAgain()
                }, inset, ButtonKind.Outline)
            }
        }
    }
    if (removing) {
        PickleConfirmDialog(
            title = stringResource(Res.string.phone_identity_remove_title),
            message = stringResource(Res.string.phone_identity_remove_message),
            confirm = stringResource(Res.string.phone_identity_remove),
            dismiss = stringResource(Res.string.cancel),
            onConfirm = {
                removing = false
                call({ server.api.deleteVerifiedPhone(it) }) {
                    loaded = VerifiedPhone(delivery = phone.delivery, countries = phone.countries)
                    discoverable = true
                }
            },
            onDismiss = { removing = false },
            danger = true,
        )
    }
}
