package app.pickleclone.vault

import app.pickleclone.crypto.sha256
import kotlin.io.encoding.Base64
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/*
 * 봉인 실행 환경(nitro) 노드의 확인. 업스트림 `secure-program` 의 `verify.js` 와 같은 조건을 같은 순서로 본다
 * (attestation → proof → operator_signature → placement). 시계를 읽지 않고 요청을 보내지 않는다.
 */

/** 조건 이름을 담은 확인 실패. [condition] 은 비밀이 아니다. */
class NodeUnverified(val condition: String, val check: Int = 0) : RuntimeException(condition)

data class LogStore(val name: String, val region: String, val account: String, val buckets: Long)

/** 앱 빌드가 정하는 확인의 출발점. 서버 응답으로 바뀌지 않는다. */
class NodeTrust internal constructor(
    internal val env: String,
    internal val log: LogStore,
    internal val format: Long,
    /** 공개 장부의 릴리스 진술이 쓰는 `predicateType`. */
    internal val statementType: String,
    internal val nitroRoots: List<Certificate>,
    internal val authorities: List<Pair<Certificate, Certificate>>,
    internal val logs: List<TransparencyLog>,
    internal val repository: String,
    internal val repositoryId: String,
    internal val ownerId: String,
    internal val operatorKeys: Map<String, EcKey>,
) {
    internal class TransparencyLog(val id: String, val hint: ByteArray, val key: EcKey)

    companion object {
        /**
         * 업스트림 `protocol/trust/trust.json` 의 값을 파일 이름 대신 내용으로 담고 `env`·`log`·`format`·`statement_type` 을 더한 JSON.
         * 인증서는 DER 의 base64url, 공개 키는 장부는 SPKI, 승인 키는 점의 base64url 이다. 꼴이 다르면 [VaultCryptoException].
         */
        fun parse(json: String): NodeTrust {
            val root = parseJsonObject(utf8(json), INVALID)
            fun bytes(element: JsonElement?): ByteArray = (element as? JsonPrimitive)?.takeIf { it.isString }?.let { B64u.decode(it.content) } ?: fail(INVALID)
            fun certificate(element: JsonElement?) = readCertificate(bytes(element)) ?: fail(INVALID)
            fun list(key: String): List<JsonElement> = (root[key] as? JsonArray)?.takeIf { it.isNotEmpty() } ?: fail(INVALID)
            val repository = root["repository"] as? JsonObject ?: fail(INVALID)
            return NodeTrust(
                env = root.text("env")?.takeIf { it in ENVS } ?: fail(INVALID),
                log = logStore(root["log"]) ?: fail(INVALID),
                format = root.long("format") ?: fail(INVALID),
                statementType = root.text("statement_type") ?: fail(INVALID),
                nitroRoots = list("nitro_roots").map(::certificate),
                authorities = list("certificate_authorities").map {
                    val authority = it as? JsonObject ?: fail(INVALID)
                    certificate(authority["root"]) to certificate(authority["intermediate"])
                },
                logs = list("transparency_logs").map {
                    val spki = bytes(it)
                    val id = sha256(spki)
                    TransparencyLog(hex(id), id.copyOf(4), EcKey.ofSpki(spki) ?: fail(INVALID))
                },
                repository = repository.text("address") ?: fail(INVALID),
                repositoryId = repository.text("id") ?: fail(INVALID),
                ownerId = repository.text("owner_id") ?: fail(INVALID),
                operatorKeys = list("operator_keys").associate {
                    val item = it as? JsonObject ?: fail(INVALID)
                    (item.text("key") ?: fail(INVALID)) to (EcKey.ofPoint(bytes(item["public"])) ?: fail(INVALID))
                },
            )
        }

        private const val INVALID = VaultCryptoException.INVALID_REQUEST
        private val ENVS = setOf("prod", "dev", "alpha")
    }
}

