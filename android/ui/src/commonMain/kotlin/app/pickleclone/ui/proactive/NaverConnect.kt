package app.pickleclone.ui.proactive

import app.pickleclone.ui.reducesMotion
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.input.KeyboardType
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ConnectRequest
import app.pickleclone.protocol.NaverAttempt
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.ui.SecureField
import app.pickleclone.ui.SecureScreen
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.connect_access_off
import app.pickleclone.ui.resources.connect_access_on
import app.pickleclone.ui.resources.connect_agree
import app.pickleclone.ui.resources.connect_does_briefing
import app.pickleclone.ui.resources.connect_does_naver
import app.pickleclone.ui.resources.connect_does_not_naver
import app.pickleclone.ui.resources.connect_does_title
import app.pickleclone.ui.resources.connect_failed
import app.pickleclone.ui.resources.connect_failed_naver_email
import app.pickleclone.ui.resources.connect_failed_naver_login
import app.pickleclone.ui.resources.connect_failed_network
import app.pickleclone.ui.resources.connect_failed_too_many
import app.pickleclone.ui.resources.connect_memory_after
import app.pickleclone.ui.resources.connect_memory_delete
import app.pickleclone.ui.resources.connect_memory_kept
import app.pickleclone.ui.resources.connect_memory_not_kept
import app.pickleclone.ui.resources.connect_memory_records
import app.pickleclone.ui.resources.connect_memory_title
import app.pickleclone.ui.resources.connect_model_title_naver
import app.pickleclone.ui.resources.connect_naver_address
import app.pickleclone.ui.resources.connect_naver_2fa_keep
import app.pickleclone.ui.resources.connect_naver_checking
import app.pickleclone.ui.resources.connect_naver_locked
import app.pickleclone.ui.resources.connect_naver_no_chat
import app.pickleclone.ui.resources.connect_naver_open_mail
import app.pickleclone.ui.resources.connect_naver_open_security
import app.pickleclone.ui.resources.connect_naver_password
import app.pickleclone.ui.resources.connect_naver_step_2fa
import app.pickleclone.ui.resources.connect_naver_step_imap
import app.pickleclone.ui.resources.connect_naver_step_password
import app.pickleclone.ui.resources.connect_naver_steps_title
import app.pickleclone.ui.resources.connect_naver_to_input
import app.pickleclone.ui.resources.connect_naver_warning
import app.pickleclone.ui.resources.connect_naver_warning_top
import app.pickleclone.ui.resources.connect_read_asked_naver
import app.pickleclone.ui.resources.connect_read_inbox_naver
import app.pickleclone.ui.resources.connect_read_sent
import app.pickleclone.ui.resources.connect_read_title
import app.pickleclone.ui.resources.connect_summary_not_naver
import app.pickleclone.vault.KeyState
import app.pickleclone.vault.Vault
import app.pickleclone.vault.VaultError
import app.pickleclone.vault.VaultRecord
import app.pickleclone.vault.VaultResult
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

internal const val NAVER_CONNECT_READY = true

private const val NAVER_SITE = "naver.com"

/** 아이디만 적어도 된다. 네이버 메일 주소가 아니면 null. */
internal fun naverAddress(input: String): String? {
    val text = input.trim().lowercase()
    val full = if ('@' in text) text else "$text@$NAVER_SITE"
    return full.takeIf { it.matches(Regex("[a-z0-9._-]+@naver\\.com")) }
}

internal sealed interface NaverSaved {
    /** 보냈다. 로그인 확인의 결과는 이벤트로 온다. */
    data object Sent : NaverSaved
    data object AccessOff : NaverSaved
    data object NeedsKey : NaverSaved
    data class Failed(val text: StringResource) : NaverSaved
}

private fun vaultProblem(e: VaultError) = if (e == VaultError.Network) Res.string.connect_failed_network else Res.string.connect_failed

private fun failed(e: VaultError): NaverSaved = if (e == VaultError.NoKey) NaverSaved.NeedsKey else NaverSaved.Failed(vaultProblem(e))

