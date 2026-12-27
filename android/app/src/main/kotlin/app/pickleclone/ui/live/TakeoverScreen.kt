package app.pickleclone.ui.live

import org.jetbrains.compose.resources.stringResource
import android.content.ClipboardManager
import android.content.Context
import android.view.inputmethod.InputMethodManager
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.input.pointer.changedToDown
import androidx.compose.ui.input.pointer.changedToUp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleMenu
import app.pickleclone.designsystem.PickleMenuItem
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.live.LiveCall
import app.pickleclone.live.LiveGestures
import app.pickleclone.live.OpenTakeover
import app.pickleclone.live.Point
import app.pickleclone.live.PointerMode
import app.pickleclone.live.TakeoverAnswer
import app.pickleclone.live.Takeovers
import app.pickleclone.live.pasteChunks
import app.pickleclone.protocol.LivePhase
import app.pickleclone.protocol.LiveViewState
import app.pickleclone.ui.CenteredState
import app.pickleclone.ui.SecureScreen
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.takeover_back
import app.pickleclone.ui.resources.takeover_browser_gone
import app.pickleclone.ui.resources.takeover_center
import app.pickleclone.ui.resources.takeover_close
import app.pickleclone.ui.resources.takeover_connecting
import app.pickleclone.ui.resources.takeover_dismiss
import app.pickleclone.ui.resources.takeover_done
import app.pickleclone.ui.resources.takeover_failed
import app.pickleclone.ui.resources.takeover_keyboard
import app.pickleclone.ui.resources.takeover_more
import app.pickleclone.ui.resources.takeover_not_pending
import app.pickleclone.ui.resources.takeover_opening
import app.pickleclone.ui.resources.takeover_paste
import app.pickleclone.ui.resources.takeover_replaced
import app.pickleclone.ui.resources.takeover_retry
import app.pickleclone.ui.resources.takeover_time_capped
import app.pickleclone.ui.resources.takeover_time_left
import app.pickleclone.ui.resources.takeover_trackpad
import app.pickleclone.ui.resources.takeover_unknown_host
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.StringResource

internal const val LIVE_SURFACE_TAG = "live-surface"

/** 직접 조작 화면을 채팅 위에 덮는다. 떠난 동안에는 WebView 만 붙들고 아무것도 그리지 않는다. */
@Composable
fun TakeoverHost(takeovers: Takeovers, now: () -> Long = { android.os.SystemClock.elapsedRealtime() }) {
    val holder = remember(takeovers) { LiveWebHolder(takeovers::allowed) }
    DisposableEffect(holder) { onDispose { holder.release() } }
    val open by takeovers.open.collectAsState()
    val current = open
    if (current == null) {
        LaunchedEffect(holder) { holder.release() }
        return
    }
    val state by current.engine.state.collectAsState()
    // 끝났거나 오래 떠나 페이지가 없어지면 WebView 도 버린다.
    LaunchedEffect(state.page == null) { if (state.page == null) holder.release() }
    if (!current.visible) return
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { current.engine.leave() }
    LifecycleEventEffect(Lifecycle.Event.ON_START) { current.engine.resume() }
    val answers by takeovers.answers.collectAsState()
    key(current.requestId) {
        TakeoverScreen(
            current,
            state,
            answers[current.requestId],
            holder,
            now,
            onBack = takeovers::hide,
            onAnswer = { done -> takeovers.answer(current.requestId, done) },
        )
    }
}

