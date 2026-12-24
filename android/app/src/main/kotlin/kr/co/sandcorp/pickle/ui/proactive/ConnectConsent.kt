package kr.co.sandcorp.pickle.ui.proactive

import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.ButtonKind
import kr.co.sandcorp.pickle.designsystem.ErrorBox
import kr.co.sandcorp.pickle.designsystem.PickleButton
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.SectionTitle
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.ConnectRequest
import kr.co.sandcorp.pickle.protocol.ConnectStart
import kr.co.sandcorp.pickle.vault.KeyState
import kr.co.sandcorp.pickle.vault.Vault
import kr.co.sandcorp.pickle.vault.VaultError
import kr.co.sandcorp.pickle.vault.VaultResult

internal fun providerName(provider: String): Int = if (provider == ConnectRequest.GOOGLE) R.string.connect_google else R.string.connect_naver

private val SECTIONS = listOf(
    R.string.connect_read_title to listOf(R.string.connect_read_inbox, R.string.connect_read_sent, R.string.connect_read_calendar, R.string.connect_read_asked),
    R.string.connect_memory_title to listOf(R.string.connect_memory_kept, R.string.connect_memory_not_kept, R.string.connect_memory_after, R.string.connect_memory_delete),
    R.string.connect_model_title to listOf(R.string.connect_model),
    R.string.connect_does_title to listOf(R.string.connect_does, R.string.connect_does_briefing, R.string.connect_does_not),
)

/**
 * 「연결 전 안내」(명세 06 §10). 「동의하고 연결」을 눌러야만 시작한다.
 * 시작 전에 암호화 키를 확인하고 접근을 갱신한다. 동의 화면을 열었으면 [onStarted].
 */
@Composable
internal fun ConnectConsent(vault: Vault, request: ConnectRequest, onStarted: () -> Unit) {
    val server = LocalProactive.current.server ?: return
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var accessOff by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<Int?>(null) }

    fun failed(e: VaultError) {
        if (e == VaultError.NoKey) vault.openSetup() else error = if (e == VaultError.Network) R.string.connect_failed_network else R.string.connect_failed
    }

    suspend fun start() {
        when (val status = vault.status()) {
            is VaultResult.Failed -> return failed(status.error)
            is VaultResult.Ok -> if (status.value.key != KeyState.Ready) return vault.openSetup()
        }
        vault.keepAccess()?.let { return failed(it) }
        when (val r = server.connect.start(request)) {
            is ConnectStart.Open -> {
                CustomTabsIntent.Builder().build().launchUrl(context, Uri.parse(r.url))
                onStarted()
            }
            is ConnectStart.Failed -> when (r.code) {
                "access_off" -> accessOff = true
                "key_required" -> vault.openSetup()
                null -> error = R.string.connect_failed_network
                else -> error = R.string.connect_failed
            }
        }
    }

    fun run(action: suspend () -> Unit) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            action()
            busy = false
        }
    }

    val scroll = rememberScrollState()
    Column(Modifier.fillMaxSize()) {
        ScrollLine(scroll)
        Column(Modifier.weight(1f).verticalScroll(scroll).padding(bottom = PickleTheme.spacing.lg)) {
            val isGoogle = request.provider == ConnectRequest.GOOGLE
            ConsentSummary(if (isGoogle) R.string.connect_summary_not else R.string.connect_summary_not_naver)
            ConsentSections(SECTIONS)
            if (isGoogle) {
                Text(
                    stringResource(R.string.connect_google_blocked),
                    Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Dock {
            error?.let { ErrorBox(stringResource(it)) }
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
            PickleButton(stringResource(R.string.connect_agree), { run { start() } }, Modifier.fillMaxWidth(), enabled = !busy)
        }
    }
}

/** 본문이 머리 밑으로 올라갔을 때의 선. 자리는 늘 차지한다: 생겼다 없어지면 본문 높이가 바뀌어 끝까지 내려가지 못한다. */
@Composable
internal fun ScrollLine(scroll: ScrollState) {
    HorizontalDivider(color = if (scroll.canScrollBackward) MaterialTheme.colorScheme.outlineVariant else MaterialTheme.colorScheme.background)
}

/** 화면 아래에 고정하는 버튼 자리. */
@Composable
internal fun Dock(content: @Composable ColumnScope.() -> Unit) {
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    Column(
        Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
        content = content,
    )
}

/** 안내의 맨 앞에 두는 세 줄. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ConsentSummary(notDoes: Int) {
    val side = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)
    HorizontalDivider(side, color = MaterialTheme.colorScheme.outlineVariant)
    Column(side.padding(vertical = PickleTheme.spacing.md), Arrangement.spacedBy(PickleTheme.spacing.xs)) {
        for ((label, line) in listOf(
            R.string.connect_summary_after_label to R.string.connect_summary_after,
            R.string.connect_summary_briefing_label to R.string.connect_summary_briefing,
            R.string.connect_summary_not_label to notDoes,
        )) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs)) {
                Text(stringResource(label), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurface)
                Text(stringResource(line), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
            }
        }
    }
    HorizontalDivider(side, color = MaterialTheme.colorScheme.outlineVariant)
}

@Composable
internal fun ConsentSections(sections: List<Pair<Int, List<Int>>>) {
    for ((title, lines) in sections) {
        SectionTitle(stringResource(title))
        for (line in lines) ConsentLine(stringResource(line))
    }
}

@Composable
internal fun ConsentLine(text: String) {
    Text(
        text,
        Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal).padding(top = PickleTheme.spacing.md),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}
