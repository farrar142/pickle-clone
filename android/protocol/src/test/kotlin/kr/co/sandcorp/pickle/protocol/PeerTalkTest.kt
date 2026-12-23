package kr.co.sandcorp.pickle.protocol

import org.junit.Assert.assertEquals
import org.junit.Test

class PeerTalkTest {
    @Test
    fun 답하지_않기는_text_null_을_글자_그대로_보낸다() {
        assertEquals("""{"text":null}""", questionAnswerBody(null))
        assertEquals("""{"text":"국수"}""", questionAnswerBody("국수"))
    }
}
