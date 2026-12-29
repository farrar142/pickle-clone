package app.pickleclone.ui

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.view.LifecycleCameraController
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.ui.call.openAppSettings
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.camera_blocked
import app.pickleclone.ui.resources.camera_close
import app.pickleclone.ui.resources.camera_failed
import app.pickleclone.ui.resources.camera_flash_auto
import app.pickleclone.ui.resources.camera_flash_off
import app.pickleclone.ui.resources.camera_flash_on
import app.pickleclone.ui.resources.camera_open_settings
import app.pickleclone.ui.resources.camera_shoot
import app.pickleclone.ui.resources.camera_switch
import java.io.File
import org.jetbrains.compose.resources.stringResource

/** 앱 안 촬영(명세 15 §3.1). 사진만 찍어 [target] 이 준 파일에 남긴다. */
@Composable
internal fun CameraCapture(target: () -> File, onShot: (File) -> Unit, onClose: () -> Unit) {
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        val context = LocalContext.current
        val owner = LocalLifecycleOwner.current
        fun allowed() = context.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        var granted by remember { mutableStateOf(allowed()) }
        val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted = it }
        LaunchedEffect(Unit) { if (!granted) ask.launch(Manifest.permission.CAMERA) }
        // 설정에서 켜고 돌아오면 바로 찍는 화면이 된다.
        DisposableEffect(owner) {
            val resumed = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_RESUME) granted = allowed() }
            owner.lifecycle.addObserver(resumed)
            onDispose { owner.lifecycle.removeObserver(resumed) }
        }
        Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
            if (granted) {
                Viewfinder(target, onShot)
            } else {
                Column(Modifier.align(Alignment.Center).padding(PickleTheme.spacing.screenHorizontal), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                    Text(stringResource(Res.string.camera_blocked), color = MaterialTheme.colorScheme.onBackground)
                    Button({ context.openAppSettings() }) { Text(stringResource(Res.string.camera_open_settings)) }
                }
            }
            TextButton(onClose, Modifier.align(Alignment.TopStart).safeDrawingPadding()) { Text(stringResource(Res.string.camera_close)) }
        }
    }
}

@Composable
private fun Viewfinder(target: () -> File, onShot: (File) -> Unit) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val controller = remember { LifecycleCameraController(context).apply { setEnabledUseCases(LifecycleCameraController.IMAGE_CAPTURE) } }
    var flash by remember { mutableStateOf(ImageCapture.FLASH_MODE_OFF) }
    var front by remember { mutableStateOf(false) }
    var ready by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var shooting by remember { mutableStateOf(false) }
    DisposableEffect(controller, owner) {
        runCatching { controller.bindToLifecycle(owner) }.onFailure { failed = true }
        controller.initializationFuture.addListener(
            { runCatching { controller.initializationFuture.get() }.onSuccess { ready = true }.onFailure { failed = true } },
            ContextCompat.getMainExecutor(context),
        )
        onDispose { controller.unbind() }
    }
    fun has(selector: CameraSelector) = ready && runCatching { controller.hasCamera(selector) }.getOrDefault(false)

    Box(Modifier.fillMaxSize()) {
        AndroidView({ PreviewView(it).also { view -> view.controller = controller } }, Modifier.fillMaxSize())
        Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(MaterialTheme.colorScheme.background).safeDrawingPadding(), horizontalAlignment = Alignment.CenterHorizontally) {
            if (failed) Text(stringResource(Res.string.camera_failed), color = MaterialTheme.colorScheme.error)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly, verticalAlignment = Alignment.CenterVertically) {
                val mode = when (flash) {
                    ImageCapture.FLASH_MODE_AUTO -> Res.string.camera_flash_auto
                    ImageCapture.FLASH_MODE_ON -> Res.string.camera_flash_on
                    else -> Res.string.camera_flash_off
                }
                TextButton({
                    flash = when (flash) {
                        ImageCapture.FLASH_MODE_OFF -> ImageCapture.FLASH_MODE_AUTO
                        ImageCapture.FLASH_MODE_AUTO -> ImageCapture.FLASH_MODE_ON
                        else -> ImageCapture.FLASH_MODE_OFF
                    }
                    controller.imageCaptureFlashMode = flash
                }) { Text(stringResource(mode)) }
                Button(
                    {
                        shooting = true
                        val file = target()
                        controller.takePicture(
                            ImageCapture.OutputFileOptions.Builder(file).build(),
                            ContextCompat.getMainExecutor(context),
                            object : ImageCapture.OnImageSavedCallback {
                                override fun onImageSaved(results: ImageCapture.OutputFileResults) = onShot(file)

                                override fun onError(exception: ImageCaptureException) {
                                    file.delete()
                                    shooting = false
                                    failed = true
                                }
                            },
                        )
                    },
                    enabled = ready && !shooting,
                ) { Text(stringResource(Res.string.camera_shoot)) }
                TextButton(
                    {
                        front = !front
                        controller.cameraSelector = if (front) CameraSelector.DEFAULT_FRONT_CAMERA else CameraSelector.DEFAULT_BACK_CAMERA
                    },
                    enabled = has(CameraSelector.DEFAULT_FRONT_CAMERA) && has(CameraSelector.DEFAULT_BACK_CAMERA),
                ) { Text(stringResource(Res.string.camera_switch)) }
            }
        }
    }
}
