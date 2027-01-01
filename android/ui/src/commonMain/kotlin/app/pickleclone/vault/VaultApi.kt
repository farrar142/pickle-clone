package app.pickleclone.vault

import app.pickleclone.protocol.Features
import app.pickleclone.protocol.apiRequest
import app.pickleclone.protocol.bearer
import app.pickleclone.protocol.jsonBody
import app.pickleclone.protocol.toResult
import io.ktor.client.HttpClient
import io.ktor.client.plugins.timeout
import io.ktor.client.request.url
import io.ktor.http.HttpMethod
import io.ktor.http.URLBuilder
import io.ktor.http.Url
import io.ktor.http.appendPathSegments
import kotlinx.serialization.KSerializer
import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.serializer
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ErrorEnvelope
import app.pickleclone.protocol.WireJson
import app.pickleclone.protocol.pickleHttpClient

@Serializable
data class VaultKeyView(val keyId: String, val signPk: String = "", val logPk: String = "", val takenBy: KeyTakenBy? = null)

/** 지금 키를 옮겨 받은 마지막 기기. */
@Serializable
data class KeyTakenBy(val model: String, val at: String)

/** `GET /v1/wallet`. 외부 간편결제의 이름과 연결 상태. 카드 정보는 없다. */
@Serializable
data class WalletView(val name: String, val connected: Boolean)

/** `POST /v1/wallet/connect`. [url] 이 있으면 거기서 마친다. */
@Serializable
data class WalletConnect(val url: String? = null)

@Serializable
data class TransferCreated(val requestId: String)

/** 선점한 요청을 만든 새 기기. */
@Serializable
data class TransferClaim(val model: String, val signedInAt: String, val differentNetwork: Boolean = false)

/** 내려받기의 답. 아직이면 [state] 만, 봉인됐으면 나머지 셋. */
@Serializable
data class TransferDownload(val state: String? = null, val keyId: String? = null, val enc: String? = null, val ct: String? = null)

@Serializable
data class TransferUpload(val keyId: String, val enc: String, val ct: String) {
    override fun toString(): String = "TransferUpload"
}

@Serializable
private data class TransferModel(val model: String)

@Serializable
data class CardPublic(val last4: String, val exp: String, val holder: String, val zip: String? = null)

@Serializable
data class VaultItemView(
    val id: String,
    val keyId: String,
    val kind: String,
    val site: String? = null,
    val username: String? = null,
    val label: String? = null,
    val sites: List<String>? = null,
    val allowPlain: Boolean = false,
    val card: CardPublic? = null,
    val hasTotp: Boolean = false,
    val record: VaultRecord,
    val totpRecord: VaultRecord? = null,
)

/** `GET /v1/vault` */
@Serializable
data class VaultOverview(val key: VaultKeyView? = null, val items: List<VaultItemView> = emptyList(), val nodes: List<VaultNodeInfo> = emptyList())

@Serializable
data class RegisterKeyRequest(val signPk: String, val logPk: String, val challenge: String, val proof: String)

/** `POST /v1/vault/items`, `PUT …/{id}`, 입력 카드의 `complete`. 서버는 종류마다 받는 키가 정해져 있어 없는 것은 싣지 않는다. */
@Serializable
data class SaveItemRequest(
    val kind: String,
    val record: VaultRecord,
    val totpRecord: VaultRecord? = null,
    val bind: String? = null,
    val site: String? = null,
    val username: String? = null,
    val label: String? = null,
    val sites: List<String>? = null,
    val allowPlain: Boolean? = null,
    val card: CardPublic? = null,
) {
    override fun toString(): String = "SaveItemRequest(kind=$kind)"
}

@Serializable
data class SavedItem(val id: String)

@Serializable
private data class OneTimeBody(
    val oneTimeId: String,
    /** 채팅에 적은 번호다. 아니면 싣지 않는다(옛 서버는 모르는 칸을 거절한다). */
    @OptIn(ExperimentalSerializationApi::class) @EncodeDefault(EncodeDefault.Mode.NEVER) val chat: Boolean = false,
)

@Serializable
private data class CardSiteBody(val bind: String)

@Serializable
private data class Challenge(val challenge: String)