@Composable
internal fun TakeoverScreen(
    open: OpenTakeover,
    state: LiveViewState,
    answer: TakeoverAnswer?,
    holder: LiveWebHolder,
    now: () -> Long,
    onBack: () -> Unit,
    onAnswer: (done: Boolean) -> Unit,
) {
    SecureScreen()
    BackHandler(onBack = onBack)
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var mode by remember { mutableStateOf(PointerMode.Direct) }
    var pasting by remember { mutableStateOf<Job?>(null) }
    val live = state.phase == LivePhase.Live
    // 새 페이지는 모드를 모른다.
    LaunchedEffect(state.page?.generation, live, mode) { if (live) holder.call(LiveCall.setMode(mode)) }
    LaunchedEffect(state.page?.generation) { pasting?.cancel() }
    val keyboardOpen = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    val focused = LocalWindowInfo.current.isWindowFocused
    fun type() {
        val web = holder.view() ?: return
        val input = context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
        web.requestFocus()
        holder.call(LiveCall.keyboard(true)) {
            input.restartInput(web)
            input.showSoftInput(web, 0)
        }
    }
    // 다른 앱에 다녀오거나 새 페이지로 다시 붙으면 자판은 떠 있어도 친 글이 갈 곳이 없다.
    LaunchedEffect(focused, keyboardOpen, live, state.page?.generation) { if (focused && keyboardOpen && live) type() }

    Column(
        Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            // 아래에 깔린 채팅으로 누름이 새지 않게 한다.
            .pointerInput(Unit) {}
            .windowInsetsPadding(WindowInsets.statusBars)
            .navigationBarsPadding()
            .imePadding(),
    ) {
        Header(open, state, answer, now, onBack, onAnswer)
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        if (answer?.failed == true) SendFailed(answer.done, Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)) { onAnswer(answer.done) }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            val page = state.page
            if (page != null) {
                key(page.generation) {
                    AndroidView(modifier = Modifier.fillMaxSize(), factory = { holder.obtain(it, open.engine, page) })
                }
                GestureSurface(mode, holder::call)
            }
            PhaseMessage(state.phase, open.engine::retry, onBack)
        }
        if (live) {
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Row(Modifier.fillMaxWidth()) {
                BarButton(Res.string.takeover_keyboard, keyboardOpen, Modifier.weight(1f)) {
                    if (keyboardOpen) {
                        val web = holder.view() ?: return@BarButton
                        holder.call(LiveCall.keyboard(false))
                        (context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(web.windowToken, 0)
                    } else {
                        type()
                    }
                }
                BarButton(Res.string.takeover_trackpad, mode == PointerMode.Trackpad, Modifier.weight(1f)) {
                    mode = if (mode == PointerMode.Trackpad) PointerMode.Direct else PointerMode.Trackpad
                }
                BarButton(Res.string.takeover_center, false, Modifier.weight(1f)) { holder.call(LiveCall.center()) }
                // 클립보드는 누른 때에만 읽는다.
                BarButton(Res.string.takeover_paste, false, Modifier.weight(1f)) {
                    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    val text = clipboard.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(context)?.toString().orEmpty()
                    pasting?.cancel()
                    pasting = scope.launch {
                        pasteChunks(text).forEachIndexed { i, chunk ->
                            if (i > 0) delay(1_000)
                            holder.call(LiveCall.paste(chunk))
                        }
                    }
                }
            }
        }
    }
}

