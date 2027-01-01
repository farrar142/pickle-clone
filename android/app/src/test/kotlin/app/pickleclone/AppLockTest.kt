package app.pickleclone

import app.pickleclone.protocol.AccountSecurity
import app.pickleclone.ui.SecurityPolicy
import androidx.lifecycle.Lifecycle
import android.app.Activity
import android.app.KeyguardManager
import android.content.Intent
import android.os.Build
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.protocol.CardSnapshot
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatState
import app.pickleclone.push.PushNotifier
import app.pickleclone.ui.AppLock
import app.pickleclone.ui.CardsUi
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.DeviceUnlock
import app.pickleclone.ui.DisplayStore
import app.pickleclone.ui.LOCK_AFTER_MS
import app.pickleclone.ui.LocalAppLock
import app.pickleclone.ui.LocalDeviceUnlock
import app.pickleclone.ui.LockLayer
import java.io.File
import java.time.Duration
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowActivity
import org.robolectric.shadows.ShadowDialog
import org.robolectric.shadows.ShadowSystemClock
import org.robolectric.util.ReflectionHelpers

private class MemoryStore(vararg entries: Pair<String, String>) : DisplayStore {
    private val values = mutableMapOf(*entries)

    override fun get(key: String): String? = values[key]

    override fun put(key: String, value: String) {
        values[key] = value
    }
}

/** 묻는 것을 세고, [answer] 가 있으면 곧바로 답한다. */
private class FakeUnlock(var answer: Boolean? = null, var secure: Boolean = true) : DeviceUnlock {
    var asked = 0

    @Composable
    override fun Prompt(title: String, onResult: (Boolean) -> Unit) {
        LaunchedEffect(Unit) {
            asked++
            answer?.let(onResult)
        }
    }

    @Composable
    override fun secureCheck(): () -> Boolean = { secure }
}

class AppLockTest {
    private var time = 0L
    private val store = MemoryStore()
    private fun lock() = AppLock(store) { time }

    private fun AppLock.away(ms: Long) {
        leave()
        time += ms
        comeBack()
    }

    @Test
    fun 뒤로_간_지_1분이_지나야_잠그고_새_프로세스는_잠겨_있다() {
        val lock = lock()
        lock.away(LOCK_AFTER_MS)
        assertFalse("꺼져 있으면 잠그지 않는다", lock.locked)
        lock.chooseEnabled(true)
        assertFalse(lock.locked)
        lock.away(LOCK_AFTER_MS - 1)
        assertFalse(lock.locked)
        lock.away(LOCK_AFTER_MS)
        assertTrue(lock.locked)
        assertTrue(lock().locked)
    }

    @Test
    fun 본인_확인은_처음_본_때부터_정한_날이_지나면_다시_한다() {
        var wall = 1_000L
        fun process() = AppLock(store, wall = { wall }) { time }
        val day = 86_400_000L
        process().look(secure = true)
        wall += 30 * day - 1
        assertFalse(process().locked)
        wall += 1
        val lock = process()
        assertTrue("새로 뜬 앱은 보기 전부터 잠겨 있다", lock.locked)
        val opened = mutableListOf<Int>()
        lock.afterUnlock { opened += 1 }
        assertEquals(emptyList<Int>(), opened)
        lock.unlock()
        assertEquals(listOf(1), opened)
        assertFalse(process().locked)
        wall -= 1
        assertTrue("시계를 뒤로 돌리면 다시 묻는다", process().locked)
        lock.clear()
        assertFalse(process().locked)
    }

    @Test
    fun 화면_잠금을_켜야_하는_계정은_오프라인으로_새로_떠도_막는다() {
        AppLock(store) { time }.require(30, screenLock = true)
        val lock = AppLock(store) { time }
        lock.look(secure = false)
        assertTrue(lock.needsScreenLock)
        lock.look(secure = true)
        assertFalse(lock.locked)
    }

    @Test
    fun 통화가_앞에_있으면_잠그지_않는다() {
        val lock = lock().apply { chooseEnabled(true) }
        lock.busy = { true }
        lock.away(LOCK_AFTER_MS * 10)
        assertFalse(lock.locked)
    }

