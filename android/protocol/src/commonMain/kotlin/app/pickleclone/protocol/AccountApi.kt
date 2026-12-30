package app.pickleclone.protocol

import io.ktor.http.HttpMethod
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

/** 계정의 값 바꾸기(명세 16 §6). null 인 칸은 그대로 둔다. */
@Serializable
data class AccountPatch(
    val name: String? = null,
    val pickleName: String? = null,
    val pickleId: String? = null,
    val birthDate: String? = null,
    val country: String? = null,
)

/** 바꾼 뒤의 값. */
@Serializable
data class AccountSaved(
    val name: String? = null,
    val birthDate: String? = null,
    val country: String? = null,
    val birthLocked: Boolean = false,
    val pickleName: String? = null,
    val pickleId: String? = null,
)

suspend fun PickleApi.saveAccount(accessToken: String, patch: AccountPatch): ApiResult<AccountSaved> =
    patch("v1/me", WireJson.encodeToString(patch), accessToken) { WireJson.decodeFromString<AccountSaved>(it) }

/** 지우기 전에 보이는 것(명세 16 §7). [pickleName] 이 null 이면 가입 중이라 확인 창만 띄운다. */
@Serializable
data class AccountDeletionPreview(
    val pickleName: String? = null,
    val tasks: Int = 0,
    val schedules: Int = 0,
    val calls: Int = 0,
    val connections: List<String> = emptyList(),
)

@Serializable
private data class DeleteAccountRequest(val pickleName: String? = null)

suspend fun PickleApi.accountDeletion(accessToken: String): ApiResult<AccountDeletionPreview> =
    get("v1/me/deletion", accessToken) { WireJson.decodeFromString<AccountDeletionPreview>(it) }

suspend fun PickleApi.deleteAccount(accessToken: String, pickleName: String?): ApiResult<Unit> =
    call(HttpMethod.Delete, endpoint("v1/me"), accessToken, WireJson.encodeToString(DeleteAccountRequest(pickleName))) { }