private val LOG_NAME = Regex("[a-z0-9][a-z0-9-]{1,56}[a-z0-9]")
private val REGION = Regex("[a-z]{2}(-[a-z]+)+-[0-9]{1,2}")
private val ACCOUNT = Regex("[0-9]{12}")

private fun logStore(element: JsonElement?): LogStore? {
    val value = element as? JsonObject ?: return null
    val name = value.text("name")?.takeIf(LOG_NAME::matches) ?: return null
    val region = value.text("region")?.takeIf(REGION::matches) ?: return null
    val account = value.text("account")?.takeIf(ACCOUNT::matches) ?: return null
    val buckets = value.long("buckets")?.takeIf { it in 1L..10_000L } ?: return null
    return LogStore(name, region, account, buckets)
}

// ---- 증명 문서 ----

private class Binding(val sign: ByteArray, val seal: ByteArray, val env: String, val log: LogStore?, val format: Long?)

private class Attested(val pcrs: List<String>, val binding: Binding)

private fun unverified(condition: String, check: Int = 0): Nothing = throw NodeUnverified(condition, check)

private fun readBinding(bytes: ByteArray): Binding {
    val binding = (if (bytes.size <= 512) jsonOfBytes(bytes) else null) as? JsonObject ?: unverified("attestation")
    if (binding.long("v") != 4L) unverified("attestation")
    val sign = binding.text("sign")?.let(B64u::decode)?.takeIf { it.size == 32 } ?: unverified("attestation")
    val seal = binding.text("seal")?.let(B64u::decode)?.takeIf { it.size == 32 } ?: unverified("attestation")
    val env = binding.text("env")?.takeIf { it in setOf("prod", "dev", "alpha") } ?: unverified("attestation")
    if (binding.text("role") !in setOf("call", "reserve")) unverified("attestation")
    val log = logStore(binding["log"]) ?: unverified("attestation")
    val format = binding.long("format") ?: unverified("attestation")
    return Binding(sign, seal, env, log, format)
}

private fun verifyAttestation(document: ByteArray, trust: NodeTrust): Attested {
    val cose = cborDecode(document) as? List<*>
    if (cose == null || cose.size != 4 || cose[1] !is Map<*, *>) unverified("attestation")
    val protected = cose[0] as? ByteArray ?: unverified("attestation")
    val payload = cose[2] as? ByteArray ?: unverified("attestation")
    val signature = cose[3] as? ByteArray ?: unverified("attestation")
    val header = cborDecode(protected) as? Map<*, *>
    // ES384.
    if (header == null || header.size != 1 || header[1L] != -35L || signature.size != 96) unverified("attestation")
    val fields = cborDecode(payload) as? Map<*, *> ?: unverified("attestation")
    val timestamp = fields["timestamp"] as? Long
    val pcrs = fields["pcrs"] as? Map<*, *>
    val leafDer = fields["certificate"] as? ByteArray
    val bundle = (fields["cabundle"] as? List<*>)?.map { it as? ByteArray ?: unverified("attestation") }
    val userData = fields["user_data"] as? ByteArray
    if (fields["module_id"] !is String || fields["digest"] != "SHA384" || timestamp == null || timestamp < 0 ||
        pcrs == null || leafDer == null || bundle.isNullOrEmpty() || userData == null
    ) unverified("attestation")
    val measurement = (0L..2L).map { index ->
        val value = pcrs[index] as? ByteArray
        // 디버그 모드의 실행 환경은 측정값이 모두 0 이다.
        if (value == null || value.size != 48 || value.all { it == 0.toByte() }) unverified("attestation")
        hex(value)
    }
    val leaf = readCertificate(leafDer) ?: unverified("attestation")
    // 묶음의 첫 장은 뿌리라 읽지 않는다. 뿌리는 빌드가 가진 것만 쓴다.
    val intermediates = bundle.drop(1).map { readCertificate(it) ?: unverified("attestation") }
    if (!chainsToAnchor(leaf, intermediates, trust.nitroRoots, timestamp / 1000)) unverified("attestation")
    val key = EcKey.ofSpki(leaf.spki)
    if (key == null || !key.isP384 || !key.verifyRaw(384, coseSignedBytes(protected, payload), signature)) unverified("attestation")
    return Attested(measurement, readBinding(userData))
}

