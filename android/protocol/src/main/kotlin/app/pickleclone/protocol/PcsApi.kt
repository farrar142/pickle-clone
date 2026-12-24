package app.pickleclone.protocol

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException

/** 폰이 서명해 PC 에 주는 자율 수준. [issuedAt] 은 epoch ms. */
@Serializable
data class PcCap(val pcId: String, val userId: String, val level: String, val serial: Long, val issuedAt: Long)

@Serializable
data class SignedPcCap(val cap: PcCap, val signature: String)

/** 서버가 가진 마지막 상한. 서명은 오지 않는다. */
@Serializable
data class PcCapView(val level: String, val serial: Long, val issuedAt: Long)

@Serializable
data class PcView(
    val id: String,
    val name: String,
    val pcPublicKey: String,
    val online: Boolean = false,
    val lastSeenAt: String? = null,
    val version: String = "",
    val outdated: Boolean = false,
    val cap: PcCapView? = null,
)

@Serializable
private data class PcListResponse(val items: List<PcView> = emptyList())

/** 명령 기록 한 줄. [detail] 은 서버가 가린 명령·경로. */
@Serializable
data class PcCommand(
    val taskId: String? = null,
    val seq: Long,
    val tool: String,
    val detail: String,
    val outcome: String,
    val exitCode: Int? = null,
    val createdAt: String,
    /** `failed` 의 갈래: `stopped`(멈춤)·`unknown`(결과 모름). */
    val end: String? = null,
    /** 하지 않았거나 멈춘 명령의 상태 말. 서버가 카드·답과 같은 말을 준다. */
    val statusText: String? = null,
)

@Serializable
private data class PcCommandList(val items: List<PcCommand> = emptyList())

@Serializable
private data class PcApprove(val nonce: String, val signature: String)

@Serializable
private data class CardTask(val taskId: String)

@Serializable
data class PcPairFound(val pcId: String, val pcPublicKey: String, val pcMac: String, val userId: String)

@Serializable
data class PcPairConfirm(
    val pcId: String,
    val codeHash: String,
    val name: String,
    val displayName: String,
    val phonePublicKey: String,
    val phoneMac: String,
    val cap: SignedPcCap,
)

@Serializable
private data class PcPatch(val name: String? = null, val cap: SignedPcCap? = null)

/** PC 등록 API(명세 08 §14). 기능이 꺼진 사용자에게는 목록이 404 다. */
interface PcsService {
    suspend fun list(): ApiResult<List<PcView>>
    suspend fun lookup(codeHash: String): ApiResult<PcPairFound>
    suspend fun confirm(request: PcPairConfirm): ApiResult<Unit>
    suspend fun rename(id: String, name: String): ApiResult<Unit>
    suspend fun setCap(id: String, cap: SignedPcCap): ApiResult<Unit>
    suspend fun delete(id: String): ApiResult<Unit>
    suspend fun approve(requestId: String, nonce: String, signature: String): ApiResult<Unit>
    suspend fun commands(id: String): ApiResult<List<PcCommand>>

    /** 작업 카드의 작업 id. */
    suspend fun taskOf(cardId: String): ApiResult<String>
    suspend fun stop(taskId: String): ApiResult<Unit>

    // 화면 조작(명세 10 §12). 모르는 서버는 404 다.
    suspend fun apps(id: String): ApiResult<PcAppList> = ApiResult.Failure(404, null)
    suspend fun revokeApp(id: String, appId: String, nonce: String): ApiResult<PcRevokeReply> = ApiResult.Failure(404, null)

    /** 보내기 전 카드의 창 그림. */
    suspend fun preview(id: String): ApiResult<ByteArray> = ApiResult.Failure(404, null)
}

/** 서버가 준 값을 경로에 넣기 전에 본다(`..`·`/` 로 다른 자리를 부르지 않게). */
private val PATH_ID = Regex("[A-Za-z0-9_-]+")

/** 창 그림은 2MB(base64) 안이다(명세 10 §9). 넉넉히 넘으면 받지 않는다. */
private const val MAX_PREVIEW_BYTES = 4L * 1024 * 1024

