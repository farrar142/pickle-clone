package app.pickleclone.protocol

import kotlinx.serialization.Serializable

// 타입은 서버의 `packages/protocol/src/connectCatalog.ts` 를 따른다(명세 25 §3).

/** 같은 서비스인 내 연결 하나. [kind] 는 `account`·`mcp`·`login`, [id] 는 그 연결의 것이다. */
@Serializable
data class ConnectCatalogLink(val kind: String, val id: String)

/** [category] 는 `travel`·`food`·`shopping`·`finance`·`living`·`health`·`culture`·`work`, [icon] 은 그림 내용의 해시, [connectable] 은 아직 연결하지 않은 운영자 MCP 서버의 id. */
@Serializable
data class ConnectCatalogService(
    val id: String,
    val category: String,
    val name: String,
    val tagline: String,
    val icon: String? = null,
    val provider: String? = null,
    val domain: String? = null,
    val builtin: String? = null,
    val linked: List<ConnectCatalogLink> = emptyList(),
    val connectable: String? = null,
)

/** 줄의 차례가 보이는 차례다. */
@Serializable
data class ConnectCatalog(val services: List<ConnectCatalogService> = emptyList())

suspend fun PickleApi.connectCatalog(accessToken: String): ApiResult<ConnectCatalog> =
    get("v1/connect-catalog", accessToken) { WireJson.decodeFromString<ConnectCatalog>(it) }

suspend fun PickleApi.connectCatalogIcon(accessToken: String, serviceId: String): ApiResult<ByteArray> =
    getBytes("v1/connect-catalog/$serviceId/icon", accessToken)