// ---- 공개 장부의 릴리스 기록 ----

internal class ReleaseStatement(
    val kind: String,
    val release: String,
    val gitCommit: String,
    val pcrs: List<String>,
    val version: Long?,
    val sha256: String?,
)

private const val PROOF_MAX_BYTES = 65_536
private const val PROOF_PATH_HASHES = 64
private const val PROOF_PAYLOAD_TYPE = "application/vnd.in-toto+json"
private const val TOKEN_ISSUER = "https://token.actions.githubusercontent.com"
private val NODE_TAG = Regex("v[0-9]+\\.[0-9]+\\.[0-9]+(-rc\\.[0-9]+)?")
private val DEFINITIONS_TAG = Regex("definitions-v[0-9]+")

private fun isHex(value: String?, length: Int): Boolean = value != null && value.length == length && value.all { it in '0'..'9' || it in 'a'..'f' }

internal fun readReleaseStatement(predicate: JsonElement?, kind: String): ReleaseStatement? {
    if (predicate !is JsonObject || predicate.text("kind") != kind) return null
    val release = predicate.text("release") ?: return null
    val commit = predicate.text("git_commit")?.takeIf { isHex(it, 40) } ?: return null
    if (kind == "node") {
        if (!NODE_TAG.matches(release)) return null
        val pcrs = listOf("pcr0", "pcr1", "pcr2").map { name ->
            predicate.text(name)?.takeIf { value -> isHex(value, 96) && value.any { it != '0' } } ?: return null
        }
        return ReleaseStatement(kind, release, commit, pcrs, null, null)
    }
    val digest = predicate.text("sha256")?.takeIf { isHex(it, 64) } ?: return null
    if (kind == "program") {
        val version = predicate.long("version")?.takeIf { it >= 1 } ?: return null
        return ReleaseStatement(kind, release, commit, emptyList(), version, digest).takeIf { release == "secure-program-v$version" }
    }
    return ReleaseStatement(kind, release, commit, emptyList(), null, digest).takeIf { kind == "definitions" && DEFINITIONS_TAG.matches(release) }
}

private fun preAuthentication(type: String, payload: ByteArray): ByteArray {
    val typeBytes = type.encodeToByteArray()
    return "DSSEv1 ${typeBytes.size} ".encodeToByteArray() + typeBytes + " ${payload.size} ".encodeToByteArray() + payload
}

/** RFC 6962 의 감사 경로가 이끄는 뿌리. 길이가 맞지 않으면 null. */
private fun auditRoot(leaf: ByteArray, index: Long, size: Long, path: List<ByteArray>): ByteArray? {
    if (index >= size) return null
    val inner = byteArrayOf(1)
    var node = index
    var last = size - 1
    var root = leaf
    for (sibling in path) {
        if (last == 0L) return null
        if (node % 2 == 1L || node == last) {
            root = sha256(inner + sibling + root)
            while (node % 2 == 0L && node != 0L) {
                node /= 2
                last /= 2
            }
        } else {
            root = sha256(inner + root + sibling)
        }
        node /= 2
        last /= 2
    }
    return root.takeIf { last == 0L }
}

private fun base64(text: String?): ByteArray? {
    if (text == null) return null
    val bytes = runCatching { Base64.decode(text) }.getOrNull() ?: return null
    return bytes.takeIf { Base64.encode(it) == text }
}

