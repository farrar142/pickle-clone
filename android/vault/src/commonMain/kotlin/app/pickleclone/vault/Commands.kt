package app.pickleclone.vault

import app.pickleclone.crypto.ed25519Verify
import app.pickleclone.crypto.randomBytes
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/** 노드에 봉인한 명령. `POST /v1/vault/nodes/{node}/commands` 의 `envelope`. */
@Serializable
data class CommandEnvelope(val v: Int, val node: String, val enc: String, val ct: String)

/** 기기가 서명하거나 노드가 서명한 본문(b64u). */
@Serializable
data class SignedMessage(val body: String, val sig: String)

/** 지금 설정. `set` 의 `seen` 과 답의 `setting`. */
data class Setting(val gen: Long, val on: Boolean, val days: Int) {
    internal fun toJson(): JsonObject = buildJsonObject {
        put("gen", gen)
        put("state", if (on) "on" else "off")
        put("days", days)
    }

    companion object {
        internal fun from(json: JsonObject): Setting? {
            val gen = json.long("gen")?.takeIf { it in 1..MAX_INTEGER } ?: return null
            val days = json.long("days") ?: return null
            return when (json.text("state")) {
                "on" -> Setting(gen, true, days.toInt()).takeIf { days in 1..30 }
                "off" -> Setting(gen, false, 0).takeIf { days == 0L }
                else -> null
            }
        }
    }
}

sealed interface Command {
    val type: String

    data object Renew : Command {
        override val type = "renew"
    }

    data class Set(val seen: Setting?, val days: Int, val firstGen: Long = newFirstGen()) : Command {
        override val type = "set"
    }

    data class Off(val firstGen: Long = newFirstGen()) : Command {
        override val type = "off"
    }

    /** 맡긴 값. `id` 는 16바이트의 b64u. */
    class Deposit(val id: String, val name: String, val sites: Sites, val value: String) : Command {
        override val type = "deposit"
        override fun toString(): String = "Deposit(id=$id, name=$name)"
    }

    companion object {
        /** 설정이 없는 키의 첫 세대: 1 이상 2^52 미만의 무작위 수. */
        fun newFirstGen(): Long {
            val bytes = randomBytes(7)
            var value = 0L
            for (byte in bytes) value = (value shl 8) or (byte.toLong() and 0xff)
            return (value and ((1L shl 52) - 1)).coerceAtLeast(1)
        }
    }
}

/** 노드가 서명한 답. */
data class Reply(
    val command: String,
    val ok: Boolean,
    val code: String,
    val nonce: String,
    val keyId: String,
    val settingRead: Boolean,
    val setting: Setting?,
    val deadlineMs: Long,
    val timeMs: Long,
)

