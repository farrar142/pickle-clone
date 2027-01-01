package app.pickleclone.vault

import kotlinx.datetime.LocalDateTime
import kotlinx.datetime.TimeZone
import kotlinx.datetime.toInstant

/*
 * 증명을 확인할 만큼의 DER·X.509·ECDSA(P-256, P-384). 서명 확인만 플랫폼이 하고 꼴의 판정은 여기서 한다.
 */

/** [spki] 의 공개 키로 [derSignature] 를 확인한다. [hashBits] 는 256 이나 384. */
internal expect fun platformEcdsaVerify(spki: ByteArray, hashBits: Int, message: ByteArray, derSignature: ByteArray): Boolean

internal class DerElement(val tag: Int, val at: Int, val content: Int, val end: Int)

private const val MAX_ELEMENTS = 128
private const val SEQUENCE = 0x30

internal fun derElement(bytes: ByteArray, at: Int, limit: Int): DerElement? {
    if (at + 2 > limit) return null
    fun byte(i: Int) = bytes[i].toInt() and 0xff
    val tag = byte(at)
    if (tag and 0x1f == 0x1f) return null
    var length = byte(at + 1)
    var content = at + 2
    if (length >= 0x80) {
        val count = length and 0x7f
        if (count < 1 || count > 3 || content + count > limit || byte(content) == 0) return null
        length = 0
        repeat(count) { length = length * 256 + byte(content + it) }
        if (length < 0x80) return null
        content += count
    }
    if (length > limit - content) return null
    return DerElement(tag, at, content, content + length)
}

internal fun derElements(bytes: ByteArray, from: Int, to: Int): List<DerElement>? {
    val found = mutableListOf<DerElement>()
    var at = from
    while (at < to) {
        val next = derElement(bytes, at, to) ?: return null
        if (found.size >= MAX_ELEMENTS) return null
        found += next
        at = next.end
    }
    return found
}

/** 전체가 SEQUENCE 하나일 때 그 안의 값들. */
private fun sequenceOf(bytes: ByteArray): List<DerElement>? {
    val outer = derElement(bytes, 0, bytes.size)
    if (outer == null || outer.tag != SEQUENCE || outer.end != bytes.size) return null
    return derElements(bytes, outer.content, outer.end)
}

private fun children(bytes: ByteArray, element: DerElement) = derElements(bytes, element.content, element.end)

private fun derTime(bytes: ByteArray, element: DerElement): Long? {
    val digits = when (element.tag) {
        0x17 -> 12
        0x18 -> 14
        else -> return null
    }
    if (element.end - element.content != digits + 1 || bytes[element.end - 1] != 'Z'.code.toByte()) return null
    val text = bytes.copyOfRange(element.content, element.end - 1).decodeToString()
    if (!text.all { it in '0'..'9' }) return null
    val wide = digits - 10
    var year = text.substring(0, wide).toInt()
    if (wide == 2) year += if (year < 50) 2000 else 1900
    if (year < 1950) return null
    val rest = text.substring(wide).chunked(2).map { it.toInt() }
    return runCatching {
        LocalDateTime(year, rest[0], rest[1], rest[2], rest[3], rest[4]).toInstant(TimeZone.UTC).epochSeconds
    }.getOrNull()
}

private const val OID_BASIC_CONSTRAINTS = "551d13"
private const val OID_KEY_USAGE = "551d0f"
private const val OID_FULCIO = "2b0601040183bf3001"
private val ECDSA_HASHES = mapOf("2a8648ce3d040302" to 256, "2a8648ce3d040303" to 384)
private const val KEY_CERT_SIGN = 0x04

internal class Extension(val critical: Boolean, val value: ByteArray)

