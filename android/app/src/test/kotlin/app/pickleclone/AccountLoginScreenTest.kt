package app.pickleclone

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.StoredSession
import app.pickleclone.ui.AccountLoginUi
import app.pickleclone.ui.LocalAccountLogin
import app.pickleclone.ui.MyTab
import app.pickleclone.ui.NotificationSetting
import app.pickleclone.ui.PermissionUi
import java.io.File
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** 「나의 피클」 → 「로그인」. 그림은 `-Ppickle.screenshotDir` 를 줄 때만 남긴다. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xhdpi")
class AccountLoginScreenTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>(screenEffects())

    private val fake = FakeServer()
    private val h = Harness(fake)

    @After
    fun tearDown() = fake.shutdown()

    private fun save(name: String) {
        rule.waitForIdle()
        val view = rule.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        val dir = System.getProperty("pickle.screenshotDir").orEmpty()
        if (dir.isEmpty()) return
        File(dir).mkdirs()
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun tap(text: String) {
        val node = rule.onNodeWithText(text)
        runCatching { node.performScrollTo() }
        node.performClick()
    }

    private fun waitFor(text: String) = rule.waitUntil(5_000) { rule.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }

    private fun waitForField(label: String) =
        rule.waitUntil(5_000) { rule.onAllNodesWithContentDescription(label).fetchSemanticsNodes().isNotEmpty() }

    private fun walk(suffix: String) {
        h.store.save(StoredSession("a1", "r1", "u1"))
        fake.on("GET", "/v1/auth/password/status", """{"email":"me@example.com","recoveryCodesLeft":2}""")
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalAccountLogin provides AccountLoginUi(h.controller.accountLogin) {}) {
                    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                        MyTab({}, { emptyList() }, NotificationSetting(), "콩이", PermissionUi(), {})
                    }
                }
            }
        }
        tap("계정 보호")
        waitFor("복구 코드 2개 남음")
        save("account-01-protect$suffix")
        tap("로그인")
        waitFor("me@example.com")
        save("account-02-login$suffix")
        tap("비밀번호 바꾸기")
        waitForField("지금 비밀번호")
        save("account-03-change$suffix")
        h.controller.accountLogin.open(AccountStep.Codes(listOf("ABCD-EFGH", "JKLM-NPQR")))
        waitFor("저장했어요")
        save("account-04-codes$suffix")
        tap("저장했어요")
        h.controller.accountLogin.open(AccountStep.AddCode("me@example.com", "f"))
        waitForField("확인 코드")
        save("account-05-add$suffix")
    }

    @Test
    fun 밝은_화면() = walk("")

    @Test
    @Config(qualifiers = "+night")
    fun 어두운_화면() = walk("-dark")

    @Test
    @Config(qualifiers = "w320dp-h480dp-xhdpi", fontScale = 2f)
    fun 큰_글씨_화면() = walk("-large")
}
