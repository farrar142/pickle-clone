package app.pickleclone.ui.widget

import app.pickleclone.protocol.PickleLook
import app.pickleclone.storage.KeychainItem
import platform.Foundation.NSFileManager
import platform.Foundation.NSString
import platform.Foundation.NSTemporaryDirectory
import platform.Foundation.NSUTF8StringEncoding
import platform.Foundation.NSUUID
import platform.Foundation.stringWithContentsOfFile
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

@OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class)
class IosWidgetSnapshotTest {
    private val folder = NSTemporaryDirectory() + NSUUID().UUIDString
    private var reloads = 0
    private val snapshot = IosWidgetSnapshot(FolderWidgetStore(folder), { reloads++ })

    private fun exists(name: String) = NSFileManager.defaultManager.fileExistsAtPath("$folder/$name")

    private fun values() = NSString.stringWithContentsOfFile("$folder/widget.json", NSUTF8StringEncoding, null)

    @AfterTest
    fun tearDown() {
        NSFileManager.defaultManager.removeItemAtPath(folder, error = null)
    }

    @Test
    fun 이름과_모습을_쓰고_기본_모습이면_그림을_지운다() {
        snapshot.write("콩이", PickleLook("plain", "blue"), byteArrayOf(1, 2, 3))
        assertEquals("""{"name":"콩이","plain":"blue"}""", values())
        assertTrue(exists("look.png"))

        snapshot.write("콩이", null, null)
        assertEquals("""{"name":"콩이"}""", values())
        assertFalse(exists("look.png"))
        assertEquals(2, reloads)
    }

    @Test
    fun 지우면_남는_것이_없다() {
        snapshot.write("콩이", PickleLook("shape", "red", "star", "matte"), byteArrayOf(1))
        snapshot.clear()
        assertFalse(exists("widget.json"))
        assertFalse(exists("look.png"))
        assertEquals(2, reloads)
    }

    @Test
    fun 폴더가_없으면_건너뛴다() {
        val none = IosWidgetSnapshot(null, { reloads++ })
        none.write("콩이", null, null)
        none.clear()
        assertEquals(0, reloads)
    }

    @Test
    fun 키체인_항목_하나에_담고_지우면_남는_것이_없다() {
        var saved: ByteArray? = null
        val item = object : KeychainItem {
            override fun read() = saved
            override fun write(value: ByteArray) { saved = value }
            override fun delete() { saved = null }
        }
        val shared = IosWidgetSnapshot(KeychainWidgetStore(item, item, "설치1"), { reloads++ })

        shared.write("콩이", PickleLook("plain", "blue"), byteArrayOf(1, 2, 3))
        assertEquals("""{"name":"콩이","plain":"blue","look":"AQID","install":"설치1"}""", saved?.decodeToString())
        shared.clear()
        assertEquals(null, saved)
        assertEquals(2, reloads)
    }
}
