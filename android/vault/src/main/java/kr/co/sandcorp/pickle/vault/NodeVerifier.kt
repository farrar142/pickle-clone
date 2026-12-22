package kr.co.sandcorp.pickle.vault

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

/** `GET /v1/vault/nodes` 의 한 항목. 서버 타입 `VaultNodeInfo`. 아는 필드 밖은 [NodeVerifier] 가 `document` 에서 읽는다. */
@Serializable
data class VaultNodeInfo(val v: Int, val platform: String, val node: String, val release: String, val document: String)

/** 확인을 지난 노드. 명령은 여기에만 봉인한다. */
class VerifiedNode internal constructor(
    val id: String,
    internal val signPublic: ByteArray,
    internal val sealPublic: ByteArray,
)

/**
 * 노드 확인. 어느 플랫폼을 받는지는 앱 빌드가 구현을 골라 정하고 서버 응답으로 바뀌지 않는다.
 * Nitro 로 옮길 때는 attestation·릴리스 장부를 확인하는 구현을 더한다.
 */
fun interface NodeVerifier {
    /** 받아들일 수 없으면 [VaultCryptoException]. */
    fun verify(info: VaultNodeInfo): VerifiedNode
}

/** `local` 개발 노드의 문서: 서명이 없어 아무것도 증명하지 않고, 노드 id 와 봉인 공개키를 읽기만 한다. */
class LocalNodeVerifier : NodeVerifier {
    override fun verify(info: VaultNodeInfo): VerifiedNode {
        if (info.platform != "local") fail(INVALID)
        val document = B64u.decode(info.document) ?: fail(INVALID)
        val node = read(document)
        if (node.id != info.node) fail(INVALID)
        return node
    }

    internal fun read(document: ByteArray): VerifiedNode {
        val json = parseJsonObject(document, INVALID)
        if (json.long("v") != 4L || json.text("platform") != "local") fail(INVALID)
        val binding = B64u.decode(json.text("binding") ?: fail(INVALID)) ?: fail(INVALID)
        return readBinding(binding)
    }

    internal fun readBinding(bytes: ByteArray): VerifiedNode {
        if (bytes.size > 512) fail(INVALID)
        val binding = parseJsonObject(bytes, INVALID)
        val log = binding["log"] as? JsonObject
        if (binding.long("v") != 4L || binding.long("format") == null ||
            binding.text("env") !in setOf("prod", "dev", "alpha", "local") ||
            binding.text("role") !in setOf("call", "reserve") ||
            log?.text("name") == null || log.text("region") == null || log.text("account") == null || log.long("buckets") !in 1L..10_000L
        ) {
            fail(INVALID)
        }
        val sign = binding.text("sign") ?: fail(INVALID)
        return VerifiedNode(sign, B64u.decode(sign, 32, INVALID), B64u.decode(binding.text("seal") ?: fail(INVALID), 32, INVALID))
    }

    private companion object {
        const val INVALID = VaultCryptoException.INVALID_REQUEST
    }
}
