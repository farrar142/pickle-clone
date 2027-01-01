package app.pickleclone.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

// 타입은 서버의 `packages/protocol/src/diary.ts` 를 따른다(명세 21 §16.20).

/** [fromDate]·[toDate] 는 `yyyy-MM-dd`. */
@Serializable
data class Diary(val id: String, val title: String, val body: String, val fromDate: String, val toDate: String)

const val DIARY_TITLE_MAX = 40
const val DIARY_BODY_MAX = 1000

@Serializable
private data class DiariesResponse(val diaries: List<Diary>)

suspend fun PickleApi.diaries(accessToken: String): ApiResult<List<Diary>> =
    get("v1/diaries", accessToken) { WireJson.decodeFromString<DiariesResponse>(it).diaries }

suspend fun PickleApi.editDiary(accessToken: String, id: String, title: String, body: String): ApiResult<Unit> {
    val json = buildJsonObject {
        put("title", title)
        put("body", body)
    }
    return patch("v1/diaries/$id", json.toString(), accessToken) { }
}

suspend fun PickleApi.deleteDiary(accessToken: String, id: String): ApiResult<Unit> =
    delete("v1/diaries/$id", accessToken) { }
