package app.pickleclone.storage

import platform.Foundation.NSFileManager
import platform.Foundation.NSTemporaryDirectory
import platform.Foundation.NSURL
import platform.Foundation.NSURLIsExcludedFromBackupKey
import platform.Foundation.NSUUID
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNull

/** 시험 실행 파일에는 Keychain 권한이 없어 메모리 항목을 쓴다. */
internal class MemoryItem(var value: ByteArray? = null, var locked: Boolean = false) : KeychainItem {
    override fun read(): ByteArray? {
        check(!locked)
        return value?.copyOf()
    }

    override fun write(value: ByteArray) {
        this.value = value.copyOf()
    }

    override fun delete() {
        value = null
    }
}

class AppStorageTest {
    private val directory = NSTemporaryDirectory() + NSUUID().UUIDString
    private val item = MemoryItem()

    @AfterTest
    fun remove() {
        NSFileManager.defaultManager.removeItemAtPath(directory, null)
    }

    @Test
    fun `봉인한 값은 다시 열어도 같고 파일에 평문이 없다`() {
        val first = AppStorage(directory, item)
        first.file("s").edit(mapOf("access" to first.box.seal("access-AAA"), "gone" to "x"))
        first.file("s").edit(mapOf("gone" to null))
        val again = AppStorage(directory, item)
        val sealed = again.file("s").get("access")!!
        assertEquals("access-AAA", again.box.open(sealed))
        assertNull(again.file("s").get("gone"))
        assertFalse(sealed.contains("access-AAA"))
        assertNotEquals(sealed, again.box.seal("access-AAA"))
        again.file("s").clear()
        assertEquals(true, again.file("s").isEmpty())
    }

    @Test
    fun `깨진 값과 다른 키의 값은 열지 못한다`() {
        val box = AppStorage(directory, item).box
        val sealed = box.seal("a")
        assertNull(box.open("!!"))
        assertNull(box.open("YQ=="))
        item.value = ByteArray(32) { 9 }
        assertNull(box.open(sealed))
    }

    @Test
    fun `Keychain 을 읽지 못하면 값이 없는 것으로 보지 않고 던진다`() {
        val box = AppStorage(directory, item).box
        val sealed = box.seal("a")
        item.locked = true
        assertFailsWith<IllegalStateException> { box.open(sealed) }
        item.locked = false
        assertEquals("a", box.open(sealed))
    }

    @Test
    fun `앱을 지웠다 다시 깔면 남은 키를 버린다`() {
        AppStorage(directory, item).box.seal("a")
        val key = item.value!!
        AppStorage(directory, item)
        assertEquals(key.toList(), item.value?.toList())
        NSFileManager.defaultManager.removeItemAtPath(directory, null)
        AppStorage(directory, item)
        assertNull(item.value)
    }

    @Test
    fun `저장 폴더는 백업에서 뺀다`() {
        AppStorage(directory, item)
        val values = NSURL.fileURLWithPath(directory, isDirectory = true).resourceValuesForKeys(listOf(NSURLIsExcludedFromBackupKey), null)
        assertEquals(true, values?.get(NSURLIsExcludedFromBackupKey) as? Boolean)
    }
}