    @Test
    fun 잠긴_동안_받은_것은_해제_뒤에_열고_로그아웃하면_버린다() {
        val lock = lock().apply { chooseEnabled(true) }
        val opened = mutableListOf<Int>()
        lock.leave()
        time += LOCK_AFTER_MS
        // 앞으로 왔다는 알림보다 먼저 온 링크도 미룬다.
        lock.afterUnlock { opened += 1 }
        assertTrue(lock.locked)
        assertEquals(emptyList<Int>(), opened)
        lock.unlock()
        assertEquals(listOf(1), opened)
        lock.away(LOCK_AFTER_MS)
        lock.afterUnlock { opened += 2 }
        lock.chooseHideScreen(true)
        lock.clear()
        assertEquals(listOf(1), opened)
        assertFalse(lock.locked || lock.enabled || lock.hideScreen)
        assertFalse(lock().enabled || lock().hideScreen)
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class LockLayerTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private var time = 0L
    private val lock = AppLock(MemoryStore()) { time }.apply { chooseEnabled(true) }
    private val unlock = FakeUnlock()
    private var dialog by mutableStateOf(false)

    private fun show() = rule.setContent {
        PickleTheme {
            CompositionLocalProvider(LocalDeviceUnlock provides unlock, LocalAppLock provides lock) {
                LockLayer(lock, onLeaveApp = {}) {
                    var count by rememberSaveable { mutableStateOf(0) }
                    var picked by rememberSaveable { mutableStateOf("고른 것 없음") }
                    val picker = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
                        if (it.resultCode == Activity.RESULT_OK) picked = "파일을 골랐다"
                    }
                    androidx.compose.foundation.layout.Column {
                        TextButton({ count++ }) { Text("눌림 $count") }
                        TextButton({ picker.launch(Intent("pick")) }) { Text("고르기") }
                        Text(picked)
                    }
                    if (dialog) PickleConfirmDialog(title = "열린 대화상자", confirm = "네", dismiss = "아니요", onConfirm = {}, onDismiss = {})
                }
            }
        }
    }

    private fun comeBackAfterAMinute() {
        lock.leave()
        time += LOCK_AFTER_MS
        lock.comeBack()
        rule.waitForIdle()
    }

    @Test
    fun 잠긴_동안_아래_내용은_화면_읽기에_없다() {
        show()
        rule.onNodeWithText("눌림 0").performClick()
        comeBackAfterAMinute()
        rule.onNodeWithText("눌림 1").assertDoesNotExist()
        rule.onNodeWithText("고르기").assertDoesNotExist()
        rule.runOnIdle { lock.unlock() }
        rule.onNodeWithText("눌림 1").assertExists()
    }

    @Test
    fun 고르기_창에서_1분_뒤_돌아와도_고른_결과와_화면_상태가_남는다() {
        show()
        rule.onNodeWithText("눌림 0").performClick()
        rule.onNodeWithText("고르기").performClick()
        rule.waitForIdle()
        comeBackAfterAMinute()
        rule.onNodeWithText("잠겨 있어요").assertExists()
        val request = shadowOf(rule.activity).nextStartedActivityForResult
        shadowOf(rule.activity).receiveResult(request.intent, Activity.RESULT_OK, Intent())
        rule.waitForIdle()
        rule.onNodeWithText("잠금 풀기").assertExists()
        rule.runOnIdle { lock.unlock() }
        rule.onNodeWithText("잠겨 있어요").assertDoesNotExist()
        rule.onNodeWithText("눌림 1").assertExists()
        rule.onNodeWithText("파일을 골랐다").assertExists()
    }

    @Test
    fun 덮개는_열린_대화상자보다_위이고_뒤늦게_뜬_창에는_다시_올라온다() {
        dialog = true
        show()
        rule.waitForIdle()
        val under = ShadowDialog.getLatestDialog()
        // 풀지 못한 뒤에야 다시 올린다: 인증 창이 초점을 가진 동안은 건드리지 않는다.
        unlock.answer = false
        comeBackAfterAMinute()
        val cover = ShadowDialog.getLatestDialog()
        assertNotSame(under, cover)
        assertTrue(cover.isShowing)
        rule.runOnUiThread {
            cover.window!!.windowFocus(true)
        }
        rule.waitForIdle()
        rule.runOnUiThread { cover.window!!.windowFocus(false) }
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(500)
        rule.waitForIdle()
        assertNotSame(cover, ShadowDialog.getLatestDialog())
        rule.onNodeWithText("잠겨 있어요").assertExists()
    }

    @Test
    fun 인증에_성공하면_풀리고_실패하면_단추로_다시_묻는다() {
        unlock.answer = false
        show()
        comeBackAfterAMinute()
        assertEquals(1, unlock.asked)
        rule.onNodeWithText("잠겨 있어요").assertExists()
        unlock.answer = true
        rule.onNodeWithText("잠금 풀기").performClick()
        rule.onNodeWithText("잠겨 있어요").assertDoesNotExist()
        assertEquals(2, unlock.asked)
    }

    @Test
    fun 걸려_온_통화는_덮개_위에_뜨고_그동안_묻지_않는다() {
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalDeviceUnlock provides unlock) {
                    LockLayer(lock, onLeaveApp = {}, aboveShown = true, above = { Text("걸려 온 전화") }) { Text("채팅") }
                }
            }
        }
        comeBackAfterAMinute()
        rule.onNodeWithText("걸려 온 전화").assertExists()
        assertEquals(0, unlock.asked)
    }
}

