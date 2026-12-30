package app.pickleclone

import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.junit4.createComposeRule
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.ui.widget.WidgetScreen
import app.pickleclone.ui.widget.WidgetPin
import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.widget.ImageView
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import app.pickleclone.protocol.PickleLook
import app.pickleclone.ui.widget.WidgetOpen
import app.pickleclone.widget.AndroidWidgetPin
import app.pickleclone.widget.AndroidWidgetSnapshot
import app.pickleclone.widget.LargeWidget
import app.pickleclone.widget.SmallWidget
import app.pickleclone.widget.WidgetEntryActivity
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Rule
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** 홈 화면 위젯(명세 19 §3). 진짜 앱 조립으로 본다. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = SignedInApp::class, qualifiers = "+ko-rKR")
class WidgetTest {
    private val app get() = ApplicationProvider.getApplicationContext<SignedInApp>()
    private val snapshot by lazy { AndroidWidgetSnapshot(app) }
    private val widgets get() = shadowOf(AppWidgetManager.getInstance(app))

    @get:Rule
    val rule = createComposeRule()

    @After
    fun shutdown() = app.fake.shutdown()

    private fun small() = widgets.createWidget(SmallWidget::class.java, R.layout.widget_small)

    private fun large() = widgets.createWidget(LargeWidget::class.java, R.layout.widget_large)

    private fun view(id: Int, child: Int): View = widgets.getViewFor(id).findViewById(child)

    private fun text(id: Int, child: Int) = view(id, child).let { (it as TextView).text.toString() }

    private fun background(id: Int) = shadowOf(view(id, R.id.widget_root).background).createdFromResId

    private fun picture(id: Int) = shadowOf((view(id, R.id.widget_picture) as ImageView).drawable).createdFromResId

    private val png = java.util.Base64.getDecoder().decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")

    @Test
    fun `스냅샷이 없으면 기본 모습과 피클이고, 쓰면 따라가고, 지우면 돌아온다`() {
        for (id in listOf(small(), large())) {
            assertEquals("피클", text(id, R.id.widget_name))
            assertEquals(R.drawable.widget_bg, background(id))
            assertEquals(R.drawable.widget_pickle, picture(id))
            assertEquals("대화", text(id, R.id.widget_chat))
            assertEquals("통화", text(id, R.id.widget_call))
            assertEquals("피클과 대화", view(id, R.id.widget_chat).contentDescription)
            assertEquals("피클에게 전화", view(id, R.id.widget_call).contentDescription)

            snapshot.write("민지", PickleLook(kind = "plain", color = "blue"), png)
            assertEquals("민지", text(id, R.id.widget_name))
            assertEquals(R.drawable.widget_bg_blue, background(id))
            assertNotEquals(R.drawable.widget_pickle, picture(id))
            assertEquals("민지와 대화", view(id, R.id.widget_chat).contentDescription)

            // 모양이 있는 모습은 기본 표면색이다.
            snapshot.write("Pico", PickleLook(kind = "shape", color = "blue"), png)
            assertEquals(R.drawable.widget_bg, background(id))

            snapshot.clear()
            assertEquals("피클", text(id, R.id.widget_name))
            assertEquals(R.drawable.widget_pickle, picture(id))
        }
    }

    @Test
    fun `로그아웃하면 컨트롤러 없이도 사본을 지운다`() = runBlocking {
        val id = large()
        snapshot.write("민지", null, null)

        app.sessions.signOut()

        assertEquals("피클", text(id, R.id.widget_name))
    }

