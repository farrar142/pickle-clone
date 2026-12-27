package app.pickleclone.protocol

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class LoginBrowserTest {
    private val server = "https://pickle.example.test"

    @Test
    fun 콜백은_서버_호스트의_것만_받는다() {
        assertTrue(fromServer("$server/app/ticket?t=x", server))
        assertTrue(fromServer("pickleclone-dev://pickle.example.test/app/ticket?t=x", server))
        assertFalse(fromServer("https://other.example.test/app/ticket?t=x", server))
        assertFalse(fromServer("https://pickle%2Eexample.test/app/ticket?t=x", server))
        assertFalse(fromServer("pickleclone-dev:app/ticket", server))
    }
}
