package app.pickleclone.ui.peer

import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.call_close
import app.pickleclone.ui.resources.camera_missing
import app.pickleclone.ui.resources.qr_unavailable
import app.pickleclone.ui.presentCameraOff
import app.pickleclone.ui.topViewController
import kotlin.coroutines.resume
import kotlinx.cinterop.BetaInteropApi
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.ObjCAction
import kotlinx.coroutines.suspendCancellableCoroutine
import org.jetbrains.compose.resources.getString
import platform.AVFoundation.AVAuthorizationStatusAuthorized
import platform.AVFoundation.AVAuthorizationStatusNotDetermined
import platform.AVFoundation.AVCaptureConnection
import platform.AVFoundation.AVCaptureDevice
import platform.AVFoundation.AVCaptureDeviceInput
import platform.AVFoundation.AVCaptureMetadataOutput
import platform.AVFoundation.AVCaptureMetadataOutputObjectsDelegateProtocol
import platform.AVFoundation.AVCaptureOutput
import platform.AVFoundation.AVCaptureSession
import platform.AVFoundation.AVCaptureVideoPreviewLayer
import platform.AVFoundation.AVLayerVideoGravityResizeAspectFill
import platform.AVFoundation.AVMediaTypeVideo
import platform.AVFoundation.AVMetadataMachineReadableCodeObject
import platform.AVFoundation.AVMetadataObjectTypeQRCode
import platform.AVFoundation.authorizationStatusForMediaType
import platform.AVFoundation.requestAccessForMediaType
import platform.Foundation.NSSelectorFromString
import platform.UIKit.UIButton
import platform.UIKit.UIButtonTypeSystem
import platform.UIKit.UIColor
import platform.UIKit.UIControlEventTouchUpInside
import platform.UIKit.UIControlStateNormal
import platform.UIKit.UIModalPresentationFullScreen
import platform.UIKit.UIViewController
import platform.darwin.DISPATCH_QUEUE_PRIORITY_DEFAULT
import platform.darwin.dispatch_async
import platform.darwin.dispatch_get_global_queue
import platform.darwin.dispatch_get_main_queue

/** 카메라로 QR 하나를 읽는다. `NSCameraUsageDescription` 이 있는 앱에서 쓴다. */
class IosQrScanner : QrScanner {
    override suspend fun scan(): String? {
        // 거절이면 안내만 띄우고 그만둔 것으로 돌려준다.
        if (!cameraAllowed()) {
            presentCameraOff()
            return null
        }
        val close = getString(Res.string.call_close)
        val session = qrSession() ?: throw QrScanBlocked(Res.string.camera_missing)
        val host = topViewController() ?: throw QrScanBlocked(Res.string.qr_unavailable)
        return suspendCancellableCoroutine { continuation ->
            val screen = ScannerController(session, close) { continuation.resume(it) }
            screen.modalPresentationStyle = UIModalPresentationFullScreen
            continuation.invokeOnCancellation { dispatch_async(dispatch_get_main_queue()) { screen.finish(null) } }
            host.presentViewController(screen, animated = true, completion = null)
        }
    }

    private suspend fun cameraAllowed(): Boolean = when (AVCaptureDevice.authorizationStatusForMediaType(AVMediaTypeVideo)) {
        AVAuthorizationStatusAuthorized -> true
        AVAuthorizationStatusNotDetermined -> suspendCancellableCoroutine { continuation ->
            AVCaptureDevice.requestAccessForMediaType(AVMediaTypeVideo) { granted ->
                dispatch_async(dispatch_get_main_queue()) { continuation.resume(granted) }
            }
        }
        else -> false
    }

    /** 카메라가 없거나 QR 을 읽지 못하는 기기는 `null`. */
    @OptIn(ExperimentalForeignApi::class)
    private fun qrSession(): AVCaptureSession? {
        val device = AVCaptureDevice.defaultDeviceWithMediaType(AVMediaTypeVideo) ?: return null
        val input = AVCaptureDeviceInput.deviceInputWithDevice(device, null) ?: return null
        val session = AVCaptureSession()
        val output = AVCaptureMetadataOutput()
        if (!session.canAddInput(input)) return null
        session.addInput(input)
        if (!session.canAddOutput(output)) return null
        session.addOutput(output)
        // 읽을 종류는 세션에 붙인 뒤에만 정할 수 있다.
        if (AVMetadataObjectTypeQRCode !in output.availableMetadataObjectTypes) return null
        output.metadataObjectTypes = listOf(AVMetadataObjectTypeQRCode)
        return session
    }
}

/** 화면 전체의 미리보기와 「닫기」. 처음 읽은 값이나 닫기(`null`)를 한 번만 [done] 에 넘긴다. */
@OptIn(ExperimentalForeignApi::class, BetaInteropApi::class)
private class ScannerController(
    private val session: AVCaptureSession,
    private val closeLabel: String,
    private val done: (String?) -> Unit,
) : UIViewController(nibName = null, bundle = null), AVCaptureMetadataOutputObjectsDelegateProtocol {
    private val preview = AVCaptureVideoPreviewLayer(session = session)
    private var finished = false

    override fun viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor.blackColor
        preview.videoGravity = AVLayerVideoGravityResizeAspectFill
        view.layer.addSublayer(preview)
        (session.outputs.first() as AVCaptureMetadataOutput).setMetadataObjectsDelegate(this, dispatch_get_main_queue())

        val button = UIButton.buttonWithType(UIButtonTypeSystem)
        button.setTitle(closeLabel, UIControlStateNormal)
        button.tintColor = UIColor.whiteColor
        button.addTarget(this, NSSelectorFromString("close"), UIControlEventTouchUpInside)
        button.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(button)
        button.topAnchor.constraintEqualToAnchor(view.safeAreaLayoutGuide.topAnchor).active = true
        button.leadingAnchor.constraintEqualToAnchor(view.safeAreaLayoutGuide.leadingAnchor, constant = 16.0).active = true
        button.heightAnchor.constraintEqualToConstant(48.0).active = true

        // 카메라를 켜는 일은 오래 걸려 메인 스레드에서 하지 않는다.
        dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT.toLong(), 0u)) { session.startRunning() }
    }

    override fun viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview.frame = view.bounds
    }

    override fun captureOutput(output: AVCaptureOutput, didOutputMetadataObjects: List<*>, fromConnection: AVCaptureConnection) {
        didOutputMetadataObjects.filterIsInstance<AVMetadataMachineReadableCodeObject>()
            .firstNotNullOfOrNull { it.stringValue }
            ?.let(::finish)
    }

    @ObjCAction
    fun close() = finish(null)

    fun finish(value: String?) {
        if (finished) return
        finished = true
        dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT.toLong(), 0u)) { session.stopRunning() }
        dismissViewControllerAnimated(true) { done(value) }
    }
}
