package app.pickleclone.call

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class SystemCallAudioTest {
    private val log = mutableListOf<String>()
    private val audio = SystemCallAudio(
        object : CallAudioSession {
            override fun take() {
                log += "take"
            }

            override fun release() {
                log += "release"
            }

            override fun setRunning(running: Boolean) {
                log += "running $running"
            }
        },
    )

    @Test
    fun 통화가_끝나면_소리를_멈춘_채_두고_다음_통화가_다시_맡는다() {
        repeat(2) {
            audio.starting()
            assertTrue(audio.holds)
            audio.activated()
            audio.ended()
            audio.deactivated()
            assertFalse(audio.holds)
        }
        val one = listOf("take", "running true", "running false")
        assertEquals(one + one, log)
    }

    @Test
    fun 통화_중에_세션이_꺼지면_켜질_때까지_멈춘다() {
        audio.starting()
        audio.deactivated()
        assertTrue(audio.holds)
        assertEquals(listOf("take", "running false"), log)
    }

    @Test
    fun 올리지_못한_통화는_바로_세션을_돌려준다() {
        audio.starting()
        audio.failed()
        audio.activated()
        assertFalse(audio.holds)
        assertEquals(listOf("take", "release"), log)
    }

    @Test
    fun 올린_통화가_없으면_끝나도_세션을_건드리지_않는다() {
        audio.ended()
        audio.deactivated()
        assertEquals(emptyList(), log)
    }
}