internal class Certificate(
    val der: ByteArray,
    private val tbs: ByteArray,
    private val algorithm: String,
    private val signature: ByteArray,
    val issuer: ByteArray,
    val subject: ByteArray,
    private val notBefore: Long,
    private val notAfter: Long,
    val spki: ByteArray,
    private val extensions: Map<String, Extension>,
) {
    fun validAt(epochSeconds: Long): Boolean = epochSeconds in notBefore..notAfter

    /** [issuerKey] 가 이 인증서를 냈는지. */
    fun signedBy(issuerKey: EcKey): Boolean {
        val bits = ECDSA_HASHES[algorithm] ?: return false
        return issuerKey.verify(bits, tbs, signature)
    }

    val isAuthority: Boolean get() {
        val value = extensions[OID_BASIC_CONSTRAINTS]?.value ?: return false
        val inner = sequenceOf(value) ?: return false
        val first = inner.firstOrNull() ?: return false
        return first.tag == 0x01 && first.end - first.content == 1 && value[first.content] != 0.toByte()
    }

    /** CA 아래에 둘 수 있는 CA 의 수. 정하지 않았으면 null. */
    val pathLength: Int? get() {
        val value = extensions[OID_BASIC_CONSTRAINTS]?.value ?: return null
        val number = sequenceOf(value)?.getOrNull(1) ?: return null
        if (number.tag != 0x02 || number.end - number.content != 1) return 0
        return value[number.content].toInt().coerceAtLeast(0)
    }

    /** 인증서에 서명해도 되는지. 쓰임을 적지 않았으면 된다. */
    val mayIssue: Boolean get() {
        val value = extensions[OID_KEY_USAGE]?.value ?: return true
        val bits = derElement(value, 0, value.size) ?: return false
        return bits.tag == 0x03 && bits.end - bits.content >= 2 && value[bits.content + 1].toInt() and KEY_CERT_SIGN != 0
    }

    /** 뜻을 모르는 채 지나치면 안 되는 확장이 있는지. */
    val hasUnknownCritical: Boolean
        get() = extensions.any { (id, extension) -> extension.critical && id != OID_BASIC_CONSTRAINTS && id != OID_KEY_USAGE }

    /** Sigstore 인증서가 실행을 적는 확장(1.3.6.1.4.1.57264.1.[number])의 글. */
    fun runText(number: Int): String? {
        val value = extensions[OID_FULCIO + number.toString(16).padStart(2, '0')]?.value ?: return null
        val text = derElement(value, 0, value.size) ?: return null
        if (text.tag != 0x0c || text.end != value.size) return null
        return runCatching { value.copyOfRange(text.content, text.end).decodeToString(throwOnInvalidSequence = true) }.getOrNull()
    }
}

internal fun readCertificate(der: ByteArray): Certificate? {
    val parts = sequenceOf(der) ?: return null
    if (parts.size != 3 || parts[0].tag != SEQUENCE || parts[1].tag != SEQUENCE || parts[2].tag != 0x03 ||
        parts[2].end - parts[2].content < 1 || der[parts[2].content] != 0.toByte()
    ) return null
    val fields = children(der, parts[0]) ?: return null
    val names = children(der, parts[1]) ?: return null
    if (names.isEmpty() || names[0].tag != 0x06) return null
    val first = if (fields.firstOrNull()?.tag == 0xa0) 1 else 0
    if (fields.size < first + 6) return null
    val tags = listOf(0x02, SEQUENCE, SEQUENCE, SEQUENCE, SEQUENCE, SEQUENCE)
    if (tags.indices.any { fields[first + it].tag != tags[it] }) return null
    fun piece(element: DerElement) = der.copyOfRange(element.at, element.end)
    if (!piece(fields[first + 1]).contentEquals(piece(parts[1]))) return null
    val validity = children(der, fields[first + 3]) ?: return null
    if (validity.size != 2) return null
    val notBefore = derTime(der, validity[0]) ?: return null
    val notAfter = derTime(der, validity[1]) ?: return null
    val extensions = HashMap<String, Extension>()
    for (field in fields.drop(first + 6)) {
        if (field.tag == 0x81 || field.tag == 0x82) continue
        if (field.tag != 0xa3) return null
        val list = children(der, field)?.singleOrNull()?.takeIf { it.tag == SEQUENCE } ?: return null
        for (item in children(der, list) ?: return null) {
            if (item.tag != SEQUENCE) return null
            val inner = children(der, item) ?: return null
            if (inner.size !in 2..3 || inner[0].tag != 0x06 || inner.last().tag != 0x04 || (inner.size == 3 && inner[1].tag != 0x01)) return null
            val id = hex(der.copyOfRange(inner[0].content, inner[0].end))
            val critical = inner.size == 3 && inner[1].end - inner[1].content == 1 && der[inner[1].content] != 0.toByte()
            if (extensions.put(id, Extension(critical, der.copyOfRange(inner.last().content, inner.last().end))) != null) return null
        }
    }
    return Certificate(
        der = der,
        tbs = piece(parts[0]),
        algorithm = hex(der.copyOfRange(names[0].content, names[0].end)),
        signature = der.copyOfRange(parts[2].content + 1, parts[2].end),
        issuer = piece(fields[first + 2]),
        subject = piece(fields[first + 4]),
        notBefore = notBefore,
        notAfter = notAfter,
        spki = piece(fields[first + 5]),
        extensions = extensions,
    )
}

