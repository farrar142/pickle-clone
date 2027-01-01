package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf

/** 기기 잠금을 풀게 하는 어댑터(명세 §2). 시험은 가짜로 갈아 끼운다. */
interface DeviceUnlock {
    /** 화면에 들어올 때 한 번 묻는다. 잠금이 없는 기기는 곧바로 true. */
    @Composable
    fun Prompt(title: String, onResult: (Boolean) -> Unit)

    /** 지금 기기 잠금이 걸려 있는지 묻는 함수를 준다. */
    @Composable
    fun secureCheck(): () -> Boolean = { true }

    /** 화면 잠금을 켜러 휴대폰 설정을 여는 함수. 열 수 없으면 null. */
    @Composable
    fun lockSettings(): (() -> Unit)? = null
}

/** [LocalDeviceUnlock] 을 갈아 끼우지 않았을 때의 잠금. */
internal expect val platformDeviceUnlock: DeviceUnlock

val LocalDeviceUnlock = staticCompositionLocalOf<DeviceUnlock> { platformDeviceUnlock }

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
