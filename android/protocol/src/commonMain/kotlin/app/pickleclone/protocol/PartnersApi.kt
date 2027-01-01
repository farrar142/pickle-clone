package app.pickleclone.protocol

import kotlinx.serialization.Serializable

// 타입은 서버의 `packages/protocol/src/partners.ts` 를 따른다(명세 21 §16.11).

/** [method] 는 `adapter`·`browser`·`mcp`. 계약 설정으로 켠 서비스는 [name] 이 없을 수 있다. */
@Serializable
data class Partner(val id: String, val name: String? = null, val kind: String, val method: String, val url: String? = null, val description: String? = null)

@Serializable
data class Partners(val partners: List<Partner> = emptyList())

suspend fun PickleApi.partners(accessToken: String): ApiResult<Partners> =
    get("v1/partners", accessToken) { WireJson.decodeFromString<Partners>(it) }