private enum class Curve(val size: Int, head: String) {
    P256(32, "3059301306072a8648ce3d020106082a8648ce3d030107034200"),
    P384(48, "3076301006072a8648ce3d020106052b81040022036200"),
    ;

    val head: ByteArray = head.hexToByteArray()
}

/** 압축하지 않은 점의 P-256·P-384 공개 키. */
internal class EcKey private constructor(private val curve: Curve, private val spki: ByteArray) {
    val isP256: Boolean get() = curve == Curve.P256
    val isP384: Boolean get() = curve == Curve.P384

    fun verify(hashBits: Int, message: ByteArray, derSignature: ByteArray): Boolean {
        if (ecdsaRaw(derSignature, curve.size) == null) return false
        return platformEcdsaVerify(spki, hashBits, message, derSignature)
    }

    /** `r‖s` 꼴의 서명. */
    fun verifyRaw(hashBits: Int, message: ByteArray, signature: ByteArray): Boolean =
        signature.size == 2 * curve.size && verify(hashBits, message, ecdsaDer(signature))

    companion object {
        fun ofSpki(spki: ByteArray): EcKey? = Curve.entries.firstOrNull {
            spki.size == it.head.size + 1 + 2 * it.size && spki.copyOf(it.head.size).contentEquals(it.head) && spki[it.head.size] == 4.toByte()
        }?.let { EcKey(it, spki) }

        /** P-256 점 65바이트. */
        fun ofPoint(point: ByteArray): EcKey? =
            if (point.size == 65 && point[0] == 4.toByte()) ofSpki(Curve.P256.head + point) else null
    }
}

/** 한 가지 표기의 DER ECDSA 서명을 `r‖s` 로. 아니면 null. */
private fun ecdsaRaw(signature: ByteArray, size: Int): ByteArray? {
    val parts = sequenceOf(signature) ?: return null
    if (parts.size != 2) return null
    val raw = ByteArray(2 * size)
    parts.forEachIndexed { i, part ->
        var from = part.content
        val length = part.end - from
        if (part.tag != 0x02 || length < 1 || signature[from].toInt() and 0x80 != 0) return null
        if (length > 1 && signature[from] == 0.toByte() && signature[from + 1].toInt() and 0x80 == 0) return null
        if (signature[from] == 0.toByte()) from++
        if (part.end - from > size) return null
        signature.copyInto(raw, (i + 1) * size - (part.end - from), from, part.end)
    }
    return raw
}

private fun ecdsaDer(raw: ByteArray): ByteArray {
    fun integer(part: ByteArray): ByteArray {
        val start = part.indexOfFirst { it != 0.toByte() }.let { if (it < 0) part.size - 1 else it }
        var value = part.copyOfRange(start, part.size)
        if (value[0].toInt() and 0x80 != 0) value = byteArrayOf(0) + value
        return byteArrayOf(0x02, value.size.toByte()) + value
    }
    val size = raw.size / 2
    val body = integer(raw.copyOfRange(0, size)) + integer(raw.copyOfRange(size, raw.size))
    val length = if (body.size < 128) byteArrayOf(body.size.toByte()) else byteArrayOf(0x81.toByte(), body.size.toByte())
    return byteArrayOf(0x30) + length + body
}

/**
 * [leaf] 에서 [intermediates](뿌리 쪽부터)를 거쳐 [anchors] 하나까지 이어지는지, [atEpochSeconds] 에.
 */
internal fun chainsToAnchor(leaf: Certificate, intermediates: List<Certificate>, anchors: List<Certificate>, atEpochSeconds: Long): Boolean {
    var child = leaf
    if (!leaf.validAt(atEpochSeconds) || leaf.hasUnknownCritical) return false
    fun issued(parent: Certificate, subject: Certificate): Boolean =
        subject.issuer.contentEquals(parent.subject) && parent.validAt(atEpochSeconds) && parent.isAuthority && parent.mayIssue &&
            !parent.hasUnknownCritical && EcKey.ofSpki(parent.spki)?.let(subject::signedBy) == true
    for ((below, parent) in intermediates.asReversed().withIndex()) {
        if (!issued(parent, child) || parent.pathLength?.let { below > it } == true) return false
        child = parent
    }
    return anchors.any { issued(it, child) && it.pathLength?.let { limit -> intermediates.size > limit } != true }
}
