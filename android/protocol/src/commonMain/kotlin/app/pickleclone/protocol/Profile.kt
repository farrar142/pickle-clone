package app.pickleclone.protocol

import io.ktor.client.request.setBody
import io.ktor.client.request.url
import io.ktor.http.ContentType
import io.ktor.http.HttpMethod
import io.ktor.http.content.ByteArrayContent
import kotlinx.io.buffered
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.io.readByteArray
import kotlinx.serialization.Serializable

/** 내 계정 프로필(명세 21 §16.7). 피클 프로필과는 다른 것이다. [version] 은 저장 충돌을 판정한다. */
@Serializable
data class AccountProfile(
    val name: String,
    val pronouns: String,
    val bio: String,
    val lightIntro: String,
    val hasPhoto: Boolean,
    val version: Int,
    val link: String,
)

/** 남의 프로필. */
@Serializable
data class UserProfile(
    val name: String,
    val pronouns: String,
    val bio: String,
    val lightIntro: String,
    val hasPhoto: Boolean,
    val following: Boolean,
    val self: Boolean,
)

@Serializable
data class ProfileEdit(val version: Int, val name: String, val pronouns: String, val bio: String, val lightIntro: String)

/** 프로필 링크(`/u/{공개 값}`). */
object ProfileLink {
    private const val PATH = "/u/"
    private val ID = Regex("[A-Za-z0-9_-]{12}")

    /** 우리 서버의 프로필 링크면 공개 값, 아니면 null. */
    fun parse(url: String?, serverBaseUrl: String): String? {
        if (url.isNullOrBlank()) return null
        val uri = parseUri(url.trim()) ?: return null
        val path = uri.path ?: return null
        if (uri.host != parseUri(serverBaseUrl)?.host || !path.startsWith(PATH)) return null
        return path.removePrefix(PATH).takeIf(ID::matches)
    }
}

private fun profileOf(text: String) = WireJson.decodeFromString<AccountProfile>(text)

suspend fun PickleApi.myProfile(token: String): ApiResult<AccountProfile> = get("v1/profile", token, ::profileOf)

suspend fun PickleApi.saveProfile(token: String, edit: ProfileEdit): ApiResult<AccountProfile> =
    put("v1/profile", WireJson.encodeToString(ProfileEdit.serializer(), edit), token, ::profileOf)

/** [path] 의 JPEG 를 프로필 사진으로 둔다. */
suspend fun PickleApi.putProfilePhoto(token: String, version: Int, path: String, mime: String): ApiResult<AccountProfile> {
    val bytes = SystemFileSystem.source(Path(path)).buffered().use { it.readByteArray() }
    return http.apiRequest({
        method = HttpMethod.Put
        url(endpoint("v1/profile/photo", query = mapOf("version" to version.toString())))
        bearer(token)
        setBody(ByteArrayContent(bytes, ContentType.parse(mime)))
    }) { it.toResult(::profileOf) }
}

suspend fun PickleApi.deleteProfilePhoto(token: String, version: Int): ApiResult<AccountProfile> =
    call(HttpMethod.Delete, endpoint("v1/profile/photo", query = mapOf("version" to version.toString())), token, parse = ::profileOf)

suspend fun PickleApi.myProfilePhoto(token: String): ApiResult<ByteArray> = getBytes("v1/profile/photo", token)

suspend fun PickleApi.userProfile(token: String, publicId: String): ApiResult<UserProfile> =
    get("v1/users/$publicId/profile", token) { WireJson.decodeFromString<UserProfile>(it) }

suspend fun PickleApi.userPhoto(token: String, publicId: String): ApiResult<ByteArray> = getBytes("v1/users/$publicId/photo", token)

suspend fun PickleApi.follow(token: String, publicId: String, follow: Boolean): ApiResult<Unit> =
    call(if (follow) HttpMethod.Put else HttpMethod.Delete, endpoint("v1/users/$publicId/follow"), token) { }

/** 소개 초안 카드의 「이 초안으로 바꾸기」·「버리기」. */
suspend fun PickleApi.answerProfileDraft(token: String, actionId: String, apply: Boolean, version: Int): ApiResult<Unit> =
    post("v1/profile/drafts/$actionId/${if (apply) "apply" else "discard"}", "{\"version\":$version}", token) { }
