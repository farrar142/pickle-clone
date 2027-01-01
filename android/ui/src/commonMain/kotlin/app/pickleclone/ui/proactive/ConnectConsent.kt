package app.pickleclone.ui.proactive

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
import androidx.compose.runtime.produceState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import app.pickleclone.ui.rememberOpenLink
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ConnectRequest
import app.pickleclone.protocol.ConnectStart
import app.pickleclone.ui.resources.connect_read_inbox_microsoft
import app.pickleclone.ui.resources.connect_microsoft
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.connect_access_off
import app.pickleclone.ui.resources.connect_access_on
import app.pickleclone.ui.resources.connect_agree
import app.pickleclone.ui.resources.connect_does
import app.pickleclone.ui.resources.connect_does_briefing
import app.pickleclone.ui.resources.connect_does_not
import app.pickleclone.ui.resources.connect_does_title
import app.pickleclone.ui.resources.connect_failed
import app.pickleclone.ui.resources.connect_failed_network
import app.pickleclone.ui.resources.connect_google
import app.pickleclone.ui.resources.connect_google_blocked
import app.pickleclone.ui.resources.connect_memory_after
import app.pickleclone.ui.resources.connect_memory_delete
import app.pickleclone.ui.resources.connect_memory_kept
import app.pickleclone.ui.resources.connect_memory_not_kept
import app.pickleclone.ui.resources.connect_memory_records
import app.pickleclone.ui.resources.connect_memory_title
import app.pickleclone.ui.resources.connect_model
import app.pickleclone.ui.resources.connect_model_anthropic
import app.pickleclone.ui.resources.connect_model_bridge
import app.pickleclone.ui.resources.connect_model_gemini
import app.pickleclone.ui.resources.connect_model_local
import app.pickleclone.ui.resources.connect_model_stub
import app.pickleclone.ui.resources.connect_model_title
import app.pickleclone.ui.resources.connect_naver
import app.pickleclone.ui.resources.connect_read_asked
import app.pickleclone.ui.resources.connect_read_calendar
import app.pickleclone.ui.resources.connect_read_inbox
import app.pickleclone.ui.resources.connect_read_sent
import app.pickleclone.ui.resources.connect_read_title
import app.pickleclone.ui.resources.connect_summary_briefing
import app.pickleclone.ui.resources.connect_summary_briefing_label
import app.pickleclone.ui.resources.connect_summary_not
import app.pickleclone.ui.resources.connect_summary_not_label
import app.pickleclone.vault.KeyState
import app.pickleclone.vault.Vault
import app.pickleclone.vault.VaultError
import app.pickleclone.vault.VaultResult
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

internal fun providerName(provider: String): StringResource = when (provider) {
    ConnectRequest.GOOGLE -> Res.string.connect_google
    ConnectRequest.MICROSOFT -> Res.string.connect_microsoft
    else -> Res.string.connect_naver
}

/** 원문이 가는 곳은 서버가 고른 모델마다 다르다. */
internal fun readerLine(reader: String?): StringResource = when (reader) {
    "stub" -> Res.string.connect_model_stub
    "local" -> Res.string.connect_model_local
    "gemini" -> Res.string.connect_model_gemini
    "anthropic" -> Res.string.connect_model_anthropic
    "bridge" -> Res.string.connect_model_bridge
    else -> Res.string.connect_model
}

private fun sections(provider: String, reader: String?) = listOf(
    Res.string.connect_read_title to listOf(if (provider == ConnectRequest.MICROSOFT) Res.string.connect_read_inbox_microsoft else Res.string.connect_read_inbox, Res.string.connect_read_sent, Res.string.connect_read_calendar, Res.string.connect_read_asked),
    Res.string.connect_memory_title to listOf(Res.string.connect_memory_kept, Res.string.connect_memory_not_kept, Res.string.connect_memory_records, Res.string.connect_memory_after, Res.string.connect_memory_delete),
    Res.string.connect_model_title to listOf(readerLine(reader)),
    Res.string.connect_does_title to listOf(Res.string.connect_does, Res.string.connect_does_briefing, Res.string.connect_does_not),
)

/**
 * 「연결 전 안내」(명세 06 §10). 「동의하고 연결」을 눌러야만 시작한다.
 * 시작 전에 암호화 키를 확인하고 접근을 갱신한다. 동의 화면을 열었으면 [onStarted].
 */
@Composable
internal fun ConnectConsent(vault: Vault, request: ConnectRequest, onStarted: () -> Unit) {
    val server = LocalProactive.current.server ?: return
    val openLink = rememberOpenLink()
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var accessOff by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<StringResource?>(null) }
    val reader by produceState<String?>(null) { value = server.connect.reader() }

    fun failed(e: VaultError) {
        if (e == VaultError.NoKey) vault.openSetup(forConnect = true) else error = if (e == VaultError.Network) Res.string.connect_failed_network else Res.string.connect_failed
    }

    suspend fun start() {
        when (val status = vault.status()) {
            is VaultResult.Failed -> return failed(status.error)
            is VaultResult.Ok -> if (status.value.key != KeyState.Ready) return vault.openSetup(forConnect = true)
        }
        vault.keepAccess()?.let { return failed(it) }
        when (val r = server.connect.start(request)) {
            is ConnectStart.Open -> {
                openLink(r.url)
                onStarted()
            }
            is ConnectStart.Failed -> when (r.code) {
                "access_off" -> accessOff = true
                "key_required" -> vault.openSetup(forConnect = true)
                null -> error = Res.string.connect_failed_network
                else -> error = Res.string.connect_failed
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
            ConsentSummary(Res.string.connect_summary_not)
            ConsentSections(sections(request.provider, reader))
            if (request.provider == ConnectRequest.GOOGLE) {
                Text(
                    stringResource(Res.string.connect_google_blocked),
                    Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Dock {
            error?.let { ErrorBox(stringResource(it)) }
            if (accessOff) {
                ErrorBox(stringResource(Res.string.connect_access_off))
                PickleButton(
                    stringResource(Res.string.connect_access_on),
                    { run { vault.turnOn()?.let(::failed) ?: run { accessOff = false } } },
                    Modifier.fillMaxWidth(),
                    ButtonKind.Outline,
                    !busy,
                )
            }
            PickleButton(stringResource(Res.string.connect_agree), { run { start() } }, Modifier.fillMaxWidth(), enabled = !busy)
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

/** 안내의 맨 앞에 두는 두 줄. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ConsentSummary(notDoes: StringResource) {
    val side = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)
    HorizontalDivider(side, color = MaterialTheme.colorScheme.outlineVariant)
    Column(side.padding(vertical = PickleTheme.spacing.md), Arrangement.spacedBy(PickleTheme.spacing.xs)) {
        for ((label, line) in listOf(
            Res.string.connect_summary_briefing_label to Res.string.connect_summary_briefing,
            Res.string.connect_summary_not_label to notDoes,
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
internal fun ConsentSections(sections: List<Pair<StringResource, List<StringResource>>>) {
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
