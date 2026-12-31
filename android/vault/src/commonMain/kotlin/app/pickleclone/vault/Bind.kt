package app.pickleclone.vault

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.addJsonArray
import kotlinx.serialization.json.buildJsonArray

/** `sign_pk` 의 개인 키로 서명하는 바이트. 서버(`@pickle/vault` 의 `bind.ts`)와 같은 벡터를 본다. */
object Bind {
    /** 로그인·비밀 정보의 `bind`. `recordIds` 는 값 기록, 있으면 2단계 키 기록을 뒤에. */
    fun item(keys: AccountKeys, userId: String, recordIds: List<String>, sites: List<String>, allowPlain: Boolean): String =
        sign(keys, itemBytes(userId, recordIds, sites, allowPlain))

    /** 카드 넣는 곳 확인. `chain` 은 카드에 보이는 호스트 문자열 그대로. */
    fun cardSite(keys: AccountKeys, userId: String, recordId: String, chain: List<String>): String =
        sign(keys, cardSiteBytes(userId, recordId, chain))

    /** 저장한 로그인을 같은 서비스의 다른 사이트에 넣는 확인(21 §9). */
    fun itemSite(keys: AccountKeys, userId: String, recordId: String, chain: List<String>): String =
        sign(keys, placeBytes("pickle.vault.v1.item-site", userId, recordId, chain))

    /** `POST /v1/vault/key` 의 `proof`. */
    fun keyProof(keys: AccountKeys, userId: String, challenge: String): String =
        sign(keys, keyProofBytes(userId, challenge, keys.signPk, keys.logPk))

    internal fun itemBytes(userId: String, recordIds: List<String>, sites: List<String>, allowPlain: Boolean): ByteArray =
        utf8("pickle.vault.v1.item\n") + jsonBytes(buildJsonArray {
            add(userId)
            addJsonArray { recordIds.forEach { add(it) } }
            addJsonArray { sites.forEach { add(it) } }
            add(JsonPrimitive(allowPlain))
        })

    internal fun cardSiteBytes(userId: String, recordId: String, chain: List<String>): ByteArray =
        placeBytes("pickle.vault.v1.card-site", userId, recordId, chain)

    internal fun placeBytes(domain: String, userId: String, recordId: String, chain: List<String>): ByteArray = jsonBytes(
        JsonArray(listOf(JsonPrimitive(domain), JsonPrimitive(userId), JsonPrimitive(recordId), JsonArray(chain.map(::JsonPrimitive)))),
    )

    internal fun keyProofBytes(userId: String, challenge: String, signPk: String, logPk: String): ByteArray =
        utf8("pickle.vault.v1.register\n") +
            jsonBytes(JsonArray(listOf(userId, challenge, signPk, logPk).map(::JsonPrimitive)))

    private fun sign(keys: AccountKeys, message: ByteArray): String = B64u.encode(keys.sign("", message))
}
