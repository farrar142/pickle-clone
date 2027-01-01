package app.pickleclone.protocol

import io.ktor.client.HttpClient
import io.ktor.client.request.url
import io.ktor.http.HttpMethod
import io.ktor.http.URLBuilder
import io.ktor.http.Url
import io.ktor.http.appendPathSegments
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** `label` 은 `mobile`·`work`·`home`. */
@Serializable
data class PhonebookNumber(val number: String, val label: String = "mobile")

/** 번호 연락처의 한 사람(명세 15 §6). `source` 는 `device`·`manual`. */
@Serializable
data class PhonebookEntry(
    val id: String,
    val name: String,
    val numbers: List<PhonebookNumber>,
    val alias: String? = null,
    val source: String = "manual",
) {
    val manual: Boolean get() = source == "manual"
}

/** 연락처를 불러온 기기. */
@Serializable
data class SyncedDevice(val deviceId: String, val model: String? = null, val count: Int = 0, val syncedAt: String? = null, val current: Boolean = false)

@Serializable
data class Phonebook(val account: String = "", val devices: List<SyncedDevice> = emptyList(), val items: List<PhonebookEntry> = emptyList(), val peerShare: String? = null) {
    val thisDevice: SyncedDevice? get() = devices.firstOrNull { it.current }
}

/** 휴대폰에서 읽은 한 사람. 이름과 번호만 읽는다. */
data class DeviceContact(val id: String, val name: String, val numbers: List<PhonebookNumber>)

@Serializable
private data class SyncStarted(val syncId: String)

@Serializable
private data class ChunkTaken(val capped: Boolean = false)

@Serializable
private data class Entries(val items: List<PhonebookEntry>)

interface PhonebookService {
    /** 서버가 번호 연락처를 켜지 않았으면 404. */
    suspend fun list(): ApiResult<Phonebook>
    suspend fun entries(ids: List<String>): ApiResult<List<PhonebookEntry>>
    suspend fun startSync(total: Int, partial: Boolean): ApiResult<String>

    /** 답은 10,000명을 넘어 더 받지 않는가. */
    suspend fun sendChunk(syncId: String, index: Int, region: String?, contacts: List<DeviceContact>): ApiResult<Boolean>
    suspend fun endSync(syncId: String): ApiResult<Unit>
    suspend fun disconnect(deviceId: String): ApiResult<Unit>
    suspend fun create(name: String, number: String): ApiResult<Unit>

    /** 직접 추가한 사람만 고친다. [numbers] 가 null 이면 번호를 두고 이름만 바꾼다. */
    suspend fun update(id: String, name: String, numbers: List<PhonebookNumber>?): ApiResult<Unit>
    suspend fun delete(id: String): ApiResult<Unit>
}

class PhonebookApi(
    baseUrl: String,
    private val sessions: SessionManager,
    private val http: HttpClient = pickleHttpClient(),
) : PhonebookService {
    private val base = Url(baseUrl)

    override suspend fun list() = call("GET", "v1/phonebook") { WireJson.decodeFromString(Phonebook.serializer(), it) }

    override suspend fun entries(ids: List<String>) =
        call("GET", "v1/phonebook/entries", query = "ids" to ids.joinToString(",")) { WireJson.decodeFromString(Entries.serializer(), it).items }

    override suspend fun startSync(total: Int, partial: Boolean) =
        call("POST", "v1/phonebook/syncs", json { put("total", total); put("partial", partial) }) { WireJson.decodeFromString(SyncStarted.serializer(), it).syncId }

    override suspend fun sendChunk(syncId: String, index: Int, region: String?, contacts: List<DeviceContact>) =
        call(
            "PUT", "v1/phonebook/syncs/$syncId/chunks/$index",
            json {
                region?.let { put("region", it) }
                putJsonArray("contacts") {
                    contacts.forEach { c ->
                        addJsonObject {
                            put("id", c.id)
                            put("name", c.name)
                            numbers(c.numbers)
                        }
                    }
                }
            },
        ) { WireJson.decodeFromString(ChunkTaken.serializer(), it).capped }

    override suspend fun endSync(syncId: String) = call("POST", "v1/phonebook/syncs/$syncId/end", json {}) { }

    override suspend fun disconnect(deviceId: String) = call("DELETE", "v1/phonebook", query = "deviceId" to deviceId) { }

    override suspend fun create(name: String, number: String) =
        call("POST", "v1/phonebook/entries", json { put("name", name); numbers(listOf(PhonebookNumber(number))) }) { }

    override suspend fun update(id: String, name: String, numbers: List<PhonebookNumber>?) =
        call("PATCH", "v1/phonebook/entries/$id", json { put("name", name); numbers?.let { numbers(it) } }) { }

    override suspend fun delete(id: String) = call("DELETE", "v1/phonebook/entries/$id") { }

    private fun json(build: JsonObjectBuilder.() -> Unit): JsonObject = buildJsonObject(build)

    private fun JsonObjectBuilder.numbers(numbers: List<PhonebookNumber>) {
        putJsonArray("numbers") {
            numbers.forEach { n -> addJsonObject { put("number", n.number); put("label", n.label) } }
        }
    }

    private suspend fun <T> call(method: String, path: String, json: JsonObject? = null, query: Pair<String, String>? = null, parse: (String) -> T): ApiResult<T> =
        sessions.authorized { token ->
            try {
                http.apiRequest({
                    this.method = HttpMethod.parse(method)
                    url(URLBuilder(base).apply { appendPathSegments(path.split('/')); query?.let { parameters.append(it.first, it.second) } }.build())
                    bearer(token)
                    json?.let { jsonBody(it.toString()) }
                }) { it.toResult(parse) }
            } catch (e: IllegalArgumentException) {
                ApiResult.NetworkError(e) // 읽지 못하는 값
            }
        }
}
