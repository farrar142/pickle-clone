package app.pickleclone

import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import app.pickleclone.ui.widget.SoundAction
import app.pickleclone.ui.widget.SoundController
import app.pickleclone.ui.widget.SoundOutput
import app.pickleclone.ui.widget.SoundState
import app.pickleclone.ui.widget.SoundTrack
import app.pickleclone.ui.widget.synthesize
import app.pickleclone.widget.LargeWidget
import app.pickleclone.widget.SoundPrefs
import app.pickleclone.widget.SoundService
import app.pickleclone.widget.updateWidgets
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** 위젯의 배경음악·소리·음량·타이머(명세 21 §16.32). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = SignedInApp::class, qualifiers = "+ko-rKR")
class WidgetSoundTest {
    private val app get() = ApplicationProvider.getApplicationContext<SignedInApp>()

    @After
    fun shutdown() = app.fake.shutdown()

    private class FakeOutput : SoundOutput {
        val playing = mutableMapOf<SoundTrack, Float>()
        var chimes = 0
        var left: Long? = null
        private var due: (() -> Unit)? = null

        override fun play(track: SoundTrack, volume: Float) { playing[track] = volume }
        override fun stop(track: SoundTrack) { playing.remove(track) }
        override fun chime(volume: Float) { chimes++ }
        var releases = 0
        override fun release() { releases++ }
        override fun after(millis: Long?, block: () -> Unit) {
            left = millis
            due = block.takeIf { millis != null }
        }

        fun elapse() = due!!.also { due = null }()
    }

    @Test
    fun `음악·소리·음량을 누른 대로 틀고, 타이머가 끝나면 모두 끄고 한 번 울린다`() {
        val output = FakeOutput()
        var state = SoundState()
        var ended = 0
        val controller = SoundController(output, { 1_000L }, { state }, { state = it }, { ended++ })

        controller.handle(SoundAction.Timer)
        assertEquals(setOf(SoundTrack.Silence), output.playing.keys)
        assertEquals(15 * 60_000L, output.left)

        controller.handle(SoundAction.Music)
        controller.handle(SoundAction.Ambient)
        assertEquals(setOf(SoundTrack.Music, SoundTrack.Rain), output.playing.keys)
        controller.handle(SoundAction.Ambient)
        assertEquals(setOf(SoundTrack.Music, SoundTrack.Waves), output.playing.keys)
        repeat(9) { controller.handle(SoundAction.VolumeUp) }
        assertEquals(1f, output.playing[SoundTrack.Music])
        repeat(9) { controller.handle(SoundAction.VolumeDown) }
        assertEquals(0.2f, output.playing[SoundTrack.Waves])

        // 다른 소리가 끼어들면 소리만 끄고 타이머는 둔다.
        controller.silence()
        assertEquals(setOf(SoundTrack.Silence), output.playing.keys)
        assertEquals(15, state.timerMinutes)

        // 프로세스가 새로 떠도 위젯에 보이던 것에 적용한다.
        state = SoundState(music = true, timerMinutes = 30, timerEndsAt = 5_000, volume = 1)
        val fresh = SoundController(output, { 1_000L }, { state }, { state = it }, { ended++ })
        fresh.handle(SoundAction.Music)
        assertEquals(false, state.music)
        assertEquals(30, state.timerMinutes)

        output.elapse()
        assertTrue(output.playing.isEmpty())
        assertEquals(1, output.chimes)
        assertEquals(1, ended)
        assertEquals(SoundState(volume = 1), state)
        assertEquals(state, SoundState.fromValues(state.toValues()))
    }

    @Test
    fun `통화가 시작되면 소리를 멈추고 타이머는 두며, 통화 중 버튼은 소리를 바꾸지 않는다`() {
        val output = FakeOutput()
        var state = SoundState()
        val controller = SoundController(output, { 1_000L }, { state }, { state = it })
        controller.handle(SoundAction.Music)
        controller.handle(SoundAction.Timer)

        controller.callStarted()
        assertTrue(output.playing.isEmpty())
        assertEquals(false, state.music)
        assertEquals(15, state.timerMinutes)
        assertEquals(1, output.releases)

        controller.handle(SoundAction.Music)
        controller.handle(SoundAction.Ambient)
        controller.handle(SoundAction.Timer)
        assertTrue(output.playing.isEmpty())
        assertEquals(false, state.music)
        assertEquals(null, state.ambient)
        assertEquals(30, state.timerMinutes)
        assertEquals(30 * 60_000L, output.left)
        assertEquals(1, output.releases)

        controller.callEnded()
        assertEquals(setOf(SoundTrack.Silence), output.playing.keys)
    }

    @Test
    fun `기본 위젯의 버튼이 서비스를 부르고, 상태가 위젯에 보인다`() {
        val widgets = shadowOf(AppWidgetManager.getInstance(app))
        val id = widgets.createWidget(LargeWidget::class.java, R.layout.widget_large)
        AppWidgetManager.getInstance(app).updateAppWidgetOptions(id, Bundle().apply { putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 300) })
        updateWidgets(app)
        fun view(child: Int): View = widgets.getViewFor(id).findViewById(child)
        fun text(child: Int) = (view(child) as TextView).text.toString()
        assertEquals("음악", text(R.id.widget_music))
        assertEquals("음량 3", text(R.id.widget_volume))

        view(R.id.widget_music).performClick()
        val started: Intent = shadowOf(app).nextStartedService
        assertNotNull(started)
        assertEquals(SoundService::class.java.name, started.component?.className)
        assertTrue(started.action!!.endsWith(".${SoundAction.Music.key}"))

        SoundPrefs(app).save(SoundState(music = true, ambient = SoundTrack.Rain, volume = 4, timerMinutes = 30, timerEndsAt = System.currentTimeMillis() + 60_000))
        assertEquals("음악 ♪", text(R.id.widget_music))
        assertEquals("빗소리", text(R.id.widget_sound))
        assertEquals("30분", text(R.id.widget_timer))
        assertEquals(View.VISIBLE, view(R.id.widget_countdown).visibility)
        assertEquals("음량 줄이기", view(R.id.widget_volume_down).contentDescription)
    }

    @Test
    fun `음원은 비어 있지 않은 WAV 다`() {
        for (track in SoundTrack.entries) {
            val wav = synthesize(track)
            assertEquals("RIFF", wav.decodeToString(0, 4))
            assertTrue(wav.size > 40_000)
        }
    }
}
