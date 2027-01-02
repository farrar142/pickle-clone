package app.pickleclone.protocol

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class OtherBuildTest {
    private val prod = "https://pickle.example.com"
    private val staging = "http://staging.example.com:55400"

    private fun inProd(url: String?) = OtherBuild(staging, staging = true).owns(url, prod)

    private fun inStaging(url: String?) = OtherBuild(prod, staging = false).owns(url, staging)

    @Test
    fun 운영_앱은_스테이징의_링크를_가려낸다() {
        listOf("/app/ticket?t=a", "/app/connect?t=a", "/add/abc", "/join/ABC-123", "/u/abcdefghijkl").forEach {
            assertTrue(inProd(staging + it), it)
        }
        assertTrue(inProd("pickleclone-dev://staging.example.com:55400/app/ticket?t=a"))
    }

    @Test
    fun 스테이징_앱은_운영의_링크를_가려낸다() {
        assertTrue(inStaging("$prod/join/ABC"))
        assertTrue(inStaging(" https://PICKLE.example.com:443/add/abc "))
    }

    @Test
    fun 내_링크와_남의_주소는_아니다() {
        assertFalse(inProd("$prod/join/ABC"))
        assertFalse(inStaging("$staging/join/ABC"))
        listOf(null, "", "pickle://chat", "pickle://draft?text=a", "https://other.example.com/join/ABC", "$staging/", "$staging/join/", "$staging/help").forEach {
            assertFalse(inProd(it), it.toString())
        }
    }

    @Test
    fun 같은_호스트는_포트로_가린다() {
        val other = OtherBuild("https://pickle.example.com:8443", staging = true)
        assertTrue(other.owns("https://pickle.example.com:8443/add/abc", prod))
        assertFalse(other.owns("$prod/add/abc", prod))
    }

    @Test
    fun 다른_빌드의_주소가_없거나_내_서버와_같으면_가려내지_않는다() {
        assertFalse(OtherBuild("", staging = true).owns("$staging/join/ABC", prod))
        assertFalse(OtherBuild(prod, staging = true).owns("$prod/join/ABC", prod))
    }
}