private fun checkpointSigned(envelope: String?, treeSize: Long, rootHash: ByteArray, log: NodeTrust.TransparencyLog): Boolean {
    val cut = envelope?.indexOf("\n\n") ?: return false
    if (cut < 0) return false
    val lines = envelope.substring(0, cut).split("\n")
    val stated = base64(lines.getOrNull(2))
    if (lines[0].isEmpty() || lines.getOrNull(1) != treeSize.toString() || stated == null || !stated.contentEquals(rootHash)) return false
    val note = (envelope.substring(0, cut) + "\n").encodeToByteArray()
    var signed = false
    for (line in envelope.substring(cut + 2).split("\n")) {
        val space = line.indexOf(' ', 2)
        val named = if (line.startsWith("— ") && space > 2) base64(line.substring(space + 1)) else null
        if (named == null || named.size <= 4 || !named.copyOf(4).contentEquals(log.hint)) continue
        if (!log.key.verify(256, note, named.copyOfRange(4, named.size))) return false
        signed = true
    }
    return signed
}

private fun JsonElement?.member(key: String): JsonElement? = (this as? JsonObject)?.get(key)

private fun JsonElement?.string(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content

/** 공개 장부가 글로 적는 수: 앞에 0 이 없는 1~16자리. */
private fun count(element: JsonElement?): Long? =
    element.string()?.takeIf { it.length in 1..16 && it.all { c -> c in '0'..'9' } && (it == "0" || it[0] != '0') }?.toLong()

private fun depthWithin(element: JsonElement, depth: Int): Boolean {
    val items: Collection<JsonElement> = when (element) {
        is JsonObject -> element.values
        is JsonArray -> element
        else -> return true
    }
    return depth < 32 && items.all { depthWithin(it, depth + 1) }
}

private fun pemCertificate(pem: String?): ByteArray? {
    val begin = "-----BEGIN CERTIFICATE-----"
    val end = "-----END CERTIFICATE-----"
    val text = pem?.trim() ?: return null
    if (text.length < begin.length + end.length || !text.startsWith(begin) || !text.endsWith(end)) return null
    return base64(text.substring(begin.length, text.length - end.length).filterNot { it.isWhitespace() })
}

/** 공개 장부의 릴리스 기록(Sigstore 번들)을 확인해 그 진술을 돌려준다. 실패는 걸린 검사 번호(1~7)를 담은 [NodeUnverified]. */
internal fun verifyProof(proof: JsonElement?, kind: String, trust: NodeTrust): ReleaseStatement {
    fun no(check: Int): Nothing = unverified("proof", check)
    val material = proof.member("verificationMaterial")
    val certificateText = material.member("certificate").member("rawBytes").string()
    val entry = (material.member("tlogEntries") as? JsonArray)?.singleOrNull() as? JsonObject
    val envelope = proof.member("dsseEnvelope")
    val payloadText = envelope.member("payload").string()
    val payloadType = envelope.member("payloadType").string()
    val signed = (envelope.member("signatures") as? JsonArray)?.singleOrNull().member("sig").string()
    if (proof !is JsonObject || certificateText == null || entry == null || payloadText == null || payloadType == null || signed == null ||
        !depthWithin(proof, 0) || jsonBytes(proof).size > PROOF_MAX_BYTES
    ) no(1)

    val payload = base64(payloadText)
    val attested = payload?.let(::jsonOfBytes)
    val statement = if (payloadType == PROOF_PAYLOAD_TYPE && attested.member("predicateType").string() == trust.statementType) {
        readReleaseStatement(attested.member("predicate"), kind)
    } else {
        null
    }
    if (payload == null || statement == null) no(2)

    val integratedTime = count(entry["integratedTime"]) ?: no(3)

    val leafDer = base64(certificateText)
    val leaf = leafDer?.let(::readCertificate)
    val authority = leaf?.let {
        trust.authorities.firstOrNull { (_, intermediate) ->
            leaf.issuer.contentEquals(intermediate.subject) && EcKey.ofSpki(intermediate.spki)?.let(leaf::signedBy) == true
        }
    }
    if (leafDer == null || leaf == null || authority == null) no(4)
    if (listOf(leaf, authority.second, authority.first).any { !it.validAt(integratedTime) } || leaf.isAuthority) no(4)

    val run = listOf(
        8 to TOKEN_ISSUER,
        12 to trust.repository,
        13 to statement.gitCommit,
        14 to "refs/tags/${statement.release}",
        15 to trust.repositoryId,
        17 to trust.ownerId,
        20 to "push",
    )
    if (run.any { (number, value) -> leaf.runText(number) != value }) no(5)

    val signature = base64(signed)
    val leafKey = EcKey.ofSpki(leaf.spki)
    if (signature == null || leafKey == null || !leafKey.isP256 || !leafKey.verify(256, preAuthentication(payloadType, payload), signature)) no(6)

    val keyId = base64(entry["logId"].member("keyId").string())
    val logId = keyId?.takeIf { it.size == 32 }?.let(::hex)
    val log = trust.logs.firstOrNull { it.id == logId } ?: no(7)
    val bodyText = entry["canonicalizedBody"].string()
    val body = base64(bodyText)
    val record = body?.let(::jsonOfBytes)
    val spec = record.member("spec")
    val payloadHash = spec.member("payloadHash")
    if (body == null || record.member("kind").string() != "dsse" || record.member("apiVersion").string() != "0.0.1" ||
        payloadHash.member("algorithm").string() != "sha256" || payloadHash.member("value").string() != hex(sha256(payload))
    ) no(7)
    val logged = (spec.member("signatures") as? JsonArray)?.singleOrNull()
    val loggedSignature = base64(logged.member("signature").string())
    val verifier = base64(logged.member("verifier").string())?.let { runCatching { it.decodeToString(throwOnInvalidSequence = true) }.getOrNull() }
    if (loggedSignature == null || !loggedSignature.contentEquals(signature) || pemCertificate(verifier)?.contentEquals(leafDer) != true) no(7)
    val logIndex = count(entry["logIndex"]) ?: no(7)
    val timestamp = base64(entry["inclusionPromise"].member("signedEntryTimestamp").string()) ?: no(7)
    val promised = """{"body":"$bodyText","integratedTime":$integratedTime,"logID":"${log.id}","logIndex":$logIndex}"""
    if (!log.key.verify(256, promised.encodeToByteArray(), timestamp)) no(7)
    val inclusion = entry["inclusionProof"]
    val leafIndex = count(inclusion.member("logIndex")) ?: no(7)
    val treeSize = count(inclusion.member("treeSize")) ?: no(7)
    val rootHash = base64(inclusion.member("rootHash").string())?.takeIf { it.size == 32 } ?: no(7)
    val hashes = (inclusion.member("hashes") as? JsonArray)?.takeIf { it.size <= PROOF_PATH_HASHES } ?: no(7)
    val path = hashes.map { base64(it.string())?.takeIf { sibling -> sibling.size == 32 } ?: no(7) }
    val root = auditRoot(sha256(byteArrayOf(0) + body), leafIndex, treeSize, path)
    if (root == null || !root.contentEquals(rootHash)) no(7)
    if (!checkpointSigned(inclusion.member("checkpoint").member("envelope").string(), treeSize, rootHash, log)) no(7)
    return statement
}

// ---- 운영자 승인 ----

/** 승인 서명 `{v, env, key, sig}` 를 확인한다. 실패 이름은 `form`·`env`·`key`·`signature`. */
internal fun operatorSignatureError(signature: JsonElement?, statement: ReleaseStatement, env: String, trust: NodeTrust): String? {
    val value = signature as? JsonObject ?: return "form"
    val sig = value.text("sig")?.let(B64u::decode)
    if (value.long("v") != 4L || sig == null) return "form"
    if (value.text("env") != env) return "env"
    val key = trust.operatorKeys[value.text("key")] ?: return "key"
    val subject = when (statement.kind) {
        "node" -> statement.pcrs.joinToString(".")
        "program" -> "${statement.version}.${statement.sha256}"
        else -> statement.sha256
    }
    val bytes = "pickle.secure.v4.operator-approval\n$env\n${statement.kind}\n${statement.release}\n${statement.gitCommit}\n$subject\n"
    return if (key.verify(256, bytes.encodeToByteArray(), sig)) null else "signature"
}

// ---- 노드 ----

/** 봉인 실행 환경의 노드만 받는다. 한 번 확인한 증명 문서는 앱이 떠 있는 동안 다시 확인하지 않는다. */
class NitroNodeVerifier(private val trust: NodeTrust) : NodeVerifier {
    private var remembered: Pair<String, VerifiedNode>? = null

    override val publicSources: Pair<String, String> get() = trust.repository to trust.log.name

    override fun verify(info: VaultNodeInfo): VerifiedNode {
        if (info.platform != "nitro") fail(VaultCryptoException.INVALID_REQUEST)
        val document = B64u.decode(info.document) ?: fail(VaultCryptoException.INVALID_REQUEST)
        val digest = hex(sha256(document))
        val node = remembered?.takeIf { it.first == digest }?.second ?: try {
            verifyNode(document, info.proof, info.operatorSignature).also { remembered = digest to it }
        } catch (_: NodeUnverified) {
            fail(VaultCryptoException.INVALID_REQUEST)
        }
        if (node.id != info.node) fail(VaultCryptoException.INVALID_REQUEST)
        return node
    }

    internal fun verifyNode(document: ByteArray, proof: JsonElement?, operatorSignature: JsonElement?): VerifiedNode {
        val attested = try {
            verifyAttestation(document, trust)
        } catch (_: VaultCryptoException) {
            unverified("attestation")
        }
        val statement = verifyProof(proof, "node", trust)
        if (statement.pcrs != attested.pcrs) unverified("proof")
        if (operatorSignatureError(operatorSignature, statement, trust.env, trust) != null) unverified("operator_signature")
        val binding = attested.binding
        if (binding.env != trust.env || binding.log != trust.log || binding.format != trust.format) unverified("placement")
        return VerifiedNode(B64u.encode(binding.sign), binding.sign, binding.seal)
    }
}

// ---- 열쇠를 두 번 적지 않은 JSON ----

/** UTF-8 JSON. 한 객체가 같은 열쇠를 두 번 적었거나 읽지 못하면 null. */
internal fun jsonOfBytes(bytes: ByteArray): JsonElement? {
    val text = runCatching { bytes.decodeToString(throwOnInvalidSequence = true) }.getOrNull() ?: return null
    val value = runCatching { Json.parseToJsonElement(text) }.getOrNull() ?: return null
    return value.takeIf { depthWithin(it, 0) && !statesKeyTwice(text) }
}

private fun statesKeyTwice(json: String): Boolean {
    val stack = mutableListOf<MutableSet<String>?>()
    var at = 0
    var key = false
    while (at < json.length) {
        when (val symbol = json[at]) {
            '"' -> {
                val from = at
                at++
                while (at < json.length && json[at] != '"') at += if (json[at] == '\\') 2 else 1
                at++
                if (key) {
                    val name = (Json.parseToJsonElement(json.substring(from, at)) as? JsonPrimitive)?.content ?: return true
                    if (stack.lastOrNull()?.add(name) != true) return true
                    key = false
                }
                continue
            }
            '{' -> {
                stack += mutableSetOf<String>()
                key = true
            }
            '[' -> {
                stack += null
                key = false
            }
            '}', ']' -> {
                stack.removeLastOrNull()
                key = false
            }
            ',' -> key = stack.lastOrNull() != null
            else -> Unit
        }
        at++
    }
    return false
}
