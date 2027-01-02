package app.pickleclone.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.CardState
import app.pickleclone.designsystem.Chevron
import app.pickleclone.designsystem.FileName
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.QuoteBlock
import app.pickleclone.designsystem.ResultKind
import app.pickleclone.designsystem.ResultLine
import app.pickleclone.designsystem.StatusCard
import app.pickleclone.designsystem.Text
import app.pickleclone.interpreter.Bundle
import app.pickleclone.interpreter.BundleAction
import app.pickleclone.interpreter.BundleView
import app.pickleclone.interpreter.FileBadge
import app.pickleclone.interpreter.Value
import app.pickleclone.interpreter.formatBytes
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.interpreter.resolveBundle
import app.pickleclone.interpreter.toValue
import app.pickleclone.protocol.AttachmentLibrary
import app.pickleclone.protocol.BundleStore
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.PeerRow
import app.pickleclone.ui.live.TAKEOVER_NODE
import app.pickleclone.ui.live.TakeoverCard
import app.pickleclone.ui.live.TakeoverCardActions
import app.pickleclone.ui.peer.PeerCardActions
import app.pickleclone.ui.peer.ProposalLine
import app.pickleclone.ui.peer.peerResultKind
import app.pickleclone.ui.proactive.ProactiveCard
import app.pickleclone.ui.proactive.proactiveCardFor
import app.pickleclone.ui.proactive.PROFILE_INTRO_CARD
import app.pickleclone.ui.proactive.ProfileIntroLoadFailed
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.attach_deleted
import app.pickleclone.ui.resources.card_band_choice
import app.pickleclone.ui.resources.card_band_permission
import app.pickleclone.ui.resources.peer_check
import app.pickleclone.ui.resources.peer_detail
import app.pickleclone.ui.resources.peer_my_request
import app.pickleclone.ui.resources.peer_needs_answer
import app.pickleclone.ui.resources.peer_outside
import app.pickleclone.ui.resources.permission_answer_failed
import app.pickleclone.ui.resources.permission_answer_sending
import app.pickleclone.ui.resources.permission_answer_unconfirmed
import app.pickleclone.ui.resources.permission_answer_waiting
import app.pickleclone.ui.resources.permission_my_answer
import app.pickleclone.vault.Vault
import kotlin.time.Clock
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Instant
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

/** 채팅 안 카드가 쓰는 것: 번들 모음, 지금(서버 시각 기준), 카드 안 동작. */
data class CardsUi(
    val bundles: Map<String, Bundle> = emptyMap(),
    /** 식의 `now`(ISO 8601 UTC). 1초마다 바뀐다. */
    val now: String = utcMillisText(Instant.fromEpochMilliseconds(0)),
    val onOpenArtifact: (artifactId: String, name: String?) -> Unit = { _, _ -> },
    val onAnswerPermission: (requestId: String, optionId: String) -> Unit = { _, _ -> },
    /** 입력 카드(`SecretForm`)가 쓰는 금고. 없으면 그 카드는 「앱을 업데이트해 주세요」다. */
    val vault: Vault? = null,
    /** 직접 조작 카드(`Takeover`)의 단추. */
    val takeover: TakeoverCardActions = TakeoverCardActions(),
    val peer: PeerCardActions = PeerCardActions(),
    /** 막 나타나거나 옮겨진 카드의 단추를 받지 않는 시간. 0 이면 늘 받는다. */
    val holdMillis: Long = CARD_HOLD_MS,
    /** 화면 카드가 지금 열 수 있는 곳. */
    val screens: Set<AppScreen> = emptySet(),
    val onOpenScreen: (AppScreen, contactId: String?, cardId: String?) -> Unit = { _, _, _ -> },
    /** 작업 카드를 눌러 진행 내역을 연다. null 이면 누를 수 없다. */
    val onOpenTask: ((cardId: String, title: String) -> Unit)? = null,
    /** `search` 화면 카드. 값은 채워 둘 낱말. */
    val onOpenSearch: (String) -> Unit = {},
    /** 번들을 받지 못한 것. */
    val failedRefs: Set<String> = emptySet(),
    val onRetryBundles: () -> Unit = {},
)

/**
 * 채팅에 있는 카드의 번들을 받아 두고(처음 쓸 때와 연결이 새로 붙을 때마다 ETag 로 확인), 1초마다 `now` 를 서버 시각으로 맞춰 올린다.
 * 카드가 하나도 없으면 시계를 돌리지 않는다. 시험은 [deviceNow] 로 시각을 정한다.
 */