/** 「다 했어요」와 남은 시간은 화면이 열려 있을 때만, 「그만두기」 메뉴는 끝난 화면에 없다. */
@Composable
private fun Header(open: OpenTakeover, state: LiveViewState, answer: TakeoverAnswer?, now: () -> Long, onBack: () -> Unit, onAnswer: (Boolean) -> Unit) {
    val answerable = answer == null || answer.failed
    val live = state.phase == LivePhase.Live
    val over = state.phase == LivePhase.NotPending || state.phase == LivePhase.BrowserGone || state.phase == LivePhase.Replaced
    Row(
        Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.header).padding(PickleTheme.spacing.xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = onBack) {
            Icon(painterResource(PickleIcons.ArrowBack), contentDescription = stringResource(Res.string.takeover_back), modifier = Modifier.size(PickleTheme.sizes.icon))
        }
        Column(Modifier.weight(1f).padding(end = PickleTheme.spacing.sm)) {
            HostName((state.host ?: open.cardHost).ifEmpty { stringResource(Res.string.takeover_unknown_host) })
            state.countdown?.takeIf { live }?.let { countdown ->
                var tick by remember { mutableLongStateOf(now()) }
                LaunchedEffect(countdown) {
                    while (true) {
                        tick = now()
                        if (tick >= countdown.endsAtMs) break
                        delay(1_000)
                    }
                }
                val latest by rememberUpdatedState(tick)
                TimeLeft(((countdown.endsAtMs - latest) / 1000).coerceAtLeast(0), countdown.capped)
            }
        }
        if (live) PickleButton(stringResource(Res.string.takeover_done), { onAnswer(true) }, enabled = answerable)
        if (!over) {
            var menu by remember { mutableStateOf(false) }
            Box {
                IconButton(onClick = { menu = true }) {
                    Icon(painterResource(PickleIcons.MoreVert), contentDescription = stringResource(Res.string.takeover_more), modifier = Modifier.size(PickleTheme.sizes.icon))
                }
                PickleMenu(menu, { menu = false }) {
                    PickleMenuItem(
                        stringResource(Res.string.takeover_dismiss),
                        {
                            menu = false
                            onAnswer(false)
                        },
                        enabled = answerable,
                        danger = true,
                    )
                }
            }
        }
    }
}

/** 두 줄까지. 넘치면 앞을 줄여 끝(등록 도메인 쪽)을 남기고, 누르면 전체를 보인다. */
@Composable
private fun HostName(host: String) {
    var full by remember(host) { mutableStateOf(false) }
    val style = MaterialTheme.typography.titleSmall
    val measurer = rememberTextMeasurer()
    BoxWithConstraints(Modifier.fillMaxWidth().clickable { full = !full }) {
        fun lines(text: String) = measurer.measure(text, style, constraints = Constraints(maxWidth = constraints.maxWidth)).lineCount
        // 한 줄에 들어가면 글을 그대로 둔다.
        fun shown(text: String) = if (lines(text) == 1) text else breakable(text)
        Text(shown(if (full) host else keepEnd(host) { lines(shown(it)) <= 2 }), style = style)
    }
}

/** [fits] 할 때까지 앞에서 덜어 낸다. 끝은 늘 남는다. */
internal fun keepEnd(host: String, fits: (String) -> Boolean): String {
    if (fits(host)) return host
    var low = 1
    var high = host.length - 1
    while (low < high) {
        val drop = (low + high) / 2
        if (fits("…" + host.substring(drop))) high = drop else low = drop + 1
    }
    // 「…」 바로 뒤의 점은 「….」로 보인다.
    return "…" + host.substring(low).removePrefix(".")
}

/** 긴 주소가 숫자나 이름 중간이 아니라 `.`·`:` 앞에서 나뉘게 폭 없는 줄바꿈 자리를 둔다. */
internal fun breakable(host: String): String = host.replace(Regex("[.:]"), "\u200B$0")

internal const val SOON_SECONDS = 60L

internal fun clock(seconds: Long): String = "${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}"