/** 앱 비밀번호를 봉해 연결을 부탁한다. 직접 입력과 설정 맡기기([setupTaskId])가 같은 길을 쓴다. */
internal suspend fun saveNaver(
    vault: Vault,
    server: ProactiveServer,
    request: ConnectRequest,
    account: String,
    password: String,
    setupTaskId: String? = null,
): NaverSaved {
    when (val status = vault.status()) {
        is VaultResult.Failed -> return failed(status.error)
        is VaultResult.Ok -> if (status.value.key != KeyState.Ready) return NaverSaved.NeedsKey
    }
    vault.keepAccess()?.let { return failed(it) }
    // 네이버가 나눠 보여 주는 대로 붙여 넣어도 된다.
    val node = server.connect.naverNode() ?: return NaverSaved.Failed(Res.string.connect_failed_network)
    val sealed = when (val r = vault.sealConnection(password.filterNot { it.isWhitespace() }, NAVER_SITE, account.trim().takeIf { node })) {
        is VaultResult.Failed -> return failed(r.error)
        is VaultResult.Ok -> r.value
    }
    val record = Json.encodeToJsonElement(VaultRecord.serializer(), sealed.record).jsonObject
    val result = server.connect.connectNaver(request, account, record, sealed.bind, setupTaskId) ?: return NaverSaved.Sent
    return when (result.code) {
        "access_off" -> NaverSaved.AccessOff
        "key_required", "key_mismatch" -> NaverSaved.NeedsKey
        "invalid_email" -> NaverSaved.Failed(Res.string.connect_failed_naver_email)
        "rate_limited" -> NaverSaved.Failed(Res.string.connect_failed_too_many)
        null -> NaverSaved.Failed(Res.string.connect_failed_network)
        else -> NaverSaved.Failed(Res.string.connect_failed)
    }
}

private fun sections(reader: String?) = listOf(
    Res.string.connect_read_title to listOf(Res.string.connect_read_inbox_naver, Res.string.connect_read_sent, Res.string.connect_read_asked_naver),
    Res.string.connect_memory_title to listOf(Res.string.connect_memory_kept, Res.string.connect_memory_not_kept, Res.string.connect_memory_records, Res.string.connect_memory_after, Res.string.connect_memory_delete),
    Res.string.connect_model_title_naver to listOf(readerLine(reader)),
    Res.string.connect_does_title to listOf(Res.string.connect_does_naver, Res.string.connect_does_briefing, Res.string.connect_does_not_naver),
)

// 네이버 도움말(회원정보 8584·19238, 메일 21344)에서 확인한 자리.
private const val NAVER_SECURITY_URL = "https://nid.naver.com/user2/help/myInfoV2?lang=ko_KR"
private const val NAVER_MAIL_URL = "https://mail.naver.com/"

/** 준비할 것과, 그 차례 아래에 두는 네이버 화면. */
private val STEPS = listOf(
    Res.string.connect_naver_step_2fa to null,
    Res.string.connect_naver_step_password to (Res.string.connect_naver_open_security to NAVER_SECURITY_URL),
    Res.string.connect_naver_step_imap to (Res.string.connect_naver_open_mail to NAVER_MAIL_URL),
)

/**
 * 네이버의 「연결 전 안내」와 입력(명세 06 §4·§10). 비밀번호는 암호화 기록으로만 나간다.
 * 로그인이 확인되면 [onConnected]. 실패하면 화면에 남아 까닭을 보인다.
 */