@Serializable
private data class Nodes(val nodes: List<VaultNodeInfo>)

@Serializable
private data class CommandBody(val envelope: CommandEnvelope)

@Serializable
private data class CommandAnswer(val reply: SignedMessage)

@Serializable
private data class ListBody(val request: SignedMessage)

@Serializable
private data class ListAnswer(val statement: SignedMessage)

@Serializable
private data class RecordsBody(val family: String, val names: List<String>)

@Serializable
private data class LogRecord(val name: String, val body: String? = null)

@Serializable
private data class RecordsAnswer(val records: List<LogRecord>)

@Serializable
private data class DismissBody(val reason: String, val what: String? = null)

/** 서버가 답을 붙드는 한도(60초)보다 길다. */
private const val HELD_ANSWER_MILLIS = 75_000L

/** `/v1/vault` 아래의 호출(명세 03 §10). 값 평문은 싣지 않는다. 액세스 토큰 갱신은 부르는 쪽(`SessionManager`)이 맡는다. */
class VaultApi(baseUrl: String, private val http: HttpClient = pickleHttpClient()) {
    private val base = Url(baseUrl)

    suspend fun overview(token: String): ApiResult<VaultOverview> = get(token, "v1/vault", serializer())

    suspend fun wallet(token: String): ApiResult<WalletView> = get(token, "v1/wallet", serializer())

    suspend fun connectWallet(token: String): ApiResult<WalletConnect> =
        post(token, "v1/wallet/connect", "{}", serializer())

    suspend fun features(token: String): ApiResult<Features> = get(token, "v1/features", serializer())

    suspend fun keyChallenge(token: String): ApiResult<String> =
        post(token, "v1/vault/key/challenge", "{}", serializer<Challenge>()).map { it.challenge }

    suspend fun registerKey(token: String, request: RegisterKeyRequest): ApiResult<Unit> =
        post(token, "v1/vault/key", encode(request), serializer<JsonObject>()).map { }

    suspend fun createTransfer(token: String, model: String): ApiResult<TransferCreated> =
        post(token, "v1/vault/transfers", encode(TransferModel(model)), serializer())

    suspend fun claimTransfer(token: String, id: String): ApiResult<TransferClaim> =
        send(HttpMethod.Post, token, url("v1/vault/transfers", id, "claim"), "{}", serializer())

    suspend fun uploadTransfer(token: String, id: String, sealed: TransferUpload): ApiResult<Unit> =
        sendNoContent(HttpMethod.Put, token, url("v1/vault/transfers", id, "sealed"), encode(sealed))

    suspend fun downloadTransfer(token: String, id: String): ApiResult<TransferDownload> =
        send(HttpMethod.Get, token, url("v1/vault/transfers", id, "sealed"), null, serializer())

    suspend fun cancelTransfer(token: String, id: String): ApiResult<Unit> =
        sendNoContent(HttpMethod.Delete, token, url("v1/vault/transfers", id), null)

    suspend fun nodes(token: String): ApiResult<List<VaultNodeInfo>> =
        get(token, "v1/vault/nodes", serializer<Nodes>()).map { it.nodes }

    suspend fun nodeChallenge(token: String, node: String): ApiResult<String> =
        send(HttpMethod.Post, token, url("v1/vault/nodes", node, "challenge"), "{}", serializer<Challenge>()).map { it.challenge }

    suspend fun command(token: String, node: String, envelope: CommandEnvelope): ApiResult<SignedMessage> =
        send(HttpMethod.Post, token, url("v1/vault/nodes", node, "commands"), encode(CommandBody(envelope)), serializer<CommandAnswer>()).map { it.reply }

    suspend fun logList(token: String, signed: SignedMessage): ApiResult<SignedMessage> =
        post(token, "v1/vault/log/list", encode(ListBody(signed)), serializer<ListAnswer>()).map { it.statement }

    /** 이름별 본문(b64u). 없는 것은 null. [names] 는 100개까지. */
    suspend fun logRecords(token: String, family: LogFamily, names: List<String>): ApiResult<Map<String, String?>> =
        post(token, "v1/vault/log/records", encode(RecordsBody(family.wire, names)), serializer<RecordsAnswer>())
            .map { answer -> answer.records.associate { it.name to it.body } }