@Composable
fun rememberCardsUi(state: ChatState, store: BundleStore, deviceNow: () -> Instant = { Clock.System.now() }): CardsUi {
    val bundles = remember { mutableStateMapOf<String, Bundle>() }
    val failed = remember { mutableStateMapOf<String, Boolean>() }
    var attempt by remember { mutableStateOf(0) }
    val refs = state.items.mapNotNull { it.bundleRef }.toSet()
    refs.forEach { ref ->
        LaunchedEffect(ref, state.helloCount, attempt) {
            val bundle = store.get(ref, state.helloCount)?.let(::parseBundle)
            if (bundle != null) bundles[ref] = bundle
            failed[ref] = bundle == null && ref !in bundles
        }
    }
    val offset = state.clockOffsetMs
    var now by remember { mutableStateOf(deviceNow()) }
    val running = state.cards.isNotEmpty()
    LaunchedEffect(running) {
        while (running) {
            now = deviceNow()
            delay(1000)
        }
    }
    return CardsUi(bundles, utcMillisText(now + offset.milliseconds), failedRefs = failed.filterValues { it }.keys, onRetryBundles = { failed.clear(); attempt++ })
}

/** 번들과 상태가 다 있을 때만 그린다 — 빈 말풍선을 만들지 않는다. */
@Composable
internal fun CardRow(item: ChatItem, state: ChatState, ui: CardsUi) {
    val ref = item.bundleRef ?: return
    val bundle = ui.bundles[ref]
    if (bundle == null) {
        // 소개 초안은 카드가 안 보이면 초안이 있는 줄 모른다.
        if (ref.startsWith("$PROFILE_INTRO_CARD@") && ref in ui.failedRefs) ProfileIntroLoadFailed(ui.onRetryBundles)
        return
    }
    val snapshot = item.cardId?.let { state.cards[it] } ?: return
    val requestId = ((snapshot.state as? JsonObject)?.get("requestId") as? JsonPrimitive)?.content
    val hold = rememberCardHold(ui.holdMillis)
    if (ui.vault == null && NotYet.Vault in LocalNotYet.current && bundle.root?.type == SECRET_FORM) {
        NotYetNote(Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal))
        return
    }
    if (ui.vault != null && bundle.root?.type == SECRET_FORM) {
        val node = remember(bundle, snapshot, ui.now) { resolveBundle(bundle, snapshot.state.toValue(), ui.now) } ?: return
        // 금고 카드는 허락 카드와 같이 화면 좌우 여백만 둔다.
        Box(hold.modifier) {
            CompositionLocalProvider(LocalCardArmed provides { hold.armed }) { SecretFormCard(node, ui.vault) }
        }
        return
    }
    if (bundle.root?.type == TAKEOVER_NODE) {
        val node = remember(bundle, snapshot, ui.now) { resolveBundle(bundle, snapshot.state.toValue(), ui.now) } ?: return
        Box(Modifier.widthIn(max = PickleTheme.sizes.bubbleMaxWidth).then(hold.modifier)) {
            CompositionLocalProvider(LocalCardArmed provides { hold.armed }) { TakeoverCard(node, ui.now, ui.takeover) }
        }
        return
    }
    val proactive = proactiveCardFor(bundle.name)
    if (proactive != null) {
        // 전화 질문 카드는 말풍선 폭 그대로다.
        val width = if (bundle.name == "phone-question-card") Modifier.widthIn(max = PickleTheme.sizes.bubbleMaxWidth) else Modifier
        Box(width.then(hold.modifier)) {
            proactive(ProactiveCard(bundle, snapshot.state.toValue(), ui.now, ui.vault) { hold.armed })
        }
        return
    }
    if (bundle.name == TASK_CARD) {
        val node = remember(bundle, snapshot, ui.now) { resolveBundle(bundle, snapshot.state.toValue(), ui.now) } ?: return
        val task = taskCardText(node)
        if (task != null) {
            val decision = state.items.any { it.isDecisionCard(state) }
            val pcs = LocalPcs.current
            val cardId = item.cardId
            val stop: (suspend () -> Boolean)? = if (pcs != null && cardId != null && (snapshot.state as? JsonObject)?.get("pc") is JsonObject) {
                { pcs.links.stop(cardId) }
            } else {
                null
            }
            val open = ui.onOpenTask
            Box(if (open != null && cardId != null) Modifier.clickable(role = Role.Button) { open(cardId, task.title) } else Modifier) {
                TaskStatusCard(task, snapshot.state, decision, state.answeredBelow(item, task.title), state.vaultEndedBelow(item), stop)
            }
            return
        }
    }
    var value = snapshot.state.toValue()
    if (bundle.name == SCREEN_CARD) {
        val canOpen = AppScreen.of(value.field("target")) in ui.screens
        value = Value.Obj((value as? Value.Obj)?.fields.orEmpty() + ("canOpen" to Value.Bool(canOpen)))
    }
    val bubbleActions = LocalBubbleActions.current
    val send: (BundleAction) -> Unit = { action ->
        when (action) {
            is BundleAction.OpenArtifact -> ui.onOpenArtifact(action.artifactId, null)
            // 단추가 흐려지기 전 한 프레임의 누름도 버린다.
            is BundleAction.AnswerPermission -> if (hold.armed) ui.onAnswerPermission(action.requestId, action.optionId)
            is BundleAction.AnswerPeer -> if (hold.armed) {
                // 단추 글은 서버 고정이다: 약속은 「확정」, 부탁은 「해 주세요」.
                fun field(key: String) = ((snapshot.state as? JsonObject)?.get(key) as? JsonPrimitive)?.content
                ui.peer.onAnswer(action.proposalId, action.version, action.approve, field("approveLabel") in CONFIRM_LABELS, field("title").orEmpty())
            }
            is BundleAction.OpenPeer -> ui.peer.onOpen(action.errandId)
            is BundleAction.OpenScreen -> AppScreen.of(action.target)?.let {
                when (it) {
                    AppScreen.Search -> ui.onOpenSearch(action.query.orEmpty())
                    AppScreen.Rewind -> action.query?.let { id -> bubbleActions?.onRewind?.invoke(id) }
                    else -> ui.onOpenScreen(it, action.contactId, item.cardId)
                }
            }
            // 여섯째 조각의 단추는 그 카드의 파일(`ui/proactive`)이 받는다.
            is BundleAction.OpenConnect, is BundleAction.ApproveAction, is BundleAction.DismissAction, is BundleAction.OpenUrl -> Unit
        }
    }
    val blocked: (BundleAction) -> Boolean = {
        (it is BundleAction.AnswerPermission && (it.requestId in state.answering || !hold.armed)) ||
            (it is BundleAction.AnswerPeer && (!hold.armed || it.proposalId in ui.peer.answering))
    }
    val card = snapshot.state as? JsonObject
    if (bundle.name == PEER_CARD && value.cardStatus() == "open") {
        Box(hold.modifier) { PeerAskCard(bundle, value, ui.now, blocked, send) }
    } else if (bundle.name == PEER_RESULT) {
        // 옛 결과 카드에는 물은 말이 없어 같은 용건의 앞 카드에서 가져온다.
        val asked = value.field("firstLine").ifEmpty { null }?.let { value } ?: state.peerCard(PEER_CARD, value.field("errandId"))
        PeerDoneCard(value, asked, hold.modifier, send)
    } else if (bundle.name == PEER_CARD && value.cardStatus() == "closed") {
        // 결과 카드가 따로 있으면 결과는 그 카드만 말한다.
        if (state.peerCard(PEER_RESULT, value.field("errandId")) != null) {
            PeerAskedCard(value, hold.modifier, send)
        } else {
            PeerDoneCard(value, value, hold.modifier, send)
        }
    } else if (bundle.name == PERMISSION_CARD && card?.get("pc") is JsonObject) {
        PcCommandCard(card, requestId, state, ui.now, { hold.armed }, hold.modifier) { requestId?.let { ui.onAnswerPermission(it, "deny") } }
    } else if (bundle.name == PERMISSION_CARD && card?.get("consent") is JsonObject) {
        McpConsentCard(card, card["consent"] as JsonObject, state, hold.modifier, blocked, send)
    } else if (bundle.name == PERMISSION_CARD) {
        PermissionCard(bundle, snapshot.state, requestId, state, ui.now, hold.modifier, blocked, send)
    } else {
        Box(Modifier.widthIn(max = PickleTheme.sizes.bubbleMaxWidth).then(hold.modifier)) {
            BundleView(bundle, value, ui.now, onAction = send, blocked = blocked)
        }
    }
}

