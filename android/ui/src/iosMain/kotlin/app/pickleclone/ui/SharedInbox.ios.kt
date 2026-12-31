@file:OptIn(ExperimentalForeignApi::class)

package app.pickleclone.ui

import app.pickleclone.protocol.PickSource
import kotlinx.cinterop.ExperimentalForeignApi
import platform.Foundation.NSFileManager
import platform.Foundation.NSString
import platform.Foundation.NSTemporaryDirectory
import platform.Foundation.NSURL
import platform.Foundation.NSUTF8StringEncoding
import platform.Foundation.NSUUID
import platform.Foundation.stringWithContentsOfFile

private fun list(dir: String): List<String> =
    NSFileManager.defaultManager.contentsOfDirectoryAtPath(dir, null).orEmpty().filterIsInstance<String>().sorted()

/**
 * 공유 확장이 [inbox] 에 담아 둔 것을 한 초안으로 모으고 비운다. 쓰는 중인 것(`.tmp`)은 두고 간다.
 * 파일은 앱의 임시 폴더로 옮긴 뒤에 첨부가 읽는다(사진은 그때 줄여 위치·기기 정보를 없앤다).
 */
fun takeShared(inbox: String?): Incoming.Draft? {
    if (inbox == null) return null
    val files = NSFileManager.defaultManager
    val texts = mutableListOf<String>()
    val picked = mutableListOf<PickSource>()
    for (batch in list(inbox).filterNot { it.endsWith(".tmp") }) {
        val from = "$inbox/$batch"
        for (name in list(from)) {
            if (name == "text.txt") {
                NSString.stringWithContentsOfFile("$from/$name", NSUTF8StringEncoding, null)?.let(texts::add)
                continue
            }
            val file = list("$from/$name").firstOrNull() ?: continue
            val dir = NSTemporaryDirectory() + "shared-in/" + NSUUID().UUIDString
            files.createDirectoryAtPath(dir, true, null, null)
            if (files.moveItemAtPath("$from/$name/$file", "$dir/$file", null)) picked += fileSource(NSURL.fileURLWithPath("$dir/$file"))
        }
        files.removeItemAtPath(from, null)
    }
    return Incoming.Draft(texts.joinToString("\n"), picked).takeIf { it.text.isNotEmpty() || it.files.isNotEmpty() }
}

fun dropShared(inbox: String?) {
    if (inbox != null) NSFileManager.defaultManager.removeItemAtPath(inbox, null)
}
