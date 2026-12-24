package app.pickleclone

import app.pickleclone.protocol.UserSummary
import app.pickleclone.protocol.RedeemResponse
import app.pickleclone.protocol.LoginButton
import app.pickleclone.EmailStep
import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import androidx.activity.ComponentActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import java.io.File
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.ui.*
import app.pickleclone.vault.KeyState
import app.pickleclone.vault.SetupSubject
import app.pickleclone.vault.VaultError
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * 시작·열쇠 화면을 그린다. 그림 파일은 폴더를 줄 때만 남긴다:
 * ./gradlew :app:testProdDebugUnitTest --tests '*StartScreenshotTest' -Ppickle.screenshotDir=<폴더> (android/ 기준)
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xhdpi")
class StartScreenshotTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>(screenEffects())

    @Composable
    private fun KeyScreen(state: SetupState, subject: SetupSubject = SetupSubject.LOGIN) =
        KeySetupContent(state, subject, {}, {}, {}, {})

    private val screens: List<Pair<String, @Composable () -> Unit>> = listOf(
        "start-02-invite" to { InviteScreen(null, false, {}, {}, linkCode = "PKL-7Q2M") },
        "start-03-invite-error" to { InviteScreen(UiError.InviteInvalid, false, {}, {}, linkCode = "PKL-0000") },
        "start-04-login" to { LoginScreen(null, false, {}, {}) },
        "start-04b-invite-code" to { InviteScreen(null, false, {}, {}, onUseCode = {}) },
        "start-04c-access-code" to { SelfCodeScreen(null, false, {}, onChangeServer = null, onBack = {}) },
        "email-01-login" to { EmailLoginScreen(null, false, listOf(LoginButton("google", "Google로 계속하기")), { _, _ -> }, {}, {}, {}, {}) },
        "email-02-address" to { EmailStep(EmailStep.Address) },
        "email-03-code" to { EmailStep(EmailStep.SignupCode("me@example.com", "f")) },
        "email-04-password" to { EmailStep(EmailStep.NewPassword("me@example.com", "s")) },
        "email-05-recovery" to { EmailStep(EmailStep.Recovery(List(10) { "ABCD-EF%02d".format(it) }, RedeemResponse("a", "r", 1, UserSummary("u", "", "terms")))) },
        "email-06-mail-failed" to { EmailStep(EmailStep.DeviceCode("me@example.com", "f", mail = false)) },
        "email-07-reset" to { EmailStep(EmailStep.Reset("me@example.com", "f", mail = true)) },
        "start-05-terms" to { TermsScreen(null, false) {} },
        "start-06-profile" to { ProfileScreen(null, false) { _, _ -> } },
        "start-08-pickle-name" to { PickleNameScreen(null, false) {} },
        "start-09-setting" to { SettingScreen("콩이") {} },
        "start-10-offline" to { OfflineScreen {} },
        "key-01-searching" to { KeyScreen(SetupState.Reading) },
        "key-02-create" to { KeyScreen(SetupState.Shown(KeyState.NoServerKey)) },
        "key-03-mismatch" to { KeyScreen(SetupState.Shown(KeyState.Mismatch)) },
        "key-05-done" to { KeyScreen(SetupState.Replaced) },
        "key-06-failed" to { KeyScreen(SetupState.Failed(VaultError.Network, creating = true)) },
    )

    @Composable
    private fun EmailStep(step: EmailStep) = EmailStepScreen(step, null, false, {}, {}, {}, {}, {}, { _, _, _ -> }, {}, {})

    private fun save(view: View, name: String) {
        val dir = System.getProperty("pickle.screenshotDir").orEmpty()
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        if (dir.isEmpty()) return
        File(dir).mkdirs()
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun shootAll(suffix: String) {
        var shown by mutableStateOf(0)
        rule.setContent { PickleTheme { key(shown) { screens[shown].second() } } }
        screens.forEachIndexed { i, (name, _) ->
            shown = i
            rule.waitForIdle()
            save(rule.activity.window.decorView, "$name$suffix")
        }
    }

    @Test
    @Config(qualifiers = "w320dp-h480dp-xhdpi", fontScale = 2f)
    fun 좁고_글씨가_커도_주_동작은_아래에_고정된다() {
        rule.setContent { PickleTheme { ProfileScreen(null, false) { _, _ -> } } }
        rule.onNodeWithText("다음").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w320dp-h480dp-xhdpi", fontScale = 2f)
    fun 큰_글씨_화면() = shootAll("-large")

    @Test
    fun 밝은_화면() = shootAll("")

    @Test
    @Config(qualifiers = "+night")
    fun 어두운_화면() = shootAll("-dark")
}
