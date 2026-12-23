package kr.co.sandcorp.pickle.ui.live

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
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.input.pointer.changedToDown
import androidx.compose.ui.input.pointer.changedToUp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleIcons
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.live.LiveCall
import kr.co.sandcorp.pickle.live.LiveGestures
import kr.co.sandcorp.pickle.live.OpenTakeover
import kr.co.sandcorp.pickle.live.Point
import kr.co.sandcorp.pickle.live.PointerMode
import kr.co.sandcorp.pickle.live.TakeoverAnswer
import kr.co.sandcorp.pickle.live.Takeovers
import kr.co.sandcorp.pickle.live.pasteChunks
import kr.co.sandcorp.pickle.protocol.LivePhase
import kr.co.sandcorp.pickle.protocol.LiveViewState
import kr.co.sandcorp.pickle.ui.SecureScreen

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
        Box(Modifier.weight(1f).fillMaxWidth()) {
            val page = state.page
            if (page != null) {
                key(page.generation) {
                    AndroidView(modifier = Modifier.fillMaxSize(), factory = { holder.obtain(it, open.engine, page) })
                }
                GestureSurface(mode, holder::call)
            }
            PhaseMessage(state.phase, open.engine::retry)
        }
        if (answer?.failed == true) {
            Row(Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.takeover_send_failed), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                TextButton(onClick = { onAnswer(answer.done) }) { Text(stringResource(R.string.takeover_retry)) }
            }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
            BarButton(R.string.takeover_keyboard, live, selected = keyboardOpen) {
                if (keyboardOpen) {
                    val web = holder.view() ?: return@BarButton
                    holder.call(LiveCall.keyboard(false))
                    (context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(web.windowToken, 0)
                } else {
                    type()
                }
            }
            BarButton(R.string.takeover_trackpad, live, selected = mode == PointerMode.Trackpad) {
                mode = if (mode == PointerMode.Trackpad) PointerMode.Direct else PointerMode.Trackpad
            }
            BarButton(R.string.takeover_center, live) { holder.call(LiveCall.center()) }
            // 클립보드는 누른 때에만 읽는다.
            BarButton(R.string.takeover_paste, live) {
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

@Composable
private fun Header(open: OpenTakeover, state: LiveViewState, answer: TakeoverAnswer?, now: () -> Long, onBack: () -> Unit, onAnswer: (Boolean) -> Unit) {
    val sending = answer != null && !answer.failed
    // 끝난 요청에는 답할 것이 없다. 다른 기기에서 연 것과 열지 못한 것은 아직 열려 있다.
    val answerable = !sending && state.phase != LivePhase.NotPending && state.phase != LivePhase.BrowserGone
    Row(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.sm), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = onBack) {
            Icon(painterResource(PickleIcons.ArrowBack), contentDescription = stringResource(R.string.takeover_back), modifier = Modifier.size(PickleTheme.sizes.icon))
        }
        Column(Modifier.weight(1f)) {
            HostName((state.host ?: open.cardHost).ifEmpty { stringResource(R.string.takeover_unknown_host) })
            state.countdown?.let { countdown ->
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
        Button(onClick = { onAnswer(true) }, enabled = answerable) { Text(stringResource(R.string.takeover_done)) }
        var menu by remember { mutableStateOf(false) }
        Box {
            IconButton(onClick = { menu = true }) {
                Icon(painterResource(PickleIcons.MoreVert), contentDescription = stringResource(R.string.takeover_more), modifier = Modifier.size(PickleTheme.sizes.icon))
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.takeover_dismiss)) },
                    enabled = answerable,
                    onClick = {
                        menu = false
                        onAnswer(false)
                    },
                )
            }
        }
    }
}

/** 한 줄. 넘치면 앞을 줄여 끝(등록 도메인 쪽)을 남기고, 누르면 전체를 보인다. */
@Composable
private fun HostName(host: String) {
    var full by remember(host) { mutableStateOf(false) }
    Text(
        if (full) breakable(host) else host,
        Modifier.clickable { full = !full },
        overflow = TextOverflow.StartEllipsis,
        softWrap = full,
        maxLines = if (full) Int.MAX_VALUE else 1,
        style = MaterialTheme.typography.titleSmall,
    )
}

/** 긴 주소가 숫자나 이름 중간이 아니라 `.`·`:` 앞에서 나뉘게 폭 없는 줄바꿈 자리를 둔다. */
internal fun breakable(host: String): String = host.replace(Regex("[.:]"), "\u200B$0")

/** 「남은 시간 9:30」, 상한에 걸리면 「최대 4:10」. 5분 아래면 강조. */
@Composable
internal fun TimeLeft(seconds: Long, capped: Boolean) {
    val clock = "${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}"
    val soon = seconds < 300
    Text(
        stringResource(if (capped) R.string.takeover_time_capped else R.string.takeover_time_left, clock),
        style = if (soon) MaterialTheme.typography.labelLarge else MaterialTheme.typography.bodySmall,
        color = if (soon) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

@Composable
private fun PhaseMessage(phase: LivePhase, onRetry: () -> Unit) {
    val message = when (phase) {
        LivePhase.Opening -> R.string.takeover_opening
        LivePhase.Connecting -> R.string.takeover_connecting
        LivePhase.Live -> return
        LivePhase.NotPending -> R.string.takeover_not_pending
        LivePhase.BrowserGone -> R.string.takeover_browser_gone
        LivePhase.Replaced -> R.string.takeover_replaced
        LivePhase.Failed -> R.string.takeover_failed
    }
    Column(Modifier.fillMaxSize(), Arrangement.Center, Alignment.CenterHorizontally) {
        Text(
            stringResource(message),
            Modifier.background(MaterialTheme.colorScheme.surface, PickleTheme.shapes.card).padding(PickleTheme.spacing.cardPadding),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurface,
        )
        if (phase == LivePhase.Failed) TextButton(onClick = onRetry) { Text(stringResource(R.string.takeover_retry)) }
    }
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

@Composable
private fun BarButton(label: Int, enabled: Boolean, selected: Boolean = false, onClick: () -> Unit) {
    TextButton(
        onClick = onClick,
        enabled = enabled,
        modifier = Modifier.semantics {
            role = Role.Button
            this.selected = selected
        },
    ) {
        Text(stringResource(label), style = if (selected) MaterialTheme.typography.titleSmall else MaterialTheme.typography.bodyMedium)
    }
}
