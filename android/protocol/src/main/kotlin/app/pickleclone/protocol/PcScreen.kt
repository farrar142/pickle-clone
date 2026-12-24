package app.pickleclone.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import java.util.Base64

/*
 * 화면 조작(명세 10)의 카드 값과 서명 글. `server/packages/pc-protocol/src/screen.ts` 와 같은 바이트를 내야 하며
 * `schema/fixtures/pc/vectors.json` 의 `screen` 으로 맞춰 본다. 카드는 서명하는 값으로만 그린다.
 */

sealed interface ScreenCard

/** 프로그램 신원. 창 제목과 화면의 이름은 넣지 않는다. */
sealed interface AppIdentity {
    data class Package(val family: String) : AppIdentity
    data class Signed(val signer: String, val path: String) : AppIdentity
    data class Unsigned(val path: String, val sha256: String) : AppIdentity
}

/** 프로그램 허락 카드. [publisher] 는 서명이 없으면, [location] 은 꾸러미 앱이면 빈 글. */
data class AppGrantCard(val app: AppIdentity, val name: String, val publisher: String, val location: String) : ScreenCard

data class ScreenField(val name: String, val value: String)

/** 누를 곳을 표시한 창 그림. [rect] 는 그림의 픽셀 [x, y, 너비, 높이]. */
data class ScreenPreview(val id: String, val sha256: String, val rect: List<Long>)

/** 보내기·결제·지우기 직전 카드. [target] 은 모르면 빈 글. */
data class ScreenActCard(
    val appId: String,
    val program: String,
    val windowTitle: String,
    val target: String,
    val fields: List<ScreenField>,
    val selected: List<String>,
    val typed: String,
    val preview: ScreenPreview? = null,
) : ScreenCard

data class AppGrantStatement(val pcId: String, val card: AppGrantCard, val nonce: String, val expiresAt: Long)

data class ScreenActStatement(
    val pcId: String,
    val taskId: String,
    val seq: Long,
    val tool: String,
    val inputHash: String,
    val reasons: List<String>,
    val card: ScreenActCard,
    val nonce: String,
    val expiresAt: Long,
)

private fun JsonObject.string(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

/** 카드 상태의 `pc.screen`. 모르는 종류이거나 꼴이 다르면 null(허락할 수 없다). */
fun parseScreenCard(raw: JsonObject): ScreenCard? = when (raw.string("kind")) {
    "app-grant" -> parseGrant(raw)
    "screen-act" -> parseAct(raw)
    else -> null
}

private fun parseGrant(o: JsonObject): AppGrantCard? {
    val app = o["app"] as? JsonObject ?: return null
    val identity = when (app.string("kind")) {
        "package" -> AppIdentity.Package(app.string("family") ?: return null)
        "signed" -> AppIdentity.Signed(app.string("signer") ?: return null, app.string("path") ?: return null)
        "file" -> AppIdentity.Unsigned(app.string("path") ?: return null, app.string("sha256") ?: return null)
        else -> return null
    }
    return AppGrantCard(identity, o.string("name") ?: return null, o.string("publisher") ?: return null, o.string("location") ?: return null)
}

private fun parseAct(o: JsonObject): ScreenActCard? {
    val fields = (o["fields"] as? JsonArray ?: return null).map {
        val f = it as? JsonObject ?: return null
        ScreenField(f.string("name") ?: return null, f.string("value") ?: return null)
    }
    val selected = (o["selected"] as? JsonArray ?: return null).map {
        (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content ?: return null
    }
    val preview = o["preview"]?.takeIf { it !is JsonNull }?.let { raw ->
        val p = raw as? JsonObject ?: return null
        val rect = (p["rect"] as? JsonArray)?.takeIf { it.size == 4 }?.map { (it as? JsonPrimitive)?.takeIf { n -> !n.isString }?.content?.toLongOrNull() ?: return null }
        ScreenPreview(p.string("id") ?: return null, p.string("sha256") ?: return null, rect ?: return null)
    }
    return ScreenActCard(
        appId = o.string("appId") ?: return null,
        program = o.string("program") ?: return null,
        windowTitle = o.string("windowTitle") ?: return null,
        target = o.string("target") ?: return null,
        fields = fields,
        selected = selected,
        typed = o.string("typed") ?: return null,
        preview = preview,
    )
}

private fun texts(values: List<String>) = JsonArray(values.map(::JsonPrimitive))

private fun identityJson(app: AppIdentity) = texts(
    when (app) {
        is AppIdentity.Package -> listOf("package", app.family)
        is AppIdentity.Signed -> listOf("signed", app.signer, app.path)
        is AppIdentity.Unsigned -> listOf("file", app.path, app.sha256)
    },
)

fun appGrantMessage(s: AppGrantStatement): String =
    message("app-grant", s.pcId, identityJson(s.card.app), s.card.name, s.card.publisher, s.card.location, s.nonce, s.expiresAt)

/** 그림의 `id` 는 담지 않는다: 보인 그림은 해시가 정한다. */
fun screenActMessage(s: ScreenActStatement): String = with(s.card) {
    message(
        "screen-act",
        s.pcId, s.taskId, s.seq, s.tool, s.inputHash, texts(s.reasons), appId, program, windowTitle, target,
        JsonArray(fields.map { texts(listOf(it.name, it.value)) }), texts(selected), typed,
        preview?.let { p -> JsonArray(listOf(JsonPrimitive(p.sha256)) + p.rect.map(::JsonPrimitive)) },
        s.nonce, s.expiresAt,
    )
}

/** 거두기의 답은 PC 가 서명한다. [nonce] 는 앱이 만든 것. */
fun appRevokeMessage(pcId: String, appId: String, nonce: String): String = message("app-revoke", pcId, appId, nonce)

/** PC 의 Ed25519 서명(SPKI DER 의 base64url 열쇠)을 확인한다. */
fun verifiedByPc(publicKey: String, text: String, signature: String): Boolean = runCatching {
    val der = Base64.getUrlDecoder().decode(publicKey)
    // Ed25519 SPKI 는 12바이트 머리와 32바이트 열쇠다.
    require(der.size == 44)
    val signer = Ed25519Signer()
    signer.init(false, Ed25519PublicKeyParameters(der, 12))
    val bytes = text.toByteArray()
    signer.update(bytes, 0, bytes.size)
    signer.verifySignature(Base64.getUrlDecoder().decode(signature))
}.getOrDefault(false)

/** 다루는 프로그램 하나. */
@Serializable
data class PcApp(val appId: String, val name: String, val publisher: String = "", val location: String = "")

/** PC 가 꺼져 있으면 [online] 이 false 이고 목록은 비어 있다. */
@Serializable
data class PcAppList(val online: Boolean, val items: List<PcApp> = emptyList())

/** 거두기의 답. `revoked` 면 PC 의 [signature] 가 온다. */
@Serializable
data class PcRevokeReply(val status: String, val signature: String? = null)

/** 끄기의 결과. [Unverified] 는 PC 의 서명을 확인하지 못해 「껐다」고 말할 수 없는 것. */
enum class PcRevoke { Revoked, Pending, Unverified, Failed }