/** 답할 차례인 용건 카드: 노란 테두리·머리띠. 머리띠와 같은 상태 글은 되풀이하지 않는다. */
@Composable
private fun PeerAskCard(bundle: Bundle, value: Value, now: String, blocked: (BundleAction) -> Boolean, onAction: (BundleAction) -> Unit) {
    val fields = (value as? Value.Obj)?.fields.orEmpty()
    // 확인은 제안 id 가 있고 질문은 없다.
    val band = if (fields["proposalId"] is Value.Str) Res.string.peer_check else Res.string.peer_needs_answer
    val repeated = (fields["statusText"] as? Value.Str)?.v == stringResource(band)
    val shown = if (repeated) Value.Obj(fields + ("statusText" to Value.Str(""))) else value
    BundleCardFrame("open", band) { frame ->
        BundleView(bundle, shown, now, onAction = onAction, blocked = blocked, frame = frame)
    }
}

private fun Value?.field(key: String): String = (((this as? Value.Obj)?.fields?.get(key)) as? Value.Str)?.v.orEmpty()

/** 채팅에 있는 그 용건의 [bundle] 카드 상태. */
private fun ChatState.peerCard(bundle: String, errandId: String): Value? = items.firstNotNullOfOrNull { item ->
    if (item.bundleRef?.startsWith("$bundle@") != true) return@firstNotNullOfOrNull null
    val card = item.cardId?.let { cards[it] }?.state as? JsonObject
    card?.takeIf { (it["errandId"] as? JsonPrimitive)?.content == errandId }?.toValue()
}

