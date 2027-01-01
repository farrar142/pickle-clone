package app.pickleclone.storage

import kotlinx.cinterop.*
import platform.CoreFoundation.*
import platform.Foundation.CFBridgingRelease
import platform.Foundation.CFBridgingRetain
import platform.Foundation.NSData
import platform.Security.*

/** Keychain 항목 하나. 없을 때만 `null` 이고, 잠금 등으로 읽고 쓰지 못하면 던진다(없는 것으로 보고 지우지 않게). */
interface KeychainItem {
    fun read(): ByteArray?

    fun write(value: ByteArray)

    fun delete()
}

/**
 * 첫 잠금 해제 뒤에 읽을 수 있고(백그라운드에서도 읽는다), 이 기기에만 둔다. iCloud Keychain 으로 동기화하지 않고
 * 백업·기기 이전으로 다른 기기에 옮겨지지 않는다. [accessGroup] 은 확장과 함께 보는 항목에만 넣고, 없으면 앱의 기본 그룹이다.
 * [synced] 면 거꾸로 iCloud Keychain 으로 같은 Apple 계정의 기기에 동기화한다.
 */
class GenericPassword(
    private val service: String,
    private val account: String,
    private val accessGroup: String? = null,
    private val synced: Boolean = false,
) : KeychainItem {
    override fun read(): ByteArray? = memScoped {
        val result = alloc<CFTypeRefVar>()
        val status = withQuery(kSecReturnData to kCFBooleanTrue, kSecMatchLimit to kSecMatchLimitOne) {
            SecItemCopyMatching(it, result.ptr)
        }
        when (status) {
            errSecSuccess -> (CFBridgingRelease(result.value) as NSData).toByteArray()
            errSecItemNotFound -> null
            else -> error("Keychain 을 읽지 못했다($status)")
        }
    }

    override fun write(value: ByteArray) {
        delete()
        val data = CFBridgingRetain(value.toData())
        try {
            val accessible = if (synced) kSecAttrAccessibleAfterFirstUnlock else kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            val status = withQuery(kSecValueData to data, kSecAttrAccessible to accessible) {
                SecItemAdd(it, null)
            }
            check(status == errSecSuccess) { "Keychain 에 쓰지 못했다($status)" }
        } finally {
            CFRelease(data)
        }
    }

    override fun delete() {
        val status = withQuery { SecItemDelete(it) }
        check(status == errSecSuccess || status == errSecItemNotFound) { "Keychain 에서 지우지 못했다($status)" }
    }

    private fun <R> withQuery(vararg extra: Pair<CFStringRef?, CFTypeRef?>, block: (CFDictionaryRef?) -> R): R {
        val serviceRef = CFBridgingRetain(service)
        val accountRef = CFBridgingRetain(account)
        val groupRef = accessGroup?.let { CFBridgingRetain(it) }
        val query = CFDictionaryCreateMutable(null, 0, kCFTypeDictionaryKeyCallBacks.ptr, kCFTypeDictionaryValueCallBacks.ptr)
        try {
            CFDictionaryAddValue(query, kSecClass, kSecClassGenericPassword)
            CFDictionaryAddValue(query, kSecAttrService, serviceRef)
            CFDictionaryAddValue(query, kSecAttrAccount, accountRef)
            groupRef?.let { CFDictionaryAddValue(query, kSecAttrAccessGroup, it) }
            if (synced) CFDictionaryAddValue(query, kSecAttrSynchronizable, kCFBooleanTrue)
            extra.forEach { (key, value) -> CFDictionaryAddValue(query, key, value) }
            return block(query)
        } finally {
            CFRelease(query)
            CFRelease(serviceRef)
            CFRelease(accountRef)
            groupRef?.let { CFRelease(it) }
        }
    }
}