@Composable
internal fun NaverConnect(vault: Vault, request: ConnectRequest, onConnected: () -> Unit) {
    val server = LocalProactive.current.server ?: return
    SecureScreen()
    val scope = rememberCoroutineScope()
    var address by remember { mutableStateOf("") }
    // 저장되는 상태(rememberSaveable)에 두지 않는다.
    var password by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var accessOff by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<StringResource?>(null) }
    val reader by produceState<String?>(null) { value = server.connect.reader() }
    val attempt by server.connect.naver.collectAsState()
    val waiting = attempt == NaverAttempt.Waiting
    val scroll = rememberScrollState()
    // 동작 줄이기를 켰으면 미끄러지지 않고 바로 옮긴다.
    val still = reducesMotion()
    suspend fun toEnd() {
        if (still) scroll.scrollTo(scroll.maxValue) else scroll.animateScrollTo(scroll.maxValue)
    }
    val links = LocalUriHandler.current

    // 까닭이 끼어들어 밀린 「동의하고 연결」까지 보인다.
    LaunchedEffect(error, accessOff) {
        if (error != null || accessOff) {
            withFrameNanos {}
            toEnd()
        }
    }

    DisposableEffect(server) { onDispose { server.connect.leaveNaver() } }
    LaunchedEffect(attempt) {
        when (val result = attempt) {
            NaverAttempt.Done -> onConnected()
            is NaverAttempt.Failed -> error = problemText(result.problem)
            else -> Unit
        }
    }

    suspend fun send(account: String) {
        when (val sent = saveNaver(vault, server, request, account, password)) {
            NaverSaved.Sent -> password = ""
            NaverSaved.AccessOff -> accessOff = true
            NaverSaved.NeedsKey -> vault.openSetup(forConnect = true)
            is NaverSaved.Failed -> error = sent.text
        }
    }

    fun run(action: suspend () -> Unit) {
        if (busy || waiting) return
        busy = true
        error = null
        // 앞선 실패를 지워야 같은 실패가 다시 와도 보인다.
        server.connect.leaveNaver()
        scope.launch {
            action()
            busy = false
        }
    }

    val side = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)
    // 로그인 실패는 비밀번호 칸의 오류로, 나머지는 버튼 위 상자로 보인다.
    val loginFailed = error == Res.string.connect_failed_naver_login
    val account = naverAddress(address)
    // 입력 칸까지 내려가기 전에는 아래 버튼이 거기로 데려간다.
    val toInput by remember { derivedStateOf { scroll.canScrollForward } }

    Column(Modifier.fillMaxSize()) {
        ScrollLine(scroll)
        Column(Modifier.weight(1f).verticalScroll(scroll).padding(bottom = PickleTheme.spacing.lg)) {
            ErrorBox(stringResource(Res.string.connect_naver_warning_top), side.padding(vertical = PickleTheme.spacing.sm))
            ConsentSummary(Res.string.connect_summary_not_naver)
            ConsentSections(sections(reader))
            SectionTitle(stringResource(Res.string.connect_naver_steps_title))
            for ((line, link) in STEPS) {
                ConsentLine(stringResource(line))
                link?.let { (label, url) ->
                    PickleButton(stringResource(label), { runCatching { links.openUri(url) } }, Modifier.padding(horizontal = PickleTheme.spacing.xs), ButtonKind.Text)
                }
            }
            ConsentLine(stringResource(Res.string.connect_naver_2fa_keep))
            ConsentLine(stringResource(Res.string.connect_naver_no_chat))
            Column(side.padding(top = PickleTheme.spacing.md), Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                ErrorBox(stringResource(Res.string.connect_naver_warning))
                SecureField(address, { address = it }, stringResource(Res.string.connect_naver_address), keyboardType = KeyboardType.Email, enabled = !busy && !waiting)
                SecureField(
                    password,
                    { password = it },
                    stringResource(Res.string.connect_naver_password),
                    secret = true,
                    enabled = !busy && !waiting,
                    error = if (loginFailed) stringResource(Res.string.connect_failed_naver_login) else null,
                )
                if (waiting) {
                    Row(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm), verticalAlignment = Alignment.CenterVertically) {
                        Progress(small = true)
                        Text(stringResource(Res.string.connect_naver_locked), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
        Dock {
            error?.takeIf { !loginFailed }?.let { ErrorBox(stringResource(it)) }
            if (accessOff) {
                ErrorBox(stringResource(Res.string.connect_access_off))
                PickleButton(
                    stringResource(Res.string.connect_access_on),
                    { run {
                        when (val e = vault.turnOn()) {
                            null -> accessOff = false
                            VaultError.NoKey -> vault.openSetup(forConnect = true)
                            else -> error = vaultProblem(e)
                        }
                    } },
                    Modifier.fillMaxWidth(),
                    ButtonKind.Outline,
                    !busy,
                )
            }
            if (toInput && password.isEmpty() && error == null && !waiting && !accessOff) {
                PickleButton(stringResource(Res.string.connect_naver_to_input), { scope.launch { toEnd() } }, Modifier.fillMaxWidth())
            } else {
                PickleButton(
                    stringResource(if (waiting) Res.string.connect_naver_checking else Res.string.connect_agree),
                    { account?.let { run { send(it) } } },
                    Modifier.fillMaxWidth(),
                    enabled = !busy && !waiting && account != null && password.isNotBlank(),
                )
            }
        }
    }
}