/** 화면 카드로 「보안」을 열고 스위치를 바꾼다. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class SecurityScreenTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val lock = AppLock(MemoryStore()) { 0L }
    private val unlock = FakeUnlock(secure = false)

    @Test
    fun 카드로_보안을_열고_잠금은_인증해야_바뀐다() {
        val bundle = parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/screen-card.bundle.json").readText())!!
        val card = ChatItem("m:s", "s", null, "pickle", "card", Json.parseToJsonElement("""{"cardId":"s","bundleRef":"screen-card@1"}""").jsonObject, 1)
        val snap = CardSnapshot(Json.parseToJsonElement("""{"target":"security","text":"아직 바뀌지 않았어요.","buttonLabel":"보안 열기"}"""), 1)
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalDeviceUnlock provides unlock, LocalAppLock provides lock) {
                    ChatHomeScreen("삐뺘", ChatState(items = listOf(card), loaded = true, cards = mapOf("s" to snap)), {}, { _, _ -> }, {}, cards = CardsUi(mapOf("screen-card@1" to bundle), holdMillis = 0))
                }
            }
        }
        rule.onNodeWithText("보안 열기").performClick()
        rule.onNodeWithText("앱 잠금").performClick()
        rule.onNodeWithText("휴대폰에 잠금을 먼저 설정해 주세요").assertExists()
        assertFalse(lock.enabled)
        assertEquals(0, unlock.asked)

        unlock.secure = true
        rule.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        rule.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        rule.onNodeWithText("휴대폰에 잠금을 먼저 설정해 주세요").assertDoesNotExist()
        unlock.answer = false
        rule.onNodeWithText("앱 잠금").performClick()
        rule.waitForIdle()
        assertFalse(lock.enabled)
        unlock.answer = true
        rule.onNodeWithText("앱 잠금").performClick()
        rule.waitForIdle()
        assertTrue(lock.enabled)
        unlock.answer = false
        rule.onNodeWithText("앱 잠금").performClick()
        rule.waitForIdle()
        assertTrue("끌 때도 인증한다", lock.enabled)
        unlock.answer = true
        rule.onNodeWithText("앱 잠금").performClick()
        rule.waitForIdle()
        assertFalse(lock.enabled)
        assertEquals(4, unlock.asked)

        rule.onNodeWithText("화면 가리기").performClick()
        assertTrue(lock.hideScreen)
    }
}

/** 진짜 앱 조립에서 잠금·가리기가 화면 수명에 붙는지 본다. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = SignedInApp::class)
class AppLockActivityTest {
    @get:Rule
    val rule = createEmptyComposeRule()

    private val app get() = ApplicationProvider.getApplicationContext<SignedInApp>()

    private fun secure() = shadowOf(app.getSystemService(KeyguardManager::class.java)).setIsDeviceSecure(true)

    private fun MainActivity.secureFlag() = window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0

    @Test
    fun 화면_가리기를_켜면_앱_전체가_FLAG_SECURE_다() {
        val screen = Robolectric.buildActivity(MainActivity::class.java).setup()
        rule.waitForIdle()
        assertFalse(screen.get().secureFlag())
        app.lock.chooseHideScreen(true)
        rule.waitForIdle()
        assertTrue(screen.get().secureFlag())
        app.lock.chooseHideScreen(false)
        rule.waitForIdle()
        assertFalse(screen.get().secureFlag())
    }

    @Test
    @Config(sdk = [35], shadows = [RecentsShadow::class])
    fun 앱_잠금을_켜_두면_앱_전환_화면에_찍히지_않는다() {
        app.lock.chooseEnabled(true)
        val screen = Robolectric.buildActivity(MainActivity::class.java).setup()
        fun recents() = Shadow.extract<RecentsShadow>(screen.get()).recentsScreenshot
        rule.waitForIdle()
        assertEquals(false, recents())
        assertFalse("캡처는 막지 않는다", screen.get().secureFlag())
        screen.recreate()
        rule.waitForIdle()
        assertEquals(false, recents())
        app.lock.chooseEnabled(false)
        rule.waitForIdle()
        assertEquals(true, recents())
    }

    @Test
    fun 앱_잠금을_켜_두면_앞에서_물러난_동안_화면을_덮는다() {
        val screen = Robolectric.buildActivity(MainActivity::class.java).setup()
        rule.waitForIdle()
        fun covered(want: Boolean) {
            rule.waitForIdle()
            assertEquals(want, ShadowDialog.getShownDialogs().any { it.isShowing })
        }
        screen.pause()
        covered(false)
        screen.resume()
        app.lock.chooseEnabled(true)
        covered(false)
        screen.pause()
        covered(true)
        screen.resume()
        covered(false)
    }

    @Test
    fun 안드로이드_13_아래는_앱_잠금이_FLAG_SECURE_를_켜고_화면_가리기의_것은_지우지_않는다() {
        val sdk = Build.VERSION.SDK_INT
        ReflectionHelpers.setStaticField(Build.VERSION::class.java, "SDK_INT", 32)
        try {
            val screen = Robolectric.buildActivity(MainActivity::class.java).setup()
            fun secured(change: () -> Unit): Boolean {
                change()
                rule.waitForIdle()
                return screen.get().secureFlag()
            }
            assertTrue(secured { app.lock.chooseEnabled(true) })
            assertTrue(secured { app.lock.chooseHideScreen(true) })
            assertTrue(secured { app.lock.chooseEnabled(false) })
            assertTrue(secured { app.lock.chooseEnabled(true) })
            assertTrue(secured { app.lock.chooseHideScreen(false) })
            assertFalse(secured { app.lock.chooseEnabled(false) })
        } finally {
            ReflectionHelpers.setStaticField(Build.VERSION::class.java, "SDK_INT", sdk)
        }
    }

    @Test
    fun 뒤로_갔다_1분_뒤_오면_잠기고_알림은_해제_뒤에_연다() {
        secure()
        val screen = Robolectric.buildActivity(MainActivity::class.java).setup()
        rule.waitForIdle()
        app.lock.chooseEnabled(true)
        screen.recreate()
        ShadowSystemClock.advanceBy(Duration.ofMinutes(2))
        assertFalse("다시 만든 것은 뒤로 간 것이 아니다", app.lock.locked)
        screen.pause().stop()
        ShadowSystemClock.advanceBy(Duration.ofSeconds(61))
        val before = app.controller.chatRequests.value
        screen.newIntent(Intent(app, MainActivity::class.java).setAction(PushNotifier.ACTION_OPEN_CHAT))
        screen.restart().start().resume()
        rule.waitForIdle()
        assertTrue(app.lock.locked)
        assertEquals(before, app.controller.chatRequests.value)
        app.lock.unlock()
        assertEquals(before + 1, app.controller.chatRequests.value)
    }
}

/** 앱 전환 화면 설정은 읽을 길이 없어 호출을 받아 둔다. */
@Implements(Activity::class)
class RecentsShadow : ShadowActivity() {
    var recentsScreenshot: Boolean? = null

