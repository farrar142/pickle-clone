package app.pickleclone

import app.pickleclone.scan.scanBlockedReason
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.qr_downloading
import app.pickleclone.ui.resources.qr_no_camera
import app.pickleclone.ui.resources.qr_play_services_old
import app.pickleclone.ui.resources.qr_unavailable
import com.google.mlkit.common.MlKitException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

// MlKitException 의 생성자가 안드로이드의 TextUtils 를 쓴다.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class QrScannerTest {
    private fun failed(code: Int) = scanBlockedReason(MlKitException("Failed to scan code.", code))

    @Test
    fun 스스로_닫은_것은_말할_것이_없다() {
        // X 는 201, 뒤로 키는 결과 없이 닫혀 라이브러리의 기본값(13)으로 온다.
        assertNull(failed(MlKitException.CODE_SCANNER_CANCELLED))
        assertNull(failed(MlKitException.INTERNAL))
    }

    @Test
    fun 못_쓰는_때는_까닭이_있다() {
        assertEquals(Res.string.qr_downloading, failed(MlKitException.CODE_SCANNER_UNAVAILABLE))
        assertEquals(Res.string.qr_play_services_old, failed(MlKitException.CODE_SCANNER_GOOGLE_PLAY_SERVICES_VERSION_TOO_OLD))
        assertEquals(Res.string.qr_no_camera, failed(MlKitException.CODE_SCANNER_CAMERA_PERMISSION_NOT_GRANTED))
        assertEquals(Res.string.qr_unavailable, failed(MlKitException.UNAVAILABLE))
        assertNotNull(scanBlockedReason(IllegalStateException()))
    }
}