class PcsApi(
    baseUrl: String,
    private val sessions: SessionManager,
    private val http: OkHttpClient = pickleHttpClient(),
) : PcsService {
    private val base = baseUrl.toHttpUrl()
    private val jsonType = "application/json; charset=utf-8".toMediaType()

    override suspend fun list() = call("GET", "v1/pcs", null) { decode(PcListResponse.serializer(), it).items }

    override suspend fun lookup(codeHash: String) =
        call("POST", "v1/pcs/pair/lookup", JsonObject(mapOf("codeHash" to JsonPrimitive(codeHash))).toString()) { decode(PcPairFound.serializer(), it) }

    override suspend fun confirm(request: PcPairConfirm) =
        call("POST", "v1/pcs/pair/confirm", WireJson.encodeToString(PcPairConfirm.serializer(), request)) { }

    override suspend fun rename(id: String, name: String) = patch(id, PcPatch(name = name))

    override suspend fun setCap(id: String, cap: SignedPcCap) = patch(id, PcPatch(cap = cap))

    override suspend fun delete(id: String) = call("DELETE", "v1/pcs/$id", null) { }

    override suspend fun approve(requestId: String, nonce: String, signature: String) =
        call("POST", "v1/pc/approvals/$requestId", WireJson.encodeToString(PcApprove.serializer(), PcApprove(nonce, signature))) { }

    override suspend fun commands(id: String) = call("GET", "v1/pcs/$id/commands", null) { decode(PcCommandList.serializer(), it).items }

    override suspend fun taskOf(cardId: String) = call("GET", "v1/cards/$cardId", null) { decode(CardTask.serializer(), it).taskId }

    override suspend fun stop(taskId: String) = call("POST", "v1/pc/tasks/$taskId/stop", "{}") { }

    override suspend fun apps(id: String) = call("GET", "v1/pcs/$id/apps", null) { decode(PcAppList.serializer(), it) }

    override suspend fun revokeApp(id: String, appId: String, nonce: String): ApiResult<PcRevokeReply> {
        if (!PATH_ID.matches(appId)) return ApiResult.Failure(400, null)
        val body = JsonObject(mapOf("nonce" to JsonPrimitive(nonce))).toString()
        return call("DELETE", "v1/pcs/$id/apps/$appId", body) { decode(PcRevokeReply.serializer(), it) }
    }

    override suspend fun preview(id: String): ApiResult<ByteArray> {
        if (!PATH_ID.matches(id)) return ApiResult.Failure(400, null)
        return sessions.authorized { token ->
            withContext(Dispatchers.IO) {
                val request = Request.Builder()
                    .url(base.newBuilder().addPathSegments("v1/pc/previews/$id").build())
                    .header("Authorization", "Bearer $token")
                    .build()
                try {
                    http.newCall(request).execute().use { res ->
                        when {
                            !res.isSuccessful -> ApiResult.Failure(res.code, null)
                            res.body.source().request(MAX_PREVIEW_BYTES + 1) -> ApiResult.Failure(413, null)
                            else -> ApiResult.Ok(res.body.bytes())
                        }
                    }
                } catch (e: IOException) {
                    ApiResult.NetworkError(e)
                }
            }
        }
    }

    // 서버는 값이 없는 칸을 「안 바꿈」으로 읽으므로 null 은 싣지 않는다.
    private suspend fun patch(id: String, body: PcPatch) =
        call("PATCH", "v1/pcs/$id", OMIT_NULLS.encodeToString(PcPatch.serializer(), body)) { }

    private fun <T> decode(s: KSerializer<T>, text: String): T = WireJson.decodeFromString(s, text)

    private suspend fun <T> call(method: String, path: String, json: String?, parse: (String) -> T): ApiResult<T> =
        sessions.authorized { token ->
            withContext(Dispatchers.IO) {
                val request = Request.Builder()
                    .url(base.newBuilder().addPathSegments(path).build())
                    .header("Authorization", "Bearer $token")
                    .method(method, json?.toRequestBody(jsonType))
                    .build()
                try {
                    http.newCall(request).execute().use { res ->
                        val text = res.body.string()
                        if (res.isSuccessful) {
                            ApiResult.Ok(parse(text))
                        } else {
                            ApiResult.Failure(res.code, runCatching { WireJson.decodeFromString<ErrorEnvelope>(text).error }.getOrNull())
                        }
                    }
                } catch (e: IOException) {
                    ApiResult.NetworkError(e)
                } catch (e: SerializationException) {
                    ApiResult.NetworkError(e)
                }
            }
        }

    private companion object {
        val OMIT_NULLS = kotlinx.serialization.json.Json { explicitNulls = false }
    }
}
