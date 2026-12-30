package app.pickleclone

import app.pickleclone.ui.smallerVideo
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

class SmallerVideoTest {
    @Test
    fun 줄인_것이_원본보다_크면_원본을_옮겨_담은_것을_쓴다() = runBlocking {
        var copies = 0
        suspend fun pick(original: Long, shrunk: Long, copy: Long?) = smallerVideo(original, shrunk, { it }) { copies++; copy }
        assertEquals(27L, pick(original = 28, shrunk = 720, copy = 27))
        // 원본이 더 크면 옮겨 담지 않는다. 크기를 모르거나 옮겨 담지 못하면 줄인 것이다.
        assertEquals(10L, pick(original = 28, shrunk = 10, copy = 27))
        assertEquals(720L, pick(original = -1, shrunk = 720, copy = 27))
        assertEquals(1, copies)
        assertEquals(720L, pick(original = 28, shrunk = 720, copy = null))
    }
}