/** 서버 고정 글은 만든 때의 언어로 저장돼 있다(명세 16 §10). */
private val CONFIRM_LABELS = setOf("확정", "Confirm", "確定")
private val TIME_LABELS = setOf("시각", "Time", "時刻")

/** 큰 글씨에서도 어느 부탁인지 읽히는 줄 수. 전체는 용건 화면에 있다. */
private const val TOPIC_LINES = 3

/** 무엇에 대한 용건인지: 내가 부탁한 말, 받은 쪽은 바깥에서 온 말. */
@Composable
private fun PeerTopic(card: Value?) {
    val line = card.field("firstLine")
    if (line.isEmpty()) return
    val external = (card as? Value.Obj)?.fields?.get("firstExternal") == Value.Bool(true)
    QuoteBlock(stringResource(if (external) Res.string.peer_outside else Res.string.peer_my_request)) {
        Text(line, style = MaterialTheme.typography.bodyMedium, maxLines = TOPIC_LINES, overflow = TextOverflow.Ellipsis)
    }
}

/**
 * 끝난 용건 카드: 테두리 안에 결과 표시와 글, 확정한 줄. 시각이 없으면 [asked] 의 물은 말을 먼저 보이고,
 * 확정한 줄도 없으면 상대의 마지막 말이 결과의 내용이다.
 */
@Composable
private fun PeerDoneCard(value: Value, asked: Value?, modifier: Modifier, onAction: (BundleAction) -> Unit) {
    val fields = (value as? Value.Obj)?.fields.orEmpty()
    val rows = (fields["rows"] as? Value.Arr)?.items.orEmpty().map { PeerRow(it.field("label"), it.field("value")) }
    StatusCard(CardState.Done, modifier) {
        Text(value.field("title"), style = MaterialTheme.typography.titleLarge)
        ResultLine(peerResultKind(value.field("resultKind")), value.field(if ("outcome" in fields) "outcome" else "statusText"))
        // 「시각」 줄이 있으면 확정한 약속이라 줄이 무엇인지 말한다.
        if (rows.none { it.label in TIME_LABELS }) PeerTopic(asked)
        for (row in rows) ProposalLine(row, null)
        val said = value.field("peerText")
        if (rows.isEmpty() && said.isNotEmpty()) {
            QuoteBlock(value.field("peerSource")) { Text(said, style = MaterialTheme.typography.bodyMedium) }
        }
        PickleButton(stringResource(Res.string.peer_detail), { onAction(BundleAction.OpenPeer(value.field("errandId"))) }, Modifier.fillMaxWidth(), ButtonKind.Text)
    }
}

