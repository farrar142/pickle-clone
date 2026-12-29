package app.pickleclone

import android.app.Application
import android.content.pm.PackageManager
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.ui.rememberAttachmentPicker
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** 앱 안 촬영(명세 15 §3.1). 사진을 찍는 것은 기기에서 확인한다. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class CameraTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun 카메라_권한이_꺼져_있으면_설정_안내를_보인다() {
        rule.setContent {
            PickleTheme {
                val picker = rememberAttachmentPicker {}
                Button({ picker.camera(1) }) { Text("열기") }
            }
        }
        rule.onNodeWithText("열기").performClick()
        rule.onNodeWithText("설정에서 카메라를 허용해 주세요").assertExists()
        rule.onNodeWithText("설정 열기").performClick()
        rule.runOnIdle { assertEquals(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, shadowOf(rule.activity).nextStartedActivityForResult?.intent?.action ?: shadowOf(rule.activity).nextStartedActivity.action) }
    }

    @Test
    fun 카메라_권한을_선언해도_카메라_없는_기기에_설치된다() {
        val info = rule.activity.packageManager.getPackageInfo(rule.activity.packageName, PackageManager.GET_PERMISSIONS or PackageManager.GET_CONFIGURATIONS)
        assertTrue(android.Manifest.permission.CAMERA in info.requestedPermissions.orEmpty())
        val camera = info.reqFeatures.orEmpty().single { it.name == PackageManager.FEATURE_CAMERA }
        assertEquals(0, camera.flags and android.content.pm.FeatureInfo.FLAG_REQUIRED)
    }
}
