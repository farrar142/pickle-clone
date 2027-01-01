package app.pickleclone

import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.put
import app.pickleclone.protocol.StoredSession
import app.pickleclone.vault.BlockStore
import app.pickleclone.vault.B64u
import app.pickleclone.vault.LocalNodeVerifier
import app.pickleclone.vault.MasterKeyStore
import app.pickleclone.vault.MemoryPendingKeyStore
import app.pickleclone.vault.Vault
import app.pickleclone.vault.VaultApi
import app.pickleclone.crypto.randomBytes
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import org.bouncycastle.crypto.digests.SHA256Digest
import org.bouncycastle.crypto.generators.HKDFBytesGenerator
import org.bouncycastle.crypto.hpke.HPKE
import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.params.HKDFParameters
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import java.security.MessageDigest
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/** 기기 키 저장소의 가짜. [broken] 이면 저장하지 못한다. */
class FakeKeyStore : MasterKeyStore {
    val keys = java.util.concurrent.ConcurrentHashMap<String, ByteArray>()
    @Volatile var broken = false

    override fun load(userId: String): ByteArray? = keys[userId]?.copyOf()

    override fun save(userId: String, masterKey: ByteArray) {
        check(!broken) { "Keystore 를 쓸 수 없다" }
        keys[userId] = masterKey.copyOf()
    }

    override fun delete(userId: String) {
        keys.remove(userId)
    }

    override fun holdsOnlyOthers(userId: String): Boolean = !keys.containsKey(userId) && keys.isNotEmpty()
}

/** Block Store 의 가짜. [gate] 를 두면 열릴 때까지 읽기가 끝나지 않는다. */
class FakeBlockStore : BlockStore {
    val entries = java.util.concurrent.ConcurrentHashMap<String, ByteArray>()
    @Volatile var gate: java.util.concurrent.CountDownLatch? = null

    override fun get(key: String): ByteArray? {
        gate?.await(5, java.util.concurrent.TimeUnit.SECONDS)
        return entries[key]?.copyOf()
    }

    override fun put(key: String, bytes: ByteArray, cloud: Boolean) {
        entries[key] = bytes.copyOf()
    }

    override fun remove(key: String) {
        entries.remove(key)
    }

    override fun isEndToEndEncrypted() = true
}

fun verifies(publicKey: String, message: ByteArray, signature: String): Boolean {
    val signer = Ed25519Signer()
    signer.init(false, Ed25519PublicKeyParameters(B64u.decode(publicKey)!!, 0))
    signer.update(message, 0, message.size)
    return signer.verifySignature(B64u.decode(signature)!!)
}

private fun sha256(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes)

private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }

private fun parse(text: String): JsonObject = Json.parseToJsonElement(text).jsonObject

private fun JsonObject.str(key: String) = getValue(key).jsonPrimitive.content

private fun json(body: String, status: Int = 200) = MockResponse().setResponseCode(status).setHeader("content-type", "application/json").setBody(body)

/**
 * `/v1/vault` 아래를 흉내 내는 가짜 api 와 `local` 노드. 노드는 진짜처럼 명령을 풀고 답·목록에 서명한다.
 * 시험 값은 누가 봐도 가짜인 것만 쓴다.
 */
class FakeVault(private val fake: FakeServer) {
    private val signSeed = randomBytes(32)
    private val sealPrivate = X25519PrivateKeyParameters(randomBytes(32), 0)
    private val signPublic = B64u.encode(Ed25519PrivateKeyParameters(signSeed, 0).generatePublicKey().encoded)

    @Volatile var signPk: String? = null
    @Volatile var logPk: String? = null
    @Volatile var items = "[]"

    /** 키의 「가져간 기기」(JSON). */
    @Volatile var takenBy = "null"

    /** 노드가 받은 명령의 payload. */
    val commands = java.util.concurrent.CopyOnWriteArrayList<JsonObject>()

