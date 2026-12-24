package kr.co.sandcorp.pickle.ui.proactive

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
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.ButtonKind
import kr.co.sandcorp.pickle.designsystem.ErrorBox
import kr.co.sandcorp.pickle.designsystem.PickleButton
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Progress
import kr.co.sandcorp.pickle.designsystem.SectionTitle
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.ConnectRequest
import kr.co.sandcorp.pickle.protocol.NaverAttempt
import kr.co.sandcorp.pickle.ui.SecureField
import kr.co.sandcorp.pickle.ui.SecureScreen
import kr.co.sandcorp.pickle.vault.KeyState
import kr.co.sandcorp.pickle.vault.Vault
import kr.co.sandcorp.pickle.vault.VaultError
import kr.co.sandcorp.pickle.vault.VaultRecord
import kr.co.sandcorp.pickle.vault.VaultResult

internal const val NAVER_CONNECT_READY = true

private const val NAVER_SITE = "naver.com"

/** 아이디만 적어도 된다. 네이버 메일 주소가 아니면 null. */
internal fun naverAddress(input: String): String? {
    val text = input.trim().lowercase()
    val full = if ('@' in text) text else "$text@$NAVER_SITE"
    return full.takeIf { it.matches(Regex("[a-z0-9._-]+@naver\\.com")) }
}

private val SECTIONS = listOf(
    R.string.connect_read_title to listOf(R.string.connect_read_inbox_naver, R.string.connect_read_sent, R.string.connect_read_asked_naver),
    R.string.connect_memory_title to listOf(R.string.connect_memory_kept, R.string.connect_memory_not_kept, R.string.connect_memory_after, R.string.connect_memory_delete),
    R.string.connect_model_title_naver to listOf(R.string.connect_model),
    R.string.connect_does_title to listOf(R.string.connect_does_naver, R.string.connect_does_briefing, R.string.connect_does_not_naver),
)

// 네이버 도움말(회원정보 8584·19238, 메일 21344)에서 확인한 자리.
private const val NAVER_SECURITY_URL = "https://nid.naver.com/user2/help/myInfoV2?lang=ko_KR"
private const val NAVER_MAIL_URL = "https://mail.naver.com/"

/** 준비할 것과, 그 차례 아래에 두는 네이버 화면. */
private val STEPS = listOf(
    R.string.connect_naver_step_2fa to null,
    R.string.connect_naver_step_password to (R.string.connect_naver_open_security to NAVER_SECURITY_URL),
    R.string.connect_naver_step_imap to (R.string.connect_naver_open_mail to NAVER_MAIL_URL),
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
    var error by remember { mutableStateOf<Int?>(null) }
    val attempt by server.connect.naver.collectAsState()
    val waiting = attempt == NaverAttempt.Waiting
    val scroll = rememberScrollState()
    val links = LocalUriHandler.current

    // 까닭이 끼어들어 밀린 「동의하고 연결」까지 보인다.
    LaunchedEffect(error, accessOff) {
        if (error != null || accessOff) {
            withFrameNanos {}
            scroll.animateScrollTo(scroll.maxValue)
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

    fun failed(e: VaultError) {
        if (e == VaultError.NoKey) vault.openSetup() else error = if (e == VaultError.Network) R.string.connect_failed_network else R.string.connect_failed
    }

    suspend fun send(account: String) {
        when (val status = vault.status()) {
            is VaultResult.Failed -> return failed(status.error)
            is VaultResult.Ok -> if (status.value.key != KeyState.Ready) return vault.openSetup()
        }
        vault.keepAccess()?.let { return failed(it) }
        // 네이버가 나눠 보여 주는 대로 붙여 넣어도 된다.
        val sealed = when (val r = vault.sealConnection(password.filterNot { it.isWhitespace() }, NAVER_SITE)) {
            is VaultResult.Failed -> return failed(r.error)
            is VaultResult.Ok -> r.value
        }
        val record = Json.encodeToJsonElement(VaultRecord.serializer(), sealed.record).jsonObject
        val result = server.connect.connectNaver(request, account, record, sealed.bind)
        if (result == null) {
            password = ""
            return
        }
        when (result.code) {
            "access_off" -> accessOff = true
            "key_required", "key_mismatch" -> vault.openSetup()
            "invalid_email" -> error = R.string.connect_failed_naver_email
            "rate_limited" -> error = R.string.connect_failed_too_many
            null -> error = R.string.connect_failed_network
            else -> error = R.string.connect_failed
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
    val loginFailed = error == R.string.connect_failed_naver_login
    val account = naverAddress(address)
    // 입력 칸까지 내려가기 전에는 아래 버튼이 거기로 데려간다.
    val toInput by remember { derivedStateOf { scroll.canScrollForward } }

    Column(Modifier.fillMaxSize()) {
        ScrollLine(scroll)
        Column(Modifier.weight(1f).verticalScroll(scroll).padding(bottom = PickleTheme.spacing.lg)) {
            ErrorBox(stringResource(R.string.connect_naver_warning_top), side.padding(vertical = PickleTheme.spacing.sm))
            ConsentSummary(R.string.connect_summary_not_naver)
            ConsentSections(SECTIONS)
            SectionTitle(stringResource(R.string.connect_naver_steps_title))
            for ((line, link) in STEPS) {
                ConsentLine(stringResource(line))
                link?.let { (label, url) ->
                    PickleButton(stringResource(label), { runCatching { links.openUri(url) } }, Modifier.padding(horizontal = PickleTheme.spacing.xs), ButtonKind.Text)
                }
            }
            Column(side.padding(top = PickleTheme.spacing.md), Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                ErrorBox(stringResource(R.string.connect_naver_warning))
                SecureField(address, { address = it }, stringResource(R.string.connect_naver_address), keyboardType = KeyboardType.Email, enabled = !busy && !waiting)
                SecureField(
                    password,
                    { password = it },
                    stringResource(R.string.connect_naver_password),
                    secret = true,
                    enabled = !busy && !waiting,
                    error = if (loginFailed) stringResource(R.string.connect_failed_naver_login) else null,
                )
                if (waiting) {
                    Row(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm), verticalAlignment = Alignment.CenterVertically) {
                        Progress(small = true)
                        Text(stringResource(R.string.connect_naver_locked), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
        Dock {
            error?.takeIf { !loginFailed }?.let { ErrorBox(stringResource(it)) }
            if (accessOff) {
                ErrorBox(stringResource(R.string.connect_access_off))
                PickleButton(
                    stringResource(R.string.connect_access_on),
                    { run { vault.turnOn()?.let(::failed) ?: run { accessOff = false } } },
                    Modifier.fillMaxWidth(),
                    ButtonKind.Outline,
                    !busy,
                )
            }
            if (toInput && password.isEmpty() && error == null && !waiting && !accessOff) {
                PickleButton(stringResource(R.string.connect_naver_to_input), { scope.launch { scroll.animateScrollTo(scroll.maxValue) } }, Modifier.fillMaxWidth())
            } else {
                PickleButton(
                    stringResource(if (waiting) R.string.connect_naver_checking else R.string.connect_agree),
                    { account?.let { run { send(it) } } },
                    Modifier.fillMaxWidth(),
                    enabled = !busy && !waiting && account != null && password.isNotBlank(),
                )
            }
        }
    }
}
