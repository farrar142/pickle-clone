package app.pickleclone.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

// 타입은 서버의 `packages/protocol/src/look.ts` 를 따른다(명세 19 §2).

/** [kind] 는 `plain`·`shape`. 기본 모습은 값이 없다(null). */
@Serializable
data class PickleLook(val kind: String, val color: String, val shape: String? = null, val material: String? = null)

val LOOK_COLORS = listOf("green", "blue", "purple", "pink", "red", "orange", "yellow", "gray", "brown", "indigo", "teal", "olive", "sky", "mint", "beige", "lavender", "lightpink", "lightblue", "grass")
val LOOK_CONSONANTS = listOf("ㄱ", "ㄴ", "ㄷ", "ㄹ", "ㅁ", "ㅂ", "ㅅ", "ㅇ", "ㅈ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ")
val LOOK_FIGURES = listOf("round", "drop", "bean", "cloud", "star", "heart", "square", "flower")
val LOOK_MATERIALS = listOf("matte", "jelly", "knit", "dots", "clay", "metal", "fuzz", "wool", "balloon", "glow", "ice", "gem")

/** [look] 이 null 이면 기본 모습으로 되돌린다. */
suspend fun PickleApi.setPickleLook(accessToken: String, look: PickleLook?): ApiResult<Unit> {
    val body = buildJsonObject {
        if (look == null) {
            put("look", JsonNull)
        } else {
            put("look", buildJsonObject {
                put("kind", look.kind)
                put("color", look.color)
                look.shape?.let { put("shape", it) }
                look.material?.let { put("material", it) }
            })
        }
    }
    return put("v1/pickle/look", body.toString(), accessToken) { }
}