    /** 설정 기록의 이름들(접두어 없음, 최신부터). */
    val settings = java.util.concurrent.CopyOnWriteArrayList<String>()

    /** 사용 기록의 이름과 내용. 내용이 null 이면 서버가 잃은 것. */
    private val events = java.util.concurrent.CopyOnWriteArrayList<Pair<String, ByteArray?>>()

    @Volatile private var userKey: ByteArray? = null

    /** `VAULT_GATE_URL` 이 없는 배포처럼 모든 호출이 404 다. */
    @Volatile var disabled = false

    /** 목록 읽기를 거절한다. */
    @Volatile var listBroken = false
    /** 금고 목록을 못 받는다(네트워크가 끊긴 동안). */
    @Volatile var down = false
    /** 입력 카드의 답에 서버가 말하는 `request`. */
    @Volatile var answered = "answered"

    /** 다음 `set`·`off` 를 이만큼 `setting_changed` 로 거절한다. */
    @Volatile var changed = 0

    /** [changed] 로 거절할 때 부른다(그 사이에 다른 기기가 한 일). */
    @Volatile var onRefused: () -> Unit = {}

    /** 다음 「더하기」 요청을 받고 답 없이 끊는다. */
    @Volatile var dropAdd = false

    /** 다음 키 등록의 오류 코드. */
    @Volatile var keyError: String? = null

    val types: List<String> get() = commands.map { it.str("type") }

    init {
        fake.handler = ::handle
    }

    val keyStore = FakeKeyStore()
    val pending = MemoryPendingKeyStore()

    fun vault(h: Harness, keys: MasterKeyStore = keyStore, now: () -> Long = System::currentTimeMillis): Vault {
        h.store.save(StoredSession("access", "refresh", USER))
        return Vault(VaultApi(fake.baseUrl), h.sessions, keys, LocalNodeVerifier(), pending, now, Dispatchers.IO)
    }

    private fun nodeInfo(): String {
        val binding = buildJsonObject {
            put("v", 4)
            put("format", 1)
            put("env", "local")
            put("role", "call")
            put("log", buildJsonObject {
                put("name", "bucket")
                put("region", "local")
                put("account", "local")
                put("buckets", 1)
            })
            put("sign", signPublic)
            put("seal", B64u.encode(sealPrivate.generatePublicKey().encoded))
        }.toString()
        val document = buildJsonObject {
            put("v", 4)
            put("platform", "local")
            put("binding", B64u.encode(binding.toByteArray()))
        }.toString()
        return """{"v":4,"platform":"local","node":"$signPublic","release":"test","document":"${B64u.encode(document.toByteArray())}"}"""
    }

    private fun keyId() = hex(sha256(B64u.decode(signPk!!)!!).copyOf(8))

    private fun signed(context: String, body: String): String {
        val message = context.toByteArray() + body.toByteArray()
        val signer = Ed25519Signer()
        signer.init(true, Ed25519PrivateKeyParameters(signSeed, 0))
        signer.update(message, 0, message.size)
        return """{"body":"${B64u.encode(body.toByteArray())}","sig":"${B64u.encode(signer.generateSignature())}"}"""
    }

    /** 외부 간편결제. null 이면 서버에 구현이 없다. */
    var walletName: String? = null
    private var walletConnected = false

    private fun wallet(request: RecordedRequest): MockResponse {
        val name = walletName ?: return json("""{"error":{"code":"wallet_unavailable"}}""", 404)
        if (request.method == "POST") {
            walletConnected = true
            return json("""{"url":null}""")
        }
        return json("""{"name":"$name","connected":$walletConnected}""")
    }

