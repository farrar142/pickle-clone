package kr.co.sandcorp.pickle.ui

import android.app.Activity
import android.app.KeyguardManager
import android.hardware.biometrics.BiometricManager.Authenticators
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalContext

/** 기기 잠금을 풀게 하는 어댑터(명세 §2). 시험은 가짜로 갈아 끼운다. */
interface DeviceUnlock {
    /** 화면에 들어올 때 한 번 묻는다. 잠금이 없는 기기는 곧바로 true. */
    @Composable
    fun Prompt(title: String, onResult: (Boolean) -> Unit)
}

/** Android 10부터 `BiometricPrompt`, 그 아래는 기기 잠금 확인 화면. 둘 다 기기 비밀번호를 받는다. */
object SystemDeviceUnlock : DeviceUnlock {
    @Composable
    override fun Prompt(title: String, onResult: (Boolean) -> Unit) {
        val context = LocalContext.current
        val result by rememberUpdatedState(onResult)
        val confirm = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result(it.resultCode == Activity.RESULT_OK) }
        DisposableEffect(Unit) {
            val cancel = CancellationSignal()
            val keyguard = context.getSystemService(KeyguardManager::class.java)
            when {
                !keyguard.isDeviceSecure -> result(true)
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q -> {
                    val builder = BiometricPrompt.Builder(context).setTitle(title)
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        builder.setAllowedAuthenticators(Authenticators.BIOMETRIC_WEAK or Authenticators.DEVICE_CREDENTIAL)
                    } else {
                        @Suppress("DEPRECATION")
                        builder.setDeviceCredentialAllowed(true)
                    }
                    builder.build().authenticate(
                        cancel,
                        context.mainExecutor,
                        object : BiometricPrompt.AuthenticationCallback() {
                            override fun onAuthenticationSucceeded(r: BiometricPrompt.AuthenticationResult?) = result(true)

                            override fun onAuthenticationError(errorCode: Int, errString: CharSequence?) {
                                // 화면을 떠나며 취소한 것은 거절이 아니다.
                                if (!cancel.isCanceled) result(false)
                            }
                        },
                    )
                }
                else -> {
                    @Suppress("DEPRECATION")
                    val intent = keyguard.createConfirmDeviceCredentialIntent(title, null)
                    confirm.launch(intent)
                }
            }
            onDispose { cancel.cancel() }
        }
    }
}

val LocalDeviceUnlock = staticCompositionLocalOf<DeviceUnlock> { SystemDeviceUnlock }

/** 잠금을 푼 뒤에만 [content] 를 그린다. 취소하면 [onDenied]. 화면을 벗어나면 다시 묻는다. */
@Composable
internal fun DeviceLocked(title: String, onDenied: () -> Unit, content: @Composable () -> Unit) {
    var unlocked by remember { mutableStateOf(false) }
    if (unlocked) {
        content()
    } else {
        LocalDeviceUnlock.current.Prompt(title) { if (it) unlocked = true else onDenied() }
    }
}
