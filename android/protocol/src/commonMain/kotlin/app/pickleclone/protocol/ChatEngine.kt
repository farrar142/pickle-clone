package app.pickleclone.protocol

import kotlin.time.Clock
import kotlin.uuid.Uuid
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.time.Instant

enum class ConnectionState { Connecting, Online, Offline }

/** 화면에 그릴 말풍선 한 줄. 서버에 아직 안 닿은 내 말은 `pending`. */
data class ChatItem(
    val key: String,
    val messageId: String?,
    val clientId: String?,
    val role: String,
    val kind: String,
    val body: JsonObject,
    val seq: Long?,
    val pending: Boolean = false,
    /** 서버가 받지 않았다. 눌러서 다시 보낸다. */
    val failed: Boolean = false,
    /** 보낸 첨부가 서버에서 사라졌다. 다시 골라야 한다. */
    val attachmentsMissing: Boolean = false,
    /** 보냈는데 응답을 못 받아 서버에 닿았는지 모른다. 눌러서 같은 `clientId` 로 다시 보낸다. */
    val unconfirmed: Boolean = false,
    /** 서버가 적은 시각(ISO 8601). 보내는 중인 말은 비어 있다. */
    val createdAt: String = "",
    /** 답장이 가리키는 말. */
    val replyTo: ReplyQuote? = null,
) {
    val text: String? get() = (body["text"] as? JsonPrimitive)?.content
    val attachments: List<MessageAttachment> get() = if (role == "user") attachmentsOf(body) else emptyList()
    /** `kind: card` 의 카드 id·번들 참조(`task-card@1`). */
    val cardId: String? get() = if (kind == "card") (body["cardId"] as? JsonPrimitive)?.content else null
    /** 한도 안내 말풍선(명세 21 §3)이 가리키는 초기화 때. */
    val usageLimitResetAt: String? get() = if (role == "pickle") ((body["usageLimit"] as? JsonObject)?.get("resetAt") as? JsonPrimitive)?.content else null
    val bundleRef: String? get() = if (kind == "card") (body["bundleRef"] as? JsonPrimitive)?.content else null

    /** 메일·일정 같은 바깥 내용이 든 피클의 말(명세 06 §6). */
    val external: Boolean get() = role == "pickle" && (body["external"] as? JsonPrimitive)?.content == "true"

    /** 답 속의 보낼 글. 입력창에 넣을 수 있다. */
    val drafts: List<String> get() = if (role != "pickle") emptyList() else (body["drafts"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull }

    /** 답이 도중에 끊긴 말풍선. */
    val interrupted: Boolean get() = role == "pickle" && (body["interrupted"] as? JsonPrimitive)?.content == "true"

    /** 연락처에 없는 사람을 부탁받은 말. 아래에 「초대 링크 만들기」가 붙는다(명세 05 §4). */
    val offersInvite: Boolean get() = role == "pickle" && (body["invite"] as? JsonPrimitive)?.content == "true"

    /** 피클끼리 용건에서 온 말. 아래에 「용건 보기」가 붙는다. */
    val errandId: String? get() = if (role == "pickle") (body["errandId"] as? JsonPrimitive)?.content else null

    /** 용건 말풍선의 상대. 연락처에 있을 때만 온다. */
    val peer: BubblePeer? get() {
        val peer = (body["peer"] as? JsonObject)?.takeIf { role == "pickle" } ?: return null
        val id = (peer["contactId"] as? JsonPrimitive)?.content ?: return null
        val name = (peer["name"] as? JsonPrimitive)?.content ?: return null
        return BubblePeer(id, name)
    }

    /** 내가 단 이모지 반응(명세 21 §16.1). */
    val reactions: List<String> get() = (body["reactions"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content }.orEmpty()

    val choice: ChoiceCard? get() = if (kind == "choice") WireMessage(messageId ?: key, seq, role, kind, body).choiceCard() else null
}

data class BubblePeer(val contactId: String, val name: String)

/** 화면에 있는 것보다 앞의 대화. [More] 는 더 있을 수 있고, [Start] 는 맨 처음까지 불러왔다. */
enum class OlderHistory { Unknown, More, Loading, Failed, Start }

data class ChatState(
    val items: List<ChatItem> = emptyList(),
    /** 피클 이름 아래 상태 줄. 없으면 null. */
    val status: String? = null,
    val connection: ConnectionState = ConnectionState.Connecting,
    /** 마지막으로 처리한 이벤트 번호. 재접속 때 `after` 로 쓴다. */
    val lastEventId: Long = 0,
    /** 처음 목록을 받았다. */
    val loaded: Boolean = false,
    /** 작업 카드 상태(카드 id → 스냅샷). 패치가 적용된 지금 모습이다. */
    val cards: Map<String, CardSnapshot> = emptyMap(),
    /** 앱을 열 때 답을 기다리던 카드 id(오래된 것부터). 말풍선을 아직 안 불러온 것도 있다. 지금 열렸는지는 [cards] 가 말한다. */
    val openCards: List<String> = emptyList(),
    /** 서버 시각 − 폰 시각(ms). 카드의 경과 시간 `now` 를 서버 기준으로 맞출 때 더한다. */
    val clockOffsetMs: Long = 0,
    /** `hello` 를 받은 횟수. 연결이 새로 붙을 때마다 늘며, 번들을 다시 확인할 때를 알린다. */
    val helloCount: Int = 0,
    /** 서버의 `mcpServerBrowser`. 알기 전에 보낸 말은 휴대폰 브라우저 길(연결 카드)이다. */
    val serverBrowser: Boolean = false,
    /** 버튼으로 답해 두 번 못 누르게 막은 허락 요청 id. */
    val answering: Set<String> = emptySet(),
    /** 버튼 답이 닿았는지 모르는 허락 요청 id. 버튼은 다시 열려 있고, 누르기 전에는 다시 보내지 않는다. */
    val answerFailed: Set<String> = emptySet(),
    /** [answering]·[answerUnconfirmed] 요청에서 누른 선택지 id. */
    val pressed: Map<String, String> = emptyMap(),
    /** [answering] 가운데 서버가 받았다고 알린 요청 id. 확정을 기다린다. */
    val answerReceived: Set<String> = emptySet(),
    /** 서버가 받았으나 끝내 확정이 보이지 않은 요청 id. 버튼은 다시 열려 있다. */
    val answerUnconfirmed: Set<String> = emptySet(),
    val older: OlderHistory = OlderHistory.Unknown,
    /** 검색에서 간 옛 구간. 없으면 최신 목록을 본다. */
    val window: ChatWindow? = null,
    /** 답장하려고 고른 말. 다음에 보내는 말에 붙는다. */
    val replying: ReplyQuote? = null,
    /** 보낸 말의 상태(말 id → [RECEIPT_SENT]·[RECEIPT_DELIVERED]·[RECEIPT_READ]). 이번에 보냈거나 알림을 받은 말만 있다. */
    val receipts: Map<String, String> = emptyMap(),
    /** 서버가 방금 거절한 말의 `clientId`. 화면이 입력창에 되돌리고 거둔다. */
    val rejected: String? = null,
    /** [rejected] 가 연결이 없어 돌아온 말이다. */
    val rejectedOffline: Boolean = false,
)

const val RECEIPT_SENT = "sent"
const val RECEIPT_DELIVERED = "delivered"
const val RECEIPT_READ = "read"

/** 내 말에 붙는 상태(명세 21 §16.2). 실패·확인 필요는 말풍선이 따로 보인다. */
enum class SendState { Queued, Sending, Sent, Delivered, Read }

/** 상태를 붙일 말(내 마지막 말)의 key 와 그 상태. 붙일 것이 없으면 null. */
fun lastSendState(items: List<ChatItem>, receipts: Map<String, String>, online: Boolean): Pair<String, SendState>? {
    val at = items.indexOfLast { it.role == "user" && it.kind == "text" }
    val item = items.getOrNull(at) ?: return null
    if (item.failed || item.unconfirmed) return null
    val state = if (item.pending) {
        if (online) SendState.Sending else SendState.Queued
    } else when (item.messageId?.let { receipts[it] }) {
        RECEIPT_READ -> SendState.Read
        RECEIPT_DELIVERED -> SendState.Delivered
        RECEIPT_SENT -> SendState.Sent
        // 앱을 다시 켜 알림이 없는 말: 뒤에 피클의 말이 있으면 읽은 것이다.
        else -> if (item.body["answered"] != null || items.drop(at + 1).any { it.role == "pickle" }) SendState.Read else SendState.Sent
    }
    return item.key to state
}

/** 옛 구간(명세 16 §4). 최신 목록([ChatState.items])과 따로 두고, 최신 목록은 뒤에서 계속 받는다. */
data class ChatWindow(
    /** 찾아간 말풍선. */
    val focus: Long,
    val items: List<ChatItem> = emptyList(),
    val hasOlder: Boolean = false,
    val hasNewer: Boolean = false,
    val loading: Boolean = true,
    /** 마지막으로 받기에 실패했다. 다시 넘기면 다시 받는다. */
    val failure: WindowFailure? = null,
    /** 열 때 최신 목록의 마지막 말풍선. 이보다 뒤의 말이 오면 새 말이 있다. */
    val latest: Long = 0,
)

/** [Gone] 은 그 말풍선이 없다. */
enum class WindowFailure { Failed, Gone }

/** 엔진이 화면 흐름에 알리는 일. */
sealed interface ChatEvent {
    /** 연결이 붙고 `hello` 를 받았다(그 사이 놓친 `pickle.ready` 는 `/v1/me` 로 확인한다). */
    data object Connected : ChatEvent

    data object PickleReady : ChatEvent

    /** 갱신 토큰도 거부됐다. 다시 로그인해야 한다. */
    data object SignedOut : ChatEvent
}

/** 끊긴 뒤 [attempt] 번째(1부터) 다시 붙기까지 기다리는 시간. 1·2·4·8초, 그 뒤 15초. */
fun reconnectDelayMillis(attempt: Int): Long = minOf(1000L shl (attempt - 1).coerceAtMost(4), 15_000L)

/**
 * 채팅 실시간 엔진. 상태는 한 코루틴(`run`)에서만 바꾼다 — 소켓 콜백과 화면 호출은 모두 받은편지함(`inbox`)으로 들어온다.
 *
 * - 시작: `GET /v1/messages` 로 목록·`lastEventId` 를 받고, 그 번호를 `after` 로 붙는다.
 * - 이벤트 번호가 이미 처리한 번호 이하면 버린다(중복 제거).
 * - 연결이 끊기면(또는 4401 이면 갱신 뒤) 마지막 번호로 다시 붙는다. 연결이 없을 때 보낸 말과 답을 받기 전에 끊긴 말은 입력창으로 돌려주고, 같은 말을 다시 보내면 같은 `clientId` 를 쓴다.
 */
class ChatEngine(
    private val api: PickleApi,
    private val sessions: SessionManager,
    private val transport: ChatTransport,
    private val scope: CoroutineScope,
    /** 못 보낸 말 보관함. 기본은 메모리뿐이고, 앱은 파일에 두는 것을 넘긴다. */
    private val outboxStore: OutboxStore = InMemoryOutboxStore(),
    private val newClientId: () -> String = { Uuid.random().toString() },
    /** 다시 붙기 전 기다림(시험에서 바꾼다). `attempt` 는 1부터. */
    private val backoff: suspend (attempt: Int) -> Unit = { delay(reconnectDelayMillis(it)) },
    /** 폰의 지금(ms). 서버 시계와의 차이를 잴 때 쓴다(시험에서 바꾼다). */
    private val deviceNowMs: () -> Long = { Clock.System.now().toEpochMilliseconds() },
    /** 마지막으로 받은 대화 목록의 기기 보관. 오프라인으로 열어도 지난 대화를 보이는 데 쓴다(S23). */
    private val cache: ChatCache = ChatCache.None,
    /** 버튼 답을 보내고 서버의 응답을 기다리는 시간(시험에서 바꾼다). */
    private val answerTimeout: suspend () -> Unit = { delay(10_000L) },
    /** 서버가 답을 받은 뒤 확정을 기다리는 시한. 서버가 붙드는 한도(60초)보다 길다. */
    private val confirmTimeout: suspend () -> Unit = { delay(75_000L) },
    /** 보낸 말의 `message.ack` 를 기다리는 시간. 지나면 「확인 필요」다. */
    private val sendTimeout: suspend () -> Unit = { delay(10_000L) },
) : ChatSearch {
    val memory: ChatMemory get() = cache

    private val _state = MutableStateFlow(ChatState())
    val state: StateFlow<ChatState> = _state.asStateFlow()

    private val _events = MutableSharedFlow<ChatEvent>(extraBufferCapacity = 16)
    val events: SharedFlow<ChatEvent> = _events.asSharedFlow()

    val cards = CardTracker()

    private val _artifacts = MutableSharedFlow<Artifact>(extraBufferCapacity = 16)

    /** 서버가 보관함에 파일을 더했다(`artifact.created`). 번호로 중복은 이미 걸렀다. */
    val artifacts: SharedFlow<Artifact> = _artifacts.asSharedFlow()

    private val _deletedArtifacts = MutableSharedFlow<String>(extraBufferCapacity = 16)

    /** 보관함 항목이 지워졌다(`artifact.deleted`). 값은 첨부·문서 id. */
    val deletedArtifacts: SharedFlow<String> = _deletedArtifacts.asSharedFlow()

    private val _autonomy = MutableSharedFlow<String>(extraBufferCapacity = 16)

    /** 자율 수준이 바뀌었다(`autonomy.changed`). 값은 `pickles.autonomy` 의 저장값. */
    val autonomy: SharedFlow<String> = _autonomy.asSharedFlow()

    private val _contactsChanged = MutableSharedFlow<Unit>(extraBufferCapacity = 16)

    /** `contacts.changed`. */
    val contactsChanged: SharedFlow<Unit> = _contactsChanged.asSharedFlow()

    private val _transferChanged = MutableSharedFlow<TransferChange>(extraBufferCapacity = 16)

    /** `transfer.changed`. 놓친 것은 다시 붙을 때 내려받기로 안다. */
    val transferChanged: SharedFlow<TransferChange> = _transferChanged.asSharedFlow()

    private val _deviceRequests = MutableSharedFlow<ServerEvent.DeviceRequest>(extraBufferCapacity = 16)

    /** `device.request`. 어느 기기 앞인지는 받는 쪽이 본다. */
    val deviceRequests: SharedFlow<ServerEvent.DeviceRequest> = _deviceRequests.asSharedFlow()

    private val _pcsChanged = MutableSharedFlow<Unit>(extraBufferCapacity = 16)

    /** `pc.status`. */
    val pcsChanged: SharedFlow<Unit> = _pcsChanged.asSharedFlow()

    private val _peerChanged = MutableSharedFlow<String>(extraBufferCapacity = 16)

    /** `peer.changed`. 값은 용건 id. */
    val peerChanged: SharedFlow<String> = _peerChanged.asSharedFlow()

    private val _proactive = MutableSharedFlow<ServerEvent.Proactive>(extraBufferCapacity = 16)

    /** 연결·예약·기억의 변경 알림. 화면마다 자기 `type` 만 골라 듣는다. */
    val proactive: SharedFlow<ServerEvent.Proactive> = _proactive.asSharedFlow()

    /** 소켓으로 온 알림 데이터(FCM 없는 서버). */
    private val _pushes = MutableSharedFlow<Map<String, String>>(extraBufferCapacity = 16)
    val pushes: SharedFlow<Map<String, String>> = _pushes.asSharedFlow()

    private sealed interface Msg {
        data class Text(val gen: Int, val text: String) : Msg

        data class Closed(val gen: Int, val code: Int) : Msg

        data class Failed(val gen: Int) : Msg

        data class Reconnect(val gen: Int) : Msg

        data class Send(val text: String, val attachments: List<MessageAttachment>, val dictated: List<DictatedSpan>) : Msg

        data class Retry(val clientId: String) : Msg

        data class Discard(val clientId: String) : Msg

        data object RejectionSeen : Msg

        data class SendTimeout(val gen: Int, val clientId: String) : Msg

        /** 반응을 바꾼 뒤 서버가 돌려준 말. */
        data class Reacted(val message: WireMessage) : Msg

        /** 답장할 말을 고르거나(null 이면) 푼다. */
        data class Reply(val quote: ReplyQuote?) : Msg

        /** 되돌린 뒤 다시 받은 목록. */
        data class Refilled(val resp: MessagesResponse) : Msg

        data object Refill : Msg

        data class Choose(val messageId: String, val choiceId: String) : Msg

        data class Answer(val requestId: String, val optionId: String) : Msg

        data class AnswerTimeout(val gen: Int, val requestId: String) : Msg

        data class ConfirmTimeout(val requestId: String) : Msg

        /** 서버에서 대화 목록을 받았다(`null` 이면 로그아웃). */
        data class History(val resp: MessagesResponse?) : Msg

        data object LoadOlder : Msg

        /** 앞 대화를 받았다. [resp] 가 null 이면 못 받았다. */
        data class Older(val epoch: Int, val resp: MessagesResponse?, val signedOut: Boolean) : Msg

        data class OpenWindow(val seq: Long) : Msg

        data object WindowOlder : Msg

        data object WindowNewer : Msg

        data object CloseWindow : Msg

        data class Around(val gen: Int, val result: ApiResult<MessageWindowResponse>) : Msg

        data class WindowBefore(val gen: Int, val result: ApiResult<MessagesResponse>) : Msg

        data class WindowAfter(val gen: Int, val result: ApiResult<MessageWindowResponse>) : Msg

        data object Resume : Msg

        data object Stop : Msg
    }

    private var inbox = Channel<Msg>(Channel.UNLIMITED)
    private var job: Job? = null
    private var running = false

    /** [run] 이 띄운 일(목록 받기·기다림·타이머)의 범위. 멈추면 함께 끝나, 늦은 답이 다음 로그인에 닿지 않는다. */
    private lateinit var session: CoroutineScope

    /** 지금 도는 [run] 의 받은편지함. [session] 의 일은 여기로만 답한다. */
    private lateinit var current: Channel<Msg>

    // run() 안에서만 만진다.
    private var gen = 0
    private var conn: ChatTransport.Connection? = null
    private var hello = false
    private var attempt = 0
    private var historyApplied = false

    /** 목록을 다시 받기 전 기다림을 [resume] 이 끊는다. */
    private val wake = Channel<Unit>(Channel.CONFLATED)
    private var tokenInUse: String? = null
    private val outbox = LinkedHashMap<String, OutboxEntry>() // clientId → 말 (보낸 순서)
    private val inFlight = HashSet<String>() // 지금 연결로 보냈고 ack 가 없는 clientId
    private var held: OutboxEntry? = null // 연결이 없어 입력창에 돌려준 말
    private var down = false // 끊긴 뒤 아직 hello 를 못 받았다
    private val waiting = mutableSetOf<String>() // 붙는 중에 쓴 말. 붙지 못하면 돌려준다.

    /** 받아쓴 구간. 메모리에만 있어 앱을 다시 켜고 보내는 말에는 없다. */
    private val dictation = mutableMapOf<String, List<DictatedSpan>>()
    private val pendingChoices = LinkedHashMap<String, String>() // messageId → choiceId
    private val unconfirmed = LinkedHashSet<String>() // 버튼을 눌렀고 아직 카드가 answered 가 안 된 requestId. 답 자체는 두지 않는다.
    private val awaitingReply = HashSet<String>() // 지금 연결로 보냈고 서버가 아직 아무 말도 없는 requestId

    /** 앞 대화를 받는 동안 온 카드 패치. 아직 없는 카드라 버려지므로 받은 뒤에 다시 적용한다. */
    private val latePatches = mutableListOf<ServerEvent.CardPatch>()
    private var epoch = 0

    /** 옛 구간을 새로 열거나 닫을 때 늘어난다. 지난 응답은 버린다. */
    private var windowGen = 0

    /** 시작한다(여러 번 불러도 한 번만). */
    fun start() {
        if (running && job?.isActive == true) return
        running = true
        val previous = job
        val mine = inbox
        job = scope.launch {
            previous?.join()
            val children = SupervisorJob(coroutineContext.job)
            session = CoroutineScope(coroutineContext + children)
            try {
                current = mine
                run(mine)
            } finally {
                children.cancel()
            }
        }
    }

    /**
     * 앱이 뒤에 있다가 돌아왔다. 그동안 연결이 살아 있는 듯 죽었을 수 있고(ping 은 늦게 알아챈다) 다시 붙기 대기가 남았을 수 있어,
     * 기다리지 않고 새로 붙어 마지막 번호 뒤의 사건을 받는다. 시작 전이면 아무것도 하지 않는다.
     */
    fun resume() {
        if (running) inbox.trySend(Msg.Resume)
    }

    /** 돌고 있지 않으면 아무것도 하지 않는다. 뒤에 오는 것은 다음 [start] 의 받은편지함에 담긴다. */
    fun stop() {
        if (!running) return
        running = false
        inbox.trySend(Msg.Stop)
        inbox = Channel(Channel.UNLIMITED)
    }

    /** 말을 보낸다. 연결이 없으면 보내지 않고 [ChatState.rejected] 로 돌려준다. */
    /** [dictated] 는 앞뒤 빈칸을 뗀 [text] 에서 받아쓴 구간이다. */
    fun send(text: String, attachments: List<MessageAttachment> = emptyList(), dictated: List<DictatedSpan> = emptyList()) {
        val t = text.trim()
        if (t.isNotEmpty() || attachments.isNotEmpty()) inbox.trySend(Msg.Send(t, attachments, dictated))
    }

    /** 거절된 말을 입력창으로 되돌렸다: 말풍선을 지운다. */
    fun discard(clientId: String) {
        inbox.trySend(Msg.Discard(clientId))
    }

    /** 거절을 알아챘다(말풍선은 실패로 남긴다). */
    fun rejectionSeen() {
        inbox.trySend(Msg.RejectionSeen)
    }

    /** 서버가 받지 않았거나 닿았는지 모르는 말을 다시 보낸다. */
    fun retry(clientId: String) {
        inbox.trySend(Msg.Retry(clientId))
    }

    /** [item] 에 답장한다. 서버에 닿은 말만 된다. */
    fun reply(item: ChatItem) {
        val id = item.messageId ?: return
        val text = item.text ?: item.attachments.joinToString(", ") { it.name }
        inbox.trySend(Msg.Reply(ReplyQuote(id, item.seq, text.take(QUOTE_LENGTH), role = item.role)))
    }

    fun cancelReply() {
        inbox.trySend(Msg.Reply(null))
    }

    /** 내 말부터 뒤를 지운다(명세 18 §5). 화면은 `messages.rewound` 가 오면 바뀐다. */
    suspend fun rewind(messageId: String): ApiResult<Unit> {
        val result = sessions.authorized { api.rewind(it, messageId) }
        if (result is ApiResult.Failure && result.status == 404) inbox.trySend(Msg.Refill) // 이미 지워진 말이 화면에 남았다.
        return result
    }

    /** 말에 이모지 반응을 달거나 뗀다. */
    suspend fun react(messageId: String, emoji: String, on: Boolean): ApiResult<WireMessage> {
        val result = sessions.authorized { api.react(it, messageId, emoji, on) }
        if (result is ApiResult.Ok) inbox.trySend(Msg.Reacted(result.value))
        return result
    }

    /** 선택 카드의 항목을 고른다. */
    fun choose(messageId: String, choiceId: String) {
        inbox.trySend(Msg.Choose(messageId, choiceId))
    }

    /** 허락 카드의 버튼 답. 지금 못 보내면 [ChatState.answerFailed] 에 넣고 끝낸다 — 나중에 저절로 보내지 않는다. */
    fun answerPermission(requestId: String, optionId: String) {
        inbox.trySend(Msg.Answer(requestId, optionId))
    }

    /** 가장 오래된 말풍선 앞의 대화를 이어 불러온다. 더 없거나 이미 불러오는 중이면 아무것도 하지 않는다. */
    fun loadOlder() {
        inbox.trySend(Msg.LoadOlder)
    }

    /** [seq] 말풍선과 그 앞뒤를 옛 구간으로 연다. */
    fun openWindow(seq: Long) {
        inbox.trySend(Msg.OpenWindow(seq))
    }

    fun loadWindowOlder() {
        inbox.trySend(Msg.WindowOlder)
    }

    fun loadWindowNewer() {
        inbox.trySend(Msg.WindowNewer)
    }

    /** 최신 목록으로 돌아간다. */
    fun closeWindow() {
        inbox.trySend(Msg.CloseWindow)
    }

    override suspend fun search(query: String, cursor: String?) = sessions.authorized { api.search(it, query, cursor) }

    override suspend fun searchDays(month: String) = sessions.authorized { api.searchDays(it, month) }

    override suspend fun searchDay(date: String) = sessions.authorized { api.searchDay(it, date) }

    private suspend fun run(messages: Channel<Msg>) {
        restoreOutbox()
        showCached()
        // 목록을 받는 동안(오프라인이면 계속) 보낸 말이 막히지 않게, 받기는 따로 돌리고 이 루프는 바로 연다.
        session.launch { current.trySend(Msg.History(fetchHistory())) }
        for (m in messages) {
            when (m) {
                Msg.Stop -> {
                    conn?.close()
                    conn = null
                    // 다른 계정이 이어 받을 수 있게 모두 비운다(남은 소켓의 늦은 알림은 옛 gen 이라 무시된다).
                    gen++
                    hello = false
                    attempt = 0
                    historyApplied = false
                    outbox.clear()
                    inFlight.clear()
                    outboxStore.save(emptyList())
                    pendingChoices.clear()
                    unconfirmed.clear()
                    awaitingReply.clear()
                    latePatches.clear()
                    cards.clear()
                    epoch++
                    windowGen++
                    _state.value = ChatState()
                    cache.save(null)
                    return
                }
                is Msg.History -> {
                    if (m.resp == null) _events.tryEmit(ChatEvent.SignedOut) else {
                        applyHistory(m.resp)
                        historyApplied = true
                        connect()
                    }
                }
                Msg.Resume -> if (!historyApplied) wake.trySend(Unit) else {
                    gen++
                    conn?.cancel()
                    forgetConnection()
                    attempt = 0
                    connect(returning = true)
                }
                Msg.LoadOlder -> requestOlder()
                is Msg.OpenWindow -> requestAround(m.seq)
                Msg.WindowOlder -> requestWindowOlder()
                Msg.WindowNewer -> requestWindowNewer()
                Msg.CloseWindow -> closeWindowNow()
                is Msg.Around -> if (m.gen == windowGen) applyAround(m.result)
                is Msg.WindowBefore -> if (m.gen == windowGen) applyWindowBefore(m.result)
                is Msg.WindowAfter -> if (m.gen == windowGen) applyWindowAfter(m.result)
                is Msg.Older -> if (m.epoch == epoch) applyOlder(m)
                is Msg.Text -> if (m.gen == gen) onText(m.text)
                is Msg.Closed -> if (m.gen == gen) onDisconnected(m.code)
                is Msg.Failed -> if (m.gen == gen) onDisconnected(null)
                is Msg.Reconnect -> if (m.gen == gen) connect()
                is Msg.Send -> {
                    closeWindowNow() // 옛 구간에서 보낸 말은 최신 구간으로 간 뒤 보낸다.
                    val again = held?.takeIf { it.text == m.text && it.attachments == m.attachments }
                    held = null
                    val entry = OutboxEntry(again?.clientId ?: newClientId(), m.text, attachments = m.attachments, replyTo = _state.value.replying)
                    if (m.dictated.isNotEmpty()) dictation[entry.clientId] = m.dictated
                    val lost = cut()
                    if (!lost) {
                        outbox[entry.clientId] = entry
                        persistOutbox()
                        // 말풍선이 보이는 때에는 이미 보냈다.
                        if (hello) transmit(entry) else waiting += entry.clientId
                    }
                    // 앞에 돌려준 말의 말풍선이 남아 있으면 이 말이 대신한다.
                    update { s -> s.copy(items = s.items.filterNot { it.clientId == entry.clientId && it.messageId == null } + entry.toItem(), replying = null, rejected = if (lost) s.rejected else null) }
                    if (lost) giveBack(listOf(entry))
                }
                is Msg.Reply -> update { it.copy(replying = m.quote) }
                is Msg.Reacted -> { replace(m.message); saveCache() }
                is Msg.Refill -> refill()
                is Msg.Refilled -> applyRefill(m.resp)
                is Msg.Retry -> {
                    val item = _state.value.items.firstOrNull { it.clientId == m.clientId && ((it.failed && !it.attachmentsMissing) || it.unconfirmed) }
                    // 연결이 없으면 실패한 말은 그대로 둔다.
                    if (item != null && (!cut() || !item.failed)) {
                        val entry = outbox[m.clientId] ?: OutboxEntry(m.clientId, item.text.orEmpty(), attachments = item.attachments, replyTo = item.replyTo)
                        outbox[m.clientId] = entry
                        persistOutbox()
                        if (hello) transmit(entry)
                        update { s -> s.copy(items = s.items.map { if (it.clientId == m.clientId) it.copy(failed = false, pending = true, unconfirmed = it.unconfirmed && !hello) else it }) }
                    }
                }
                is Msg.Discard -> update { s ->
                    val gone = s.items.firstOrNull { it.clientId == m.clientId && it.failed && it.messageId == null }
                    s.copy(items = s.items - listOfNotNull(gone).toSet(), replying = s.replying ?: gone?.replyTo, rejected = null)
                }
                Msg.RejectionSeen -> update { it.copy(rejected = null) }
                is Msg.SendTimeout -> if (m.gen == gen && m.clientId in inFlight) markUnconfirmed(setOf(m.clientId))
                is Msg.Choose -> {
                    // 아직 안 고른 선택 카드만 받는다(이미 골랐으면 조용히 무시).
                    val open = (_state.value.items + _state.value.window?.items.orEmpty()).any { it.messageId == m.messageId && it.choice?.selected == null && it.choice != null }
                    if (open) {
                        if (!(hello && conn?.send(ClientMessages.choose(m.messageId, m.choiceId)) == true)) pendingChoices[m.messageId] = m.choiceId
                        update { s ->
                            val pick = { item: ChatItem -> if (item.messageId == m.messageId) item.withSelected(m.choiceId) else item }
                            s.copy(items = s.items.map(pick), window = s.window?.let { w -> w.copy(items = w.items.map(pick)) })
                        }
                    }
                }
                is Msg.Answer -> if (m.requestId !in _state.value.answering) answer(m.requestId, m.optionId)
                is Msg.ConfirmTimeout -> if (m.requestId in _state.value.answerReceived) {
                    update { it.copy(answering = it.answering - m.requestId, answerReceived = it.answerReceived - m.requestId, answerUnconfirmed = it.answerUnconfirmed + m.requestId) }
                }
                is Msg.AnswerTimeout -> if (m.gen == gen && m.requestId in awaitingReply) {
                    // 살아 있는 듯한 죽은 연결: 버려서 쌓인 답이 뒤늦게 나가지 않게 하고, 다시 붙어 서버 상태를 받는다.
                    gen++
                    conn?.cancel()
                    onDisconnected(null)
                }
            }
        }
    }

    private fun answer(requestId: String, optionId: String) {
        unconfirmed += requestId
        persistOutbox() // 보낸 직후 앱이 꺼져도 다시 켰을 때 알린다.
        if (hello && conn?.send(ClientMessages.answer(requestId, optionId)) == true) {
            awaitingReply += requestId
            update {
                it.copy(answering = it.answering + requestId, pressed = it.pressed + (requestId to optionId), answerFailed = it.answerFailed - requestId, answerUnconfirmed = it.answerUnconfirmed - requestId)
            }
            val g = gen
            session.launch {
                answerTimeout()
                current.trySend(Msg.AnswerTimeout(g, requestId))
            }
        } else {
            update { it.copy(answerFailed = it.answerFailed + requestId) }
        }
    }

    private fun transmit(entry: OutboxEntry) {
        if (conn?.send(entry.frame()) != true) return
        inFlight += entry.clientId
        val g = gen
        session.launch {
            sendTimeout()
            current.trySend(Msg.SendTimeout(g, entry.clientId))
        }
    }

    private fun markUnconfirmed(ids: Set<String>) {
        if (ids.isEmpty()) return
        update { s -> s.copy(items = s.items.map { if (it.clientId in ids && it.messageId == null) it.copy(unconfirmed = true) else it }) }
    }

    private fun persistOutbox() = outboxStore.save(
        outbox.values.toList() +
            unconfirmed.map { OutboxEntry("perm:$it", "", it) },
    )

    /** 카드가 answered 로 바뀐 요청은 답이 닿은 것이다: 막힘과 「보내지 못했어요」를 거둔다(버튼은 이미 사라졌다). */
    private fun reconcileAnswers() {
        if (unconfirmed.isEmpty() && _state.value.answering.isEmpty()) return
        val done = cards.all().values.mapNotNull { c ->
            val o = c.state as? JsonObject ?: return@mapNotNull null
            val status = (o["status"] as? JsonPrimitive)?.content
            if (status == null || status == "open") return@mapNotNull null
            (o["requestId"] as? JsonPrimitive)?.content
        }.toSet()
        if (done.isEmpty()) return
        awaitingReply.removeAll(done)
        if (unconfirmed.removeAll(done)) persistOutbox()
        update {
            it.copy(
                answering = it.answering - done,
                answerFailed = it.answerFailed - done,
                pressed = it.pressed - done,
                answerReceived = it.answerReceived - done,
                answerUnconfirmed = it.answerUnconfirmed - done,
            )
        }
    }

    /** 지난번에 못 보낸 말을 보내는 중 말풍선으로 되살린다(연결되면 같은 clientId 로 다시 보낸다). */
    private fun restoreOutbox() {
        val (answers, saved) = outboxStore.load().partition { it.requestId != null }
        // 확인 못 받은 버튼 답은 보내지 않는다. 서버가 받았으면 이력의 카드가 answered 로 와서 거둔다.
        for (a in answers) unconfirmed += a.requestId!!
        if (answers.isNotEmpty()) update { it.copy(answerFailed = it.answerFailed + unconfirmed) }
        if (saved.isEmpty()) return
        for (e in saved) outbox[e.clientId] = e
        update { s -> s.copy(items = s.items + saved.map { it.toItem() }) }
    }

    private fun OutboxEntry.frame() = ClientMessages.send(clientId, text, attachments.map { it.artifactId }, dictation[clientId].orEmpty(), replyTo?.messageId, _state.value.serverBrowser)

    private fun learnServerBrowser() {
        scope.launch {
            val on = (sessions.authorized { api.features(it) } as? ApiResult.Ok)?.value?.mcpServerBrowser ?: return@launch
            update { it.copy(serverBrowser = on) }
        }
    }

    private fun OutboxEntry.toItem() = ChatItem("c:$clientId", null, clientId, "user", "text", userBody(text, attachments), null, pending = true, replyTo = replyTo)

    /** 기기에 둔 지난 대화를 먼저 그린다(서버 목록이 오면 바뀐다). 연결 번호는 받은 목록으로만 정한다. */
    private fun showCached() {
        val saved = cache.load() ?: return
        for (m in saved.messages) loadCardFromBody(m)
        update { it.copy(items = saved.messages.map { m -> m.toItem() } + it.items.filter { p -> p.pending || (p.failed && p.messageId == null) }, loaded = true, cards = cards.all()) }
    }

    /** 서버에서 대화 목록을 받는다. 못 받으면(오프라인) 받을 때까지 다시 시도한다. `null` 은 로그아웃. */
    private suspend fun fetchHistory(): MessagesResponse? {
        var tries = 0
        while (true) {
            val r = sessions.authorized { api.messages(it) }
            if (r is ApiResult.Ok) return r.value
            if (r is ApiResult.Failure && r.status == 401) return null
            wake.tryReceive() // 지난 신호로 건너뛰지 않는다. Offline 을 알린 뒤의 신호는 버리지 않는다.
            update { it.copy(connection = ConnectionState.Offline) }
            val wait = session.launch { backoff(++tries) }
            select<Unit> {
                wait.onJoin {}
                wake.onReceive {}
            }
            wait.cancel()
        }
    }

    private fun applyHistory(resp: MessagesResponse) {
        val items = resp.messages.map { it.toItem() }
        for (m in resp.messages) loadCardFromBody(m)
        for (c in resp.openCards) cards.loadSnapshot(c.cardId, c.state, c.eventSeq)
        reconcileAnswers()
        noteServerTime(resp.serverTime)
        update { it.copy(items = items + it.items.filter { p -> p.pending || (p.failed && p.messageId == null) }, lastEventId = maxOf(it.lastEventId, resp.lastEventId), loaded = true, cards = cards.all(), older = olderAfter(resp), openCards = resp.openCards.map { c -> c.cardId }) }
        saveCache()
    }

    private fun olderAfter(resp: MessagesResponse) = if (resp.messages.size < PAGE_SIZE) OlderHistory.Start else OlderHistory.More

    private fun requestOlder() {
        val st = _state.value
        if (st.older != OlderHistory.More && st.older != OlderHistory.Failed) return
        val before = st.items.mapNotNull { it.seq }.minOrNull() ?: return
        if (!loadingWindow()) latePatches.clear()
        update { it.copy(older = OlderHistory.Loading) }
        val e = epoch
        session.launch {
            val r = sessions.authorized { api.messages(it, before, PAGE_SIZE) }
            current.trySend(Msg.Older(e, (r as? ApiResult.Ok)?.value, r is ApiResult.Failure && r.status == 401))
        }
    }

    private fun applyOlder(m: Msg.Older) {
        val resp = m.resp
        if (resp == null) {
            if (m.signedOut) _events.tryEmit(ChatEvent.SignedOut)
            if (!loadingWindow()) latePatches.clear()
            update { it.copy(older = OlderHistory.Failed) }
            return
        }
        for (msg in resp.messages) loadCardFromBody(msg)
        applyLatePatches(otherLoading = loadingWindow())
        update { s ->
            val have = s.items.mapNotNullTo(HashSet()) { it.messageId }
            s.copy(items = resp.messages.filterNot { it.id in have }.map { it.toItem() } + s.items, cards = cards.all(), older = olderAfter(resp))
        }
        reconcileAnswers()
    }

    private fun loadingWindow() = _state.value.window?.loading == true

    /** 응답이 만들어진 뒤의 패치만 적용된다(그 전 것은 번호로 걸러진다). */
    private fun applyLatePatches(otherLoading: Boolean) {
        for (p in latePatches) cards.onPatch(p.cardId, p.id ?: continue, p.ops)
        if (!otherLoading) latePatches.clear()
    }

    private fun closeWindowNow() {
        windowGen++
        update { it.copy(window = null) }
    }

    private fun requestAround(seq: Long) {
        if (_state.value.older != OlderHistory.Loading) latePatches.clear()
        val g = ++windowGen
        update { s -> s.copy(window = ChatWindow(seq, latest = s.items.mapNotNull { it.seq }.maxOrNull() ?: 0)) }
        session.launch {
            current.trySend(Msg.Around(g, sessions.authorized { api.messagesAround(it, seq) }))
        }
    }

    private fun requestWindowOlder() {
        val w = _state.value.window ?: return
        if (w.loading || !w.hasOlder) return
        val before = w.items.firstOrNull()?.seq ?: return
        if (_state.value.older != OlderHistory.Loading) latePatches.clear()
        update { it.copy(window = w.copy(loading = true, failure = null)) }
        val g = windowGen
        session.launch {
            current.trySend(Msg.WindowBefore(g, sessions.authorized { api.messages(it, before, PAGE_SIZE) }))
        }
    }

    private fun requestWindowNewer() {
        val w = _state.value.window ?: return
        if (w.loading || !w.hasNewer) return
        val after = w.items.lastOrNull()?.seq ?: return
        if (_state.value.older != OlderHistory.Loading) latePatches.clear()
        update { it.copy(window = w.copy(loading = true, failure = null)) }
        val g = windowGen
        session.launch {
            current.trySend(Msg.WindowAfter(g, sessions.authorized { api.messagesAfter(it, after, PAGE_SIZE) }))
        }
    }

    private fun applyAround(result: ApiResult<MessageWindowResponse>) = applyWindow(result) { w, resp ->
        w.copy(items = resp.messages.map { it.toItem() }, hasOlder = resp.hasOlder, hasNewer = resp.hasNewer)
    }

    private fun applyWindowAfter(result: ApiResult<MessageWindowResponse>) = applyWindow(result) { w, resp ->
        val have = w.items.mapNotNullTo(HashSet()) { it.messageId }
        w.copy(items = w.items + resp.messages.filterNot { it.id in have }.map { it.toItem() }, hasNewer = resp.hasNewer)
    }

    /** 옛 구간의 응답으로 이벤트 위치([ChatState.lastEventId])는 바꾸지 않는다. */
    private fun applyWindow(result: ApiResult<MessageWindowResponse>, merge: (ChatWindow, MessageWindowResponse) -> ChatWindow) {
        val w = _state.value.window ?: return
        if (result !is ApiResult.Ok) return windowFailed(w, result)
        val resp = result.value
        for (msg in resp.messages) loadCardFromBody(msg)
        for (c in resp.openCards) cards.loadSnapshot(c.cardId, c.state, c.eventSeq)
        applyLatePatches(otherLoading = _state.value.older == OlderHistory.Loading)
        update { it.copy(window = merge(w, resp).copy(loading = false, failure = null), cards = cards.all()) }
        reconcileAnswers()
    }

    private fun applyWindowBefore(result: ApiResult<MessagesResponse>) {
        val w = _state.value.window ?: return
        if (result !is ApiResult.Ok) return windowFailed(w, result)
        val resp = result.value
        for (msg in resp.messages) loadCardFromBody(msg)
        applyLatePatches(otherLoading = _state.value.older == OlderHistory.Loading)
        val have = w.items.mapNotNullTo(HashSet()) { it.messageId }
        val items = resp.messages.filterNot { it.id in have }.map { it.toItem() } + w.items
        update { it.copy(window = w.copy(items = items, hasOlder = resp.messages.size >= PAGE_SIZE, loading = false), cards = cards.all()) }
        reconcileAnswers()
    }

    private fun windowFailed(w: ChatWindow, result: ApiResult<*>) {
        val status = (result as? ApiResult.Failure)?.status
        if (status == 401) _events.tryEmit(ChatEvent.SignedOut)
        update { it.copy(window = w.copy(loading = false, failure = if (status == 404) WindowFailure.Gone else WindowFailure.Failed)) }
    }

    /**
     * 확정된 말풍선 마지막 쪽을 카드 상태와 함께 기기에 둔다. 목록을 받을 때·끊길 때만 두면 그 뒤 실시간으로 온 카드·답이
     * 빠진 채로 남아 앱을 끄고 오프라인으로 열면 사라진다(#119). 그래서 새 말풍선·카드 변화마다 둔다.
     */
    private fun saveCache() {
        val st = _state.value
        val msgs = st.items.filter { it.messageId != null && !it.pending && !it.failed }.takeLast(CACHE_LIMIT).map { it ->
            val snap = it.cardId?.let { id -> cards.snapshot(id) }
            val body = if (snap == null) it.body else JsonObject(it.body + ("state" to snap.state) + ("eventSeq" to JsonPrimitive(snap.eventSeq)))
            WireMessage(it.messageId!!, it.seq, it.role, it.kind, body, it.createdAt, replyTo = it.replyTo)
        }
        cache.save(ChatSnapshot(msgs))
    }

    /** [returning] 이면 연결 표시를 그대로 둔다(돌아올 때마다 「연결 끊김」이 깜빡이지 않게). 실패하면 그때 Offline 이 된다. */
    private fun connect(returning: Boolean = false) {
        val token = sessions.current()?.accessToken
        if (token == null) {
            _events.tryEmit(ChatEvent.SignedOut)
            return
        }
        val g = ++gen
        tokenInUse = token
        hello = false
        if (!returning) update { it.copy(connection = ConnectionState.Connecting) }
        conn = transport.connect(
            _state.value.lastEventId,
            token,
            object : ChatTransport.Listener {
                override fun onText(text: String) {
                    inbox.trySend(Msg.Text(g, text))
                }

                override fun onClosed(code: Int, reason: String) {
                    inbox.trySend(Msg.Closed(g, code))
                }

                override fun onFailure(cause: Throwable) {
                    inbox.trySend(Msg.Failed(g))
                }
            },
        )
    }

    /** 지금 연결을 버린 뒤의 상태. 서버가 받은 답은 실패가 아니다: 다시 붙으면 카드가 따라온다. */
    private fun forgetConnection() {
        conn = null
        hello = false
        awaitingReply.clear()
        markUnconfirmed(inFlight.toSet())
        inFlight.clear()
        update {
            it.copy(
                answering = it.answering intersect it.answerReceived,
                pressed = it.pressed.filterKeys { id -> id in it.answerReceived || id in it.answerUnconfirmed },
                answerFailed = it.answerFailed + (it.answering - it.answerReceived),
            )
        }
    }

    /** 끊겨 있다. 첫 대화 목록을 못 받는 동안도 같다. */
    private fun cut() = !hello && (down || _state.value.connection == ConnectionState.Offline)

    /** 닿지 못한 말을 실패로 두고 마지막 것을 입력창에 돌려준다. */
    private fun giveBack(lost: List<OutboxEntry>) {
        val last = lost.lastOrNull() ?: return
        held = last
        val ids = lost.map { it.clientId }.toSet()
        update { s -> s.copy(items = s.items.map { if (it.clientId in ids && it.messageId == null) it.copy(pending = false, failed = true, unconfirmed = false) else it }, rejected = last.clientId, rejectedOffline = true) }
    }

    private fun onDisconnected(code: Int?) {
        down = true
        val lost = outbox.values.filter { it.clientId in inFlight || it.clientId in waiting }
        inFlight.clear()
        waiting.clear()
        forgetConnection()
        if (lost.isNotEmpty()) {
            for (entry in lost) outbox.remove(entry.clientId)
            persistOutbox()
            giveBack(lost)
        }
        update { it.copy(connection = ConnectionState.Offline, status = null) }
        saveCache()
        val g = gen
        session.launch {
            if (code == CLOSE_TOKEN_EXPIRED) {
                // 갱신은 앱 안에서 동시에 하나만(SessionManager 가 보장). 거부되면 로그아웃이다.
                when (sessions.refresh(tokenInUse)) {
                    is RefreshOutcome.SignedOut -> {
                        _events.tryEmit(ChatEvent.SignedOut)
                        return@launch
                    }
                    else -> Unit
                }
                attempt = 0
            } else {
                backoff(++attempt)
            }
            current.trySend(Msg.Reconnect(g))
        }
    }

    private fun onText(text: String) {
        val ev = parseServerEvent(text) ?: return
        ev.id?.let { id ->
            if (id <= _state.value.lastEventId) return // 이미 처리한 번호
            update { it.copy(lastEventId = id) }
        }
        when (ev) {
            is ServerEvent.Hello -> {
                hello = true
                down = false
                waiting.clear()
                attempt = 0
                resendPending() // 상태가 Online 으로 보이기 전에 다시 보낸다
                learnServerBrowser()
                noteServerTime(ev.serverTime)
                update { it.copy(connection = ConnectionState.Online, status = ev.status, helloCount = it.helloCount + 1) }
                _events.tryEmit(ChatEvent.Connected)
            }
            is ServerEvent.MessageCreated -> { upsert(ev.message); saveCache() }
            is ServerEvent.MessageUpdated -> { replace(ev.message); saveCache() }
            is ServerEvent.MessageAck -> onAck(ev)
            is ServerEvent.Error -> onRejected(ev)
            is ServerEvent.PermissionReceived -> onReceived(ev.requestId)
            is ServerEvent.MessageReceipt -> receipt(ev.messageIds, ev.state)
            is ServerEvent.StatusChanged -> update { it.copy(status = ev.text) }
            is ServerEvent.PickleReady -> _events.tryEmit(ChatEvent.PickleReady)
            is ServerEvent.CardCreated -> if (cards.loadSnapshot(ev.cardId, ev.state, ev.id ?: 0)) { saveCache(); publishCards(); reconcileAnswers() }
            is ServerEvent.CardPatch -> if ((_state.value.older == OlderHistory.Loading || loadingWindow()) && cards.snapshot(ev.cardId) == null) latePatches += ev else if (cards.onPatch(ev.cardId, ev.id ?: return, ev.ops)) { saveCache(); publishCards(); reconcileAnswers() }
            is ServerEvent.ArtifactCreated -> runCatching { WireJson.decodeFromJsonElement(Artifact.serializer(), ev.artifact) }.getOrNull()?.let { _artifacts.tryEmit(it) }
            is ServerEvent.AutonomyChanged -> _autonomy.tryEmit(ev.autonomy)
            is ServerEvent.ContactsChanged -> _contactsChanged.tryEmit(Unit)
            is ServerEvent.TransferChanged -> _transferChanged.tryEmit(ev.change)
            is ServerEvent.PcStatus -> _pcsChanged.tryEmit(Unit)
            is ServerEvent.PeerChanged -> _peerChanged.tryEmit(ev.errandId)
            is ServerEvent.Proactive -> _proactive.tryEmit(ev)
            is ServerEvent.Push -> _pushes.tryEmit(ev.data)
            is ServerEvent.ArtifactDeleted -> onArtifactDeleted(ev.artifactId)
            // 기기 요청은 만들 때 받는다(명세 15).
            is ServerEvent.DeviceRequest -> _deviceRequests.tryEmit(ev)
            is ServerEvent.MessagesRewound -> onRewound(ev.fromSeq)
            is ServerEvent.Unknown -> Unit
        }
    }

    /** 붙은 뒤 못 보낸 것을 같은 `clientId` 로 다시 보낸다(서버가 중복을 막는다). */
    private fun resendPending() {
        val c = conn ?: return
        for (entry in outbox.values.toList()) transmit(entry)
        // 선택은 서버가 한 번만 받으므로 보낸 뒤에는 잊는다.
        for ((messageId, choiceId) in pendingChoices) c.send(ClientMessages.choose(messageId, choiceId))
        pendingChoices.clear()
    }

    private fun onReceived(requestId: String) {
        if (!awaitingReply.remove(requestId)) return
        // 닿은 답은 앱을 다시 켜도 「보내지 못했어요」가 아니다.
        if (unconfirmed.remove(requestId)) persistOutbox()
        update { it.copy(answerReceived = it.answerReceived + requestId) }
        session.launch {
            confirmTimeout()
            current.trySend(Msg.ConfirmTimeout(requestId))
        }
    }

    private fun onRejected(ev: ServerEvent.Error) {
        val requestId = ev.requestId
        if (requestId != null) {
            awaitingReply.remove(requestId)
            if (unconfirmed.remove(requestId)) persistOutbox()
            // 이미 닫힌 요청은 카드 갱신을 기다린다. 한도에 걸렸으면 다시 누를 수 있어야 한다.
            if (ev.code == "rate_limited") update { it.copy(answering = it.answering - requestId, pressed = it.pressed - requestId, answerFailed = it.answerFailed + requestId) }
            return
        }
        val id = ev.clientId ?: return
        if (outbox.remove(id) == null) return
        inFlight -= id
        persistOutbox()
        val missing = ev.code == "attachment_missing"
        // 답장한 말이 없어졌으면 다시 보낼 때는 답장 없이 보낸다.
        val gone = ev.code == "reply_missing"
        update { s -> s.copy(items = s.items.map { if (it.clientId == id && it.messageId == null) it.copy(pending = false, failed = true, unconfirmed = false, attachmentsMissing = missing, replyTo = if (gone) null else it.replyTo) else it }, rejected = if (missing) s.rejected else id, rejectedOffline = false) }
    }

    /** [fromSeq] 부터의 말풍선을 화면과 기기에서 지운다. 아직 서버에 안 닿은 내 말은 남는다. */
    private fun onRewound(fromSeq: Long) {
        fun gone(seq: Long?) = seq != null && seq >= fromSeq
        if (_state.value.window?.items?.all { gone(it.seq) } == true) closeWindowNow()
        if (_state.value.older == OlderHistory.Loading) epoch++ // 지우기 전에 물은 앞 대화는 버린다.
        update { s ->
            s.copy(
                items = s.items.filterNot { gone(it.seq) },
                window = s.window?.let { w -> w.copy(items = w.items.filterNot { gone(it.seq) }, hasNewer = w.hasNewer && w.items.none { gone(it.seq) }) },
                replying = s.replying?.takeUnless { gone(it.seq) },
                older = if (s.older == OlderHistory.Loading) OlderHistory.More else s.older,
            )
        }
        saveCache()
        // 불러온 말이 다 지워졌으면 그 앞의 대화를 받는다.
        if (_state.value.items.none { it.seq != null }) refill()
    }

    private fun refill() {
        session.launch {
            val r = sessions.authorized { api.messages(it) }
            if (r is ApiResult.Ok) current.trySend(Msg.Refilled(r.value))
        }
    }

    /** 받은 목록으로 바꾸되, 받는 사이 온 더 새 말과 보내는 중인 말은 남긴다. 이벤트 번호는 건드리지 않는다. */
    private fun applyRefill(resp: MessagesResponse) {
        for (m in resp.messages) loadCardFromBody(m)
        val items = resp.messages.map { it.toItem() }
        val last = items.mapNotNull { it.seq }.maxOrNull() ?: 0
        update { s -> s.copy(items = items + s.items.filter { it.seq == null || it.seq > last }, cards = cards.all(), older = olderAfter(resp)) }
        saveCache()
    }

    private fun onArtifactDeleted(id: String) {
        fun mark(item: ChatItem): ChatItem {
            // 피클이 만든 파일 카드.
            if (item.kind == "file" && (item.body["artifactId"] as? JsonPrimitive)?.content == id) {
                return item.copy(body = JsonObject(item.body + ("deleted" to JsonPrimitive(true))))
            }
            val files = item.attachments
            return if (files.none { it.artifactId == id }) item
            else item.copy(body = item.body.withAttachments(files.map { if (it.artifactId == id) it.copy(deleted = true) else it }))
        }
        update { s -> s.copy(items = s.items.map(::mark), window = s.window?.let { it.copy(items = it.items.map(::mark)) }) }
        saveCache()
        _deletedArtifacts.tryEmit(id)
    }

    private fun onAck(ev: ServerEvent.MessageAck) {
        outbox.remove(ev.clientId)
        inFlight -= ev.clientId
        persistOutbox()
        receipt(listOf(ev.messageId), RECEIPT_SENT)
        update { s ->
            val already = s.items.any { it.messageId == ev.messageId }
            val items = if (already) s.items.filterNot { it.clientId == ev.clientId && it.messageId == null } else s.items.map {
                if (it.clientId == ev.clientId && it.messageId == null) it.copy(messageId = ev.messageId, pending = false, unconfirmed = false) else it
            }
            s.copy(items = items)
        }
    }

    /** 상태는 뒤로 가지 않는다(앞 차례가 이미 읽은 말에 늦게 「전달」이 올 수 있다). */
    private fun receipt(ids: List<String>, state: String) {
        val order = listOf(RECEIPT_SENT, RECEIPT_DELIVERED, RECEIPT_READ)
        update { s -> s.copy(receipts = s.receipts + ids.filter { order.indexOf(state) > order.indexOf(s.receipts[it]) }.associateWith { state }) }
    }

    /** 불러온 말풍선만 바꾼다: 앞쪽의 옛 말이 새 말처럼 끝에 붙지 않게. */
    private fun replace(m: WireMessage) {
        update { s -> s.copy(items = s.items.map { if (it.messageId == m.id) m.toItem() else it }, window = s.window?.let { w -> w.copy(items = w.items.map { if (it.messageId == m.id) m.toItem() else it }) }) }
    }

    private fun upsert(m: WireMessage) {
        // 옛 구간에 새 말은 끼워 넣지 않고, 이미 있는 말풍선만 고친다.
        _state.value.window?.let { w ->
            if (w.items.any { it.messageId == m.id }) update { it.copy(window = w.copy(items = w.items.map { i -> if (i.messageId == m.id) m.toItem() else i })) }
        }
        update { s ->
            val idx = s.items.indexOfFirst { it.messageId == m.id }
            val item = m.toItem()
            when {
                idx >= 0 -> s.copy(items = s.items.toMutableList().also { it[idx] = item })
                else -> {
                    // 서버가 알려 준 새 말풍선은 아직 서버에 안 닿은 내 말들 앞에 둔다(그 말들은 항상 맨 끝).
                    val pendings = s.items.filter { it.pending }
                    s.copy(items = s.items.filterNot { it.pending } + item + pendings)
                }
            }
        }
    }

    /** `GET /v1/messages` 의 카드 말풍선은 지금 상태(`state`)와 반영한 번호(`eventSeq`)를 같이 싣는다. */
    private fun loadCardFromBody(m: WireMessage) {
        if (m.kind != "card") return
        val id = (m.body["cardId"] as? JsonPrimitive)?.content ?: return
        val state = m.body["state"] ?: return
        val seq = (m.body["eventSeq"] as? JsonPrimitive)?.content?.toLongOrNull() ?: return
        cards.loadSnapshot(id, state, seq)
    }

    private fun publishCards() = update { it.copy(cards = cards.all()) }

    private fun noteServerTime(serverTime: String?) {
        val ms = serverTime?.let { runCatching { Instant.parse(it).toEpochMilliseconds() }.getOrNull() } ?: return
        update { it.copy(clockOffsetMs = ms - deviceNowMs()) }
    }

    private fun WireMessage.toItem() = ChatItem("m:$id", id, null, role, kind, body, seq, createdAt = createdAt, replyTo = replyTo)

    private fun ChatItem.withSelected(choiceId: String) = copy(body = JsonObject(body + ("selected" to JsonPrimitive(choiceId))))

    private inline fun update(f: (ChatState) -> ChatState) {
        _state.value = f(_state.value)
    }
}

private const val PAGE_SIZE = 50
private const val CACHE_LIMIT = 50
private const val QUOTE_LENGTH = 200

/** 기기에 두는 대화 목록(확정된 말풍선만. 카드는 `state`·`eventSeq` 를 몸에 실어 서버 응답과 같은 모양). */
@kotlinx.serialization.Serializable
data class ChatSnapshot(val messages: List<WireMessage>)

/** 화면이 기기에 두는 것: 쓰던 글과 마지막으로 본 자리. */
interface ChatMemory {
    fun draft(): String = ""

    fun saveDraft(text: String) {}

    fun readSeq(): Long = 0

    fun saveReadSeq(seq: Long) {}
}

interface ChatCache : ChatMemory {
    fun load(): ChatSnapshot?

    fun save(snapshot: ChatSnapshot?)

    object None : ChatCache {
        override fun load(): ChatSnapshot? = null

        override fun save(snapshot: ChatSnapshot?) {}
    }
}

/** [SessionStore] 에 JSON 으로 둔다. 깨졌거나 모르는 값이면 없는 것으로 친다. */
class StoreChatCache(private val store: SessionStore) : ChatCache {
    override fun draft(): String = store.chatDraft().orEmpty()

    override fun saveDraft(text: String) = store.setChatDraft(text.ifEmpty { null })

    override fun readSeq(): Long = store.chatReadSeq()?.toLongOrNull() ?: 0

    override fun saveReadSeq(seq: Long) = store.setChatReadSeq(seq.toString())

    override fun load(): ChatSnapshot? = store.chatCache()?.let { runCatching { WireJson.decodeFromString(ChatSnapshot.serializer(), it) }.getOrNull() }?.takeIf { it.messages.isNotEmpty() }

    override fun save(snapshot: ChatSnapshot?) = store.setChatCache(snapshot?.let { WireJson.encodeToString(ChatSnapshot.serializer(), it) })
}
