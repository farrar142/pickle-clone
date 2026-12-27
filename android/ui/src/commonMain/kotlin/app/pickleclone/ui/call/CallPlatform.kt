package app.pickleclone.ui.call

import androidx.compose.runtime.Composable

/** 마이크 권한을 묻고 통화를 시작한다. 부르는 값은 피클 이름. 걸 수 없으면 null. */
@Composable
expect fun rememberStartCall(): ((String) -> Unit)?

/** 통화 화면이 쓰는 마이크 권한. */
interface MicAccess {
    fun granted(): Boolean

    /** 권한을 묻는다. 답은 [rememberMicAccess] 에 넘긴 곳으로 온다. */
    fun request()

    fun openSettings()
}

/** [onResult] 의 `blocked` 면 권한 창이 더 뜨지 않아 설정에서만 켤 수 있다. */
@Composable
expect fun rememberMicAccess(onResult: (granted: Boolean, blocked: Boolean) -> Unit): MicAccess