    suspend fun createItem(token: String, item: SaveItemRequest): ApiResult<SavedItem> =
        post(token, "v1/vault/items", encode(item), serializer())

    suspend fun updateItem(token: String, id: String, item: SaveItemRequest): ApiResult<SavedItem> =
        send(HttpMethod.Put, token, url("v1/vault/items", id), encode(item), serializer())

    suspend fun deleteItem(token: String, id: String): ApiResult<Unit> =
        send(HttpMethod.Delete, token, url("v1/vault/items", id), null, serializer<JsonObject>()).map { }

    suspend fun complete(token: String, requestId: String, item: SaveItemRequest): ApiResult<Boolean> = completeWith(token, requestId, encode(item))

    /** 접근 카드는 `{}` 다. */
    suspend fun completeAccess(token: String, requestId: String): ApiResult<Boolean> = completeWith(token, requestId, "{}")

    /** 맡긴 값. 값은 [command] 의 `deposit` 으로 이미 노드에 있다. */
    suspend fun completeOneTime(token: String, requestId: String, oneTimeId: String, chat: Boolean = false): ApiResult<Boolean> =
        completeWith(token, requestId, encode(OneTimeBody(oneTimeId, chat)))

    /** 카드 넣는 곳 확인. */
    suspend fun completeCardSite(token: String, requestId: String, bind: String): ApiResult<Boolean> =
        completeWith(token, requestId, encode(CardSiteBody(bind)))

    suspend fun dismiss(token: String, requestId: String, reason: String, what: String? = null): ApiResult<Boolean> =
        answerCard(token, url("v1/vault/requests", requestId, "dismiss"), encode(DismissBody(reason, what)))

    private suspend fun completeWith(token: String, requestId: String, body: String): ApiResult<Boolean> =
        answerCard(token, url("v1/vault/requests", requestId, "complete"), body)

    /** 입력 카드의 답. 서버는 대화 차례가 카드를 정하는 동안 붙들 수 있다. 값은 누른 것이 반영됐는가. */
    private suspend fun answerCard(token: String, url: Url, body: String): ApiResult<Boolean> =
        send(HttpMethod.Post, token, url, body, serializer<JsonObject>(), HELD_ANSWER_MILLIS).map { (it["request"] as? JsonPrimitive)?.content != "closed" }

    private inline fun <reified T> encode(value: T): String = WireJson.encodeToString(serializer<T>(), value)

    /** `segments` 는 서버가 준 id 다. 한 조각으로 넣어 경로를 벗어나지 못하게 한다. */
    private fun url(path: String, vararg segments: String): Url =
        URLBuilder(base).appendPathSegments(path.split('/')).appendPathSegments(segments.toList(), encodeSlash = true).build()

    private suspend fun <T> get(token: String, path: String, type: KSerializer<T>) = send(HttpMethod.Get, token, url(path), null, type)

    private suspend fun <T> post(token: String, path: String, body: String, type: KSerializer<T>) =
        send(HttpMethod.Post, token, url(path), body, type)

    private suspend fun <T> send(method: HttpMethod, token: String, url: Url, body: String?, type: KSerializer<T>, socketTimeout: Long? = null): ApiResult<T> =
        http.apiRequest({
            this.method = method
            url(url)
            bearer(token)
            body?.let { jsonBody(it) }
            socketTimeout?.let { timeout { socketTimeoutMillis = it } }
        }) { res -> res.toResult { WireJson.decodeFromString(type, it) } }

    /** 성공에 본문이 없는(204) 호출. */
    private suspend fun sendNoContent(method: HttpMethod, token: String, url: Url, body: String?): ApiResult<Unit> =
        http.apiRequest({
            this.method = method
            url(url)
            bearer(token)
            body?.let { jsonBody(it) }
        }) { res -> res.toResult { } }

    private fun <T, R> ApiResult<T>.map(transform: (T) -> R): ApiResult<R> = when (this) {
        is ApiResult.Ok -> ApiResult.Ok(transform(value))
        is ApiResult.Failure -> this
        is ApiResult.NetworkError -> this
    }
}
