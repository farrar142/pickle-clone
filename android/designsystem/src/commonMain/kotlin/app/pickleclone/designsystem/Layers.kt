package app.pickleclone.designsystem

import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties

/**
 * 창은 [Dialog] 대신 이것으로 띄운다. CMP 의 Dialog 는 아이폰 쓸기처럼 진행 값이 오는 뒤로 가기를
 * 받기만 하고 닫지 않는다.
 */
@Composable
fun PickleDialog(onDismissRequest: () -> Unit, properties: DialogProperties = DialogProperties(), content: @Composable () -> Unit) {
    // 창 안에서는 키보드 높이가 0 으로 온다.
    val keyboard = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    Dialog(onDismissRequest, properties) {
        if (properties.dismissOnBackPress) LayerBack(keyboard, onDismissRequest)
        SystemTextSize(content)
    }
}

/** 창·메뉴·시트 안에 놓는 뒤로 가기. 안드로이드는 셋 다 스스로 닫는다. */
@Composable
internal expect fun LayerBack(keyboard: Boolean, onBack: () -> Unit)
