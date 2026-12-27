package app.pickleclone.storage

import app.pickleclone.crypto.randomBytes
import platform.Foundation.NSApplicationSupportDirectory
import platform.Foundation.NSFileManager
import platform.Foundation.NSLock
import platform.Foundation.NSNumber
import platform.Foundation.NSSearchPathForDirectoriesInDomains
import platform.Foundation.NSURL
import platform.Foundation.NSURLIsExcludedFromBackupKey
import platform.Foundation.NSUserDomainMask
import platform.Foundation.numberWithBool

/**
 * 앱 저장 자리. 파일은 [directory] 에 두고 백업에서 뺀다. 봉인 키는 Keychain 에 둔다.
 *
 * 아이폰은 앱을 지워도 Keychain 항목이 남는다. 앱을 지우면 함께 지워지는 설치 표시 파일이 없으면 남은 키를 지우고 새로 만든다.
 */
class AppStorage(
    private val directory: String = defaultDirectory(),
    private val keyItem: KeychainItem = GenericPassword("app.pickleclone.storage", "box-key"),
    private val forgetPhoneKey: () -> Unit = SecureEnclavePhoneKey::forget,
) {
    init {
        keyLock.locked { prepare() }
    }

    private fun prepare() {
        val files = NSFileManager.defaultManager
        check(files.createDirectoryAtPath(directory, withIntermediateDirectories = true, attributes = null, error = null)) { "저장 폴더를 만들지 못했다" }
        check(NSURL.fileURLWithPath(directory, isDirectory = true).setResourceValue(NSNumber.numberWithBool(true), NSURLIsExcludedFromBackupKey, null)) {
            "저장 폴더를 백업에서 빼지 못했다"
        }
        val installed = "$directory/installed"
        if (!files.fileExistsAtPath(installed)) {
            keyItem.delete()
            forgetPhoneKey()
            check(files.createFileAtPath(installed, contents = null, attributes = null)) { "설치 표시를 쓰지 못했다" }
        }
    }

    // 처음 봉인하는 둘이 각자 키를 만들면 먼저 봉인한 값을 열 수 없다.
    val box: SecretBox = ChaChaBox(::boxKey)

    /** [box] 가 쓰는 32바이트 키의 사본. 쓰고 `fill(0)` 한다. */
    fun boxKey(): ByteArray = keyLock.locked { keyItem.read() ?: randomBytes(32).also(keyItem::write) }

    /** 같은 이름은 같은 객체다. 파일 하나에 잠금이 하나여야 한다. */
    fun file(name: String) = FileStore.at("$directory/$name.json")

    private companion object {
        val keyLock = NSLock()

        fun defaultDirectory(): String =
            "${NSSearchPathForDirectoriesInDomains(NSApplicationSupportDirectory, NSUserDomainMask, true).first()}/pickle"
    }
}