    private fun handle(request: RecordedRequest): MockResponse? {
        val path = request.path!!
        if (path.startsWith("/v1/wallet")) return wallet(request)
        if (!path.startsWith("/v1/vault")) return null
        if (disabled) return json("""{"error":{"code":"vault_unavailable"}}""", 404)
        val method = request.method
        val body by lazy { request.body.clone().readUtf8() }
        return when {
            method == "GET" && path == "/v1/vault" && down -> json("{}", 500)
            method == "GET" && path == "/v1/vault" -> {
                val key = signPk?.let { """{"keyId":"${keyId()}","signPk":"$it","logPk":"$logPk","createdAt":"t","takenBy":$takenBy}""" }
                json("""{"key":${key ?: "null"},"access":{"until":null},"items":$items,"nodes":[${nodeInfo()}]}""")
            }
            path == "/v1/vault/key/challenge" -> json("""{"challenge":"fake-challenge"}""")
            path == "/v1/vault/key" -> {
                keyError?.let { keyError = null; return json("""{"error":{"code":"$it"}}""", 403) }
                val sent = parse(body)
                signPk = sent.str("signPk")
                logPk = sent.str("logPk")
                settings.clear()
                items = "[]"
                json("""{"keyId":"${keyId()}"}""")
            }
            path.endsWith("/challenge") -> json("""{"challenge":"node-challenge"}""")
            path.endsWith("/commands") -> command(parse(body).getValue("envelope").jsonObject)
            path == "/v1/vault/log/list" -> if (listBroken) json("{}", 500) else list(parse(body).getValue("request").jsonObject)
            path == "/v1/vault/log/records" -> records(parse(body).getValue("names").jsonArray.map { it.jsonPrimitive.content })
            method == "POST" && path == "/v1/vault/items" && dropAdd -> {
                dropAdd = false
                MockResponse().setSocketPolicy(okhttp3.mockwebserver.SocketPolicy.DISCONNECT_AFTER_REQUEST)
            }
            method == "PUT" || (method == "POST" && path == "/v1/vault/items") -> json("""{"id":"item-1"}""")
            method == "DELETE" -> {
                items = "[]"
                json("{}")
            }
            path.endsWith("/complete") -> json("""{"saved":true,"request":"$answered"}""")
            path.endsWith("/dismiss") -> json("{}")
            else -> null
        }
    }

    private fun command(envelope: JsonObject): MockResponse {
        val hpke = HPKE(HPKE.mode_base, HPKE.kem_X25519_SHA256, HPKE.kdf_HKDF_SHA256, HPKE.aead_CHACHA20_POLY1305)
        val pair = hpke.deserializePrivateKey(sealPrivate.encoded, sealPrivate.generatePublicKey().encoded)
        val context = hpke.setupBaseR(B64u.decode(envelope.str("enc"))!!, pair, "pickle.secure.v4.command".toByteArray())
        val opened = parse(context.open(signPublic.toByteArray(), B64u.decode(envelope.str("ct"))!!).decodeToString())
        val payload = parse(B64u.decode(opened.str("payload"))!!.decodeToString())
        commands += payload
        val type = payload.str("type")
        var code = "ok"
        if ((type == "set" || type == "off") && changed > 0) {
            changed--
            code = "setting_changed"
            onRefused()
        } else if (type == "set") {
            val seen = payload["seen"]
            val gen = if (seen == null || seen == JsonNull) payload.str("first_gen").toLong() else seen.jsonObject.str("gen").toLong() + 1
            record(B64u.decode(payload.str("user_key"))!!.also { userKey = it }, gen, "on", payload.str("days").toInt())
        } else if (type == "off") {
            val gen = settings.maxOfOrNull { it.split('.')[1].toLong() }?.plus(1) ?: payload.str("first_gen").toLong()
            userKey?.let { record(it, gen, "off", 0) }
        }
        val reply = buildJsonObject {
            put("v", 4)
            put("type", "reply")
            put("node", signPublic)
            put("command", type)
            put("ok", code == "ok")
            put("code", code)
            put("nonce", payload.str("nonce"))
            put("key_id", keyId())
            put("setting_read", true)
            put("setting", JsonNull)
            put("deadline_ms", 0)
            put("time_ms", NOW_MS)
        }.toString()
        return json("""{"reply":${signed("pickle.secure.v4.reply\n", reply)}}""")
    }

