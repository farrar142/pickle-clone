package app.pickleclone.designsystem

import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.navigationevent.NavigationEventInfo
import androidx.navigationevent.compose.NavigationBackHandler
import androidx.navigationevent.compose.rememberNavigationEventState

/**
 * 안드로이드의 뒤로 가기 자리. 아이폰에서는 화면 왼쪽 가장자리 쓸기가 부른다.
 * 키보드가 올라와 있으면 안드로이드처럼 키보드만 닫는다.
 */
@Composable
fun SystemBack(
    enabled: Boolean,
    keyboard: Boolean = WindowInsets.ime.getBottom(LocalDensity.current) > 0,
    onBack: () -> Unit,
) {
    val focus = LocalFocusManager.current
    NavigationBackHandler(
        state = rememberNavigationEventState(NavigationEventInfo.None),
        isBackEnabled = enabled,
        onBackCompleted = { if (keyboard) focus.clearFocus() else onBack() },
    )
}
