package app.pickleclone

import androidx.compose.ui.test.onAllNodesWithContentDescription
import android.os.LocaleList
import android.os.Looper
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import app.pickleclone.protocol.InMemoryOutboxStore
import app.pickleclone.protocol.InMemorySessionStore
import app.pickleclone.protocol.SessionStore
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.SharedPrefsDisplayStore
import app.pickleclone.ui.monthDay
import java.util.Locale
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.android.controller.ActivityController
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** 진짜 앱 조립에 가짜 서버와 로그인된 저장소만 끼운다. */
open class SignedInApp : PickleApp() {
    val fake = FakeServer().apply {
        on("GET", "/v1/me", """{"user":{"id":"u1"},"pickle":{"name":"Pico","readyAt":"2026-12-21T00:00:00Z"},"onboardingStep":"done"}""")
    }

    override val serverUrl: String get() = fake.baseUrl

    override fun newSessionStore(): SessionStore = InMemorySessionStore().apply { save(StoredSession("access", "refresh", "u1")) }

    override fun newOutboxStore() = InMemoryOutboxStore()

    fun languages(path: String) = fake.requests.filter { it.path!!.startsWith(path) }.map { it.getHeader("Accept-Language") }
}

/** 지난 실행에서 일본어를 골라 둔 앱. */
class JapanesePickedApp : SignedInApp() {
    override fun onCreate() {
        SharedPrefsDisplayStore(this).put("language", "Japanese")
        super.onCreate()
    }
}

/** 고른 화면 언어는 앱 전체와 서버 요청에 쓴다(명세 16 §10). 언어를 적용하는 함수는 여기서 부르지 않는다. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = SignedInApp::class, qualifiers = "+ja-rJP")
class LanguageAppTest {
    @get:Rule
    val rule = createEmptyComposeRule()

    private val app get() = ApplicationProvider.getApplicationContext<SignedInApp>()

    @After
    fun shutdown() = app.fake.shutdown()

    @Test
    fun `휴대폰 언어로 첫 요청을 보내고, 고른 언어는 화면과 다음 연결에 바로 쓴다`() {
        val activity = Robolectric.buildActivity(MainActivity::class.java).setup()
        val screen = activity.get()
        await { app.languages("/v1/ws").isNotEmpty() }
        assertEquals("ja", app.fake.requests.first().getHeader("Accept-Language"))

        rule.tab("マイPickle")
        rule.onNodeWithText("画面とデザイン").performScrollTo().performClick()
        click("English")
        rule.onNodeWithText("Display and design").assertExists()
        await { app.languages("/v1/ws").last() == "en" }

        click("한국어")
        rule.onNodeWithText("화면 및 디자인").assertExists()
        await { app.languages("/v1/ws").last() == "ko" }

        click("휴대폰 설정")
        rule.onNodeWithText("画面とデザイン").assertExists()
        await { app.languages("/v1/ws").last() == "ja" }

        // 휴대폰 언어가 바뀌어도 화면을 다시 만들지 않고 따라간다.
        RuntimeEnvironment.setQualifiers("+en-rUS")
        app.onConfigurationChanged(app.resources.configuration)
        activity.configurationChange(app.resources.configuration)
        rule.onNodeWithText("Display and design").assertExists()
        rule.onNodeWithText("Phone setting").performScrollTo().assertIsSelected()
        assertSame(screen, activity.get())
        await { app.languages("/v1/ws").last() == "en" }
    }

    /** 휴대폰은 Activity 를 띄울 때 프로세스 기본 언어를 앱 설정으로 되돌린다. Robolectric 은 하지 않아 여기서 되돌린다. */
    private fun systemResetsLocale() = LocaleList.setDefault(app.resources.configuration.locales)

    private fun launch(): ActivityController<MainActivity> {
        systemResetsLocale()
        return Robolectric.buildActivity(MainActivity::class.java).setup()
    }

    private fun assertDisplayPage(words: Words, case: String) {
        for (text in listOf(words.title, words.textSize, words.myTab)) {
            assertEquals("$case: $text", 1, rule.onAllNodesWithText(text).fetchSemanticsNodes().size)
        }
    }

    private fun openDisplayPage(words: Words) {
        // 첫 실행은 `/v1/me` 의 답이 와야 탭이 있다. 컴포즈의 idle 은 네트워크를 기다리지 않는다.
        await { rule.onAllNodesWithContentDescription(words.myTab).fetchSemanticsNodes().size == 1 }
        rule.tab(words.myTab)
        rule.onNodeWithText(words.title).performScrollTo().performClick()
    }

    private data class Words(val myTab: String, val title: String, val textSize: String)

    @Test
    fun `휴대폰 언어와 고른 언어의 모든 조합이 고른 직후와 다시 켠 뒤에 맞다`() {
        val words = mapOf(
            "ko" to Words("나의 피클", "화면 및 디자인", "글씨 크기"),
            "en" to Words("My Pickle", "Display and design", "Text size"),
            "ja" to Words("マイPickle", "画面とデザイン", "文字サイズ"),
        )
        for ((phone, qualifiers) in listOf("ko" to "+ko-rKR", "en" to "+en-rUS", "ja" to "+ja-rJP")) {
            RuntimeEnvironment.setQualifiers(qualifiers)
            app.onConfigurationChanged(app.resources.configuration)
            for (choice in listOf("Korean" to "한국어", "English" to "English", "Japanese" to "日本語", "System" to null)) {
                val before = words.getValue(app.display.shownLanguage!!)
                val expected = words.getValue(mapOf("Korean" to "ko", "English" to "en", "Japanese" to "ja")[choice.first] ?: phone)
                val case = "휴대폰 $phone, 고른 언어 ${choice.first}"
                var activity = launch()
                openDisplayPage(before)
                click(choice.second ?: mapOf("ko" to "휴대폰 설정", "en" to "Phone setting", "ja" to "端末の設定").getValue(app.display.shownLanguage!!))
                assertDisplayPage(expected, "$case, 고른 직후")

                // 다른 화면에 갔다 돌아온다.
                activity.pause()
                systemResetsLocale()
                activity.resume()
                assertEquals("$case, 돌아온 뒤", expected, words.getValue(Locale.getDefault().language))

                activity.pause().stop().destroy()
                activity = launch()
                openDisplayPage(expected)
                assertDisplayPage(expected, "$case, 다시 켠 뒤")
                activity.pause().stop().destroy()
            }
        }
    }

    /** 푸시·시간대 알림으로만 깨어난 프로세스에는 화면이 없다. */
    @Test
    @Config(sdk = [35], application = JapanesePickedApp::class, qualifiers = "+en-rUS")
    fun `화면 없이 깨어나도 골라 둔 언어로 요청한다`() {
        kotlinx.coroutines.runBlocking { reportTimeZone(app.sessions, app.api) }

        assertEquals(listOf("ja"), app.languages("/v1/me"))
        assertEquals("作業完了", app.inAppLanguage().getString(R.string.push_done))
        assertEquals("12月3日", kotlinx.datetime.LocalDate(2026, 12, 3).monthDay())
    }

    private fun click(text: String) = rule.onNodeWithText(text).performScrollTo().performClick()

    private fun await(done: () -> Boolean) = rule.waitUntil(5_000) {
        shadowOf(Looper.getMainLooper()).idle()
        done()
    }
}