    @Test
    fun `글자를 가장 크게 해도 2×1 은 이름만 숨기고 두 버튼은 48dp 를 지킨다`() {
        val id = small()
        RuntimeEnvironment.setFontScale(2f)
        app.onConfigurationChanged(app.resources.configuration)

        assertEquals(View.GONE, view(id, R.id.widget_name).visibility)
        val root = widgets.getViewFor(id)
        val density = app.resources.displayMetrics.density
        fun px(dp: Int) = View.MeasureSpec.makeMeasureSpec((dp * density).toInt(), View.MeasureSpec.EXACTLY)
        root.measure(px(150), px(80))
        root.layout(0, 0, root.measuredWidth, root.measuredHeight)
        for (button in listOf(R.id.widget_chat, R.id.widget_call)) {
            val v = view(id, button)
            assert(v.width >= (48 * density).toInt() && v.height >= (48 * density).toInt()) { "${v.width}×${v.height}" }
        }
        val large = large()
        assertEquals(View.VISIBLE, view(large, R.id.widget_name).visibility)
    }

    /** 위젯의 [child] 를 눌러 뜨는 화면의 인텐트. */
    private fun press(id: Int, child: Int): Intent {
        view(id, child).performClick()
        return shadowOf(app).nextStartedActivity
    }

    private fun enter(intent: Intent, saved: Bundle? = null): Activity {
        val entry = Robolectric.buildActivity(WidgetEntryActivity::class.java, intent)
        return (if (saved == null) entry.create() else entry.create(saved)).get()
    }

    private val asked get() = app.controller.widgetRequests.pending.value?.open

    @Test
    fun `몸통과 대화는 채팅, 통화는 통화이고 받는 화면은 바로 끝난다`() {
        val id = large()
        val want = mapOf(R.id.widget_root to WidgetOpen.Chat, R.id.widget_chat to WidgetOpen.Chat, R.id.widget_call to WidgetOpen.Call)
        for ((child, open) in want) {
            val intent = press(id, child)
            assertEquals(WidgetEntryActivity::class.java.name, intent.component!!.className)
            val entry = enter(intent)
            assertEquals(open, asked)
            assert(entry.isFinishing)
            assertEquals(MainActivity::class.java.name, shadowOf(app).nextStartedActivity.component!!.className)
            app.controller.widgetRequests.clear()
        }
        assertNotEquals(press(id, R.id.widget_chat).action, press(id, R.id.widget_call).action)
    }

    @Test
    fun `최근 앱에서 다시 열거나 되살린 것은 걸지 않는다`() {
        val call = press(large(), R.id.widget_call)

        enter(Intent(call).addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY))
        assertNull(asked)
        enter(call, Bundle())
        assertNull(asked)
    }

    @Test
    fun `MainActivity 에 직접 넣은 action·extra 로는 통화가 없다`() {
        val action = press(large(), R.id.widget_call).action
        val intent = Intent(app, MainActivity::class.java).setAction(action).putExtra("open", "Call")

        Robolectric.buildActivity(MainActivity::class.java, intent).setup().newIntent(intent)

        assertNull(asked)
    }

    @Test
    fun `고정을 지원하면 2×2 를 요청하고, 아니면 지원하지 않는다고 알린다`() {
        val pin = AndroidWidgetPin(app)
        widgets.setRequestPinAppWidgetSupported(false)
        assertEquals(false, pin.supported)
        widgets.setRequestPinAppWidgetSupported(true)
        assertEquals(true, pin.supported)
        pin.request()
    }

    @Test
    fun 계정이_지워지면_안내를_닫기_전에_위젯이_비워진다() = runBlocking {
        val id = large()
        snapshot.write("민지", null, null)

        app.sessions.markDeleted("u1")

        assertEquals("피클", text(id, R.id.widget_name))
    }

    @Test
    fun 앱에서_고정할_수_없으면_추가_버튼_없이_방법만_보인다() {
        val pin = object : WidgetPin {
            override val supported = false
            override fun request() = Unit
        }
        rule.setContent { PickleTheme { WidgetScreen("콩이", pin) } }
        rule.onNodeWithText("홈 화면을 길게 눌러", substring = true).assertExists()
        rule.onNodeWithText("홈 화면에 추가").assertDoesNotExist()
    }
}