/** 결과 카드가 뒤에 있는 앞 카드: 무엇을 물었는지만 남는다. 누르면 용건 화면. */
@Composable
private fun PeerAskedCard(value: Value, modifier: Modifier, onAction: (BundleAction) -> Unit) {
    Box(Modifier.widthIn(max = PickleTheme.sizes.bubbleMaxWidth).then(modifier)) {
        StatusCard(
            CardState.Done,
            Modifier.clip(PickleTheme.shapes.card).clickable(role = Role.Button) { onAction(BundleAction.OpenPeer(value.field("errandId"))) },
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                    Text(value.field("title"), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    PeerTopic(value)
                }
                Chevron()
            }
        }
    }
}

/** 이 작업 카드 아래에 같은 제목의 답한 허락 카드가 있다. 작업 제목은 카드 제목 앞에 이모지가 붙은 것이다. */
private fun ChatState.answeredBelow(taskItem: ChatItem, taskTitle: String): Boolean =
    items.dropWhile { it.key != taskItem.key }.any { item ->
        if (item.bundleRef?.startsWith("$PERMISSION_CARD@") != true) return@any false
        val card = item.cardId?.let { cards[it] }?.state as? JsonObject ?: return@any false
        val title = (card["title"] as? JsonPrimitive)?.content ?: return@any false
        (card["status"] as? JsonPrimitive)?.content == "answered" && (taskTitle == title || taskTitle.endsWith(" $title"))
    }

/** 이 작업 카드가 띄운 금고 카드가 아래에서 끝났다. 금고 카드 제목은 작업 제목이 아니라서 작업 카드 id 로 잇는다. */
private fun ChatState.vaultEndedBelow(taskItem: ChatItem): Boolean =
    items.dropWhile { it.key != taskItem.key }.any { item ->
        val card = item.cardId?.let { cards[it] }?.state as? JsonObject ?: return@any false
        val owner = (card["taskCardId"] as? JsonPrimitive)?.content ?: return@any false
        owner == taskItem.cardId && (card["status"] as? JsonPrimitive)?.content != "open"
    }

