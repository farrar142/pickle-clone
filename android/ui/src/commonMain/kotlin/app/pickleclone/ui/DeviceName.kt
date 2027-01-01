package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.device_phone
import org.jetbrains.compose.resources.stringResource

/** iPhone·iPad 처럼 OS 가 부르는 이름. `null` 이면 「휴대폰」. */
internal expect val platformDeviceName: String?

val LocalDeviceName = staticCompositionLocalOf<String?> { platformDeviceName }

/** 알림 문구에 넣는 이 기기의 이름. */
@Composable
internal fun deviceName(): String = LocalDeviceName.current ?: stringResource(Res.string.device_phone)
