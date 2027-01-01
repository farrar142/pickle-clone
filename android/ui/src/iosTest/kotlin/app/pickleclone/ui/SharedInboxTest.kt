@file:OptIn(ExperimentalForeignApi::class)

package app.pickleclone.ui

import kotlinx.cinterop.BetaInteropApi
import kotlinx.cinterop.ExperimentalForeignApi
import platform.Foundation.NSFileManager
import platform.Foundation.NSString
import platform.Foundation.NSTemporaryDirectory
import platform.Foundation.NSUTF8StringEncoding
import platform.Foundation.NSUUID
import platform.Foundation.create
import platform.Foundation.dataUsingEncoding
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

@OptIn(BetaInteropApi::class)
class SharedInboxTest {
    private val files = NSFileManager.defaultManager
    private val inbox = NSTemporaryDirectory() + NSUUID().UUIDString

    private fun put(path: String, text: String) {
        files.createDirectoryAtPath(path.substringBeforeLast('/'), true, null, null)
        files.createFileAtPath(path, NSString.create(string = text).dataUsingEncoding(NSUTF8StringEncoding), null)
    }

    @Test
    fun 담긴_것을_한_초안으로_읽고_비우며_쓰는_중인_것은_둔다() {
        put("$inbox/a/text.txt", "첫 글")
        put("$inbox/a/00/memo.pdf", "x")
        put("$inbox/b/text.txt", "둘째 글")
        put("$inbox/c.tmp/text.txt", "쓰는 중")

        val got = takeShared(inbox)!!

        assertEquals("첫 글\n둘째 글", got.text)
        assertEquals(listOf("memo.pdf"), got.files.map { it.name })
        assertNull(takeShared(inbox))
        assertEquals(listOf("c.tmp"), files.contentsOfDirectoryAtPath(inbox, null))
        dropShared(inbox)
        assertEquals(false, files.fileExistsAtPath(inbox))
    }
}