    /** 다른 기기에서 접근을 끈 것처럼 설정 기록을 남긴다. */
    fun off() {
        record(B64u.decode(commands.last().str("user_key"))!!, 1L shl 52, "off", 0)
    }

    /** 노드가 쓰는 것과 같은 모양의 설정 기록 이름을 남긴다. */
    fun record(userKey: ByteArray, gen: Long, state: String, days: Int) {
        settings.add(0, named(userKey, "s", "${9_999_999_999_999L - NOW_MS}.$gen.$state.$days.${B64u.encode(ByteArray(32))}"))
    }

    private fun named(userKey: ByteArray, family: String, front: String): String {
        val prefix = hex(sha256("pickle.secure.v4.log-prefix\n${keyId()}".toByteArray())).take(32)
        val hkdf = HKDFBytesGenerator(SHA256Digest())
        hkdf.init(HKDFParameters(userKey, ByteArray(0), "pickle.secure.v4.log-name".toByteArray()))
        val nameKey = ByteArray(32).also { hkdf.generateBytes(it, 0, it.size) }
        val mac = Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(nameKey, "HmacSHA256")) }
        return "$front.${B64u.encode(mac.doFinal("pickle.secure.v4.log-name\n$prefix/$family/$front".toByteArray()))}"
    }

    /** 노드가 쓰는 것과 같은 모양의 사용 기록을 남긴다. 접근을 켠 뒤에 부른다. [lost] 면 내용이 없다. */
    fun event(timeMs: Long, kind: String, event: String, lost: Boolean = false) {
        val hpke = HPKE(HPKE.mode_base, HPKE.kem_X25519_SHA256, HPKE.kdf_HKDF_SHA256, HPKE.aead_CHACHA20_POLY1305)
        val context = hpke.setupBaseS(hpke.deserializePublicKey(B64u.decode(logPk!!)!!), "pickle.secure.v4.log-body".toByteArray())
        val body = context.encapsulation + context.seal(ByteArray(0), """{"v":4,"events":[$event]}""".toByteArray())
        val name = named(userKey!!, "e", "${9_999_999_999_999L - timeMs}.$kind-1.${B64u.encode(sha256(body))}")
        events += name to body.takeUnless { lost }
    }

    private fun records(names: List<String>): MockResponse {
        val records = names.joinToString(",") { name ->
            val body = events.firstOrNull { it.first == name }?.second?.let { "\"${B64u.encode(it)}\"" } ?: "null"
            """{"name":"$name","body":$body}"""
        }
        return json("""{"records":[$records]}""")
    }

    private fun list(request: JsonObject): MockResponse {
        val asked = parse(B64u.decode(request.str("body"))!!.decodeToString())
        val statement = buildJsonObject {
            put("v", 4)
            put("type", "list")
            put("node", signPublic)
            put("nonce", asked.str("nonce"))
            put("key_id", keyId())
            put("family", asked.str("family"))
            put("after", asked.str("after"))
            put("until_ms", asked.str("until_ms").toLong())
            put("names", buildJsonArray { (if (asked.str("family") == "e") events.map { it.first }.sorted() else settings).forEach { add(it) } })
            put("complete", true)
            put("time_ms", NOW_MS)
        }.toString()
        return json("""{"statement":${signed("pickle.secure.v4.statement\n", statement)}}""")
    }

    /** 보낸 요청의 본문(JSON). */
    fun sent(method: String, path: String): List<JsonObject> =
        fake.requests.filter { it.method == method && it.path == path }.map { parse(it.body.clone().readUtf8()) }

    companion object {
        const val USER = "user-1"
        const val NOW_MS = 1_798_000_000_000L
    }
}