    @Implementation(minSdk = 33)
    fun setRecentsScreenshotEnabled(enabled: Boolean) {
        recentsScreenshot = enabled
    }
}

/** Robolectric 은 창 초점을 옮기지 않는다. 기기가 창에 알리는 것과 같은 길(ViewTreeObserver)로 알린다. */
private fun android.view.Window.windowFocus(focused: Boolean) {
    decorView.dispatchWindowFocusChanged(focused)
    android.view.ViewTreeObserver::class.java
        .getDeclaredMethod("dispatchOnWindowFocusChange", Boolean::class.javaPrimitiveType)
        .apply { isAccessible = true }
        .invoke(decorView.viewTreeObserver, focused)
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class SecurityCheckTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private var wall = 0L
    private val store = MemoryStore()
    private val unlock = FakeUnlock()
    private var signedOut = 0

    private fun show(lock: AppLock, policy: AccountSecurity) = rule.setContent {
        PickleTheme {
            CompositionLocalProvider(LocalDeviceUnlock provides unlock) {
                LockLayer(lock, onLeaveApp = {}, onSignOut = { signedOut++ }) {
                    SecurityPolicy(lock) { policy }
                    Text("내용")
                }
            }
        }
    }

    private fun lock() = AppLock(store, wall = { wall }) { 0L }

    @Test
    fun 주기가_지나면_덮고_취소해도_다시_눌러_확인한다() {
        lock().look(secure = true)
        wall = 31 * 86_400_000L
        unlock.answer = false
        val lock = lock()
        show(lock, AccountSecurity(30, false))
        rule.onNodeWithText("본인 확인이 필요해요").assertExists()
        assertEquals(1, unlock.asked)
        unlock.answer = true
        rule.onNodeWithText("확인").performClick()
        rule.waitForIdle()
        assertFalse(lock.locked)
        assertEquals(2, unlock.asked)
    }

    @Test
    fun 지킬_것이_있는데_화면_잠금이_없으면_켜라고_한다() {
        unlock.secure = false
        show(lock(), AccountSecurity(30, true))
        rule.onNodeWithText("휴대폰 화면 잠금을 켜고 다시 로그인해 주세요.").assertExists()
        rule.onNodeWithText("로그아웃").performClick()
        assertEquals(1, signedOut)
        assertEquals(0, unlock.asked)
    }

    @Test
    fun 지킬_것이_없으면_화면_잠금_없이_쓴다() {
        unlock.secure = false
        val lock = lock()
        show(lock, AccountSecurity(30, false))
        rule.waitForIdle()
        assertFalse(lock.locked)
    }
}