/** 허락 카드. 답을 보낸 뒤 확정될 때까지는 버튼 대신 「내 답」과 진행을 보인다. */
@Composable
private fun PermissionCard(
    bundle: Bundle,
    raw: JsonElement,
    requestId: String?,
    chat: ChatState,
    now: String,
    modifier: Modifier,
    blocked: (BundleAction) -> Boolean,
    onAction: (BundleAction) -> Unit,
) {
    val json = raw as? JsonObject
    val open = (json?.get("status") as? JsonPrimitive)?.content == "open"
    val unconfirmed = open && requestId != null && requestId in chat.answerUnconfirmed
    val pending = open && json != null && chat.awaitsAnswer(json)
    val option = json?.let { chat.pressedOption(it) }
    fun text(key: String) = (option?.get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content
    val shown = if (pending && json != null) JsonObject(json + ("status" to JsonPrimitive(PENDING))) else raw
    val value = remember(shown) { shown.toValue() }
    val band = if (json?.isChoice() == true) Res.string.card_band_choice else Res.string.card_band_permission
    BundleCardFrame(value.cardStatus(), band, modifier, quiet = json != null && waitsForPc(json)) { frame ->
        if (open && !pending && !unconfirmed && requestId != null && waitsForPc(json!!)) {
            val stop = BundleAction.AnswerPermission(requestId, "stop")
            PcWaitingCard(json, !blocked(stop)) { onAction(stop) }
        } else {
            BundleView(bundle, value, now, onAction = onAction, blocked = blocked, frame = frame)
        }
        if (pending || unconfirmed) {
            val answer = text("myAnswer") ?: text("label")?.let { stringResource(Res.string.permission_my_answer, it) }
            if (answer != null) Text(answer, style = MaterialTheme.typography.titleMedium)
            if (unconfirmed) {
                ResultLine(ResultKind.Failed, stringResource(Res.string.permission_answer_unconfirmed))
                text("unconfirmedText")?.let { Text(it, style = MaterialTheme.typography.bodyLarge) }
            } else {
                ResultLine(
                    ResultKind.Waiting,
                    if (requestId in chat.answerReceived) stringResource(Res.string.permission_answer_waiting) else stringResource(Res.string.permission_answer_sending),
                )
            }
        } else if (open && requestId != null && requestId in chat.answerFailed) {
            ResultLine(ResultKind.Failed, stringResource(Res.string.permission_answer_failed))
        }
    }
}

/** 로그인 방법을 고르는 카드는 허락이 아니다. */
fun JsonElement.isChoice(): Boolean = ((this as? JsonObject)?.get("choice") as? JsonPrimitive)?.content == "true"

private const val PERMISSION_CARD = "permission-card"
private const val PEER_CARD = "peer-card"
private const val SCREEN_CARD = "screen-card"
private const val PEER_RESULT = "peer-result"

/** 피클이 보인 그림: 만든 그림, 확인 화면 사진, 지도(명세 21 §16.37). 누르면 크게 열고, 그림 아래에 출처를 둔다. */
@Composable
private fun PictureBubble(id: String, name: String, source: String?, library: AttachmentLibrary, onOpen: () -> Unit) {
    val image by produceState<ImageBitmap?>(null, id, library) { value = library.picture(id)?.let { decodeImage(it, MAP_SIDE) } }
    Column(
        Modifier
            .fillMaxWidth()
            .clip(PickleTheme.shapes.card)
            .background(PickleTheme.colors.surfaceRaised)
            .border(PickleTheme.sizes.divider, MaterialTheme.colorScheme.outlineVariant, PickleTheme.shapes.card)
            .clickable(role = Role.Button, onClick = onOpen),
    ) {
        val shown = image
        // 세로로 긴 그림은 말풍선에서 잘라 보이고, 열면 전부 보인다.
        val frame = Modifier.fillMaxWidth().aspectRatio(shown?.let { maxOf(it.width.toFloat() / it.height, MIN_PICTURE_RATIO) } ?: MAP_RATIO)
        if (shown != null) Image(shown, contentDescription = name, frame, contentScale = ContentScale.Crop, alignment = Alignment.TopCenter)
        else Box(frame.semantics { contentDescription = name }, contentAlignment = Alignment.Center) { FileBadge("image/png") }
        if (source != null) Text(source, Modifier.padding(PickleTheme.spacing.cardPadding), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

private const val MAP_SIDE = 1280
private const val MAP_RATIO = 1.6f
private const val MIN_PICTURE_RATIO = 0.75f
/** 말풍선에서 바로 그리는 형식. 위험하다고 본 파일은 줄로 남긴다. */
private val PICTURE_MIMES = setOf("image/png", "image/jpeg", "image/webp", "image/gif")

/** 작업이 남긴 파일 말풍선(MD · 크기). 누르면 md 시트. 그림은 그림 말풍선이다. */
@Composable
internal fun FileRow(item: ChatItem, onOpen: (String, String?) -> Unit) {
    val id = (item.body["artifactId"] as? JsonPrimitive)?.content ?: return
    val name = (item.body["name"] as? JsonPrimitive)?.content ?: return
    val mime = (item.body["mime"] as? JsonPrimitive)?.content ?: "text/markdown"
    val size = (item.body["size"] as? JsonPrimitive)?.content?.toLongOrNull() ?: 0L
    val kind = fileKind(mime, name)
    val source = (item.body["source"] as? JsonPrimitive)?.content
    val deleted = (item.body["deleted"] as? JsonPrimitive)?.content == "true"
    val library = LocalAttachments.current?.library
    val picture = (item.body["map"] as? JsonPrimitive)?.content == "true" || (mime in PICTURE_MIMES && (item.body["scan"] as? JsonPrimitive)?.content != "flagged")
    if (!deleted && library != null && picture) {
        PictureBubble(id, name, source, library) { onOpen(id, name) }
        return
    }
    Row(
        Modifier
            .fillMaxWidth()
            .background(PickleTheme.colors.surfaceRaised, PickleTheme.shapes.card)
            .border(PickleTheme.sizes.divider, MaterialTheme.colorScheme.outlineVariant, PickleTheme.shapes.card)
            .clickable(enabled = !deleted, role = Role.Button) { onOpen(id, name) }
            .padding(PickleTheme.spacing.cardPadding),
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        FileBadge(mime)
        Column(Modifier.weight(1f)) {
            FileName(if (deleted) stringResource(Res.string.attach_deleted) else name, MaterialTheme.typography.titleSmall)
            Text(if (deleted) name else listOfNotNull(kind, formatBytes(size), source).joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (!deleted) ScanLabel((item.body["scan"] as? JsonPrimitive)?.content)
        }
        // 누를 수 있는 줄은 오른쪽 chevron(디자인 시스템).
        if (!deleted) Icon(
            painterResource(PickleIcons.ChevronRight),
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}