/** 한 노드에 보낸 명령. [envelope] 를 보내고 돌아온 답은 [openReply] 로만 읽는다. */
class SentCommand internal constructor(
    val envelope: CommandEnvelope,
    private val type: String,
    private val nonce: String,
    private val keyId: String,
    private val node: VerifiedNode,
) {
    /** 확인한 노드의 서명이고, 이 명령의 nonce·종류·키의 답이어야 한다. */
    fun openReply(reply: SignedMessage): Reply {
        val body = openNodeSigned(node, "pickle.secure.v4.reply\n", reply)
        val json = parseJsonObject(body, INVALID)
        if (json.long("v") != 4L) fail(VaultCryptoException.UNSUPPORTED_VERSION)
        val setting = when (val stated = json["setting"]) {
            null, JsonNull -> null
            is JsonObject -> Setting.from(stated) ?: fail(INVALID)
            else -> fail(INVALID)
        }
        if (json.text("type") != "reply" || json.text("node") != node.id || json.text("command") != type ||
            json.text("nonce") != nonce || json.text("key_id") != keyId
        ) {
            fail(INVALID)
        }
        fun flag(key: String) = (json[key] as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toBooleanStrictOrNull() ?: fail(INVALID)
        return Reply(
            command = type,
            ok = flag("ok"),
            code = json.text("code") ?: fail(INVALID),
            nonce = nonce,
            keyId = keyId,
            settingRead = flag("setting_read"),
            setting = setting,
            deadlineMs = json.long("deadline_ms") ?: fail(INVALID),
            timeMs = json.long("time_ms") ?: fail(INVALID),
        )
    }
}

internal const val MAX_INTEGER = 9_007_199_254_740_991L
private const val INVALID = VaultCryptoException.INVALID_REQUEST

internal fun openNodeSigned(node: VerifiedNode, context: String, message: SignedMessage): ByteArray {
    val body = B64u.decode(message.body) ?: fail(INVALID)
    val signature = B64u.decode(message.sig) ?: fail(INVALID)
    if (!ed25519Verify(node.signPublic, utf8(context) + body, signature)) fail(VaultCryptoException.BAD_SIGNATURE)
    return body
}

object Commands {
    /**
     * 명령에 계정 키로 서명하고 [node] 에 봉인한다. `challenge` 는 그 노드가 방금 준 값이다.
     * `renew`·`set` 은 UK 를, `off` 는 이름 키를 싣는다. 그래서 [node] 는 [NodeVerifier] 를 지난 것만 받는다.
     */
    fun seal(
        keys: AccountKeys,
        node: VerifiedNode,
        userId: String,
        challenge: String,
        command: Command,
        nonce: ByteArray = randomBytes(16),
        seed: ByteArray = randomBytes(32),
    ): SentCommand {
        val payload = payload(keys, node.id, userId, challenge, command, nonce)
        val signed = signedBytes(keys, payload)
        try {
            val sealed = Hpke.seal(node.sealPublic, "pickle.secure.v4.command", utf8(node.id), signed, seed)
            val envelope = CommandEnvelope(4, node.id, B64u.encode(sealed.enc), B64u.encode(sealed.ct))
            return SentCommand(envelope, command.type, B64u.encode(nonce), keys.keyId, node)
        } finally {
            payload.fill(0)
            signed.fill(0)
        }
    }

    internal fun signedBytes(keys: AccountKeys, payload: ByteArray): ByteArray = jsonBytes(buildJsonObject {
        put("payload", B64u.encode(payload))
        put("sig", B64u.encode(keys.sign("pickle.secure.v4.command\n", payload)))
    })

    internal fun payload(
        keys: AccountKeys,
        node: String,
        userId: String,
        challenge: String,
        command: Command,
        nonce: ByteArray,
    ): ByteArray = jsonBytes(buildJsonObject {
        put("v", 4)
        put("type", command.type)
        put("user_id", userId)
        put("node", node)
        put("challenge", challenge)
        put("nonce", B64u.encode(nonce))
        put("sign_pk", keys.signPk)
        when (command) {
            Command.Renew -> delegation(keys)
            is Command.Set -> {
                require(command.days in 1..30) { "접근 유지 기간은 1~30일이다" }
                delegation(keys)
                put("seen", command.seen?.toJson() ?: JsonNull)
                put("days", command.days)
                put("first_gen", command.firstGen)
            }
            is Command.Off -> {
                put("log_pk", keys.logPk)
                put("name_key", B64u.encode(keys.nameKey()))
                put("first_gen", command.firstGen)
            }
            is Command.Deposit -> {
                require(
                    B64u.decode(command.id)?.size == 16 && VaultValues.isName(command.name) &&
                        VaultValues.isSites(command.sites) && VaultValues.isOneTimeValue(command.value),
                ) { "맡길 수 없는 값이다" }
                putJsonObject("one_time") {
                    put("id", command.id)
                    put("name", command.name)
                    put("sites", VaultValues.sitesJson(command.sites))
                    put("value", command.value)
                }
            }
        }
    })

    private fun JsonObjectBuilder.delegation(keys: AccountKeys) {
        put("log_pk", keys.logPk)
        put("user_key", B64u.encode(keys.userKeyBytes()))
    }
}
