package kr.co.sandcorp.pickle

import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.test.junit4.createComposeRule
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ScreenThreadTest {
    @get:Rule
    val rule = createComposeRule(screenEffects())

    @Test
    fun 백그라운드에서_바뀐_화면_상태도_메인_스레드에서_받는다() {
        val fake = FakeServer()
        val h = Harness(fake)
        val threads = mutableListOf<Thread>()
        rule.setContent { LaunchedEffect(Unit) { h.controller.screen.collect { threads += Thread.currentThread() } } }
        rule.waitForIdle()

        Thread { h.controller.haveAccount() }.apply { start(); join() }
        rule.waitForIdle()

        assertEquals(listOf(Thread.currentThread(), Thread.currentThread()), threads)
        fake.shutdown()
    }
}
