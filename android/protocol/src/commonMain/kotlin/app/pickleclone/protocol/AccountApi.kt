package app.pickleclone.protocol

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
