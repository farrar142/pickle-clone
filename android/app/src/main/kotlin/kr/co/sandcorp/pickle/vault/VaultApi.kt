package kr.co.sandcorp.pickle.vault

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.serializer
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.ErrorEnvelope
import kr.co.sandcorp.pickle.protocol.WireJson
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import kr.co.sandcorp.pickle.protocol.pickleHttpClient
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException

@Serializable
data class VaultKeyView(val keyId: String, val signPk: String = "", val logPk: String = "")

@Serializable
data class CardPublic(val last4: String, val exp: String, val holder: String)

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
private data class OneTimeBody(val oneTimeId: String)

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
private data class DismissBody(val reason: String)

/** 서버가 답을 붙드는 한도(60초)보다 길다. */
private const val HELD_ANSWER_SECONDS = 75L

/** `/v1/vault` 아래의 호출(명세 03 §10). 값 평문은 싣지 않는다. 액세스 토큰 갱신은 부르는 쪽(`SessionManager`)이 맡는다. */
class VaultApi(baseUrl: String, private val http: OkHttpClient = pickleHttpClient()) {
    private val held = http.newBuilder().readTimeout(HELD_ANSWER_SECONDS, TimeUnit.SECONDS).build()
    private val base = baseUrl.toHttpUrl()
    private val jsonType = "application/json; charset=utf-8".toMediaType()

    suspend fun overview(token: String): ApiResult<VaultOverview> = get(token, "v1/vault", serializer())

    suspend fun keyChallenge(token: String): ApiResult<String> =
        post(token, "v1/vault/key/challenge", "{}", serializer<Challenge>()).map { it.challenge }

    suspend fun registerKey(token: String, request: RegisterKeyRequest): ApiResult<Unit> =
        post(token, "v1/vault/key", encode(request), serializer<JsonObject>()).map { }

    suspend fun nodes(token: String): ApiResult<List<VaultNodeInfo>> =
        get(token, "v1/vault/nodes", serializer<Nodes>()).map { it.nodes }

    suspend fun nodeChallenge(token: String, node: String): ApiResult<String> =
        send(request(token, "v1/vault/nodes", node, "challenge").post("{}".toRequestBody(jsonType)).build(), serializer<Challenge>()).map { it.challenge }

    suspend fun command(token: String, node: String, envelope: CommandEnvelope): ApiResult<SignedMessage> =
        send(
            request(token, "v1/vault/nodes", node, "commands").post(encode(CommandBody(envelope)).toRequestBody(jsonType)).build(),
            serializer<CommandAnswer>(),
        ).map { it.reply }

    suspend fun logList(token: String, signed: SignedMessage): ApiResult<SignedMessage> =
        post(token, "v1/vault/log/list", encode(ListBody(signed)), serializer<ListAnswer>()).map { it.statement }

    /** 이름별 본문(b64u). 없는 것은 null. [names] 는 100개까지. */
    suspend fun logRecords(token: String, family: LogFamily, names: List<String>): ApiResult<Map<String, String?>> =
        post(token, "v1/vault/log/records", encode(RecordsBody(family.wire, names)), serializer<RecordsAnswer>())
            .map { answer -> answer.records.associate { it.name to it.body } }

    suspend fun createItem(token: String, item: SaveItemRequest): ApiResult<SavedItem> =
        post(token, "v1/vault/items", encode(item), serializer())

    suspend fun updateItem(token: String, id: String, item: SaveItemRequest): ApiResult<SavedItem> =
        send(request(token, "v1/vault/items", id).put(encode(item).toRequestBody(jsonType)).build(), serializer())

    suspend fun deleteItem(token: String, id: String): ApiResult<Unit> =
        send(request(token, "v1/vault/items", id).delete().build(), serializer<JsonObject>()).map { }

    suspend fun complete(token: String, requestId: String, item: SaveItemRequest): ApiResult<Boolean> = completeWith(token, requestId, encode(item))

    /** 접근 카드는 `{}` 다. */
    suspend fun completeAccess(token: String, requestId: String): ApiResult<Boolean> = completeWith(token, requestId, "{}")

    /** 맡긴 값. 값은 [command] 의 `deposit` 으로 이미 노드에 있다. */
    suspend fun completeOneTime(token: String, requestId: String, oneTimeId: String): ApiResult<Boolean> =
        completeWith(token, requestId, encode(OneTimeBody(oneTimeId)))

    /** 카드 넣는 곳 확인. */
    suspend fun completeCardSite(token: String, requestId: String, bind: String): ApiResult<Boolean> =
        completeWith(token, requestId, encode(CardSiteBody(bind)))

    suspend fun dismiss(token: String, requestId: String, reason: String): ApiResult<Boolean> =
        answerCard(request(token, "v1/vault/requests", requestId, "dismiss").post(encode(DismissBody(reason)).toRequestBody(jsonType)).build())

    private suspend fun completeWith(token: String, requestId: String, body: String): ApiResult<Boolean> =
        answerCard(request(token, "v1/vault/requests", requestId, "complete").post(body.toRequestBody(jsonType)).build())

    /** 입력 카드의 답. 서버는 대화 차례가 카드를 정하는 동안 붙들 수 있다. 값은 누른 것이 반영됐는가. */
    private suspend fun answerCard(request: Request): ApiResult<Boolean> =
        send(request, serializer<JsonObject>(), held).map { (it["request"] as? JsonPrimitive)?.content != "closed" }

    private inline fun <reified T> encode(value: T): String = WireJson.encodeToString(serializer<T>(), value)

    /** `segments` 는 서버가 준 id 다. 한 조각으로 넣어 경로를 벗어나지 못하게 한다. */
    private fun request(token: String, path: String, vararg segments: String): Request.Builder {
        val url = base.newBuilder().addPathSegments(path)
        segments.forEach { url.addPathSegment(it) }
        return Request.Builder().url(url.build()).header("Authorization", "Bearer $token")
    }

    private suspend fun <T> get(token: String, path: String, type: KSerializer<T>) = send(request(token, path).get().build(), type)

    private suspend fun <T> post(token: String, path: String, body: String, type: KSerializer<T>) =
        send(request(token, path).post(body.toRequestBody(jsonType)).build(), type)

    private suspend fun <T> send(request: Request, type: KSerializer<T>, client: OkHttpClient = http): ApiResult<T> = withContext(Dispatchers.IO) {
        try {
            client.newCall(request).execute().use { res ->
                val body = res.body.string()
                if (res.isSuccessful) {
                    ApiResult.Ok(WireJson.decodeFromString(type, body))
                } else {
                    ApiResult.Failure(res.code, runCatching { WireJson.decodeFromString<ErrorEnvelope>(body).error }.getOrNull())
                }
            }
        } catch (e: IOException) {
            ApiResult.NetworkError(e)
        } catch (e: SerializationException) {
            ApiResult.NetworkError(e)
        }
    }

    private fun <T, R> ApiResult<T>.map(transform: (T) -> R): ApiResult<R> = when (this) {
        is ApiResult.Ok -> ApiResult.Ok(transform(value))
        is ApiResult.Failure -> this
        is ApiResult.NetworkError -> this
    }
}