/** 「남은 시간 9:30」, 상한에 걸리면 「최대 4:10」. 1분 아래면 강조. */
@Composable
private fun TimeLeft(seconds: Long, capped: Boolean) {
    val soon = seconds < SOON_SECONDS
    Text(
        stringResource(if (capped) Res.string.takeover_time_capped else Res.string.takeover_time_left, clock(seconds)),
        style = if (soon) MaterialTheme.typography.labelLarge else MaterialTheme.typography.bodySmall,
        color = if (soon) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

/** 화면이 없는 동안의 상태. 끝난 화면에는 「닫기」, 열지 못했으면 「다시 시도」. */
@Composable
private fun PhaseMessage(phase: LivePhase, onRetry: () -> Unit, onClose: () -> Unit) {
    val message = when (phase) {
        LivePhase.Opening -> Res.string.takeover_opening
        LivePhase.Connecting -> Res.string.takeover_connecting
        LivePhase.Live -> return
        LivePhase.NotPending -> Res.string.takeover_not_pending
        LivePhase.BrowserGone -> Res.string.takeover_browser_gone
        LivePhase.Replaced -> Res.string.takeover_replaced
        LivePhase.Failed -> Res.string.takeover_failed
    }
    val waiting = phase == LivePhase.Opening || phase == LivePhase.Connecting
    val action = when {
        waiting -> null
        phase == LivePhase.Failed -> Res.string.takeover_retry
        else -> Res.string.takeover_close
    }
    CenteredState(
        stringResource(message),
        // 아래의 페이지를 덮는다.
        Modifier.background(MaterialTheme.colorScheme.background),
        waiting = waiting,
        action = action?.let { stringResource(it) },
        onAction = if (phase == LivePhase.Failed) onRetry else onClose,
    )
}

/** 손짓은 WebView 가 아니라 여기서 받는다. 좌표는 dp = 페이지의 CSS px. */
@Composable
private fun GestureSurface(mode: PointerMode, call: (LiveCall) -> Unit) {
    val send by rememberUpdatedState(call)
    val current by rememberUpdatedState(mode)
    Box(
        Modifier
            .fillMaxSize()
            .testTag(LIVE_SURFACE_TAG)
            .pointerInput(Unit) {
                val density = density
                val gestures = LiveGestures(viewConfiguration.touchSlop / density)
                fun emit(calls: List<LiveCall>) = calls.forEach(send)
                awaitEachGesture {
                    var done = false
                    try {
                        val first = awaitFirstDown(requireUnconsumed = false)
                        gestures.mode = current
                        gestures.down(first.id.value, Point(first.position.x / density, first.position.y / density))
                        first.consume()
                        val longPressAt = first.uptimeMillis + viewConfiguration.longPressTimeoutMillis
                        var seen = first.uptimeMillis
                        while (!done) {
                            val event = if (gestures.pending) {
                                withTimeoutOrNull((longPressAt - seen).coerceAtLeast(1)) { awaitPointerEvent() }
                            } else {
                                awaitPointerEvent()
                            }
                            if (event == null) {
                                emit(gestures.longPress())
                                continue
                            }
                            seen = event.changes.first().uptimeMillis
                            val at = { p: androidx.compose.ui.geometry.Offset -> Point(p.x / density, p.y / density) }
                            event.changes.filter { it.changedToDown() }.forEach { emit(gestures.down(it.id.value, at(it.position))) }
                            emit(gestures.move(event.changes.filter { it.pressed }.associate { it.id.value to at(it.position) }))
                            event.changes.filter { it.changedToUp() }.forEach { emit(gestures.up(it.id.value)) }
                            event.changes.forEach { it.consume() }
                            done = event.changes.none { it.pressed }
                        }
                    } finally {
                        // 손짓 도중에 화면이 바뀌면 누른 단추를 뗀다.
                        if (!done) emit(gestures.cancel())
                    }
                }
            },
    )
}

/** 아래 막대의 한 칸. 고른 칸 위에 막대. */
@Composable
private fun BarButton(label: StringResource, selected: Boolean, modifier: Modifier, onClick: () -> Unit) {
    val mark = MaterialTheme.colorScheme.primary
    val height = PickleTheme.sizes.markBar
    Box(
        modifier
            .heightIn(min = PickleTheme.sizes.row)
            .clickable(role = Role.Button, onClick = onClick)
            .drawBehind { if (selected) drawRect(mark, size = Size(size.width, height.toPx())) }
            .semantics { this.selected = selected },
        Alignment.Center,
    ) {
        Text(
            stringResource(label),
            style = if (selected) PickleTheme.type.toolSelected else MaterialTheme.typography.labelLarge,
            textAlign = TextAlign.Center,
        )
    }
}
