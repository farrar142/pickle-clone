package app.pickleclone.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlinx.coroutines.test.runTest

class SearchWalkTest {
    private fun peer(errand: String, n: Int) = SearchHit("peer", "", "말 $n", errandId = errand, n = n)

    @Test
    fun 같은_대화의_결과가_나올_때까지_더_받는다() = runTest {
        val cursors = mutableListOf<String?>()
        val find = object : ChatSearch {
            override suspend fun search(query: String, cursor: String?): ApiResult<SearchPage> {
                cursors += cursor
                return ApiResult.Ok(if (cursor == "a") SearchPage(listOf(peer("e2", 1)), "b") else SearchPage(listOf(peer("e1", 1))))
            }

            override suspend fun searchDays(month: String) = ApiResult.Failure(500, null)

            override suspend fun searchDay(date: String) = ApiResult.Failure(500, null)
        }
        val walk = SearchWalk("말", listOf(peer("e1", 2), peer("e2", 2)), "a", peer("e1", 2)).older(find)
        assertEquals(listOf<String?>("a", "b"), cursors)
        assertEquals(peer("e1", 1), walk.current)
        assertFalse(walk.hasOlder)
        assertEquals(peer("e1", 2), walk.newer().current)
    }
}
