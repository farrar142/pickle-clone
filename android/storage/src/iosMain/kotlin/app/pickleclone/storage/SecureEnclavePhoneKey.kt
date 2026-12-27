package app.pickleclone.storage

import app.pickleclone.protocol.PhoneKey
import app.pickleclone.protocol.base64Url
import kotlinx.cinterop.*
import platform.CoreFoundation.*
import platform.Foundation.CFBridgingRelease
import platform.Foundation.CFBridgingRetain
import platform.Foundation.NSData
import platform.Foundation.NSLock
import platform.Security.*

/**
 * PC 승인에 서명하는 폰 키(P-256). Secure Enclave 안에 만들고 비밀 키는 밖으로 나오지 않는다.
 * 백업·기기 이전으로 옮겨지지 않아 새 폰은 새 키가 된다. Keychain 권한이 있는 앱 번들에서만 동작한다.
 */
class SecureEnclavePhoneKey internal constructor(private val load: () -> SecKeyRef) : PhoneKey {
    constructor() : this({ keyLock.locked { findKey() ?: createKey() } })

    private val key: SecKeyRef by lazy(load)

    override val publicKey: String by lazy {
        val public = checkNotNull(SecKeyCopyPublicKey(key)) { "공개 키를 얻지 못했다" }
        try {
            // X9.63 의 점(0x04 X Y)을 SPKI 로 감싼다.
            val exported = checkNotNull(SecKeyCopyExternalRepresentation(public, null)) { "공개 키를 내보내지 못했다" }
            val point = (CFBridgingRelease(exported) as NSData).toByteArray()
            check(point.size == P256_POINT_BYTES) { "P-256 공개 키가 아니다" }
            base64Url(SPKI_PREFIX + point)
        } finally {
            CFRelease(public)
        }
    }

    override fun sign(text: String): String {
        val data = CFBridgingRetain(text.encodeToByteArray().toData())
        try {
            val signature = SecKeyCreateSignature(key, kSecKeyAlgorithmECDSASignatureMessageX962SHA256, data?.reinterpret(), null)
            return base64Url((CFBridgingRelease(checkNotNull(signature) { "서명하지 못했다" }) as NSData).toByteArray())
        } finally {
            CFRelease(data)
        }
    }

    companion object {
        private val keyLock = NSLock()
        private const val TAG = "app.pickleclone.storage.pc-phone"
        private const val P256_POINT_BYTES = 65
        private val SPKI_PREFIX = "3059301306072a8648ce3d020106082a8648ce3d030107034200".hexToByteArray()

        /** 앱을 다시 깔았을 때 남은 키를 버린다(안드로이드는 지우면 Keystore 의 키도 없어진다). */
        internal fun forget() {
            withTag { tag -> withDictionary(kSecClass to kSecClassKey, kSecAttrApplicationTag to tag) { SecItemDelete(it) } }
        }

        private fun findKey(): SecKeyRef? = memScoped {
            val result = alloc<CFTypeRefVar>()
            val status = withTag { tag ->
                withDictionary(
                    kSecClass to kSecClassKey,
                    kSecAttrApplicationTag to tag,
                    kSecAttrKeyType to kSecAttrKeyTypeECSECPrimeRandom,
                    kSecReturnRef to kCFBooleanTrue,
                ) { SecItemCopyMatching(it, result.ptr) }
            }
            when (status) {
                errSecSuccess -> result.value?.reinterpret()
                errSecItemNotFound -> null
                else -> error("Keychain 에서 폰 키를 읽지 못했다($status)")
            }
        }

        private fun createKey(): SecKeyRef = withTag { tag ->
            val access = checkNotNull(
                SecAccessControlCreateWithFlags(null, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, kSecAccessControlPrivateKeyUsage, null),
            )
            try {
                withDictionary(
                    kSecAttrIsPermanent to kCFBooleanTrue,
                    kSecAttrApplicationTag to tag,
                    kSecAttrAccessControl to access,
                ) { private -> randomP256Key(kSecAttrTokenID to kSecAttrTokenIDSecureEnclave, kSecPrivateKeyAttrs to private) }
            } finally {
                CFRelease(access)
            }
        }

        private fun <R> withTag(block: (CFTypeRef?) -> R): R {
            val tag = CFBridgingRetain(TAG.encodeToByteArray().toData())
            try {
                return block(tag)
            } finally {
                CFRelease(tag)
            }
        }
    }
}

/** 새 P-256 비밀 키. `extra` 가 없으면 저장하지 않는 소프트웨어 키다. */
internal fun randomP256Key(vararg extra: Pair<CFStringRef?, CFTypeRef?>): SecKeyRef = memScoped {
    val bits = alloc<IntVar> { value = 256 }
    val size = CFNumberCreate(null, kCFNumberIntType, bits.ptr)
    try {
        withDictionary(kSecAttrKeyType to kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeySizeInBits to size, *extra) {
            checkNotNull(SecKeyCreateRandomKey(it, null)) { "폰 키를 만들지 못했다" }
        }
    } finally {
        CFRelease(size)
    }
}

internal fun <R> withDictionary(vararg entries: Pair<CFStringRef?, CFTypeRef?>, block: (CFDictionaryRef?) -> R): R {
    val dictionary = CFDictionaryCreateMutable(null, 0, kCFTypeDictionaryKeyCallBacks.ptr, kCFTypeDictionaryValueCallBacks.ptr)
    try {
        entries.forEach { (key, value) -> CFDictionaryAddValue(dictionary, key, value) }
        return block(dictionary)
    } finally {
        CFRelease(dictionary)
    }
}
